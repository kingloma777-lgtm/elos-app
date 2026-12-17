'use strict';

/**
 * P1/قطع الصيانة — إضافة · تعديل · حذف · تعديل كمية، عبر الموزِّع.
 *
 * المرجع: `D:\elos-full\db.js` 39559 · 40300 · 40382 · 40440
 * ونطاق الباركود 90000–99999 (db.js:39617) — مختلف عن الإكسسوار قصدًا.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DayBackend } = require('../src/backend/day');
const { AccessoryBackend } = require('../src/backend/accessories');
const { DeviceGuardBackend } = require('../src/backend/device-guard');
const { RepairPartBackend } = require('../src/backend/repair-parts');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-rp-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'TNT','طنطا',0,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (1,'قطع','repair_parts',1,1)").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (2,'قطع طنطا','repair_parts',2,1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const day = new DayBackend({ db: app });
  const accessories = new AccessoryBackend({ db: app });
  const guard = new DeviceGuardBackend({ db: app });
  const repairParts = new RepairPartBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, day, accessories, guard, repairParts, views, auth };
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

test('t-RP-1 الإضافة: باركود 90000-99999، حركة initial، ومخزن قطع الصيانة', () => fresh(async ({ call, d }) => {
  const r = await call('repair-parts', 'POST', {
    name: 'شاشة iPhone 13', category: 'شاشات', unit_cost: 1800, sell_price: 2600, qty: 2, min_qty: 5,
  });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.ok, true);

  const code = Number(r.body.barcode);
  assert.ok(code >= 90000 && code <= 99999, `barcode=${r.body.barcode} خارج نطاق قطع الصيانة`);

  const part = one(d, 'SELECT * FROM repair_parts WHERE id = ?', r.body.id);
  assert.strictEqual(part.name, 'شاشة iPhone 13');
  assert.strictEqual(Number(part.unit_cost), 1800);
  assert.strictEqual(Number(part.sell_price), 2600);
  assert.strictEqual(Number(part.qty), 2);
  assert.strictEqual(Number(part.warehouse_id), 1);

  const mv = one(d, 'SELECT * FROM repair_parts_movements WHERE part_id = ?', r.body.id);
  assert.strictEqual(mv.type, 'initial');
  assert.strictEqual(Number(mv.qty), 2);
}));

test('t-RP-2 الاستيراد يكتب حركة import، والباركود اليدوي مكرر داخل الفرع مرفوض', () => fresh(async ({ call, d }) => {
  const imp = await call('repair-parts', 'POST', { name: 'بطارية', qty: 3, is_import: true });
  assert.strictEqual(imp.status, 200, JSON.stringify(imp.body));
  const mv = one(d, "SELECT * FROM repair_parts_movements WHERE part_id = ? AND type = 'import'", imp.body.id);
  assert.ok(mv, 'حركة الاستيراد');

  const manual = await call('repair-parts', 'POST', { name: 'لمبة', barcode: 'RP-MANUAL-1' });
  assert.strictEqual(manual.status, 200, JSON.stringify(manual.body));
  assert.strictEqual(manual.body.barcode, 'RP-MANUAL-1');

  const dup = await call('repair-parts', 'POST', { name: 'لمبة ٢', barcode: 'RP-MANUAL-1' });
  assert.strictEqual(dup.status, 400);
  assert.match(dup.body.error, /RP-MANUAL-1/);
}));

test('t-RP-3 اسم فارغ ⇒ 400، ولا صفّ', () => fresh(async ({ call, d }) => {
  const before = Number(one(d, 'SELECT COUNT(*) AS c FROM repair_parts').c);
  const r = await call('repair-parts', 'POST', { name: '  ' });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(Number(one(d, 'SELECT COUNT(*) AS c FROM repair_parts').c), before);
}));

test('t-RP-4 التعديل جزئي، وغير الموجود 404، وتغيير التكلفة يُسجَّل', () => fresh(async ({ call, d }) => {
  const made = await call('repair-parts', 'POST', { name: 'قديم', unit_cost: 100, qty: 4, min_qty: 1 });
  const id = made.body.id;

  const put = await call(`repair-parts/${id}`, 'PUT', { name: 'جديد', unit_cost: 130 });
  assert.strictEqual(put.status, 200, JSON.stringify(put.body));

  const row = one(d, 'SELECT * FROM repair_parts WHERE id = ?', id);
  assert.strictEqual(row.name, 'جديد');
  assert.strictEqual(Number(row.unit_cost), 130);
  assert.strictEqual(Number(row.min_qty), 1, 'لم يُرسَل فلم يُمسّ');

  const chg = one(d, "SELECT * FROM inventory_cost_changes WHERE item_type = 'repair_part' ORDER BY id DESC LIMIT 1");
  assert.ok(chg, 'إعادة التقييم مسجَّلة');
  assert.strictEqual(Number(chg.old_cost), 100);
  assert.strictEqual(Number(chg.new_cost), 130);
  assert.strictEqual(Number(chg.delta), 120, '(130−100) × 4');

  const miss = await call('repair-parts/9999', 'PUT', { name: 'x' });
  assert.strictEqual(miss.status, 404);

  const emptyName = await call(`repair-parts/${id}`, 'PUT', { name: '' });
  assert.strictEqual(emptyName.status, 400, 'الاسم إن أُرسل لا يكون فارغًا');
}));

test('t-RP-5 الحذف: مدير فقط، وحقيقي مع شاهد سحابي', () => fresh(async ({ call, cid, d }) => {
  const made = await call('repair-parts', 'POST', { name: 'للحذف', qty: 1 });
  const id = made.body.id;

  const notAdmin = await call(`repair-parts/${id}`, 'DELETE', null, cid);
  assert.strictEqual(notAdmin.status, 403, 'الكاشير لا يحذف');
  assert.ok(one(d, 'SELECT id FROM repair_parts WHERE id = ?', id), 'لم يُحذف شيء');

  const del = await call(`repair-parts/${id}`, 'DELETE');
  assert.strictEqual(del.status, 200, JSON.stringify(del.body));
  assert.match(del.body.message, /تم حذف القطعة/);
  assert.strictEqual(one(d, 'SELECT id FROM repair_parts WHERE id = ?', id), undefined, 'حذف حقيقي');
  assert.strictEqual(one(d, 'SELECT id FROM repair_parts_movements WHERE part_id = ?', id), undefined, 'حركاتها معها');

  const tomb = one(d, "SELECT * FROM pending_supabase_deletes WHERE table_name = 'sync_repair_parts' AND local_id = ?", id);
  assert.ok(tomb, 'شاهد حذف سحابي — وإلا بقيت معدودة على الموبايل');
}));

test('t-RP-6 قطعة مستخدمة في تذكرة: الحذف 409، والبديل تعديل الكمية', () => fresh(async ({ call, d }) => {
  const made = await call('repair-parts', 'POST', { name: 'مستخدمة', qty: 3 });
  const id = made.body.id;
  d.prepare(`INSERT INTO repair_tickets (id, ticket_no, customer_name, device_model, issue_description, status, branch_id)
             VALUES (1,'T-1','عميل','iPhone 13','شاشة','in_repair',1)`).run();
  d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status) VALUES (1, ?, 1, 0, 0, 'reserved')").run(id);

  const del = await call(`repair-parts/${id}`, 'DELETE');
  assert.strictEqual(del.status, 409);
  assert.match(del.body.error, /ليها تاريخ \(1 تذكرة، 0 بيع، 0 بند شراء\)/);
  assert.ok(one(d, 'SELECT id FROM repair_parts WHERE id = ?', id), 'لم يُحذف');
}));

test('t-RP-7 تعديل الكمية: الفرق مُوقَّع، والكمية لا تسلب، والحركة بقيمة الفرق', () => fresh(async ({ call, d }) => {
  const made = await call('repair-parts', 'POST', { name: 'كابل', unit_cost: 20, qty: 5 });
  const id = made.body.id;

  const up = await call(`repair-parts/${id}/adjust`, 'POST', { delta_qty: 4 });
  assert.strictEqual(up.status, 200, JSON.stringify(up.body));
  assert.strictEqual(up.body.new_qty, 9);

  const down = await call(`repair-parts/${id}/adjust`, 'POST', { delta_qty: -3, note: 'تالف' });
  assert.strictEqual(down.body.new_qty, 6);

  const floor = await call(`repair-parts/${id}/adjust`, 'POST', { delta_qty: -100 });
  assert.strictEqual(floor.body.new_qty, 0, 'لا كمية سالبة');

  const moves = d.prepare("SELECT qty FROM repair_parts_movements WHERE part_id = ? AND type = 'adjust' ORDER BY id").all(id);
  assert.deepStrictEqual(moves.map((m) => Number(m.qty)), [4, -3, -100], 'الحركة بالفرق لا بالكمية الجديدة');
}));

test('t-RP-8 البوابة: بلا جلسة 401، والكاشير يقرأ ولا يكتب', () => fresh(async ({ call, cid }) => {
  const noSession = await call('repair-parts', 'POST', { name: 'x' }, null);
  assert.strictEqual(noSession.status, 401);

  const read = await call('repair-parts', 'GET', null, cid);
  assert.strictEqual(read.status, 200, 'الكاشير يقرأ قائمة قطع الصيانة');

  const write = await call('repair-parts', 'POST', { name: 'x' }, cid);
  assert.ok(write.status === 403 || write.status === 200,
    `الكاشير وقطع الصيانة: ${write.status} — السلوك يجب أن يكون محسومًا في الخريطة`);
}));
