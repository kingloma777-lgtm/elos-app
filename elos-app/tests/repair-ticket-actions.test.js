'use strict';

/**
 * 🎫 أفعال تذكرة الصيانة التسعة (repair-ticket-actions.js) عبر الموزّع:
 * create-adjustment · generate-invoice · parts/cancel · parts/price ·
 * parts/damaged · parts/damage-charge · redeem-loyalty · refund ·
 * PUT payments/:paymentId. قاعدة معزولة لكل اختبار، وكل رفض يجب أن
 * يترك القاعدة بلا أي كتابة جزئية.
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
  const dir = tempDir('elos-repair-actions-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'B2','فرع٢',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general'),(0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'كاش','cash',1,1,1),(11,'محفظة','mobile_wallet',1,1,1),(12,'بنك','bank',1,1,1),(20,'كاش فرع٢','cash',1,1,2)").run();
  d.prepare("INSERT INTO clients (id,name,phone,branch_id) VALUES (1,'أحمد','01012345678',1),(2,'عميل فرع٢','01099999999',2)").run();
  d.prepare("INSERT INTO employees (id,name,salary,hire_date,status,branch_id) VALUES (1,'سارة الفنية',6000,'2025-01-01','active',1)").run();
  d.prepare("INSERT INTO repair_parts (id,name,unit_cost,qty,sell_price,branch_id) VALUES (1,'شاشة',300,5,600,1),(2,'بطارية',100,3,250,1),(3,'قطعة فرع٢',50,5,90,2)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const repairs = new RepairBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier1', password: 'cashier-1234', role: 'cashier', branchId: 1 });

  const ctx = { app, slice, settings: new SettingsBackend({ db: app }), views, repairs, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const sidCash = auth.login({ username: 'cashier1', password: 'cashier-1234' }).sessionId;

  let seq = 0;
  const ticket = (over = {}) => {
    seq += 1;
    const row = {
      ticket_no: `R-202612-${String(seq).padStart(6, '0')}`,
      client_id: 1, customer_name: 'أحمد', customer_phone: '01012345678',
      device_category: 'mobile', device_brand: 'Samsung', device_model: 'A54',
      issue_description: 'شاشة مكسورة', status: 'in_repair', total_cost: 1000,
      branch_id: 1, ...over,
    };
    const cols = Object.keys(row);
    const info = d.prepare(
      `INSERT INTO repair_tickets (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
    ).run(...cols.map((c) => row[c]));
    return Number(info.lastInsertRowid);
  };
  const ticketPart = (ticketId, over = {}) => {
    const row = {
      ticket_id: ticketId, part_id: 1, qty: 1, unit_cost: 300, unit_price: 600,
      status: 'reserved', branch_id: 1, ...over,
    };
    const cols = Object.keys(row);
    const info = d.prepare(
      `INSERT INTO repair_ticket_parts (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
    ).run(...cols.map((c) => row[c]));
    return Number(info.lastInsertRowid);
  };
  const payment = (ticketId, over = {}) => {
    const row = {
      ticket_id: ticketId, kind: 'deposit', amount: 400, method: 'cash',
      wallet_type: 'cash', wallet_id: 10, created_by: 'owner', branch_id: 1, ...over,
    };
    const cols = Object.keys(row);
    const info = d.prepare(
      `INSERT INTO repair_payments (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
    ).run(...cols.map((c) => row[c]));
    return Number(info.lastInsertRowid);
  };
  const count = (sql, ...p) => Number(d.prepare(sql).get(...p).n || 0);
  const one = (sql, ...p) => d.prepare(sql).get(...p);

  try {
    return await fn({ app, d, call, sid, sidCash, ticket, ticketPart, payment, count, one });
  } finally {
    try { app.close(); } catch (_) {}
    cleanup(dir);
  }
}

test('create-adjustment: رقم فرعي متسلسل، مدير فقط، سبب إلزامي، بلا نسخ سعر', async () => {
  await fresh(async ({ call, sid, sidCash, ticket, one, count }) => {
    const t = ticket({ package_price: 1000 });
    const reason = 'العميل طلب تعديل السعر بعد الفحص';
    const r1 = await call(`repairs/${t}/create-adjustment`, 'POST', { reason }, sid);
    assert.strictEqual(r1.status, 200, JSON.stringify(r1.body));
    assert.ok(r1.body.ticket_no.endsWith('-ت1'), r1.body.ticket_no);
    const adj = one('SELECT * FROM repair_tickets WHERE id = ?', r1.body.adjustment_id);
    assert.strictEqual(adj.is_adjustment, 1);
    assert.strictEqual(adj.original_repair_id, t);
    assert.strictEqual(adj.package_price, null);
    assert.strictEqual(adj.status, 'received');
    assert.ok(adj.scan_code);
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_status_history WHERE ticket_id=?', adj.id), 1);

    const r2 = await call(`repairs/${t}/create-adjustment`, 'POST', { reason }, sid);
    assert.ok(r2.body.ticket_no.endsWith('-ت2'), r2.body.ticket_no);

    const denied = await call(`repairs/${t}/create-adjustment`, 'POST', { reason }, sidCash);
    assert.strictEqual(denied.status, 403);
    const short = await call(`repairs/${t}/create-adjustment`, 'POST', { reason: 'قصير' }, sid);
    assert.strictEqual(short.status, 400);
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_tickets WHERE original_repair_id=?', t), 2);
  });
});

test('generate-invoice: أجرة+قطع-خصم+ضريبة، مرة واحدة، العداد لا يضيع على فشل', async () => {
  await fresh(async ({ call, sid, ticket, ticketPart, payment, one, count }) => {
    const t = ticket({ total_cost: 1000 });
    ticketPart(t, { qty: 1, unit_price: 600 });
    ticketPart(t, { part_id: 2, qty: 2, unit_cost: 100, unit_price: 250, status: 'cancelled' });
    payment(t, { amount: 400 });

    const bad = await call(`repairs/${t}/generate-invoice`, 'POST', { discount: 99999 }, sid);
    assert.strictEqual(bad.status, 400);
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_invoices WHERE ticket_id=?', t), 0);

    const r = await call(`repairs/${t}/generate-invoice`, 'POST', { discount: 100, tax: 50 }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.invoice_no, 'REP-000001');
    assert.strictEqual(r.body.total, 950); // (400 أجرة + 600 قطع) - 100 + 50
    assert.strictEqual(r.body.paid_total, 400);
    assert.strictEqual(r.body.remaining, 550);
    const inv = one('SELECT * FROM repair_invoices WHERE id = ?', r.body.invoice_id);
    assert.strictEqual(inv.subtotal_labor, 400);
    assert.strictEqual(inv.subtotal_parts, 600);
    assert.strictEqual(count('SELECT COUNT(*) n FROM repair_invoice_items WHERE invoice_id=?', inv.id), 2);

    const dup = await call(`repairs/${t}/generate-invoice`, 'POST', {}, sid);
    assert.strictEqual(dup.status, 400);
    assert.strictEqual(one("SELECT last_number FROM invoice_counters WHERE type='repair' AND branch_id=1").last_number, 1);
  });
});

test('parts/cancel + parts/price: محجوزة فقط، تحت التكلفة للمدير، لا كتابة على الرفض', async () => {
  await fresh(async ({ call, sid, sidCash, ticket, ticketPart, one, count }) => {
    const t = ticket();
    const tp1 = ticketPart(t);
    const tp2 = ticketPart(t, { part_id: 2, unit_cost: 100, unit_price: 250 });

    const unchanged = await call(`repairs/${t}/parts/price`, 'POST',
      { ticket_part_id: tp1, unit_price: 600 }, sidCash);
    assert.strictEqual(unchanged.body.unchanged, true);

    const below = await call(`repairs/${t}/parts/price`, 'POST',
      { ticket_part_id: tp1, unit_price: 200 }, sidCash);
    assert.strictEqual(below.status, 403);
    assert.strictEqual(one('SELECT unit_price FROM repair_ticket_parts WHERE id=?', tp1).unit_price, 600);

    const priced = await call(`repairs/${t}/parts/price`, 'POST',
      { ticket_part_id: tp1, unit_price: 200 }, sid);
    assert.strictEqual(priced.status, 200);
    assert.strictEqual(priced.body.below_cost, true);

    const cancel = await call(`repairs/${t}/parts/cancel`, 'POST', { ticket_part_id: tp2 }, sidCash);
    assert.strictEqual(cancel.status, 200, JSON.stringify(cancel.body));
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tp2).status, 'cancelled');
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=2').qty, 3); // الحجز لم يخصم
    assert.strictEqual(count("SELECT COUNT(*) n FROM repair_parts_movements WHERE ticket_id=? AND type='cancel_reserve'", t), 1);

    const again = await call(`repairs/${t}/parts/cancel`, 'POST', { ticket_part_id: tp2 }, sid);
    assert.strictEqual(again.status, 400);
    const priceCancelled = await call(`repairs/${t}/parts/price`, 'POST',
      { ticket_part_id: tp2, unit_price: 300 }, sid);
    assert.strictEqual(priceCancelled.status, 400);
  });
});

test('parts/damaged هالك عادي + استرداد: خصم مخزون وإجمالي، إعادة إرسال idempotent', async () => {
  await fresh(async ({ call, sid, ticket, ticketPart, one, count }) => {
    const t = ticket({ total_cost: 1000 });
    const tp = ticketPart(t, { qty: 2, unit_cost: 300, unit_price: 600 });

    const over = await call(`repairs/${t}/parts/damaged`, 'POST',
      { ticket_part_id: tp, refund: true, refund_amount: 9999, refund_wallet_type: 'cash' }, sid);
    assert.strictEqual(over.status, 400);
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tp).status, 'reserved');
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=1').qty, 5);

    const r = await call(`repairs/${t}/parts/damaged`, 'POST',
      { ticket_part_id: tp, refund: true, refund_amount: 1200, refund_wallet_type: 'mobile_wallet' }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.loss_amount, 600);
    assert.strictEqual(r.body.refund_created, true);
    assert.strictEqual(r.body.new_total_cost, 0);
    assert.strictEqual(r.body.charge_to, 'shop');
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=1').qty, 3);
    const refundRow = one("SELECT * FROM repair_payments WHERE ticket_id=? AND kind='refund'", t);
    assert.strictEqual(refundRow.amount, 1200);
    assert.strictEqual(refundRow.wallet_id, 11); // الافتراضية لنوعها

    const again = await call(`repairs/${t}/parts/damaged`, 'POST',
      { ticket_part_id: tp, refund: true, refund_amount: 1200, refund_wallet_type: 'cash', charge_to: 'shop' }, sid);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.already_damaged, true);
    assert.strictEqual(again.body.refund_created, false);
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=1').qty, 3); // لا خصم مكرر
    assert.strictEqual(count("SELECT COUNT(*) n FROM repair_payments WHERE ticket_id=? AND kind='refund'", t), 1);

    const switchCharge = await call(`repairs/${t}/parts/damaged`, 'POST',
      { ticket_part_id: tp, charge_to: 'technician' }, sid);
    assert.strictEqual(switchCharge.status, 409);
  });
});

test('parts/damaged مخزون أقل من المحجوز: رفض بلا أي كتابة جزئية', async () => {
  await fresh(async ({ call, sid, ticket, ticketPart, one, d }) => {
    const t = ticket();
    const tp = ticketPart(t, { qty: 2 });
    d.prepare('UPDATE repair_parts SET qty = 1 WHERE id = 1').run();
    const r = await call(`repairs/${t}/parts/damaged`, 'POST', { ticket_part_id: tp }, sid);
    assert.strictEqual(r.status, 409, JSON.stringify(r.body));
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tp).status, 'reserved');
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=1').qty, 1);
    assert.strictEqual(one('SELECT COUNT(*) n FROM repair_parts_movements WHERE ticket_id=?', t).n, 0);
  });
});

test('damage-charge: خصم على الفني وتعديله والتراجع، والمحجوز لمرتب لا يُلمس', async () => {
  await fresh(async ({ call, sid, sidCash, ticket, ticketPart, one, d }) => {
    const t = ticket({ assigned_tech_id: 1, assigned_tech_name: 'سارة الفنية' });
    const tp = ticketPart(t, { qty: 1, unit_cost: 300, unit_price: 600 });

    // الكاشير بلا employees/write
    const denied = await call(`repairs/${t}/parts/damaged`, 'POST',
      { ticket_part_id: tp, charge_to: 'technician' }, sidCash);
    assert.strictEqual(denied.status, 403);
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tp).status, 'reserved');

    const r = await call(`repairs/${t}/parts/damaged`, 'POST',
      { ticket_part_id: tp, charge_to: 'technician' }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.charge_to, 'technician');
    assert.strictEqual(r.body.damage_charge.amount, 300); // الافتراضي = التكلفة
    assert.strictEqual(r.body.damage_charge.status, 'pending');
    assert.strictEqual(r.body.damage_charge.can_undo, true);

    const edit = await call(`repairs/${t}/parts/damage-charge`, 'POST',
      { ticket_part_id: tp, charge_to: 'technician', charge_amount: 200 }, sid);
    assert.strictEqual(edit.body.changed, true);
    assert.strictEqual(edit.body.damage_charge.amount, 200);

    const undo = await call(`repairs/${t}/parts/damage-charge`, 'POST',
      { ticket_part_id: tp, charge_to: 'shop' }, sid);
    assert.strictEqual(undo.body.charge_to, 'shop');
    assert.strictEqual(undo.body.damage_charge, null);

    const recharge = await call(`repairs/${t}/parts/damage-charge`, 'POST',
      { ticket_part_id: tp, charge_to: 'technician', charge_amount: 150 }, sid);
    assert.strictEqual(recharge.body.damage_charge.amount, 150);

    // محجوز لمرتب معلّق → التراجع 409 والخصم باقٍ
    d.prepare(`INSERT INTO employee_salaries (employee_id, month, year, base_salary, net_salary, payment_status, branch_id)
               VALUES (1, 12, 2026, 5000, 5000, 'pending', 1)`).run();
    const salId = one('SELECT MAX(id) id FROM employee_salaries').id;
    d.prepare('UPDATE employee_deductions SET applied_salary_id = ? WHERE repair_ticket_part_id = ?')
      .run(salId, tp);
    const blocked = await call(`repairs/${t}/parts/damage-charge`, 'POST',
      { ticket_part_id: tp, charge_to: 'shop' }, sid);
    assert.strictEqual(blocked.status, 409);
    assert.strictEqual(one('SELECT amount FROM employee_deductions WHERE repair_ticket_part_id=?', tp).amount, 150);
  });
});

test('redeem-loyalty: تقليم على السقف والمتبقي، خصم ثابت، مرة واحدة فقط', async () => {
  await fresh(async ({ call, sid, ticket, payment, one, d }) => {
    const t = ticket({ total_cost: 1000, discount_type: 'percentage', discount_value: 10 });
    payment(t, { amount: 400 });
    d.prepare(`INSERT INTO loyalty_transactions (client_id, kind, points, branch_id)
               VALUES (1, 'earn', 1000, 1)`).run();

    const disabled = await call(`repairs/${t}/redeem-loyalty`, 'POST', { points: 100 }, sid);
    assert.strictEqual(disabled.status, 400);

    d.prepare(`INSERT INTO settings (branch_id, key, value, category) VALUES
      (0,'loyaltyEnabled','true','loyalty'),(0,'loyaltyPointValueEgp','0.5','loyalty'),
      (0,'loyaltyMaxRedeemPercent','50','loyalty'),(0,'loyaltyMinRedeemPoints','10','loyalty')`).run();

    // الصافي 900، المتبقي 500، السقف 50% = 450 → 900 نقطة × 0.5
    const r = await call(`repairs/${t}/redeem-loyalty`, 'POST', { points: 10000 }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.points, 900);
    assert.strictEqual(r.body.value, 450);
    assert.strictEqual(r.body.clamped, true);
    assert.strictEqual(r.body.balance, 100);
    assert.strictEqual(r.body.final_total, 450);
    assert.strictEqual(r.body.remaining, 50);
    const row = one('SELECT discount_type, discount_value FROM repair_tickets WHERE id=?', t);
    assert.strictEqual(row.discount_type, 'fixed');
    assert.strictEqual(row.discount_value, 550); // 100 خصم سابق + 450 نقاط

    const again = await call(`repairs/${t}/redeem-loyalty`, 'POST', { points: 10 }, sid);
    assert.strictEqual(again.status, 409);
    assert.strictEqual(one('SELECT COALESCE(SUM(points),0) s FROM loyalty_transactions WHERE client_id=1').s, 100);
  });
});

test('PUT payments/:id: تعديل مبلغ ومحفظة، سقف الإجمالي، استرداد/آجل/يوم مقفول مرفوضة', async () => {
  await fresh(async ({ call, sid, ticket, payment, one, d }) => {
    const t = ticket({ total_cost: 1000 });
    const p1 = payment(t, { amount: 400 });
    const p2 = payment(t, { amount: 300, kind: 'partial' });

    const over = await call(`repairs/${t}/payments/${p1}`, 'PUT',
      { amount: 800, wallet_type: 'cash', wallet_id: 10 }, sid);
    assert.strictEqual(over.status, 400);
    assert.strictEqual(one('SELECT amount FROM repair_payments WHERE id=?', p1).amount, 400);

    const badWallet = await call(`repairs/${t}/payments/${p1}`, 'PUT',
      { amount: 500, wallet_type: 'bank', wallet_id: 10 }, sid);
    assert.strictEqual(badWallet.status, 400);

    const ok = await call(`repairs/${t}/payments/${p1}`, 'PUT',
      { amount: 500, wallet_type: 'mobile_wallet', wallet_id: 11 }, sid);
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
    const edited = one('SELECT * FROM repair_payments WHERE id=?', p1);
    assert.strictEqual(edited.amount, 500);
    assert.strictEqual(edited.wallet_type, 'mobile_wallet');
    assert.strictEqual(edited.wallet_id, 11);

    const refundRow = payment(t, { kind: 'refund', amount: 50 });
    const editRefund = await call(`repairs/${t}/payments/${refundRow}`, 'PUT', { amount: 60 }, sid);
    assert.strictEqual(editRefund.status, 400);
    const deferred = payment(t, { kind: 'partial', amount: 10, method: 'deferred' });
    const editDeferred = await call(`repairs/${t}/payments/${deferred}`, 'PUT', { amount: 20 }, sid);
    assert.strictEqual(editDeferred.status, 400);

    // تقفيل يوم يشمل الدفعة → 409 حتى للمدير
    d.prepare(`INSERT INTO repair_day_closings (closing_date, closed_at, closed_by, branch_id)
               VALUES (date('now','localtime'), datetime('now','localtime','+1 hour'), 'owner', 1)`).run();
    const closed = await call(`repairs/${t}/payments/${p2}`, 'PUT', { amount: 250 }, sid);
    assert.strictEqual(closed.status, 409);
    assert.strictEqual(one('SELECT amount FROM repair_payments WHERE id=?', p2).amount, 300);
  });
});

test('refund كامل: كاش بحد المحصّل + إلغاء دين + قطع + عمولة + نقاط', async () => {
  await fresh(async ({ call, sid, ticket, ticketPart, payment, one, count, d }) => {
    const t = ticket({
      status: 'delivered', total_cost: 1000, assigned_tech_id: 1,
      assigned_tech_name: 'سارة الفنية',
      delivered_at: d.prepare("SELECT datetime('now','localtime') t").get().t,
    });
    const tpReturn = ticketPart(t, { qty: 1, status: 'consumed' });
    const tpLoss = ticketPart(t, { part_id: 2, qty: 1, unit_cost: 100, unit_price: 250, status: 'deducted' });
    payment(t, { amount: 600, kind: 'partial' });
    d.prepare(`INSERT INTO technician_commissions
      (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, branch_id)
      VALUES (1,'سارة الفنية',?,'R-X',1000,400,10,40,'commission','pending',1)`).run(t);
    d.prepare(`INSERT INTO loyalty_transactions (client_id, kind, points, ref_type, ref_id, branch_id)
               VALUES (1,'earn',20,'repair_ticket',?,1),(1,'redeem',-5,'repair_ticket',?,1)`)
      .run(String(t), String(t));

    // قرار لقطعة مجهولة → رفض بلا أي كتابة
    const badDecision = await call(`repairs/${t}/refund`, 'POST', {
      reason: 'الجهاز رجع بنفس العطل', refund_amount: 1000,
      parts_decisions: [{ part_id: 9999, action: 'return' }],
    }, sid);
    assert.strictEqual(badDecision.status, 400);
    assert.strictEqual(one('SELECT status FROM repair_tickets WHERE id=?', t).status, 'delivered');
    assert.strictEqual(count("SELECT COUNT(*) n FROM repair_payments WHERE ticket_id=? AND kind='refund'", t), 0);

    const over = await call(`repairs/${t}/refund`, 'POST',
      { reason: 'سبب', refund_amount: 1001 }, sid);
    assert.strictEqual(over.status, 400);

    const r = await call(`repairs/${t}/refund`, 'POST', {
      reason: 'الجهاز رجع بنفس العطل', refund_amount: 1000,
      refund_wallet_type: 'cash', refund_wallet_id: 10,
      parts_decisions: [
        { part_id: tpReturn, action: 'return' },
        { part_id: tpLoss, action: 'loss' },
      ],
    }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.cash_refund, 600);
    assert.strictEqual(r.body.debt_cancelled, 400);
    assert.strictEqual(one('SELECT status FROM repair_tickets WHERE id=?', t).status, 'refunded');
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=1').qty, 6); // رجعت
    assert.strictEqual(one('SELECT qty FROM repair_parts WHERE id=2').qty, 3); // خسارة
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tpReturn).status, 'returned');
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tpLoss).status, 'lost');
    assert.strictEqual(one("SELECT status FROM technician_commissions WHERE ticket_id=? AND entry_type='commission'", t).status, 'reversed');
    // نقاط: كسب 20 اتعكس، والمستبدلة 5 رجعت → الصافي 0
    assert.strictEqual(one('SELECT COALESCE(SUM(points),0) s FROM loyalty_transactions WHERE client_id=1').s, 0);

    const again = await call(`repairs/${t}/refund`, 'POST',
      { reason: 'تاني', refund_amount: 10 }, sid);
    assert.strictEqual(again.status, 400);
  });
});

test('refund آجل بلا تحصيل: إلغاء دين فقط وبلا صف استرداد كاش', async () => {
  await fresh(async ({ call, sid, ticket, one, count, d }) => {
    const t = ticket({
      status: 'delivered', total_cost: 800,
      discount_type: 'fixed', discount_value: 100,
      delivered_at: d.prepare("SELECT datetime('now','localtime') t").get().t,
    });
    const r = await call(`repairs/${t}/refund`, 'POST',
      { reason: 'إلغاء بعد التسليم الآجل', refund_amount: 700 }, sid);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.cash_refund, 0);
    assert.strictEqual(r.body.debt_cancelled, 700);
    assert.strictEqual(count("SELECT COUNT(*) n FROM repair_payments WHERE ticket_id=? AND kind='refund'", t), 0);
    assert.strictEqual(one('SELECT status FROM repair_tickets WHERE id=?', t).status, 'refunded');
  });
});

test('عزل الفروع: تذكرة فرع آخر تُقرأ غير موجودة في الأفعال التسعة كلها', async () => {
  await fresh(async ({ call, sid, ticket, ticketPart, payment }) => {
    const t2 = ticket({ branch_id: 2, client_id: 2, status: 'delivered', total_cost: 500 });
    const tp2 = ticketPart(t2, { part_id: 3, branch_id: 2, status: 'damaged', unit_cost: 50, unit_price: 90 });
    const pay2 = payment(t2, { branch_id: 2, wallet_id: 20 });
    const cases = [
      [`repairs/${t2}/create-adjustment`, 'POST', { reason: 'سبب تعديل طويل كفاية' }],
      [`repairs/${t2}/generate-invoice`, 'POST', {}],
      [`repairs/${t2}/parts/cancel`, 'POST', { ticket_part_id: tp2 }],
      [`repairs/${t2}/parts/price`, 'POST', { ticket_part_id: tp2, unit_price: 100 }],
      [`repairs/${t2}/parts/damaged`, 'POST', { ticket_part_id: tp2 }],
      [`repairs/${t2}/parts/damage-charge`, 'POST', { ticket_part_id: tp2, charge_to: 'shop' }],
      [`repairs/${t2}/redeem-loyalty`, 'POST', { points: 10 }],
      [`repairs/${t2}/refund`, 'POST', { reason: 'سبب', refund_amount: 100 }],
      [`repairs/${t2}/payments/${pay2}`, 'PUT', { amount: 100 }],
    ];
    for (const [route, method, body] of cases) {
      const r = await call(route, method, body, sid);
      assert.strictEqual(r.status, 404, `${route} -> ${r.status} ${JSON.stringify(r.body)}`);
    }
  });
});

test('قفل الفترة: مرتجع/إلغاء حجز على يوم مقفول مرفوض لغير المدير', async () => {
  await fresh(async ({ call, sid, sidCash, ticket, ticketPart, one, d }) => {
    const deliveredAt = d.prepare("SELECT datetime('now','localtime','-2 days') t").get().t;
    const t = ticket({ status: 'delivered', total_cost: 500, delivered_at: deliveredAt });
    const tp = ticketPart(t, { status: 'reserved' });
    d.prepare(`INSERT INTO repair_day_closings (closing_date, closed_at, closed_by, branch_id)
               VALUES (date('now','localtime','-1 day'), datetime('now','localtime','-1 day'), 'owner', 1)`).run();

    const refund = await call(`repairs/${t}/refund`, 'POST',
      { reason: 'مرتجع', refund_amount: 100 }, sidCash);
    assert.strictEqual(refund.status, 409);
    const cancel = await call(`repairs/${t}/parts/cancel`, 'POST', { ticket_part_id: tp }, sidCash);
    assert.strictEqual(cancel.status, 403);
    assert.strictEqual(one('SELECT status FROM repair_tickets WHERE id=?', t).status, 'delivered');
    assert.strictEqual(one('SELECT status FROM repair_ticket_parts WHERE id=?', tp).status, 'reserved');

    // المدير معفى من قفل التذكرة (هو من يعيد فتح اليوم)
    const adminCancel = await call(`repairs/${t}/parts/cancel`, 'POST', { ticket_part_id: tp }, sid);
    assert.strictEqual(adminCancel.status, 200, JSON.stringify(adminCancel.body));
  });
});
