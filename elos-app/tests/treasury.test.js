'use strict';

/**
 * 📊 تقارير الخزنة والتقفيل الشهري وقفل الفترة.
 *
 * المرجع: `D:\elos-full\db.js` — 676 (`safeMonthSnapshot`) · 19283
 * (`safe-reconciliation`) · 19396 (`safe-report`) · 32456 · 32496 · 32559
 * و`db/safe-period-lock.js`.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · **اللقطة متّسقة**: `opening + in − out = closing` لكل محفظة، والختامي
 *     لشهر = افتتاحي الشهر التالي (وإلا انكسرت السلسلة بصمت).
 *   · **شهر لم يخلص لا يُقفَل**: القفل يقفل كل حركة تاريخها ≤ آخر يوم مقفول،
 *     فتقفيل الشهر الجاري كان سيمنع الإدخال العادي فورًا.
 *   · **الحارس يعمل فعلًا**: حذف حركة داخل شهر مقفول يرفض من الـtrigger لا من
 *     الكود — وهذا ما يجعل اللقطة صادقة بعد سنة.
 *   · **الفتح من الأحدث للأقدم**: فتح شهر في النص يترك شهورًا بعده مبنية على
 *     افتتاحي يمكن أن يتغيّر.
 *   · **التدقيق يمسك الفروق**: محفظة سالبة، انحراف رصيد مورد، تحويل داخلي
 *     غير متوازن، ومراجع يتيمة — كلها تُبلَّغ لا تُخفى.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { SafeReportBackend } = require('../src/backend/safe-report');
const { SafeBackend } = require('../src/backend/safe');
const { SupplierBackend } = require('../src/backend/suppliers');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-treasury-');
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
  const safeReport = new SafeReportBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'mgr', password: 'mgr-1234', role: 'manager' });

  const wallet = (name, type, isDefault = 0) => Number(d.prepare(
    'INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, ?, 1, 1)'
  ).run(name, type, isDefault).lastInsertRowid);
  const cashW = wallet('الخزنة النقدية', 'cash', 1);
  const bankW = wallet('البنك', 'bank', 1);

  const ctx = {
    app, slice, settings, views, safe, suppliers, safeReport, auth,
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

  /** حركة خزنة بتاريخ صريح — لبناء شهر ماضٍ بلا العبث بالساعة. */
  const tx = (type, amount, date, extra = {}) => Number(d.prepare(`
    INSERT INTO safe_transactions(type, amount, category, description, wallet_type, wallet_id,
      branch_id, created_at, sub_type, reference_type)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    type, amount, extra.category || 'اختبار', extra.description || 'حركة',
    extra.wallet_type || 'cash', extra.wallet_id === undefined ? cashW : extra.wallet_id,
    `${date} 10:00:00`, extra.sub_type || null, extra.reference_type || null
  ).lastInsertRowid);

  const monthOf = (offset) => d.prepare(
    "SELECT strftime('%Y-%m', date('now','localtime','start of month', ?)) AS m"
  ).get(offset).m;
  const dayIn = (month, day) => `${month}-${String(day).padStart(2, '0')}`;

  try {
    return await fn({
      app, d, call, sid, mid, safeReport, cashW, bankW, tx, monthOf, dayIn,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════
// المعاينة والقائمة
// ══════════════════════════════════════════════════════════════════

test('t-TRS-1: المعاينة — الشهر الجاري غير قابل للتقفيل، والماضي قابل', async () => {
  await fresh(async ({ call, monthOf }) => {
    const thisMonth = monthOf('+0 month');
    const prev = monthOf('-1 month');

    const cur = await call(`safe-month-closings?month=${thisMonth}&preview=1`);
    assert.strictEqual(cur.status, 200, JSON.stringify(cur.body));
    assert.strictEqual(cur.body.not_finished, true, 'الشهر الجاري لم ينتهِ');
    assert.strictEqual(cur.body.closable, false);

    const past = await call(`safe-month-closings?month=${prev}&preview=1`);
    assert.strictEqual(past.status, 200, JSON.stringify(past.body));
    assert.strictEqual(past.body.closable, true);
    assert.strictEqual(past.body.not_finished, false);
    assert.strictEqual(past.body.period_from, `${prev}-01`);
    assert.strictEqual(past.body.period_to, past.body.period_to);
    assert.match(past.body.period_to, /^\d{4}-\d{2}-\d{2}$/);
  });
});

test('t-TRS-2: القائمة الفارغة تعطي شهرًا مقترحًا = الشهر السابق', async () => {
  await fresh(async ({ call, monthOf }) => {
    const res = await call('safe-month-closings');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body.closings, []);
    assert.strictEqual(res.body.suggested_month, monthOf('-1 month'));
    assert.strictEqual(res.body.locked_until, null, 'لا تقفيلة ⇒ لا قفل');
  });
});

// ══════════════════════════════════════════════════════════════════
// التقفيل
// ══════════════════════════════════════════════════════════════════

test('t-TRS-3: التقفيل — لقطة متّسقة، والختامي يصير افتتاحي الشهر التالي', async () => {
  await fresh(async ({ call, tx, monthOf, dayIn }) => {
    const m1 = monthOf('-2 month');
    const m2 = monthOf('-1 month');

    // الشهر الأول: إيداع 1000، سحب 300 ⇒ ختامي 700
    tx('deposit', 1000, dayIn(m1, 3));
    tx('withdrawal', 300, dayIn(m1, 9));
    // الشهر الثاني: إيداع 200، مصروف 100 ⇒ افتتاحي 700، ختامي 800
    tx('deposit', 200, dayIn(m2, 4));
    tx('expense', 100, dayIn(m2, 11), { category: 'كهرباء', sub_type: 'operating_expense' });

    const c1 = await call('safe-month-close', 'POST', { month: m1 });
    assert.strictEqual(c1.status, 200, JSON.stringify(c1.body));
    const s1 = c1.body.closing;
    assert.strictEqual(s1.opening_total, 0);
    assert.strictEqual(s1.in_total, 1000);
    assert.strictEqual(s1.out_total, 300);
    assert.strictEqual(s1.closing_total, 700, 'اللقطة = الافتتاحي + الداخل − الخارج');
    assert.strictEqual(s1.branch_id, 1);

    const c2 = await call('safe-month-close', 'POST', { month: m2 });
    assert.strictEqual(c2.status, 200, JSON.stringify(c2.body));
    const s2 = c2.body.closing;
    assert.strictEqual(s2.opening_total, 700, 'افتتاحي الثاني = ختامي الأول');
    assert.strictEqual(s2.closing_total, 800);
    assert.strictEqual(s2.opening_mismatch, 0);
    assert.strictEqual(c2.body.opening_mismatch, false);

    const list = await call('safe-month-closings');
    assert.strictEqual(list.body.closings.length, 2);
    assert.strictEqual(list.body.closings[0].month, m2, 'الأحدث أولًا');
    assert.ok(Array.isArray(list.body.closings[0].by_wallet), 'التفكيك يُقرأ لا يبقى نصًّا');
  });
});

test('t-TRS-4: التقفيل — شهر لم يخلص ٤٠٠، وشهر مقفول ٤٠٩، وغير المدير ٤٠٣', async () => {
  await fresh(async ({ call, monthOf, mid }) => {
    const thisMonth = monthOf('+0 month');
    const prev = monthOf('-1 month');

    const cur = await call('safe-month-close', 'POST', { month: thisMonth });
    assert.strictEqual(cur.status, 400, JSON.stringify(cur.body));
    assert.match(cur.body.error, /ماخلصش/);

    const bad = await call('safe-month-close', 'POST', { month: '2026-1' });
    assert.strictEqual(bad.status, 400);
    assert.match(bad.body.error, /YYYY-MM/);

    const ok = await call('safe-month-close', 'POST', { month: prev });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    const dup = await call('safe-month-close', 'POST', { month: prev });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    assert.match(dup.body.error, /متقفّل أصلاً/);

    const denied = await call('safe-month-close', 'POST', { month: monthOf('-2 month') }, mid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));
  });
});

test('t-TRS-5: الحارس — حركة داخل شهر مقفول لا تُحذف ولا تُعدَّل', async () => {
  await fresh(async ({ call, d, tx, monthOf, dayIn }) => {
    const prev = monthOf('-1 month');
    const id = tx('deposit', 500, dayIn(prev, 5));

    const closed = await call('safe-month-close', 'POST', { month: prev });
    assert.strictEqual(closed.status, 200, JSON.stringify(closed.body));

    // الحارس على الجدول — الرفض من الـtrigger لا من الكود.
    assert.throws(
      () => d.prepare('DELETE FROM safe_transactions WHERE id = ?').run(id),
      /الفترة مقفولة/,
      'حذف حركة داخل شهر مقفول مرفوض'
    );
    assert.throws(
      () => d.prepare('UPDATE safe_transactions SET amount = 1 WHERE id = ?').run(id),
      /الفترة مقفولة/,
      'تعديل حركة داخل شهر مقفول مرفوض'
    );

    assert.strictEqual(d.prepare('SELECT amount a FROM safe_transactions WHERE id = ?').get(id).a, 500);
    const locked = await call('safe-month-closings');
    assert.strictEqual(locked.body.locked_until, closed.body.closing.period_to);
  });
});

// ══════════════════════════════════════════════════════════════════
// فتح الشهر
// ══════════════════════════════════════════════════════════════════

test('t-TRS-6: الفتح — بسبب مكتوب، ومن الأحدث للأقدم، ويعيد الحركة للحياة', async () => {
  await fresh(async ({ call, d, tx, monthOf, dayIn, mid }) => {
    const m1 = monthOf('-2 month');
    const m2 = monthOf('-1 month');
    tx('deposit', 400, dayIn(m1, 2));
    tx('deposit', 100, dayIn(m2, 2));

    const c1 = await call('safe-month-close', 'POST', { month: m1 });
    const c2 = await call('safe-month-close', 'POST', { month: m2 });
    assert.strictEqual(c1.status, 200);
    assert.strictEqual(c2.status, 200);

    const id1 = c1.body.closing.id;

    const denied = await call('safe-month-reopen', 'POST', { id: id1, reason: 'تصحيح' }, mid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));

    const shortReason = await call('safe-month-reopen', 'POST', { id: id1, reason: 'خط' });
    assert.strictEqual(shortReason.status, 400, JSON.stringify(shortReason.body));
    assert.match(shortReason.body.error, /سبب/);

    const order = await call('safe-month-reopen', 'POST', { id: id1, reason: 'تصحيح قيد قديم' });
    assert.strictEqual(order.status, 409, JSON.stringify(order.body));
    assert.match(order.body.error, new RegExp(m2), 'يطلب الأحدث أولًا');

    const open2 = await call('safe-month-reopen', 'POST', { id: c2.body.closing.id, reason: 'مراجعة الحساب' });
    assert.strictEqual(open2.status, 200, JSON.stringify(open2.body));
    assert.ok(open2.body.closing.reopened_at);
    assert.strictEqual(open2.body.closing.reopened_by, 'owner');
    assert.strictEqual(open2.body.locked_until, c1.body.closing.period_to, 'القفل يرجع لتقفيلة m1');

    const open1 = await call('safe-month-reopen', 'POST', { id: id1, reason: 'تصحيح قيد قديم' });
    assert.strictEqual(open1.status, 200, JSON.stringify(open1.body));
    assert.strictEqual(open1.body.locked_until, null, 'لا تقفيلة سارية ⇒ لا قفل');

    const again = await call('safe-month-reopen', 'POST', { id: id1, reason: 'مكرر' });
    assert.strictEqual(again.status, 409);
    assert.match(again.body.error, /مفتوح أصلاً/);

    // بعد الفتح: الحركة صارت قابلة للمسح فعلًا (الحارس لا يرى تقفيلة سارية).
    const row = d.prepare("SELECT id FROM safe_transactions WHERE date(created_at) = ? LIMIT 1").get(dayIn(m1, 2));
    d.prepare('DELETE FROM safe_transactions WHERE id = ?').run(row.id);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions WHERE id = ?').get(row.id).c, 0);
  });
});

test('t-TRS-7: فرق العدّ — يُسجَّل حركة حقيقية بتاريخ اليوم، ويفتح الشهر يشيلها', async () => {
  await fresh(async ({ call, d, tx, monthOf, dayIn }) => {
    const prev = monthOf('-1 month');
    tx('deposit', 1000, dayIn(prev, 7));

    const closed = await call('safe-month-close', 'POST', {
      month: prev, counted_total: 950, record_variance: true,
    });
    assert.strictEqual(closed.status, 200, JSON.stringify(closed.body));
    assert.strictEqual(closed.body.variance_recorded, true);
    assert.strictEqual(closed.body.closing.variance, -50, 'الفعلي ٩٥٠ − الدفتري ١٠٠٠');

    const vt = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'safe_month_closing'"
    ).get();
    assert.ok(vt, 'حركة العجز مكتوبة');
    assert.strictEqual(vt.type, 'expense');
    assert.strictEqual(vt.amount, 50);
    assert.strictEqual(vt.sub_type, 'month_close_variance');
    assert.strictEqual(vt.wallet_type, 'cash');
    assert.strictEqual(
      d.prepare("SELECT date(created_at) d FROM safe_transactions WHERE id = ?").get(vt.id).d,
      d.prepare("SELECT date('now','localtime') d").get().d,
      'بتاريخ اليوم لا بتاريخ الشهر المقفول'
    );
    assert.strictEqual(
      Number(d.prepare('SELECT variance_tx_id v FROM safe_month_closings WHERE id = ?')
        .get(closed.body.closing.id).v),
      vt.id
    );

    const reopened = await call('safe-month-reopen', 'POST', {
      id: closed.body.closing.id, reason: 'العدّ كان غلط',
    });
    assert.strictEqual(reopened.status, 200, JSON.stringify(reopened.body));
    assert.ok(
      d.prepare('SELECT deleted_at FROM safe_transactions WHERE id = ?').get(vt.id).deleted_at,
      'حركة الفرق تُمسح عند الفتح'
    );
  });
});

// ══════════════════════════════════════════════════════════════════
// التدقيق
// ══════════════════════════════════════════════════════════════════

test('t-TRS-8: التدقيق — نظيف على خزنة سليمة، ويمسك السالب والانحراف', async () => {
  await fresh(async ({ call, d, tx, cashW }) => {
    const clean = await call('safe-reconciliation');
    assert.strictEqual(clean.status, 200, JSON.stringify(clean.body));
    assert.strictEqual(clean.body.clean, true, JSON.stringify(clean.body.issues));
    assert.strictEqual(clean.body.total_balance, 0);
    assert.strictEqual(clean.body.sum_wallets, 0);
    assert.deepStrictEqual(clean.body.summary, { high: 0, medium: 0, low: 0 });

    // محفظة سالبة: لا تُنتَج بالراوت (الحارس يرفض)، ولا تُنتَج بالكتابة المباشرة
    // أيضًا لأن `trg_safe_negative_block` يعمل على INSERT. الطريق الوحيد الذي
    // يجعلها موجودة في الواقع هو سياسة المنتج نفسها `allow_warn` — نُشغّلها
    // كما يشغّلها المستخدم من الإعدادات، ثم يُطلب من التدقيق أن يمسك النتيجة.
    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'safeNegativePolicy','allow_warn','safe')").run();
    tx('withdrawal', 200, '2020-01-05');
    const neg = await call('safe-reconciliation');
    assert.strictEqual(neg.body.clean, false);
    assert.ok(neg.body.summary.high >= 1);
    assert.ok(
      neg.body.issues.some((i) => i.severity === 'high' && /سالب/.test(i.message)),
      JSON.stringify(neg.body.issues)
    );
    assert.strictEqual(neg.body.wallets.find((w) => w.id === cashW).balance, -200);

    // انحراف رصيد مورد: العمود المخزّن لا يطابق دفتره.
    d.prepare("INSERT INTO suppliers (name, balance, opening_balance, branch_id) VALUES ('مورد منحرف', 500, 100, 1)").run();
    const drift = await call('safe-reconciliation');
    assert.ok(drift.body.supplier_drift.length === 1);
    assert.strictEqual(drift.body.supplier_drift[0].stored, 500);
    assert.strictEqual(drift.body.supplier_drift[0].derived, 100);
    assert.strictEqual(drift.body.supplier_drift[0].diff, 400);
    assert.ok(drift.body.issues.some((i) => /رصيد المورد/.test(i.message)));
  });
});

test('t-TRS-9: التدقيق — تحويل داخلي غير متوازن ومرجع يتيم', async () => {
  await fresh(async ({ call, tx }) => {
    // رجل تحويل بلا توأمها: إيداع داخلي ٣٠٠ بلا سحب مقابل.
    tx('deposit', 300, '2020-02-02', { sub_type: 'internal_transfer' });
    const res = await call('safe-reconciliation');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.ok(
      res.body.issues.some((i) => /غير متوازنة/.test(i.message)),
      JSON.stringify(res.body.issues)
    );
    assert.strictEqual(res.body.internal_transfers.deposits, 300);
    assert.strictEqual(res.body.internal_transfers.withdrawals, 0);
  });
});

// ══════════════════════════════════════════════════════════════════
// التقرير
// ══════════════════════════════════════════════════════════════════

test('t-TRS-10: التقرير — مجاميع ويومي وفئات ومقارنة بمدى مساوٍ', async () => {
  await fresh(async ({ call, tx, d }) => {
    const today = d.prepare("SELECT date('now','localtime') d").get().d;
    const yesterday = d.prepare("SELECT date('now','localtime','-1 day') d").get().d;

    // اليوم: إيداع ٥٠٠، مصروف ٢٠٠ (فئة معرّفة)، سداد مورد ١٠٠، تحويل داخلي ٧٠
    tx('deposit', 500, today);
    tx('expense', 200, today, { category: 'كهرباء', sub_type: 'operating_expense' });
    tx('withdrawal', 100, today, { category: 'سداد موردين', sub_type: 'supplier_payment' });
    tx('deposit', 70, today, { sub_type: 'internal_transfer' });
    tx('withdrawal', 70, today, { sub_type: 'internal_transfer' });
    // أمس: إيداع ١٠٠
    tx('deposit', 100, yesterday);

    const rep = await call(`safe-report?from=${today}&to=${today}`);
    assert.strictEqual(rep.status, 200, JSON.stringify(rep.body));
    assert.deepStrictEqual(rep.body.period, { from: today, to: today });
    // التحويل الداخلي مستبعد من الطرفين
    assert.strictEqual(rep.body.totals.in, 500);
    assert.strictEqual(rep.body.totals.out, 300);
    assert.strictEqual(rep.body.totals.net, 200);
    // `count` يعدّ **كل** الصفوف داخل المدى (٥)، بينما `in`/`out` يستبعدان
    // رجلَي التحويل الداخلي — نفس سلوك `safeFlowSelect` عندهم بالحرف.
    assert.strictEqual(rep.body.totals.count, 5, 'العدّاد لكل الصفوف ولو استُبعد التحويل من الطرفين');
    assert.strictEqual(rep.body.totals.expenses, 200, 'السداد ليس مصروف تشغيل');

    const withGroups = await call(`safe-report?from=${today}&to=${today}&group=day,category`);
    assert.strictEqual(withGroups.body.by_day.length, 1);
    assert.strictEqual(withGroups.body.by_day[0].day, today);
    assert.strictEqual(withGroups.body.by_day[0].net, 200);

    const exp = withGroups.body.expenses_by_category;
    assert.strictEqual(exp.length, 1, 'المصروف وحده في تصنيف المصروفات');
    // الفئة تُقرأ من `sub_type` قبل `category` — نفس ترتيب الأصل.
    assert.strictEqual(exp[0].category, 'operating_expense');
    assert.strictEqual(exp[0].total, 200);

    const outflow = withGroups.body.outflow_by_category;
    assert.strictEqual(outflow.length, 2, 'الخارج كله: مصروف + سداد');
    assert.strictEqual(outflow.find((r) => r.category === 'supplier_payment').is_expense, 0);
    assert.strictEqual(outflow.find((r) => r.category === 'operating_expense').is_expense, 1);

    const inflow = withGroups.body.inflow_by_category;
    assert.strictEqual(inflow.length, 1);
    assert.strictEqual(inflow[0].total, 500);

    const cmp = await call(`safe-report?from=${today}&to=${today}&compare=1`);
    assert.strictEqual(cmp.body.compare.period.from, yesterday);
    assert.strictEqual(cmp.body.compare.period.to, yesterday);
    assert.strictEqual(cmp.body.compare.totals.in, 100, 'المدى السابق بطول واحد');
  });
});

test('t-TRS-11: التقرير — فلتر المحفظة، والمدى الافتراضي هو اليوم', async () => {
  await fresh(async ({ call, tx, d, cashW, bankW }) => {
    const today = d.prepare("SELECT date('now','localtime') d").get().d;
    tx('deposit', 300, today, { wallet_id: cashW, wallet_type: 'cash' });
    tx('deposit', 900, today, { wallet_id: bankW, wallet_type: 'bank' });

    const all = await call(`safe-report?from=${today}&to=${today}`);
    assert.strictEqual(all.body.totals.in, 1200);

    const cash = await call(`safe-report?from=${today}&to=${today}&wallet_id=${cashW}`);
    assert.strictEqual(cash.body.totals.in, 300, 'الفلتر يخص محفظة واحدة');
    assert.strictEqual(cash.body.wallet_id, String(cashW));

    const noParams = await call('safe-report');
    assert.strictEqual(noParams.status, 200);
    assert.deepStrictEqual(noParams.body.period, { from: today, to: today });
    assert.strictEqual(noParams.body.totals.in, 1200);
  });
});
