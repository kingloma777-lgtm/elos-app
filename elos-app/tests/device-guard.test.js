'use strict';

/**
 * P1/فحص الأجهزة — `check-imei` والبلاك ليست وإعداد الباركود عبر الموزِّع.
 *
 * المرجع: `D:\elos-full\db.js`
 *   GET    /check-imei/:imei  23655 — تفريق «في المحل» من «خرج منه»
 *   GET    /blacklist         23725 — status افتراضه active، وsearch على ٤ أعمدة
 *   POST   /blacklist         23754 — 409 للنشط المكرر
 *   PUT    /blacklist/:id     23792 — جزئي، وغير الموجود 404
 *   DELETE /blacklist/:id     23821 — حذف حقيقي
 *   GET    /barcode-config    35213 — مصفوفة الفرع، و`[]` بلا جدول
 *   PUT    /barcode-config/:type 35223 — النوع من ثلاثة، ثم مدير
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceGuardBackend } = require('../src/backend/device-guard');
const { AccessoryBackend } = require('../src/backend/accessories');
const { DayBackend } = require('../src/backend/day');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-guard-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO warehouses (id, name, type, branch_id, is_active) VALUES (1,'مخزن','accessories',1,1)").run();
  d.prepare(`INSERT INTO barcode_config (branch_id, type, prefix, start_from, length, numeric_length, encoding, auto_generate, is_active)
             VALUES (1,'device','DV',1,10,6,'CODE128C',1,1)`).run();
  d.prepare(`INSERT INTO barcode_config (branch_id, type, prefix, start_from, length, numeric_length, encoding, auto_generate, is_active)
             VALUES (1,'accessory','AC',500000,9,6,'CODE128C',1,1)`).run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const accessories = new AccessoryBackend({ db: app });
  const day = new DayBackend({ db: app });
  const guard = new DeviceGuardBackend({ db: app });
  const views = createViews({ app });

  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier' });

  const ctx = { app, slice, day, accessories, guard, views, auth };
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
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, ctx, auth, guard, sid, cid, call, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const one = (d, sql, ...a) => d.prepare(sql).get(...a);

function addDevice(d, imei, status = 'in_stock') {
  d.prepare(`INSERT INTO devices (type, model, storage, ram, condition, color, imei1,
               purchase_cost, expected_price, status, branch_id)
             VALUES ('Apple','iPhone 13','128','4','used','أسود',?, 9000, 11500, ?, 1)`).run(imei, status);
  return Number(one(d, 'SELECT last_insert_rowid() AS id').id);
}

// ══════════════════════════════════════════════════════════════════
// GET /check-imei/:imei — 23655
// ══════════════════════════════════════════════════════════════════

test('t-GRD-1 IMEI غير موجود: لا تحذير ولا وجود', () => fresh(async ({ call }) => {
  const r = await call('check-imei/356789012345678');
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.imei, '356789012345678');
  assert.strictEqual(r.body.exists_in_inventory, false);
  assert.strictEqual(r.body.in_blacklist, false);
  assert.deepStrictEqual(r.body.warnings, []);
}));

test('t-GRD-2 جهاز في المحل: تحذير يمنع، وجهاز خرج منه: معلومة لا تمنع', () => fresh(async ({ call, d }) => {
  addDevice(d, '356789012345001', 'in_stock');
  const inShop = await call('check-imei/356789012345001');
  assert.strictEqual(inShop.body.exists_in_inventory, true);
  assert.strictEqual(inShop.body.warnings[0].severity, 'warning');
  assert.match(inShop.body.warnings[0].message, /موجود بالفعل/);
  assert.match(inShop.body.warnings[0].device, /متاح/);

  addDevice(d, '356789012345002', 'sold');
  const out = await call('check-imei/356789012345002');
  assert.strictEqual(out.body.exists_in_inventory, false, 'المباع ليس في المخزون');
  assert.strictEqual(out.body.warnings[0].severity, 'info');
  assert.match(out.body.warnings[0].device, /مباع/);
}));

test('t-GRD-3 التكرار يُرجّح الموجود فعلًا لا الأحدث', () => fresh(async ({ call, d }) => {
  addDevice(d, '356789012345010', 'sold');       // الأقدم لكنه خرج
  addDevice(d, '356789012345010', 'in_stock');   // الأحدث وموجود
  const r = await call('check-imei/356789012345010');
  assert.strictEqual(r.body.inventory_device.status, 'in_stock');
  assert.strictEqual(r.body.exists_in_inventory, true);
}));

test('t-GRD-4 IMEI في البلاك ليست: تحذير danger ومعه بيانات المالك', () => fresh(async ({ call }) => {
  await call('blacklist', 'POST', {
    imei: '356789012345020', device_name: 'iPhone 13', owner_name: 'أحمد', owner_phone: '0100',
    reason: 'مسروق',
  });
  const r = await call('check-imei/356789012345020');
  assert.strictEqual(r.body.in_blacklist, true);
  assert.strictEqual(r.body.blacklist_info.owner_name, 'أحمد');
  const w = r.body.warnings.find((x) => x.type === 'blacklist');
  assert.ok(w, 'تحذير البلاك ليست موجود');
  assert.strictEqual(w.severity, 'danger');
  assert.strictEqual(w.reason, 'مسروق');
}));

test('t-GRD-5 IMEI قصير ⇒ 400', () => fresh(async ({ call }) => {
  const r = await call('check-imei/123');
  assert.strictEqual(r.status, 400);
  assert.match(r.body.error, /IMEI/);
}));

// ══════════════════════════════════════════════════════════════════
// /blacklist — 23725 · 23754 · 23792 · 23821
// ══════════════════════════════════════════════════════════════════

test('t-GRD-6 القائمة: active افتراضًا، all للكل، وsearch على أربعة أعمدة', () => fresh(async ({ call }) => {
  const a = await call('blacklist', 'POST', { imei: '356789012345030', device_name: 'نوكيا', owner_name: 'سامي' });
  const b = await call('blacklist', 'POST', { imei: '356789012345031', device_name: 'سامسونج', owner_name: 'منى' });
  await call(`blacklist/${b.body.id}`, 'PUT', { status: 'resolved' });

  const active = await call('blacklist');
  assert.strictEqual(active.status, 200);
  assert.strictEqual(active.body.count, 1, 'النشط وحده');
  assert.strictEqual(active.body.blacklist[0].imei, '356789012345030');

  const all = await call('blacklist?status=all');
  assert.strictEqual(all.body.count, 2);

  const search = await call('blacklist?status=all&search=منى');
  assert.strictEqual(search.body.count, 1);
  assert.strictEqual(search.body.blacklist[0].imei, '356789012345031');

  const byImei = await call('blacklist?status=all&search=2345030');
  assert.strictEqual(byImei.body.count, 1);
}));

test('t-GRD-7 الإضافة: IMEI قصير 400، والنشط المكرر 409، والمحلول يُعاد إضافته', () => fresh(async ({ call }) => {
  const short = await call('blacklist', 'POST', { imei: '123' });
  assert.strictEqual(short.status, 400);

  const first = await call('blacklist', 'POST', { imei: '356789012345040' });
  assert.strictEqual(first.status, 200);
  assert.ok(first.body.id);

  const dup = await call('blacklist', 'POST', { imei: '356789012345040' });
  assert.strictEqual(dup.status, 409);

  // بعد حلّ السجل يصير الـIMEI قابلًا للتسجيل من جديد
  await call(`blacklist/${first.body.id}`, 'PUT', { status: 'resolved' });
  const again = await call('blacklist', 'POST', { imei: '356789012345040' });
  assert.strictEqual(again.status, 200);
}));

test('t-GRD-8 التعديل جزئي، وغير الموجود نجاح صامت كما الأصل، والحذف حقيقي', () => fresh(async ({ call, d }) => {
  const made = await call('blacklist', 'POST', {
    imei: '356789012345050', device_name: 'قديم', owner_name: 'صاحب', notes: 'ملاحظة',
  });
  const id = made.body.id;

  const put = await call(`blacklist/${id}`, 'PUT', { device_name: 'جديد' });
  assert.strictEqual(put.status, 200);
  const row = one(d, 'SELECT * FROM device_blacklist WHERE id = ?', id);
  assert.strictEqual(row.device_name, 'جديد');
  assert.strictEqual(row.owner_name, 'صاحب', 'لم يُرسَل فلم يُمسّ');
  assert.strictEqual(row.notes, 'ملاحظة');

  // 4.3.1: PUT بلا فحص وجود — نجاح صامت ولا صفّ يُنشأ.
  const miss = await call('blacklist/9999', 'PUT', { device_name: 'x' });
  assert.strictEqual(miss.status, 200, JSON.stringify(miss.body));
  assert.strictEqual(miss.body.success, true);
  assert.strictEqual(one(d, 'SELECT id FROM device_blacklist WHERE id = 9999'), undefined);

  const del = await call(`blacklist/${id}`, 'DELETE');
  assert.strictEqual(del.status, 200);
  assert.strictEqual(one(d, 'SELECT id FROM device_blacklist WHERE id = ?', id), undefined, 'حذف حقيقي');

  const twice = await call(`blacklist/${id}`, 'DELETE');
  assert.strictEqual(twice.status, 404);
}));

// ══════════════════════════════════════════════════════════════════
// /barcode-config — 35213 · 35223
// ══════════════════════════════════════════════════════════════════

test('t-GRD-9 إعداد الباركود: مصفوفة الفرع مرتّبة بالنوع', () => fresh(async ({ call }) => {
  const r = await call('barcode-config');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.length, 2);
  assert.deepStrictEqual(r.body.map((x) => x.type), ['accessory', 'device'], 'مرتّبة بالنوع');
}));

test('t-GRD-10 تعديل الإعداد: مدير فقط، والنوع من ثلاثة، والجزئي لا يمسح', () => fresh(async ({ call, cid, d, auth }) => {
  const ok = await call('barcode-config/device', 'PUT', { start_from: 100 }, undefined);
  // `undefined` تعني الجلسة الافتراضية (المالك)
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(Number(one(d, "SELECT start_from FROM barcode_config WHERE type = 'device'").start_from), 100);
  assert.strictEqual(one(d, "SELECT prefix FROM barcode_config WHERE type = 'device'").prefix, 'DV', 'البادئة لم تُرسَل');

  // الكاشير: البوابة الأولى (خريطة الصلاحيات) ترفضه — `settings/write` لا يملكها
  const notAllowed = await call('barcode-config/device', 'PUT', { start_from: 5 }, cid);
  assert.strictEqual(notAllowed.status, 403);
  assert.match(notAllowed.body.error, /settings/, 'الرفض من خريطة الصلاحيات');
  assert.strictEqual(Number(one(d, "SELECT start_from FROM barcode_config WHERE type = 'device'").start_from), 100);

  // مدير الصلاحيات لكن دوره ليس admin: يمرّ من الخريطة ويُرفض بالحارس الثاني
  // (`requireAdmin` — middleware.js:835) — البوابتان ليستا واحدة.
  const perms = JSON.parse(JSON.stringify(auth.roleByName('admin').permissions));
  d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES ('supervisor', ?, 0)")
    .run(JSON.stringify(perms));
  auth.createUser({ username: 'sup', password: 'sup-12345', role: 'supervisor' });
  const supSid = auth.login({ username: 'sup', password: 'sup-12345' }).sessionId;
  const notAdmin = await call('barcode-config/device', 'PUT', { start_from: 7 }, supSid);
  assert.strictEqual(notAdmin.status, 403);
  assert.match(notAdmin.body.error, /مديرين/, 'الحارس الثاني: مديرون فقط');
  assert.strictEqual(Number(one(d, "SELECT start_from FROM barcode_config WHERE type = 'device'").start_from), 100);

  const badType = await call('barcode-config/unknown', 'PUT', { start_from: 5 });
  assert.strictEqual(badType.status, 400);
}));

test('t-GRD-11 البوابة: بلا جلسة 401 على مسارات الفحص', () => fresh(async ({ call }) => {
  for (const [route, method] of [
    ['check-imei/356789012345678', 'GET'],
    ['blacklist', 'GET'],
    ['blacklist', 'POST'],
    ['barcode-config', 'GET'],
  ]) {
    const r = await call(route, method, method === 'POST' ? {} : null, null);
    assert.strictEqual(r.status, 401, `${method} ${route}`);
  }
}));
