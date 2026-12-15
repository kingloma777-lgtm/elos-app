'use strict';

/**
 * المخازن والتحويلات بينها.
 *
 * المرجع: `D:\elos-full\db.js` — 25299 · 25325 · 25431 · 25473 · 25527 ·
 * 25555 · 25819 · 26106 · 30337.
 *
 * ما تحرسه هذه المجموعة — المخزون لا الشكل:
 *   · **التحويل نقل ملكية**: كمية المصدر تنقص وكمية الوجهة تزيد بنفس المقدار،
 *     وحركتان `transfer_out`/`transfer_in` على الجدول الصحيح للنوع.
 *   · **لا تحويل بين نوعين**: مخزن إكسسوارات ← مخزن أجهزة مرفوض (400).
 *   · **الرفّ يُمسح عند نقل الجهاز** — للمخزن الوجهة رفوفه.
 *   · **الدفعة لا تفشل كلها**: صنف فاشل يدخل `errors` والناجح `transfers`.
 *   · **الاسم فريد داخل الفرع**: الإضافة باسم مخزن محذوف تُعيد تفعيله.
 *   · **حذف المخزن الأساسي مرفوض** (403)، ووجود أصناف يطلب تأكيدًا
 *     (`needs_confirmation`) قبل الحذف الناعم.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { WarehouseBackend } = require('../src/backend/warehouses');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-wh-');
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
  const warehouses = new WarehouseBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // أربعة مخازن: أساسي للإكسسوارات · تخزيني إكسسوارات · أساسي أجهزة · تخزيني أجهزة
  const wh = (id, name, type, extra = {}) => d.prepare(`
    INSERT INTO warehouses (id, name, type, is_active, is_storage_only, storage_type, branch_id)
    VALUES (?, ?, ?, 1, ?, ?, 1)
  `).run(id, name, type, extra.storageOnly || 0, extra.storageType || null);
  wh(1, 'مخزن الإكسسوارات', 'accessories');
  wh(2, 'مخزن إكسسوارات تخزيني', 'custom', { storageOnly: 1, storageType: 'accessories' });
  wh(3, 'مخزن الأجهزة', 'devices');
  wh(4, 'مخزن أجهزة تخزيني', 'custom', { storageOnly: 1, storageType: 'devices' });

  const ctx = { app, slice, devices, views, warehouses, auth };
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
    return await fn({ app, d, call, sid, wh });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-WH-1: إضافة مخزن — صفّ جديد، والاسم المكرّر النشط 409', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('warehouses', 'POST', { name: 'مخزن الملابس', type: 'custom', icon: '👕' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.ok(res.body.id > 0);

    const row = d.prepare('SELECT * FROM warehouses WHERE id = ?').get(res.body.id);
    assert.strictEqual(row.name, 'مخزن الملابس');
    assert.strictEqual(row.icon, '👕');
    assert.strictEqual(row.is_active, 1);
    assert.strictEqual(row.branch_id, 1);

    const dup = await call('warehouses', 'POST', { name: 'مخزن الملابس' });
    assert.strictEqual(dup.status, 409);
    assert.match(dup.body.error, /بنفس الاسم/);
  });
});

test('t-WH-2: إضافة باسم مخزن محذوف تُعيد تفعيله بلا صفّ ثانٍ', async () => {
  await fresh(async ({ d, call }) => {
    const first = await call('warehouses', 'POST', { name: 'مخزن مؤقت', type: 'custom' });
    const id = first.body.id;
    d.prepare('UPDATE warehouses SET is_active = 0 WHERE id = ?').run(id);

    const again = await call('warehouses', 'POST', { name: 'مخزن مؤقت', type: 'custom', icon: '🏷️' });
    assert.strictEqual(again.status, 200, JSON.stringify(again.body));
    assert.strictEqual(again.body.id, id, 'نفس الصفّ لا صفّ جديد');
    assert.match(again.body.message, /إعادة تفعيل/);

    const row = d.prepare('SELECT * FROM warehouses WHERE id = ?').get(id);
    assert.strictEqual(row.is_active, 1);
    assert.strictEqual(row.icon, '🏷️');
    assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM warehouses WHERE name = 'مخزن مؤقت'").get().n, 1);
  });
});

test('t-WH-3: مخزن واحد — 200 بالصفّ، 404 للمجهول، 400 للصفر', async () => {
  await fresh(async ({ call }) => {
    const ok = await call('warehouses/1');
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.warehouse.name, 'مخزن الإكسسوارات');

    const missing = await call('warehouses/999');
    assert.strictEqual(missing.status, 404);

    const zero = await call('warehouses/0');
    assert.strictEqual(zero.status, 400);
  });
});

test('t-WH-4: تعديل مخزن — الحقول تُكتب، والاسم المكرّر 409', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('warehouses/2', 'PUT', {
      name: 'تخزيني معدّل', icon: '🧰', description: 'وصف', color: '#111111', allow_negative: true,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const row = d.prepare('SELECT * FROM warehouses WHERE id = 2').get();
    assert.strictEqual(row.name, 'تخزيني معدّل');
    assert.strictEqual(row.icon, '🧰');
    assert.strictEqual(row.color, '#111111');
    assert.strictEqual(row.allow_negative, 1);

    const clash = await call('warehouses/2', 'PUT', { name: 'مخزن الإكسسوارات' });
    assert.strictEqual(clash.status, 409);
    assert.match(clash.body.error, /اسم آخر/);
  });
});

test('t-WH-5: حذف — الأساسي 403، ووجود أصناف يطلب تأكيدًا ثم force=1 ينفّذ', async () => {
  await fresh(async ({ d, call }) => {
    const basic = await call('warehouses/1', 'DELETE');
    assert.strictEqual(basic.status, 403);
    assert.match(basic.body.error, /المخازن الأساسية/);

    const custom = await call('warehouses', 'POST', { name: 'مخزن فائض', type: 'custom' });
    const id = custom.body.id;
    d.prepare("INSERT INTO warehouse_items (warehouse_id, name, quantity, branch_id) VALUES (?, 'صنف', 3, 1)").run(id);

    const needConfirm = await call(`warehouses/${id}`, 'DELETE');
    assert.strictEqual(needConfirm.status, 200);
    assert.strictEqual(needConfirm.body.success, false);
    assert.strictEqual(needConfirm.body.needs_confirmation, true);
    assert.strictEqual(needConfirm.body.item_count, 1);
    assert.strictEqual(d.prepare('SELECT is_active FROM warehouses WHERE id = ?').get(id).is_active, 1);

    const forced = await call(`warehouses/${id}?force=1`, 'DELETE');
    assert.strictEqual(forced.status, 200);
    assert.strictEqual(forced.body.success, true);
    assert.strictEqual(d.prepare('SELECT is_active FROM warehouses WHERE id = ?').get(id).is_active, 0);

    const missing = await call('warehouses/999', 'DELETE');
    assert.strictEqual(missing.status, 404);
  });
});

test('t-WH-6: تحويل إكسسوار — خصم من المصدر، إضافة للوجهة، وحركتان', async () => {
  await fresh(async ({ d, call }) => {
    const accId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, purchase_price, sale_price, quantity, branch_id)
                                    VALUES (1, 'جراب', 100, 250, 10, 1)`).run().lastInsertRowid);
    const targetId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, purchase_price, sale_price, quantity, branch_id)
                                       VALUES (2, 'جراب', 100, 250, 2, 1)`).run().lastInsertRowid);

    const res = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 2, item_type: 'accessory', item_id: accId, quantity: 4, notes: 'نقل',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.match(res.body.message, /تم تحويل 4/);

    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accId).quantity, 6);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(targetId).quantity, 6);

    const out = d.prepare("SELECT * FROM accessory_movements WHERE accessory_id = ? AND type = 'transfer_out'").get(accId);
    const inn = d.prepare("SELECT * FROM accessory_movements WHERE accessory_id = ? AND type = 'transfer_in'").get(targetId);
    assert.ok(out && inn, 'الحركتان مطلوبتان');
    assert.strictEqual(out.quantity, -4);
    assert.strictEqual(inn.quantity, 4);

    const tr = d.prepare('SELECT * FROM warehouse_transfers WHERE id = ?').get(res.body.id);
    assert.strictEqual(tr.item_type, 'accessory');
    assert.strictEqual(tr.item_name, 'جراب');
    assert.strictEqual(tr.quantity, 4);
    assert.strictEqual(tr.unit_price, 100);
    assert.strictEqual(tr.total_value, 400);
    assert.strictEqual(tr.created_by, 'owner');
  });
});

test('t-WH-7: تحويل جهاز — warehouse_id يتغيّر والرفّ يُمسح', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare(`INSERT INTO devices (id, type, model, condition, status, purchase_cost, expected_price, warehouse_id, location, branch_id)
               VALUES (31, 'Apple', 'iPhone 13', 'used', 'in_stock', 9000, 12000, 3, 'A-1', 1)`).run();

    const res = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 3, to_warehouse_id: 4, item_type: 'device', item_id: 31, quantity: 1,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const dev = d.prepare('SELECT warehouse_id, location FROM devices WHERE id = 31').get();
    assert.strictEqual(dev.warehouse_id, 4);
    assert.strictEqual(dev.location, null, 'رفّ المصدر لا يصلح للوجهة');
  });
});

test('t-WH-8: تحويل قطعة صيانة إلى مخزن تخزيني — صفّ جديد في الوجهة', async () => {
  await fresh(async ({ d, call, wh }) => {
    wh(5, 'قطع تخزيني', 'custom', { storageOnly: 1, storageType: 'repair_parts' });
    wh(6, 'قطع رئيسي', 'repair_parts');
    const partId = Number(d.prepare(`INSERT INTO repair_parts (warehouse_id, name, unit_cost, qty, branch_id)
                                     VALUES (6, 'شاشة', 500, 10, 1)`).run().lastInsertRowid);

    const res = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 6, to_warehouse_id: 5, item_type: 'repair_part', item_id: partId, quantity: 3, notes: 'نقل',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(partId).qty, 7);
    const created = d.prepare('SELECT * FROM repair_parts WHERE name = ? AND warehouse_id = 5').get('شاشة');
    assert.ok(created, 'صفّ الوجهة مطلوب');
    assert.strictEqual(created.qty, 3);

    const out = d.prepare("SELECT * FROM repair_parts_movements WHERE part_id = ? AND type = 'transfer_out'").get(partId);
    assert.strictEqual(out.qty, -3);
  });
});

test('t-WH-9: رفض التحويل — نفس المخزن 400، نوع مختلف 400، مخزن مجهول 404', async () => {
  await fresh(async ({ d, call }) => {
    const accId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, quantity, branch_id)
                                    VALUES (1, 'شاحن', 5, 1)`).run().lastInsertRowid);

    const same = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 1, item_type: 'accessory', item_id: accId, quantity: 1,
    });
    assert.strictEqual(same.status, 400);
    assert.match(same.body.error, /لنفس المخزن/);

    const cross = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 4, item_type: 'accessory', item_id: accId, quantity: 1,
    });
    assert.strictEqual(cross.status, 400);
    assert.match(cross.body.error, /أنواع مختلفة/);

    const missing = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 999, item_type: 'accessory', item_id: accId, quantity: 1,
    });
    assert.strictEqual(missing.status, 404);

    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accId).quantity, 5,
      'لا خصم عند الرفض');
  });
});

test('t-WH-10: صنف محجوز لفاتورة معلّقة لا يُنقل ⇒ 409', async () => {
  await fresh(async ({ d, call }) => {
    const accId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, quantity, branch_id)
                                    VALUES (1, 'جراب', 10, 1)`).run().lastInsertRowid);
    d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, qr_token)
               VALUES (1, 1, 'sale', 'HLD-1', 'open', 'tok-1')`).run();
    d.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price, reserved)
               VALUES (1, 1, 'accessory', ?, 'جراب', 9, 100, 250, 1)`).run(accId);

    const res = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 2, item_type: 'accessory', item_id: accId, quantity: 4,
    });
    assert.strictEqual(res.status, 409, JSON.stringify(res.body));
    assert.strictEqual(res.body.details.error_code, 'qty_reserved_by_hold');
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accId).quantity, 10);
  });
});

test('t-WH-11: تحويل متعدد — الناجح في transfers والفاشل في errors', async () => {
  await fresh(async ({ d, call }) => {
    const okId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, quantity, purchase_price, branch_id)
                                   VALUES (1, 'جراب', 10, 100, 1)`).run().lastInsertRowid);
    const shortId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, quantity, purchase_price, branch_id)
                                      VALUES (1, 'شاحن', 1, 200, 1)`).run().lastInsertRowid);

    const res = await call('warehouse-transfers/bulk', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 2,
      items: [
        { item_type: 'accessory', item_id: okId, quantity: 3 },
        { item_type: 'accessory', item_id: shortId, quantity: 99 },
        { item_type: 'unknown', item_id: okId, quantity: 1 },
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.transfers.length, 1);
    assert.strictEqual(res.body.errors.length, 2);
    assert.strictEqual(res.body.transfers[0].item_id, okId);
    assert.strictEqual(res.body.transfers[0].quantity, 3);
    assert.strictEqual(res.body.from_warehouse, 'مخزن الإكسسوارات');
    assert.match(res.body.message, /2 أخطاء/);

    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(okId).quantity, 7);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = ?').get(shortId).quantity, 1,
      'الفاشل لا يخصم');
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM warehouse_transfers').get().n, 1);
  });
});

test('t-WH-12: قوائم التحويلات وأصناف المخزن', async () => {
  await fresh(async ({ d, call }) => {
    const accId = Number(d.prepare(`INSERT INTO accessories (warehouse_id, name, quantity, purchase_price, branch_id)
                                    VALUES (1, 'جراب', 10, 100, 1)`).run().lastInsertRowid);
    const tr = await call('warehouse-transfers', 'POST', {
      from_warehouse_id: 1, to_warehouse_id: 2, item_type: 'accessory', item_id: accId, quantity: 2,
    });
    assert.strictEqual(tr.status, 200, JSON.stringify(tr.body));

    const list = await call('warehouse-transfers');
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.success, true);
    assert.strictEqual(list.body.transfers.length, 1);
    assert.strictEqual(list.body.transfers[0].from_warehouse_name, 'مخزن الإكسسوارات');
    assert.strictEqual(list.body.transfers[0].to_warehouse_name, 'مخزن إكسسوارات تخزيني');

    const one = await call(`warehouse-transfers/${tr.body.id}`);
    assert.strictEqual(one.status, 200);
    assert.strictEqual(one.body.transfer.id, tr.body.id);

    const missing = await call('warehouse-transfers/999');
    assert.strictEqual(missing.status, 404);

    // أصناف المخزن: حالة المخزون محسوبة في الاستعلام لا في الواجهة
    d.prepare("INSERT INTO warehouse_items (warehouse_id, name, quantity, min_stock, purchase_price, sell_price, branch_id) VALUES (2, 'صنف قليل', 2, 5, 10, 20, 1)").run();
    const items = await call('warehouse-items/2');
    assert.strictEqual(items.status, 200);
    assert.strictEqual(items.body.items.length, 1);
    assert.strictEqual(items.body.items[0].stock_status, 'كمية قليلة');
    assert.strictEqual(items.body.items[0].profit_per_unit, 10);
  });
});

test('t-WH-13: بلا جلسة ⇒ 401 على الكتابة والقراءة', async () => {
  await fresh(async ({ call }) => {
    const write = await call('warehouses', 'POST', { name: 'س' }, null);
    assert.strictEqual(write.status, 401);
    const read = await call('warehouses/1', 'GET', null, null);
    assert.strictEqual(read.status, 401);
  });
});
