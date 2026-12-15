'use strict';

/**
 * 🛒 الشراء من البائع — مجموعة التكافؤ الكاملة (db/held-purchases.js:640 سطرًا):
 *   · الإنشاء والتحقق (ديسكتوب + موبايل + البلاك ليست + تعارض IMEI)
 *   · القراءة: القائمة/التفاصيل/السياق (آخر أسعار الموديل)
 *   · الدفع والاستلام: الحراسة، البلاك ليست وقت الدفع، تعارض IMEI وقت الدفع،
 *     الجهاز + فاتورة الشراء + درج الكاشير (سحب من الخزنة عند العجز)،
 *     المحافظ/البنك، التراجع الكامل (عجز الخزنة + نقاط الفشل)
 *   · الإلغاء (سبب إجباري للديسكتوب) + إشعارات المالك (الطابور/التسليم)
 *   · البوابة: الصلاحيات وأشكال الأخطاء و404 للفعل غير المعروف (501 للمعرّف المجرّد فقط)
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { HeldInvoicesBackend, stamp, _setClock } = require('../src/backend/held-invoices');
const { HeldPurchasesBackend, _setFailpoint } = require('../src/backend/held-purchases');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

// ساعة ثابتة: 2026-06-01 12:00:00 بالتوقيت المحلي
const T0 = new Date(2026, 5, 1, 12, 0, 0).getTime();
const MIN = 60000;

function fresh() {
  const dir = tempDir('elos-hpurch-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 1 });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  auth.createUser({ username: 'cashier2', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  // دور يقرأ المشتريات فقط (بلا كتابة) — البوابة ترفض POST بشكل {error}
  d.prepare('INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)')
    .run('purchro', JSON.stringify({ homePage: 'purchases.html', pages: ['purchases.html'], resources: { purchases: { read: true, write: false } }, capabilities: {} }));
  auth.createUser({ username: 'purchro', password: 'pass-1234', role: 'purchro', branchId: 1 });

  d.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1)").run();

  const dev = d.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, short_code, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Apple', 'iPhone 13', '128', 'أسود', 'used', '356000000000001', 9000, 11500, 11000, 'in_stock', 1, 1, null);
  dev.run(2, 'Apple', 'iPhone 12', '64', 'أبيض', 'used', '356000000000002', 6000, 8000, 7500, 'in_stock', 1, 1, null);
  dev.run(3, 'Apple', 'iPhone 11', '64', 'أحمر', 'used', '356000000000003', 4000, 5000, 4500, 'sold', 1, 1, null);
  dev.run(4, 'Samsung', 'A1', '64', 'أزرق', 'used', '356000000000004', 500, 900, 800, 'in_stock', 2, 2, null);
  dev.run(5, 'Apple', 'iPhone X', '64', 'أسود', 'used', '999000000000001', 3000, 4000, 3500, 'in_stock', 1, 1, null);
  dev.run(90, 'Apple', 'iPhone 8', '64', 'فضي', 'used', '356000000000090', 2000, 3000, 2800, 'sold', 1, 1, null);
  // iPhone 13 / 128 للتاريخ السعري — short_code=000100 لاختبار الترقيم التلقائي
  dev.run(91, 'Apple', 'iPhone 13', '128', 'أبيض', 'used', '356000000000091', 8800, 12000, 11500, 'sold', 1, 1, '000100');
  dev.run(92, 'Apple', 'iPhone 13', '128', 'أزرق', 'used', '356000000000092', 7000, 10000, 9500, 'in_stock', 1, 2, null);
  d.prepare("INSERT INTO device_blacklist (id, imei, status, reason, device_name) VALUES (1, '999000000000001', 'active', 'مسروق', 'iPhone X')").run();

  // تاريخ الشراء/البيع لنفس الموديل (iPhone 13 / 128) — للسياق
  const pur = d.prepare(`INSERT INTO purchases (id, device_id, source_type, party_name, total_cost, paid_now, payment_method, device_type, device_model, device_storage, created_at, branch_id)
    VALUES (?, ?, 'vendor', ?, ?, ?, 'cash', 'Apple', 'iPhone 13', '128', ?, ?)`);
  pur.run(100, 1, 'مورد', 9000, 9000, '2026-01-02 00:00:00', 1);
  pur.run(101, 91, 'مورد', 8800, 8800, '2026-01-04 00:00:00', 1);
  pur.run(102, 92, 'مورد', 7000, 7000, '2026-01-05 00:00:00', 2);

  const sale = d.prepare(`INSERT INTO sales (id, device_id, sell_price, discount, cost_at_sale, status, invoice_number, paid_now, created_at, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  sale.run(50, 91, 11000, 500, 8800, 'completed', 'INV-50', 10500, '2026-01-03 00:00:00', 1);
  sale.run(51, 91, 12000, 0, 8800, 'returned', 'INV-51', 12000, '2026-01-06 00:00:00', 1);

  // محافظ: كاش افتراضية (10) + كاش إضافية (11) + موبايل غير افتراضية (12) + كاش فرع 2 (13)
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (11, 'درج إضافي', 'cash', 0, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 0, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  // رصيد الخزنة الافتتاحي (كاش)
  d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id)
    VALUES ('deposit', 50000, 'رصيد افتتاحي', 'رصيد اختباري', 'cash', 'cash', 1)`).run();

  const held = new HeldInvoicesBackend({ db: app, views });
  const purchases = new HeldPurchasesBackend({ db: app, views, held });
  const ctx = { app, slice, views, auth, held, heldPurchases: purchases };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = (u, p) => auth.login({ username: u, password: p }).sessionId;
  const sids = {
    owner: sid('owner', 'owner-1234'),
    cashier: sid('cashier', 'cashier-1234'),
    cashier2: sid('cashier2', 'cashier-1234'),
    purchro: sid('purchro', 'pass-1234'),
  };

  const call = async (route, method = 'GET', body = null, as = sids.owner) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', as]]),
    });
    return { status: res.status, body: await res.json() };
  };

  const mobileSession = (over = {}) => ({
    isSystem: true, userId: '79',
    mobileRequest: Object.assign({
      requested_by_role: 'owner', requested_by_user_id: '79', requested_by_name: 'موبايل', created_at: stamp(T0),
    }, over),
  });

  return { dir, app, db: d, auth, held, purchases, ctx, call, sids, mobileSession, close: () => { app.close(); cleanup(dir); } };
}

async function run(fn) {
  _setClock(() => T0);
  const f = fresh();
  try { await fn(f); } finally { _setFailpoint(null); _setClock(null); f.close(); }
}

const expectHeld = (fn, code, status) => {
  let err = null;
  try { fn(); } catch (e) { err = e; }
  assert.ok(err, `متوقع خطأ ${code}`);
  assert.strictEqual(err.name, 'HeldError', err.stack);
  assert.strictEqual(err.code, code);
  if (status) assert.strictEqual(err.status, status);
  return err;
};

const validBody = (imei, extra = {}) => Object.assign({
  type: 'Apple', model: 'iPhone 13', storage: '128', agreed_price: 8500,
  seller_name: 'محمد البائع', seller_phone: '01012345678', imei1: imei, condition: 'used',
}, extra);

/** فاتورة معلّقة نوعها sale بمعرّف مرتفع (للتحقق أن مسارات الشراء تعزلها) */
const SALE_HELD_ID = 9000;
const addSaleHeld = (f) => {
  f.db.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, source, subtotal, total, qr_token, cancelled_at, created_at, updated_at)
    VALUES (?, 1, 'sale', 'H-9000', 'cancelled', 'desktop', 100, 100, 'SALEQR900', '2026-06-01 11:00:00', '2026-06-01 11:00:00', '2026-06-01 11:00:00')`).run(SALE_HELD_ID);
};

// ══════════════════════════════════════════════════════════════════
// p01 — الإنشاء: رفض المدخلات بأكوادها وحقولها
// ══════════════════════════════════════════════════════════════════
test('p01 — POST held-purchases: رفض المدخلات (validation/seller_invalid) بحقولها', () => run(async (f) => {
  const expect = async (label, body, status, code, msgPart, field) => {
    const r = await f.call('held-purchases', 'POST', body);
    assert.strictEqual(r.status, status, `${label}: ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.error_code, code, label);
    if (msgPart) assert.ok(r.body.error.includes(msgPart), `${label}: ${r.body.error}`);
    if (field) assert.strictEqual(r.body.details && r.body.details.field, field, label);
    return r;
  };
  const base = validBody('359000000000101');

  await expect('فارغة', {}, 400, 'validation', 'نوع الجهاز مطلوب', 'type');
  await expect('بلا موديل', { ...base, model: '' }, 400, 'validation', 'الموديل مطلوب', 'model');
  await expect('بلا سعر', { ...base, agreed_price: 0 }, 400, 'validation', 'السعر المتفق عليه', 'agreed_price');
  await expect('سعر سالب', { ...base, agreed_price: -100 }, 400, 'validation', 'السعر المتفق عليه', 'agreed_price');
  await expect('سعر نص', { ...base, agreed_price: 'abc' }, 400, 'validation', 'السعر المتفق عليه', 'agreed_price');
  await expect('بلا اسم بائع', { ...base, seller_name: '   ' }, 400, 'validation', 'اسم البائع', 'seller_name');
  await expect('تليفون قصير', { ...base, seller_phone: '123' }, 400, 'validation', 'تليفون البائع', 'seller_phone');
  await expect('بلا تليفون', { ...base, seller_phone: '' }, 400, 'validation', 'تليفون البائع', 'seller_phone');
  await expect('IMEI متطابقين', { ...base, imei2: '359000000000101' }, 400, 'validation', 'IMEI 1 و IMEI 2 متطابقين');
  await expect('بطارية > 100', { ...base, battery_health: 150 }, 400, 'validation', 'صحة البطارية', 'battery_health');
  await expect('بطارية < 0', { ...base, battery_health: -1 }, 400, 'validation', 'صحة البطارية', 'battery_health');
  const badCond = await expect('حالة غلط', { ...base, condition: 'broken' }, 400, 'validation', 'حالة الجهاز غير معروفة', 'condition');
  assert.deepStrictEqual(badCond.body.details.allowed, ['new', 'like_new', 'used', 'faulty']);

  await expect('موظف غير موجود', { ...base, seller_employee_id: 99 }, 400, 'seller_invalid', 'مش موظف نشط');
  await expect('موظف موقوف', { ...base, seller_employee_id: 2 }, 400, 'seller_invalid', 'مش موظف نشط');

  // ولا صفّ اتسجّل من أي رفض
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM held_invoices WHERE kind = 'purchase'").get().n, 0);
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action LIKE 'HELD_PURCHASE_%'").get().n, 0);
}));

