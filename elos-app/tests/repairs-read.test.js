'use strict';

/**
 * 🛠️ الصيانة — قراءات الشفت والتقفيل وتقرير اليوم والتذاكر.
 *
 * المرجع: `D:\elos-full\db.js` — 33664-39234 · 40474.
 *
 * هذه المجموعة تحرس **الأرقام** لا شكل الرد:
 *   · نافذة الشفت تبدأ من آخر تقفيل **ساري** لنفس الفرع.
 *   · الإيراد = التحصيلات الفعلية بعد المرتجعات، لا إجمالي التذاكر.
 *   · تكلفة القطع = المستهلك/المخصوم/التالف فقط، والمحجوز لا يدخل.
 *   · كاش الدرج = تحصيلات نقدية + تمويل − مصروفات − عمولات − سداد موردين.
 *   · تقرير اليوم يفصل المُصلَّح عن غير المُصلَّح، والآجل غير المدفوع يظهر متبقيًا.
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
  const dir = tempDir('elos-repairs-read-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const repairs = new RepairBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = {
    app, slice, settings, views, repairs, auth,
  };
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

  const day = (offset) => d.prepare(
    "SELECT date('now','localtime', ?) AS d"
  ).get(`${offset} day`).d;

  const at = (offset, time) => `${day(offset)} ${time}`;

  try {
    return await fn({
      app, d, call, repairs, day, at,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

/** تذكرة بسيطة — كل الحقول الإلزامية فقط. */
function ticket(d, over = {}) {
  const row = {
    ticket_no: 'R-202612-000001',
    customer_name: 'أحمد علي',
    customer_phone: '01012345678',
    device_category: 'mobile',
    device_brand: 'Samsung',
    device_model: 'A54',
    issue_description: 'شاشة مكسورة',
    status: 'delivered',
    total_cost: 1000,
    branch_id: 1,
    created_at: '2026-12-01 09:00:00',
    updated_at: '2026-12-02 18:05:00',
    delivered_at: '2026-12-02 18:00:00',
    ...over,
  };
  const cols = Object.keys(row);
  const info = d.prepare(
    `INSERT INTO repair_tickets (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
  ).run(...cols.map((c) => row[c]));
  return Number(info.lastInsertRowid);
}

test('قراءات الصيانة: الشفت يحسب التحصيلات والقطع والتقفيل', async () => {
  await fresh(async ({ d, call, day, at }) => {
    const today = day('0');
    const y = day('-1');
    const beforeYesterday = day('-2');

    // تقفيلة سارية قبل الحركات — نقطة بداية الشفت.
    d.prepare(`
      INSERT INTO repair_day_closings (closing_date, closed_at, closed_by, branch_id)
      VALUES (?, ?, 'owner', 1)
    `).run(beforeYesterday, at('-2', '23:59:59'));

    const t1 = ticket(d, {
      created_at: at('-1', '09:00:00'),
      updated_at: at('-1', '18:05:00'),
      delivered_at: at('-1', '18:00:00'),
      discount_type: 'percentage',
      discount_value: 10,
      barcode: 'BR-100',
      scan_code: '1001',
      imei_or_serial: 'IMEI-555',
      warranty_days: 365,
      updated_by: 'owner',
      received_by: 'owner',
    });

    d.prepare("INSERT INTO repair_payments (ticket_id, kind, amount, wallet_type, method, created_at, created_by, branch_id) VALUES (?, 'deposit', 300, 'cash', 'cash', ?, 'owner', 1)")
      .run(t1, at('-1', '10:00:00'));
    d.prepare("INSERT INTO repair_payments (ticket_id, kind, amount, wallet_type, method, created_at, created_by, branch_id) VALUES (?, 'final', 600, 'mobile_wallet', 'cash', ?, 'owner', 1)")
      .run(t1, at('-1', '11:00:00'));

    const partId = Number(d.prepare("INSERT INTO repair_parts (name, sku, qty, unit_cost, sell_price, branch_id) VALUES ('شاشة A54','SCR-A54',10,100,250,1)").run().lastInsertRowid);
    d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, ?, 2, 100, 250, 'consumed', 1)")
      .run(t1, partId);
    const empId = Number(d.prepare("INSERT INTO employees (name, hire_date, status, branch_id) VALUES ('فني أول','2026-01-01','active',1)").run().lastInsertRowid);

    // ── stats: النافذة من التقفيلة، الإيراد = التحصيل ────────────────
    const stats = await call('repairs/stats');
    assert.strictEqual(stats.status, 200, JSON.stringify(stats.body));
    assert.strictEqual(stats.body.today_collections, 900);
    assert.strictEqual(stats.body.today_revenue, 900);
    assert.strictEqual(stats.body.today_repair_parts_cost, 200);
    assert.strictEqual(stats.body.today_repair_net_profit, 700);

    // ── shift-details: نفس الأرقام + تفصيل المحافظ ───────────────────
    const sd = await call('repairs/shift-details');
    assert.strictEqual(sd.status, 200, JSON.stringify(sd.body));
    assert.strictEqual(sd.body.totals.collections, 900);
    assert.strictEqual(sd.body.totals.revenue, 900);
    assert.strictEqual(sd.body.totals.payments_count, 2);
    assert.strictEqual(sd.body.totals.by_wallet.cash, 300);
    assert.strictEqual(sd.body.totals.by_wallet.mobile_wallet, 600);
    assert.strictEqual(sd.body.totals.parts_cost, 200);
    assert.strictEqual(sd.body.totals.net_profit, 700);
    assert.strictEqual(sd.body.totals.tickets_count, 1);
    assert.strictEqual(sd.body.totals.delivered_count, 1);
    assert.strictEqual(sd.body.totals.deferred_count, 0);
    assert.strictEqual(sd.body.tickets[0].remaining, 0);
    assert.strictEqual(sd.body.by_user[0].user, 'owner');

    // ── تعديل مالي: تذكرة تعديل 100 ودفعة 50 ─────────────────────────
    const adj = ticket(d, {
      ticket_no: 'ADJ-202612-000001',
      status: 'delivered',
      total_cost: 100,
      is_adjustment: 1,
      original_repair_id: t1,
      created_at: at('-1', '12:00:00'),
      delivered_at: at('-1', '12:30:00'),
      updated_at: at('-1', '12:30:00'),
      customer_name: 'أحمد علي',
    });
    d.prepare("INSERT INTO repair_payments (ticket_id, kind, amount, wallet_type, method, created_at, created_by, branch_id) VALUES (?, 'final', 50, 'cash', 'cash', ?, 'owner', 1)")
      .run(adj, at('-1', '12:01:00'));

    const aggregates = await call(`repairs/${t1}/aggregates`);
    assert.strictEqual(aggregates.status, 200, JSON.stringify(aggregates.body));
    // `aggregates` يقرأ `total_cost` الخام (الخصم مكانه `payments`) — سلوك الأصل.
    assert.strictEqual(aggregates.body.original.total, 1000);
    assert.strictEqual(aggregates.body.original.paid, 900);
    assert.strictEqual(aggregates.body.adjustments.total_delta, 100);
    assert.strictEqual(aggregates.body.final.total, 1100);
    assert.strictEqual(aggregates.body.final.paid, 950);
    assert.strictEqual(aggregates.body.final.remaining, 150);

    const adjustments = await call(`repairs/${t1}/adjustments`);
    assert.strictEqual(adjustments.status, 200);
    assert.strictEqual(adjustments.body.length, 1);
    assert.strictEqual(adjustments.body[0].paid_amount, 50);

    const ticketPayments = await call(`repairs/${t1}/payments`);
    assert.strictEqual(ticketPayments.status, 200, JSON.stringify(ticketPayments.body));
    assert.strictEqual(ticketPayments.body.total_paid, 900);
    assert.strictEqual(ticketPayments.body.remaining, 0);
    assert.strictEqual(ticketPayments.body.final_total, 900);
    assert.strictEqual(ticketPayments.body.discount_amount, 100);

    const detail = await call(`repairs/${t1}`);
    assert.strictEqual(detail.status, 200, JSON.stringify(detail.body));
    assert.strictEqual(detail.body.ticket_no, 'R-202612-000001');
    assert.strictEqual(detail.body._has_amendments, true);
    assert.strictEqual(detail.body._latest_amendment_id, adj);

    const barcode = await call('repairs/by-barcode/BR-100');
    assert.strictEqual(barcode.status, 200, JSON.stringify(barcode.body));
    assert.strictEqual(barcode.body.id, t1);
    assert.strictEqual(barcode.body.matched_by, 'barcode');
    assert.strictEqual(barcode.body.total_paid, 900);

    // ── day-report: المُصلَّح والمدفوع والمتبقي ───────────────────────
    const report = await call(`repairs/day-report?date=${y}`);
    assert.strictEqual(report.status, 200, JSON.stringify(report.body));
    // تقرير اليوم يستثني تذاكر التعديل صراحةً (`is_adjustment = 0`) — سلوك الأصل.
    assert.strictEqual(report.body.summary.repaired_count, 1);
    assert.strictEqual(report.body.summary.not_repaired_count, 0);
    assert.strictEqual(report.body.summary.repaired_total, 900);
    assert.strictEqual(report.body.summary.repaired_paid, 900);
    assert.strictEqual(report.body.summary.repaired_remaining, 0);
    assert.strictEqual(report.body.summary.still_in_repair_count, 0);
    assert.strictEqual(report.body.repaired[0].id, t1);
    assert.strictEqual(report.body.repaired[0].result, 'repaired');

    const summary = await call(`repairs/summary?date=${y}`);
    assert.strictEqual(summary.status, 200);
    // الأصل لا يستثني تذاكر التعديل من العدّاد — الرقمان هنا سلوكه الحرفي.
    assert.strictEqual(summary.body.delivered_today_count, 2);
    assert.strictEqual(summary.body.open_tickets_count, 0);

    // ── الضمان: IMEI والهاتف ─────────────────────────────────────────
    const warranty = await call('repairs-warranty-check?imei=IMEI-555');
    assert.strictEqual(warranty.status, 200, JSON.stringify(warranty.body));
    assert.strictEqual(warranty.body.length, 1);
    assert.strictEqual(warranty.body[0].id, t1);
    assert.strictEqual(warranty.body[0].matched_by, 'imei');

    const suggest = await call('repairs-customer-suggest?q=أحمد');
    assert.strictEqual(suggest.status, 200, JSON.stringify(suggest.body));
    assert.ok(suggest.body.some((r) => r.name === 'أحمد علي'));

    // ── القطع: تكلفة/سعر/الفني/الخصم ────────────────────────────────
    d.prepare("UPDATE repair_tickets SET assigned_tech_id = ?, assigned_tech_name = 'فني أول' WHERE id = ?").run(empId, t1);
    const damagedPart = Number(d.prepare("INSERT INTO repair_parts (name, sku, qty, unit_cost, sell_price, branch_id) VALUES ('بطارية A54','BAT-A54',5,80,150,1)").run().lastInsertRowid);
    const damagedTp = Number(d.prepare("INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, branch_id) VALUES (?, ?, 1, 80, 150, 'damaged', 1)").run(t1, damagedPart).lastInsertRowid);
    d.prepare("INSERT INTO employee_deductions (employee_id, amount, reason, status, repair_ticket_part_id, branch_id) VALUES (?, 80, 'قطعة تالفة', 'pending', ?, 1)").run(empId, damagedTp);
    const parts = await call(`repairs/${t1}/parts`);
    assert.strictEqual(parts.status, 200, JSON.stringify(parts.body));
    assert.strictEqual(parts.body.length, 2);
    const consumed = parts.body.find((p) => p.status === 'consumed');
    assert.strictEqual(consumed.unit_price, 250);
    assert.strictEqual(consumed.tech_charge.available, true);
    assert.strictEqual(consumed.tech_charge.employee_id, empId);
    const damaged = parts.body.find((p) => p.status === 'damaged');
    assert.strictEqual(damaged.damage_charge_to, 'technician');
    assert.strictEqual(damaged.damage_charge.amount, 80);
    assert.strictEqual(damaged.damage_charge.can_undo, true);

    // ── تقفيل الشفت: كاش الدرج بعد التمويل والمصروف ─────────────────
    // رصيد افتتاحي للخزنة — التمويل سحب منها، والحارس يمنع السالب.
    d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, created_by, branch_id)
               VALUES ('deposit', 1000, 'افتتاحي', 'رصيد افتتاحي', 'cash', 'cash', 'owner', 1)`).run();
    d.prepare(`INSERT INTO safe_transactions (type, sub_type, amount, category, description, payment_method, wallet_type, reference_type, created_by, branch_id)
               VALUES ('withdrawal','repair_shift_fund',100,'تمويل يومية الصيانة','تمويل','cash','cash','repair_shift','owner',1)`).run();
    d.prepare(`INSERT INTO safe_transactions (type, sub_type, amount, category, description, payment_method, wallet_type, reference_type, created_by, branch_id)
               VALUES ('expense','repair_shift_expense',50,'مصروف','مصروف','cash','cash','repair_shift','owner',1)`).run();
    const shiftCash = await call('repairs/shift-cash');
    assert.strictEqual(shiftCash.status, 200, JSON.stringify(shiftCash.body));
    // التحصيل النقدي = 300 دفعة + 50 من تذكرة التعديل.
    assert.strictEqual(shiftCash.body.collections_cash, 350);
    assert.strictEqual(shiftCash.body.funds_total, 100);
    assert.strictEqual(shiftCash.body.paid_out, 50);
    assert.strictEqual(shiftCash.body.drawer_cash, 400);
    assert.strictEqual(shiftCash.body.safe_cash, 850);
    assert.strictEqual(shiftCash.body.available, 1300);

    const preview = await call('repairs/close-day');
    assert.strictEqual(preview.status, 200, JSON.stringify(preview.body));
    assert.strictEqual(preview.body.last_closing_at, at('-2', '23:59:59'));
    assert.strictEqual(preview.body.stats.new_tickets, 2);
    assert.strictEqual(preview.body.stats.delivered, 2);
    assert.strictEqual(preview.body.stats.open, 0);
    assert.strictEqual(preview.body.financial.collections, 950);
    assert.strictEqual(preview.body.financial.by_wallet.cash, 350);
    assert.strictEqual(preview.body.financial.by_wallet.mobile_wallet, 600);
    assert.strictEqual(preview.body.financial.expected_cash_in_drawer, 400);
    assert.strictEqual(preview.body.financial.parts_cost, 280);
    assert.strictEqual(preview.body.financial.damaged_parts_loss, 80);
    assert.strictEqual(preview.body.financial.net_profit, 670);
    assert.strictEqual(preview.body.is_admin, true);

    // ── موردين وعمولات مستحقة ───────────────────────────────────────
    d.prepare("INSERT INTO suppliers (name, phone, balance, opening_balance, is_active, branch_id) VALUES ('مورد الشاشات','01000000000',500,500,1,1)").run();
    const suppliers = await call('repairs/shift-suppliers');
    assert.strictEqual(suppliers.status, 200, JSON.stringify(suppliers.body));
    assert.strictEqual(suppliers.body.rows.length, 1);
    assert.strictEqual(suppliers.body.rows[0].balance, 500);
    assert.strictEqual(suppliers.body.rows[0].stored_balance, 500);

    d.prepare(`INSERT INTO technician_commissions (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_pct, commission_amount, status, entry_type, branch_id)
               VALUES (?, 'فني أول', ?, 'R-202612-000001', 900, 10, 90, 'pending', 'commission', 1)`).run(empId, t1);
    const commissions = await call('repairs/pending-commissions');
    assert.strictEqual(commissions.status, 200, JSON.stringify(commissions.body));
    assert.strictEqual(commissions.body.rows.length, 1);
    assert.strictEqual(commissions.body.rows[0].commission_amount, 90);

    // ── العدادات والفواتير (قبل معاينة الشفت: الأصل يجمع paid_total) ──
    d.prepare("UPDATE invoice_counters SET prefix='RINV-', last_number=41, padding=5 WHERE branch_id=1 AND type='repair'").run();
    const invNo = await call('repairs/invoice-number');
    assert.strictEqual(invNo.status, 200, JSON.stringify(invNo.body));
    assert.strictEqual(invNo.body.invoiceNumber, 'RINV-00042');

    d.prepare(`INSERT INTO repair_invoices (invoice_no, ticket_id, created_at, subtotal_labor, subtotal_parts, discount, tax, total, paid_total, remaining, created_by, branch_id)
               VALUES ('RINV-00042', ?, ?, 700, 200, 0, 0, 900, 900, 0, 'owner', 1)`).run(t1, at('-1', '18:10:00'));
    const invoiceId = Number(d.prepare("SELECT id FROM repair_invoices WHERE invoice_no = 'RINV-00042'").get().id);
    d.prepare("INSERT INTO repair_invoice_items (invoice_id, type, name, qty, unit_price, line_total, branch_id) VALUES (?, 'labor', 'إصلاح شاشة', 1, 700, 700, 1)").run(invoiceId);
    d.prepare("INSERT INTO repair_invoice_items (invoice_id, type, name, qty, unit_price, line_total, branch_id) VALUES (?, 'part', 'شاشة A54', 2, 100, 200, 1)").run(invoiceId);

    // ── معاينة تقفيل بالمدى + قائمة تقفيلات شفت ────────────────────
    d.prepare(`INSERT INTO repair_shift_closings (from_time, to_time, expected_cash, actual_cash, diff, created_by, branch_id)
               VALUES (?, ?, 900, 890, -10, 'owner', 1)`).run(at('-1', '09:00:00'), at('-1', '18:00:00'));
    const closings = await call('repairs/shift/closings');
    assert.strictEqual(closings.status, 200);
    assert.strictEqual(closings.body.length, 1);
    assert.strictEqual(closings.body[0].diff, -10);

    const shiftPreview = await call(`repairs/shift/preview?from=${y}&to=${today}`);
    assert.strictEqual(shiftPreview.status, 200, JSON.stringify(shiftPreview.body));
    assert.strictEqual(shiftPreview.body.by_wallet.cash, 350);
    assert.strictEqual(shiftPreview.body.by_wallet.mobile_wallet, 600);
    // الأصل يجمع فواتير الصيانة (`paid_total`) فوق المحافظ — سلوكه الحرفي.
    assert.strictEqual(shiftPreview.body.invoices_total, 900);
    assert.strictEqual(shiftPreview.body.expected_cash, 1850);

    // ── قائمة الفواتير وتفاصيلها ───────────────────────────────────
    const invoices = await call('repairs/invoices');
    assert.strictEqual(invoices.status, 200, JSON.stringify(invoices.body));
    assert.strictEqual(invoices.body.length, 1);
    assert.strictEqual(invoices.body[0].invoice_no, 'RINV-00042');

    // 4.3.1: المسار يُخفَّض حروفه كله، فلا يجد إلا رقمًا مخزَّنًا بحروف صغيرة.
    const upperDetail = await call('repairs/invoices/RINV-00042');
    assert.strictEqual(upperDetail.status, 404, JSON.stringify(upperDetail.body));
    d.prepare("UPDATE repair_invoices SET invoice_no = 'rinv-00042' WHERE id = ?").run(invoiceId);
    const invDetail = await call('repairs/invoices/RINV-00042');
    assert.strictEqual(invDetail.status, 200, JSON.stringify(invDetail.body));
    assert.strictEqual(invDetail.body.invoice.invoice_no, 'rinv-00042');
    assert.strictEqual(invDetail.body.items.length, 2);

    // ── قفل اليوم وقائمة التقفيلات وتفاصيلها ────────────────────────
    const locked = await call(`repairs/day-locked/${beforeYesterday}`);
    assert.strictEqual(locked.status, 200);
    assert.strictEqual(locked.body.is_locked, true);
    assert.strictEqual(locked.body.closing.closed_by, 'owner');

    const dayClosings = await call('repair-day-closings');
    assert.strictEqual(dayClosings.status, 200, JSON.stringify(dayClosings.body));
    assert.strictEqual(dayClosings.body.closings.length, 1);

    const closingId = dayClosings.body.closings[0].id;
    const closingDetails = await call(`repair-day-closings/${closingId}/details`);
    assert.strictEqual(closingDetails.status, 200, JSON.stringify(closingDetails.body));
    assert.strictEqual(closingDetails.body.closing.id, closingId);
    assert.strictEqual(closingDetails.body.payments.length, 0);
    assert.strictEqual(closingDetails.body.delivered_tickets.length, 0);
    assert.strictEqual(closingDetails.body.deferred_count, 0);

    const events = await call(`repairs/${t1}/events`);
    assert.strictEqual(events.status, 200);
    assert.deepStrictEqual(events.body, []);
  });
});

test('قراءات الصيانة: النطاق والفرع والصيغ المرفوضة', async () => {
  await fresh(async ({ d, call }) => {
    const t1 = ticket(d, { ticket_no: 'R-202612-000002', status: 'in_repair', total_cost: 0, created_at: '2026-12-01 09:00:00' });

    const badDate = await call('repairs/day-report?date=2026-13-99');
    assert.strictEqual(badDate.status, 400);

    const badLocked = await call('repairs/day-locked/not-a-date');
    assert.strictEqual(badLocked.status, 400);

    const missing = await call('repairs/99999');
    assert.strictEqual(missing.status, 404);

    const badShiftPreview = await call('repairs/shift/preview');
    assert.strictEqual(badShiftPreview.status, 400);

    const parts = await call(`repairs/${t1}/parts`);
    assert.strictEqual(parts.status, 200);
    assert.deepStrictEqual(parts.body, []);
  });
});
