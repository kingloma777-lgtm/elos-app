'use strict';

/**
 * 🚚 الشحنات بين الفروع + نطاق العرض.
 *
 * المرجع: `D:\elos-full\db.js` — 15743 (items) · 15775 (my-warehouses) ·
 * 15841 (send) · 15790 (send-sku) · 16166 (incoming) · 16181 (in-transit) ·
 * 16195 (:id/receive) · 16118/16126 (branch-scope).
 *
 * ما تحرسه هذه المجموعة:
 *   · **البضاعة تخرج من مخزن الراسل فورًا** وتبقى مسؤوليته: الجهاز `reserved`
 *     بلا مخزن، والإكسسوار تُخصم كمًّا — ومخزن المستقبل لا يُلمس عند الإرسال.
 *   · **المستلم يعمل صفّه هو**: صف الراسل لا يُعدَّل (حارس الملكية M141).
 *   · **الجهاز الراجع لفرعه يُصحّى لا يُنسخ**: نفس الكود ونفس الـIMEI ⇒ نفس
 *     الصف يرجع بـ`in_stock`، بلا صف جديد وبلا ملصق جديد.
 *   · **الملصق يفضل يقرأ**: الباركود/الكود يُنقل لو فاضي عند المستلم، ويُولَّد
 *     جديد فقط عند التصادم — والرد يقول `code_changed`.
 *   · **لا استلام مرتين** (409) ولا استلام في مخزن فرع آخر (400).
 *   · **نطاق العرض على الجلسة**: تبديل جهاز لا يغيّر ما يراه جهاز آخر.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { BranchBackend, BranchRequestBackend, provisionBranchWarehouses } = require('../src/backend/branches');
const { BranchTransferBackend } = require('../src/backend/branch-transfers');
const viewScope = require('../src/backend/view-scope');
const { registerSqlFunctions } = require('../src/backend/device-sku');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn, opts = {}) {
  const dir = tempDir('elos-btr-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  // `elos_sku_key` تُسجَّل على الاتصال في الإنتاج؛ هنا على القاعدة مباشرة.
  registerSqlFunctions(d);

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع تاني',0,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (3,'B3','فرع موقوف',0,0)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const branches = new BranchBackend({ db: app });
  const branchRequests = new BranchRequestBackend({ db: app });
  const branchTransfers = new BranchTransferBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });
  auth.createUser({ username: 'owner2', password: 'owner2-1234', role: 'admin' });
  provisionBranchWarehouses(d, 1);
  provisionBranchWarehouses(d, 2);

  const ctx = { app, slice, settings, branches, branchRequests, branchTransfers, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const sid = opts.withNotAdminPower
    ? auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId
    : auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    const text = await res.text();
    let parsed; try { parsed = JSON.parse(text); } catch (_) { parsed = { error: text }; }
    return { status: res.status, body: parsed };
  };

  // صفوف فرع آخر تُزرع بـ`applying = 1` — المخرج الرسمي نفسه الذي يستخدمه
  // مُطبِّق المزامنة، لا التفاف على حارس الملكية (M141).
  const seedOtherBranch = (fn) => {
    d.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
    try { return fn(); } finally { d.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); }
  };

  const wh = (branch, type) => d.prepare(
    'SELECT id FROM warehouses WHERE branch_id = ? AND type = ?'
  ).get(branch, type).id;

  const acc = (id, qty, extra = {}) => seedOtherBranch(() => d.prepare(`
    INSERT INTO accessories (id, name, barcode, short_code, quantity, purchase_price, sell_price, category, branch_id, warehouse_id)
    VALUES (?, ?, ?, ?, ?, 40, 90, 'شواحن', ?, ?)
  `).run(id, extra.name || 'شاحن سريع', extra.barcode === undefined ? `ACC-${id}` : extra.barcode,
    extra.short_code === undefined ? `A${id}` : extra.short_code, qty,
    extra.branch || 1, extra.warehouse_id || wh(extra.branch || 1, 'accessories')));

  const dev = (id, extra = {}) => seedOtherBranch(() => d.prepare(`
    INSERT INTO devices (id, type, model, storage, ram, condition, imei1, purchase_cost, expected_price,
                         status, warehouse_id, branch_id, short_code, wholesale_price, ntra_tax)
    VALUES (?, 'iPhone', ?, ?, ?, 'used', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, extra.model || '13', extra.storage || '128', extra.ram || '4',
    extra.imei || `3500000000000${id}`, extra.cost === undefined ? 5000 : extra.cost,
    extra.price === undefined ? 7000 : extra.price,
    extra.status || 'in_stock',
    extra.warehouse_id === undefined ? wh(extra.branch || 1, 'devices') : extra.warehouse_id,
    extra.branch || 1, extra.short_code === undefined ? String(100 + id) : extra.short_code,
    extra.wholesale_price === undefined ? 6800 : extra.wholesale_price,
    extra.ntra_tax === undefined ? 15 : extra.ntra_tax));

  try {
    return await fn({ app, d, call, sid, auth, views, branchTransfers, wh, acc, dev, seedOtherBranch });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════════
// GET /branch-transfers/items — db.js:15743
// ══════════════════════════════════════════════════════════════════════
test('t-BTR-1: أصناف مخزن للشحن — النوع والفرع والحد ٣٠٠', async () => {
  await fresh(async ({ call, acc, dev, wh }) => {
    acc(101, 5, { name: 'ب' });
    acc(102, 3, { name: 'أ' });
    acc(103, 0, { name: 'صفر' });       // كمية صفر ⇒ لا يظهر
    dev(201, { model: '13' });

    const list = await call(`branch-transfers/items?warehouse_id=${wh(1, 'accessories')}&type=accessory`);
    assert.strictEqual(list.status, 200, JSON.stringify(list.body));
    assert.deepStrictEqual(list.body.map((r) => r.id), [102, 101], 'الأسماء مرتبة، والصفر مخفي');
    assert.strictEqual(Number(list.body[0].available), 3);
    assert.strictEqual(Number(list.body[0].cost), 40, 'التكلفة لا سعر البيع');

    const devices = await call(`branch-transfers/items?warehouse_id=${wh(1, 'devices')}&type=device`);
    assert.strictEqual(devices.status, 200);
    assert.strictEqual(devices.body.length, 1);
    assert.strictEqual(devices.body[0].name, 'iPhone 13', 'الاسم مركّب من النوع والموديل');
    assert.strictEqual(Number(devices.body[0].available), 1, 'الجهاز وحدة واحدة');

    // النوع الافتراضي إكسسوار
    const dflt = await call(`branch-transfers/items?warehouse_id=${wh(1, 'accessories')}`);
    assert.strictEqual(dflt.body.length, 2);

    // نوع غير معروف ⇒ قائمة فارغة لا خطأ (نفس الأصل)
    const other = await call(`branch-transfers/items?warehouse_id=${wh(1, 'accessories')}&type=nope`);
    assert.strictEqual(other.status, 200);
    assert.deepStrictEqual(other.body, []);

    const noWh = await call('branch-transfers/items?type=accessory');
    assert.strictEqual(noWh.status, 400);
    const ghost = await call('branch-transfers/items?warehouse_id=9999');
    assert.strictEqual(ghost.status, 404);
    const foreign = await call(`branch-transfers/items?warehouse_id=${wh(2, 'accessories')}`);
    assert.strictEqual(foreign.status, 403, 'مخزن فرع تاني مرفوض');
  });
});

// ══════════════════════════════════════════════════════════════════════
// GET /branch-transfers/my-warehouses — db.js:15775
// ══════════════════════════════════════════════════════════════════════
test('t-BTR-2: مخازن فرعي النشطة فقط ومرتبة بالاسم', async () => {
  await fresh(async ({ d, call, wh }) => {
    d.prepare('UPDATE warehouses SET is_active = 0 WHERE id = ?').run(wh(1, 'fixed_assets'));

    const res = await call('branch-transfers/my-warehouses');
    assert.strictEqual(res.status, 200);
    const names = res.body.map((w) => w.name);
    assert.strictEqual(res.body.length, 3, 'الموقوف مخفي');
    assert.deepStrictEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'ar')));
    assert.ok(res.body.every((w) => w.id !== wh(2, 'devices')), 'لا مخزن فرع آخر');
    assert.deepStrictEqual(Object.keys(res.body[0]).sort(), ['id', 'name', 'type']);
  });
});

// ══════════════════════════════════════════════════════════════════════
// POST /branch-transfers/send — db.js:15841
// ══════════════════════════════════════════════════════════════════════
test('t-BTR-3: إرسال إكسسوار — خصم من مخزني وشحنة معلّقة باسم فرعي', async () => {
  await fresh(async ({ d, call, acc, wh }) => {
    acc(101, 5);

    const res = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'accessory',
      item_id: 101, quantity: 2, notes: 'شحنة تجربة',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.itemName, 'شاحن سريع');

    const a = d.prepare('SELECT quantity FROM accessories WHERE id = 101').get();
    assert.strictEqual(a.quantity, 3, 'خصم ٢ من ٥');

    const t = d.prepare('SELECT * FROM warehouse_transfers WHERE id = ?').get(res.body.id);
    assert.strictEqual(t.status, 'pending');
    assert.strictEqual(t.to_warehouse_id, null, 'المستلم يختار مخزنه');
    assert.strictEqual(t.to_branch_id, 2);
    assert.strictEqual(t.branch_id, 1, 'الشحنة مملوكة للراسل');
    assert.strictEqual(t.quantity, 2);
    assert.strictEqual(Number(t.unit_price), 40);
    assert.strictEqual(Number(t.total_value), 80);
    assert.strictEqual(t.created_by, 'owner');
    assert.strictEqual(t.notes, 'شحنة تجربة');

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'BRANCH_TRANSFER_SENT'").get().n;
    assert.strictEqual(audit, 1);
  });
});

test('t-BTR-4: رفض الإرسال — نفس الفرع والموقوف ومخزن غيري وغير المتاح', async () => {
  await fresh(async ({ d, call, acc, dev, wh }) => {
    acc(101, 5);
    acc(102, 5, { branch: 1 });
    dev(201, { status: 'sold' });
    dev(202, { branch: 2 });

    const same = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 1, item_type: 'accessory', item_id: 101, quantity: 1,
    });
    assert.strictEqual(same.status, 400);
    assert.match(same.body.error, /نفس فرعك/);

    const inactive = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 3, item_type: 'accessory', item_id: 101, quantity: 1,
    });
    assert.strictEqual(inactive.status, 400);
    assert.match(inactive.body.error, /موقوف/);

    const ghostBranch = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 77, item_type: 'accessory', item_id: 101, quantity: 1,
    });
    assert.strictEqual(ghostBranch.status, 404);

    const foreignWh = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(2, 'accessories'), to_branch_id: 2, item_type: 'accessory', item_id: 101, quantity: 1,
    });
    assert.strictEqual(foreignWh.status, 400);
    assert.match(foreignWh.body.error, /مخزن تابع لفرعك/);

    const tooMany = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'accessory', item_id: 101, quantity: 9,
    });
    assert.strictEqual(tooMany.status, 400);
    assert.match(tooMany.body.error, /الكمية المتاحة 5/);

    const sold = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, item_type: 'device', item_id: 201, quantity: 1,
    });
    assert.strictEqual(sold.status, 400);
    assert.match(sold.body.error, /مش متاح/);

    const notMine = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, item_type: 'device', item_id: 202, quantity: 1,
    });
    assert.strictEqual(notMine.status, 400);
    assert.match(notMine.body.error, /مش تبع فرعك/);

    const badType = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'warehouse_item', item_id: 101, quantity: 1,
    });
    assert.strictEqual(badType.status, 400);
    assert.match(badType.body.error, /غير مدعوم/);

    // الفشل لا يترك أثرًا: لا شحنة ولا خصم
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouse_transfers').get().n, 0);
    assert.strictEqual(d.prepare('SELECT quantity FROM accessories WHERE id = 101').get().quantity, 5);
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 201').get().status, 'sold');
  });
});

test('t-BTR-5: إرسال جهاز — reserved بلا مخزن حتى الاستلام', async () => {
  await fresh(async ({ d, call, dev, wh }) => {
    dev(201);

    const res = await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, item_type: 'device', item_id: 201, quantity: 1,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const row = d.prepare('SELECT status, warehouse_id, branch_id FROM devices WHERE id = 201').get();
    assert.strictEqual(row.status, 'reserved', 'محجوز حتى لا يُباع وهو في الطريق');
    assert.strictEqual(row.warehouse_id, null, 'خرج من مخزني');
    assert.strictEqual(row.branch_id, 1, 'الملكية لسه عندي — مسؤوليتي');

    const t = d.prepare('SELECT * FROM warehouse_transfers WHERE id = ?').get(res.body.id);
    assert.strictEqual(t.item_type, 'device');
    assert.strictEqual(t.item_name, 'iPhone 13');
    assert.strictEqual(Number(t.total_value), 5000, 'بالتكلفة لا بسعر البيع');
  });
});

test('t-BTR-6: إرسال بالأصناف — أقدم N جهاز وشحنة لكل جهاز', async () => {
  await fresh(async ({ d, call, dev, wh }) => {
    // ثلاثة أجهزة نفس الصنف: نتحكّم في الأقدمية بـ`created_at`
    dev(201, { imei: '350000000000201' });
    dev(202, { imei: '350000000000202' });
    dev(203, { imei: '350000000000203' });
    dev(204, { model: '14', imei: '350000000000204' }); // صنف مختلف
    d.prepare("UPDATE devices SET created_at = '2026-01-01 10:00:00' WHERE id = 201").run();
    d.prepare("UPDATE devices SET created_at = '2026-01-02 10:00:00' WHERE id = 202").run();
    d.prepare("UPDATE devices SET created_at = '2026-01-03 10:00:00' WHERE id = 203").run();

    const sku = d.prepare("SELECT elos_sku_key(type, model, storage, ram, condition) k FROM devices WHERE id = 201").get().k;

    const res = await call('branch-transfers/send-sku', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, sku_key: sku, quantity: 2,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.count, 2);
    assert.strictEqual(res.body.itemName, 'iPhone 13');

    const reserved = d.prepare('SELECT id FROM devices WHERE status = ? ORDER BY id').all('reserved').map((r) => r.id);
    assert.deepStrictEqual(reserved, [201, 202], 'الأقدم أولًا (FIFO)');
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 203').get().status, 'in_stock');
    assert.strictEqual(d.prepare('SELECT status FROM devices WHERE id = 204').get().status, 'in_stock');

    const transfers = d.prepare('SELECT * FROM warehouse_transfers ORDER BY id').all();
    assert.strictEqual(transfers.length, 2, 'شحنة لكل جهاز');
    assert.ok(transfers.every((t) => t.quantity === 1 && t.to_branch_id === 2 && t.branch_id === 1));
    assert.deepStrictEqual(transfers.map((t) => t.item_id), [201, 202]);
    assert.strictEqual(Number(transfers[0].total_value), 5000);

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'BRANCH_TRANSFER_SENT_SKU'").get().n;
    assert.strictEqual(audit, 1);

    // الكمية أكبر من المتاح ⇒ لا شيء يتحرك (المعاملة كلها ترجع)
    const tooMany = await call('branch-transfers/send-sku', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, sku_key: sku, quantity: 5,
    });
    assert.strictEqual(tooMany.status, 400);
    assert.match(tooMany.body.error, /المتاح من الصنف ده في المخزن 1 بس/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouse_transfers').get().n, 2);

    const over = await call('branch-transfers/send-sku', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, sku_key: sku, quantity: 501,
    });
    assert.strictEqual(over.status, 400);
    assert.match(over.body.error, /أقصى 500/);

    const noSku = await call('branch-transfers/send-sku', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, sku_key: '   ', quantity: 1,
    });
    assert.strictEqual(noSku.status, 400);
  });
});

// ══════════════════════════════════════════════════════════════════════
// GET /branch-transfers/incoming · in-transit — db.js:16166 · 16181
// ══════════════════════════════════════════════════════════════════════
test('t-BTR-7: في الطريق عندي ووارد عنده — والقيمة مجموع الشحنات', async () => {
  await fresh(async ({ d, call, acc, wh }) => {
    acc(101, 10);
    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'accessory', item_id: 101, quantity: 2,
    });
    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'accessory', item_id: 101, quantity: 1,
    });

    const transit = await call('branch-transfers/in-transit');
    assert.strictEqual(transit.status, 200);
    assert.strictEqual(transit.body.count, 2);
    assert.strictEqual(transit.body.value, 120, '٨٠ + ٤٠');
    assert.strictEqual(transit.body.rows.length, 2);
    assert.strictEqual(transit.body.rows[0].to_branch_name, 'فرع تاني');

    const incoming = await call('branch-transfers/incoming');
    assert.strictEqual(incoming.status, 200);
    assert.deepStrictEqual(incoming.body, [], 'مفيش وارد لفرعي أنا');

    // من جهة الفرع التاني: يشوف الوارد، ومايشوفش «في الطريق»
    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();
    const theirIncoming = await call('branch-transfers/incoming');
    assert.strictEqual(theirIncoming.body.length, 2);
    assert.strictEqual(theirIncoming.body[0].from_branch_name, 'الرئيسية');
    assert.strictEqual(theirIncoming.body[0].from_warehouse_name, 'الإكسسوارات');
    const theirTransit = await call('branch-transfers/in-transit');
    assert.strictEqual(theirTransit.body.count, 0);

    // بعد الاستلام يخرج من القائمتين — نستلم شحنة الـ٤٠ صراحةً (الطابع
    // الزمني واحد للشحنتين، فالترتيب بـ`created_at` لا يميّزهما).
    const first = theirIncoming.body.find((r) => Number(r.total_value) === 40);
    const recv = await call(`branch-transfers/${first.id}/receive`, 'POST', {
      to_warehouse_id: wh(2, 'accessories'),
    });
    assert.strictEqual(recv.status, 200, JSON.stringify(recv.body));

    assert.strictEqual((await call('branch-transfers/incoming')).body.length, 1);
    d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
    const afterTransit = await call('branch-transfers/in-transit');
    assert.strictEqual(afterTransit.body.count, 1, 'واحدة استُلمت');
    assert.strictEqual(afterTransit.body.value, 80, 'الباقي في الطريق ٢ × ٤٠');
  });
});

// ══════════════════════════════════════════════════════════════════════
// POST /branch-transfers/:id/receive — db.js:16195 (إكسسوار)
// ══════════════════════════════════════════════════════════════════════
test('t-BTR-8: استلام إكسسوار — يزيد مخزوني أنا ويُنشئ صفّي', async () => {
  await fresh(async ({ d, call, acc, wh }) => {
    acc(101, 5);
    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'accessory', item_id: 101, quantity: 2,
    });
    const tid = d.prepare('SELECT id FROM warehouse_transfers').get().id;

    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();

    // صنف بنفس الاسم عندي ⇒ يُزاد لا يُنسخ
    acc(301, 1, { name: 'شاحن سريع', barcode: null, short_code: null, branch: 2 });

    const res = await call(`branch-transfers/${tid}/receive`, 'POST', {
      to_warehouse_id: wh(2, 'accessories'), notes: 'وصل',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.strictEqual(res.body.transferId, tid);
    assert.strictEqual(res.body.code_changed, false, 'الكود فاضي عندي فبياخد كود المرسل');
    assert.strictEqual(res.body.code.kept, true);

    const mine = d.prepare('SELECT * FROM accessories WHERE id = 301').get();
    assert.strictEqual(mine.quantity, 3, '١ + ٢');
    assert.strictEqual(mine.short_code, 'A101', 'خد كود المرسل عشان الملصق يتقري');
    assert.strictEqual(mine.barcode, 'ACC-101', 'والباركود كذلك');

    const receipt = d.prepare('SELECT * FROM warehouse_transfer_receipts WHERE transfer_id = ?').get(tid);
    assert.strictEqual(receipt.received_branch_id, 2);
    assert.strictEqual(receipt.to_warehouse_id, wh(2, 'accessories'));
    assert.strictEqual(receipt.quantity, 2);
    assert.strictEqual(receipt.received_by, 'owner');
    assert.strictEqual(receipt.branch_id, 2, 'الإيصال مملوك للمستلم');
    assert.strictEqual(receipt.notes, 'وصل');

    // صف الراسل لم يُمسّ
    const src = d.prepare('SELECT quantity, branch_id FROM accessories WHERE id = 101').get();
    assert.strictEqual(src.quantity, 3, 'الراسل خصم عند الإرسال فقط');
    assert.strictEqual(src.branch_id, 1);

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'BRANCH_TRANSFER_RECEIVED'").get().n;
    assert.strictEqual(audit, 1);

    // لا استلام مرتين
    const again = await call(`branch-transfers/${tid}/receive`, 'POST', {
      to_warehouse_id: wh(2, 'accessories'),
    });
    assert.strictEqual(again.status, 409);
    assert.match(again.body.error, /مستلمة بالفعل/);
  });
});

test('t-BTR-9: رفض الاستلام — شحنة غيري ومخزن غيري وشحنة غير موجودة', async () => {
  await fresh(async ({ d, call, acc, wh }) => {
    acc(101, 5);
    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'accessories'), to_branch_id: 2, item_type: 'accessory', item_id: 101, quantity: 1,
    });
    const tid = d.prepare('SELECT id FROM warehouse_transfers').get().id;

    // أنا الراسل: الشحنة مش لفرعي
    const notMine = await call(`branch-transfers/${tid}/receive`, 'POST', {
      to_warehouse_id: wh(1, 'accessories'),
    });
    assert.strictEqual(notMine.status, 403);
    assert.match(notMine.body.error, /مش لفرعك/);

    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();

    const foreignWh = await call(`branch-transfers/${tid}/receive`, 'POST', {
      to_warehouse_id: wh(1, 'accessories'),
    });
    assert.strictEqual(foreignWh.status, 400);
    assert.match(foreignWh.body.error, /مخزن تابع لفرعك/);

    const ghostWh = await call(`branch-transfers/${tid}/receive`, 'POST', { to_warehouse_id: 9999 });
    assert.strictEqual(ghostWh.status, 404);

    const noWh = await call(`branch-transfers/${tid}/receive`, 'POST', {});
    assert.strictEqual(noWh.status, 400);

    const ghost = await call('branch-transfers/9999/receive', 'POST', { to_warehouse_id: wh(2, 'accessories') });
    assert.strictEqual(ghost.status, 404);

    // لا شيء تغيّر
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM warehouse_transfer_receipts').get().n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM accessories WHERE branch_id = 2').get().n, 0);
  });
});

test('t-BTR-10: استلام جهاز — نسخة كاملة الخانات وكود جديد عند التصادم', async () => {
  await fresh(async ({ d, call, dev, wh }) => {
    dev(201, { short_code: '100201', wholesale_price: 6800, ntra_tax: 15 });
    d.prepare('UPDATE devices SET machine_category = ?, thread_count = ? WHERE id = 201').run('industrial', 12);

    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, item_type: 'device', item_id: 201, quantity: 1,
    });
    const tid = d.prepare('SELECT id FROM warehouse_transfers').get().id;

    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();

    // الكود نفسه مستخدم عندي على جهاز تاني ⇒ كود جديد
    dev(401, { branch: 2, short_code: '100201', imei: '350000000000401' });

    const res = await call(`branch-transfers/${tid}/receive`, 'POST', {
      to_warehouse_id: wh(2, 'devices'),
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.code_changed, true, 'الملصق القديم مش هيتقري');
    assert.strictEqual(res.body.code.old_code, '100201');
    assert.notStrictEqual(res.body.code.new_code, '100201');

    const copy = d.prepare("SELECT * FROM devices WHERE branch_id = 2 AND id <> 401").get();
    assert.ok(copy, 'صف جديد عند المستلم');
    assert.strictEqual(copy.status, 'in_stock');
    assert.strictEqual(copy.warehouse_id, wh(2, 'devices'));
    assert.strictEqual(copy.model, '13');
    assert.strictEqual(copy.storage, '128');
    assert.strictEqual(copy.ram, '4', 'الرام ما يضيعش مع التحويل');
    assert.strictEqual(Number(copy.wholesale_price), 6800);
    assert.strictEqual(Number(copy.ntra_tax), 15);
    assert.strictEqual(copy.machine_category, 'industrial', 'خانات الماكينة تتنقل (M172)');
    assert.strictEqual(copy.thread_count, 12);
    assert.strictEqual(Number(copy.purchase_cost), 5000, 'التكلفة تتنقل كما هي');
    assert.strictEqual(copy.short_code, res.body.code.new_code);
    assert.strictEqual(copy.location, null);

    // صف الراسل لم يُمسّ
    const src = d.prepare('SELECT status, warehouse_id, branch_id FROM devices WHERE id = 201').get();
    assert.strictEqual(src.status, 'reserved');
    assert.strictEqual(src.warehouse_id, null);
    assert.strictEqual(src.branch_id, 1);
  });
});

test('t-BTR-11: الجهاز الراجع لفرعه يُصحّى لا يُنسخ', async ({ skip } = {}) => {
  await fresh(async ({ d, call, dev, wh }) => {
    dev(201, { short_code: '100201' });

    // ١ ⇒ ٢
    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(1, 'devices'), to_branch_id: 2, item_type: 'device', item_id: 201, quantity: 1,
    });
    const out = d.prepare('SELECT id FROM warehouse_transfers').get().id;
    d.prepare('UPDATE sync_control SET branch_id = 2 WHERE id = 1').run();
    const r1 = await call(`branch-transfers/${out}/receive`, 'POST', { to_warehouse_id: wh(2, 'devices') });
    assert.strictEqual(r1.status, 200, JSON.stringify(r1.body));

    const atTwo = d.prepare('SELECT id, short_code FROM devices WHERE branch_id = 2').get();
    assert.strictEqual(atTwo.short_code, '100201', 'الكود فاضي عند المستلم فخده');

    // ٢ ⇒ ١ (راجع لفرعه)
    await call('branch-transfers/send', 'POST', {
      from_warehouse_id: wh(2, 'devices'), to_branch_id: 1, item_type: 'device', item_id: atTwo.id, quantity: 1,
    });
    const back = d.prepare('SELECT id FROM warehouse_transfers WHERE to_branch_id = 1').get().id;
    d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

    const before = d.prepare('SELECT COUNT(*) n FROM devices').get().n;
    const r2 = await call(`branch-transfers/${back}/receive`, 'POST', { to_warehouse_id: wh(1, 'devices') });
    assert.strictEqual(r2.status, 200, JSON.stringify(r2.body));
    assert.strictEqual(r2.body.code.returned_home, true, 'نفس الجهاز رجع لصاحبه');
    assert.strictEqual(r2.body.code_changed, false, 'ولا ملصق جديد');

    const after = d.prepare('SELECT COUNT(*) n FROM devices').get().n;
    assert.strictEqual(after, before, 'مافيش صف جديد');

    const home = d.prepare('SELECT * FROM devices WHERE id = 201').get();
    assert.strictEqual(home.status, 'in_stock', 'الجهاز رجع المخزن');
    assert.strictEqual(home.warehouse_id, wh(1, 'devices'));
    assert.strictEqual(home.short_code, '100201', 'بكوده الأصلي');
    assert.strictEqual(home.location, null, 'الرف القديم مابقاش مضمون');
  });
});

// ══════════════════════════════════════════════════════════════════════
// نطاق العرض — db.js:16118 · 16126
// ══════════════════════════════════════════════════════════════════════
test('t-BTR-12: نطاق العرض على الجلسة — تبديل جهاز لا يغيّر جهازًا آخر', async () => {
  await fresh(async ({ call, auth, views }) => {
    // جهاز تاني بنفس الصلاحية (مدير) — العزل على الجلسة لا على الدور.
    const other = auth.login({ username: 'owner2', password: 'owner2-1234' }).sessionId;

    const initial = await call('branch-scope');
    assert.strictEqual(initial.status, 200);
    assert.strictEqual(initial.body.scope, 'me');
    assert.strictEqual(initial.body.branchId, 1);

    const setAll = await call('branch-scope', 'POST', { scope: 'all' });
    assert.strictEqual(setAll.status, 200, JSON.stringify(setAll.body));
    assert.strictEqual(setAll.body.scope, 'all');
    assert.strictEqual((await call('branch-scope')).body.scope, 'all');

    // الجلسة التانية ما شافتش التغيير
    assert.strictEqual((await call('branch-scope', 'GET', null, other)).body.scope, 'me');

    // رقم فرع مقبول، وغير المقبول يُطبَّع إلى 'me'
    assert.strictEqual((await call('branch-scope', 'POST', { scope: '2' })).body.scope, '2');
    assert.strictEqual((await call('branch-scope', 'POST', { scope: 'خربان' })).body.scope, 'me');

    // النطاق المحفوظ يصل للاستعلامات عبر `url.__scope` (db.js:2360)
    viewScope.set('all');
    const url = new URL('elos-db://sales');
    url.__scope = viewScope.get(null);
    assert.strictEqual(views.scope('s', url), '1=1');
    url.__scope = '2';
    assert.strictEqual(views.scope('s', url), 's.branch_id = 2');
    // بارامتر الرابط يتقدّم على النطاق المحفوظ
    const withParam = new URL('elos-db://sales?branch_scope=all');
    withParam.__scope = '2';
    assert.strictEqual(views.scope('s', withParam), '1=1');
    viewScope.set('me');
  });
});

test('t-BTR-13: تغيير النطاق للمدير فقط', async () => {
  await fresh(async ({ call }) => {
    const res = await call('branch-scope', 'POST', { scope: 'all' });
    assert.strictEqual(res.status, 403);
    // الرّفض قد يقع في بوابة الصلاحية قبل المعالج أو في `requireAdmin` نفسه؛
    // الحالة واحدة (403) والرسالة تختلف — والمهم أن النطاق لم يتغيّر.
    assert.ok(/المديرين|صلاحية/.test(res.body.error), res.body.error);
    // الكاشير لا يقرأ النطاق أصلاً (لا صلاحية على الفروع) — الرفض هنا
    // مقصود ومطابق للأصل: المبدّل لا يظهر له في الواجهة.
    const read = await call('branch-scope');
    assert.strictEqual(read.status, 403);
    assert.strictEqual(viewScope.get('no-such-session'), 'me', 'النطاق العام لم يتغيّر');
  }, { withNotAdminPower: true });
});
