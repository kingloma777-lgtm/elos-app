'use strict';

/**
 * B1 — تطابق رصيد العميل مع التعريف الكانوني (db.js:967-1002).
 *
 * ما كان قبل الإصلاح: `ClientBackend._balance` كان يجمع بندين فقط
 *   SUM(MAX(sell_price − discount − paid_now, 0)) + SUM(MAX(total_price − paid_amount, 0))
 * أي أنه يُسقط: الرصيد الافتتاحي، الرسوم الإضافية، قطع صيانة نقطة البيع،
 * تذاكر الصيانة، التحويلات المالية، التسويات، وخصم التحصيلات من
 * `safe_transactions` و`cash_ledger`. النتيجة: رقم في شاشة العملاء يخالف
 * الرقم في الكشف والتنبيهات لنفس العميل.
 *
 * ما يقيسه هذا الملف:
 *   t-B1-1  الرصيد = مجموع البنود الأحد عشر، محسوبًا في JS مستقلاً عن SQL
 *   t-B1-2  حصة الصف غير المرتجعة تُطبَّق (quantity 4، returned 2 ⇒ ×0.5)
 *   t-B1-3  الفرق عن المعادلة القديمة (بندين) ظاهر — أي أن الإصلاح يعمل
 *   t-B1-4  عدد الفواتير = أربعة بنود لا بندان (db.js:12784)
 *   t-B1-5  القائمة تستخدم نفس التعريف (لا مسار ثانٍ للرقم نفسه)
 *
 * كل رقم متوقّع مكتوب صريحًا في الاختبار، لا يُشتق من الكود المُختبَر.
 */

const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ClientBackend } = require('../src/backend/clients');
const { clientBalanceSQL } = require('../src/main/balance-sql');
const { tempDir, dbPaths, cleanup } = require('./helpers');

/**
 * ينشئ قاعدة معزولة، يزرع عميلاً واحدًا تغطّي صفوفه البنود الأحد عشر كلها،
 * ويمرّر `{app, clients, clientId, conn}` إلى الاختبار.
 */
