'use strict';

/**
 * 🧾 الفاتورة المعلّقة — مجموعة التكافؤ الكاملة:
 *   · db/held-invoices.js (1383 سطرًا) — الراوتات والدوال المنقولة
 *   · db/discount-guard.js (133 سطرًا) — حارس السعر/الخصم
 *
 * التغطية: الإعدادات · الإنشاء والتحقق · الحجز بالكميات والأجهزة · القائمة
 * والتفاصيل والفلاتر · claim/takeover/unclaim · تعديل السطور/الإضافة/الإعادة
 * تسعير · cancel/extend/convert · mark-paid-manually · legacy-import ·
 * prepareCheckout/completeHeld · الصيانة (lease/expire/warn/recover) ·
 * الحارس (خصم/تعديل سعر) · البوابة (صلاحيات/أشكال الأخطاء).
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { HeldInvoicesBackend, HeldError, _setClock, stamp } = require('../src/backend/held-invoices');
const { assertLineWithinLimits, PermissionError, EPS } = require('../src/backend/discount-guard');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fresh(fn) {
  const dir = tempDir('elos-held-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("UPDATE sync_control SET branch_id = 1 WHERE id = 1").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 1 });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 });

  // أدوار مخصّصة لفحص الحارس والصلاحيات
  const role = (name, resources, capabilities, pages = ['pos.html']) => {
    d.prepare('INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)')
      .run(name, JSON.stringify({ homePage: pages[0] || 'pos.html', pages, resources, capabilities }));
  };
  role('noprice', { sales: { read: true, write: true, delete: false } }, { canEditPrices: false, maxDiscountPercent: 0 });
  role('disc5', { sales: { read: true, write: true, delete: false } }, { canEditPrices: true, maxDiscountPercent: 5 });
  role('settingsedit', { sales: { read: true, write: true }, settings: { read: true, write: true } }, { canEditSettings: true });
  role('settingsnoedit', { sales: { read: true, write: true }, settings: { read: true, write: true } }, {});
  // pages must exclude pos.html: batch16 upgradePermissions grants read on
  // each granted page's primary resource (pos.html -> sales), which would
  // silently give this role the sales read h13 asserts it lacks.
  role('nosales', { settings: { read: true, write: false } }, {}, ['settings.html']);
  auth.createUser({ username: 'noprice', password: 'pass-1234', role: 'noprice', branchId: 1 });
  auth.createUser({ username: 'disc5', password: 'pass-1234', role: 'disc5', branchId: 1 });
  auth.createUser({ username: 'settingsedit', password: 'pass-1234', role: 'settingsedit', branchId: 1 });
  auth.createUser({ username: 'settingsnoedit', password: 'pass-1234', role: 'settingsnoedit', branchId: 1 });
  auth.createUser({ username: 'nosales', password: 'pass-1234', role: 'nosales', branchId: 1 });

  d.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة الرئيسي', 'devices', 1, 1)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1)").run();
  d.prepare("INSERT INTO clients (id, name, phone, branch_id, is_active) VALUES (1, 'أحمد علي', '01000000001', 1, 1)").run();

  const dev = d.prepare(`INSERT INTO devices (id, type, model, storage, color, condition, imei1, purchase_cost, expected_price, wholesale_price, status, warehouse_id, branch_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'used', ?, ?, ?, ?, ?, 1, ?, '2026-01-01 00:00:00')`);
  dev.run(1, 'Apple', 'iPhone 13', '128', 'أسود', '356000000000001', 9000, 11500, 11000, 'in_stock', 1);
  dev.run(2, 'Apple', 'iPhone 12', '64', 'أبيض', '356000000000002', 6000, 8000, 7500, 'in_stock', 1);
  dev.run(3, 'Apple', 'iPhone 11', '64', 'أحمر', '356000000000003', 4000, 5000, 4500, 'sold', 1);
  dev.run(4, 'Samsung', 'A1', '64', 'أزرق', '356000000000004', 500, 900, 800, 'in_stock', 2);
  dev.run(5, 'Apple', 'iPhone X', '64', 'أسود', '999000000000001', 3000, 4000, 3500, 'in_stock', 1);
  dev.run(90, 'Apple', 'iPhone 8', '64', 'فضي', '356000000000090', 2000, 3000, 2800, 'sold', 1);
  d.prepare("INSERT INTO device_blacklist (id, imei, status) VALUES (1, '999000000000001', 'active')").run();

  const acc = d.prepare(`INSERT INTO accessories (id, name, category, barcode, purchase_price, sale_price, sell_price, wholesale_price, quantity, min_stock, is_active, warehouse_id, branch_id)
    VALUES (?, ?, 'اكسسوارات', ?, 20, ?, ?, ?, ?, 2, 1, 1, ?)`);
  acc.run(1, 'كابل Type-C', 'BC-1', 40, 40, 35, 10, 1);
  acc.run(2, 'شاحن', 'BC-2', 80, 80, 0, 2, 1);
  acc.run(3, 'سماعة', 'BC-3', 150, 150, 130, 5, 2);

  const part = d.prepare(`INSERT INTO repair_parts (id, name, category, sku, unit_cost, sell_price, wholesale_price, qty, min_qty, warehouse_id, branch_id)
    VALUES (?, ?, 'شاشات', ?, 100, ?, ?, ?, 1, 1, ?)`);
  part.run(1, 'شاشة', 'RP-1', 200, 180, 10, 1);
  part.run(2, 'بطارية', 'RP-2', 150, 140, 1, 1);

  d.prepare(`INSERT INTO sales (id, device_id, sell_price, cost_at_sale, status, invoice_number, paid_now, created_at, branch_id)
    VALUES (1, 90, 3000, 2000, 'completed', 'INV-MAN-1', 3000, '2026-01-01 10:00:00', 1)`).run();

  const held = new HeldInvoicesBackend({ db: app, views });
  const ctx = { app, slice, views, auth, held };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = (u, p) => auth.login({ username: u, password: p }).sessionId;
  const sids = {
    owner: sid('owner', 'owner-1234'),
    cashier: sid('cashier', 'cashier-1234'),
    noprice: sid('noprice', 'pass-1234'),
    disc5: sid('disc5', 'pass-1234'),
    settingsedit: sid('settingsedit', 'pass-1234'),
    settingsnoedit: sid('settingsnoedit', 'pass-1234'),
    settingsnoedit: sid('settingsnoedit', 'pass-1234'),
    nosales: sid('nosales', 'pass-1234'),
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

  return { dir, app, db: d, auth, held, ctx, call, sids, close: () => { app.close(); cleanup(dir); } };
}

async function run(fn) {
  const f = fresh();
  try { await fn(f); } finally { _setClock(null); f.close(); }
}

// ══════════════════════════════════════════════════════════════════
// h01 — الإعدادات: الافتراضي، التعديل، الحدود، الصلاحية
// ══════════════════════════════════════════════════════════════════
test('h01 — held-settings: افتراضي من الجدول، تعديل بصلاحية canEditSettings، ورفض خارج الحدود', () => run(async (f) => {
  const g = await f.call('held-settings');
  assert.strictEqual(g.status, 200);
  assert.deepStrictEqual(g.body, { ok: true, ttl_minutes: 120, max_extends: 3, claim_minutes: 20, warn_minutes: 15, sound: '1' });

  // الكاشير: settings/write=false → 403 من البوابة
  const gate = await f.call('held-settings', 'PUT', { ttl_minutes: 90 }, f.sids.cashier);
  assert.strictEqual(gate.status, 403);
  assert.strictEqual(gate.body.error_code, undefined);
  // دور يملك settings/write لكن canEditSettings=false → 403 forbidden من المعالج
  const denied = await f.call('held-settings', 'PUT', { ttl_minutes: 90 }, f.sids.settingsnoedit);
  assert.strictEqual(denied.status, 403);
  assert.strictEqual(denied.body.error_code, 'forbidden');
  assert.strictEqual(denied.body.error, 'تعديل الإعدادات محتاج صلاحية');

  // دور مخصّص canEditSettings=true لكن بلا settings/write → 403 من البوابة
  const noPerm = await f.call('held-settings', 'PUT', { ttl_minutes: 90 }, f.sids.nosales);
  assert.strictEqual(noPerm.status, 403);
  assert.strictEqual(noPerm.body.error_code, undefined, 'رفض البوابة بشكل {error} لا HeldError');

  // settingsedit يملك settings/write + canEditSettings
  const ok = await f.call('held-settings', 'PUT', { ttl_minutes: 90, max_extends: 5, claim_minutes: 10, warn_minutes: 20, sound: '0' }, f.sids.settingsedit);
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.deepStrictEqual(ok.body, { ok: true, ttl_minutes: 90, max_extends: 5, claim_minutes: 10, warn_minutes: 20, sound: '0' });
  const after = await f.call('held-settings');
  assert.strictEqual(after.body.ttl_minutes, 90);
  assert.strictEqual(after.body.sound, '0');

  // POST يعمل نفس عمل PUT
  const viaPost = await f.call('held-settings', 'POST', { ttl_minutes: 120, sound: '1' });
  assert.strictEqual(viaPost.status, 200);
  assert.strictEqual(viaPost.body.ttl_minutes, 120);
  assert.strictEqual(viaPost.body.sound, '1');

  // خارج الحدود → 400 validation
  for (const [body, key] of [[{ ttl_minutes: 5 }, 'ttl_minutes'], [{ ttl_minutes: 721 }, 'ttl_minutes'],
    [{ max_extends: 21 }, 'max_extends'], [{ claim_minutes: 4 }, 'claim_minutes'], [{ warn_minutes: 121 }, 'warn_minutes']]) {
    const bad = await f.call('held-settings', 'PUT', body);
    assert.strictEqual(bad.status, 400, key);
    assert.strictEqual(bad.body.error_code, 'validation');
    assert.ok(bad.body.error.includes(key), bad.body.error);
  }
  // قيمة مخزّنة خارج الحدود تُقرأ افتراضيًّا
  f.db.prepare("INSERT OR REPLACE INTO settings (branch_id, key, value, category) VALUES (0, 'held_invoice_ttl_minutes', '9999', 'held_invoices')").run();
  const clamped = await f.call('held-settings');
  assert.strictEqual(clamped.body.ttl_minutes, 120);
}));

// ══════════════════════════════════════════════════════════════════
// h02 — الإنشاء: كل رفض بشكل HeldError الصحيح
// ══════════════════════════════════════════════════════════════════
test('h02 — POST held-invoices: رفض المدخلات والمخزون والفرع والبلاك ليست بأكوادها', () => run(async (f) => {
  const expect = async (label, body, status, code, msgPart) => {
    const r = await f.call('held-invoices', 'POST', body);
    assert.strictEqual(r.status, status, `${label}: ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.error_code, code, label);
    if (msgPart) assert.ok(r.body.error.includes(msgPart), `${label}: ${r.body.error}`);
    return r;
  };
  await expect('فارغة', {}, 400, 'validation', 'الفاتورة من غير أصناف');
  await expect('بلا أصناف', { lines: [] }, 400, 'validation');
  await expect('٥١ سطرًا', { lines: Array.from({ length: 51 }, () => ({ kind: 'accessory', item_id: 1 })) }, 400, 'validation', '50');
  await expect('نوع', { lines: [{ kind: 'foo', item_id: 1 }] }, 400, 'validation', 'نوع صنف');
  await expect('رقم', { lines: [{ kind: 'device', item_id: 'x' }] }, 400, 'validation', 'رقم الصنف');
  await expect('كمية صفر', { lines: [{ kind: 'accessory', item_id: 1, qty: 0 }] }, 400, 'validation', 'الكمية');
  await expect('كمية كسرية إكسسوار', { lines: [{ kind: 'accessory', item_id: 1, qty: 1.5 }] }, 400, 'validation', 'الكمية');
  await expect('خصم سالب', { lines: [{ kind: 'accessory', item_id: 1, discount: -1 }] }, 400, 'validation', 'الخصم أو الرسوم');
  await expect('جهاز مكرر', { lines: [{ kind: 'device', item_id: 1 }, { kind: 'device', item_id: 1 }] }, 400, 'validation', 'مكرّر');
  await expect('صنف مفقود', { lines: [{ kind: 'accessory', item_id: 999 }] }, 409, 'insufficient_stock', 'مش موجود');
  await expect('فرع تاني', { lines: [{ kind: 'accessory', item_id: 3 }] }, 409, 'wrong_branch', 'فرع تاني');
  await expect('كمية أكبر من المخزون', { lines: [{ kind: 'accessory', item_id: 2, qty: 3 }] }, 409, 'insufficient_stock', 'غير كافية');
  await expect('جهاز مبيع', { lines: [{ kind: 'device', item_id: 3 }] }, 409, 'insufficient_stock', 'اتباع أو اتحجز');
  await expect('بلاك ليست', { lines: [{ kind: 'device', item_id: 5 }] }, 409, 'blacklisted', 'البلاك ليست');
  await expect('خصم أكبر من السعر', { lines: [{ kind: 'accessory', item_id: 1, unit_price: 30, discount: 40 }] }, 400, 'validation', 'الخصم أكبر');
  await expect('سعر سالب', { lines: [{ kind: 'accessory', item_id: 1, unit_price: -1 }] }, 400, 'validation', 'السعر');
  await expect('عميل مفقود', { lines: [{ kind: 'accessory', item_id: 1 }], customer: { client_id: 999 } }, 400, 'validation', 'العميل مش موجود');
  await expect('خصم عام سالب', { lines: [{ kind: 'accessory', item_id: 1 }], global_discount: -5 }, 400, 'validation', 'الخصم العام');
  await expect('بائع مفقود', { lines: [{ kind: 'accessory', item_id: 1 }], seller_employee_id: 99 }, 400, 'seller_invalid', 'البائع');
  await expect('بائع موقوف', { lines: [{ kind: 'accessory', item_id: 1 }], seller_employee_id: 2 }, 400, 'seller_invalid');

  // تفاصيل كمية غير كافية تحمل الأرقام
  const qtyErr = await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 2, qty: 3 }] });
  assert.deepStrictEqual(qtyErr.body.details, { line: 1, kind: 'accessory', item_id: 2, stock: 2, held_reserved: 0, ticket_reserved: 0, requested: 3 });

  // لم يُكتب شيء في الجداول بعد كل هذه الرفضات
  assert.strictEqual(f.db.prepare('SELECT COUNT(*) c FROM held_invoices').get().c, 0);
  assert.strictEqual(f.db.prepare('SELECT status FROM devices WHERE id = 1').get().status, 'in_stock');
}));

// ══════════════════════════════════════════════════════════════════
// h03 — إنشاء صحيح: الإجماليات، الحجز، التكرار بـclient_request_id
// ══════════════════════════════════════════════════════════════════
test('h03 — إنشاء صحيح: الإجماليات والحجز والتكرار وحدث الإنشاء', () => run(async (f) => {
  const payload = {
    lines: [
      { kind: 'device', item_id: 1 },
      { kind: 'accessory', item_id: 1, qty: 2, discount: 5, extra_fees: 3, notes: 'ملاحظة سطر' },
      { kind: 'repair_part', item_id: 1, price_mode: 'retail' },
    ],
    seller_employee_id: 1,
    customer: { client_id: 1, name: 'أحمد', phone: '01000000001' },
    global_discount: 10,
    notes: 'طلب عميل',
    client_request_id: 'req-1',
    suggested_payment: ['cash'],
  };
  const r = await f.call('held-invoices', 'POST', payload);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.id, 1);
  assert.strictEqual(r.body.number, 'H-0001');
  assert.strictEqual(r.body.status, 'open');
  assert.strictEqual(r.body.expires_at, null);
  assert.strictEqual(r.body.total, 11768); // 11500 + 80 + 200 − 5 − 10 + 3
  assert.match(r.body.qr_token, /^[A-HJ-NP-Z2-9]{10}$/);

  // الجهاز اتحجز
  const dev = f.db.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 1').get();
  assert.deepStrictEqual({ ...dev }, { status: 'reserved', held_invoice_id: 1 });

  // التفاصيل: السطور والإجماليات والحدث
  const d = await f.call('held-invoices/1');
  assert.strictEqual(d.status, 200);
  assert.strictEqual(d.body.held.subtotal, 11780);
  assert.strictEqual(d.body.held.discount_total, 15);
  assert.strictEqual(d.body.held.total, 11768);
  assert.strictEqual(d.body.held.seller_employee_name, 'سارة');
  assert.strictEqual(d.body.held.customer_name, 'أحمد');
  assert.strictEqual(d.body.held.notes, 'طلب عميل');
  assert.strictEqual(d.body.held.suggested_payment, '["cash"]');
  assert.strictEqual(d.body.lines.length, 3);
  assert.deepStrictEqual(d.body.lines.map((l) => [l.line_no, l.kind, l.item_id, l.qty, l.unit_price, l.discount, l.extra_fees, l.discount_pct]),
    [[1, 'device', 1, 1, 11500, 0, 0, 0], [2, 'accessory', 1, 2, 40, 5, 3, 6.25], [3, 'repair_part', 1, 1, 200, 0, 0, 0]]);
  assert.strictEqual(d.body.lines[0].imei1, '356000000000001');
  assert.strictEqual(d.body.lines[0].label, 'Apple iPhone 13 128 أسود');
  assert.strictEqual(d.body.lines[1].item.name, 'كابل Type-C');
  assert.strictEqual(d.body.events.length, 1);
  assert.strictEqual(d.body.events[0].event, 'created');
  assert.strictEqual(d.body.events[0].actor_name, 'owner');
  assert.deepStrictEqual(JSON.parse(d.body.events[0].details), { source: 'desktop', lines: 3 });

  // تكرار نفس client_request_id = نفس الفاتورة
  const dup = await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1 }], client_request_id: 'req-1' });
  assert.strictEqual(dup.status, 200);
  assert.strictEqual(dup.body.duplicate, true);
  assert.strictEqual(dup.body.id, 1);
  assert.strictEqual(dup.body.number, 'H-0001');
  assert.strictEqual(f.db.prepare('SELECT COUNT(*) c FROM held_invoices').get().c, 1);

  // الحجز بالكميات: إكسسوار 1 محجوز 2 من 10
  assert.strictEqual(f.held.heldReservedQty('accessory', 1), 2);
  const over = await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1, qty: 9 }] });
  assert.strictEqual(over.status, 409);
  assert.strictEqual(over.body.error_code, 'insufficient_stock');
  assert.ok(over.body.error.includes('المخزون 10'), over.body.error);
  assert.ok(over.body.error.includes('2 محجوز'), over.body.error);
  assert.ok(over.body.error.includes('المتاح 8'), over.body.error);
  assert.deepStrictEqual(over.body.details, { line: 1, kind: 'accessory', item_id: 1, stock: 10, held_reserved: 2, ticket_reserved: 0, requested: 9 });

  // التكرار داخل نفس الطلب يُجمع (سطران لنفس الإكسسوار)
  const summed = await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 2, qty: 2 }, { kind: 'accessory', item_id: 2, qty: 1 }] });
  assert.strictEqual(summed.status, 409);
  assert.strictEqual(summed.body.details.line, 2);
  assert.strictEqual(summed.body.details.requested, 3);

  // سجل التدقيق
  const audit = f.db.prepare("SELECT action, details FROM audit_log WHERE action = 'HELD_INVOICE_CREATED'").all();
  assert.strictEqual(audit.length, 1);
  assert.strictEqual(JSON.parse(audit[0].details).number, 'H-0001');
}));

// ══════════════════════════════════════════════════════════════════
// h04 — القائمة والفلاتر والتفاصيل
// ══════════════════════════════════════════════════════════════════
test('h04 — القائمة: العدّادات والفلاتر وqr_token وتغيّر السعر والتفاصيل', () => run(async (f) => {
  await f.call('held-invoices', 'POST', { lines: [{ kind: 'device', item_id: 1 }, { kind: 'accessory', item_id: 1, qty: 2 }], seller_employee_id: 1, customer: { name: 'أحمد', phone: '01000000001' }, client_request_id: 'r1' });
  await f.call('held-invoices', 'POST', { lines: [{ kind: 'device', item_id: 2, price_mode: 'wholesale' }, { kind: 'accessory', item_id: 1, price_mode: 'wholesale' }], client_request_id: 'r2' });
  f.db.prepare("UPDATE held_invoices SET qr_token = 'TOK0000001' WHERE id = 1").run();

  const list = await f.call('held-invoices');
  assert.strictEqual(list.status, 200);
  assert.strictEqual(list.body.rows.length, 2);
  assert.deepStrictEqual(list.body.rows.map((r) => r.number), ['H-0002', 'H-0001']);
  assert.deepStrictEqual(list.body.counts, { open: 2, claimed: 0, purchase: 0 });
  assert.strictEqual(list.body.rows[0].items_count, 2);
  assert.strictEqual(list.body.rows[0].total, 7535);

  assert.strictEqual((await f.call('held-invoices?kind=purchase')).body.rows.length, 0);
  assert.strictEqual((await f.call('held-invoices?status=cancelled')).body.rows.length, 0);
  assert.strictEqual((await f.call('held-invoices?q=' + encodeURIComponent('أحمد'))).body.rows.length, 1);
  assert.strictEqual((await f.call('held-invoices?q=' + encodeURIComponent('سارة'))).body.rows.length, 1);
  assert.strictEqual((await f.call('held-invoices?q=H-0002')).body.rows[0].id, 2);
  assert.strictEqual((await f.call('held-invoices?today=1')).body.rows.length, 2);
  assert.strictEqual((await f.call('held-invoices?mine=1')).body.rows.length, 0);

  const qr = await f.call('held-invoices?qr_token=TOK0000001');
  assert.deepStrictEqual(qr.body.rows.map((r) => r.id), [1]);
  const qrFull = await f.call('held-invoices?qr_token=' + encodeURIComponent('ELOSH1:1:TOK0000001'));
  assert.deepStrictEqual(qrFull.body.rows.map((r) => r.id), [1]);
  const other = await f.call('held-invoices?qr_token=' + encodeURIComponent('ELOSH1:2:TOK0000001'));
  assert.deepStrictEqual(other.body, { rows: [], counts: {}, other_branch: 2 });

  // بعد تغيير سعر الكتالوج: price_changed يظهر في القائمة والتفاصيل
  f.db.prepare('UPDATE accessories SET sale_price = 45, sell_price = 45 WHERE id = 1').run();
  f.db.prepare('UPDATE devices SET expected_price = 11200 WHERE id = 1').run();
  const list2 = await f.call('held-invoices');
  assert.strictEqual(list2.body.rows.find((r) => r.id === 1).price_changed, true);
  assert.strictEqual(list2.body.rows.find((r) => r.id === 2).price_changed, false, 'سطرا الجملة لم يتغيّرا');
  const d1 = await f.call('held-invoices/1');
  assert.strictEqual(d1.body.lines[0].price_changed, true);
  assert.strictEqual(d1.body.lines[0].current_base_price, 11200);
  assert.strictEqual(d1.body.lines[1].current_base_price, 45);

  // غير موجود ⇒ 404 بشكل HeldError
  const missing = await f.call('held-invoices/999');
  assert.strictEqual(missing.status, 404);
  assert.strictEqual(missing.body.error_code, 'not_found');
  assert.strictEqual(missing.body.error, 'الفاتورة مش موجودة');
}));

// ══════════════════════════════════════════════════════════════════
// h05 — claim / unclaim / takeover وحارس الملكية
// ══════════════════════════════════════════════════════════════════
test('h05 — claim/unclaim/takeover: الملكية والمدير والاستحواذ والحدث', () => run(async (f) => {
  await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1 }] });

  // الكاشير يسحب
  const c1 = await f.call('held-invoices/1/claim', 'POST', {}, f.sids.cashier);
  assert.strictEqual(c1.status, 200, JSON.stringify(c1.body));
  assert.strictEqual(c1.body.ok, true);
  assert.strictEqual(c1.body.status, 'claimed');
  assert.ok(c1.body.claim_expires_at);
  let h = f.db.prepare('SELECT * FROM held_invoices WHERE id = 1').get();
  assert.strictEqual(h.claimed_by_name, 'cashier');
  assert.strictEqual(h.status, 'claimed');

  // سحب ثانٍ من نفس الكاشير: يمدّد بلا حدث جديد
  const again = await f.call('held-invoices/1/claim', 'POST', {}, f.sids.cashier);
  assert.strictEqual(again.status, 200);
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) c FROM held_invoice_events WHERE held_invoice_id = 1 AND event = 'claimed'").get().c, 1);

  // المالك (admin) بدون takeover → claimed_by_other
  const blocked = await f.call('held-invoices/1/claim', 'POST', {}, f.sids.owner);
  assert.strictEqual(blocked.status, 409);
  assert.strictEqual(blocked.body.error_code, 'claimed_by_other');
  assert.strictEqual(blocked.body.details.name, 'cashier');

  // takeover من المالك → 200 + حدث claim_taken_over
  const take = await f.call('held-invoices/1/takeover', 'POST', {}, f.sids.owner);
  assert.strictEqual(take.status, 200, JSON.stringify(take.body));
  assert.strictEqual(take.body.status, 'claimed');
  h = f.db.prepare('SELECT * FROM held_invoices WHERE id = 1').get();
  assert.strictEqual(h.claimed_by_name, 'owner');
  const evs = f.db.prepare('SELECT event, actor_name, details FROM held_invoice_events WHERE held_invoice_id = 1 ORDER BY id').all();
  assert.deepStrictEqual(evs.map((e) => e.event), ['created', 'claimed', 'claim_taken_over']);
  assert.strictEqual(evs[2].details, '{"from":"cashier"}');

  // unclaim من المالك ثم claim من الكاشير ثم unclaim من كاشير آخر؟ (نستخدم owner)
  const un = await f.call('held-invoices/1/unclaim', 'POST', {}, f.sids.owner);
  assert.strictEqual(un.status, 200);
  assert.strictEqual(un.body.ok, true);
  assert.strictEqual(f.db.prepare('SELECT status FROM held_invoices WHERE id = 1').get().status, 'open');

  // unclaim مرتين → held_not_claimed
  const un2 = await f.call('held-invoices/1/unclaim', 'POST', {}, f.sids.owner);
  assert.strictEqual(un2.status, 409);
  assert.strictEqual(un2.body.error_code, 'held_not_claimed');

  // تعديل سطر قبل السحب → اسحب الفاتورة الأول
  const p = await f.call('held-invoices/1/lines/1', 'PATCH', { unit_price: 38 }, f.sids.cashier);
  assert.strictEqual(p.status, 409);
  assert.strictEqual(p.body.error_code, 'held_not_claimed');
  assert.strictEqual(p.body.error, 'اسحب الفاتورة الأول');

  // سحب غير موجود → 404
  const miss = await f.call('held-invoices/999/claim', 'POST', {});
  assert.strictEqual(miss.status, 404);
  assert.strictEqual(miss.body.error_code, 'not_found');
}));

// ══════════════════════════════════════════════════════════════════
// h06 — تعديل السطور والإضافة والإعادة تسعير + حارس الخصم
// ══════════════════════════════════════════════════════════════════
test('h06 — patch/add/reprice: الحسابات والأحداث وحدود الخصم وتعديل السعر', () => run(async (f) => {
  await f.call('held-invoices', 'POST', {
    lines: [
      { kind: 'device', item_id: 1 },
      { kind: 'accessory', item_id: 1, qty: 2 },
      { kind: 'repair_part', item_id: 1 },
    ],
  });
  await f.call('held-invoices/1/claim', 'POST', {}, f.sids.cashier);

  // تعديل سعر وخصم السطر 2
  const p1 = await f.call('held-invoices/1/lines/2', 'PATCH', { unit_price: 38, discount: 4 }, f.sids.cashier);
  assert.strictEqual(p1.status, 200, JSON.stringify(p1.body));
  assert.strictEqual(p1.body.line.unit_price, 38);
  assert.strictEqual(p1.body.line.discount, 4);
  assert.strictEqual(p1.body.line.discount_pct, 5.26); // 4 / 76
  assert.strictEqual(p1.body.held.total, 11500 + (76 - 4) + 200);

  // PUT وPOST يعملان نفس العمل
  const p2 = await f.call('held-invoices/1/lines/2', 'PUT', { unit_price: 39, discount: 4 }, f.sids.cashier);
  assert.strictEqual(p2.status, 200);
  assert.strictEqual(p2.body.line.unit_price, 39);
  const p3 = await f.call('held-invoices/1/lines/2', 'POST', { unit_price: 38, discount: 4 }, f.sids.cashier);
  assert.strictEqual(p3.status, 200);
  assert.strictEqual(p3.body.line.unit_price, 38);

  // الأحداث: سعر/خصم/خصم
  const evs = f.db.prepare('SELECT event, details FROM held_invoice_events WHERE held_invoice_id = 1 ORDER BY id').all();
  assert.deepStrictEqual(evs.map((e) => e.event), ['created', 'claimed', 'line_price_changed', 'line_discount_changed', 'line_price_changed', 'line_price_changed']);

  // خصم أكبر من السعر → 400
  const bad = await f.call('held-invoices/1/lines/2', 'PATCH', { discount: 100 }, f.sids.cashier);
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(bad.body.error_code, 'validation');
  assert.strictEqual(bad.body.error, 'السعر أو الخصم غير صحيح');

  // سطر غير موجود → 404
  const miss = await f.call('held-invoices/1/lines/99', 'PATCH', { unit_price: 10 }, f.sids.cashier);
  assert.strictEqual(miss.status, 404);
  assert.strictEqual(miss.body.error_code, 'not_found');
  assert.strictEqual(miss.body.error, 'السطر مش موجود');

  // إسقاط السطر 3 (قطعة غيار) → حدث line_dropped
  const drop = await f.call('held-invoices/1/lines/3', 'PATCH', { drop: true, reason: 'الزبون مش عايز' }, f.sids.cashier);
  assert.strictEqual(drop.status, 200);
  assert.strictEqual(drop.body.line.dropped_at !== null, true);
  assert.strictEqual(drop.body.line.reserved, 0);
  assert.strictEqual(drop.body.line.dropped_reason, 'الزبون مش عايز');
  assert.strictEqual(drop.body.held.total, 11500 + 72);

  // إضافة سطر إكسسوار
  const add = await f.call('held-invoices/1/lines', 'POST', { kind: 'accessory', item_id: 1, qty: 1 }, f.sids.cashier);
  assert.strictEqual(add.status, 200, JSON.stringify(add.body));
  assert.strictEqual(add.body.line.line_no, 4);
  assert.strictEqual(add.body.line.unit_price, 40);
  assert.strictEqual(add.body.held.total, 11500 + 72 + 40);
  assert.strictEqual(f.held.heldReservedQty('accessory', 1), 3);

  // جهاز مكرر في الإضافة → 400
  const dupDev = await f.call('held-invoices/1/lines', 'POST', { kind: 'device', item_id: 1 }, f.sids.cashier);
  assert.strictEqual(dupDev.status, 400);
  assert.strictEqual(dupDev.body.error, 'الجهاز موجود في الفاتورة');

  // إعادة التسعير بعد تغيّر الكتالوج
  f.db.prepare('UPDATE devices SET expected_price = 11200 WHERE id = 1').run();
  f.db.prepare('UPDATE accessories SET sale_price = 45, sell_price = 45 WHERE id = 1').run();
  const rep = await f.call('held-invoices/1/reprice', 'POST', {}, f.sids.cashier);
  assert.strictEqual(rep.status, 200, JSON.stringify(rep.body));
  assert.deepStrictEqual(rep.body.changed, [
    { line_no: 1, from: 11500, to: 11200 },
    { line_no: 2, from: 40, to: 45 },
    { line_no: 4, from: 40, to: 45 },
  ]);
  // الخصم 4 على السطر 2 يبقى، والإجمالي = 11200 + (90−4) + 45
  assert.strictEqual(rep.body.held.total, 11200 + 86 + 45);
  assert.strictEqual(rep.body.lines.find((l) => l.line_no === 2).base_price, 45);
  assert.strictEqual(rep.body.lines.find((l) => l.line_no === 2).unit_price, 45);

  // ── حارس الخصم عبر الراوت ──
  // دور noprice: canEditPrices=false → تغيير السعر مرفوض (بعد أن يسحب الفاتورة بنفسه)
  await f.call('held-invoices/1/unclaim', 'POST', {}, f.sids.cashier);
  await f.call('held-invoices/1/claim', 'POST', {}, f.sids.noprice);
  const np = await f.call('held-invoices/1/lines/4', 'PATCH', { unit_price: 50 }, f.sids.noprice);
  assert.strictEqual(np.status, 403, JSON.stringify(np.body));
  assert.strictEqual(np.body.error_code, 'price_edit_denied');
  assert.strictEqual(np.body.error, 'مش مسموح تعديل السعر');

  // دور disc5: حد الخصم 5% — 10% مرفوض، 5% مقبول (السطر 4 أساسه 45 بعد إعادة التسعير)
  await f.call('held-invoices/1/unclaim', 'POST', {}, f.sids.noprice);
  await f.call('held-invoices/1/claim', 'POST', {}, f.sids.disc5);
  const over = await f.call('held-invoices/1/lines/4', 'PATCH', { unit_price: 40.5 }, f.sids.disc5);
  assert.strictEqual(over.status, 403, JSON.stringify(over.body));
  assert.strictEqual(over.body.error_code, 'discount_over_limit');
  assert.strictEqual(over.body.details.maxPercent, 5);
  assert.strictEqual(over.body.details.discountPercent, 10);
  const okDisc = await f.call('held-invoices/1/lines/4', 'PATCH', { unit_price: 42.75 }, f.sids.disc5);
  assert.strictEqual(okDisc.status, 200, JSON.stringify(okDisc.body));
  assert.strictEqual(okDisc.body.line.unit_price, 42.75);
}));

// ══════════════════════════════════════════════════════════════════
// h07 — extend / cancel / convert + فروع الموبايل
// ══════════════════════════════════════════════════════════════════
test('h07 — extend/cancel/convert: حد التمديد والانتهاء وصلاحية الإلغاء', () => run(async (f) => {
  const T0 = new Date(2026, 4, 10, 12, 0, 0).getTime();
  _setClock(() => T0);

  // فاتورة ديسكتوب: extend لا يغيّر شيئًا (expires_at NULL)
  await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1 }], client_request_id: 'd1' });
  const ext0 = await f.call('held-invoices/1/extend', 'POST', {}, f.sids.cashier);
  assert.strictEqual(ext0.status, 200);
  assert.deepStrictEqual(ext0.body, { ok: true, expires_at: null, extend_count: 0 });

  // convert يتطلب السحب
  const conv0 = await f.call('held-invoices/1/convert', 'POST', {}, f.sids.cashier);
  assert.strictEqual(conv0.status, 409);
  assert.strictEqual(conv0.body.error_code, 'held_not_claimed');
  await f.call('held-invoices/1/claim', 'POST', {}, f.sids.cashier);
  const conv = await f.call('held-invoices/1/convert', 'POST', {}, f.sids.cashier);
  assert.strictEqual(conv.status, 200);
  assert.deepStrictEqual(conv.body, { ok: true });
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) c FROM held_invoice_items WHERE held_invoice_id = 1 AND reserved = 1 AND dropped_at IS NULL").get().c, 0);
  const evNames = f.db.prepare('SELECT event FROM held_invoice_events WHERE held_invoice_id = 1 ORDER BY id').all().map((e) => e.event);
  assert.ok(evNames.includes('converted_to_cart'));

  // الإلغاء من كاشير آخر (المدير) مسموح؛ من كاشير ليس صاحبها وغير مدير مرفوض
  await f.call('held-invoices/1/cancel', 'POST', {}, f.sids.cashier);
  assert.strictEqual(f.db.prepare('SELECT status, cancel_source FROM held_invoices WHERE id = 1').get().status, 'cancelled');
  const cancelAgain = await f.call('held-invoices/1/cancel', 'POST', {});
  assert.strictEqual(cancelAgain.status, 409);
  assert.strictEqual(cancelAgain.body.error_code, 'already_final');
  assert.strictEqual(cancelAgain.body.error, 'الفاتورة اتقفلت خلاص');

  // فاتورة موبايل: لها expires_at وttl، وclaim من الديسكتوب ثم cancel من كاشير آخر (ليس مديرًا)
  const mobileSession = {
    isSystem: true, userId: 77,
    mobileRequest: { requested_by_role: 'owner', requested_by_user_id: 77, requested_by_name: 'موبايل', created_at: stamp(T0) },
  };
  const m = f.held.createHeld({ lines: [{ kind: 'device', item_id: 1, base_price: 11500 }], seller_employee_id: 1 }, mobileSession);
  assert.strictEqual(m.expires_at, stamp(T0 + 120 * 60000));
  assert.strictEqual(f.db.prepare('SELECT source FROM held_invoices WHERE id = ?').get(m.id).source, 'mobile');

  // extend: +60 دقيقة، ٣ مرات كحد أقصى ثم 409 extend_limit
  const e1 = await f.call(`held-invoices/${m.id}/extend`, 'POST', {});
  assert.strictEqual(e1.status, 200);
  assert.strictEqual(e1.body.expires_at, stamp(T0 + 180 * 60000));
  assert.strictEqual(e1.body.extend_count, 1);
  await f.call(`held-invoices/${m.id}/extend`, 'POST', {});
  await f.call(`held-invoices/${m.id}/extend`, 'POST', {});
  const e4 = await f.call(`held-invoices/${m.id}/extend`, 'POST', {});
  assert.strictEqual(e4.status, 409);
  assert.strictEqual(e4.body.error_code, 'extend_limit');
  assert.deepStrictEqual(e4.body.details, { max: 3 });

  // إلغاء فاتورة الموبايل من الديسكتوب يحتاج سببًا
  const noReason = await f.call(`held-invoices/${m.id}/cancel`, 'POST', {});
  assert.strictEqual(noReason.status, 400);
  assert.strictEqual(noReason.body.error, 'سبب الإلغاء مطلوب لفاتورة البائع');
  const withReason = await f.call(`held-invoices/${m.id}/cancel`, 'POST', { reason: 'الزبون مشي' });
  assert.strictEqual(withReason.status, 200);
  assert.strictEqual(withReason.body.status, 'cancelled');
  // الجهاز رجع للمخزون
  assert.deepStrictEqual({ ...f.db.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 1').get() }, { status: 'in_stock', held_invoice_id: null });
  // سجل الإلغاء يحمل معرّف فاتورة الموبايل (إلغاء #1 بكاشير بلا صفّ users يفشل صامتًا في FK السجل)
  const audit = f.db.prepare("SELECT details FROM audit_log WHERE action = 'HELD_INVOICE_CANCELLED'").all();
  assert.ok(audit.some((a) => JSON.parse(a.details).id === m.id), JSON.stringify(audit));
}));

// ══════════════════════════════════════════════════════════════════
// h08 — mark-paid-manually
// ══════════════════════════════════════════════════════════════════
test('h08 — mark-paid-manually: يتطلب السحب ورقم فاتورة بيع موجود ويغلق المعلّقة', () => run(async (f) => {
  await f.call('held-invoices', 'POST', { lines: [{ kind: 'device', item_id: 1 }, { kind: 'accessory', item_id: 1 }] });

  const notClaimed = await f.call('held-invoices/mark-paid-manually', 'POST', { id: 1, invoice_number: 'INV-MAN-1' });
  assert.strictEqual(notClaimed.status, 409);
  assert.strictEqual(notClaimed.body.error_code, 'held_not_claimed');

  await f.call('held-invoices/1/claim', 'POST', {}, f.sids.cashier);
  const empty = await f.call('held-invoices/mark-paid-manually', 'POST', { id: 1, invoice_number: '' }, f.sids.cashier);
  assert.strictEqual(empty.status, 400);
  assert.strictEqual(empty.body.error, 'رقم الفاتورة مطلوب');
  const wrong = await f.call('held-invoices/mark-paid-manually', 'POST', { id: 1, invoice_number: 'NOPE-1' }, f.sids.cashier);
  assert.strictEqual(wrong.status, 400);
  assert.strictEqual(wrong.body.error, 'رقم الفاتورة ده مش موجود في المبيعات');

  const ok = await f.call('held-invoices/mark-paid-manually', 'POST', { id: 1, invoice_number: 'INV-MAN-1' }, f.sids.cashier);
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.deepStrictEqual(ok.body, { ok: true });
  const h = f.db.prepare('SELECT status, invoice_number, result_ref FROM held_invoices WHERE id = 1').get();
  assert.strictEqual(h.status, 'completed');
  assert.strictEqual(h.invoice_number, 'INV-MAN-1');
  assert.strictEqual(h.result_ref, '{"manual":true}');
  assert.deepStrictEqual({ ...f.db.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 1').get() }, { status: 'in_stock', held_invoice_id: null });
  const ev = f.db.prepare("SELECT event, details FROM held_invoice_events WHERE held_invoice_id = 1 ORDER BY id DESC LIMIT 1").get();
  assert.strictEqual(ev.event, 'completed');
  assert.deepStrictEqual(JSON.parse(ev.details), { invoice_number: 'INV-MAN-1', manual: true });

  // بعد الإغلاق: أي محاولة ثانية ترفض
  const twice = await f.call('held-invoices/mark-paid-manually', 'POST', { id: 1, invoice_number: 'INV-MAN-1' }, f.sids.cashier);
  assert.strictEqual(twice.status, 409);
  assert.strictEqual(twice.body.error_code, 'held_not_claimed');
}));

// ══════════════════════════════════════════════════════════════════
// h09 — legacy-import
// ══════════════════════════════════════════════════════════════════
test('h09 — legacy-import: يستورد الصالح ويسقط غير المتاح ويحترم التكرار', () => run(async (f) => {
  const payload = {
    invoices: [
      { id: 'L1', lines: [{ kind: 'accessory', item_id: 1, qty: 1, price_mode: 'retail' }], customerName: 'عميل قديم', customerPhone: '01099999999', paymentMethods: ['cash'] },
      { id: 'L2', lines: [{ kind: 'device', item_id: 3 }, { kind: 'accessory', item_id: 1, qty: 2, price_mode: 'retail' }] },
      { id: 'L3', cart: [{ type: 'accessory', accessory_id: 2, quantity: 1, price: 80, isWholesale: false }] },
      { id: 'L1', lines: [{ kind: 'accessory', item_id: 1, qty: 1, price_mode: 'retail' }] },
    ],
  };
  const r = await f.call('held-invoices/legacy-import', 'POST', payload);
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(r.body.ok, true);
  assert.strictEqual(r.body.imported, 3);
  assert.strictEqual(r.body.results.length, 4);
  assert.deepStrictEqual(r.body.results.map((x) => [x.legacy_id, x.duplicate]), [['L1', false], ['L2', false], ['L3', false], ['L1', true]]);
  assert.strictEqual(r.body.results[3].id, r.body.results[0].id);
  // السطر المرفوض في L2: الجهاز المبيع
  assert.strictEqual(r.body.dropped_lines.length, 1);
  assert.strictEqual(r.body.dropped_lines[0].kind, 'device');
  assert.strictEqual(r.body.dropped_lines[0].item_id, 3);
  assert.strictEqual(r.body.dropped_lines[0].reason, 'legacy_unavailable');
  assert.strictEqual(r.body.dropped_lines[0].number, r.body.results[1].number);

  const rows = f.db.prepare('SELECT id, source, client_request_id, customer_name, customer_phone, suggested_payment FROM held_invoices ORDER BY id').all();
  assert.strictEqual(rows.length, 3);
  assert.ok(rows.every((x) => x.source === 'desktop_legacy'));
  assert.strictEqual(rows[0].client_request_id, 'legacy:1:L1');
  assert.strictEqual(rows[0].customer_name, 'عميل قديم');
  assert.strictEqual(rows[0].suggested_payment, '["cash"]');
  // L2: السطر المرفوض محفوظ بلا حجز، والسطر الصالح محجوز
  const l2 = rows[1].id;
  const items = f.db.prepare('SELECT kind, item_id, reserved, dropped_reason FROM held_invoice_items WHERE held_invoice_id = ? ORDER BY line_no').all(l2);
  assert.deepStrictEqual(items.map((x) => [x.kind, x.item_id, x.reserved, x.dropped_reason]), [['device', 3, 0, 'legacy_unavailable'], ['accessory', 1, 1, null]]);
  assert.strictEqual(f.db.prepare("SELECT COUNT(*) c FROM held_invoice_events WHERE event = 'legacy_imported'").get().c, 3);
  // L3 جاء من cart فتحوّل لسطر
  const l3line = f.db.prepare('SELECT kind, item_id, qty, unit_price FROM held_invoice_items WHERE held_invoice_id = ?').get(rows[2].id);
  assert.deepStrictEqual({ ...l3line }, { kind: 'accessory', item_id: 2, qty: 1, unit_price: 80 });

  // استيراد مرة ثانية: الكل مكرر
  const r2 = await f.call('held-invoices/legacy-import', 'POST', payload);
  assert.strictEqual(r2.status, 200);
  assert.strictEqual(r2.body.imported, 0);
  assert.ok(r2.body.results.every((x) => x.duplicate === true));
  assert.strictEqual(f.db.prepare('SELECT COUNT(*) c FROM held_invoices').get().c, 3);
}));

// ══════════════════════════════════════════════════════════════════
// h10 — prepareCheckout / checkoutDeviceOk / completeHeld
// ══════════════════════════════════════════════════════════════════
test('h10 — prepareCheckout/completeHeld: مطابقة السلة والإتمام والاستدعاء المكرر', () => run(async (f) => {
  await f.call('held-invoices', 'POST', {
    lines: [{ kind: 'device', item_id: 1 }, { kind: 'accessory', item_id: 1, qty: 2, discount: 5 }],
    seller_employee_id: 1,
  });
  const ownerSession = { userId: 1, role: 'admin', username: 'owner', displayName: 'owner', permissions: {} };

  // غير مسحوبة → response 409
  const notClaimed = f.held.prepareCheckout({ held_invoice_id: 1, items: [] }, ownerSession);
  assert.strictEqual(notClaimed.response.status, 409);
  assert.strictEqual(notClaimed.response.body.error_code, 'held_not_claimed');

  await f.call('held-invoices/1/claim', 'POST', {});
  // سلة ناقصة → held_items_mismatch مع diff
  const diff = f.held.prepareCheckout({ held_invoice_id: 1, items: [{ kind: 'device', id: 1, price: 11500, discount: 0, vat_amount: 0 }] }, ownerSession);
  assert.strictEqual(diff.response.status, 409);
  assert.strictEqual(diff.response.body.error_code, 'held_items_mismatch');
  assert.deepStrictEqual(diff.response.body.details.diff, [{ item: 'accessory:1', held: 2, cart: 0 }]);

  // سلة مطابقة في الأصناف لكن الإجمالي مختلف
  const badNet = f.held.prepareCheckout({
    held_invoice_id: 1,
    items: [
      { kind: 'device', id: 1, price: 11500, discount: 0, vat_amount: 0 },
      { kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 40, discount: 0, total_price: 80, extra_fees: 0, vat_amount: 0 },
    ],
  }, ownerSession);
  assert.strictEqual(badNet.response.status, 409);
  assert.deepStrictEqual(badNet.response.body.details, { held_net: 11575, cart_net: 11580 });

  // سلة مطابقة
  const p = { held_invoice_id: 1, items: [
    { kind: 'device', id: 1, price: 11500, discount: 0, vat_amount: 0 },
    { kind: 'accessory', accessory_id: 1, quantity: 2, unit_price: 40, discount: 5, total_price: 75, extra_fees: 0, vat_amount: 0 },
  ] };
  const ok = f.held.prepareCheckout(p, ownerSession);
  assert.ok(ok.held, JSON.stringify(ok.response));
  assert.strictEqual(ok.held.id, 1);
  assert.strictEqual(p.seller_employee_id, 1, 'يفرض بائع الفاتورة');

  // checkoutDeviceOk
  const dev1 = f.db.prepare('SELECT * FROM devices WHERE id = 1').get();
  assert.strictEqual(f.held.checkoutDeviceOk(dev1, ok.held), true, 'محجوز للفاتورة دي');
  assert.strictEqual(f.held.checkoutDeviceOk(dev1, { id: 2 }), false, 'محجوز لغيرها');
  assert.strictEqual(f.held.checkoutDeviceOk({ status: 'in_stock' }, null), true);
  assert.strictEqual(f.held.checkoutDeviceOk({ status: 'sold' }, ok.held), false);

  // الإتمام
  f.held.completeHeld(ok.held, { invoiceNumber: 'SAL-9', saleIds: [10, 11], session: ownerSession });
  const h = f.db.prepare('SELECT status, invoice_number, result_ref, completed_at FROM held_invoices WHERE id = 1').get();
  assert.strictEqual(h.status, 'completed');
  assert.strictEqual(h.invoice_number, 'SAL-9');
  assert.deepStrictEqual(JSON.parse(h.result_ref), { sale_ids: [10, 11] });
  assert.ok(h.completed_at);
  assert.deepStrictEqual({ ...f.db.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 1').get() }, { status: 'in_stock', held_invoice_id: null });
  const ev = f.db.prepare("SELECT event, details FROM held_invoice_events WHERE held_invoice_id = 1 ORDER BY id DESC LIMIT 1").get();
  assert.strictEqual(ev.event, 'completed');
  assert.deepStrictEqual(JSON.parse(ev.details), { invoice_number: 'SAL-9', sale_ids: [10, 11] });

  // استدعاء ثانٍ: duplicate
  const dup = f.held.prepareCheckout({ held_invoice_id: 1, items: [] }, ownerSession);
  assert.strictEqual(dup.response.status, 200);
  assert.deepStrictEqual(dup.response.body, { ok: true, duplicate: true, held_invoice_id: 1, invoice_number: 'SAL-9', sale_ids: [10, 11], count: 2 });

  // إتمام ثانٍ على حالة مغلقة → held_not_claimed
  assert.throws(() => f.held.completeHeld({ id: 1 }, { invoiceNumber: 'SAL-10', saleIds: [12], session: ownerSession }),
    (e) => e instanceof HeldError && e.code === 'held_not_claimed');
}));

// ══════════════════════════════════════════════════════════════════
// h11 — الصيانة: lease الـclaim، التحذير، الانتهاء، استرجاع الحجوزات
// ══════════════════════════════════════════════════════════════════
test('h11 — الصيانة: lease/تحذير/انتهاء/استرجاع حجوزات اليتامى', () => run(async (f) => {
  const T0 = new Date(2026, 5, 1, 10, 0, 0).getTime();
  let now = T0;
  _setClock(() => now);

  const mobileSession = {
    isSystem: true, userId: 77,
    mobileRequest: { requested_by_role: 'owner', requested_by_user_id: 77, requested_by_name: 'موبايل', created_at: stamp(T0) },
  };
  const m = f.held.createHeld({ lines: [{ kind: 'device', item_id: 1, base_price: 11500 }, { kind: 'accessory', item_id: 1, qty: 1, base_price: 40 }], seller_employee_id: 1 }, mobileSession);
  const ownerSession = { userId: 1, role: 'admin', username: 'owner', displayName: 'owner', permissions: {} };

  // تحذير قبل الانتهاء بـ15 دقيقة
  now = T0 + 100 * 60000; // متبقٍ 20 دقيقة → لا تحذير
  assert.deepStrictEqual(f.held.warnDue(), []);
  now = T0 + 110 * 60000; // متبقٍ 10 دقائق → تحذير مرة واحدة
  const warned = f.held.warnDue();
  assert.strictEqual(warned.length, 1);
  assert.strictEqual(warned[0].id, m.id);
  assert.deepStrictEqual(f.held.warnDue(), []);
  assert.ok(f.db.prepare('SELECT expiry_warned_at FROM held_invoices WHERE id = ?').get(m.id).expiry_warned_at);

  // سحب من الديسكتوب ثم انتهاء الـlease (20 دقيقة) → يرجع open + مهلة 15 دقيقة
  f.held.claimHeld(m.id, ownerSession);
  now = T0 + 131 * 60000; // lease انتهى (10:00 + 20 = 10:20) والانتهاء الأصلي 12:00 لم يحن
  const released = f.held.releaseStaleClaims();
  assert.deepStrictEqual(released, [m.id]);
  let h = f.db.prepare('SELECT status, claimed_by_user_id, expires_at FROM held_invoices WHERE id = ?').get(m.id);
  assert.strictEqual(h.status, 'open');
  assert.strictEqual(h.claimed_by_user_id, null);
  assert.strictEqual(h.expires_at, stamp(now + 15 * 60000), 'auto_grace 15 دقيقة');
  assert.ok(f.db.prepare("SELECT 1 FROM held_invoice_events WHERE held_invoice_id = ? AND event = 'unclaimed'").get(m.id));
  assert.ok(f.db.prepare("SELECT 1 FROM held_invoice_events WHERE held_invoice_id = ? AND event = 'auto_grace'").get(m.id));

  // بعد الانتهاء: expireDue يغيّر الحالة ويفكّ حجز الجهاز
  now = T0 + 147 * 60000; // بعد المهلة
  const expired = f.held.expireDue();
  assert.deepStrictEqual(expired.map((x) => x.id), [m.id]);
  h = f.db.prepare('SELECT status, expired_at FROM held_invoices WHERE id = ?').get(m.id);
  assert.strictEqual(h.status, 'expired');
  assert.ok(h.expired_at);
  assert.deepStrictEqual({ ...f.db.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 1').get() }, { status: 'in_stock', held_invoice_id: null });
  const ev = f.db.prepare("SELECT details FROM held_invoice_events WHERE held_invoice_id = ? AND event = 'expired'").get(m.id);
  assert.deepStrictEqual(JSON.parse(ev.details), { released_devices: 1 });

  // استرجاع حجوزات اليتامى: جهاز reserved لفاتورة ملغاة → in_stock
  f.db.prepare("UPDATE devices SET status = 'reserved', held_invoice_id = ? WHERE id = 2").run(m.id);
  const fixed = f.held.recoverHeldReservations();
  assert.strictEqual(fixed, 1);
  assert.deepStrictEqual({ ...f.db.prepare('SELECT status, held_invoice_id FROM devices WHERE id = 2').get() }, { status: 'in_stock', held_invoice_id: null });
}));

// ══════════════════════════════════════════════════════════════════
// h12 — حارس الخصم مباشرة (db/discount-guard.js)
// ══════════════════════════════════════════════════════════════════
test('h12 — assertLineWithinLimits: المدير بلا حد، والسعر الأساسي، وتعديل السعر، وحد الخصم', () => {
  const admin = { role: 'admin', permissions: { capabilities: {} } };
  assert.deepStrictEqual(assertLineWithinLimits(admin, { basePrice: 100, finalPrice: 1, priceKind: 'retail' }, { retail: 100 }), { ok: true, discountPercent: 0, admin: true });

  const cashier = { role: 'cashier', permissions: { capabilities: { canEditPrices: true, maxDiscountPercent: 0 } } };
  // بلا حد خصم (0 = بلا حد)
  assert.strictEqual(assertLineWithinLimits(cashier, { basePrice: 100, finalPrice: 10, priceKind: 'retail' }, { retail: 100 }).discountPercent, 90);
  // نوع سعر غير معروف
  assert.throws(() => assertLineWithinLimits(cashier, { basePrice: 100, finalPrice: 100, priceKind: 'vip' }, { retail: 100 }),
    (e) => e instanceof PermissionError && e.code === 'price_mismatch' && e.message === 'نوع السعر لازم قطاعي أو جملة');
  // سعر أساسي مختلف عن المسجّل
  assert.throws(() => assertLineWithinLimits(cashier, { basePrice: 90, finalPrice: 90, priceKind: 'retail' }, { retail: 100 }),
    (e) => e instanceof PermissionError && e.code === 'price_mismatch' && e.message === 'السعر الأساسي مختلف عن السعر المسجّل');
  // قيم غير صالحة
  assert.throws(() => assertLineWithinLimits(cashier, { basePrice: NaN, finalPrice: 10, priceKind: 'retail' }, { retail: 100 }),
    (e) => e.code === 'price_mismatch' && e.message === 'سعر السطر مش رقم صالح');
  // تسامح قرش واحد
  assert.ok(assertLineWithinLimits(cashier, { basePrice: 100.01, finalPrice: 100, priceKind: 'retail' }, { retail: 100 }));

  // canEditPrices=false: رفع السعر مرفوض، والخصم المعلن يجب أن يطابق الفرق
  const locked = { role: 'cashier', permissions: { capabilities: { canEditPrices: false, maxDiscountPercent: 0 } } };
  assert.throws(() => assertLineWithinLimits(locked, { basePrice: 100, finalPrice: 110, priceKind: 'retail' }, { retail: 100 }),
    (e) => e.code === 'price_edit_denied' && e.message === 'مش مسموح تعديل السعر');
  assert.throws(() => assertLineWithinLimits(locked, { basePrice: 100, finalPrice: 90, priceKind: 'retail', discount: 5 }, { retail: 100 }),
    (e) => e.code === 'price_edit_denied' && e.message === 'السعر النهائي مش مطابق للسعر بعد الخصم');
  assert.ok(assertLineWithinLimits(locked, { basePrice: 100, finalPrice: 90, priceKind: 'retail', discount: 10 }, { retail: 100 }));

  // حد الخصم: 5%
  const disc5 = { role: 'cashier', permissions: { capabilities: { canEditPrices: true, maxDiscountPercent: 5 } } };
  assert.ok(assertLineWithinLimits(disc5, { basePrice: 100, finalPrice: 95, priceKind: 'retail' }, { retail: 100 }));
  assert.throws(() => assertLineWithinLimits(disc5, { basePrice: 100, finalPrice: 94.98, priceKind: 'retail' }, { retail: 100 }),
    (e) => e.code === 'discount_over_limit' && e.details.maxPercent === 5 && e.details.discountPercent === 5.02 && e.details.minPrice === 95);

  // جلسة منتحَلة لبائع: الحد الافتراضي 5% حتى لو maxDiscountPercent=0، وcanEditPrices يحتاج true صريحًا
  const imp = { role: 'cashier', impersonated: true, mobileRequest: { requested_by_role: 'salesperson' },
    permissions: { capabilities: { canEditPrices: false, maxDiscountPercent: 0 } } };
  assert.throws(() => assertLineWithinLimits(imp, { basePrice: 100, finalPrice: 90, priceKind: 'retail' }, { retail: 100 }),
    (e) => e.code === 'discount_over_limit' && e.details.maxPercent === 5);
  assert.throws(() => assertLineWithinLimits(imp, { basePrice: 100, finalPrice: 101, priceKind: 'retail' }, { retail: 100 }),
    (e) => e.code === 'price_edit_denied');
  const impTrue = { role: 'cashier', impersonated: true, mobileRequest: { requested_by_role: 'salesperson' },
    permissions: { capabilities: { canEditPrices: true, maxDiscountPercent: 0 } } };
  assert.strictEqual(assertLineWithinLimits(impTrue, { basePrice: 100, finalPrice: 96, priceKind: 'retail' }, { retail: 100 }).discountPercent, 4);
  // حتى المدير لو جلسة منتحَلة لا يُعفى
  const impAdmin = { role: 'admin', impersonated: true, mobileRequest: { requested_by_role: 'salesperson' }, permissions: { capabilities: {} } };
  assert.throws(() => assertLineWithinLimits(impAdmin, { basePrice: 100, finalPrice: 50, priceKind: 'retail' }, { retail: 100 }),
    (e) => e.code === 'discount_over_limit');
  assert.strictEqual(EPS, 0.01);
});

// ══════════════════════════════════════════════════════════════════
// h13 — البوابة: الصلاحيات وأشكال الردود
// ══════════════════════════════════════════════════════════════════
test('h13 — البوابة: صلاحيات sales/settings وأشكال الردود', () => run(async (f) => {
  // دور بلا sales → 403 على القائمة والإنشاء
  const noList = await f.call('held-invoices', 'GET', null, f.sids.nosales);
  assert.strictEqual(noList.status, 403);
  assert.ok(noList.body.error.includes('sales'), noList.body.error);
  const noCreate = await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1 }] }, f.sids.nosales);
  assert.strictEqual(noCreate.status, 403);

  // الكاشير: sales read/write → القائمة والإنشاء 200
  const cashList = await f.call('held-invoices', 'GET', null, f.sids.cashier);
  assert.strictEqual(cashList.status, 200);
  const cashCreate = await f.call('held-invoices', 'POST', { lines: [{ kind: 'accessory', item_id: 1 }] }, f.sids.cashier);
  assert.strictEqual(cashCreate.status, 200, JSON.stringify(cashCreate.body));
  assert.strictEqual(cashCreate.body.number, 'H-0001');

  // أشكال الأخطاء: HeldError {error, error_code, details?}
  const e404 = await f.call('held-invoices/999', 'GET', null, f.sids.cashier);
  assert.strictEqual(e404.status, 404);
  assert.deepStrictEqual(Object.keys(e404.body).sort(), ['error', 'error_code']);
  assert.deepStrictEqual(e404.body, { error: 'الفاتورة مش موجودة', error_code: 'not_found' });

  const e409 = await f.call('held-invoices/1/cancel', 'POST', {}, f.sids.cashier);
  assert.strictEqual(e409.status, 200);
  const e409b = await f.call('held-invoices/1/cancel', 'POST', {}, f.sids.cashier);
  assert.strictEqual(e409b.status, 409);
  assert.deepStrictEqual(e409b.body, { error: 'الفاتورة اتقفلت خلاص', error_code: 'already_final', details: { status: 'cancelled' } });

  // مسار غير معروف تحت held-invoices → 404 Route not found (4.3.1 parity:
  // implemented families fall through, no 501 NOT_IMPLEMENTED)
  const unk = await f.call('held-invoices/1/unknown-action', 'POST', {});
  assert.strictEqual(unk.status, 404);
  assert.deepStrictEqual(unk.body, { error: 'Route not found: held-invoices/1/unknown-action' });
}));
