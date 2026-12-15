'use strict';

/**
 * تعليم جهاز تالفًا — `POST /devices/:id/scrap`.
 *
 * المرجع: `D:\elos-full\db.js:5457`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **لا حركة خزينة**: التلف ليس نقدًا خرج. رأس المال ينقص بقيمة التكلفة
 *     وحدها، ولو كُتب مصروف لصار الحساب مزدوجًا. الاختبار يعدّ صفوف
 *     `safe_transactions` قبل وبعد ويتأكد أنها لم تتغيّر.
 *   · **الحالات المرفوضة**: مباع (400) · معلَّم تالفًا بالفعل (400) ·
 *     محجوز لفاتورة معلّقة (409 برمز `device_held`) · معرّف غير موجود (404).
 *   · **الأثر الفعلي**: `devices.status='scrapped'` · صف في `damaged_items`
 *     بـ`total_loss` = التكلفة · إلحاق السبب بالملاحظات · قيد `audit_log`.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-scrap-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // ثلاث حالات ابتدائية: سليم · مباع · معلَّم تالفًا. والمحجوز يُنشأ داخل الاختبار
  // لأن حجزه يحتاج فاتورة معلّقة حقيقية.
  d.prepare(`INSERT INTO devices (id, type, model, storage, condition, status, purchase_cost, expected_price, notes, branch_id)
             VALUES (11, 'Apple', 'iPhone 13', '128', 'used', 'in_stock', 9000, 12000, 'ملاحظة قديمة', 1)`).run();
  d.prepare(`INSERT INTO devices (id, type, model, condition, status, purchase_cost, expected_price, branch_id)
             VALUES (12, 'Apple', 'iPhone 12', 'used', 'sold', 8000, 11000, 1)`).run();
  d.prepare(`INSERT INTO devices (id, type, model, condition, status, purchase_cost, expected_price, branch_id)
             VALUES (13, 'Samsung', 'A54', 'used', 'scrapped', 5000, 7000, 1)`).run();

  const ctx = { app, slice, devices, views, auth };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, call, sid });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-SCRAP-1: جهاز سليم ⇒ 200، الحالة scrapped، صف تلف بالتكلفة كاملة', async () => {
  await fresh(async ({ d, call }) => {
    const before = d.prepare('SELECT COUNT(*) AS n FROM safe_transactions').get().n;
    const res = await call('devices/11/scrap', 'POST', { reason: 'شاشة مكسورة' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.loss, 9000);

    const dev = d.prepare('SELECT status, notes FROM devices WHERE id = 11').get();
    assert.strictEqual(dev.status, 'scrapped');
    assert.match(dev.notes, /ملاحظة قديمة/);          // الملاحظة القديمة محفوظة
    assert.match(dev.notes, /تالف\/هالك/);
    assert.match(dev.notes, /شاشة مكسورة/);

    const dmg = d.prepare("SELECT * FROM damaged_items WHERE item_type = 'device' AND item_id = 11").get();
    assert.ok(dmg, 'صف التلف مطلوب');
    assert.strictEqual(dmg.qty, 1);
    assert.strictEqual(dmg.unit_cost, 9000);
    assert.strictEqual(dmg.total_loss, 9000);
    assert.strictEqual(dmg.reason, 'شاشة مكسورة');
    assert.strictEqual(dmg.created_by, 'owner');

    // 🔑 لا نقد خرج — ولا صف واحد جديد في الخزنة
    const after = d.prepare('SELECT COUNT(*) AS n FROM safe_transactions').get().n;
    assert.strictEqual(after, before, 'التلف لا يكتب حركة خزينة');

    const audit = d.prepare("SELECT * FROM audit_log WHERE action = 'DEVICE_SCRAPPED' ORDER BY id DESC").get();
    assert.ok(audit, 'قيد التدقيق مطلوب');
    assert.strictEqual(JSON.parse(audit.details).device_id, 11);
  });
});

test('t-SCRAP-2: جهاز مباع ⇒ 400 ولا يتغيّر شيء', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('devices/12/scrap', 'POST', {});
    assert.strictEqual(res.status, 400);
    assert.match(res.body.error, /مباع/);
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 12').get().status, 'sold');
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM damaged_items').get().n, 0);
  });
});

test('t-SCRAP-3: معلَّم تالفًا بالفعل ⇒ 400 ولا صف تلف مكرّر', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('devices/13/scrap', 'POST', {});
    assert.strictEqual(res.status, 400);
    assert.match(res.body.error, /بالفعل/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM damaged_items').get().n, 0);
  });
});

test('t-SCRAP-4: محجوز لفاتورة معلّقة ⇒ 409 برمز device_held', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, qr_token)
               VALUES (1, 1, 'sale', 'HLD-0001', 'open', 'tok-1')`).run();
    d.prepare("UPDATE devices SET status = 'reserved', held_invoice_id = 1 WHERE id = 11").run();

    const res = await call('devices/11/scrap', 'POST', {});
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    // الرمز داخل `details` لأن الجسر يلفّ جسم الحارس كما هو (db.js:5527)
    assert.strictEqual(res.body.details.error_code, 'device_held');
    assert.match(res.body.error, /HLD-0001/);

    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 11').get().status, 'reserved');
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM damaged_items').get().n, 0);
  });
});

test('t-SCRAP-5: معرّف غير موجود ⇒ 404، وصفر مرفوض قبل القاعدة', async () => {
  await fresh(async ({ call }) => {
    const missing = await call('devices/999/scrap', 'POST', {});
    assert.strictEqual(missing.status, 404);

    const zero = await call('devices/0/scrap', 'POST', {});
    assert.strictEqual(zero.status, 400);
  });
});

test('t-SCRAP-6: بلا جلسة ⇒ 401', async () => {
  await fresh(async ({ call }) => {
    const res = await call('devices/11/scrap', 'POST', {}, null);
    assert.strictEqual(res.status, 401);
  });
});