function withFixture(fn) {
  const dir = tempDir('elos-balance-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  const clients = new ClientBackend({ db: app });
  slice.provision();
  const conn = app.db;

  try {
    // ── أطراف علاقات لا بد منها (FK) ──────────────────────────────
    conn.prepare("INSERT INTO devices (type, model, condition, status) VALUES ('Apple','iPhone 13','used','sold')").run();
    const deviceId = Number(conn.prepare('SELECT last_insert_rowid() AS id').get().id);
    conn.prepare("INSERT INTO accessories (name, sale_price) VALUES ('كابل', 40)").run();
    const accId = Number(conn.prepare('SELECT last_insert_rowid() AS id').get().id);
    conn.prepare("INSERT INTO repair_parts (name, unit_cost, qty) VALUES ('شاشة', 100, 10)").run();
    const partId = Number(conn.prepare('SELECT last_insert_rowid() AS id').get().id);

    // ── العميل ───────────────────────────────────────────────────
    conn.prepare("INSERT INTO clients (name, phone, opening_balance, is_active) VALUES ('عميل الرصيد','01000000001',100,1)").run();
    const clientId = Number(conn.prepare('SELECT last_insert_rowid() AS id').get().id);

    // ── البند ٢: مبيعات — مكتملة تُحسب، مرتجعة وملغاة بصفر ────────
    const sale = conn.prepare(
      `INSERT INTO sales (device_id, client_id, sell_price, discount, extra_fees, paid_now, status, invoice_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    sale.run(deviceId, clientId, 1000, 50, 30, 200, 'completed', 'S-1');  // 780
    sale.run(deviceId, clientId, 500, 0, 0, 100, 'returned', 'S-2');       // 0
    sale.run(deviceId, clientId, 300, 0, 0, 0, 'cancelled', 'S-3');        // 0

    // ── البند ٣: إكسسوارات — حصة غير المرتجع ──────────────────────
    const am = conn.prepare(
      `INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after,
                                        total_price, paid_amount, status, returned_quantity, client_id, invoice_number)
       VALUES (?, 'sale', ?, 10, 6, ?, ?, ?, ?, ?, ?)`
    );
    am.run(accId, 4, 400, 100, 'completed', 2, clientId, 'A-1');   // (300) × (1 − 2/4) = 150
    am.run(accId, 4, 200, 0, 'returned', 0, clientId, 'A-2');      // مستثنى: status = returned
    am.run(accId, 1, 100, 100, 'completed', 0, clientId, 'A-3');   // مستثنى: (total − paid) = 0

    // ── البند ٤: قطع صيانة نقطة البيع ─────────────────────────────
    const rps = conn.prepare(
      `INSERT INTO repair_parts_pos_sales (part_id, quantity, total_price, paid_amount, status, returned_quantity, client_id)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    );
    rps.run(partId, 2, 200, 50, 'completed', clientId);   // 150
    rps.run(partId, 1, 300, 0, 'returned', clientId);     // 0

    // ── البند ٥: تحويلات مالية ────────────────────────────────────
    conn.prepare(
      "INSERT INTO money_transfers (transfer_type, direction, transfer_amount, commission, client_id) VALUES ('cash','deposit',250,10,?)"
    ).run(clientId);                                       // 260

    // ── البند ٦: تذاكر صيانة ──────────────────────────────────────
    const ticket = conn.prepare(
      `INSERT INTO repair_tickets (ticket_no, client_id, customer_name, issue_description, status,
                                   total_cost, discount_type, discount_value, cancel_pending, ledger_defer)
       VALUES (?, ?, 'عميل الرصيد', 'عطل', ?, ?, ?, ?, ?, ?)`
    );
    ticket.run('T-1', clientId, 'delivered', 500, null, 0, 0, 0);      // 500 − (100 − 20) = 420
    ticket.run('T-2', clientId, 'cancelled', 700, null, 0, 0, 0);      // مستثنى: ملغاة
    ticket.run('T-3', clientId, 'in_repair', 800, null, 0, 0, 1);      // مستثنى: مؤجّلة وغير مسلَّمة
    ticket.run('T-4', clientId, 'in_repair', 200, 'percentage', 10, 0, 0); // 180
    ticket.run('T-5', clientId, 'delivered', 300, 'fixed', 50, 1, 0);  // مستثنى: cancel_pending
    const t1 = Number(conn.prepare("SELECT id FROM repair_tickets WHERE ticket_no='T-1'").get().id);
    const t5 = Number(conn.prepare("SELECT id FROM repair_tickets WHERE ticket_no='T-5'").get().id);
    conn.prepare("INSERT INTO repair_payments (ticket_id, kind, amount) VALUES (?, 'partial', 100)").run(t1);
    conn.prepare("INSERT INTO repair_payments (ticket_id, kind, amount) VALUES (?, 'refund', 20)").run(t1);
    conn.prepare("INSERT INTO repair_payments (ticket_id, kind, amount) VALUES (?, 'deposit', 999)").run(t5);

    // ── البندان ٧ و٩: تحصيلات ومدفوعات في safe_transactions ───────
    const st = conn.prepare(
      "INSERT INTO safe_transactions (type, amount, reference_type, reference_id, deleted_at) VALUES ('deposit', ?, ?, ?, ?)"
    );
    st.run(60, 'client_payment', clientId, null);          // −60
    st.run(40, 'client_payment', clientId, '2026-01-01');  // محذوفة: لا تُحسب
    st.run(15, 'client_payout', clientId, null);           // +15

    // ── البند ٨: تحصيل قديم في cash_ledger ────────────────────────
    conn.prepare("INSERT INTO cash_ledger (kind, amount, ref) VALUES ('in', 25, ?)").run(`client_payment_${clientId}`); // −25

    // ── البند ١٠: تسويات ─────────────────────────────────────────
    conn.prepare('INSERT INTO client_adjustments (client_id, amount, deleted_at) VALUES (?, 40, NULL)').run(clientId);      // +40
    conn.prepare("INSERT INTO client_adjustments (client_id, amount, deleted_at) VALUES (?, 10, '2026-01-01')").run(clientId); // محذوفة

    return fn({ app, conn, clients, clientId, dir, dbPath });
  } finally {
    app.close();
    cleanup(dir);
  }
}

/**
 * المجموع المتوقّع — مكتوب صريحًا، مشتقًّا من قيم الزرع أعلاه لا من الاستعلام.
 *
 *   100  افتتاحي
 * + 780  مبيعات مكتملة (1000 − 50 + 30 − 200)
 * + 150  إكسسوار (400 − 100) × (1 − 2/4)
 * + 150  قطع صيانة (200 − 50)
 * + 260  تحويل (250 + 10)
 * + 420  تذكرة T-1 (500 − 100 + 20)
 * + 180  تذكرة T-4 (200 × 0.9)
 * −  60  تحصيل safe_transactions
 * −  25  تحصيل cash_ledger
 * +  15  مدفوعة للعميل
 * +  40  تسوية
 * ─────
 * 2010
 */
const EXPECTED_BALANCE = 2010;

test('t-B1-1 الرصيد يساوي مجموع البنود الأحد عشر (2010)', () => {
  withFixture(({ clients, clientId }) => {
    assert.strictEqual(clients._balance(clientId), EXPECTED_BALANCE);
  });
});