// ══════════════════════════════════════════════════════════════════
// p02 — البلاك ليست وتعارض IMEI وقت الإنشاء
// ══════════════════════════════════════════════════════════════════
test('p02 — الإنشاء: بلاك ليست 409 + تعارض IMEI مع المخزون/طلب مفتوح + المسموح', () => run(async (f) => {
  // مبلّغ عنه
  const bl = await f.call('held-purchases', 'POST', validBody('999000000000001'));
  assert.strictEqual(bl.status, 409);
  assert.strictEqual(bl.body.error_code, 'blacklisted');
  assert.strictEqual(bl.body.error, 'الجهاز ده مبلّغ عنه — ماتشتريهوش');
  assert.deepStrictEqual(bl.body.details, { imei: '999000000000001' });
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM held_invoices WHERE kind = 'purchase'").get().n, 0);
  const blAudit = f.db.prepare("SELECT details, user_id FROM audit_log WHERE action = 'HELD_PURCHASE_BLACKLISTED'").get();
  assert.deepStrictEqual(JSON.parse(blAudit.details), { imei: '999000000000001', blacklist_id: 1, seller_employee_id: null, stage: 'create' });
  const notifyAudit = f.db.prepare("SELECT details FROM audit_log WHERE action = 'HELD_OWNER_NOTIFY'").get();
  const nd = JSON.parse(notifyAudit.details);
  assert.strictEqual(nd.held_id, null);
  assert.strictEqual(nd.title, 'محاولة شراء جهاز مبلّغ عنه');
  assert.ok(nd.message.includes('IMEI 999000000000001'));
  assert.strictEqual(nd.data.stage, 'create');
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM held_invoice_events WHERE event = 'owner_notify'").get().n, 0, 'بلا صفّ معلّق مفيش حدث إشعار');

  // موجود في المخزون (جهاز in_stock)
  const dupDev = await f.call('held-purchases', 'POST', validBody('356000000000001'));
  assert.strictEqual(dupDev.status, 409);
  assert.strictEqual(dupDev.body.error_code, 'imei_exists');
  assert.strictEqual(dupDev.body.error, 'الـIMEI ده موجود في المخزون أو في طلب شراء مفتوح');
  assert.deepStrictEqual(dupDev.body.details, { device_id: 1, model: 'iPhone 13', status: 'in_stock' });

  // التعارض في imei2 كذلك
  const dupImei2 = await f.call('held-purchases', 'POST', validBody('359000000000199', { imei2: '356000000000002' }));
  assert.strictEqual(dupImei2.status, 409);
  assert.strictEqual(dupImei2.body.error_code, 'imei_exists');
  assert.strictEqual(dupImei2.body.details.device_id, 2);

  // جهاز مبيع (sold) مش تعارض — الطلب يتسجّل
  const soldOk = await f.call('held-purchases', 'POST', validBody('356000000000003'));
  assert.strictEqual(soldOk.status, 200, JSON.stringify(soldOk.body));
  assert.strictEqual(soldOk.body.number, 'HP-0001');
  assert.strictEqual(soldOk.body.id, 1);

  // طلب مفتوح تاني بنفس الـIMEI
  const open1 = await f.call('held-purchases', 'POST', validBody('359000000000211'));
  assert.strictEqual(open1.status, 200);
  assert.strictEqual(open1.body.number, 'HP-0002');
  const dupOpen = await f.call('held-purchases', 'POST', validBody('359000000000211'));
  assert.strictEqual(dupOpen.status, 409);
  assert.strictEqual(dupOpen.body.error_code, 'imei_exists');
  assert.deepStrictEqual(dupOpen.body.details, { held_id: open1.body.id, number: 'HP-0002' });
  // imei2 بيطابق imei1 لطلب مفتوح
  const dupOpen2 = await f.call('held-purchases', 'POST', validBody('359000000000299', { imei2: '359000000000211' }));
  assert.strictEqual(dupOpen2.status, 409);
  assert.strictEqual(dupOpen2.body.error_code, 'imei_exists');
  assert.strictEqual(dupOpen2.body.details.held_id, open1.body.id);

  // بعد إلغاء الطلب المفتوح، نفس الـIMEI مسموح تاني
  const cancel = await f.call(`held-purchases/${open1.body.id}/cancel`, 'POST', { reason: 'الجهاز اتباع' });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
  const afterCancel = await f.call('held-purchases', 'POST', validBody('359000000000211'));
  assert.strictEqual(afterCancel.status, 200, JSON.stringify(afterCancel.body));
  assert.strictEqual(afterCancel.body.number, 'HP-0003');
}));

