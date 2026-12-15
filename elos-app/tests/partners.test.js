'use strict';

/**
 * 👥 الشركاء — الاستثمار والمسحوب الشهري والتوزيع وكشف الحساب.
 *
 * المرجع: `D:\elos-full\db.js` — 16417-17600 · `db/partner-draws.js`.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · **الاستثمار يمرّ بالخزنة**: إضافة شريك بمبلغ تكتب إيداعًا في
 *     `safe_transactions` **و** قيدًا في دفتره. الرقم على الشريك وحده رصيد وهمي.
 *   · **الاستثمار لا يُعدَّل من `partners-update`**: الزيادة من معاملة جديدة
 *     وإلا صار للشريك رصيد بلا قيد.
 *   · **الحذف يرفض رصيدًا مفتوحًا**: صافي ≠ ٠ = حسابات لم تُسوَّ.
 *   · **الصافي هو ما يُدفع**: المسحوبات تحت الحساب تُخصم من النصيب، والزيادة
 *     تُرحَّل على التوزيع القادم — ولا تُصفَّر.
 *   · **الدفع هو الذي يخرج المال**: التأكيد استحقاق لا كاش، ودفع مرتين مرفوض.
 *   · **الإلغاء يعيد المسحوبات للسوق**: خصم توزيع ملغي كان سيضيع للأبد.
 *   · **الكشف لا يعدّ التوزيع مرتين**: صفّ الدفتر + صفّ التوزيع لنفس الحدث.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { PartnerBackend } = require('../src/backend/partners');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-partners-');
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
  const partners = new PartnerBackend({ db: app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // محفظة الكاش الافتراضية — قيد الاستثمار يحتاجها.
  d.prepare(
    "INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)"
  ).run();

  const ctx = {
    app, slice, settings, views, partners, auth,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    // 4.3.1 parity: some input errors are raw text (e.g. 'name_required'),
    // not JSON — keep them as the string body instead of throwing here.
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed };
  };

  const safeOut = () => Number(d.prepare(
    "SELECT COALESCE(SUM(CASE WHEN type IN ('deposit','sale') THEN amount ELSE -amount END), 0) v FROM safe_transactions WHERE deleted_at IS NULL"
  ).get().v) || 0;

  const addPartner = async (body) => {
    const r = await call('partners-add', 'POST', body);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body.id;
  };

  const monthOf = (offset) => d.prepare(
    "SELECT strftime('%Y-%m', date('now','localtime','start of month', ?)) AS m"
  ).get(offset).m;

  try {
    return await fn({
      app, d, call, partners, addPartner, safeOut, monthOf,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════
// الإضافة والتعديل والحذف
// ══════════════════════════════════════════════════════════════════

test('t-PRT-1: إضافة شريك باستثمار تكتب إيداعًا في الخزنة وقيدًا في دفتره', async () => {
  await fresh(async ({ d, call, addPartner, safeOut }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 60, investment_amount: 50000 });

    const p = d.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    assert.strictEqual(p.name, 'أسامة');
    assert.strictEqual(p.investment_amount, 50000);
    assert.strictEqual(p.status, 'active');

    const safe = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'partner' AND reference_id = ?"
    ).get(id);
    assert.ok(safe, 'قيد الخزنة مكتوب');
    assert.strictEqual(safe.type, 'deposit');
    assert.strictEqual(safe.sub_type, 'partner_investment');
    assert.strictEqual(safe.amount, 50000);
    assert.strictEqual(safe.affects_capital, 1, 'رأس مال لا ربح');
    assert.strictEqual(safe.affects_profit, 0);
    assert.strictEqual(safe.created_by, 'owner');
    assert.strictEqual(safeOut(), 50000, 'الخزنة زادت بالمبلغ');

    const ledger = d.prepare(
      "SELECT * FROM partner_transactions WHERE partner_id = ? AND type = 'investment'"
    ).get(id);
    assert.ok(ledger, 'قيد الدفتر مكتوب');
    assert.strictEqual(ledger.amount, 50000);

    const list = await call('partners');
    assert.strictEqual(list.body.length, 1);
  });
});

test('t-PRT-2: مجموع النسب لا يتجاوز ١٠٠، والنسبة خارج ٠..١٠٠ مرفوضة', async () => {
  await fresh(async ({ call, addPartner }) => {
    await addPartner({ name: 'أ', share_percentage: 60 });

    const over = await call('partners-add', 'POST', { name: 'ب', share_percentage: 50 });
    assert.strictEqual(over.status, 400, JSON.stringify(over.body));
    assert.match(over.body.error, /يتجاوز 100/);

    const neg = await call('partners-add', 'POST', { name: 'ج', share_percentage: -5 });
    assert.strictEqual(neg.status, 400);
    assert.match(neg.body.error, /بين 0 و 100/);

    const noName = await call('partners-add', 'POST', { share_percentage: 10 });
    assert.strictEqual(noName.status, 400);
    assert.strictEqual(noName.body, 'name_required', 'raw-text parity error, not JSON');

    const ok = await call('partners-add', 'POST', { name: 'ب', share_percentage: 40 });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  });
});

test('t-PRT-3: التعديل لا يمسّ مبلغ الاستثمار، ويحرس مجموع النسب', async () => {
  await fresh(async ({ d, call, addPartner }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 10000 });

    const upd = await call('partners-update', 'POST', {
      id, name: 'أسامة محمد', share_percentage: 50, investment_amount: 999999,
    });
    assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));

    const p = d.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    assert.strictEqual(p.name, 'أسامة محمد');
    assert.strictEqual(p.investment_amount, 10000, 'الاستثمار لا يُعدَّل من هنا');

    // شريك تاني ٣٠٪ ⇒ المجموع ٨٠٪، ثم رفع الأول إلى ٨٠٪ يصنع ١١٠٪
    await addPartner({ name: 'شريك تاني', share_percentage: 30 });

    const clash = await call('partners-update', 'POST', { id, share_percentage: 80 });
    assert.strictEqual(clash.status, 400, JSON.stringify(clash.body));
    assert.match(clash.body.error, /يتجاوز 100/);

    const fits = await call('partners-update', 'POST', { id, share_percentage: 70 });
    assert.strictEqual(fits.status, 200, JSON.stringify(fits.body), '٧٠ + ٣٠ = ١٠٠ مسموحة');

    const ghost = await call('partners-update', 'POST', { id: 9999, name: 'x' });
    assert.strictEqual(ghost.status, 404);
  });
});

test('t-PRT-4: الحذف يرفض رصيدًا مفتوحًا، وforce يمرّره، والسجل النقدي يبقى', async () => {
  await fresh(async ({ d, call, addPartner }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 5000 });

    const blocked = await call('partners-delete', 'POST', { id });
    assert.strictEqual(blocked.status, 400, JSON.stringify(blocked.body));
    assert.match(blocked.body.error, /رصيد مفتوح/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM partners WHERE id = ?').get(id).c, 1);

    const forced = await call('partners-delete', 'POST', { id, force: true });
    assert.strictEqual(forced.status, 200, JSON.stringify(forced.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM partners WHERE id = ?').get(id).c, 0);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM partner_transactions WHERE partner_id = ?").get(id).c, 0,
      'دفتر الشريك يُحذف'
    );
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'partner' AND reference_id = ?").get(id).c, 1,
      'قيد الخزنة يبقى سجلًا دائمًا لما دخل فعلًا'
    );

    // صفر رصيد ⇒ حذف بلا force
    const balanced = await addPartner({ name: 'متوازن', share_percentage: 10 });
    const del = await call('partners-delete', 'POST', { id: balanced });
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
  });
});

// ══════════════════════════════════════════════════════════════════
// المعاملات
// ══════════════════════════════════════════════════════════════════

test('t-PRT-5: معاملة استثمار تزيد الرصيد وسحب ينقصه، والمرادف profit_share مقبول', async () => {
  await fresh(async ({ d, call, addPartner, safeOut }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50 });

    const inv = await call('partner-transaction-add', 'POST', {
      partner_id: id, type: 'investment', amount: 20000,
    });
    assert.strictEqual(inv.status, 200, JSON.stringify(inv.body));
    assert.strictEqual(safeOut(), 20000);

    const wd = await call('partner-transaction-add', 'POST', {
      partner_id: id, type: 'withdrawal', amount: 3000, description: 'سحب شخصي',
    });
    assert.strictEqual(wd.status, 200, JSON.stringify(wd.body));
    assert.strictEqual(safeOut(), 17000);

    const p = d.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    assert.strictEqual(p.investment_amount, 20000);
    assert.strictEqual(p.total_withdrawals, 3000);

    const outRow = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'partner_transaction' AND reference_id = ?"
    ).get(wd.body.id);
    assert.strictEqual(outRow.type, 'withdrawal');
    assert.strictEqual(outRow.sub_type, 'partner_withdrawal');
    assert.strictEqual(outRow.category, 'سحب شريك');
    assert.match(outRow.description, /سحب شخصي/);

    // المرادف القديم
    const alias = await call('partner-transaction-add', 'POST', {
      partner_id: id, type: 'profit_share', amount: 500,
    });
    assert.strictEqual(alias.status, 200, JSON.stringify(alias.body));
    assert.strictEqual(
      d.prepare('SELECT type FROM partner_transactions WHERE id = ?').get(alias.body.id).type,
      'profit_distribution'
    );

    const badType = await call('partner-transaction-add', 'POST', {
      partner_id: id, type: 'unknown', amount: 10,
    });
    assert.strictEqual(badType.status, 400);

    const ghost = await call('partner-transaction-add', 'POST', {
      partner_id: 9999, type: 'investment', amount: 10,
    });
    assert.strictEqual(ghost.status, 404);

    const list = await call(`partner-transactions?partner_id=${id}`);
    assert.strictEqual(list.body.length, 3);
    assert.strictEqual(list.body[0].id, alias.body.id, 'الأحدث أولًا');
  });
});

test('t-PRT-6: معاملة بتوزيع لا تكتب قيد خزنة — الاستحقاق ليس كاشًا', async () => {
  await fresh(async ({ d, call, addPartner, safeOut }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50 });
    d.prepare(
      "INSERT INTO partner_profit_distributions(partner_id, month, total_share, status) VALUES (?, '2026-01', 1000, 'pending')"
    ).run(id);
    const distId = Number(d.prepare('SELECT MAX(id) m FROM partner_profit_distributions').get().m);

    const res = await call('partner-transaction-add', 'POST', {
      partner_id: id, type: 'profit_distribution', amount: 1000, distribution_id: distId,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(safeOut(), 0, 'لا كاش يخرج عند الاستحقاق');
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'partner_transaction'").get().c, 0
    );
  });
});

// ══════════════════════════════════════════════════════════════════
// المسحوب الشهري
// ══════════════════════════════════════════════════════════════════

test('t-PRT-7: إعداد المسحوب الشهري والمستحق اليوم', async () => {
  await fresh(async ({ call, addPartner, d }) => {
    // استثمار كافٍ: صرف المسحوب يكتب سحبًا في الخزنة، وحارس الرصيد السالب
    // يرفضه لو الخزنة فارغة (سلوك الأصل نفسه).
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 10000 });

    const noAmount = await call('partner-monthly-draw-set', 'POST', {
      partner_id: id, enabled: true, amount: 0, day: 5,
    });
    assert.strictEqual(noAmount.status, 400);

    const badDay = await call('partner-monthly-draw-set', 'POST', {
      partner_id: id, enabled: true, amount: 2000, day: 40,
    });
    assert.strictEqual(badDay.status, 400);

    const ok = await call('partner-monthly-draw-set', 'POST', {
      partner_id: id, enabled: true, amount: 2000, day: 1,
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    const row = d.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    assert.strictEqual(row.monthly_draw_enabled, 1);
    assert.strictEqual(row.monthly_draw_amount, 2000);
    assert.strictEqual(row.monthly_draw_day, 1);

    // يوم ١ = مستحق دائمًا (اليوم ≥ ١)
    const due = await call('partner-draws-due');
    assert.strictEqual(due.status, 200, JSON.stringify(due.body));
    assert.strictEqual(due.body.length, 1);
    assert.strictEqual(due.body[0].partner_id, id);
    assert.strictEqual(due.body[0].amount, 2000);
    assert.strictEqual(due.body[0].due, true);
    assert.match(due.body[0].due_date, /^\d{4}-\d{2}-01$/);

    // بعد الصرف لا يبقى مستحقًا
    const paid = await call('partner-draw-pay', 'POST', { partner_id: id });
    assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));
    const after = await call('partner-draws-due');
    assert.deepStrictEqual(after.body, [], 'لا مستحق بعد الصرف');
  });
});

test('t-PRT-8: صرف المسحوب — قيد خزنة خارج، ومرة واحدة لكل شهر', async () => {
  await fresh(async ({ d, call, addPartner, safeOut, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 10000 });
    await call('partner-monthly-draw-set', 'POST', { partner_id: id, enabled: true, amount: 2000, day: 1 });

    const pay = await call('partner-draw-pay', 'POST', { partner_id: id, notes: 'كاش' });
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    assert.strictEqual(pay.body.amount, 2000);
    assert.strictEqual(pay.body.month, monthOf('+0 month'));
    assert.strictEqual(safeOut(), 8000, 'الخزنة نقصت بالمبلغ');

    const ledger = d.prepare('SELECT * FROM partner_transactions WHERE id = ?').get(pay.body.id);
    assert.strictEqual(ledger.type, 'withdrawal');
    assert.strictEqual(ledger.draw_month, monthOf('+0 month'));
    assert.match(ledger.description, /مسحوب شهري تحت الحساب/);

    const safe = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'partner_transaction' AND reference_id = ?"
    ).get(pay.body.id);
    assert.strictEqual(safe.sub_type, 'partner_profit_payout');
    assert.strictEqual(safe.category, 'مسحوب شريك تحت الحساب');

    const dup = await call('partner-draw-pay', 'POST', { partner_id: id });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    assert.match(dup.body.error, /اتصرف قبل كده/);

    const zero = await call('partner-draw-pay', 'POST', {
      partner_id: id, month: monthOf('-1 month'), amount: 0,
    });
    assert.strictEqual(zero.status, 400);

    const badMonth = await call('partner-draw-pay', 'POST', { partner_id: id, month: '2026-13' });
    assert.strictEqual(badMonth.status, 400);

    const list = await call(`partner-draws?partner_id=${id}`);
    assert.strictEqual(list.body.length, 1);
    assert.strictEqual(list.body[0].amount, 2000);
  });
});

test('t-PRT-9: إلغاء المسحوب يعكس الخزنة، والمخصوم في توزيع يُرفض', async () => {
  await fresh(async ({ d, call, addPartner, safeOut, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 10000 });

    const pay = await call('partner-draw-pay', 'POST', { partner_id: id, amount: 1500 });
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    assert.strictEqual(safeOut(), 8500);

    const cancel = await call('partner-draw-cancel', 'POST', { id: pay.body.id });
    assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
    assert.strictEqual(safeOut(), 10000, 'الفلوس رجعت للخزنة');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM partner_transactions WHERE id = ?').get(pay.body.id).c, 0);
    assert.strictEqual(
      Number(d.prepare('SELECT total_withdrawals t FROM partners WHERE id = ?').get(id).t), 0,
      'المسحوبات نقصت'
    );

    // مسحوب خُصم في توزيع: الإلغاء مرفوض
    const pay2 = await call('partner-draw-pay', 'POST', { partner_id: id, month: monthOf('-1 month'), amount: 800 });
    assert.strictEqual(pay2.status, 200, JSON.stringify(pay2.body));
    d.prepare(
      "INSERT INTO partner_profit_distributions(partner_id, month, total_share, status, draws_deducted, net_payable) VALUES (?, ?, 2000, 'pending', 800, 1200)"
    ).run(id, monthOf('+0 month'));
    const distId = Number(d.prepare('SELECT MAX(id) m FROM partner_profit_distributions').get().m);
    d.prepare('UPDATE partner_transactions SET settled_distribution_id = ? WHERE id = ?').run(distId, pay2.body.id);

    const blocked = await call('partner-draw-cancel', 'POST', { id: pay2.body.id });
    assert.strictEqual(blocked.status, 400, JSON.stringify(blocked.body));
    assert.match(blocked.body.error, /اتخصم في توزيع/);
  });
});

// ══════════════════════════════════════════════════════════════════
// التوزيع
// ══════════════════════════════════════════════════════════════════

test('t-PRT-10: تأكيد التوزيع — استحقاق لا كاش، ويخصم المسحوبات من النصيب', async () => {
  await fresh(async ({ d, call, addPartner, safeOut, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 20000 });
    const month = monthOf('-1 month');

    // مسحوبان في **شهرين مختلفين** — المسحوب الشهري مرة واحدة لكل شهر بحكم
    // التصميم (حارس `draw_month`)، فمحاولة صرف ثانٍ في نفس الشهر ٤٠٩.
    await call('partner-draw-pay', 'POST', { partner_id: id, month: monthOf('-2 month'), amount: 500 });
    await call('partner-draw-pay', 'POST', { partner_id: id, month, amount: 300 });
    assert.strictEqual(safeOut(), 19200);

    const conf = await call('partner-confirm-distribution', 'POST', {
      month,
      distributions: [{ partner_id: id, total_share: 5000, devices_profit: 8000 }],
    });
    assert.strictEqual(conf.status, 200, JSON.stringify(conf.body));
    assert.strictEqual(conf.body.results[0].status, 'created');
    const distId = conf.body.results[0].distribution_id;

    const dist = d.prepare('SELECT * FROM partner_profit_distributions WHERE id = ?').get(distId);
    assert.strictEqual(dist.status, 'pending');
    assert.strictEqual(dist.total_share, 5000);
    assert.strictEqual(dist.draws_deducted, 800);
    assert.strictEqual(dist.carry_in, 0);
    assert.strictEqual(dist.net_payable, 4200, 'النصيب − المسحوبات');

    assert.strictEqual(safeOut(), 19200, 'التأكيد لا يخرج كاشًا');
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM partner_transactions WHERE settled_distribution_id = ?').get(distId).c,
      2, 'المسحوبان اتقفلوا على التوزيع'
    );

    // تأكيد ثانٍ لنفس الشهر: already_exists بلا صفّ جديد
    const again = await call('partner-confirm-distribution', 'POST', {
      month, distributions: [{ partner_id: id, total_share: 5000 }],
    });
    assert.strictEqual(again.body.results[0].status, 'already_exists');
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM partner_profit_distributions WHERE partner_id = ?').get(id).c, 1
    );

    const noList = await call('partner-confirm-distribution', 'POST', { month });
    assert.strictEqual(noList.status, 400);
    assert.match(noList.body.error, /distributions_required/);
  });
});

test('t-PRT-11: دفع التوزيع يخرج الصافي فقط، ومرة واحدة، وبلا ازدواج قيد', async () => {
  await fresh(async ({ d, call, addPartner, safeOut, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 20000 });
    const month = monthOf('-1 month');
    await call('partner-draw-pay', 'POST', { partner_id: id, month, amount: 800 });

    const conf = await call('partner-confirm-distribution', 'POST', {
      month, distributions: [{ partner_id: id, total_share: 5000 }],
    });
    const distId = conf.body.results[0].distribution_id;
    assert.strictEqual(safeOut(), 19200);

    const pay = await call('partner-distribution-pay', 'POST', { id: distId });
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    assert.deepStrictEqual(pay.body, { ok: true }, '4.3.1 parity: pay returns {ok:true} only; net is in DB/safe below');
    assert.strictEqual(safeOut(), 15000, 'خرج ٤٢٠٠ فقط');

    const dist = d.prepare('SELECT * FROM partner_profit_distributions WHERE id = ?').get(distId);
    assert.strictEqual(dist.status, 'paid');
    assert.strictEqual(dist.paid_amount, 4200);
    assert.ok(dist.paid_at);

    const safe = d.prepare(
      "SELECT * FROM safe_transactions WHERE reference_type = 'partner_distribution' AND reference_id = ?"
    ).get(distId);
    assert.strictEqual(safe.amount, 4200);
    assert.strictEqual(safe.sub_type, 'partner_profit_payout');
    assert.strictEqual(safe.category, 'توزيع أرباح شريك');

    const again = await call('partner-distribution-pay', 'POST', { id: distId });
    assert.strictEqual(again.status, 400);
    assert.match(again.body.error, /already_paid/);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE reference_type = 'partner_distribution' AND reference_id = ?").get(distId).c,
      1, 'قيد واحد لا اثنان'
    );

    // الصافي ≤ ٠ ⇒ مدفوع بلا كاش
    const id2 = await addPartner({ name: 'ثاني', share_percentage: 20, investment_amount: 5000 });
    const m2 = monthOf('-2 month');
    await call('partner-draw-pay', 'POST', { partner_id: id2, month: m2, amount: 3000 });
    const c2 = await call('partner-confirm-distribution', 'POST', {
      month: m2, distributions: [{ partner_id: id2, total_share: 1000 }],
    });
    const d2 = c2.body.results[0].distribution_id;
    const before = safeOut();
    const p2 = await call('partner-distribution-pay', 'POST', { id: d2 });
    assert.strictEqual(p2.status, 200, JSON.stringify(p2.body));
    assert.deepStrictEqual(p2.body, { ok: true }, '4.3.1 parity: no paid_amount/cash_out fields');
    assert.strictEqual(
      d.prepare('SELECT paid_amount FROM partner_profit_distributions WHERE id = ?').get(d2).paid_amount, 0);
    assert.strictEqual(safeOut(), before, 'لا كاش يخرج والمسحوبات غطّت النصيب');
  });
});

test('t-PRT-12: الدَّين المرحّل — صافي سالب يُرحَّل على الشهر التالي', async () => {
  await fresh(async ({ d, call, addPartner, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 50000 });

    // شهر ١: مسحوب ٣٠٠٠ ونصيب ١٠٠٠ ⇒ صافي ‎−٢٠٠٠
    const m1 = monthOf('-3 month');
    await call('partner-draw-pay', 'POST', { partner_id: id, month: m1, amount: 3000 });
    const c1 = await call('partner-confirm-distribution', 'POST', {
      month: m1, distributions: [{ partner_id: id, total_share: 1000 }],
    });
    const d1 = d.prepare('SELECT * FROM partner_profit_distributions WHERE id = ?')
      .get(c1.body.results[0].distribution_id);
    assert.strictEqual(d1.net_payable, -2000, 'السالب لا يُصفَّر');

    // شهر ٢: نصيب ٥٠٠٠، لا مسحوبات جديدة ⇒ مرحّل ٢٠٠٠
    const m2 = monthOf('-2 month');
    const c2 = await call('partner-confirm-distribution', 'POST', {
      month: m2, distributions: [{ partner_id: id, total_share: 5000 }],
    });
    const d2 = d.prepare('SELECT * FROM partner_profit_distributions WHERE id = ?')
      .get(c2.body.results[0].distribution_id);
    assert.strictEqual(d2.carry_in, 2000, 'الدَّين رُحّل');
    assert.strictEqual(d2.net_payable, 3000);
  });
});

test('t-PRT-13: إلغاء التوزيع يعيد المسحوبات للسوق، والمدفوع لا يُلغى', async () => {
  await fresh(async ({ d, call, addPartner, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 20000 });
    const month = monthOf('-1 month');
    const pay = await call('partner-draw-pay', 'POST', { partner_id: id, month, amount: 700 });

    const conf = await call('partner-confirm-distribution', 'POST', {
      month, distributions: [{ partner_id: id, total_share: 2000 }],
    });
    const distId = conf.body.results[0].distribution_id;

    const cancel = await call('partner-distribution-cancel', 'POST', { id: distId });
    assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
    assert.strictEqual(
      d.prepare('SELECT status FROM partner_profit_distributions WHERE id = ?').get(distId).status, 'cancelled'
    );
    assert.strictEqual(
      d.prepare('SELECT COUNT(*) c FROM partner_transactions WHERE distribution_id = ?').get(distId).c, 0,
      'صفّ الاستحقاق يُحذف'
    );
    assert.strictEqual(
      d.prepare('SELECT settled_distribution_id s FROM partner_transactions WHERE id = ?').get(pay.body.id).s,
      null, 'المسحوب رجع غير مسوّى ليُخصم في التوزيع القادم'
    );

    // مدفوع ⇒ لا إلغاء
    const c2 = await call('partner-confirm-distribution', 'POST', {
      month: monthOf('-2 month'), distributions: [{ partner_id: id, total_share: 1000 }],
    });
    const d2 = c2.body.results[0].distribution_id;
    await call('partner-distribution-pay', 'POST', { id: d2 });
    const blocked = await call('partner-distribution-cancel', 'POST', { id: d2 });
    assert.strictEqual(blocked.status, 400);
    assert.match(blocked.body.error, /cannot_cancel_paid/);

    // ملغي ⇒ لا دفع
    const payCancelled = await call('partner-distribution-pay', 'POST', { id: distId });
    assert.strictEqual(payCancelled.status, 400);
    assert.match(payCancelled.body.error, /ملغي/);
  });
});

// ══════════════════════════════════════════════════════════════════
// كشف الحساب
// ══════════════════════════════════════════════════════════════════

test('t-PRT-14: كشف الحساب — رصيد جارٍ صحيح، والتوزيع مرة واحدة لا مرتين', async () => {
  await fresh(async ({ call, addPartner, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 10000 });
    await call('partner-transaction-add', 'POST', { partner_id: id, type: 'withdrawal', amount: 2000 });

    const month = monthOf('-1 month');
    const conf = await call('partner-confirm-distribution', 'POST', {
      month, distributions: [{ partner_id: id, total_share: 3000 }],
    });
    const distId = conf.body.results[0].distribution_id;
    await call('partner-distribution-pay', 'POST', { id: distId });

    const st = await call(`partner-statement?id=${id}`);
    assert.strictEqual(st.status, 200, JSON.stringify(st.body));
    assert.strictEqual(st.body.partner.name, 'أسامة');
    assert.deepStrictEqual(st.body.partner.shares, {
      devices: 0, accessories: 0, repair_parts: 0, repairs: 0, transfers: 0, other: 0, all: 0,
    });

    // ٣ صفوف: استثمار + سحب + توزيع مدفوع (لا صفّ الاستحقاق).
    // ⚠️ الترتيب بين السحب والتوزيع يتبع الطابع الزمني ثم المعرّف — وكلاهما
    //    حدث اليوم، فالتعويل على الترتيب الدقيق هشّ. المعنى هو **العدد**
    //    والرصيد الجاري، لا ترتيب حدثين في الثانية نفسها.
    assert.strictEqual(st.body.rows.length, 3, JSON.stringify(st.body.rows.map((r) => r.type)));
    assert.deepStrictEqual(
      [...st.body.rows.map((r) => r.type)].sort(),
      ['distribution', 'investment', 'withdrawal'],
      'ثلاثة أنواع بلا تكرار — صفّ الاستحقاق مستبعَد'
    );
    assert.strictEqual(st.body.rows[0].type, 'investment', 'الاستثمار أولًا (أقدم)');
    assert.strictEqual(st.body.rows[0].balance, 10000);
    assert.strictEqual(st.body.rows[2].balance, 5000, 'الرصيد الختامي بعد الثلاثة');
    const distRow = st.body.rows.find((r) => r.type === 'distribution');
    assert.strictEqual(distRow.direction, 'out');
    assert.match(distRow.label, /توزيع أرباح/);

    assert.strictEqual(st.body.summary.investments, 10000);
    assert.strictEqual(st.body.summary.withdrawals, 2000);
    assert.strictEqual(st.body.summary.distributions_paid, 3000);
    assert.strictEqual(st.body.summary.closing_balance, 5000);
    assert.strictEqual(st.body.summary.column_balance, 5000, 'مطابق لأعمدة الشريك');

    const ghost = await call('partner-statement?id=9999');
    assert.strictEqual(ghost.status, 404);
  });
});

test('t-PRT-15: كشف الحساب — فترة برصيد افتتاحي، والمعلّق خارج الرصيد', async () => {
  await fresh(async ({ d, call, addPartner, monthOf }) => {
    const id = await addPartner({ name: 'أسامة', share_percentage: 50, investment_amount: 10000 });

    // استثمار إضافي بتاريخ قديم ⇒ يجب أن يظهر في الافتتاحي لا في الحركة
    d.prepare(`
      INSERT INTO partner_transactions(partner_id, type, amount, description, created_at)
      VALUES (?, 'investment', 4000, 'قديم', '2020-01-10 10:00:00')
    `).run(id);

    // توزيع معلّق: التزام لا حركة
    d.prepare(
      "INSERT INTO partner_profit_distributions(partner_id, month, total_share, status, net_payable) VALUES (?, '2026-02', 900, 'pending', 900)"
    ).run(id);

    const st = await call(`partner-statement?id=${id}&from=2021-01-01&to=2030-12-31`);
    assert.strictEqual(st.status, 200, JSON.stringify(st.body));
    // الاستثمار القديم (٢٠٢٠) قبل الفترة ⇒ افتتاحي ٤٠٠٠.
    // والاستثمار الافتتاحي (١٠٠٠٠) كُتب اليوم ⇒ داخل الفترة، لا في الافتتاحي.
    assert.strictEqual(st.body.opening_balance, 4000, 'الحركات قبل الفترة تصير افتتاحيًا');
    assert.strictEqual(st.body.rows.length, 1, 'الاستثمار الجاري داخل الفترة');
    assert.strictEqual(st.body.rows[0].amount, 10000);
    assert.strictEqual(st.body.summary.closing_balance, 14000);
    assert.strictEqual(st.body.summary.pending_distributions, 900, 'المعلّق معلَن خارج الرصيد');
    assert.strictEqual(st.body.pending.length, 1);
    assert.strictEqual(st.body.pending[0].month, '2026-02');

    const full = await call(`partner-statement?id=${id}`);
    assert.strictEqual(full.body.opening_balance, 0);
    assert.strictEqual(full.body.rows.length, 2, 'بلا فترة: الاستثماران');
  });
});