test('t-B1-1b الرصيد في القائمة مطابق للرصيد في «فتح عميل»', () => {
  withFixture(({ clients, clientId }) => {
    const row = clients.list().find((c) => c.clientId === clientId);
    assert.ok(row, 'العميل يجب أن يظهر في القائمة');
    assert.strictEqual(row.balance, EXPECTED_BALANCE);
    assert.strictEqual(clients.get(clientId).balance, EXPECTED_BALANCE);
  });
});

test('t-B1-2 حصة الصف غير المرتجعة تُطبَّق: (4، مرتجع 2) ⇒ نصف الآجل', () => {
  withFixture(({ conn, clients, clientId }) => {
    // البند وحده: 400 − 100 = 300 آجل، نصفه 150. نتحقق بإسقاط بقية البنود.
    conn.prepare('DELETE FROM sales WHERE client_id = ?').run(clientId);
    conn.prepare('DELETE FROM repair_parts_pos_sales WHERE client_id = ?').run(clientId);
    conn.prepare('DELETE FROM money_transfers WHERE client_id = ?').run(clientId);
    conn.prepare('DELETE FROM repair_tickets WHERE client_id = ?').run(clientId);
    conn.prepare('DELETE FROM safe_transactions WHERE reference_id = ?').run(clientId);
    conn.prepare('DELETE FROM cash_ledger WHERE ref = ?').run(`client_payment_${clientId}`);
    conn.prepare('DELETE FROM client_adjustments WHERE client_id = ?').run(clientId);
    // الباقي: 100 افتتاحي + 150 إكسسوار
    assert.strictEqual(clients._balance(clientId), 250);
  });
});

test('t-B1-3 المعادلة القديمة (بندان) كانت تعطي رقمًا آخر — الإصلاح يعمل', () => {
  withFixture(({ conn, clients, clientId }) => {
    // نفس صيغة `_balance` قبل B1، على نفس البيانات
    const dev = conn.prepare(
      `SELECT COALESCE(SUM(MAX(sell_price - discount - paid_now, 0)), 0) v
         FROM sales WHERE client_id = ? AND status = 'completed'`
    ).get(clientId);
    const acc = conn.prepare(
      `SELECT COALESCE(SUM(MAX(total_price - paid_amount, 0)), 0) v
         FROM accessory_movements WHERE client_id = ? AND type = 'sale'`
    ).get(clientId);
    const old = Math.round((Number(dev.v) + Number(acc.v)) * 100) / 100;

    // القديمة: 750 (بلا الرسوم الإضافية 30) + 500 (تشمل المرتجع 200 والمسدَّد 0)
    // = 1250 — بينما الصحيح 2010. الفرق 760 يظهر في كل عميل له هذه البنود.
    assert.strictEqual(old, 1250);
    assert.strictEqual(clients._balance(clientId), 2010);
    assert.notStrictEqual(old, clients._balance(clientId),
      'لو تطابق الرقمان فإما أن الزرع لا يغطي البنود أو أن الإصلاح لم يُطبَّق');
  });
});

test('t-B1-4 عدد الفواتير أربعة بنود لا بندان (db.js:12784)', () => {
  withFixture(({ clients, clientId }) => {
    // نسخة الصف الواحد (db.js:12784-12790) تستثني المرتجع من الإكسسوارات
    // وقطع الصيانة: مبيعات 1 · إكسسوار 2 · قطع 1 · تذاكر 2 = 6
    assert.strictEqual(clients._invoiceCount(clientId), 6);

    // نسخة القائمة (db.js:12819-12834) **لا** تستثني المرتجع — فرق قائم في
    // الأصل نفسه، منقول كما هو: إكسسوار 3 · قطع 2 ⇒ 1+3+2+2 = 8
    const row = clients.list().find((c) => c.clientId === clientId);
    assert.strictEqual(row.invoiceCount, 8);
  });
});

test('t-B1-5 التعريف المشترك هو نفسه في الواجهات والقائمة (نصًّا واحدًا)', () => {
  withFixture(({ conn, clients, clientId }) => {
    // تشغيل التعريف المشترك مباشرة يجب أن يعطي رقم `_balance` نفسه
    const direct = conn.prepare(
      `SELECT ${clientBalanceSQL('c')} AS v FROM clients c WHERE c.id = ?`
    ).get(clientId);
    assert.strictEqual(Math.round(Number(direct.v) * 100) / 100, clients._balance(clientId));
  });
});

test('t-B1-6 عميل بلا أي حركة: الرصيد = الافتتاحي، والعدد = صفر', () => {
  withFixture(({ conn, clients }) => {
    conn.prepare("INSERT INTO clients (name, opening_balance, is_active) VALUES ('بلا حركة', 75.5, 1)").run();
    const id = Number(conn.prepare('SELECT last_insert_rowid() AS id').get().id);
    assert.strictEqual(clients._balance(id), 75.5);
    assert.strictEqual(clients._invoiceCount(id), 0);
  });
});