// ══════════════════════════════════════════════════════════════════
// p03 — إنشاء صالح: البطاقة + الصف + الـmeta + التكرار + القائمة/التفاصيل/السياق
// ══════════════════════════════════════════════════════════════════
test('p03 — إنشاء صالح: البطاقة/الصف/meta/التكرار/القائمة/التفاصيل/السياق', () => run(async (f) => {
  const body = {
    type: 'Apple', model: 'iPhone 13', storage: '128', ram: '4', color: 'أسود',
    condition: 'like_new', battery_health: 88, battery_cycles: 120, has_box: true,
    agreed_price: 8500, seller_name: 'محمد البائع', seller_phone: '01012345678',
    imei1: '359000000000111', imei2: '359000000000112', notes: 'جهاز نظيف',
    seller_employee_id: 1, client_request_id: 'hp-req-1',
  };
  const r = await f.call('held-purchases', 'POST', body);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(r.body, {
    ok: true, id: 1, number: 'HP-0001', kind: 'purchase', branch_id: 1,
    qr_token: r.body.qr_token, expires_at: stamp(T0 + 120 * MIN), total: 8500, status: 'open',
  });
  assert.ok(typeof r.body.qr_token === 'string' && r.body.qr_token.length >= 8);

  // الصف
  const h = f.db.prepare('SELECT * FROM held_invoices WHERE id = 1').get();
  assert.strictEqual(h.kind, 'purchase');
  assert.strictEqual(h.source, 'desktop');
  assert.strictEqual(h.status, 'open');
  assert.strictEqual(h.branch_id, 1);
  assert.strictEqual(h.seller_employee_id, 1);
  assert.strictEqual(h.seller_employee_name, 'سارة');
  assert.strictEqual(h.seller_user_id, null);
  assert.strictEqual(h.seller_role, null);
  assert.strictEqual(h.created_by_user_id, 1);
  assert.strictEqual(h.client_request_id, 'hp-req-1');
  assert.strictEqual(h.customer_name, 'محمد البائع');
  assert.strictEqual(h.customer_phone, '01012345678');
  assert.strictEqual(h.subtotal, 8500);
  assert.strictEqual(h.total, 8500);
  assert.strictEqual(h.notes, 'جهاز نظيف');
  assert.strictEqual(h.expires_at, stamp(T0 + 120 * MIN));
  assert.strictEqual(h.created_at, stamp(T0));
  assert.strictEqual(h.updated_at, stamp(T0));
  assert.strictEqual(h.sync_dirty, 1);
  assert.strictEqual(h.invoice_number, null);
  assert.strictEqual(h.result_ref, null);

  const meta = JSON.parse(h.purchase_meta);
  assert.deepStrictEqual(meta, {
    imei1: '359000000000111', imei2: '359000000000112', type: 'Apple', model: 'iPhone 13',
    storage: '128', ram: '4', color: 'أسود', condition: 'like_new', battery_health: 88, battery_cycles: 120,
    has_box: true, agreed_price: 8500, seller_name: 'محمد البائع', seller_phone: '01012345678', notes: 'جهاز نظيف',
    machine_category: null, thread_count: null, power_type: null, needle_type: null, motor_condition: null,
  });

  // الحدث والسجل
  const ev = f.db.prepare('SELECT * FROM held_invoice_events WHERE held_invoice_id = 1').all();
  assert.strictEqual(ev.length, 1);
  assert.strictEqual(ev[0].event, 'created');
  assert.strictEqual(ev[0].actor_user_id, 1);
  assert.strictEqual(ev[0].actor_name, 'owner');
  assert.strictEqual(ev[0].actor_source, 'desktop');
  assert.deepStrictEqual(JSON.parse(ev[0].details), { kind: 'purchase', agreed_price: 8500 });
  const audit = f.db.prepare("SELECT details FROM audit_log WHERE action = 'HELD_PURCHASE_CREATED'").get();
  assert.deepStrictEqual(JSON.parse(audit.details), { id: 1, number: 'HP-0001', seller_employee_id: 1, agreed_price: 8500 });

  // التكرار بـclient_request_id
  const dup = await f.call('held-purchases', 'POST', { ...body, imei1: '359000000000999' });
  assert.strictEqual(dup.status, 200);
  assert.strictEqual(dup.body.duplicate, true);
  assert.strictEqual(dup.body.id, 1);
  assert.strictEqual(dup.body.number, 'HP-0001');
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM held_invoices WHERE kind = 'purchase'").get().n, 1);

  // القائمة: الشراء فقط، والفلاتر
  const list = await f.call('held-purchases');
  assert.strictEqual(list.status, 200);
  assert.strictEqual(list.body.rows.length, 1);
  assert.strictEqual(list.body.rows[0].id, 1);
  assert.strictEqual(list.body.rows[0].number, 'HP-0001');
  assert.strictEqual(list.body.rows[0].kind, 'purchase');
  assert.strictEqual(list.body.rows[0].status, 'open');
  assert.strictEqual(list.body.rows[0].source, 'desktop');
  assert.strictEqual(list.body.rows[0].seller_employee_name, 'سارة');
  assert.strictEqual(list.body.rows[0].customer_name, 'محمد البائع');
  assert.strictEqual(list.body.rows[0].customer_phone, '01012345678');
  assert.strictEqual(list.body.rows[0].total, 8500);
  assert.strictEqual(list.body.rows[0].items_count, 0);
  assert.strictEqual(list.body.rows[0].price_changed, false);
  assert.deepStrictEqual(list.body.counts, { open: 0, claimed: 0, purchase: 1 });
  assert.strictEqual((await f.call('held-purchases?status=cancelled')).body.rows.length, 0);
  assert.strictEqual((await f.call('held-purchases?q=HP-0001')).body.rows.length, 1);
  assert.strictEqual((await f.call('held-purchases?q=' + encodeURIComponent('محمد'))).body.rows.length, 1);
  assert.strictEqual((await f.call('held-purchases?q=' + encodeURIComponent('سارة'))).body.rows.length, 1);
  assert.strictEqual((await f.call('held-purchases?kind=sale')).body.rows.length, 1, 'kind=dummy يظل purchase');
  assert.strictEqual((await f.call('held-purchases?qr_token=' + r.body.qr_token)).body.rows.length, 1);

  // التفاصيل
  const det = await f.call('held-purchases/1');
  assert.strictEqual(det.status, 200);
  assert.strictEqual(det.body.ok, true);
  assert.strictEqual(det.body.held.id, 1);
  assert.deepStrictEqual(det.body.meta, meta);
  assert.deepStrictEqual(det.body.events.map((e) => e.event), ['created']);
  // فاتورة sale بنفس المسار → 404، وطلب مش موجود → 404، ورقم 0 → 400
  addSaleHeld(f);
  const saleRow = await f.call(`held-purchases/${SALE_HELD_ID}`);
  assert.strictEqual(saleRow.status, 404);
  assert.strictEqual(saleRow.body.error_code, 'not_found');
  assert.strictEqual(saleRow.body.error, 'طلب الشراء مش موجود');
  const missing = await f.call('held-purchases/999');
  assert.strictEqual(missing.status, 404);
  assert.strictEqual(missing.body.error_code, 'not_found');
  const zero = await f.call('held-purchases/0');
  assert.strictEqual(zero.status, 400);
  assert.strictEqual(zero.body.error_code, 'validation');
  assert.strictEqual(zero.body.error, 'رقم الطلب غير صحيح');

  // السياق: آخر أسعار الموديل (فرع 1 فقط، البيع المرتجع مستبعد)
  const ctx1 = await f.call('held-purchases/1/context');
  assert.strictEqual(ctx1.status, 200, JSON.stringify(ctx1.body));
  assert.deepStrictEqual(ctx1.body, {
    ok: true, id: 1, number: 'HP-0001', status: 'open', meta,
    blacklisted: false, imei_exists: null,
    last_purchases: [
      { id: 101, date: '2026-01-04 00:00:00', cost: 8800, condition: 'used', source_type: 'vendor' },
      { id: 100, date: '2026-01-02 00:00:00', cost: 9000, condition: 'used', source_type: 'vendor' },
    ],
    last_sales: [{ id: 50, date: '2026-01-03 00:00:00', price: 10500, condition: 'used' }],
  });

  // السياق: البلاك ليست/تعارض IMEI بعد تغيّر الواقع
  f.db.prepare("UPDATE held_invoices SET purchase_meta = json_set(purchase_meta, '$.imei1', '999000000000001') WHERE id = 1").run();
  const ctxBl = await f.call('held-purchases/1/context');
  assert.strictEqual(ctxBl.body.blacklisted, true);
  assert.deepStrictEqual(ctxBl.body.imei_exists, { device_id: 5, model: 'iPhone X', status: 'in_stock' });
  f.db.prepare("UPDATE held_invoices SET purchase_meta = json_set(purchase_meta, '$.imei1', '356000000000001') WHERE id = 1").run();
  const ctxDup = await f.call('held-purchases/1/context');
  assert.strictEqual(ctxDup.body.blacklisted, false);
  assert.deepStrictEqual(ctxDup.body.imei_exists, { device_id: 1, model: 'iPhone 13', status: 'in_stock' });

  // تغيير ttl من الإعدادات يحدد expires_at للطلب الجديد
  await f.call('held-settings', 'PUT', { ttl_minutes: 90 });
  const r2 = await f.call('held-purchases', 'POST', validBody('359000000000113'));
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.body.number, 'HP-0002');
  assert.strictEqual(r2.body.expires_at, stamp(T0 + 90 * MIN));
}));

