'use strict';

/**
 * 💸 المديونيات وتذكير الواتساب — `db.js:29237-29446` · `db/debt-reminder.js`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **الرقم واحد**: رصيد صف المديونية = `clientBalanceSQL` نفسه، لا معادلة
 *     ثانية. والمُصفّى `balance > DEBT_EPS` لا `!= 0` (دائن لا يُطالب).
 *   · **الملخّص على الكل لا على الصفحة** — تغيير `pageSize` لا يغيّر الإجمالي.
 *   · **الفرز والاتجاه** كما في الأصل: الافتراضي `balance desc`، والاسم `asc`.
 *   · **الإرسال لصاحب المحل وحده** (`requireAdmin` — الدور لا الصلاحية).
 *   · **بوابة الواتساب قبل أي كتابة**: بلا اتصال ⇒ 409 `wa_not_ready`، ولا
 *     صف واحد يُكتب في الطابور. و`dry_run` يمرّ لأنه لا يرسل.
 *   · **التخطيط على السيرفر**: الرقم غير الصالح، والمعلّق، وفترة المنع،
 *     والرقم المكرّر — كلها أسباب رفض مفهومة لا 500.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { ClientBackend } = require('../src/backend/clients');
const { DebtorBackend } = require('../src/backend/debtors');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { clientBalanceSQL } = require('../src/main/balance-sql');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-debt-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'country','EG','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const clients = new ClientBackend({ db: app });
  const debtors = new DebtorBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  // دور غير مدير — `requireAdmin` يفحص الدور لا الصلاحية.
  auth.createUser({ username: 'manager1', password: 'manager-1234', role: 'manager' });

  const ctx = {
    app, slice, settings, views, clients, debtors, auth,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const vid = auth.login({ username: 'manager1', password: 'manager-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  const addClient = async (name, phone = null) => {
    const res = await call('clients-add', 'POST', { name, phone });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body.id;
  };

  const debit = async (clientId, amount) => {
    const res = await call('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: clientId, amount, effect: 'increase', description: 'دين',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  };

  const balanceOf = (clientId) => Number(d.prepare(
    `SELECT ${clientBalanceSQL('c')} AS b FROM clients c WHERE c.id = ?`
  ).get(clientId).b) || 0;

  try {
    return await fn({
      app, d, call, sid, vid, debtors, addClient, debit, balanceOf,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-DBT-1: القائمة — رصيد العميل نفسه، المدينون فقط، والملخّص على الكل لا على الصفحة', async () => {
  await fresh(async ({ call, addClient, debit, balanceOf }) => {
    const a = await addClient('مدين كبير', '01000000001');
    const b = await addClient('مدين صغير', '01000000002');
    const c = await addClient('بلا دين', '01000000003');
    const e = await addClient('دائن', '01000000004');
    await debit(a, 900);
    await debit(b, 100);
    await debit(e, 50);
    await call('account-adjustment-add', 'POST', {
      account_type: 'client', account_id: e, amount: 200, effect: 'decrease',
    });

    const res = await call('debtors');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const ids = res.body.data.map((r) => r.id);
    assert.deepStrictEqual(ids, [a, b], 'المدينون فقط، الأعلى رصيدًا أولًا');
    assert.ok(!ids.includes(c), 'صفر ليس مديونية');
    assert.ok(!ids.includes(e), 'دائن لا يُطالب');

    // الرصيد في الصف = الرصيد المشتق نفسه
    assert.strictEqual(res.body.data[0].balance, balanceOf(a));
    assert.strictEqual(res.body.summary.debtors_count, 2);
    assert.strictEqual(res.body.summary.total_debt, 1000);

    // الترقيم لا يغيّر الملخّص
    const page2 = await call('debtors?page=2&pageSize=1');
    assert.strictEqual(page2.body.data.length, 1);
    assert.strictEqual(page2.body.data[0].id, b);
    assert.strictEqual(page2.body.summary.total_debt, 1000, 'الملخّص على الكل');
    assert.strictEqual(page2.body.total, 2);
  });
});

test('t-DBT-2: القائمة — الفرز والاتجاه، وحالة الرقم والتذكير على كل صف', async () => {
  await fresh(async ({ d, call, addClient, debit }) => {
    const a = await addClient('باسم', '01000000011');
    const b = await addClient('أحمد', '01000000012');
    const c = await addClient('بلا رقم', null);
    await debit(a, 300);
    await debit(b, 300);
    await debit(c, 300);

    const byName = await call('debtors?sort=name&dir=asc');
    assert.strictEqual(byName.status, 200);
    // ترتيب عربي: «أحمد» قبل «باسم»
    assert.deepStrictEqual(byName.body.data.map((r) => r.name), ['أحمد', 'باسم', 'بلا رقم']);

    const noPhone = byName.body.data.find((r) => r.id === c);
    assert.strictEqual(noPhone.phone_ok, false);
    assert.strictEqual(byName.body.summary.no_phone_count, 1);

    const withPhone = byName.body.data.find((r) => r.id === a);
    assert.strictEqual(withPhone.phone_ok, true);
    assert.strictEqual(withPhone.phone_e164, '201000000011', 'يُطبَّع دوليًا بلا +');
    assert.strictEqual(withPhone.own_branch, true);
    assert.strictEqual(withPhone.pending_reminder, false);

    // تذكير مُرسل سابقًا ⇒ فترة منع تُحسب من `sent_at` نفسه
    d.prepare(`INSERT INTO whatsapp_send_queue(phone_e164, origin, status, client_id, sent_at)
      VALUES ('201000000011', 'debt_reminder', 'sent', ?, datetime('now','localtime','-1 day'))`).run(a);
    const cd = await call('debtors');
    const row = cd.body.data.find((r) => r.id === a);
    assert.strictEqual(row.in_cooldown, true);
    assert.ok(row.cooldown_until, 'نهاية المنع معلنة');
    assert.strictEqual(cd.body.summary.in_cooldown_count, 1);
  });
});

test('t-DBT-3: البحث العربي المُطبَّع — «احمد» يجد «أحمد»', async () => {
  await fresh(async ({ call, addClient, debit }) => {
    const a = await addClient('أحمد محمود', '01000000021');
    await debit(a, 250);
    const b = await addClient('سامي', '01000000022');
    await debit(b, 250);

    const res = await call(`debtors?q=${encodeURIComponent('احمد')}`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.data.length, 1);
    assert.strictEqual(res.body.data[0].id, a);
  });
});

test('t-DBT-4: الإرسال لصاحب المحل وحده — طبقتان: البوابة ثم الدور', async () => {
  await fresh(async ({ d, call, addClient, debit, vid, debtors }) => {
    const a = await addClient('مدين', '01000000031');
    await debit(a, 100);

    // ١) البوابة: المدير (قراءة فقط على clients) يُرفض قبل أن يصل المعالج
    const gate = await call('debtors/remind', 'POST', { client_ids: [a], dry_run: true }, vid);
    assert.strictEqual(gate.status, 403, JSON.stringify(gate.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM whatsapp_send_queue').get().c, 0);

    // ٢) الدور: جلسة تملك صلاحية القراءة لكن ليست `admin` — يرفضها المعالج
    const url = new URL('elos-db://debtors/remind');
    assert.throws(
      () => debtors.remind({ client_ids: [a], dry_run: true }, url, { role: 'manager', userId: 2, username: 'm' }),
      (e) => e.code === 'E_FORBIDDEN' && /صاحب المحل/.test(e.message),
      'الدور لا الصلاحية'
    );
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM whatsapp_send_queue').get().c, 0);
  });
});

test('t-DBT-5: بوابة الواتساب — 409 قبل أي كتابة، ولا صف في الطابور', async () => {
  await fresh(async ({ d, call, addClient, debit }) => {
    const a = await addClient('مدين', '01000000041');
    await debit(a, 400);

    const res = await call('debtors/remind', 'POST', { client_ids: [a] });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'wa_not_ready');
    assert.strictEqual(res.body.reason, 'disabled');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM whatsapp_send_queue').get().c, 0, 'لا كتابة في الطابور');
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM whatsapp_campaigns').get().c, 0, 'لا حملة');
  });
});

test('t-DBT-6: dry_run — يخطط ويعدّ ولا يكتب، ويعلن الأسباب لكل مستبعد', async () => {
  await fresh(async ({ d, call, addClient, debit }) => {
    const a = await addClient('مؤهل', '01000000051');
    const b = await addClient('بلا رقم', null);
    await debit(a, 300);
    await debit(b, 300);

    const single = await call('debtors/remind', 'POST', { client_ids: [a], dry_run: true });
    assert.strictEqual(single.status, 200, JSON.stringify(single.body));
    assert.strictEqual(single.body.dry_run, true);
    assert.strictEqual(single.body.mode, 'direct');
    assert.strictEqual(single.body.queued, 1);
    assert.ok(single.body.estimated_days >= 1);

    const bad = await call('debtors/remind', 'POST', { client_ids: [b], dry_run: true });
    assert.strictEqual(bad.status, 400, JSON.stringify(bad.body));
    assert.strictEqual(bad.body.code, 'bad_phone');

    const campaign = await call('debtors/remind', 'POST', { all: true, dry_run: true });
    assert.strictEqual(campaign.status, 200, JSON.stringify(campaign.body));
    assert.strictEqual(campaign.body.mode, 'campaign');
    assert.strictEqual(campaign.body.queued, 1, 'المؤهل وحده');
    assert.strictEqual(campaign.body.skipped.bad_phone.length, 1);

    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM whatsapp_send_queue').get().c, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM whatsapp_campaigns').get().c, 0);
  });
});

test('t-DBT-7: عميل ليس مدينًا — رفض مفهوم لا 500', async () => {
  await fresh(async ({ call, addClient }) => {
    const a = await addClient('سدد', '01000000061');
    const res = await call('debtors/remind', 'POST', { client_ids: [a], dry_run: true });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'not_debtor');
  });
});

test('t-DBT-8: لا اختيار ولا الكل — 400 صريح', async () => {
  await fresh(async ({ call }) => {
    const res = await call('debtors/remind', 'POST', { dry_run: true });
    assert.strictEqual(res.status, 400);
    assert.match(res.body.error, /اختار عميل/);
  });
});
