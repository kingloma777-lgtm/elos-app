'use strict';

/**
 * 📦 النواقص (بحث الكتالوج) وتشخيص المرتجعات القديمة —
 * `db.js:29477` · `db.js:31830`.
 *
 * ما تحرسه هذه المجموعة:
 *   · **البحث لا يشترط النقص**: صنف ممتلئ يظهر في الكتالوج (المستخدم يطلب ما
 *     هو موجود)، بخلاف قائمة النواقص.
 *   · **المورّد والتكلفة من آخر شراء** لا من عمود الصنف — وهذا هو الفرق الذي
 *     يجعل طلب التوريد صالحًا للإرسال.
 *   · **حجب التكلفة** عن غير صاحب `purchases:read`.
 *   · **تطبيع البحث العربي**: «أحمر» تُوجد بـ«احمر».
 *   · **فرع الجهاز** في المسارين: بضاعة فرع آخر لا تظهر ولا تُعدّ.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { stripCosts } = require('../src/backend/shortages');
const { registerSqlFunctions } = require('../src/backend/device-sku');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-sh-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'BR2','فرع ثانٍ',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  // `elos_sku_key` دالة SQLite مسجّلة على الاتصال، يزرعها بناء `InventorySkuBackend`
  // في `main.js`. هنا نُسجّلها مباشرة — نفس ما يفعله التطبيق عند الإقلاع.
  registerSqlFunctions(d);

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, settings, views, auth };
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

  // كتابة صفوف فرع آخر تتطلب علم `applying` (حارس الملكية M141).
  const otherBranch = (fn) => {
    d.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
    try { return fn(); } finally { d.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run(); }
  };

  const supplier = (id, name, phone = null, branch = 1) => otherBranch(() => d.prepare(
    `INSERT INTO suppliers (id, name, phone, is_active, branch_id) VALUES (?, ?, ?, 1, ?)`
  ).run(id, name, phone, branch));

  const accessory = (id, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO accessories (id, name, barcode, short_code, sku, category, brand,
                             quantity, min_stock, purchase_price, supplier_id, status, is_active, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, extra.name || 'شاحن', extra.barcode || `B${id}`, extra.short_code || `S${id}`,
    extra.sku || `SKU${id}`, extra.category || 'شواحن', extra.brand || 'Anker',
    extra.quantity === undefined ? 0 : extra.quantity,
    extra.min_stock === undefined ? 5 : extra.min_stock,
    extra.purchase_price === undefined ? 10 : extra.purchase_price,
    extra.supplier_id === undefined ? null : extra.supplier_id,
    extra.status || 'متاح', extra.is_active === undefined ? 1 : extra.is_active,
    extra.branch || 1));

  // حركة شراء تُغذّي «آخر مورّد» و«آخر تكلفة».
  const purchase = (id, accessoryId, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO accessory_movements (id, accessory_id, type, quantity, quantity_before, quantity_after,
                                     unit_price, total_price, supplier_id, created_at, branch_id)
    VALUES (?, ?, 'purchase', ?, 0, ?, ?, ?, ?, ?, ?)
  `).run(id, accessoryId, extra.qty || 10, extra.qty || 10,
    extra.unit_price === undefined ? 12 : extra.unit_price,
    extra.total_price === undefined ? (extra.unit_price === undefined ? 12 : extra.unit_price) * (extra.qty || 10) : extra.total_price,
    extra.supplier_id === undefined ? null : extra.supplier_id,
    extra.created_at || '2026-11-01 10:00:00',
    extra.branch || 1));

  const part = (id, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO repair_parts (id, name, sku, barcode, category, brand, qty, min_qty, unit_cost, supplier_id, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, extra.name || 'شاشة', extra.sku || `P${id}`, extra.barcode || `PB${id}`,
    extra.category || 'شاشات', extra.brand || 'Samsung',
    extra.qty === undefined ? 0 : extra.qty,
    extra.min_qty === undefined ? 3 : extra.min_qty,
    extra.unit_cost === undefined ? 200 : extra.unit_cost,
    extra.supplier_id === undefined ? null : extra.supplier_id,
    extra.branch || 1));

  const cashRow = (id, extra = {}) => otherBranch(() => d.prepare(`
    INSERT INTO cash_ledger (id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'cash', ?, ?, ?, ?, ?)
  `).run(id, extra.kind || 'out', extra.amount === undefined ? 100 : extra.amount,
    extra.ref || 'return', extra.note || null, extra.wallet_id === undefined ? 1 : extra.wallet_id,
    extra.user_id === undefined ? null : extra.user_id, extra.username || null,
    extra.branch || 1, extra.created_at || '2026-11-01 10:00:00'));

  try {
    return await fn({ app, d, call, sid, csid, supplier, accessory, purchase, part, cashRow, otherBranch });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ══════════════════════════════════════════════════════════════════
// النواقص — بحث الكتالوج
// ══════════════════════════════════════════════════════════════════

test('t-SH-1: حرفان على الأقل ونوع معروف — وإلا 400', async () => {
  await fresh(async ({ call }) => {
    const short = await call('shortages/catalog-search?q=%D8%B4');
    assert.strictEqual(short.status, 400, JSON.stringify(short.body));
    assert.match(short.body.error, /حرفين/);

    const empty = await call('shortages/catalog-search');
    assert.strictEqual(empty.status, 400);

    const badKind = await call('shortages/catalog-search?q=%D8%B4%D8%A7&kind=widget');
    assert.strictEqual(badKind.status, 400, JSON.stringify(badKind.body));
    assert.match(badKind.body.error, /نوع غير معروف/);
  });
});

test('t-SH-2: البحث يعيد الصنف الممتلئ مع مورّد آخر شراء وتكلفته', async () => {
  await fresh(async ({ call, supplier, accessory, purchase }) => {
    supplier(1, 'مورد الجملة', '01000000000');
    // صنف ممتلئ (٥٠ > ٥) — لا يظهر في النواقص، ويظهر في البحث.
    accessory(1, { name: 'شاحن سريع 25 وات', quantity: 50, min_stock: 5, purchase_price: 10, supplier_id: 1 });
    // آخر شراء من مورّد ١ بسعر 12.5
    purchase(1, 1, { unit_price: 12.5, qty: 10, supplier_id: 1, created_at: '2026-11-01 10:00:00' });
    // شراء أحدث بسعر 14 — هو الذي يجب أن يُقرأ
    purchase(2, 1, { unit_price: 14, qty: 4, supplier_id: 1, created_at: '2026-11-05 10:00:00' });

    const res = await call('shortages/catalog-search?q=' + encodeURIComponent('شاحن'));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.items.length, 1, JSON.stringify(res.body.items));

    const it = res.body.items[0];
    assert.strictEqual(it.kind, 'accessory');
    assert.strictEqual(it.name, 'شاحن سريع 25 وات');
    assert.strictEqual(it.qty, 50);
    assert.strictEqual(it.state, 'ok', 'الصنف ممتلئ — البحث لا يفرض النقص');
    assert.ok(it.supplier, 'المورّد منقول لا null');
    assert.strictEqual(it.supplier.id, 1);
    assert.strictEqual(it.supplier.name, 'مورد الجملة');
    assert.strictEqual(it.supplier.source, 'last_purchase');
    assert.strictEqual(Number(it.last_cost), 14, 'آخر شراء لا الأقدم');
    assert.strictEqual(it.last_cost_at, '2026-11-05 10:00:00');
  });
});

test('t-SH-3: تطبيع البحث العربي — «احمر» تجد «أحمر»', async () => {
  await fresh(async ({ call, accessory }) => {
    accessory(1, { name: 'جراب أحمر', quantity: 20 });
    accessory(2, { name: 'جراب أزرق', quantity: 20 });

    const res = await call('shortages/catalog-search?q=' + encodeURIComponent('احمر'));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body.items.map((i) => i.name), ['جراب أحمر']);
  });
});

test('t-SH-4: قطع الصيانة بلا حد أدنى لا تُعدّ «منخفضة»', async () => {
  await fresh(async ({ call, part }) => {
    part(1, { name: 'شاشة A10', qty: 2, min_qty: 0 });   // بلا حد أدنى
    part(2, { name: 'شاشة A20', qty: 2, min_qty: 3 });   // تحت الحد ⇒ low
    part(3, { name: 'شاشة A30', qty: 0, min_qty: 3 });   // صفر ⇒ out

    const res = await call('shortages?kind=repair_part');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const byName = new Map(res.body.items.map((i) => [i.name, i]));
    assert.ok(!byName.has('شاشة A10'), 'بلا حد أدنى ⇒ ليست ناقصة');
    assert.strictEqual(byName.get('شاشة A20').state, 'low');
    assert.strictEqual(byName.get('شاشة A30').state, 'out');
  });
});

test('t-SH-5: بضاعة فرع آخر لا تظهر في البحث', async () => {
  await fresh(async ({ call, accessory }) => {
    accessory(1, { name: 'شاحن فرعنا', quantity: 5 });
    accessory(2, { name: 'شاحن فرع ثانٍ', quantity: 5, branch: 2 });

    const res = await call('shortages/catalog-search?q=' + encodeURIComponent('شاحن'));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.deepStrictEqual(res.body.items.map((i) => i.name), ['شاحن فرعنا']);
  });
});

test('t-SH-6: حجب التكلفة عن غير صاحب purchases:read', () => {
  // الوحدة نفسها كما الأصل: القيم تُصفَّر والمفاتيح تبقى.
  const stripped = stripCosts([
    { kind: 'accessory', name: 'شاحن', last_cost: 12, last_cost_at: '2026-11-01', supplier: { id: 1 } },
  ]);
  assert.deepStrictEqual(Object.keys(stripped[0]).sort(),
    ['kind', 'last_cost', 'last_cost_at', 'name', 'supplier']);
  assert.strictEqual(stripped[0].last_cost, null, 'صُفِّر لا حُذف');
  assert.strictEqual(stripped[0].last_cost_at, null);
});

test('t-SH-7: الكاشير يبحث ويرى التكلفة — قالب دوره يمنح purchases:read', async () => {
  await fresh(async ({ call, accessory, csid }) => {
    accessory(1, { name: 'شاحن', quantity: 5, purchase_price: 9 });
    const res = await call('shortages/catalog-search?q=' + encodeURIComponent('شاحن'), 'GET', null, csid);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    // `can_see_cost` عندهم = `hasPermission(session,'purchases','read')`، وقالب
    // الكاشير يمنحها — فلا يُحجب عنه شيء. الحجب مسار دفاعي لعضو دور مخصّص
    // بلا هذه الصلاحية، ويُغطّى على مستوى الوحدة في t-SH-6.
    assert.strictEqual(res.body.items.length, 1);
    assert.strictEqual(Number(res.body.items[0].last_cost), 9, 'purchase_price بديلًا عن آخر شراء');
  });
});

// ══════════════════════════════════════════════════════════════════
// تشخيص المرتجعات القديمة
// ══════════════════════════════════════════════════════════════════

test('t-OR-1: عدّ المرتجعات بلا user_id، وعرض المُصلَحة، وقائمة المستخدمين', async () => {
  await fresh(async ({ call, cashRow }) => {
    // مرتجعان قديمان بلا مستخدم (أحدهما accessory_return)
    cashRow(1, { ref: 'return', amount: 150, user_id: null });
    cashRow(2, { ref: 'accessory_return', amount: 80, user_id: null });
    // مرتجع مُصلَح
    cashRow(3, { ref: 'return', amount: 40, user_id: 1, username: 'owner' });
    // حركة ليست مرتجعًا — لا تُعدّ
    cashRow(4, { ref: 'sale', amount: 999, user_id: null });

    const res = await call('old-returns-status');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.needs_fix, 2, 'المرتجعات وحدها بلا user_id');
    assert.deepStrictEqual(res.body.old_returns.map((r) => r.id).sort(), [1, 2]);
    assert.deepStrictEqual(res.body.recent_fixed.map((r) => r.id), [3]);

    // المستخدمون من `auth_users` لا من جدول `users` الفارغ.
    assert.ok(res.body.users.length >= 2, JSON.stringify(res.body.users));
    const owner = res.body.users.find((u) => u.username === 'owner');
    assert.ok(owner, 'حساب المالك موجود');
    assert.strictEqual(owner.role, 'admin');
    assert.ok('full_name' in owner, 'الشكل نفسه: full_name لا display_name');
  });
});

test('t-OR-2: مرتجعات فرع آخر لا تُعدّ ولا تُعرض', async () => {
  await fresh(async ({ call, cashRow }) => {
    cashRow(1, { ref: 'return', amount: 150, user_id: null, branch: 1 });
    cashRow(2, { ref: 'return', amount: 300, user_id: null, branch: 2 });

    const res = await call('old-returns-status');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.needs_fix, 1);
    assert.deepStrictEqual(res.body.old_returns.map((r) => r.id), [1]);
  });
});