// ══════════════════════════════════════════════════════════════════
// p04 — مسارات الموبايل
// ══════════════════════════════════════════════════════════════════
test('p04 — إنشاء الموبايل: member_inactive/seller_invalid/stale_hold + إنشاء صالح + تكرار', () => run(async (f) => {
  const P = f.purchases;
  const base = {
    type: 'Apple', model: 'iPhone 12', storage: '64', agreed_price: 4000,
    seller_name: 'بائع موبايل', seller_phone: '01099999999', imei1: '359 000000 000221',
  };

  // بلا دور
  expectHeld(() => P.createPurchase(base, f.mobileSession({ requested_by_role: null })), 'seller_invalid', 403);
  // salesperson بلا موظف نشط مربوط
  expectHeld(() => P.createPurchase(base, f.mobileSession({ requested_by_role: 'salesperson', requested_by_user_id: '80' })), 'seller_invalid', 403);

  // عضو موقوف
  f.db.prepare("INSERT INTO cloud_members (user_id, role, status) VALUES ('81', 'salesperson', 'suspended')").run();
  expectHeld(() => P.createPurchase(base, f.mobileSession({ requested_by_role: 'salesperson', requested_by_user_id: '81', seller_employee_local_id: 1 })), 'member_inactive', 403);

  // stale_hold: sent_at أقدم من الـttl
  const stale = expectHeld(() => P.createPurchase({ ...base, sent_at: stamp(T0 - 121 * MIN) }, f.mobileSession({ requested_by_role: 'owner', requested_by_user_id: '79' })), 'stale_hold', 409);
  assert.deepStrictEqual(stale.details, { sent_at: stamp(T0 - 121 * MIN), ttl_minutes: 120 });

  // إنشاء صالح (salesperson مربوط بموظفة نشطة)
  const ms = f.mobileSession({
    requested_by_role: 'salesperson', requested_by_user_id: '79', seller_employee_local_id: 1, client_request_id: 'm-req-1',
  });
  const card = P.createPurchase({ ...base, sent_at: stamp(T0 - 5 * MIN), has_box: 'with_box' }, ms);
  assert.strictEqual(card.ok, true);
  assert.strictEqual(card.id, 1);
  assert.strictEqual(card.number, 'HP-0001');
  assert.strictEqual(card.expires_at, stamp(T0 + 120 * MIN));
  assert.strictEqual(card.total, 4000);
  assert.strictEqual(card.status, 'open');

  const h = f.db.prepare('SELECT * FROM held_invoices WHERE id = 1').get();
  assert.strictEqual(h.source, 'mobile');
  assert.strictEqual(h.seller_employee_id, 1);
  assert.strictEqual(h.seller_employee_name, 'سارة');
  assert.strictEqual(h.seller_user_id, '79');
  assert.strictEqual(h.seller_role, 'salesperson');
  assert.strictEqual(h.created_by_user_id, 79);
  assert.strictEqual(h.client_request_id, 'm-req-1');
  assert.strictEqual(h.mobile_request_id, null);
  const meta = JSON.parse(h.purchase_meta);
  assert.strictEqual(meta.imei1, '359000000000221', 'IMEI اتشال منه المسافات');
  assert.strictEqual(meta.has_box, true);
  const ev = f.db.prepare('SELECT actor_user_id, actor_name, actor_source, details FROM held_invoice_events WHERE held_invoice_id = 1').get();
  assert.strictEqual(ev.actor_user_id, 79);
  assert.strictEqual(ev.actor_name, 'موبايل');
  assert.strictEqual(ev.actor_source, 'mobile');
  assert.deepStrictEqual(JSON.parse(ev.details), { kind: 'purchase', agreed_price: 4000 });

  // التكرار من meta.client_request_id حتى لو الجسم فاضي
  const dup = P.createPurchase({}, ms);
  assert.strictEqual(dup.duplicate, true);
  assert.strictEqual(dup.id, 1);
  assert.strictEqual(dup.number, 'HP-0001');
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM held_invoices WHERE kind = 'purchase'").get().n, 1);

  // owner من الموبايل بلا موظف: مسموح (seller فاضي)
  const ownerCard = P.createPurchase({ ...base, imei1: '359000000000222', sent_at: stamp(T0) }, f.mobileSession({ requested_by_role: 'owner', requested_by_user_id: '79' }));
  assert.strictEqual(ownerCard.number, 'HP-0002');
  const h2 = f.db.prepare('SELECT seller_employee_id, seller_user_id, seller_role FROM held_invoices WHERE id = 2').get();
  assert.deepStrictEqual({ ...h2 }, { seller_employee_id: null, seller_user_id: '79', seller_role: 'owner' });

  // الموبايل ممنوع من context/pay
  const mob = f.mobileSession();
  expectHeld(() => P.purchaseContext(1, mob), 'forbidden_from_mobile', 403);
  expectHeld(() => P.payPurchase(1, {}, mob), 'forbidden_from_mobile', 403);
}));

