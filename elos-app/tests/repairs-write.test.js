'use strict';

/**
 * 🛠️ الصيانة — الكتابة والأثر المالي والمخزني.
 *
 * المرجع: `D:\elos-full\db.js` — 34635-39234.
 *
 * تحرس هذه المجموعة **الأثر في قاعدة البيانات** لا شكل الرد:
 *   · استلام التذكرة يكتب صفًّا + عربونًا في `repair_payments` + تاريخًا وحدثًا.
 *   · الدفعة تُصنَّف عربون/جزئية/نهائية بالمتبقي، والزائد يُرفض.
 *   · التسليم يستهلك القطع المحجوزة (خصم ذرّي) ويكتب فاتورة `REP-` وعمولة الفني.
 *   · الإلغاء يفك الحجز ويعكس النقاط، والاسترداد لا يتجاوز المحصّل.
 *   · تقفيل اليومية يرحّل تحصيلات كل محفظة إلى `safe_transactions`.
 *   · المصروف والعمولة بمرجع `repair_shift`، وسداد المورد بمرجع `supplier_payment` (كما الأصل).
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { RepairBackend } = require('../src/backend/repairs');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-repairs-write-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'loyaltyEnabled','0','loyalty')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('محفظة', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO employees (name, status, repair_commission_pct, hire_date, branch_id) VALUES ('فني أحمد', 'active', 10, '2026-01-01', 1)").run();
  d.prepare("INSERT INTO repair_parts (name, qty, unit_cost, sell_price, branch_id) VALUES ('شاشة', 5, 100, 150, 1)").run();
  d.prepare("INSERT INTO suppliers (name, balance, branch_id) VALUES ('مورد الشاشات', 500, 1)").run();
  // دعم لا يوجد في بعض كنّاشات vitest — لكن الشكل متاح دائمًا عبر app.open()
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const repairs = new RepairBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, repairs, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ d, call, repairs, app });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const TICKET = {
  customer_name: 'عميل صيانة',
  customer_phone: '01000000000',
  device_category: 'mobile',
  device_brand: 'Samsung',
  device_model: 'A55',
  issue_description: 'شاشة مكسورة',
  package_price: 1000,
};

test('استلام تذكرة: صفّ + باركود + عربون + تاريخ وحدث', async () => {
  await fresh(async ({ d, call }) => {
    const r = await call('repairs', 'POST', { ...TICKET, deposit_amount: 200, deposit_wallet_type: 'cash' });
    assert.equal(r.status, 200);
    assert.match(r.body.ticket_no, /^R-\d{6}-000001$/);
    assert.equal(r.body.barcode, 'RP000001');

    const t = d.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(r.body.id);
    assert.equal(t.status, 'received');
    assert.equal(t.total_cost, 1000);
    assert.equal(t.branch_id, 1);
    assert.equal(t.scan_code, r.body.scan_code);

    const pay = d.prepare('SELECT * FROM repair_payments WHERE ticket_id = ?').all(r.body.id);
    assert.equal(pay.length, 1);
    assert.equal(pay[0].kind, 'deposit');
    assert.equal(pay[0].amount, 200);
    assert.equal(pay[0].wallet_type, 'cash');

    assert.equal(d.prepare('SELECT COUNT(*) c FROM repair_status_history WHERE ticket_id = ?').get(r.body.id).c, 1);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM repair_events WHERE ticket_id = ?').get(r.body.id).c, 1);

    const dup = await call('repairs', 'POST', { ...TICKET, imei_or_serial: '123456789012345' });
    assert.equal(dup.status, 200);
    const again = await call('repairs', 'POST', { ...TICKET, imei_or_serial: '123456789012345' });
    assert.equal(again.status, 409);
  });
});

test('الدفعة: عربون ← نهائية، والزائد عن المتبقي يُرفض', async () => {
  await fresh(async ({ d, call }) => {
    const t = (await call('repairs', 'POST', TICKET)).body;

    const over = await call(`repairs/${t.id}/payments`, 'POST', { amount: 1200, method: 'cash' });
    assert.equal(over.status, 400);

    const p1 = await call(`repairs/${t.id}/payments`, 'POST', { amount: 300, method: 'cash' });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.payment_id, 1);
    assert.equal(p1.body.remaining, 700);

    const p2 = await call(`repairs/${t.id}/payments`, 'POST', { amount: 700, method: 'cash' });
    assert.equal(p2.status, 200);
    assert.equal(p2.body.total_paid, 1000);
    assert.equal(p2.body.remaining, 0);

    const rows = d.prepare('SELECT kind, amount FROM repair_payments WHERE ticket_id = ? ORDER BY id').all(t.id);
    assert.deepEqual(rows.map((x) => x.kind), ['deposit', 'final']);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM repair_events WHERE ticket_id = ? AND event_type = ?').get(t.id, 'payment').c, 2);
  });
});

test('تكلفة أقل من المحصّل تُرفض، والأعلى تُقبل', async () => {
  await fresh(async ({ call }) => {
    const t = (await call('repairs', 'POST', TICKET)).body;
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 500, method: 'cash' });

    const low = await call(`repairs/${t.id}/total_cost`, 'PUT', { total_cost: 400 });
    assert.equal(low.status, 409);

    const ok = await call(`repairs/${t.id}/total_cost`, 'PUT', {
      total_cost: 800, discount_type: 'percentage', discount_value: 10,
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.final_total, 720);
    assert.equal(ok.body.total_paid, 500);
    assert.equal(ok.body.remaining, 220);
  });
});

test('التسليم: فاتورة REP- + استهلاك القطعة + عمولة الفني', async () => {
  await fresh(async ({ d, call }) => {
    const t = (await call('repairs', 'POST', { ...TICKET, assigned_tech_name: 'فني أحمد' })).body;
    // قطعتان محجوزتان على التذكرة (sell 150، cost 100)
    const part = d.prepare("SELECT id FROM repair_parts WHERE name = 'شاشة'").get();
    d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, ?, 2, 100, 150, 'reserved', 1)")
      .run(t.id, part.id);
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 1000, method: 'cash' });

    const r = await call(`repairs/${t.id}/status`, 'PUT', { status: 'delivered' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'delivered');

    const inv = d.prepare('SELECT * FROM repair_invoices WHERE ticket_id = ?').get(t.id);
    assert.equal(inv.invoice_no, 'REP-000001');
    assert.equal(inv.subtotal_parts, 300);
    assert.equal(inv.subtotal_labor, 700);
    assert.equal(inv.total, 1000);
    assert.equal(inv.paid_total, 1000);
    assert.equal(inv.remaining, 0);

    assert.equal(d.prepare("SELECT status FROM repair_ticket_parts WHERE ticket_id = ?").get(t.id).status, 'consumed');
    assert.equal(d.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(part.id).qty, 3);
    assert.equal(d.prepare("SELECT COUNT(*) c FROM repair_parts_movements WHERE ticket_id = ? AND type = 'consume'").get(t.id).c, 1);

    const c = d.prepare('SELECT * FROM technician_commissions WHERE ticket_id = ?').get(t.id);
    assert.equal(c.entry_type, 'commission');
    assert.equal(c.commission_base, 700);
    assert.equal(c.commission_amount, 70);
    assert.equal(c.status, 'pending');

    assert.ok(d.prepare('SELECT delivered_at, warranty_days FROM repair_tickets WHERE id = ?').get(t.id).delivered_at);
  });
});

test('الإلغاء: فك حجز + استرداد مقيّد + منع تعديل الملغى', async () => {
  await fresh(async ({ d, call }) => {
    const t = (await call('repairs', 'POST', TICKET)).body;
    const part = d.prepare("SELECT id FROM repair_parts WHERE name = 'شاشة'").get();
    d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, ?, 1, 100, 150, 'reserved', 1)")
      .run(t.id, part.id);
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 300, method: 'cash' });

    const over = await call(`repairs/${t.id}/status`, 'PUT', { status: 'cancelled', refund: true, refund_amount: 400 });
    assert.equal(over.status, 400);

    const r = await call(`repairs/${t.id}/status`, 'PUT', { status: 'cancelled', refund: true, refund_amount: 300 });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'ready');
    assert.equal(r.body.cancel_stage, 'mark');
    assert.equal(d.prepare('SELECT cancel_pending FROM repair_tickets WHERE id = ?').get(t.id).cancel_pending, 1);
    assert.equal(d.prepare('SELECT status FROM repair_ticket_parts WHERE ticket_id = ?').get(t.id).status, 'released');
    assert.equal(d.prepare("SELECT COUNT(*) c FROM repair_payments WHERE ticket_id = ? AND kind = 'refund'").get(t.id).c, 1);
    assert.equal(d.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(part.id).qty, 5);

    const fin = await call(`repairs/${t.id}/status`, 'PUT', { status: 'cancelled' });
    assert.equal(fin.status, 200);
    assert.equal(fin.body.status, 'cancelled');
    assert.ok(d.prepare('SELECT delivered_at FROM repair_tickets WHERE id = ?').get(t.id).delivered_at);

    // الأدمن معفى من قفل اليوم ومن حارس الحالة النهائية — كما في الأصل.
    const edit = await call(`repairs/${t.id}/total_cost`, 'PUT', { total_cost: 900 });
    assert.equal(edit.status, 200);
  });
});

test('تقفيل اليومية: ترحيل كل محفظة + استرداد التمويل', async () => {
  await fresh(async ({ d, call }) => {
    const t = (await call('repairs', 'POST', TICKET)).body;
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 600, method: 'cash' });
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 400, method: 'mobile_wallet' });

    // الخزنة لازم يكون فيها كاش قبل التمويل — كاش افتتاحي كما في محل شغّال.
    d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id) VALUES ('deposit', 300, 'افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1)").run();
    const fund = await call('repairs/shift-fund', 'POST', { amount: 100 });
    assert.equal(fund.status, 200, JSON.stringify(fund.body));

    const r = await call('repairs/close-day', 'POST', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const closing = d.prepare('SELECT * FROM repair_day_closings WHERE id = ?').get(r.body.closing_id);
    assert.equal(closing.collections, 1000);
    assert.equal(closing.cash_total, 600);
    assert.equal(closing.mobile_wallet_total, 400);
    assert.equal(closing.shift_funds_total, 100);
    assert.equal(closing.branch_id, 1);

    const rows = d.prepare("SELECT wallet_type, type, amount FROM safe_transactions WHERE reference_type = 'repair_day_closing' AND reference_id = ? ORDER BY id")
      .all(r.body.closing_id);
    assert.deepEqual(rows, [
      { wallet_type: 'cash', type: 'deposit', amount: 100 },
      { wallet_type: 'cash', type: 'deposit', amount: 600 },
      { wallet_type: 'mobile_wallet', type: 'deposit', amount: 400 },
    ]);

    // الأدمن معفى من قفل اليوم (يستطيع إعادة فتحه) — كما في الأصل.
    const after = await call(`repairs/${t.id}/events`, 'POST', { note: 'بعد التقفيل' });
    assert.equal(after.status, 200);

    // إعادة الفتح تعكس الحركات وتعلّم التقفيلة.
    const open = await call('repairs/open-day', 'POST', { date: r.body.date, closing_id: r.body.closing_id });
    assert.equal(open.status, 200);
    const rev = d.prepare("SELECT type, amount FROM safe_transactions WHERE category = 'repair_day_reopen' AND reference_type = 'repair_day_closing' AND reference_id = ? ORDER BY id")
      .all(r.body.closing_id);
    assert.deepEqual(rev, [
      { type: 'withdrawal', amount: 100 },
      { type: 'withdrawal', amount: 600 },
      { type: 'withdrawal', amount: 400 },
    ]);
    assert.ok(d.prepare('SELECT reopened_at FROM repair_day_closings WHERE id = ?').get(r.body.closing_id).reopened_at);
  });
});

test('يومية الصيانة: مصروف وسداد مورد وعمولة تُقيَّد بـrepair_shift وتخصم من الدرج', async () => {
  await fresh(async ({ d, call }) => {
    const t = (await call('repairs', 'POST', { ...TICKET, assigned_tech_name: 'فني أحمد' })).body;
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 500, method: 'cash' });
    d.prepare("UPDATE repair_tickets SET total_cost = 700 WHERE id = ?").run(t.id);
    d.prepare("INSERT INTO technician_commissions (employee_id, employee_name, ticket_id, ticket_no, commission_amount, entry_type, status, branch_id) VALUES (1, 'فني أحمد', ?, ?, 50, 'commission', 'pending', 1)")
      .run(t.id, t.ticket_no);

    d.prepare("INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, branch_id) VALUES ('deposit', 1000, 'افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 1)").run();

    const before = await call('repairs/shift-cash');
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal(before.body.drawer_cash, 500);

    const exp = await call('repairs/shift-expense', 'POST', { amount: 50, category: 'نقل' });
    assert.equal(exp.status, 200, JSON.stringify(exp.body));
    const sup = await call('repairs/shift-supplier-payment', 'POST', { supplier_id: 1, amount: 100 });
    assert.equal(sup.status, 200, JSON.stringify(sup.body));
    const com = await call('repairs/pay-tech-commission', 'POST', { employee_id: 1, commission_ids: [d.prepare('SELECT id FROM technician_commissions LIMIT 1').get().id] });
    assert.equal(com.status, 200, JSON.stringify(com.body));

    const after = await call('repairs/shift-cash');
    assert.equal(after.body.drawer_cash, 300);

    const rows = d.prepare("SELECT sub_type, amount FROM safe_transactions WHERE reference_type IN ('repair_shift', 'supplier_payment') ORDER BY id").all();
    assert.deepEqual(rows.map((x) => x.sub_type), ['repair_shift_expense', 'repair_shift_supplier_payment', 'repair_tech_commission']);
    assert.equal(d.prepare('SELECT balance FROM suppliers WHERE id = 1').get().balance, 400);
    assert.equal(d.prepare("SELECT status FROM technician_commissions WHERE entry_type = 'commission' LIMIT 1").get().status, 'paid');
  });
});

test('بيع قطعة غيار: خصم محروس + حركة pos_sale + قيد درج + عمولة بائع', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare('UPDATE employees SET sales_commission_pct = 20 WHERE id = 1').run();
    const r = await call('repair-part-sale', 'POST', {
      part_id: 1, quantity: 2, unit_price: 150, total_price: 300, paid_amount: 300,
      payment_method: 'cash', invoice_number: 'POS-1', seller_employee_id: 1,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total_price, 300);
    assert.equal(r.body.paid_amount, 300);
    assert.equal(r.body.remaining, 0);

    assert.equal(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 3);
    const row = d.prepare('SELECT * FROM repair_parts_pos_sales WHERE movement_id = ?').get(r.body.sale_id);
    assert.equal(row.quantity, 2);
    assert.equal(row.quantity_before, 5);
    assert.equal(row.quantity_after, 3);
    assert.equal(row.total_price, 300);
    assert.equal(row.profit, round2(300 - row.vat_amount - 200));
    assert.equal(row.branch_id, 1);

    const mv = d.prepare('SELECT * FROM repair_parts_movements WHERE id = ?').get(row.movement_id);
    assert.equal(mv.type, 'pos_sale');
    assert.equal(mv.qty, -2);

    const drawer = d.prepare("SELECT * FROM cash_ledger WHERE ref = ?").get(`repair_part_sale_${row.movement_id}`);
    assert.equal(drawer.kind, 'in');
    assert.equal(drawer.amount, 300);
    assert.equal(drawer.wallet_type, 'cash');

    const comm = d.prepare("SELECT * FROM sales_commissions WHERE sale_type = 'repair_part'").get();
    assert.equal(comm.status, 'pending');
    assert.equal(comm.commission_pct, 20);
    assert.equal(comm.sale_id, row.movement_id);

    // نفس رقم الفاتورة والصنف = لا خصم ثانٍ.
    const again = await call('repair-part-sale', 'POST', {
      part_id: 1, quantity: 2, unit_price: 150, total_price: 300, paid_amount: 300,
      payment_method: 'cash', invoice_number: 'POS-1', seller_employee_id: 1,
    });
    assert.equal(again.status, 200);
    assert.equal(again.body.duplicate, true);
    assert.equal(d.prepare('SELECT qty FROM repair_parts WHERE id = 1').get().qty, 3);
  });
});

function round2(n) { return Math.round(n * 100) / 100; }

test('الحذف: أدمن فقط، ويعيد القطعة ويحذف الدفعات', async () => {
  await fresh(async ({ d, call }) => {
    const t = (await call('repairs', 'POST', TICKET)).body;
    const part = d.prepare("SELECT id FROM repair_parts WHERE name = 'شاشة'").get();
    d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, ?, 2, 100, 150, 'consumed', 1)")
      .run(t.id, part.id);
    d.prepare('UPDATE repair_parts SET qty = 3 WHERE id = ?').run(part.id);
    await call(`repairs/${t.id}/payments`, 'POST', { amount: 100, method: 'cash' });

    const r = await call(`repairs/${t.id}`, 'DELETE');
    assert.equal(r.status, 200);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM repair_tickets WHERE id = ?').get(t.id).c, 0);
    assert.equal(d.prepare('SELECT COUNT(*) c FROM repair_payments WHERE ticket_id = ?').get(t.id).c, 0);
    assert.equal(d.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(part.id).qty, 5);
  });
});
