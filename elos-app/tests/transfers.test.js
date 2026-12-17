'use strict';

/**
 * 🔁 التحويلات والمحافظ — مجموعة التكافؤ الكاملة.
 *
 * المرجع: `D:\elos-full\db.js` — 28196 (transfer-wallets) · 28294 (transfer-wallet) ·
 * 28326 (transfer-wallet-adjust) · 28401 (transfer-create) · 28526 (transfer-delete) ·
 * 28590 (transfer-wallet-delete) · 28625 (transfers-list) · 28696 (transfer-breakdown) ·
 * 28795-28905 (اليومية والتقفيل والآجل) · 29580-29780 (رسائل المحافظ) · 18385
 * (wallet-transactions) + `db/transfer-closings.js` · `db/transfer-deferred-repay.js`.
 *
 * ما تحرسه هذه المجموعة:
 *   · محافظ التحويلات: الزرع الافتراضي، الحفظ/التعديل، القائمة مع الحد الشهري.
 *   · شحن/سحب الرصيد: الحركة، حارس الرصيد السالب، التمويل من الخزنة والترحيل لها.
 *   · إنشاء التحويل: العمولة (لكل 1000/نسبة/ثابتة)، «العمولة من المبلغ»، الآجل،
 *     idempotency، والرفض الصريح لكل إدخال خاطئ.
 *   · إلغاء التحويل: عكس الحركات، قفل اليومية المقفولة لغير المدير، ومنع الإلغاء
 *     بعد سداد الآجل.
 *   · حذف المحفظة: نهائي للفارغة (مع tombstone)، تعطيل لذات الحركات، رفض الكاش.
 *   · القراءات: السجل والفلاتر، التفكيك، سجل معاملات محفظة الخزنة.
 *   · التقفيل: اليومية، المعاينة، التقفيل الذرّي (لقطة + سطور + ترحيل للخزنة)،
 *     التكرار بـidempotency، وتفاصيل التقفيلة.
 *   · سداد الآجل وعكسه، ورسائل المحافظ (قائمة/تجاهل/ربط/إنشاء).
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { TransfersBackend } = require('../src/backend/transfers');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-transfers-');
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
  const transfers = new TransfersBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // خزنة افتراضية + رصيد افتتاحي (حارس الرصيد السالب لا يتدخل)
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (1, 'الخزنة الرئيسية', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (2, 'خزنة ثانية', 'cash', 0, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (3, 'محفظة إلكترونية - افتراضي', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (4, 'حساب بنكي - افتراضي', 'bank', 1, 1, 1)").run();
  d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, affects_capital, affects_profit, created_at, branch_id) VALUES ('deposit', 1000000, 'رصيد افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1, 0, 0, '2026-01-01 00:00:00', 1)").run();

  const ctx = { app, slice, settings, views, transfers, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_e) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };

  try {
    return await fn({ app, d, call, transfers });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const walletBal = (d, id) => Number(d.prepare('SELECT balance FROM transfer_wallets WHERE id = ?').get(id).balance);

// ══════════════════════════════════════════════════════════════════
// t-TRF-1 — محافظ التحويلات: الزرع الافتراضي، الحفظ، القائمة
// ══════════════════════════════════════════════════════════════════
test('t-TRF-1: محافظ التحويلات — الزرع الافتراضي الخمس، الحفظ والتعديل والرفض والقائمة', async () => {
  await fresh(async ({ d, call }) => {
    const defaults = d.prepare('SELECT id, name, type, is_default, sort_order FROM transfer_wallets ORDER BY id').all();
    assert.strictEqual(defaults.length, 5, 'خمس محافظ افتراضية مزروعة مع التزويد');
    assert.deepStrictEqual(defaults.map((w) => w.name), ['كاش التحويلات', 'فودافون كاش', 'انستاباي', 'اتصالات كاش', 'أورنج كاش']);
    assert.strictEqual(defaults[0].is_default, 1, 'الكاش افتراضي');
    assert.strictEqual(defaults[0].type, 'cash');

    const created = await call('transfer-wallet', 'POST', { name: 'محفظة جديدة', type: 'bank', sort_order: 9 });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    assert.strictEqual(created.body.ok, true);
    assert.strictEqual(created.body.id, 6);
    const row = d.prepare('SELECT * FROM transfer_wallets WHERE id = 6').get();
    assert.strictEqual(row.name, 'محفظة جديدة');
    assert.strictEqual(row.type, 'bank');
    assert.strictEqual(row.limit_monthly, 0, 'غير المحفظة الإلكترونية بلا حد شهري افتراضي');
    assert.strictEqual(row.branch_id, 1);

    const mobile = await call('transfer-wallet', 'POST', { name: 'موبايل', type: 'mobile_wallet' });
    assert.strictEqual(mobile.status, 200);
    assert.strictEqual(d.prepare('SELECT limit_monthly FROM transfer_wallets WHERE id = ?').get(mobile.body.id).limit_monthly, 200000,
      'المحفظة الإلكترونية الافتراضية بحد 200000');

    const updated = await call('transfer-wallet', 'POST', { id: 6, name: 'محفظة معدلة', type: 'bank', limit_monthly: 5000, icon: 'account_balance' });
    assert.strictEqual(updated.status, 200);
    assert.strictEqual(updated.body.updated, true);
    const row2 = d.prepare('SELECT * FROM transfer_wallets WHERE id = 6').get();
    assert.strictEqual(row2.name, 'محفظة معدلة');
    assert.strictEqual(row2.limit_monthly, 5000);
    assert.strictEqual(row2.icon, 'account_balance');

    const noName = await call('transfer-wallet', 'POST', { name: '   ' });
    assert.strictEqual(noName.status, 400);
    assert.equal(noName.body.error, 'اسم المحفظة مطلوب');
    const badLimit = await call('transfer-wallet', 'POST', { name: 'سيئة', limit_monthly: -5 });
    assert.strictEqual(badLimit.status, 400);
    assert.equal(badLimit.body.error, 'الحد الشهري غير صحيح');

    const list = await call('transfer-wallets');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.ok, true);
    assert.strictEqual(list.body.wallets.length, 7, 'الخمس الافتراضية + محفظتان جديدتان');
    const w6 = list.body.wallets.find((w) => w.id === 6);
    assert.strictEqual(w6.used_monthly, 0);
    assert.strictEqual(w6.remaining_monthly, 5000, 'حد شهري موجب يعطي متبقي');
    const cash = list.body.wallets.find((w) => w.id === 1);
    assert.strictEqual(cash.remaining_monthly, null, 'بلا حد = null');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-2 — شحن/سحب الرصيد والتمويل من الخزنة والترحيل لها
// ══════════════════════════════════════════════════════════════════
test('t-TRF-2: transfer-wallet-adjust — حركة ذرّية، حارس الرصيد، تمويل من الخزنة وترحيل لها', async () => {
  await fresh(async ({ d, call }) => {
    const inRes = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'in', amount: 500, note: 'شحن', username: 'owner' });
    assert.strictEqual(inRes.status, 200, JSON.stringify(inRes.body));
    assert.deepStrictEqual(inRes.body, { ok: true, wallet_id: 2, balance: 500, funded_from_safe: false, swept_to_safe: false });
    assert.strictEqual(walletBal(d, 2), 500);
    const m1 = d.prepare('SELECT * FROM transfer_wallet_movements ORDER BY id DESC LIMIT 1').get();
    assert.strictEqual(m1.kind, 'in');
    assert.strictEqual(m1.amount, 500);
    assert.strictEqual(m1.balance_after, 500);
    assert.strictEqual(m1.ref, 'float_in');
    assert.strictEqual(m1.note, 'شحن');

    const outRes = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'out', amount: 100, username: 'owner' });
    assert.strictEqual(outRes.status, 200);
    assert.strictEqual(outRes.body.balance, 400);
    assert.strictEqual(d.prepare('SELECT ref FROM transfer_wallet_movements ORDER BY id DESC LIMIT 1').get().ref, 'float_out');

    const over = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'out', amount: 999, username: 'owner' });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /الرصيد غير كافٍ/);
    assert.match(over.body.error, /400\.00/);
    assert.strictEqual(walletBal(d, 2), 400, 'الرفض لم يمسّ الرصيد');

    const fromSafe = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'in', amount: 250, source: 'safe', username: 'owner' });
    assert.strictEqual(fromSafe.status, 200, JSON.stringify(fromSafe.body));
    assert.strictEqual(fromSafe.body.funded_from_safe, true);
    assert.strictEqual(walletBal(d, 2), 650);
    const safeOut = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'transfer_wallet' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(safeOut.type, 'withdrawal');
    assert.strictEqual(safeOut.sub_type, 'transfer_float_funding');
    assert.strictEqual(safeOut.amount, 250);
    assert.strictEqual(safeOut.category, 'تمويل محفظة تحويلات');
    assert.strictEqual(safeOut.description, 'تمويل float «فودافون كاش» من الخزنة');
    assert.strictEqual(safeOut.wallet_id, 1, 'الخزنة الافتراضية');
    assert.strictEqual(safeOut.reference_id, 2);
    assert.strictEqual(safeOut.affects_capital, 0);
    assert.strictEqual(safeOut.affects_profit, 0);
    assert.strictEqual(d.prepare('SELECT ref FROM transfer_wallet_movements ORDER BY id DESC LIMIT 1').get().ref, 'float_in_safe');

    const toSafe = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'out', amount: 100, dest: 'safe', username: 'owner' });
    assert.strictEqual(toSafe.status, 200);
    assert.strictEqual(toSafe.body.swept_to_safe, true);
    assert.strictEqual(walletBal(d, 2), 550);
    const safeIn = d.prepare("SELECT * FROM safe_transactions WHERE reference_type = 'transfer_wallet' ORDER BY id DESC LIMIT 1").get();
    assert.strictEqual(safeIn.type, 'deposit');
    assert.strictEqual(safeIn.sub_type, 'transfer_float_return');
    assert.strictEqual(safeIn.amount, 100);
    assert.strictEqual(safeIn.description, 'ترحيل فايض «فودافون كاش» للخزنة');
    assert.strictEqual(safeIn.wallet_id, 1, 'الافتراضية للخزنة');
    assert.strictEqual(d.prepare('SELECT ref FROM transfer_wallet_movements ORDER BY id DESC LIMIT 1').get().ref, 'float_out_safe');

    // الخزنة الثانية رصيدها 0: تمويل أكبر منها يُرفض بحارس الرصيد السالب
    const safeOver = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'in', amount: 5000, source: 'safe', safe_wallet_id: 2, username: 'owner' });
    assert.strictEqual(safeOver.status, 400);
    assert.match(safeOver.body.error, /رصيد الخزنة غير كافٍ/);
    assert.strictEqual(walletBal(d, 2), 550, 'لا شحن بعد الرفض');

    const missing = await call('transfer-wallet-adjust', 'POST', { wallet_id: 999, kind: 'in', amount: 10 });
    assert.strictEqual(missing.status, 404);
    assert.equal(missing.body.error, 'المحفظة غير موجودة');
    const zero = await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'in', amount: 0 });
    assert.strictEqual(zero.status, 400);
    assert.equal(zero.body.error, 'المبلغ يجب أن يكون أكبر من صفر');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-3 — إنشاء التحويل: العمولات، الآجل، idempotency، الرفض
// ══════════════════════════════════════════════════════════════════
test('t-TRF-3: transfer-create — عمولة لكل 1000/نسبة، «من المبلغ»، الآجل، التكرار، والرفض', async () => {
  await fresh(async ({ d, call }) => {
    // رصيد كافٍ في المحافظ المصدر
    d.prepare("UPDATE transfer_wallets SET balance = 10000 WHERE id IN (1, 2)").run();
    d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل آجل', '01000000001', 1, 1)").run();

    // vodafone: 1200 → ceil(1200/1000)*10 = 20
    const dep = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1200,
      from_wallet_id: 1, to_wallet_id: 2, customer_name: 'زبون', username: 'owner',
    });
    assert.strictEqual(dep.status, 200, JSON.stringify(dep.body));
    assert.strictEqual(dep.body.commission, 20);
    assert.strictEqual(dep.body.commission_included, false);
    assert.strictEqual(walletBal(d, 1), 10000 - 1200 + 20, 'المصدر − المبلغ + العمولة للكاش');
    assert.strictEqual(walletBal(d, 2), 10000 + 1200, 'الوجهة + المبلغ كامل');
    const tid = dep.body.transfer_id;
    const row = d.prepare('SELECT * FROM money_transfers WHERE id = ?').get(tid);
    assert.strictEqual(row.independent, 1);
    assert.strictEqual(row.commission, 20);
    assert.strictEqual(row.commission_rate, 10);
    const moves = d.prepare('SELECT wallet_id, kind, amount, ref, note FROM transfer_wallet_movements ORDER BY id').all();
    assert.deepStrictEqual(moves.map((m) => [m.wallet_id, m.kind, m.amount, m.ref]), [
      [1, 'out', 1200, `transfer_${tid}`],
      [2, 'in', 1200, `transfer_${tid}`],
      [1, 'in', 20, `commission_${tid}`],
    ]);
    assert.equal(moves[0].note, 'تحويل إيداع - vodafone_cash');

    // instapay: 120 → ceil(120/1000)*5 = 5 (السعر المزروع)
    const ins = await call('transfer-create', 'POST', {
      transfer_type: 'instapay', direction: 'deposit', transfer_amount: 120,
      from_wallet_id: 1, to_wallet_id: 2, username: 'owner',
    });
    assert.strictEqual(ins.body.commission, 5, 'سعر انستاباي المزروع 5');

    // نسبة مئوية: transferCommissionType=percentage وسعر 2% → 500*2/100 = 10
    d.prepare("UPDATE settings SET value = 'percentage' WHERE branch_id = 0 AND key = 'transferCommissionType'").run();
    d.prepare("UPDATE settings SET value = '2' WHERE branch_id = 0 AND key = 'transferCommissionRate_orange_cash'").run();
    const pct = await call('transfer-create', 'POST', {
      transfer_type: 'orange_cash', direction: 'deposit', transfer_amount: 500,
      from_wallet_id: 1, to_wallet_id: 2, username: 'owner',
    });
    assert.strictEqual(pct.body.commission, 10);
    assert.strictEqual(d.prepare('SELECT commission_rate FROM money_transfers WHERE id = ?').get(pct.body.transfer_id).commission_rate, 2);

    // ثابتة: fixed = 7
    d.prepare("UPDATE settings SET value = 'fixed' WHERE branch_id = 0 AND key = 'transferCommissionType'").run();
    d.prepare("UPDATE settings SET value = '7' WHERE branch_id = 0 AND key = 'transferCommissionRate_orange_cash'").run();
    const fixed = await call('transfer-create', 'POST', {
      transfer_type: 'orange_cash', direction: 'deposit', transfer_amount: 300,
      from_wallet_id: 1, to_wallet_id: 2, username: 'owner',
    });
    assert.strictEqual(fixed.body.commission, 7);
    d.prepare("UPDATE settings SET value = 'per_1000' WHERE branch_id = 0 AND key = 'transferCommissionType'").run();

    // العمولة من المبلغ: المصدر يطلع (المبلغ − العمولة)، الوجهة تستلم المبلغ، بلا حركة عمولة
    const before1 = walletBal(d, 1), before2 = walletBal(d, 2);
    const incl = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1000, commission: 20, commission_included: true,
      from_wallet_id: 1, to_wallet_id: 2, username: 'owner',
    });
    assert.strictEqual(incl.body.commission_included, true);
    assert.strictEqual(walletBal(d, 1), before1 - 980, 'المصدر − (المبلغ − العمولة)');
    assert.strictEqual(walletBal(d, 2), before2 + 1000, 'الوجهة + المبلغ');
    const inclMoves = d.prepare('SELECT ref, amount, note FROM transfer_wallet_movements WHERE ref IN (?, ?) ORDER BY id')
      .all(`transfer_${incl.body.transfer_id}`, `commission_${incl.body.transfer_id}`);
    assert.strictEqual(inclMoves.length, 2, 'لا حركة عمولة مستقلة');
    assert.match(inclMoves[0].note, /عمولة 20 مخصومة من المبلغ/);
    assert.strictEqual(d.prepare('SELECT commission_included FROM money_transfers WHERE id = ?').get(incl.body.transfer_id).commission_included, 1);

    // الآجل: بلا محفظة وجهة، والعميل يتحمّل المبلغ + العمولة
    const def = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 600,
      from_wallet_id: 2, client_id: 1, customer_name: 'عميل آجل', username: 'owner',
    });
    assert.strictEqual(def.status, 200, JSON.stringify(def.body));
    assert.strictEqual(def.body.commission, 10);
    const defRow = d.prepare('SELECT * FROM money_transfers WHERE id = ?').get(def.body.transfer_id);
    assert.strictEqual(defRow.client_id, 1);
    assert.strictEqual(defRow.to_wallet_id, null);
    const defMoves = d.prepare('SELECT wallet_id, kind, amount FROM transfer_wallet_movements WHERE ref = ?').all(`transfer_${def.body.transfer_id}`);
    assert.deepStrictEqual(defMoves.map((m) => [m.wallet_id, m.kind, m.amount]), [[2, 'out', 600]], 'الآجل: خروج من المصدر فقط بلا حركة عمولة');

    // idempotency: نفس المفتاح يعيد نفس التحويل
    const body = { transfer_type: 'instapay', direction: 'deposit', transfer_amount: 50, from_wallet_id: 1, to_wallet_id: 3, idempotency_key: 'k-1', username: 'owner' };
    const id1 = await call('transfer-create', 'POST', body);
    const id2 = await call('transfer-create', 'POST', body);
    assert.strictEqual(id1.status, 200);
    assert.strictEqual(id2.status, 200);
    assert.strictEqual(id2.body.duplicate, true);
    assert.strictEqual(id2.body.transfer_id, id1.body.transfer_id);
    assert.strictEqual(d.prepare("SELECT COUNT(*) c FROM money_transfers WHERE idempotency_key = 'k-1'").get().c, 1);

    // الرفض الصريح
    const bad = async (payload, status, msg) => {
      const r = await call('transfer-create', 'POST', payload);
      assert.strictEqual(r.status, status, `${msg}: ${JSON.stringify(r.body)}`);
      if (msg) assert.ok(r.body.error.includes(msg), `${msg} — وصل: ${r.body.error}`);
    };
    await bad({ direction: 'deposit', transfer_amount: 100, from_wallet_id: 1, to_wallet_id: 2 }, 400, 'نوع التحويل مطلوب');
    await bad({ transfer_type: 'vodafone_cash', direction: 'sideways', transfer_amount: 100, from_wallet_id: 1, to_wallet_id: 2 }, 400, 'اتجاه التحويل غير صحيح');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 0, from_wallet_id: 1, to_wallet_id: 2 }, 400, 'مبلغ التحويل يجب أن يكون أكبر من صفر');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 2, to_wallet_id: 2 }, 400, 'لا يمكن التحويل لنفس المحفظة');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 2 }, 400, 'يجب تحديد المحفظة الوجهة');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, to_wallet_id: 2 }, 400, 'يجب تحديد المحفظة المصدر');
    await bad({ transfer_type: 'vodafone_cash', direction: 'withdraw', transfer_amount: 100, from_wallet_id: 2, client_id: 1 }, 400, 'السحب الآجل لازم يطلع من محفظة الكاش');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 2, client_id: 999 }, 404, 'العميل غير موجود أو غير نشط');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, commission: -1, from_wallet_id: 1, to_wallet_id: 2 }, 400, 'العمولة لا يمكن أن تكون سالبة');
    await bad({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 50, commission: 50, commission_included: true, from_wallet_id: 1, to_wallet_id: 2 }, 400, 'العمولة لازم تكون أقل من المبلغ');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-4 — إلغاء التحويل وعكس الحركات
// ══════════════════════════════════════════════════════════════════
test('t-TRF-4: transfer-delete — عكس الحركات، منع التكرار، قفل اليومية، ومنع الإلغاء بعد السداد', async () => {
  await fresh(async ({ d, call, transfers }) => {
    d.prepare("UPDATE transfer_wallets SET balance = 10000 WHERE id IN (1, 2)").run();
    d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل آجل', '01000000001', 1, 1)").run();

    const dep = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1000,
      from_wallet_id: 1, to_wallet_id: 2, username: 'owner',
    });
    const tid = dep.body.transfer_id;
    const b1 = walletBal(d, 1), b2 = walletBal(d, 2);

    const del = await call('transfer-delete', 'POST', { id: tid, reason: 'خطأ', username: 'owner' });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.deepStrictEqual(del.body, { ok: true, voided: true, id: tid });
    assert.strictEqual(walletBal(d, 1), b1 + 1000 - 10, 'رجع المبلغ وطلع فرق العمولة');
    assert.strictEqual(walletBal(d, 2), b2 - 1000, 'الوجهة رجعت أصلها');
    const row = d.prepare('SELECT * FROM money_transfers WHERE id = ?').get(tid);
    assert.ok(row.voided_at, 'التحويل معلّم ملغي');
    assert.strictEqual(row.voided_by, 'owner');
    assert.strictEqual(row.void_reason, 'خطأ');
    const voidMoves = d.prepare('SELECT wallet_id, kind, amount, ref FROM transfer_wallet_movements WHERE ref = ? ORDER BY id').all(`void_transfer_${tid}`);
    assert.strictEqual(voidMoves.length, 3, 'عكس حركتي التحويل والعمولة');
    assert.ok(voidMoves.every((m) => m.ref === `void_transfer_${tid}`));

    const again = await call('transfer-delete', 'POST', { id: tid, username: 'owner' });
    assert.strictEqual(again.status, 400);
    assert.equal(again.body.error, 'التحويل ملغي بالفعل');
    const missing = await call('transfer-delete', 'POST', { id: 999, username: 'owner' });
    assert.strictEqual(missing.status, 404);
    assert.equal(missing.body.error, 'التحويل غير موجود');

    // تحويل آجل + سداد → الإلغاء مرفوض حتى للمدير
    const def = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 400, commission: 10,
      from_wallet_id: 2, client_id: 1, username: 'owner',
    });
    const defId = def.body.transfer_id;
    const repaid = await call('transfers-deferred-repay', 'POST', { client_id: 1, amount: 100, wallet_id: 3, username: 'owner' });
    assert.strictEqual(repaid.status, 200, JSON.stringify(repaid.body));
    const blocked = await call('transfer-delete', 'POST', { id: defId, username: 'owner' });
    assert.strictEqual(blocked.status, 400);
    assert.match(blocked.body.error, /العميل سدّد 100 من تحويلاته الآجلة/);

    // يومية مقفولة: الإلغاء لغير المدير 403، وللمدير يمرّ
    const open = await call('transfer-create', 'POST', {
      transfer_type: 'instapay', direction: 'deposit', transfer_amount: 200, commission: 0,
      from_wallet_id: 1, to_wallet_id: 3, username: 'owner',
    });
    const openId = open.body.transfer_id;
    const closed = await call('transfers-close-shift', 'POST', { prev_closing_id: null, sweep_amount: 0, username: 'owner' });
    assert.strictEqual(closed.status, 200, JSON.stringify(closed.body));
    assert.throws(
      () => transfers.remove({ id: openId, username: 'cashier' }, { role: 'cashier', username: 'cashier' }),
      (e) => /يومية مقفولة/.test(e.message) && /للمدير بس/.test(e.message),
      'غير المدير لا يلغي تحويلًا في يومية مقفولة'
    );
    const adminVoid = await call('transfer-delete', 'POST', { id: openId, username: 'owner' });
    assert.strictEqual(adminVoid.status, 200, 'المدير يمرّ');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-5 — حذف المحفظة: نهائي/تعطيل/رفض
// ══════════════════════════════════════════════════════════════════
test('t-TRF-5: transfer-wallet-delete — حذف نهائي للفارغة (tombstone)، تعطيل ذات الحركات، رفض الكاش', async () => {
  await fresh(async ({ d, call }) => {
    // فارغة تمامًا → حذف نهائي
    const del = await call('transfer-wallet-delete', 'POST', { id: 4 });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    assert.deepStrictEqual(del.body, { ok: true, deleted: true, id: 4 });
    assert.strictEqual(d.prepare('SELECT id FROM transfer_wallets WHERE id = 4').get(), undefined);
    const tomb = d.prepare("SELECT * FROM pending_supabase_deletes WHERE table_name = 'sync_transfer_wallets' AND local_id = 4").get();
    assert.ok(tomb, 'شاهد حذف سحابي للمحفظة');

    // عليها حركة ورصيد صفر → تعطيل لا حذف
    await call('transfer-wallet-adjust', 'POST', { wallet_id: 3, kind: 'in', amount: 50, username: 'owner' });
    await call('transfer-wallet-adjust', 'POST', { wallet_id: 3, kind: 'out', amount: 50, username: 'owner' });
    assert.strictEqual(walletBal(d, 3), 0);
    const deact = await call('transfer-wallet-delete', 'POST', { id: 3 });
    assert.strictEqual(deact.status, 200, JSON.stringify(deact.body));
    assert.deepStrictEqual(deact.body, { ok: true, deactivated: true, id: 3 });
    assert.strictEqual(d.prepare('SELECT is_active FROM transfer_wallets WHERE id = 3').get().is_active, 0);
    assert.ok(d.prepare('SELECT id FROM transfer_wallets WHERE id = 3').get(), 'الصف باقٍ');

    // عليها رصيد → رفض
    await call('transfer-wallet-adjust', 'POST', { wallet_id: 2, kind: 'in', amount: 75, username: 'owner' });
    const hasBal = await call('transfer-wallet-delete', 'POST', { id: 2 });
    assert.strictEqual(hasBal.status, 400);
    assert.equal(hasBal.body.error, 'لا يمكن حذف محفظة بها رصيد (75.00). رحّل الرصيد أو صفّره أولاً.');

    // الكاش محمية
    const cash = await call('transfer-wallet-delete', 'POST', { id: 1 });
    assert.strictEqual(cash.status, 400);
    assert.match(cash.body.error, /محفظة الكاش أساسية/);

    const missing = await call('transfer-wallet-delete', 'POST', { id: 999 });
    assert.strictEqual(missing.status, 404);
    assert.equal(missing.body.error, 'المحفظة غير موجودة');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-6 — القراءات: السجل، التفكيك، سجل معاملات المحفظة
// ══════════════════════════════════════════════════════════════════
test('t-TRF-6: transfers-list وtransfer-breakdown وwallet-transactions — فلاتر ومجاميع وتحويلات واردة/صادرة', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("UPDATE transfer_wallets SET balance = 10000 WHERE id IN (1, 2)").run();
    const mk = (p) => call('transfer-create', 'POST', Object.assign({ username: 'owner' }, p));
    await mk({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 500, from_wallet_id: 1, to_wallet_id: 2, customer_name: 'أحمد', customer_phone: '01000000003', notes: 'قديم' });
    await mk({ transfer_type: 'instapay', direction: 'withdraw', transfer_amount: 300, from_wallet_id: 2, to_wallet_id: 1, customer_name: 'سارة' });
    await mk({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 200, from_wallet_id: 1, to_wallet_id: 3, customer_name: 'أحمد' });
    d.prepare("UPDATE money_transfers SET created_at = '2026-12-10 10:00:00' WHERE id = 1").run();

    const all = await call('transfers-list');
    assert.strictEqual(all.status, 200);
    assert.strictEqual(all.body.ok, true);
    assert.strictEqual(all.body.total, 3);
    assert.strictEqual(all.body.transfers.length, 3);
    assert.strictEqual(all.body.transfers[0].id, 3, 'الأحدث أولًا');
    assert.strictEqual(all.body.transfers[0].from_wallet_name, 'كاش التحويلات');
    assert.strictEqual(all.body.transfers[0].to_wallet_name, 'انستاباي');
    assert.strictEqual(all.body.totals.count, 3);
    assert.strictEqual(all.body.totals.deposits, 700);
    assert.strictEqual(all.body.totals.withdrawals, 300);
    assert.strictEqual(all.body.totals.commission, 10 + 5 + 10, 'عمولة كل تحويل بسعر نوعه');

    const byType = await call('transfers-list?type=vodafone_cash');
    assert.strictEqual(byType.body.total, 2);
    const byDir = await call('transfers-list?direction=withdraw');
    assert.strictEqual(byDir.body.total, 1);
    assert.strictEqual(byDir.body.transfers[0].id, 2);
    const bySearch = await call('transfers-list?q=' + encodeURIComponent('أحمد'));
    assert.strictEqual(bySearch.body.total, 2);
    const byPhone = await call('transfers-list?q=01000000003');
    assert.strictEqual(byPhone.body.total, 1);
    const range = await call('transfers-list?from=2026-12-10&to=2026-12-10');
    assert.strictEqual(range.body.total, 1, 'نطاق تاريخ قديم يجد الصف الوحيد');
    const page = await call('transfers-list?limit=2&offset=0');
    assert.strictEqual(page.body.transfers.length, 2);
    assert.strictEqual(page.body.has_more, true);
    assert.strictEqual(page.body.limit, 2);

    const brComm = await call('transfer-breakdown?kind=commission&from=2026-12-01&to=2026-12-31');
    assert.strictEqual(brComm.status, 200);
    assert.strictEqual(brComm.body.kind, 'commission');
    assert.strictEqual(brComm.body.count, 3);
    assert.strictEqual(brComm.body.total, 25);
    assert.strictEqual(brComm.body.by_service[0].key, 'vodafone_cash');
    assert.strictEqual(brComm.body.by_service[0].commission, 20);
    assert.strictEqual(brComm.body.by_direction.find((g) => g.key === 'deposit').count, 2);
    assert.strictEqual(brComm.body.by_user[0].key, 'owner');
    const brDep = await call('transfer-breakdown?kind=deposits&from=2026-12-01&to=2026-12-31');
    assert.strictEqual(brDep.body.count, 2);
    assert.strictEqual(brDep.body.total, 700);
    const brBal = await call('transfer-breakdown?kind=balance');
    assert.strictEqual(brBal.body.kind, 'balance');
    assert.strictEqual(brBal.body.group_by, 'wallet');
    assert.strictEqual(brBal.body.rows.length, 5, 'المحافظ النشطة الخمس');
    assert.strictEqual(brBal.body.total, brBal.body.rows.reduce((s, w) => s + w.balance, 0));

    // wallet-transactions: تحويل داخلي يظهر واردًا للوجهة وصادرًا من المصدر
    d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, target_wallet, affects_capital, affects_profit, created_at, branch_id) VALUES ('transfer', 90, 'تحويل', 'تحويل داخلي', 'cash', 'cash', 1, 'mobile_wallet', 0, 0, '2026-12-12 10:00:00', 1)").run();
    const wtDefault = await call('wallet-transactions');
    assert.strictEqual(wtDefault.status, 200);
    const txDefault = wtDefault.body.transactions.find((t) => t.type === 'transfer_out');
    assert.ok(txDefault, 'التحويل الخارج من الكاش يظهر transfer_out');
    assert.strictEqual(txDefault.amount, 90);
    const wtMobile = await call('wallet-transactions?wallet=mobile_wallet');
    assert.ok(wtMobile.body.transactions.some((t) => t.type === 'transfer_in'), 'الوارد للمحفظة الإلكترونية transfer_in');
    const wtBad = await call('wallet-transactions?wallet_id=abc');
    assert.strictEqual(wtBad.status, 400);
    assert.equal(wtBad.body.error, 'invalid_wallet_id');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-7 — يومية التحويلات والتقفيل
// ══════════════════════════════════════════════════════════════════
test('t-TRF-7: transfers-daily-report وtransfers-close-shift — اللقطة والترحيل والتكرار والتفاصيل', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("UPDATE transfer_wallets SET balance = 10000 WHERE id IN (1, 2)").run();
    d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل آجل', '01000000001', 1, 1)").run();
    const mk = (p) => call('transfer-create', 'POST', Object.assign({ username: 'owner' }, p));
    await mk({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 1000, from_wallet_id: 1, to_wallet_id: 2 });
    await mk({ transfer_type: 'instapay', direction: 'withdraw', transfer_amount: 400, from_wallet_id: 2, to_wallet_id: 1 });
    await mk({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 500, from_wallet_id: 1, client_id: 1 });
    const toVoid = await mk({ transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 100, from_wallet_id: 1, to_wallet_id: 3 });
    await call('transfer-delete', 'POST', { id: toVoid.body.transfer_id, username: 'owner' });

    const rep = await call('transfers-daily-report');
    assert.strictEqual(rep.status, 200, JSON.stringify(rep.body));
    assert.strictEqual(rep.body.mode, 'shift');
    assert.strictEqual(rep.body.branch_id, 1);
    assert.strictEqual(rep.body.prev_closing_id, null);
    assert.strictEqual(rep.body.summary.transfers_count, 3, 'الملغي مستثنى');
    assert.strictEqual(rep.body.summary.deposits_count, 2);
    assert.strictEqual(rep.body.summary.deposits_total, 1500);
    assert.strictEqual(rep.body.summary.withdrawals_count, 1);
    assert.strictEqual(rep.body.summary.withdrawals_total, 400);
    assert.strictEqual(rep.body.summary.voided_count, 1);
    assert.strictEqual(rep.body.summary.deferred_count, 1);
    assert.strictEqual(rep.body.summary.deferred_total, 510, 'الآجل = المبلغ + العمولة');
    assert.strictEqual(rep.body.summary.commission_total, 10 + 5 + 10);
    assert.strictEqual(rep.body.summary.commission_deferred, 10);
    assert.strictEqual(rep.body.summary.commission_collected, 15);
    const cashLine = rep.body.wallets.find((w) => w.wallet_id === 1);
    assert.strictEqual(cashLine.is_main_cash, true);
    assert.strictEqual(cashLine.opening_balance, 10000);
    assert.strictEqual(cashLine.closing_balance, walletBal(d, 1));

    const badDate = await call('transfers-daily-report?date=15-12-2026');
    assert.strictEqual(badDate.status, 400);
    assert.equal(badDate.body.error, 'التاريخ لازم يكون YYYY-MM-DD');
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const repDate = await call('transfers-daily-report?date=' + todayStr);
    assert.strictEqual(repDate.status, 200);
    assert.strictEqual(repDate.body.mode, 'date');
    assert.strictEqual(repDate.body.summary.transfers_count, 3);

    const preview = await call('transfers-closing-preview');
    assert.strictEqual(preview.status, 200);
    assert.strictEqual(preview.body.mode, 'shift');
    assert.strictEqual(preview.body.sweep_default, Math.max(0, cashLine.closing_balance));
    assert.strictEqual(preview.body.sweep_max, Math.max(0, cashLine.closing_balance));
    assert.strictEqual(preview.body.default_safe_wallet_id, 1);
    assert.ok(Array.isArray(preview.body.safe_wallets) && preview.body.safe_wallets.length === 4);

    // الرفض: prev_closing_id مطلوب، ثم مطابقته، ثم مبلغ الترحيل، ثم الأرصدة الفعلية
    const noPrev = await call('transfers-close-shift', 'POST', { sweep_amount: 100 });
    assert.strictEqual(noPrev.status, 400);
    assert.match(noPrev.body.error, /ابعت prev_closing_id/);
    const wrongPrev = await call('transfers-close-shift', 'POST', { prev_closing_id: 99, sweep_amount: 100 });
    assert.strictEqual(wrongPrev.status, 409);
    const overSweep = await call('transfers-close-shift', 'POST', { prev_closing_id: null, sweep_amount: 99999999 });
    assert.strictEqual(overSweep.status, 400);
    assert.match(overSweep.body.error, /أكبر من رصيد كاش التحويلات/);
    const badActual = await call('transfers-close-shift', 'POST', { prev_closing_id: null, sweep_amount: 0, actual_balances: { 2: -5 } });
    assert.strictEqual(badActual.status, 400);
    assert.equal(badActual.body.error, 'الرصيد الفعلي لازم يكون رقم موجب أو صفر');
    const unknownWallet = await call('transfers-close-shift', 'POST', { prev_closing_id: null, sweep_amount: 0, actual_balances: { 999: 10 } });
    assert.strictEqual(unknownWallet.status, 400);
    assert.equal(unknownWallet.body.error, 'المحفظة #999 مش من محافظ التحويلات في الفرع ده');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM transfer_shift_closings').get().c, 0, 'لا تقفيلة بعد الرفض');

    // النجاح: ترحيل 1000 للخزنة مع جرد فعلي
    const cashBefore = walletBal(d, 1);
    const close = await call('transfers-close-shift', 'POST', {
      prev_closing_id: null, sweep_amount: 1000, safe_wallet_id: 1,
      actual_balances: { 1: 5000, 2: 100 }, notes: 'تقفيلة أولى', idempotency_key: 'close-1', username: 'owner',
    });
    assert.strictEqual(close.status, 200, JSON.stringify(close.body));
    assert.strictEqual(close.body.mode, 'closing');
    const c = close.body.closing;
    assert.strictEqual(c.id, 1);
    assert.strictEqual(c.sweep_amount, 1000);
    assert.strictEqual(c.transfers_count, 3);
    assert.strictEqual(c.voided_count, 1);
    assert.strictEqual(c.deferred_count, 1);
    assert.strictEqual(c.cash_wallet_id, 1);
    assert.strictEqual(c.safe_wallet_id, 1);
    assert.strictEqual(c.closed_by, 'owner');
    assert.strictEqual(c.actual_total, 5100);
    assert.strictEqual(c.diff_total, (5000 - cashBefore) + (100 - walletBal(d, 2)), 'الفرق = الفعلي − رصيد السيستم قبل الترحيل');
    assert.ok(c.safe_transaction_id > 0 && c.sweep_movement_id > 0);
    assert.strictEqual(walletBal(d, 1), cashBefore - 1000, 'الكاش نقص بمبلغ الترحيل');
    const sweepMove = d.prepare('SELECT * FROM transfer_wallet_movements WHERE id = ?').get(c.sweep_movement_id);
    assert.strictEqual(sweepMove.ref, 'transfer_closing_1');
    assert.strictEqual(sweepMove.kind, 'out');
    assert.strictEqual(sweepMove.amount, 1000);
    const safeTx = d.prepare('SELECT * FROM safe_transactions WHERE id = ?').get(c.safe_transaction_id);
    assert.strictEqual(safeTx.type, 'deposit');
    assert.strictEqual(safeTx.sub_type, 'transfer_float_return');
    assert.strictEqual(safeTx.amount, 1000);
    assert.strictEqual(safeTx.wallet_id, 1);
    assert.match(safeTx.description, /تقفيلة التحويلات #1/);
    assert.strictEqual(safeTx.affects_capital, 0);
    assert.strictEqual(safeTx.affects_profit, 0);

    const lines = d.prepare('SELECT * FROM transfer_shift_closing_lines WHERE closing_id = 1 ORDER BY id').all();
    assert.strictEqual(lines.length, 5, 'سطر لكل محفظة نشطة');
    const line1 = lines.find((l) => l.wallet_id === 1);
    assert.strictEqual(line1.swept_amount, 1000);
    assert.strictEqual(line1.remaining_balance, line1.closing_balance - 1000);
    assert.strictEqual(line1.actual_balance, 5000);
    assert.strictEqual(line1.diff, 5000 - cashBefore);
    const line2 = lines.find((l) => l.wallet_id === 2);
    assert.strictEqual(line2.swept_amount, 0);
    assert.strictEqual(line2.actual_balance, 100);
    assert.strictEqual(lines.find((l) => l.wallet_id === 4).actual_balance, null, 'غير المجرود null');
    assert.strictEqual(lines.find((l) => l.wallet_id === 4).diff, null);

    // التكرار بنفس المفتاح: نفس التقفيلة بلا كتابة جديدة
    const dup = await call('transfers-close-shift', 'POST', {
      prev_closing_id: null, sweep_amount: 1000, idempotency_key: 'close-1', username: 'owner',
    });
    assert.strictEqual(dup.status, 200);
    assert.strictEqual(dup.body.duplicate, true);
    assert.strictEqual(dup.body.closing.id, 1);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM transfer_shift_closings').get().c, 1);

    // تقفيلة ثانية بنفس prev (null) بعد وجود الأولى → 409
    const stale = await call('transfers-close-shift', 'POST', { prev_closing_id: null, sweep_amount: 0 });
    assert.strictEqual(stale.status, 409);
    assert.match(stale.body.error, /اتعملت تقفيلة تانية/);

    // القوائم والتفاصيل والتقرير بالتقفيلة
    const list = await call('transfers-closings');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.total, 1);
    assert.strictEqual(list.body.closings[0].id, 1);
    const one = await call('transfers-closing?id=1');
    assert.strictEqual(one.status, 200);
    assert.strictEqual(one.body.mode, 'closing');
    assert.strictEqual(one.body.closing.id, 1);
    assert.strictEqual(one.body.lines.length, 5);
    assert.strictEqual(one.body.deposits.totals.count, 2);
    const missing = await call('transfers-closing?id=999');
    assert.strictEqual(missing.status, 404);
    assert.equal(missing.body.error, 'التقفيلة غير موجودة');
    const badId = await call('transfers-closing?id=abc');
    assert.strictEqual(badId.status, 400);
    assert.deepEqual(badId.body, { __raw: 'رقم التقفيلة غير صحيح' }); // posInt نص خام كما الأصل
    const repByClosing = await call('transfers-daily-report?closing_id=1');
    assert.strictEqual(repByClosing.status, 200);
    assert.strictEqual(repByClosing.body.mode, 'closing');
    assert.strictEqual(repByClosing.body.closing.id, 1);
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-8 — سداد التحويلات الآجلة وعكسه
// ══════════════════════════════════════════════════════════════════
test('t-TRF-8: transfers-deferred-debtors وrepay وvoid — الدين ينقص والمحفظة تزيد ثم يرتدّان', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("UPDATE transfer_wallets SET balance = 10000 WHERE id IN (1, 2)").run();
    d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'عميل آجل', '01000000001', 1, 1)").run();
    d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (2, 'بلا دين', '01000000002', 1, 1)").run();
    const def = await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 600, commission: 10,
      from_wallet_id: 2, client_id: 1, username: 'owner',
    });
    assert.strictEqual(def.status, 200);
    const defId = def.body.transfer_id;

    const list = await call('transfers-deferred-debtors');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.clients.length, 1);
    const c1 = list.body.clients[0];
    assert.strictEqual(c1.client_id, 1);
    assert.strictEqual(c1.deferred_count, 1);
    assert.strictEqual(c1.deferred_total, 610);
    assert.strictEqual(c1.repaid_total, 0);
    assert.strictEqual(c1.deferred_remaining, 610);
    assert.strictEqual(c1.balance, 610, 'رصيد العميل المدين = المبلغ + العمولة');
    assert.strictEqual(c1.max_repayable, 610);
    const allList = await call('transfers-deferred-debtors?all=1');
    assert.strictEqual(allList.body.clients.length, 1, 'عميل بلا تحويلات لا يظهر أصلًا');
    const one = await call('transfers-deferred-debtors?client_id=1');
    assert.strictEqual(one.body.client.client_id, 1);
    assert.deepStrictEqual(one.body.repayments, []);
    const missClient = await call('transfers-deferred-debtors?client_id=999');
    assert.strictEqual(missClient.status, 404);
    assert.equal(missClient.body.error, 'العميل غير موجود');
    const badClient = await call('transfers-deferred-debtors?client_id=abc');
    assert.strictEqual(badClient.status, 400);
    assert.deepEqual(badClient.body, { __raw: 'معرف العميل غير صحيح' });

    const zero = await call('transfers-deferred-repay', 'POST', { client_id: 1, amount: 0, wallet_id: 3 });
    assert.strictEqual(zero.status, 400);
    assert.equal(zero.body.error, 'المبلغ لازم يكون أكبر من صفر');
    const noWallet = await call('transfers-deferred-repay', 'POST', { client_id: 1, amount: 50 });
    assert.strictEqual(noWallet.status, 400);
    assert.equal(noWallet.body.error, 'اختار محفظة التحويلات اللي الفلوس دخلت فيها');
    const missingClient = await call('transfers-deferred-repay', 'POST', { client_id: 999, amount: 50, wallet_id: 3 });
    assert.strictEqual(missingClient.status, 404);
    assert.equal(missingClient.body.error, 'العميل غير موجود');
    d.prepare('UPDATE transfer_wallets SET is_active = 0 WHERE id = 4').run();
    const inactive = await call('transfers-deferred-repay', 'POST', { client_id: 1, amount: 50, wallet_id: 4 });
    assert.strictEqual(inactive.status, 404);
    assert.equal(inactive.body.error, 'محفظة التحويلات غير موجودة أو معطلة');
    const over = await call('transfers-deferred-repay', 'POST', { client_id: 1, amount: 9999, wallet_id: 3 });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /أكبر من المسموح سداده \(610\)/);
    assert.strictEqual(walletBal(d, 3), 0, 'لا حركة بعد الرفض');

    const before3 = walletBal(d, 3);
    const repay = await call('transfers-deferred-repay', 'POST', {
      client_id: 1, amount: 300, wallet_id: 3, notes: 'دفعة أولى', idempotency_key: 'repay-1', username: 'owner',
    });
    assert.strictEqual(repay.status, 200, JSON.stringify(repay.body));
    assert.strictEqual(repay.body.repay_id, 1);
    assert.strictEqual(repay.body.amount, 300);
    assert.strictEqual(repay.body.wallet_id, 3);
    assert.strictEqual(repay.body.wallet_balance, before3 + 300);
    assert.strictEqual(repay.body.client_balance, 310, '610 − 300');
    assert.strictEqual(repay.body.deferred_remaining, 310);
    assert.strictEqual(walletBal(d, 3), before3 + 300, 'المحفظة زادت');
    const adj = d.prepare('SELECT * FROM client_adjustments WHERE id = 1').get();
    assert.strictEqual(adj.client_id, 1);
    assert.strictEqual(adj.amount, -300, 'قيد سالب يقلل الدين');
    assert.strictEqual(adj.description, 'سداد تحويل آجل — دخل «انستاباي» — دفعة أولى');
    assert.strictEqual(adj.created_by, 'owner');
    assert.strictEqual(adj.branch_id, 1);
    const mv = d.prepare("SELECT * FROM transfer_wallet_movements WHERE ref = 'deferred_repay_1'").get();
    assert.strictEqual(mv.wallet_id, 3);
    assert.strictEqual(mv.kind, 'in');
    assert.strictEqual(mv.amount, 300);
    assert.strictEqual(mv.note, 'سداد تحويل آجل — عميل آجل — دفعة أولى');
    assert.strictEqual(d.prepare("SELECT * FROM return_request_keys WHERE idempotency_key = 'deferred_repay:repay-1'").get().return_invoice_number, '1');

    const dup = await call('transfers-deferred-repay', 'POST', { client_id: 1, amount: 300, wallet_id: 3, idempotency_key: 'repay-1', username: 'owner' });
    assert.strictEqual(dup.status, 200);
    assert.strictEqual(dup.body.duplicate, true);
    assert.strictEqual(dup.body.repay_id, 1);
    assert.strictEqual(walletBal(d, 3), before3 + 300, 'التكرار لم يزد الرصيد');

    const afterPay = await call('transfers-deferred-debtors?client_id=1');
    assert.strictEqual(afterPay.body.client.repaid_total, 300);
    assert.strictEqual(afterPay.body.client.deferred_remaining, 310);
    assert.strictEqual(afterPay.body.repayments.length, 1);
    assert.strictEqual(afterPay.body.repayments[0].amount, 300);
    assert.strictEqual(afterPay.body.repayments[0].wallet_name, 'انستاباي');
    assert.strictEqual(afterPay.body.repayments[0].voided_at, null);

    const voided = await call('transfers-deferred-repay-void', 'POST', { id: 1, reason: 'خطأ', username: 'owner' });
    assert.strictEqual(voided.status, 200, JSON.stringify(voided.body));
    assert.strictEqual(voided.body.voided, true);
    assert.strictEqual(voided.body.client_balance, 610, 'الدين رجع كاملًا');
    assert.strictEqual(voided.body.deferred_remaining, 610);
    assert.strictEqual(walletBal(d, 3), before3, 'المحفظة رجعت');
    assert.ok(d.prepare('SELECT deleted_at FROM client_adjustments WHERE id = 1').get().deleted_at, 'القيد معكوس soft-delete');
    const vmv = d.prepare("SELECT * FROM transfer_wallet_movements WHERE ref = 'void_deferred_repay_1'").get();
    assert.strictEqual(vmv.kind, 'out');
    assert.strictEqual(vmv.amount, 300);
    assert.match(vmv.note, /عكس سداد تحويل آجل #1 — خطأ/);

    const again = await call('transfers-deferred-repay-void', 'POST', { id: 1, username: 'owner' });
    assert.strictEqual(again.status, 400);
    assert.equal(again.body.error, 'السداد ده اتعكس قبل كده');
    const missVoid = await call('transfers-deferred-repay-void', 'POST', { id: 999 });
    assert.strictEqual(missVoid.status, 404);
    assert.equal(missVoid.body.error, 'السداد غير موجود');

    // بعد العكس: إلغاء التحويل الآجل لم يعد محجوبًا بالسداد
    const delDef = await call('transfer-delete', 'POST', { id: defId, username: 'owner' });
    assert.strictEqual(delDef.status, 200, 'السداد انعكس فالإلغاء مسموح');
    const row = d.prepare('SELECT client_id, voided_client_id FROM money_transfers WHERE id = ?').get(defId);
    assert.strictEqual(row.client_id, null);
    assert.strictEqual(row.voided_client_id, 1, 'العميل محفوظ في عمود الأرشفة');
  });
});

// ══════════════════════════════════════════════════════════════════
// t-TRF-9 — رسائل المحافظ: القائمة والحسم (تجاهل/ربط/إنشاء)
// ══════════════════════════════════════════════════════════════════
test('t-TRF-9: wallet-sms-list وwallet-sms-resolve — اقتراح المطابقة، تجاهل، ربط، إنشاء تحويل', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("UPDATE transfer_wallets SET balance = 10000 WHERE id IN (1, 2)").run();
    // تحويل مستقل الآن بمبلغ 500 — ليكون اقتراحًا للرسالة ذات المبلغ نفسه
    await call('transfer-create', 'POST', {
      transfer_type: 'vodafone_cash', direction: 'deposit', transfer_amount: 500, commission: 10,
      from_wallet_id: 1, to_wallet_id: 2, username: 'owner',
    });
    const nowRow = d.prepare("SELECT datetime('now','localtime') t").get().t;
    const insSms = d.prepare(`INSERT INTO wallet_sms_transfers (dedupe_hash, provider, direction, amount, counterparty, reference_id, balance_after, raw_text, parsed, received_at, status, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'نص', 1, ?, ?, 1)`);
    insSms.run('h1', 'vodafone_cash', 'in', 500, 'عميل سمس', 'REF-500', 4000, nowRow, 'pending');
    insSms.run('h2', 'etisalat_cash', 'in', 555, 'عميل اتصالات', 'REF-555', 2555, nowRow, 'pending');
    insSms.run('h3', 'instapay', 'in', 700, 'عميل انستا', 'REF-700', 2000, nowRow, 'pending');
    insSms.run('h4', 'orange_cash', 'out', 200, 'عميل أورنج', 'REF-200', 100, nowRow, 'pending');
    insSms.run('h5', 'etisalat_cash', 'in', null, 'بلا مبلغ', 'REF-NULL', null, nowRow, 'pending');

    const pending = await call('wallet-sms-list');
    assert.strictEqual(pending.status, 200);
    assert.strictEqual(pending.body.ok, true);
    assert.strictEqual(pending.body.rows.length, 5);
    const sms1 = pending.body.rows.find((r) => r.id === 1);
    assert.strictEqual(sms1.matched_wallet.name, 'فودافون كاش', 'مطابقة المزوّد باسم المحفظة');
    assert.ok(sms1.suggestion, 'اقتراح تحويل بنفس المبلغ خلال ±15 دقيقة');
    assert.strictEqual(sms1.suggestion.transfer_amount, 500);
    assert.ok(sms1.suggested_confidence >= 80, `ثقة عالية: ${sms1.suggested_confidence}`);
    const sms2 = pending.body.rows.find((r) => r.id === 2);
    assert.strictEqual(sms2.matched_wallet.name, 'اتصالات كاش');
    assert.strictEqual(sms2.suggestion, null, 'لا تحويل بنفس المبلغ');
    assert.strictEqual(sms2.suggested_confidence, 0);
    assert.deepStrictEqual(pending.body.counts, [{ status: 'pending', c: 5 }]);

    const badAction = await call('wallet-sms-resolve', 'POST', { id: 1, action: 'explode' });
    assert.strictEqual(badAction.status, 400);
    assert.equal(badAction.body.error, 'إجراء غير معروف: explode');
    const missing = await call('wallet-sms-resolve', 'POST', { id: 999, action: 'ignore' });
    assert.strictEqual(missing.status, 404);
    assert.equal(missing.body.error, 'الرسالة غير موجودة');

    // تجاهل
    const ignore = await call('wallet-sms-resolve', 'POST', { id: 4, action: 'ignore' });
    assert.strictEqual(ignore.status, 200);
    assert.deepStrictEqual(ignore.body, { ok: true, ignored: true });
    const sms4 = d.prepare('SELECT status, reviewed_by FROM wallet_sms_transfers WHERE id = 4').get();
    assert.strictEqual(sms4.status, 'ignored');
    assert.strictEqual(sms4.reviewed_by, 'owner');
    const ignoreAgain = await call('wallet-sms-resolve', 'POST', { id: 4, action: 'ignore' });
    assert.strictEqual(ignoreAgain.status, 400);
    assert.equal(ignoreAgain.body.error, 'الرسالة تمت مراجعتها بالفعل');

    // ربط
    const linkMissing = await call('wallet-sms-resolve', 'POST', { id: 3, action: 'link', transfer_id: 999 });
    assert.strictEqual(linkMissing.status, 404);
    assert.equal(linkMissing.body.error, 'التحويل غير موجود');
    const link = await call('wallet-sms-resolve', 'POST', { id: 3, action: 'link', transfer_id: 1, confidence: 0.9 });
    assert.strictEqual(link.status, 200);
    assert.deepStrictEqual(link.body, { ok: true, linked: true, transfer_id: 1 });
    const sms3 = d.prepare('SELECT status, matched_transfer_id, match_confidence, reviewed_by FROM wallet_sms_transfers WHERE id = 3').get();
    assert.strictEqual(sms3.status, 'linked');
    assert.strictEqual(sms3.matched_transfer_id, 1);
    assert.strictEqual(sms3.match_confidence, 0.9);

    // إنشاء من رسالة: بلا وجهة مرفوض
    const noTo = await call('wallet-sms-resolve', 'POST', { id: 1, action: 'create', from_wallet_id: 1 });
    assert.strictEqual(noTo.status, 400);
    assert.equal(noTo.body.error, 'يجب تحديد محفظتين مختلفتين');
    const nullAmount = await call('wallet-sms-resolve', 'POST', { id: 5, action: 'create', from_wallet_id: 1, to_wallet_id: 2 });
    assert.strictEqual(nullAmount.status, 400);
    assert.equal(nullAmount.body.error, 'المبلغ غير صالح — عدّله يدوياً');

    const b1 = walletBal(d, 1), b2 = walletBal(d, 2);
    const create = await call('wallet-sms-resolve', 'POST', { id: 1, action: 'create', from_wallet_id: 1, to_wallet_id: 2, customer_name: 'عميل سمس' });
    assert.strictEqual(create.status, 200, JSON.stringify(create.body));
    assert.strictEqual(create.body.created, true);
    assert.strictEqual(create.body.commission, 10, 'عمولة vodafone 500 → 10');
    const newId = create.body.transfer_id;
    const mt = d.prepare('SELECT * FROM money_transfers WHERE id = ?').get(newId);
    assert.strictEqual(mt.transfer_type, 'vodafone_cash');
    assert.strictEqual(mt.direction, 'deposit');
    assert.strictEqual(mt.transfer_amount, 500);
    assert.strictEqual(mt.commission, 10);
    assert.strictEqual(mt.customer_name, 'عميل سمس');
    assert.strictEqual(mt.customer_phone, 'عميل سمس', 'هاتف العميل من طرف الرسالة');
    assert.strictEqual(mt.notes, 'من رسالة محفظة (SMS #1)');
    assert.strictEqual(mt.independent, 1);
    assert.strictEqual(mt.username, 'owner');
    assert.strictEqual(walletBal(d, 1), b1 - 500 + 10);
    assert.strictEqual(walletBal(d, 2), b2 + 500);
    const sms1After = d.prepare('SELECT status, matched_transfer_id, reviewed_by FROM wallet_sms_transfers WHERE id = 1').get();
    assert.strictEqual(sms1After.status, 'created');
    assert.strictEqual(sms1After.matched_transfer_id, newId);
    assert.strictEqual(sms1After.reviewed_by, 'owner');

    const after = await call('wallet-sms-list');
    assert.strictEqual(after.body.rows.length, 2, 'تبقّت رسالتان معلّقتان (sms2 بلا اقتراح، sms5 بلا مبلغ)');
    assert.deepStrictEqual(after.body.rows.map((r) => r.id).sort(), [2, 5]);
    const createdList = await call('wallet-sms-list?status=created');
    assert.strictEqual(createdList.body.rows.length, 1);
    const ignoredList = await call('wallet-sms-list?status=ignored');
    assert.strictEqual(ignoredList.body.rows.length, 1);
  });
});
