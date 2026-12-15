'use strict';

/**
 * 🗂️ أرشفة جهاز مباع · 🧾 إصلاح المرتجعات القديمة —
 * `db.js:10000` · `db.js:31751`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **الأرشفة للمباع وحده**: أي حالة أخرى 400 برسالتها الحرفية، وغياب
 *     الجهاز 404. والمباع بعد الأرشفة يبقى في القاعدة بتاريخه.
 *   · **الإصلاح يكتب فعلًا**: `user_id` و`username` على الصفوف، والعدد
 *     المُعاد = عدد الصفوف المتغيّرة لا عدد الطلبات.
 *   · **النطاق فرع الجهاز**: مرتجعات فرع آخر لا تُصلح ولا تُعدّ.
 *   · **المدير وحده** في الإصلاح، و`user_id` إلزامي.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { registerSqlFunctions } = require('../src/backend/device-sku');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-arch-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'BR2','فرع ثانٍ',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  registerSqlFunctions(d);

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const devices = new DeviceBackend({ db: app });
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, devices, settings, views, auth };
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

  const otherBranch = (fn) => {
    d.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
    try { return fn(); } finally { d.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); }
  };

  const device = (id, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO devices (id, type, model, storage, ram, condition, imei1, purchase_cost,
                         expected_price, status, short_code, branch_id, ntra_tax)
    VALUES (?, 'iPhone', '13', '128', '4', 'used', ?, 5000, 7000, ?, ?, ?, 15)
  `).run(id, extra.imei || `3500000000000${id}`, extra.status || 'in_stock',
    extra.short_code || String(100 + id), extra.branch || 1));

  const cashRow = (id, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO cash_ledger (id, kind, amount, ref, wallet_type, wallet_id, user_id, username, branch_id, created_at)
    VALUES (?, 'out', ?, ?, 'cash', 1, ?, ?, ?, ?)
  `).run(id, extra.amount === undefined ? 100 : extra.amount, extra.ref || 'return',
    extra.user_id === undefined ? null : extra.user_id, extra.username || null,
    extra.branch || 1, extra.created_at || '2026-11-01 10:00:00'));

  try {
    return await fn({ app, d, call, sid, csid, device, cashRow, otherBranch });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════
// أرشفة جهاز مباع
// ══════════════════════════════════════════════════════════════════

test('t-ARC-1: المباع يُؤرشف ويبقى في القاعدة بتاريخه', async () => {
  await fresh(async ({ call, d, device }) => {
    device(1, { status: 'sold' });

    const res = await call('archive-device', 'POST', { id: 1 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body, { ok: true });

    const row = d.prepare('SELECT status, imei1, purchase_cost FROM devices WHERE id = 1').get();
    assert.strictEqual(row.status, 'archived');
    assert.strictEqual(row.imei1, '35000000000001', 'الصفّ لم يُحذف');
    assert.strictEqual(Number(row.purchase_cost), 5000, 'التاريخ المالي سليم');
  });
});

test('t-ARC-2: غير المباع يُرفض بالرسالة الحرفية، والغائب 404', async () => {
  await fresh(async ({ call, d, device }) => {
    device(1, { status: 'in_stock' });

    const notSold = await call('archive-device', 'POST', { id: 1 });
    assert.strictEqual(notSold.status, 400, JSON.stringify(notSold.body));
    assert.strictEqual(notSold.body.error, 'only_sold_can_be_archived');

    const missing = await call('archive-device', 'POST', { id: 999 });
    assert.strictEqual(missing.status, 404, JSON.stringify(missing.body));
    assert.strictEqual(missing.body.error, 'device_not_found');

    // الحالة لم تتغيّر بعد الرفضين.
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 1').get().status, 'in_stock');
  });
});

test('t-ARC-3: الأرشيف لا يمسح updated_at القائم', async () => {
  await fresh(async ({ call, d, device }) => {
    device(1, { status: 'sold' });
    d.prepare("UPDATE devices SET updated_at = '2026-01-05 09:00:00' WHERE id = 1").run();

    await call('archive-device', 'POST', { id: 1 });
    assert.strictEqual(
      d.prepare('SELECT updated_at FROM devices WHERE id = 1').get().updated_at,
      '2026-01-05 09:00:00',
      'COALESCE لا يطمس وقتًا قائمًا'
    );
  });
});

// ══════════════════════════════════════════════════════════════════
// إصلاح المرتجعات القديمة
// ══════════════════════════════════════════════════════════════════

test('t-FOR-1: الإصلاح يكتب user_id وusername على المرتجعات وحدها', async () => {
  await fresh(async ({ call, d, cashRow }) => {
    cashRow(1, { ref: 'return' });
    cashRow(2, { ref: 'accessory_return' });
    cashRow(3, { ref: 'sale' });            // ليست مرتجعًا — لا تُلمس
    cashRow(4, { ref: 'return', user_id: 1, username: 'owner' }); // مُصلَح سابقًا

    const res = await call('fix-old-returns', 'POST', { user_id: 2, username: 'cashier' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.fixed, 2);
    assert.strictEqual(res.body.details.length, 2);
    assert.deepStrictEqual(res.body.details.map((r) => r.id).sort(), [1, 2]);

    const rows = d.prepare('SELECT id, user_id, username FROM cash_ledger ORDER BY id').all();
    assert.strictEqual(rows[0].user_id, 2);
    assert.strictEqual(rows[0].username, 'cashier');
    assert.strictEqual(rows[1].user_id, 2);
    assert.strictEqual(rows[2].user_id, null, 'البيعة لم تُلمس');
    assert.strictEqual(rows[3].user_id, 1, 'المُصلَح سابقًا لم يُغيَّر');
    assert.strictEqual(rows[3].username, 'owner');
  });
});

test('t-FOR-2: لا شيء لتصحيحه ⇒ رسالة صريحة وfixed:0 بلا كتابة', async () => {
  await fresh(async ({ call, cashRow }) => {
    cashRow(1, { ref: 'return', user_id: 1, username: 'owner' });

    const res = await call('fix-old-returns', 'POST', { user_id: 2 });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.fixed, 0);
    assert.match(res.body.message, /لا توجد مرتجعات قديمة/);
    assert.strictEqual(res.body.details, undefined, 'لا تفاصيل لوهمية');
  });
});

test('t-FOR-3: user_id إلزامي، والمدير وحده', async () => {
  await fresh(async ({ call, d, cashRow, csid }) => {
    cashRow(1, { ref: 'return' });

    const noUser = await call('fix-old-returns', 'POST', {});
    assert.strictEqual(noUser.status, 400, JSON.stringify(noUser.body));
    assert.match(noUser.body.error, /user_id/);

    const asCashier = await call('fix-old-returns', 'POST', { user_id: 2 }, csid);
    assert.ok([403, 400].includes(asCashier.status), JSON.stringify(asCashier.body));
    assert.strictEqual(
      d.prepare('SELECT user_id FROM cash_ledger WHERE id = 1').get().user_id, null,
      'لا كتابة من غير مدير'
    );
  });
});

test('t-FOR-4: مرتجعات فرع آخر لا تُصلح ولا تُعدّ', async () => {
  await fresh(async ({ call, d, cashRow }) => {
    cashRow(1, { ref: 'return', branch: 1 });
    cashRow(2, { ref: 'return', branch: 2 });

    const status = await call('old-returns-status');
    assert.strictEqual(status.body.needs_fix, 1);

    const res = await call('fix-old-returns', 'POST', { user_id: 2, username: 'cashier' });
    assert.strictEqual(res.body.fixed, 1);

    assert.strictEqual(d.prepare('SELECT user_id FROM cash_ledger WHERE id = 1').get().user_id, 2);
    assert.strictEqual(d.prepare('SELECT user_id FROM cash_ledger WHERE id = 2').get().user_id, null,
      'دفتر فرع آخر لم يُمسّ');
  });
});
