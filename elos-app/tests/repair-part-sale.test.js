'use strict';

/**
 * 🛒 بيع قطعة غيار من نقطة البيع — `POST repair-part-sale` (db.js:27525-27813):
 *   · البوابة: صلاحية repairs كتابة (كما يحلّها الأصل لـ«repair-parts») + 501 لغير POST
 *   · التحقق: البائع (resolvePosSeller) · العميل/المورد · المورد الخام 404 ·
 *     القطعة والكمية · المحجوز للتذاكر · المحجوز للفواتير المعلّقة (مغلّف) ·
 *     سياسة البيع بالخسارة · سلوك `quantity || 1` الحرفي
 *   · البيعة الكاملة: الضريبة (vatConfig) + تقسيم المحافظ مع تجاهل trade_in +
 *     البائع المختوم + العمولة (sale_id = movement_id) + الولاء + ملاحظة الفاتورة
 *   · idempotency برقم الفاتورة
 *   · البيع للمورد: قيد آجل واحد على دفتر المورد (supplierSaleLedger) ثم
 *     المدفوع بالكامل بلا قيد
 *   · الجملة (بلا ولاء) + الدفع الافتراضي = الإجمالي + المسار المفرد (trade_in → cash)
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { HeldInvoicesBackend } = require('../src/backend/held-invoices');
const { RepairBackend } = require('../src/backend/repairs');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fresh() {
  const dir = tempDir('elos-rps-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  const setS = d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, ?, ?, 'general')");
  setS.run('currency', 'EGP');
  setS.run('decimal_places', '2');
  setS.run('vatEnabled', 'true');
  setS.run('vatRate', '14');
  setS.run('loyaltyEnabled', 'true');

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 1 });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  d.prepare('INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)')
    .run('repairsro', JSON.stringify({ homePage: 'index.html', pages: ['index.html'], resources: { repairs: { read: true, write: false } }, capabilities: {} }));
  auth.createUser({ username: 'repairsro', password: 'pass-1234', role: 'repairsro', branchId: 1 });

  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (1, 'سارة', 'بائعة', 6000, '2025-01-01', 'active', 1, 10)").run();
  d.prepare("INSERT INTO employees (id, name, job_title, salary, hire_date, status, branch_id, sales_commission_pct) VALUES (2, 'موظف قديم', 'بائع', 5000, '2024-01-01', 'inactive', 1, 10)").run();

  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'حساب بنكي', 'bank', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (14, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  d.prepare("INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id) VALUES (1, 'شاشة', 300, 6, 600, 550, 1)").run();
  d.prepare("INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id) VALUES (2, 'بطارية', 100, 2, 250, 220, 1)").run();
  d.prepare("INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id) VALUES (3, 'شاحن قديم', 100, 1, 150, 140, 1)").run();
  d.prepare("INSERT INTO repair_parts (id, name, unit_cost, qty, sell_price, wholesale_price, branch_id) VALUES (4, 'كيبل', 50, 10, 120, 110, 1)").run();
  d.prepare("INSERT INTO repair_tickets (id, ticket_no, customer_name, issue_description, status, branch_id) VALUES (1, 'T-1', 'عميل صيانة', 'شاشة', 'received', 1)").run();
  d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, status, branch_id) VALUES (1, 2, 1, 100, 'reserved', 1)").run();

  d.prepare("INSERT INTO clients (id, name, phone, credit_limit, visit_count, branch_id) VALUES (1, 'أحمد العميل', '01012345678', 0, 0, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (1, 'مورد القطع', '01000000000', 5000, 1, 1)").run();
  d.prepare("INSERT INTO suppliers (id, name, phone, balance, is_active, branch_id) VALUES (2, 'مورد موقوف', '01000000001', 100, 0, 1)").run();

  d.prepare(`INSERT INTO held_invoices (id, branch_id, kind, number, status, source, subtotal, total, qr_token, expires_at, created_at, updated_at)
    VALUES (600, 1, 'sale', 'H-6000', 'open', 'desktop', 150, 150, 'QRHELD600', '2027-01-01 00:00:00', '2026-06-01 10:00:00', '2026-06-01 10:00:00')`).run();
  d.prepare(`INSERT INTO held_invoice_items (held_invoice_id, line_no, kind, item_id, label, qty, base_price, unit_price, discount, reserved)
    VALUES (600, 1, 'repair_part', 3, 'شاحن قديم', 1, 150, 150, 0, 1)`).run();

  const held = new HeldInvoicesBackend({ db: app, views });
  const repairs = new RepairBackend({ db: app, views, held });
  const ctx = { app, slice, views, auth, held, repairs };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sids = {
    owner: auth.login({ username: 'owner', password: 'owner-1234' }).sessionId,
    cashier: auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId,
    repairsro: auth.login({ username: 'repairsro', password: 'pass-1234' }).sessionId,
  };

  const call = async (route, method = 'POST', body = null, as = sids.owner) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', as]]),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_e) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed, text };
  };

  const count = (sql, ...p) => Number(d.prepare(sql).get(...p).n || 0);

  return { dir, app, db: d, held, repairs, call, sids, count, close: () => { app.close(); cleanup(dir); } };
}

async function run(fn) {
  const f = fresh();
  try { await fn(f); } finally { f.close(); }
}

const fullPayload = () => ({
  part_id: 1, quantity: 2, unit_price: 600, total_price: 1200, discount: 50, extra_fees: 20,
  paid_amount: 1000, payment_method: 'mixed',
  payment_methods: [
    { method: 'cash', amount: 500 },
    { method: 'mobile_wallet', amount: 300, wallet_id: 12 },
    { method: 'trade_in', amount: 200 },
  ],
  vat_amount: 144.91,
  client_id: 1, client_name: 'أحمد <b>العميل</b>', client_phone: '01012345678',
  seller_employee_id: 1,
  invoice_number: 'RP-1', invoice_note: 'شكراً <script>x</script> على الشراء',
  notes: 'ملاحظة البيع', is_wholesale: false,
});

test('r01 البوابة + التحقق + الأخطاء الخام والمغلّفة + سياسة الخسارة + سلوك quantity || 1', async () => {
  await run(async (f) => {
    const d = f.db;
    // صلاحية repairs كتابة مطلوبة (الأصل يستدعي requirePermission(..., 'repair-parts', 'POST')
    // و«repair-parts» يحلّ إلى مورد repairs)
    const r403 = await f.call('repair-part-sale', 'POST', {}, f.sids.repairsro);
    assert.strictEqual(r403.status, 403);
    assert.ok(r403.body.error);
    assert.strictEqual(r403.body.error_code, undefined);
    // GET غير مسجَّل
    const r501 = await f.call('repair-part-sale', 'GET', null);
    assert.strictEqual(r501.status, 501);
    assert.strictEqual(r501.body.code, 'NOT_IMPLEMENTED');
    assert.strictEqual(r501.body.route, 'repair-part-sale');

    const expect = async (body, status, msg, opts = {}) => {
      const r = await f.call('repair-part-sale', 'POST', body, opts.as);
      assert.strictEqual(r.status, status, JSON.stringify(r.body));
      if (opts.raw) assert.deepStrictEqual(r.body, { __raw: msg });
      else assert.deepStrictEqual(r.body, { error: msg });
      return r;
    };

    await expect({ part_id: 1, quantity: 1, unit_price: 600, seller_employee_id: 0 }, 400, 'البائع غير صحيح');
    await expect({ part_id: 1, quantity: 1, unit_price: 600, seller_employee_id: 'abc' }, 400, 'البائع غير صحيح');
    await expect({ part_id: 1, quantity: 1, unit_price: 600, seller_employee_id: 2 }, 400, 'البائع ده مش موظف نشط');
    await expect({ part_id: 1, quantity: 1, unit_price: 600, client_id: 1, supplier_id: 1 }, 400, 'لا يمكن اختيار عميل ومورد لنفس الفاتورة');
    await expect({ part_id: 1, quantity: 1, unit_price: 600, supplier_id: 99 }, 404, 'المورد غير موجود أو غير نشط', { raw: true });
    await expect({ part_id: 1, quantity: 1, unit_price: 600, supplier_id: 2 }, 404, 'المورد غير موجود أو غير نشط', { raw: true });
    await expect({ quantity: 1, unit_price: 600 }, 400, 'معرف قطعة الغيار مطلوب');
    await expect({ part_id: 99, quantity: 1, unit_price: 600 }, 404, 'قطعة الغيار غير موجودة');
    await expect({ part_id: 1, quantity: 7, unit_price: 600 }, 400, 'الكمية المتاحة (6) أقل من المطلوبة (7)');
    await expect({ part_id: 2, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }, 400,
      'الكمية المتاحة للبيع غير كافية — المخزون 2 منه 1 محجوز لتذاكر صيانة (المتاح للبيع 1)');
    // المحجوز لفاتورة معلّقة: الحارس داخل المعاملة → رسالة الأصل المغلّفة
    await expect({ part_id: 3, quantity: 1, unit_price: 150, total_price: 150, paid_amount: 150 }, 400,
      'فشل بيع قطعة الغيار: الكمية المتاحة من "شاحن قديم" غير كافية — المخزون 1 منه 1 محجوز لفواتير معلّقة (المتاح 0)');

    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'lossSalePolicy', 'block', 'general')").run();
    await expect({ part_id: 1, quantity: 1, unit_price: 100, total_price: 100, paid_amount: 100 }, 400,
      'البيع بالخسارة غير مسموح — "شاشة" سعره أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)');
    d.prepare("DELETE FROM settings WHERE key = 'lossSalePolicy'").run();

    // سلوك الأصل الحرفي: quantity = 0 كاذبة → quantity || 1 = 1 (بيعة ناجحة)
    const q = await f.call('repair-part-sale', 'POST', { part_id: 1, quantity: 0, unit_price: 600 });
    assert.strictEqual(q.status, 200, JSON.stringify(q.body));
    assert.strictEqual(q.body.quantity, 1);
    assert.strictEqual(q.body.total_price, 600);
    assert.strictEqual(q.body.paid_amount, 600);
    assert.strictEqual(q.body.remaining, 0);
    assert.strictEqual(q.body.profit, 300);
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 5);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM repair_parts_pos_sales'), 1);
  });
});

test('r02 البيعة الكاملة: الضريبة + تقسيم المحافظ (تجاهل trade_in) + البائع + العمولة + الولاء + الملاحظة', async () => {
  await run(async (f) => {
    const d = f.db;
    const r = await f.call('repair-part-sale', 'POST', fullPayload());
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(r.body, {
      ok: true, sale_id: 1, part_name: 'شاشة', quantity: 2, total_price: 1200,
      paid_amount: 1000, remaining: 200, profit: 1200 - 144.91 - 600,
    });

    const ps = d.prepare('SELECT * FROM repair_parts_pos_sales WHERE id = 1').get();
    assert.strictEqual(ps.part_id, 1);
    assert.strictEqual(ps.movement_id, 1);
    assert.strictEqual(ps.quantity, 2);
    assert.strictEqual(ps.quantity_before, 6);
    assert.strictEqual(ps.quantity_after, 4);
    assert.strictEqual(ps.unit_price, 600);
    assert.strictEqual(ps.total_price, 1200);
    assert.strictEqual(ps.paid_amount, 1000);
    assert.strictEqual(ps.cost_price, 300);
    assert.strictEqual(ps.profit, 1200 - 144.91 - 600);
    assert.strictEqual(ps.discount, 50);
    assert.strictEqual(ps.extra_fees, 20);
    assert.strictEqual(ps.vat_amount, 144.91);
    assert.strictEqual(ps.vat_rate, 14);
    assert.strictEqual(ps.client_id, 1);
    assert.strictEqual(ps.buyer_supplier_id, null);
    assert.strictEqual(ps.client_name, 'أحمد <b>العميل</b>');
    assert.strictEqual(ps.client_phone, '01012345678');
    assert.strictEqual(ps.payment_method, 'mixed');
    assert.deepStrictEqual(JSON.parse(ps.payment_methods), [
      { method: 'cash', amount: 500 },
      { method: 'mobile_wallet', amount: 300, wallet_id: 12 },
      { method: 'trade_in', amount: 200 },
    ]);
    assert.strictEqual(ps.notes, 'ملاحظة البيع');
    assert.strictEqual(ps.invoice_number, 'RP-1');
    assert.strictEqual(ps.user_id, 1);
    assert.strictEqual(ps.username, 'owner');
    assert.strictEqual(ps.is_wholesale, 0);
    assert.strictEqual(ps.branch_id, 1);
    assert.strictEqual(ps.seller_employee_id, 1);
    assert.strictEqual(ps.seller_employee_name, 'سارة');

    const mv = d.prepare('SELECT * FROM repair_parts_movements WHERE id = 1').get();
    assert.strictEqual(mv.part_id, 1);
    assert.strictEqual(mv.type, 'pos_sale');
    assert.strictEqual(mv.qty, -2);
    assert.strictEqual(mv.unit_cost, 600);
    assert.strictEqual(mv.note, 'بيع POS - الفاتورة: RP-1 - العميل: أحمد <b>العميل</b> - هاتف: 01012345678');
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 4);

    // الدرج: 500 كاش + 300 محفظة (trade_in لا يُقيَّد)
    const led = d.prepare('SELECT kind, amount, ref, note, wallet_type, wallet_id, user_id, username, branch_id FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(led.map((x) => ({ ...x })), [
      { kind: 'in', amount: 500, ref: 'repair_part_sale_1', note: 'بيع قطعة غيار: شاشة - 2 قطعة (cash)', wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'owner', branch_id: 1 },
      { kind: 'in', amount: 300, ref: 'repair_part_sale_1', note: 'بيع قطعة غيار: شاشة - 2 قطعة (mobile_wallet)', wallet_type: 'mobile_wallet', wallet_id: 12, user_id: 1, username: 'owner', branch_id: 1 },
    ]);

    // العمولة: sale_id = movement_id، والأساس 455.09 × 10% = 45.51
    const comm = d.prepare('SELECT employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, status FROM sales_commissions ORDER BY id').all();
    assert.deepStrictEqual(comm.map((x) => ({ ...x })), [
      { employee_id: 1, employee_name: 'سارة', user_id: 1, invoice_number: 'RP-1', sale_type: 'repair_part', sale_id: 1, profit_base: 455.09, commission_pct: 10, commission_amount: 45.51, entry_type: 'commission', status: 'pending' },
    ]);

    // الولاء: 1000/50 = 20 نقطة، والمرجع صف repair_parts_pos_sales
    const loy = d.prepare('SELECT client_id, kind, points, ref_type, ref_id, amount_egp, rate_used, user_id, username FROM loyalty_transactions ORDER BY id').all();
    assert.deepStrictEqual(loy.map((x) => ({ ...x })), [
      { client_id: 1, kind: 'earn', points: 20, ref_type: 'repair_part_sale', ref_id: '1', amount_egp: 1000, rate_used: 50, user_id: 1, username: 'owner' },
    ]);

    // ملاحظة الفاتورة منقّاة (script محذوف) — ولا تحديث لزيارة العميل في هذا المسار
    const note = d.prepare("SELECT note FROM invoice_notes WHERE invoice_number = 'RP-1'").get();
    assert.strictEqual(note.note, 'شكراً  على الشراء');
    assert.strictEqual(d.prepare('SELECT visit_count FROM clients WHERE id = 1').get().visit_count, 0);
  });
});

test('r03 idempotency برقم الفاتورة: نفس الرد بلا أي صف جديد', async () => {
  await run(async (f) => {
    const d = f.db;
    const first = await f.call('repair-part-sale', 'POST', fullPayload());
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    const again = await f.call('repair-part-sale', 'POST', fullPayload());
    assert.strictEqual(again.status, 200, JSON.stringify(again.body));
    assert.deepStrictEqual(again.body, {
      ok: true, duplicate: true, sale_id: 1, quantity: 2, total_price: 1200,
      paid_amount: 1000, remaining: 200, profit: 1200 - 144.91 - 600,
      message: 'تم تسجيل هذا البيع مسبقاً',
    });
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM repair_parts_pos_sales'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM repair_parts_movements'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM cash_ledger'), 2);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales_commissions'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM loyalty_transactions'), 1);
    assert.strictEqual(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 4);
  });
});

test('r04 البيع للمورد: آجل جزئي على دفتر المورد ثم مدفوع بالكامل بلا قيد', async () => {
  await run(async (f) => {
    const d = f.db;
    // جزئي: 600 + 25 رسوم − 200 مدفوع = 425 آجل على المورد
    const a = await f.call('repair-part-sale', 'POST', {
      part_id: 1, quantity: 1, unit_price: 600, total_price: 600, extra_fees: 25,
      paid_amount: 200, payment_method: 'visa', supplier_id: 1,
      invoice_number: 'RP-SUP-1', notes: 'بيع مورد',
    });
    assert.strictEqual(a.status, 200, JSON.stringify(a.body));
    assert.deepStrictEqual(a.body, {
      ok: true, sale_id: 1, part_name: 'شاشة', quantity: 1, total_price: 600,
      paid_amount: 200, remaining: 400, profit: 300,
    });

    const ps = d.prepare('SELECT buyer_supplier_id, client_id, extra_fees, payment_method FROM repair_parts_pos_sales WHERE id = 1').get();
    assert.strictEqual(ps.buyer_supplier_id, 1);
    assert.strictEqual(ps.client_id, null);
    assert.strictEqual(ps.extra_fees, 25);
    assert.strictEqual(ps.payment_method, 'visa');

    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 4575);
    const tx = d.prepare('SELECT * FROM supplier_transactions ORDER BY id').all();
    assert.strictEqual(tx.length, 1);
    assert.strictEqual(tx[0].supplier_id, 1);
    assert.strictEqual(tx[0].type, 'sale');
    assert.strictEqual(tx[0].amount, 425);
    assert.strictEqual(tx[0].balance_before, 5000);
    assert.strictEqual(tx[0].balance_after, 4575);
    assert.strictEqual(tx[0].reference_type, 'pos_sale');
    assert.strictEqual(tx[0].reference_id, 1);
    assert.strictEqual(tx[0].notes, 'بيع للمورد مورد القطع - فاتورة RP-SUP-1');
    assert.strictEqual(tx[0].created_by, 'owner');
    assert.strictEqual(tx[0].branch_id, 1);

    // visa → mobile_wallet (المحفظة 12)
    const led = d.prepare('SELECT amount, ref, note, wallet_type, wallet_id FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(led.map((x) => ({ ...x })), [
      { amount: 200, ref: 'repair_part_sale_1', note: 'بيع قطعة غيار: شاشة - 1 قطعة (visa)', wallet_type: 'mobile_wallet', wallet_id: 12 },
    ]);

    // مدفوع بالكامل: supDue = 0 → لا قيد مورد جديد
    const b = await f.call('repair-part-sale', 'POST', {
      part_id: 1, quantity: 1, unit_price: 600, total_price: 600,
      paid_amount: 600, payment_method: 'cash', supplier_id: 1,
      invoice_number: 'RP-SUP-2',
    });
    assert.strictEqual(b.status, 200, JSON.stringify(b.body));
    assert.strictEqual(b.body.sale_id, 2);
    assert.strictEqual(b.body.remaining, 0);
    assert.strictEqual(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 4575);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM supplier_transactions'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM cash_ledger'), 2);
  });
});

test('r05 الجملة (بلا ولاء) + الدفع الافتراضي + المسار المفرد (trade_in → cash)', async () => {
  await run(async (f) => {
    const d = f.db;
    // جملة بعميل وبائع: عمولة تُسجَّل، ولا نقاط ولاء
    const w = await f.call('repair-part-sale', 'POST', {
      part_id: 1, quantity: 1, unit_price: 550, total_price: 550, paid_amount: 550,
      payment_method: 'instapay', client_id: 1, seller_employee_id: 1,
      invoice_number: 'RP-WH-1', is_wholesale: true,
    });
    assert.strictEqual(w.status, 200, JSON.stringify(w.body));
    assert.strictEqual(w.body.sale_id, 1);
    assert.strictEqual(w.body.profit, 250);
    const ps = d.prepare('SELECT is_wholesale, client_id, seller_employee_id, seller_employee_name FROM repair_parts_pos_sales WHERE id = 1').get();
    assert.strictEqual(ps.is_wholesale, 1);
    assert.strictEqual(ps.client_id, 1);
    assert.strictEqual(ps.seller_employee_id, 1);
    assert.strictEqual(ps.seller_employee_name, 'سارة');
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM loyalty_transactions'), 0);
    const comm = d.prepare('SELECT sale_type, sale_id, profit_base, commission_amount FROM sales_commissions').all();
    assert.deepStrictEqual(comm.map((x) => ({ ...x })), [
      { sale_type: 'repair_part', sale_id: 1, profit_base: 250, commission_amount: 25 },
    ]);
    // instapay → mobile_wallet
    let led = d.prepare('SELECT amount, ref, note, wallet_type, wallet_id FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(led.map((x) => ({ ...x })), [
      { amount: 550, ref: 'repair_part_sale_1', note: 'بيع قطعة غيار: شاشة - 1 قطعة (instapay)', wallet_type: 'mobile_wallet', wallet_id: 12 },
    ]);

    // بلا paid_amount ولا فاتورة: المدفوع = الإجمالي، ودفع بنكي
    const p = await f.call('repair-part-sale', 'POST', { part_id: 4, quantity: 3, unit_price: 120, total_price: 360, payment_method: 'bank' });
    assert.strictEqual(p.status, 200, JSON.stringify(p.body));
    assert.deepStrictEqual(p.body, {
      ok: true, sale_id: 2, part_name: 'كيبل', quantity: 3, total_price: 360,
      paid_amount: 360, remaining: 0, profit: 210,
    });
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM sales_commissions'), 1);
    assert.strictEqual(f.count('SELECT COUNT(*) n FROM invoice_notes'), 0);

    // دفع مفرد trade_in: المسار المفرد يقع على cash (سلوك الأصل الحرفي)
    const t = await f.call('repair-part-sale', 'POST', { part_id: 4, quantity: 1, unit_price: 120, total_price: 120, paid_amount: 120, payment_method: 'trade_in' });
    assert.strictEqual(t.status, 200, JSON.stringify(t.body));
    assert.strictEqual(t.body.sale_id, 3);
    led = d.prepare('SELECT amount, ref, note, wallet_type, wallet_id FROM cash_ledger ORDER BY id').all();
    assert.deepStrictEqual(led.slice(1).map((x) => ({ ...x })), [
      { amount: 360, ref: 'repair_part_sale_2', note: 'بيع قطعة غيار: كيبل - 3 قطعة (bank)', wallet_type: 'bank', wallet_id: 13 },
      { amount: 120, ref: 'repair_part_sale_3', note: 'بيع قطعة غيار: كيبل - 1 قطعة (trade_in)', wallet_type: 'cash', wallet_id: 10 },
    ]);
  });
});
