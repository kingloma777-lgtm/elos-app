'use strict';

/**
 * 🔍 فحص سلامة دفتر النقد — `db.js:5133` → `db/wallet-guard.js:281`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **الخمسة فحوص** تظهر بأنواعها وشدّتها الصحيحة، والدفتر النظيف `ok:true`.
 *   · **السماحية وحدة نقدية كاملة** (`moneyEps` = 0.01 لمصر) لا نصفها:
 *     رصيد -0.006 **لا** يُبلَّغ. استبدالها بـ`moneyEpsilon` (0.005) يقلب
 *     النتيجة، وهذا اختبار على السلوك لا على رقم.
 *   · **الفرع**: صفوف فرع آخر لا تُحصى ولا تُبلَّغ — الحارس على فرع الجهاز.
 *   · **المدير وحده**، والحالة 200 مع `ok:false` (تقرير لا عملية).
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-ic-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'BR2','فرع ثانٍ',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const csid = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  // كتابة صفوف فرع آخر تتطلب علم `applying` (حارس الملكية M141).
  const otherBranch = (fn) => {
    d.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
    try { return fn(); } finally { d.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); }
  };

  const wallet = (id, name, type = 'cash', branch = 1) => otherBranch(() => d.prepare(
    `INSERT INTO payment_wallets (id, name, type, is_active, is_default, branch_id)
     VALUES (?, ?, ?, 1, 0, ?)`
  ).run(id, name, type, branch));

  let seq = 0;
  const entry = (extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    extra.kind || 'in',
    extra.amount === undefined ? 100 : extra.amount,
    extra.ref === undefined ? `REF-${++seq}` : extra.ref,
    extra.note || null,
    extra.wallet_type === undefined ? 'cash' : extra.wallet_type,
    extra.wallet_id === undefined ? null : extra.wallet_id,
    extra.user_id === undefined ? null : extra.user_id,
    extra.username || null,
    extra.branch || 1,
    extra.created_at || '2026-12-01 10:00:00'
  ));

  try {
    return await fn({ app, d, call, sid, csid, wallet, entry, otherBranch });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-IC-1: دفتر نظيف ⇒ ok:true وبلا مشاكل', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'الخزنة النقدية');
    entry({ amount: 500, wallet_id: 1, user_id: null });

    const res = await call('integrity-check');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    // user_id فارغ ⇒ مشكلة info واحدة، لكن لا critical ولا warning آخر.
    assert.strictEqual(res.body.ok, false);
    assert.deepStrictEqual(res.body.issues.map((i) => i.type), ['null_user_id']);
    assert.strictEqual(res.body.issues[0].severity, 'info');
    assert.strictEqual(res.body.issues[0].count, 1);
    assert.ok(typeof res.body.checkedAt === 'string' && res.body.checkedAt.length > 0);

    // وبعد ضبط user_id يصبح الدفتر نظيفًا تمامًا.
    await fresh(async ({ call: c2, wallet: w2, entry: e2 }) => {
      w2(1, 'الخزنة النقدية');
      e2({ amount: 500, wallet_id: 1, user_id: 7 });
      const clean = await c2('integrity-check');
      assert.strictEqual(clean.body.ok, true, JSON.stringify(clean.body));
      assert.deepStrictEqual(clean.body.issues, []);
    });
  });
});

test('t-IC-2: محفظة برصيد سالب ⇒ critical برصيدها الحقيقي', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'الخزنة النقدية');
    wallet(2, 'خزنة الفرع', 'cash');

    entry({ kind: 'in', amount: 100, wallet_id: 2, user_id: 7 });
    entry({ kind: 'out', amount: 250, wallet_id: 2, user_id: 7 });

    const res = await call('integrity-check');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, false);

    const neg = res.body.issues.filter((i) => i.type === 'negative_balance');
    assert.strictEqual(neg.length, 1, JSON.stringify(res.body.issues));
    assert.strictEqual(neg[0].severity, 'critical');
    assert.strictEqual(neg[0].walletId, 2);
    assert.strictEqual(neg[0].walletName, 'خزنة الفرع');
    assert.strictEqual(Number(neg[0].balance), -150);
    assert.match(neg[0].message, /رصيدها سالب: -150\.00/);
  });
});

test('t-IC-3: السماحية وحدة نقدية كاملة — -0.006 لا يُبلَّغ', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'الخزنة النقدية');
    // رصيد = 100 - 100.006 = -0.006، سالب أصغر من 0.01: الأصل
    // `HAVING balance < -0.01` فلا يبلّغه.
    entry({ kind: 'in', amount: 100, wallet_id: 1, user_id: 7 });
    entry({ kind: 'out', amount: 100.006, wallet_id: 1, user_id: 7 });

    const res = await call('integrity-check');
    const neg = res.body.issues.filter((i) => i.type === 'negative_balance');
    assert.strictEqual(neg.length, 0, 'رصيد -0.006 أصغر من وحدة نقدية ⇒ لا مشكلة');

    // وعند تجاوز الوحدة يُبلَّغ — الحدّ نفسه لا نطاق حوله.
    entry({ kind: 'out', amount: 0.02, wallet_id: 1, user_id: 7 });
    const after = await call('integrity-check');
    const neg2 = after.body.issues.filter((i) => i.type === 'negative_balance');
    assert.strictEqual(neg2.length, 1, 'رصيد -0.026 يتجاوز الوحدة ⇒ يُبلَّغ');
  });
});

test('t-IC-4: حركات بلا wallet_id ⇒ warning بعدّها', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'الخزنة النقدية');
    entry({ amount: 10, wallet_id: null, user_id: 7 });
    entry({ amount: 20, wallet_id: null, user_id: 7 });
    entry({ amount: 30, wallet_id: 1, user_id: 7 });

    const res = await call('integrity-check');
    const w = res.body.issues.find((i) => i.type === 'null_wallet_id');
    assert.ok(w, JSON.stringify(res.body.issues));
    assert.strictEqual(w.severity, 'warning');
    assert.strictEqual(w.count, 2);
  });
});

test('t-IC-5: wallet_id يشير لمحفظة غير موجودة ⇒ orphaned warning', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'الخزنة النقدية');
    entry({ amount: 40, wallet_id: 999, user_id: 7 });   // لا محفظة بهذا المعرّف

    const res = await call('integrity-check');
    const o = res.body.issues.find((i) => i.type === 'orphaned_wallet_id');
    assert.ok(o, JSON.stringify(res.body.issues));
    assert.strictEqual(o.severity, 'warning');
    assert.strictEqual(o.count, 1);
  });
});

test('t-IC-6: التكرار المحتمل داخل ثانيتين ⇒ info، وخارجها لا', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'الخزنة النقدية');

    // زوج متطابق داخل 1.5 ثانية ⇒ يُبلَّغ.
    entry({ kind: 'in', amount: 75, ref: 'SAME', wallet_id: 1, user_id: 7, created_at: '2026-12-01 10:00:00' });
    entry({ kind: 'in', amount: 75, ref: 'SAME', wallet_id: 1, user_id: 7, created_at: '2026-12-01 10:00:01' });

    const res = await call('integrity-check');
    const dup = res.body.issues.find((i) => i.type === 'potential_duplicates');
    assert.ok(dup, JSON.stringify(res.body.issues));
    assert.strictEqual(dup.severity, 'info');
    assert.strictEqual(dup.count, 1);

    // نفس المبلغ والمرجع بفارق 3 ثوانٍ ⇒ ليس تكرارًا.
    await fresh(async ({ call: c2, wallet: w2, entry: e2 }) => {
      w2(1, 'الخزنة النقدية');
      e2({ kind: 'in', amount: 75, ref: 'SAME', wallet_id: 1, user_id: 7, created_at: '2026-12-01 10:00:00' });
      e2({ kind: 'in', amount: 75, ref: 'SAME', wallet_id: 1, user_id: 7, created_at: '2026-12-01 10:00:03' });
      const r2 = await c2('integrity-check');
      assert.strictEqual(r2.body.issues.filter((i) => i.type === 'potential_duplicates').length, 0);
    });
  });
});

test('t-IC-7: الفحص على فرع الجهاز — صفوف فرع آخر لا تُحصى', async () => {
  await fresh(async ({ call, wallet, entry }) => {
    wallet(1, 'خزنة الفرع الأول');
    wallet(2, 'خزنة الفرع الثاني', 'cash', 2);

    // فرعنا: نظيف تمامًا.
    entry({ kind: 'in', amount: 100, wallet_id: 1, user_id: 7, branch: 1 });
    // فرع آخر: سالب وبلا wallet_id — لا يجوز أن يظهر في تقريرنا.
    entry({ kind: 'out', amount: 900, wallet_id: 2, user_id: 7, branch: 2 });
    entry({ kind: 'in', amount: 5, wallet_id: null, user_id: 7, branch: 2 });

    const res = await call('integrity-check');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, true, JSON.stringify(res.body.issues));
    assert.deepStrictEqual(res.body.issues, []);
  });
});

test('t-IC-8: المدير وحده — الكاشير يُرفض', async () => {
  await fresh(async ({ call, wallet, entry, csid }) => {
    wallet(1, 'الخزنة النقدية');
    entry({ amount: 10, wallet_id: 1, user_id: 7 });

    const asCashier = await call('integrity-check', 'GET', null, csid);
    assert.strictEqual(asCashier.status, 403, JSON.stringify(asCashier.body));
    assert.ok(asCashier.body.error, 'رسالة رفض واضحة');

    const asAdmin = await call('integrity-check');
    assert.strictEqual(asAdmin.status, 200);
  });
});
