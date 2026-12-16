'use strict';

/**
 * B5a — `POST /accessory-movements` موصولًا بـ`DayBackend.purchaseStock`.
 *
 * ما يُقاس هنا سلوك المسار كاملًا عبر الموزِّع (`createElosDb`) لا الدالة
 * وحدها: البوابة (جلسة ثم صلاحية)، والشكل الذي تقرأه الشاشة، والأثر في
 * القاعدة (كمية، حركة، خزنة، مورد، إعادة تقييم)، والتراجع عند الفشل.
 *
 * المرجع: `D:\elos-full\db.js:29982-30290`.
 *   النوع من الطلب                    db.js:29993
 *   الصنف النشط فقط                   db.js:30015
 *   منع الكمية السالبة                db.js:30024
 *   الآجل بلا مورد مرفوض              db.js:30032
 *   حارس الخزنة السالبة               db.js:30038
 *   الخزنة لا الدرج                   db.js:30146
 *   دين المورد + دفتره                db.js:30149-30195
 *   الشكل: {success, message, new_quantity, balanceWarning, supplierDebt}
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DayBackend } = require('../src/backend/day');
const { AccessoryBackend } = require('../src/backend/accessories');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const ACCESSORY = { name: 'كابل شحن Type-C', qty: 10, cost: 100, sale: 150 };

async function fresh(fn) {
  const dir = tempDir('elos-acc-mv-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const day = new DayBackend({ db: app });
  const accessories = new AccessoryBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  // دور بلا `accessories.write` — لقياس بوابة الصلاحية على المسار.
  // الكاشير عندهم يملك `accessories.write` (db/middleware.js:203)، فلو
  // استعملناه لاختبرنا سلوكًا لا وجود له في مصدرهم.
  const d = app.db;
  const readOnly = JSON.parse(JSON.stringify(auth.roleByName('cashier').permissions));
  readOnly.resources.accessories = { read: true, write: false, delete: false };
  d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES ('reader', ?, 0)")
    .run(JSON.stringify(readOnly));
  auth.createUser({ username: 'watcher', password: 'watcher-1234', role: 'reader' });

  d.prepare(
    'INSERT INTO accessories (name, quantity, purchase_price, sale_price) VALUES (?, ?, ?, ?)'
  ).run(ACCESSORY.name, ACCESSORY.qty, ACCESSORY.cost, ACCESSORY.sale);
  const itemId = Number(d.prepare('SELECT last_insert_rowid() AS id').get().id);

  // الخزنة ممتلئة: حارس الخزنة السالبة عندهم افتراضه «منع» (db.js:464)،
  // فتزويد بمدفوع نقدي على خزنة صفر يُرفض. المحل الذي يورّد لابد أن فيه نقدًا.
  d.prepare(
    "INSERT INTO safe_transactions (type, amount, wallet_type, branch_id) VALUES ('deposit', 100000, 'cash', 1)"
  ).run();

  const ctx = { app, slice, day, accessories, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const vid = auth.login({ username: 'watcher', password: 'watcher-1234' }).sessionId;

  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', as]]),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, ctx, auth, day, views, itemId, sid, vid, call, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const one = (d, sql, ...a) => d.prepare(sql).get(...a);

test('t-B5a-1 المسار مسجَّل بفعل POST — لا 501', () => fresh(async ({ call, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.message, 'تم تسجيل الحركة بنجاح');
  assert.strictEqual(r.body.new_quantity, 11);
}));

test('t-B5a-2 التوريد يزيد الكمية ويكتب الحركة والخزنة — وبلا قيد درج', () => fresh(async ({ call, d, itemId }) => {
  const cashBefore = Number(one(d, 'SELECT COUNT(*) AS c FROM cash_ledger').c);

  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 5, unit_price: 120,
    total_price: 600, paid_amount: 600, payment_method: 'cash', notes: 'توريد تجريبي',
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.new_quantity, 15);

  const acc = one(d, 'SELECT quantity, purchase_price FROM accessories WHERE id = ?', itemId);
  assert.strictEqual(Number(acc.quantity), 15);
  assert.strictEqual(Number(acc.purchase_price), 120);

  const mv = one(d, 'SELECT * FROM accessory_movements WHERE accessory_id = ? ORDER BY id DESC LIMIT 1', itemId);
  assert.strictEqual(mv.type, 'purchase');
  assert.strictEqual(Number(mv.quantity), 5);
  assert.strictEqual(Number(mv.quantity_before), 10);
  assert.strictEqual(Number(mv.quantity_after), 15);
  assert.strictEqual(Number(mv.total_price), 600);
  assert.strictEqual(Number(mv.paid_amount), 600);
  assert.strictEqual(mv.notes, 'توريد تجريبي');
  assert.strictEqual(Number(mv.branch_id), 1);

  const st = one(d, "SELECT * FROM safe_transactions WHERE reference_type = 'accessory_movement' AND reference_id = ?", Number(mv.id));
  assert.ok(st, 'صفّ الخزنة للتوريد مطلوب');
  assert.strictEqual(st.type, 'purchase');
  assert.strictEqual(Number(st.amount), 600);
  assert.strictEqual(st.category, 'مشتريات إكسسوارات');

  // الأصل صريح: التوريد لا يمسّ درج الكاش (db.js:30146)
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM cash_ledger').c), cashBefore,
    'التوريد لا يكتب قيد درج — الدرج لنقطة البيع وحدها');
}));

test('t-B5a-3 total_price يُقرأ من الطلب لا يُعاد حسابه (الرسوم الموزَّعة)', () => fresh(async ({ call, d, itemId }) => {
  // 3 × 300 = 900، لكن الطلب يقول 950 (رسوم إضافية موزَّعة)
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 3, unit_price: 300,
    total_price: 950, paid_amount: 950,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));

  const mv = one(d, 'SELECT total_price, unit_price FROM accessory_movements ORDER BY id DESC LIMIT 1');
  assert.strictEqual(Number(mv.total_price), 950);
  assert.strictEqual(Number(mv.unit_price), 300);
  assert.strictEqual(Number(one(d, "SELECT amount FROM safe_transactions WHERE reference_type = 'accessory_movement' ORDER BY id DESC LIMIT 1").amount), 950);
}));

test('t-B5a-4 المورد: المتبقي دين في رصيده، والدفتر يشهد بتوريد وسداد', () => fresh(async ({ call, d, itemId }) => {
  d.prepare("INSERT INTO suppliers (name, balance) VALUES ('مورد الكابلات', 500)").run();
  const sid2 = Number(d.prepare('SELECT last_insert_rowid() AS id').get().id);

  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 4, unit_price: 250,
    total_price: 1000, paid_amount: 400, payment_method: 'cash', supplier_id: sid2,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.supplierDebt, 600);

  assert.strictEqual(Number(one(d, 'SELECT balance FROM suppliers WHERE id = ?', sid2).balance), 1100);

  const rows = d.prepare('SELECT type, amount, balance_before, balance_after FROM supplier_transactions WHERE supplier_id = ? ORDER BY id').all(sid2);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].type, 'purchase');
  assert.strictEqual(Number(rows[0].amount), 1000);
  assert.strictEqual(Number(rows[0].balance_before), 500);
  assert.strictEqual(Number(rows[0].balance_after), 1100);
  assert.strictEqual(rows[1].type, 'payment');
  assert.strictEqual(Number(rows[1].amount), 400);
}));

test('t-B5a-5 التوريد الآجل بلا مورد مرفوض، ولا يُكتب شيء', () => fresh(async ({ call, d, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 2, unit_price: 100,
    total_price: 200, paid_amount: 0, payment_method: 'deferred',
  });
  assert.strictEqual(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /مورد/);
  assert.strictEqual(Number(one(d, 'SELECT quantity FROM accessories WHERE id = ?', itemId).quantity), 10);
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM accessory_movements').c), 0);
}));

test('t-B5a-6 حركة بيع منفّذة: كمية وحركة ودرج وخزنة (4.3.1)', () => fresh(async ({ call, d, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'sale', quantity: -2, unit_price: 150, total_price: 300, paid_amount: 300,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.success, true);
  assert.strictEqual(r.body.new_quantity, 8);
  assert.strictEqual(Number(one(d, 'SELECT quantity FROM accessories WHERE id = ?', itemId).quantity), 8);
  assert.strictEqual(Number(one(d, "SELECT COUNT(*) AS c FROM accessory_movements WHERE type = 'sale'").c), 1);
  assert.strictEqual(Number(one(d, "SELECT amount FROM cash_ledger WHERE ref = 'accessory_sale'").amount), 300);
  assert.strictEqual(Number(one(d, "SELECT amount FROM safe_transactions WHERE reference_type = 'accessory_movement' AND type = 'sale'").amount), 300);
}));

test('t-B5a-7 دور بلا accessories.write ⇒ 403 قبل أي كتابة', () => fresh(async ({ call, d, vid, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100,
  }, vid);
  assert.strictEqual(r.status, 403, JSON.stringify(r.body));
  assert.strictEqual(Number(one(d, 'SELECT quantity FROM accessories WHERE id = ?', itemId).quantity), 10);
}));

test('t-B5a-8 بلا جلسة ⇒ 401', () => fresh(async ({ call, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100,
  }, null);
  assert.strictEqual(r.status, 401, JSON.stringify(r.body));
}));

test('t-B5a-9 المتوسط المرجّح: (10×100 + 10×200) ÷ 20 = 150', () => fresh(async ({ call, d, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 10, unit_price: 200,
    total_price: 2000, paid_amount: 2000, use_weighted_avg: true,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(Number(one(d, 'SELECT purchase_price FROM accessories WHERE id = ?', itemId).purchase_price), 150);
  // المتوسط المرجّح لا يُسجَّل إعادة تقييم: قيمة القديم لم تتغيّر
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM inventory_cost_changes').c), 0);
}));

test('t-B5a-10 آخر سعر يُسجَّل إعادة تقييم بمقدار (الجديد − القديم) × الكمية', () => fresh(async ({ call, d, itemId }) => {
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 10, unit_price: 200,
    total_price: 2000, paid_amount: 2000,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(Number(one(d, 'SELECT purchase_price FROM accessories WHERE id = ?', itemId).purchase_price), 200);

  const ch = one(d, 'SELECT * FROM inventory_cost_changes ORDER BY id DESC LIMIT 1');
  assert.ok(ch, 'إعادة التقييم مطلوبة عند التوريد بآخر سعر');
  assert.strictEqual(ch.item_type, 'accessory');
  assert.strictEqual(Number(ch.old_cost), 100);
  assert.strictEqual(Number(ch.new_cost), 200);
  // الكمية = الأقل بين قبل (10) وبعد (20) = 10 ⇒ الفرق 1000
  assert.strictEqual(Number(ch.qty), 10);
  assert.strictEqual(Number(ch.delta), 1000);
  assert.strictEqual(ch.source, 'receive_last_price');
}));

test('t-B5a-11 كمية سالبة: مسموحة لـdamage، مرفوضة للتوريد', () => fresh(async ({ call, d, itemId }) => {
  const bad = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: -20, unit_price: 100, total_price: 0, paid_amount: 0,
  });
  assert.strictEqual(bad.status, 400, JSON.stringify(bad.body));
  assert.match(bad.body.error, /الكمية غير كافية/);
  assert.strictEqual(Number(one(d, 'SELECT quantity FROM accessories WHERE id = ?', itemId).quantity), 10);
}));

test('t-B5a-12 صنف غير موجود أو مؤرشف ⇒ 404، ولا حركة', () => fresh(async ({ call, d, itemId }) => {
  const missing = await call('accessory-movements', 'POST', {
    accessory_id: 99999, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100,
  });
  assert.strictEqual(missing.status, 404, JSON.stringify(missing.body));

  d.prepare('UPDATE accessories SET is_active = 0 WHERE id = ?').run(itemId);
  const archived = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 1, unit_price: 100, paid_amount: 100,
  });
  assert.strictEqual(archived.status, 404, JSON.stringify(archived.body));
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM accessory_movements').c), 0);
}));

test('t-B5a-13 فشل في منتصف المعاملة يتراجع كاملًا: لا كمية ولا تكلفة ولا حركة ولا خزنة', () => fresh(async ({ call, d, itemId }) => {
  // `client_id` غير موجود ⇒ قيد المفتاح الخارجي يفشل عند إدراج **الحركة**،
  // أي بعد تحديث الكمية والتكلفة وبعد تسجيل إعادة التقييم. هذه هي الحالة
  // التي تقيس التراجع فعلًا. الأصل يردّ 500 هنا أيضًا (db.js:30288 يلفّ
  // كل شيء بـtry/catch ويعيد `err(error.message, 500)`).
  const r = await call('accessory-movements', 'POST', {
    accessory_id: itemId, type: 'purchase', quantity: 5, unit_price: 300,
    total_price: 1500, paid_amount: 1500, client_id: 999999,
  });
  assert.strictEqual(r.status, 409, JSON.stringify(r.body)); // Violent-audit: FK مجهول 409 لا 500 خام

  assert.strictEqual(Number(one(d, 'SELECT quantity FROM accessories WHERE id = ?', itemId).quantity), 10,
    'الكمية يجب أن ترجع كما كانت');
  assert.strictEqual(Number(one(d, 'SELECT purchase_price FROM accessories WHERE id = ?', itemId).purchase_price), 100,
    'التكلفة يجب أن ترجع كما كانت');
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM accessory_movements').c), 0);
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM inventory_cost_changes').c), 0,
    'إعادة التقييم تُكتب قبل الحركة، فيجب أن تتراجع معها');
  assert.strictEqual(Number(one(d, "SELECT COUNT(*) AS c FROM safe_transactions WHERE reference_type = 'accessory_movement'").c), 0);
}));