// ══════════════════════════════════════════════════════════════════
// p05 — الدفع: الحراسة والتحقق والصلاحيات
// ══════════════════════════════════════════════════════════════════
test('p05 — pay: الحراسة (404/400/403/انتهاء/مقفول/كاشير تاني) والتحقق', () => run(async (f) => {
  const mk = async (imei, extra = {}) => {
    const r = await f.call('held-purchases', 'POST', validBody(imei, extra));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const p1 = await mk('359000000000301');
  const p2 = await mk('359000000000302');
  const p3 = await mk('359000000000303');

  // 404/400 للمسارات
  const nf = await f.call('held-purchases/999/pay', 'POST', {});
  assert.strictEqual(nf.status, 404);
  assert.strictEqual(nf.body.error_code, 'not_found');
  const z = await f.call('held-purchases/0/pay', 'POST', {});
  assert.strictEqual(z.status, 400);
  assert.strictEqual(z.body.error_code, 'validation');
  addSaleHeld(f);
  const salePay = await f.call(`held-purchases/${SALE_HELD_ID}/pay`, 'POST', {});
  assert.strictEqual(salePay.status, 404);
  assert.strictEqual(salePay.body.error_code, 'not_found');

  // تحقق الحقول
  const bad = async (body, field, part) => {
    const r = await f.call(`held-purchases/${p1.id}/pay`, 'POST', body);
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    assert.strictEqual(r.body.error_code, 'validation');
    assert.strictEqual(r.body.details.field, field);
    assert.ok(r.body.error.includes(part), r.body.error);
  };
  await bad({ price: 0 }, 'price', 'سعر الشراء غير صحيح');
  await bad({ price: -5 }, 'price', 'سعر الشراء غير صحيح');
  await bad({ payment_method: 'crypto' }, 'payment_method', 'طريقة الدفع غير معروفة');
  await bad({ expected_price: -1 }, 'expected_price', 'سعر البيع المتوقع غير صحيح');
  await bad({ condition: 'broken' }, 'condition', 'حالة الجهاز غير معروفة');

  // البوابة: دور بلا purchases.write → 403 بشكل {error} بلا error_code
  const gatePay = await f.call(`held-purchases/${p1.id}/pay`, 'POST', {}, f.sids.purchro);
  assert.strictEqual(gatePay.status, 403);
  assert.strictEqual(gatePay.body.error_code, undefined);
  assert.ok(gatePay.body.error.includes('purchases'), gatePay.body.error);
  const gatePost = await f.call('held-purchases', 'POST', validBody('359000000000399'), f.sids.purchro);
  assert.strictEqual(gatePost.status, 403);
  assert.strictEqual(gatePost.body.error_code, undefined);
  // القراءة مسموحة لدور القراءة فقط
  assert.strictEqual((await f.call('held-purchases', 'GET', null, f.sids.purchro)).status, 200);
  assert.strictEqual((await f.call(`held-purchases/${p1.id}`, 'GET', null, f.sids.purchro)).status, 200);
  assert.strictEqual((await f.call(`held-purchases/${p1.id}/context`, 'GET', null, f.sids.purchro)).status, 200);

  // المعالج نفسه: forbidden لو الجلسة بلا purchases.write (نداء مباشر)
  const lowSession = { userId: 2, username: 'cashier', role: 'cashier', permissions: { resources: { purchases: { read: true, write: false } } } };
  const forb = expectHeld(() => f.purchases.payPurchase(p1.id, {}, lowSession), 'forbidden', 403);
  assert.strictEqual(forb.message, '«دفع واستلام» محتاج صلاحية المشتريات (كتابة)');

  // claim بكاشير ثم دفع بكاشير تاني (غير مدير) → held_not_claimed_by_you
  const claim = await f.call(`held-invoices/${p2.id}/claim`, 'POST', {}, f.sids.cashier);
  assert.strictEqual(claim.status, 200, JSON.stringify(claim.body));
  const other = await f.call(`held-purchases/${p2.id}/pay`, 'POST', {}, f.sids.cashier2);
  assert.strictEqual(other.status, 409);
  assert.strictEqual(other.body.error_code, 'held_not_claimed_by_you');
  assert.strictEqual(other.body.error, 'الطلب مع كاشير تاني');
  // المدير يعدّي (supervisor) والطلب يفضل باسم الكاشير اللي claim
  const sup = await f.call(`held-purchases/${p2.id}/pay`, 'POST', { price: 1000 }, f.sids.owner);
  assert.strictEqual(sup.status, 200, JSON.stringify(sup.body));
  const h2 = f.db.prepare('SELECT status, claimed_by_user_id, claimed_by_name FROM held_invoices WHERE id = ?').get(p2.id);
  assert.strictEqual(h2.status, 'completed');
  assert.strictEqual(h2.claimed_by_user_id, f.db.prepare("SELECT id FROM auth_users WHERE username = 'cashier'").get().id);
  assert.strictEqual(h2.claimed_by_name, 'cashier');

  // already_final بعد الإلغاء
  const cancel = await f.call(`held-purchases/${p3.id}/cancel`, 'POST', { reason: 'الجهاز مش مطابق' });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
  const final = await f.call(`held-purchases/${p3.id}/pay`, 'POST', {});
  assert.strictEqual(final.status, 409);
  assert.strictEqual(final.body.error_code, 'already_final');
  assert.strictEqual(final.body.error, 'الطلب اتقفل خلاص');
  assert.deepStrictEqual(final.body.details, { status: 'cancelled' });

  // held_expired لطلب open انتهى وقته
  const p4 = await mk('359000000000304');
  f.db.prepare('UPDATE held_invoices SET expires_at = ? WHERE id = ?').run(stamp(T0 - MIN), p4.id);
  const exp = await f.call(`held-purchases/${p4.id}/pay`, 'POST', {});
  assert.strictEqual(exp.status, 409);
  assert.strictEqual(exp.body.error_code, 'held_expired');
  assert.strictEqual(exp.body.error, 'طلب الشراء انتهى');
}));

// ══════════════════════════════════════════════════════════════════
// p06 — الدفع: البلاك ليست وتعارض IMEI وقت الدفع (إعادة الفحص)
// ══════════════════════════════════════════════════════════════════
test('p06 — pay: إعادة فحص البلاك ليست (pay_blocked + إشعار) وتعارض IMEI مع rollback', () => run(async (f) => {
  const r = await f.call('held-purchases', 'POST', validBody('359000000000301', { seller_employee_id: 1 }));
  assert.strictEqual(r.status, 200);
  const id = r.body.id;

  // ظهر في البلاك ليست بعد الإنشاء
  f.db.prepare("INSERT INTO device_blacklist (id, imei, status, reason, device_name) VALUES (2, '359000000000301', 'active', 'مسروق', 'iPhone 13')").run();
  const counts0 = {
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
  };
  const bl = await f.call(`held-purchases/${id}/pay`, 'POST', {});
  assert.strictEqual(bl.status, 409);
  assert.strictEqual(bl.body.error_code, 'blacklisted');
  assert.strictEqual(bl.body.error, 'الجهاز ده مبلّغ عنه — ماتشتريهوش');
  assert.deepStrictEqual(bl.body.details, { imei: '359000000000301' });
  assert.deepStrictEqual({
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
  }, counts0);

  // الحدث + إشعار المالك في الطابور
  const evs = f.db.prepare('SELECT event, details FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(id);
  assert.deepStrictEqual(evs.map((e) => e.event), ['created', 'pay_blocked', 'owner_notify']);
  assert.deepStrictEqual(JSON.parse(evs[1].details), { reason: 'blacklisted', imei: '359000000000301' });
  const notify = JSON.parse(evs[2].details);
  assert.strictEqual(notify.sent, false);
  assert.strictEqual(notify.title, 'محاولة شراء جهاز مبلّغ عنه');
  assert.strictEqual(notify.message, 'سارة حاول يشتري Apple iPhone 13 128 — IMEI 359000000000301 في البلاك ليست (وقت الدفع)');
  assert.deepStrictEqual(notify.data, { kind: 'held_purchase_blacklisted', held_id: id, stage: 'pay' });

  // التفاصيل تخفي owner_notify
  const det = await f.call(`held-purchases/${id}`);
  assert.deepStrictEqual(det.body.events.map((e) => e.event), ['created', 'pay_blocked']);
  const pend = f.purchases.pendingOwnerNotifications();
  assert.strictEqual(pend.length, 1);
  assert.strictEqual(pend[0].held_invoice_id, id);
  assert.strictEqual(pend[0].sent, false);
  assert.strictEqual(pend[0].data.kind, 'held_purchase_blacklisted');

  // الطلب لسه مفتوح
  assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(id).status, 'open');

  // رفع البلاك ليست ثم دخول الـIMEI المخزون فعلاً قبل الدفع → imei_exists
  f.db.prepare("UPDATE device_blacklist SET status = 'resolved' WHERE id = 2").run();
  f.db.prepare(`INSERT INTO devices (id, type, model, storage, condition, imei1, status, warehouse_id, branch_id)
    VALUES (500, 'Samsung', 'X', '64', 'used', '359000000000301', 'in_stock', 1, 1)`).run();
  const ctx = await f.call(`held-purchases/${id}/context`);
  assert.strictEqual(ctx.body.blacklisted, false);
  assert.deepStrictEqual(ctx.body.imei_exists, { device_id: 500, model: 'X', status: 'in_stock' });

  const counts1 = {
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
  };
  const conflict = await f.call(`held-purchases/${id}/pay`, 'POST', {});
  assert.strictEqual(conflict.status, 409);
  assert.strictEqual(conflict.body.error_code, 'imei_exists');
  assert.strictEqual(conflict.body.error, 'الـIMEI ده دخل المخزون خلاص');
  assert.deepStrictEqual(conflict.body.details, { device_id: 500, model: 'X', status: 'in_stock' });
  assert.deepStrictEqual({
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
  }, counts1);
  assert.deepStrictEqual(f.db.prepare('SELECT event FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(id).map((e) => e.event),
    ['created', 'pay_blocked', 'owner_notify']);
  assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(id).status, 'open');
}));

// ══════════════════════════════════════════════════════════════════
// p07 — الدفع الناجح نقدًا: جهاز + فاتورة شراء + درج الكاشير + سحب من الخزنة
// ══════════════════════════════════════════════════════════════════
test('p07 — pay نقدًا: إنشاء الجهاز والفاتورة والدرج وسحب الفرق من الخزنة + التكرار + الدرج المكفي', () => run(async (f) => {
  const c = await f.call('held-purchases', 'POST', {
    type: 'Apple', model: 'iPhone 13', storage: '128', color: 'أسود', condition: 'like_new',
    battery_health: 88, battery_cycles: 120, has_box: true, agreed_price: 8500,
    seller_name: 'محمد البائع', seller_phone: '01012345678', imei1: '359000000000401', imei2: '359000000000402',
    notes: 'جهاز نظيف', seller_employee_id: 1,
  });
  assert.strictEqual(c.status, 200);
  const id = c.body.id;

  // الدرج فاضي → يسحب 8200 من الخزنة
  const paid = await f.call(`held-purchases/${id}/pay`, 'POST', { price: 8200, condition: 'used', expected_price: 12000, payment_method: 'cash' });
  assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));
  const out = paid.body;
  assert.strictEqual(out.ok, true);
  assert.strictEqual(out.withdraw_from_safe, 8200);
  assert.strictEqual(out.invoice_number, `PUR-${out.purchase_id}`);
  assert.ok(Number.isInteger(out.device_id) && Number.isInteger(out.purchase_id) && Number.isInteger(out.ledger_id));
  assert.strictEqual(out.short_code, '000101', 'أول باركود بعد 000100 المزروع');

  // الجهاز
  const dev = f.db.prepare('SELECT * FROM devices WHERE id = ?').get(out.device_id);
  assert.strictEqual(dev.type, 'Apple');
  assert.strictEqual(dev.model, 'iPhone 13');
  assert.strictEqual(dev.storage, '128');
  assert.strictEqual(dev.ram, '');
  assert.strictEqual(dev.condition, 'used');
  assert.strictEqual(dev.color, 'أسود');
  assert.strictEqual(dev.imei1, '359000000000401');
  assert.strictEqual(dev.imei2, '359000000000402');
  assert.strictEqual(dev.purchase_cost, 8200);
  assert.strictEqual(dev.expected_price, 12000);
  assert.strictEqual(dev.wholesale_price, 0);
  assert.strictEqual(dev.ntra_tax, 0);
  assert.strictEqual(dev.status, 'in_stock');
  assert.strictEqual(dev.battery_health, 88);
  assert.strictEqual(dev.battery_cycles, 120);
  assert.strictEqual(dev.has_box, 1);
  assert.strictEqual(dev.source, 'customer');
  assert.strictEqual(dev.source_name, 'محمد البائع');
  assert.strictEqual(dev.supplier_id, null);
  assert.strictEqual(dev.notes, 'شراء من البائع HP-0001 — جهاز نظيف');
  assert.strictEqual(dev.warehouse_id, 1);
  assert.strictEqual(dev.short_code, '000101');
  assert.strictEqual(dev.branch_id, 1);
  assert.strictEqual(dev.machine_category, null);
  assert.strictEqual(dev.thread_count, null);

  // فاتورة الشراء
  const pur = f.db.prepare('SELECT * FROM purchases WHERE id = ?').get(out.purchase_id);
  assert.strictEqual(pur.device_id, out.device_id);
  assert.strictEqual(pur.source_type, 'customer');
  assert.strictEqual(pur.party_name, 'محمد البائع');
  assert.strictEqual(pur.party_phone, '01012345678');
  assert.strictEqual(pur.supplier_id, null);
  assert.strictEqual(pur.total_cost, 8200);
  assert.strictEqual(pur.paid_now, 8200);
  assert.strictEqual(pur.payment_method, 'cash');
  assert.strictEqual(pur.notes, '[POS] شراء من البائع HP-0001');
  assert.strictEqual(pur.device_type, 'Apple');
  assert.strictEqual(pur.device_model, 'iPhone 13');
  assert.strictEqual(pur.device_color, 'أسود');
  assert.strictEqual(pur.device_storage, '128');
  assert.strictEqual(pur.device_condition, 'used');
  assert.strictEqual(pur.imei1, '359000000000401');
  assert.strictEqual(pur.imei2, '359000000000402');
  assert.strictEqual(pur.battery_health, '88');
  assert.strictEqual(pur.battery_cycles, 120);
  assert.strictEqual(pur.has_box, 'with_box');
  assert.strictEqual(pur.expected_price, 12000);
  assert.strictEqual(pur.purchase_type, 'customer');
  assert.strictEqual(pur.branch_id, 1);

  // الخزنة: سحب 8200
  const safe = f.db.prepare("SELECT * FROM safe_transactions WHERE type = 'withdrawal'").all();
  assert.strictEqual(safe.length, 1);
  assert.strictEqual(safe[0].amount, 8200);
  assert.strictEqual(safe[0].category, 'سحب لدرج الكاش');
  assert.strictEqual(safe[0].description, '[POS] سحب لشراء جهاز من البائع: Apple iPhone 13 128');
  assert.strictEqual(safe[0].payment_method, 'cash');
  assert.strictEqual(safe[0].wallet_type, 'cash');
  assert.strictEqual(safe[0].wallet_id, 10);
  assert.strictEqual(safe[0].reference_type, 'pos_purchase');
  assert.strictEqual(safe[0].reference_id, out.device_id);
  assert.strictEqual(safe[0].created_by, 'pos');
  assert.strictEqual(safe[0].branch_id, 1);

  // الدفتر: سحب من الخزنة ثم خارج لشراء الجهاز
  const led = f.db.prepare('SELECT id, kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id FROM cash_ledger ORDER BY id').all();
  assert.strictEqual(led.length, 2);
  assert.deepStrictEqual({ ...led[0], id: undefined }, {
    id: undefined,
    kind: 'in', amount: 8200, ref: 'safe_withdraw', note: '[POS] سحب من الخزنة لشراء جهاز HP-0001',
    wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'owner', branch_id: 1,
  });
  assert.deepStrictEqual({ ...led[1], id: undefined }, {
    id: undefined,
    kind: 'out', amount: 8200, ref: 'pos_purchase', note: '[POS] شراء Apple iPhone 13 128 من محمد البائع (HP-0001)',
    wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'owner', branch_id: 1,
  });
  assert.strictEqual(out.ledger_id, led[1].id);

  // الطلب نفسه
  const h = f.db.prepare('SELECT * FROM held_invoices WHERE id = ?').get(id);
  assert.strictEqual(h.status, 'completed');
  assert.strictEqual(h.completed_at, stamp(T0));
  assert.strictEqual(h.invoice_number, `PUR-${out.purchase_id}`);
  assert.deepStrictEqual(JSON.parse(h.result_ref), {
    device_id: out.device_id, purchase_id: out.purchase_id, ledger_id: out.ledger_id, short_code: '000101',
  });
  assert.strictEqual(h.subtotal, 8200);
  assert.strictEqual(h.total, 8200);
  assert.strictEqual(h.claimed_by_user_id, 1);
  assert.strictEqual(h.claimed_by_name, 'owner');
  assert.strictEqual(h.claim_expires_at, null);

  // الأحداث
  const evs = f.db.prepare('SELECT event, details FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(id);
  assert.deepStrictEqual(evs.map((e) => e.event), ['created', 'repriced', 'completed', 'owner_notify']);
  assert.deepStrictEqual(JSON.parse(evs[1].details), { from: 8500, to: 8200, condition_from: 'like_new', condition_to: 'used' });
  assert.deepStrictEqual(JSON.parse(evs[2].details), {
    invoice_number: `PUR-${out.purchase_id}`, price: 8200, payment_method: 'cash', withdraw_from_safe: 8200,
    device_id: out.device_id, purchase_id: out.purchase_id, ledger_id: out.ledger_id, short_code: '000101',
  });

  // السجل
  const aud = f.db.prepare("SELECT details FROM audit_log WHERE action = 'HELD_PURCHASE_PAID'").get();
  assert.deepStrictEqual(JSON.parse(aud.details), { id, number: 'HP-0001', device_id: out.device_id, purchase_id: out.purchase_id, price: 8200 });

  // التكرار: نفس النتيجة بلا أي صفّ جديد
  const before = {
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
    events: f.db.prepare('SELECT COUNT(*) n FROM held_invoice_events WHERE held_invoice_id = ?').get(id).n,
  };
  const dup = await f.call(`held-purchases/${id}/pay`, 'POST', {});
  assert.strictEqual(dup.status, 200);
  assert.deepStrictEqual(dup.body, {
    ok: true, duplicate: true, invoice_number: `PUR-${out.purchase_id}`,
    device_id: out.device_id, purchase_id: out.purchase_id, ledger_id: out.ledger_id, short_code: '000101',
  });
  assert.deepStrictEqual({
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
    events: f.db.prepare('SELECT COUNT(*) n FROM held_invoice_events WHERE held_invoice_id = ?').get(id).n,
  }, before);

  // التفاصيل تخفي owner_notify، والسياق لطلب مقفول: لا تعارض
  const det = await f.call(`held-purchases/${id}`);
  assert.deepStrictEqual(det.body.events.map((e) => e.event), ['created', 'repriced', 'completed']);
  const ctx = await f.call(`held-purchases/${id}/context`);
  assert.strictEqual(ctx.body.status, 'completed');
  assert.strictEqual(ctx.body.blacklisted, false);
  assert.strictEqual(ctx.body.imei_exists, null);

  // ── الطلب الثاني: الدرج مكفي (5000) → بلا سحب من الخزنة، وبلا حدث repriced ──
  f.db.prepare("INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id) VALUES ('in', 5000, 'sale', 'مبيعات', 'cash', 10, 1, 'owner', 1)").run();
  const c2 = await f.call('held-purchases', 'POST', validBody('359000000000403', { condition: 'new', battery_cycles: 50, agreed_price: 4000 }));
  assert.strictEqual(c2.status, 200);
  const meta2 = JSON.parse(f.db.prepare('SELECT purchase_meta FROM held_invoices WHERE id = ?').get(c2.body.id).purchase_meta);
  assert.strictEqual(meta2.battery_cycles, null, 'جهاز جديد: دورات الشحن null');
  const safeCount = f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n;
  const paid2 = await f.call(`held-purchases/${c2.body.id}/pay`, 'POST', {});
  assert.strictEqual(paid2.status, 200, JSON.stringify(paid2.body));
  assert.strictEqual(paid2.body.withdraw_from_safe, 0);
  assert.strictEqual(f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n, safeCount, 'الدرج كفى — مفيش سحب من الخزنة');
  const led2 = f.db.prepare("SELECT kind, amount, ref, wallet_id FROM cash_ledger WHERE ref = 'pos_purchase' ORDER BY id DESC LIMIT 1").get();
  assert.deepStrictEqual({ ...led2 }, { kind: 'out', amount: 4000, ref: 'pos_purchase', wallet_id: 10 });
  const evs2 = f.db.prepare('SELECT event FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(c2.body.id);
  assert.deepStrictEqual(evs2.map((e) => e.event), ['created', 'completed', 'owner_notify']);
  const dev2 = f.db.prepare('SELECT short_code, battery_cycles, has_box, condition FROM devices WHERE id = ?').get(paid2.body.device_id);
  assert.deepStrictEqual({ ...dev2 }, { short_code: '000102', battery_cycles: null, has_box: 0, condition: 'new' });
}));

// ══════════════════════════════════════════════════════════════════
// p08 — الدفع بمحفظة/بنك + اختيار المحفظة + توحيد اسم الماركة
// ══════════════════════════════════════════════════════════════════
test('p08 — pay: mobile_wallet/bank/card + wallet_id + إنشاء الافتراضية + normalizeBrand', () => run(async (f) => {
  const mk = async (imei, extra = {}) => {
    const r = await f.call('held-purchases', 'POST', validBody(imei, extra));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const safeCount = () => f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n;
  const safe0 = safeCount();

  // mobile_wallet → محفظة الموبايل النشطة (12) بلا سحب من الخزنة
  const p1 = await mk('359000000000501');
  const pay1 = await f.call(`held-purchases/${p1.id}/pay`, 'POST', { payment_method: 'mobile_wallet' });
  assert.strictEqual(pay1.status, 200, JSON.stringify(pay1.body));
  assert.strictEqual(pay1.body.withdraw_from_safe, 0);
  assert.strictEqual(safeCount(), safe0);
  const l1 = f.db.prepare("SELECT kind, amount, ref, wallet_type, wallet_id, note FROM cash_ledger ORDER BY id DESC LIMIT 1").get();
  assert.deepStrictEqual({ ...l1 }, {
    kind: 'out', amount: 8500, ref: 'pos_purchase', wallet_type: 'mobile_wallet', wallet_id: 12,
    note: '[POS] شراء Apple iPhone 13 128 من محمد البائع (HP-0001)',
  });
  assert.strictEqual(f.db.prepare('SELECT payment_method FROM purchases WHERE id = ?').get(pay1.body.purchase_id).payment_method, 'transfer');

  // bank → تنشئ المحفظة البنكية الافتراضية باسمها
  const p2 = await mk('359000000000502');
  const pay2 = await f.call(`held-purchases/${p2.id}/pay`, 'POST', { payment_method: 'bank' });
  assert.strictEqual(pay2.status, 200, JSON.stringify(pay2.body));
  const bank = f.db.prepare("SELECT * FROM payment_wallets WHERE type = 'bank'").get();
  assert.strictEqual(bank.name, 'حساب بنكي - افتراضي');
  assert.strictEqual(bank.is_default, 1);
  assert.strictEqual(bank.is_active, 1);
  assert.strictEqual(bank.branch_id, 1);
  const l2 = f.db.prepare("SELECT wallet_type, wallet_id FROM cash_ledger ORDER BY id DESC LIMIT 1").get();
  assert.deepStrictEqual({ ...l2 }, { wallet_type: 'bank', wallet_id: bank.id });
  assert.strictEqual(f.db.prepare('SELECT payment_method FROM purchases WHERE id = ?').get(pay2.body.purchase_id).payment_method, 'transfer');

  // card مع wallet_id صحيح (12 موبايل) → mobile_wallet/12
  const p3 = await mk('359000000000503');
  const pay3 = await f.call(`held-purchases/${p3.id}/pay`, 'POST', { payment_method: 'card', wallet_id: 12 });
  assert.strictEqual(pay3.status, 200, JSON.stringify(pay3.body));
  assert.deepStrictEqual({ ...f.db.prepare("SELECT wallet_type, wallet_id FROM cash_ledger ORDER BY id DESC LIMIT 1").get() }, { wallet_type: 'mobile_wallet', wallet_id: 12 });

  // wallet_id نوعه غلط (12 لـbank) يُتجاهل ويُستخدم الافتراضي البنكي
  const p4 = await mk('359000000000504');
  const pay4 = await f.call(`held-purchases/${p4.id}/pay`, 'POST', { payment_method: 'bank', wallet_id: 12 });
  assert.strictEqual(pay4.status, 200, JSON.stringify(pay4.body));
  assert.deepStrictEqual({ ...f.db.prepare("SELECT wallet_type, wallet_id FROM cash_ledger ORDER BY id DESC LIMIT 1").get() }, { wallet_type: 'bank', wallet_id: bank.id });

  // wallet → mobile_wallet
  const p5 = await mk('359000000000505');
  const pay5 = await f.call(`held-purchases/${p5.id}/pay`, 'POST', { payment_method: 'wallet' });
  assert.strictEqual(pay5.status, 200, JSON.stringify(pay5.body));
  assert.deepStrictEqual({ ...f.db.prepare("SELECT wallet_type, wallet_id FROM cash_ledger ORDER BY id DESC LIMIT 1").get() }, { wallet_type: 'mobile_wallet', wallet_id: 12 });

  // اسم ماركة غير موحّد (iphone) → الجهاز والفاتورة Apple
  const p6 = await mk('359000000000506', { type: 'iphone', model: 'iPhone 11', storage: '64', agreed_price: 3000 });
  const pay6 = await f.call(`held-purchases/${p6.id}/pay`, 'POST', { payment_method: 'cash' });
  assert.strictEqual(pay6.status, 200, JSON.stringify(pay6.body));
  const dev6 = f.db.prepare('SELECT type, model, short_code FROM devices WHERE id = ?').get(pay6.body.device_id);
  assert.strictEqual(dev6.type, 'Apple');
  const pur6 = f.db.prepare('SELECT device_type, device_model FROM purchases WHERE id = ?').get(pay6.body.purchase_id);
  assert.strictEqual(pur6.device_type, 'Apple');
  // كاش والدرج فاضي → سحب 3000 من الخزنة
  assert.strictEqual(pay6.body.withdraw_from_safe, 3000);
  assert.strictEqual(safeCount(), safe0 + 1);
}));

// ══════════════════════════════════════════════════════════════════
// p09 — الفشل والتراجع الكامل: عجز الخزنة + نقاط الفشل
// ══════════════════════════════════════════════════════════════════
test('p09 — pay: insufficient_funds ونقاط الفشل (500 pay_failed) بتراجع كامل', () => run(async (f) => {
  const mk = async (imei, agreed) => {
    const r = await f.call('held-purchases', 'POST', validBody(imei, { agreed_price: agreed }));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const snap = () => ({
    devices: f.db.prepare('SELECT COUNT(*) n FROM devices').get().n,
    purchases: f.db.prepare('SELECT COUNT(*) n FROM purchases').get().n,
    ledger: f.db.prepare('SELECT COUNT(*) n FROM cash_ledger').get().n,
    safe: f.db.prepare('SELECT COUNT(*) n FROM safe_transactions').get().n,
  });
  const s0 = snap();

  // 60000 > رصيد الخزنة 50000 → حارس الرصيد السالب يرفض
  const big = await mk('359000000000601', 60000);
  const ins = await f.call(`held-purchases/${big.id}/pay`, 'POST', { payment_method: 'cash' });
  assert.strictEqual(ins.status, 409, JSON.stringify(ins.body));
  assert.strictEqual(ins.body.error_code, 'insufficient_funds');
  assert.strictEqual(ins.body.error, 'الرصيد مش مكفّي — مااتسجّلش أي حاجة');
  assert.ok(/رصيد/.test(ins.body.details.cause), ins.body.details.cause);
  assert.deepStrictEqual(snap(), s0, 'تراجع كامل');
  assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(big.id).status, 'open');
  assert.deepStrictEqual(f.db.prepare('SELECT event FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(big.id).map((e) => e.event), ['created']);
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) n FROM devices WHERE imei1 = '359000000000601'").get().n, 0);

  // نقاط الفشل: بعد الجهاز / بعد الفاتورة / بعد الدرج
  let i = 0;
  for (const fp of ['after_device', 'after_purchase', 'after_drawer']) {
    i += 1;
    const p = await mk(`35900000000061${i}`, 1000);
    const before = snap();
    _setFailpoint(fp);
    let res;
    try {
      res = await f.call(`held-purchases/${p.id}/pay`, 'POST', { payment_method: 'cash' });
    } finally {
      _setFailpoint(null);
    }
    assert.strictEqual(res.status, 500, `${fp}: ${JSON.stringify(res.body)}`);
    assert.strictEqual(res.body.error_code, 'pay_failed', fp);
    assert.strictEqual(res.body.error, 'فشل الدفع — مااتسجّلش أي حاجة', fp);
    assert.deepStrictEqual(res.body.details, { cause: `failpoint:${fp}` });
    assert.deepStrictEqual(snap(), before, `تراجع كامل بعد ${fp}`);
    assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(p.id).status, 'open', fp);
    assert.deepStrictEqual(f.db.prepare('SELECT event FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(p.id).map((e) => e.event), ['created'], fp);

    // بعد إزالة نقطة الفشل نفس الطلب يدفع عادي (مفيش حالة نصّية متبقية)
    const ok = await f.call(`held-purchases/${p.id}/pay`, 'POST', { payment_method: 'cash' });
    assert.strictEqual(ok.status, 200, `${fp} retry: ${JSON.stringify(ok.body)}`);
    assert.strictEqual(ok.body.withdraw_from_safe, 1000);
    assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(p.id).status, 'completed');
  }
}));

// ══════════════════════════════════════════════════════════════════
// p10 — الإلغاء + إشعارات المالك + البوابة (501/403/404)
// ══════════════════════════════════════════════════════════════════
test('p10 — cancel (سبب إجباري/موبايل) + إشعارات المالك + البوابة و404/501', () => run(async (f) => {
  const mk = async (imei, extra = {}) => {
    const r = await f.call('held-purchases', 'POST', validBody(imei, extra));
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const p1 = await mk('359000000000701');

  // إلغاء بدون سبب (ديسكتوب) → 400
  const noReason = await f.call(`held-purchases/${p1.id}/cancel`, 'POST', {});
  assert.strictEqual(noReason.status, 400);
  assert.strictEqual(noReason.body.error_code, 'validation');
  assert.strictEqual(noReason.body.error, 'سبب الإلغاء مطلوب');
  assert.strictEqual(noReason.body.details.field, 'reason');
  assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = ?').get(p1.id).status, 'open');

  // أرقام غير صالحة/مفقودة/نوع sale
  const z = await f.call('held-purchases/0/cancel', 'POST', { reason: 'x' });
  assert.strictEqual(z.status, 400);
  assert.strictEqual(z.body.error_code, 'validation');
  const nf = await f.call('held-purchases/999/cancel', 'POST', { reason: 'x' });
  assert.strictEqual(nf.status, 404);
  assert.strictEqual(nf.body.error_code, 'not_found');
  addSaleHeld(f);
  const sale = await f.call(`held-purchases/${SALE_HELD_ID}/cancel`, 'POST', { reason: 'x' });
  assert.strictEqual(sale.status, 404);
  assert.strictEqual(sale.body.error_code, 'not_found');

  // إلغاء بسبب
  const cancel = await f.call(`held-purchases/${p1.id}/cancel`, 'POST', { reason: 'الجهاز اتسرب' });
  assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
  assert.deepStrictEqual(cancel.body, { ok: true, id: p1.id, number: 'HP-0001', status: 'cancelled' });
  const h1 = f.db.prepare('SELECT * FROM held_invoices WHERE id = ?').get(p1.id);
  assert.strictEqual(h1.status, 'cancelled');
  assert.strictEqual(h1.cancelled_at, stamp(T0));
  assert.strictEqual(h1.cancel_reason, 'الجهاز اتسرب');
  assert.strictEqual(h1.cancel_source, 'desktop');
  assert.strictEqual(h1.cancelled_by_user_id, 1);
  assert.strictEqual(h1.cancelled_by_name, 'owner');
  const ev1 = f.db.prepare('SELECT event, details FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id DESC LIMIT 1').get(p1.id);
  assert.strictEqual(ev1.event, 'cancelled');
  assert.deepStrictEqual(JSON.parse(ev1.details), { reason: 'الجهاز اتسرب', released_devices: 0 });
  const aud1 = f.db.prepare("SELECT details FROM audit_log WHERE action = 'HELD_INVOICE_CANCELLED'").get();
  assert.strictEqual(JSON.parse(aud1.details).id, p1.id);

  // إلغاء تاني → already_final
  const again = await f.call(`held-purchases/${p1.id}/cancel`, 'POST', { reason: 'تاني' });
  assert.strictEqual(again.status, 409);
  assert.strictEqual(again.body.error_code, 'already_final');
  assert.strictEqual(again.body.error, 'الفاتورة اتقفلت خلاص');

  // إلغاء من الموبايل بلا سبب: مسموح (والطلب بتاع نفس صاحب الحساب)
  const ms = f.mobileSession({ requested_by_role: 'salesperson', requested_by_user_id: '79', seller_employee_local_id: 1 });
  const mob = f.purchases.createPurchase({
    type: 'Apple', model: 'iPhone 12', storage: '64', agreed_price: 4000,
    seller_name: 'بائع موبايل', seller_phone: '01099999999', imei1: '359000000000702', sent_at: stamp(T0),
  }, ms);
  // ديسكتوب بلا سبب على طلب موبايل → برضه 400 من cancelPurchase
  const deskNoReason = await f.call(`held-purchases/${mob.id}/cancel`, 'POST', {});
  assert.strictEqual(deskNoReason.status, 400);
  assert.strictEqual(deskNoReason.body.error, 'سبب الإلغاء مطلوب');
  const mobCancel = f.purchases.cancelPurchase(mob.id, {}, ms);
  assert.deepStrictEqual(mobCancel, { ok: true, id: mob.id, number: 'HP-0002', status: 'cancelled' });
  const hm = f.db.prepare('SELECT status, cancel_source, cancel_reason, cancelled_by_user_id, cancelled_by_name FROM held_invoices WHERE id = ?').get(mob.id);
  assert.strictEqual(hm.status, 'cancelled');
  assert.strictEqual(hm.cancel_source, 'mobile');
  assert.strictEqual(hm.cancel_reason, null);
  assert.strictEqual(hm.cancelled_by_user_id, 79);
  assert.strictEqual(hm.cancelled_by_name, 'موبايل');

  // ── إشعارات المالك ──
  const p3 = await mk('359000000000703', { seller_employee_id: 1 });
  const paid3 = await f.call(`held-purchases/${p3.id}/pay`, 'POST', { price: 1000 });
  assert.strictEqual(paid3.status, 200, JSON.stringify(paid3.body));
  const pend = f.purchases.pendingOwnerNotifications();
  assert.strictEqual(pend.length, 1);
  assert.strictEqual(pend[0].held_invoice_id, p3.id);
  assert.strictEqual(pend[0].sent, false);
  assert.strictEqual(pend[0].title, 'اتشرى جهاز');
  assert.strictEqual(pend[0].message, 'Apple iPhone 13 128 بـ 1,000 — البائع سارة، الكاشير owner');
  assert.deepStrictEqual(pend[0].data, { kind: 'held_purchase_paid', held_id: p3.id, number: 'HP-0003', device_id: paid3.body.device_id, purchase_id: paid3.body.purchase_id });

  // تعليم مُرسَل
  f.purchases.markOwnerNotified(pend[0].id);
  assert.strictEqual(f.purchases.pendingOwnerNotifications().length, 0);
  const sentEv = f.db.prepare('SELECT details FROM held_invoice_events WHERE id = ?').get(pend[0].id);
  assert.strictEqual(JSON.parse(sentEv.details).sent, true);
  // تعليم معرّف غير موجود/غير إشعار: لا يفعل شيئًا
  f.purchases.markOwnerNotified(999999);

  // notifier متزامن: يتنادى ويتعلّم الحدث مُرسَلًا
  const seen = [];
  f.purchases.setOwnerNotifier((payload) => { seen.push(payload); return Promise.resolve(); });
  const p4 = await mk('359000000000704');
  const paid4 = await f.call(`held-purchases/${p4.id}/pay`, 'POST', { price: 1000 });
  assert.strictEqual(paid4.status, 200, JSON.stringify(paid4.body));
  await new Promise((res) => setImmediate(res));
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].title, 'اتشرى جهاز');
  assert.strictEqual(seen[0].data.kind, 'held_purchase_paid');
  assert.strictEqual(f.purchases.pendingOwnerNotifications().length, 0, 'التسليم علّم الحدث');
  f.purchases.setOwnerNotifier(null);
  // بلا طلب (heldId=null): يرجّع null ويسجّل السجل فقط
  const nullEv = f.purchases.enqueueOwnerNotification(null, { title: 'x', message: 'y' });
  assert.strictEqual(nullEv, null);
  assert.ok(f.db.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'HELD_OWNER_NOTIFY'").get().n >= 3);

  // ── البوابة: PATCH على المعرّف المجرّد → 501، وفعل غير معروف/خاطئ → 404 ──
  // (4.3.1 parity: held-purchases/:id/<action> falls through to
  // 404 Route not found; only the bare-id wrong method stays 501 stub)
  const patch = await f.call(`held-purchases/${p3.id}`, 'PATCH', { x: 1 });
  assert.strictEqual(patch.status, 501);
  assert.strictEqual(patch.body.code, 'NOT_IMPLEMENTED');
  assert.strictEqual(patch.body.route, `held-purchases/${p3.id}`);
  const unknown = await f.call(`held-purchases/${p3.id}/unknown`, 'POST', {});
  assert.strictEqual(unknown.status, 404);
  assert.deepStrictEqual(unknown.body, { error: `Route not found: held-purchases/${p3.id}/unknown` });
  const wrongMethod = await f.call(`held-purchases/${p3.id}/pay`, 'GET');
  assert.strictEqual(wrongMethod.status, 404);
  assert.deepStrictEqual(wrongMethod.body, { error: `Route not found: held-purchases/${p3.id}/pay` });
}));
