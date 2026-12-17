'use strict';

/**
 * P0/الإعدادات — مفتاح واحد، وفئات المصروفات.
 *
 * المرجع: `D:\elos-full\db.js`
 *   19133 GET  expense-categories
 *   19141 POST expense-category-add
 *   19152 POST expense-category-toggle
 *   24053 PUT  settings/:key   (+ db/context.js:442-515 نطاق المفاتيح)
 *
 * ما تحرسه هذه المجموعة:
 *   · **النطاق**: مفتاح عتاد يُكتب على الفرع، ومفتاح شركة على 0 — وإلا
 *     زامَن إعداد طابعة فرع لكل الفروع.
 *   · **حالة الحروف**: `companyName` يبقى كما هو؛ تطبيعه يكتب مفتاحًا لا
 *     يقرأه أحد ويرجّع 200 كأنه نجح.
 *   · **الفئات**: النشط افتراضيًا، والتكرار بالاسم مرفوض، والتبديل ذهابًا وإيابًا.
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
  const dir = tempDir('elos-set-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, settings, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const cid = auth.login({ username: 'cashier1', password: 'cashier-1234' }).sessionId;
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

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
    return await fn({ app, d, ctx, auth, sid, cid, call, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const one = (d, sql, ...a) => d.prepare(sql).get(...a);
const all = (d, sql, ...a) => d.prepare(sql).all(...a);

test('t-SET-1 مفتاح واحد: القيمة تُكتب، وحالة الحروف محفوظة', () => fresh(async ({ call, d }) => {
  const r = await call('settings/companyName', 'PUT', { value: 'متجر النور' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.key, 'companyName');
  assert.strictEqual(r.body.value, 'متجر النور');

  const row = one(d, "SELECT * FROM settings WHERE key = 'companyName' AND branch_id = 0");
  assert.ok(row, 'مفتاح الشركة على branch_id = 0');
  assert.strictEqual(row.value, 'متجر النور');

  assert.strictEqual(
    one(d, "SELECT id FROM settings WHERE key = 'companyname'"), undefined,
    'لا مفتاح مطبَّع — كتابته تعني مفتاحًا لا يقرأه أحد و200 كاذبة'
  );

  const again = await call('settings/companyName', 'PUT', { value: 'اسم تاني' });
  assert.strictEqual(again.status, 200);
  assert.strictEqual(all(d, "SELECT id FROM settings WHERE key = 'companyName' AND branch_id = 0").length, 1,
    'تحديث لا صفّ ثانٍ — ON CONFLICT(branch_id, key)');
  assert.strictEqual(one(d, "SELECT value FROM settings WHERE key = 'companyName' AND branch_id = 0").value, 'اسم تاني');
}));

test('t-SET-2 نطاق المفتاح: عتاد على الفرع، وشركة على 0', () => fresh(async ({ call, d }) => {
  // مفتاح عتاد — يُكتب على فرع الجهاز (1)
  const hw = await call('settings/printerDeviceName', 'PUT', { value: 'HP-1' });
  assert.strictEqual(hw.status, 200, JSON.stringify(hw.body));
  assert.ok(one(d, "SELECT id FROM settings WHERE key = 'printerDeviceName' AND branch_id = 1"),
    'طابعة الجهاز على الفرع — وإلا صارت إعداد شركة يُزامَن للجميع');
  assert.strictEqual(one(d, "SELECT id FROM settings WHERE key = 'printerDeviceName' AND branch_id = 0"), undefined);

  // مفتاح شركة
  const co = await call('settings/taxRate', 'PUT', { value: '14' });
  assert.strictEqual(co.status, 200);
  assert.ok(one(d, "SELECT id FROM settings WHERE key = 'taxRate' AND branch_id = 0"));

  // قيمة منطقية تُخزَّن نصًّا
  const bool = await call('settings/printerSilentMode', 'PUT', { value: false });
  assert.strictEqual(bool.status, 200);
  assert.strictEqual(bool.body.value, 'false');
  assert.strictEqual(one(d, "SELECT value FROM settings WHERE key = 'printerSilentMode' AND branch_id = 1").value, 'false');
}));

test('t-SET-3 مفتاح واحد: المدخلات الناقصة تُرفض ولا تكتب شيئًا', () => fresh(async ({ call, d }) => {
  const before = all(d, 'SELECT id FROM settings').length;

  const noValue = await call('settings/companyName', 'PUT', {});
  assert.strictEqual(noValue.status, 400, JSON.stringify(noValue.body));
  assert.match(noValue.body.error, /قيمة الإعداد مطلوبة/);

  const noKey = await call('settings/', 'PUT', { value: 'x' });
  // `settings/` بلا مفتاح لا يطابق مسارًا عندنا (المسار يُقرأ «settings» بلا
  // شرطة)، فيسقط على ردّ «غير منفّذ» العام كما أي مسار غير معروف — لا 200
  // ولا كتابة. الأصل يعطي 404 لنفس السبب.
  assert.ok(noKey.status >= 400, `مفتاح فارغ: ${noKey.status}`);
  assert.strictEqual(noKey.status === 200, false);

  // `p.key` يتقدّم على المسار — نفس ترتيب الأصل
  const byBody = await call('settings/anything', 'PUT', { key: 'shopPhone', value: '0100' });
  assert.strictEqual(byBody.status, 200, JSON.stringify(byBody.body));
  assert.strictEqual(byBody.body.key, 'shopPhone');
  assert.ok(one(d, "SELECT id FROM settings WHERE key = 'shopPhone' AND branch_id = 0"));

  assert.ok(all(d, 'SELECT id FROM settings').length >= before, 'لا صفّ ضائع');
}));

test('t-SET-4 فئات المصروفات: القائمة والإضافة والتبديل', () => fresh(async ({ call, d }) => {
  // التزويد يزرع الفئات الافتراضية (كالأصل، الترحيل 98) — نبدأ من مجموعة محكومة
  d.prepare('DELETE FROM expense_categories').run();
  d.prepare("INSERT INTO expense_categories (name, kind, is_active, sort) VALUES ('كهرباء','operating',1,10)").run();
  d.prepare("INSERT INTO expense_categories (name, kind, is_active, sort) VALUES ('قديمة','operating',0,20)").run();
  d.prepare("INSERT INTO expense_categories (name, kind, is_active, sort) VALUES ('مرتبات','salary',1,10)").run();

  const active = await call('expense-categories');
  assert.strictEqual(active.status, 200);
  assert.deepStrictEqual(active.body.map((r) => r.name), ['كهرباء', 'مرتبات'], 'النشط فقط، والترتيب sort ثم الاسم');

  const allRows = await call('expense-categories?all=1');
  assert.strictEqual(allRows.body.length, 3);

  const salary = await call('expense-categories?kind=salary');
  assert.deepStrictEqual(salary.body.map((r) => r.name), ['مرتبات']);

  const add = await call('expense-category-add', 'POST', { name: 'إيجار', kind: 'operating' });
  assert.strictEqual(add.status, 200, JSON.stringify(add.body));
  assert.ok(add.body.id > 0);
  const created = one(d, 'SELECT * FROM expense_categories WHERE id = ?', add.body.id);
  // أكبر `sort` في نفس النوع **بما فيه المعطَّل** (20) + 10 = 30 — الأصل
  // يقرأ MAX(sort) بلا شرط `is_active`، فلا يتصادم الترتيب عند إعادة التفعيل.
  assert.strictEqual(created.sort, 30, 'بعد أكبر sort في نفس النوع + 10');

  const dup = await call('expense-category-add', 'POST', { name: 'إيجار' });
  assert.strictEqual(dup.status, 400);
  assert.match(dup.body.error, /موجودة بالفعل/);

  const noName = await call('expense-category-add', 'POST', { name: '  ' });
  assert.strictEqual(noName.status, 400);

  const badKind = await call('expense-category-add', 'POST', { name: 'نوع غريب', kind: 'weird' });
  assert.strictEqual(badKind.status, 200, 'نوع غير معروف يسقط على operating كما في الأصل');
  assert.strictEqual(one(d, 'SELECT kind FROM expense_categories WHERE id = ?', badKind.body.id).kind, 'operating');

  // التبديل ذهابًا وإيابًا
  const off = await call('expense-category-toggle', 'POST', { id: add.body.id });
  assert.strictEqual(off.status, 200);
  assert.strictEqual(one(d, 'SELECT is_active FROM expense_categories WHERE id = ?', add.body.id).is_active, 0);
  const on = await call('expense-category-toggle', 'POST', { id: add.body.id });
  assert.strictEqual(on.status, 200);
  assert.strictEqual(one(d, 'SELECT is_active FROM expense_categories WHERE id = ?', add.body.id).is_active, 1);

  const missing = await call('expense-category-toggle', 'POST', { id: 9999 });
  assert.strictEqual(missing.status, 404);

  const badId = await call('expense-category-toggle', 'POST', { id: 'x' });
  assert.strictEqual(badId.status, 400);
}));

test('t-SET-5 البوابة: بلا جلسة 401، والكاشير لا يكتب إعدادات', () => fresh(async ({ call, cid }) => {
  for (const [route, method] of [
    ['expense-categories', 'GET'],
    ['expense-category-add', 'POST'],
    ['expense-category-toggle', 'POST'],
    ['settings/companyName', 'PUT'],
  ]) {
    const r = await call(route, method, method === 'GET' ? null : {}, null);
    assert.strictEqual(r.status, 401, `${method} ${route} بلا جلسة: ${r.status}`);
  }

  const cashierWrite = await call('settings/companyName', 'PUT', { value: 'x' }, cid);
  assert.strictEqual(cashierWrite.status, 403, 'الكتابة في الإعدادات ليست للكاشير');

  const cashierRead = await call('expense-categories', 'GET', null, cid);
  assert.strictEqual(cashierRead.status, 200, 'قراءة فئات المصروفات متاحة — شاشة المصروفات تحتاجها');
}));
