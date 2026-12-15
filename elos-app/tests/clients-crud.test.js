'use strict';

/**
 * 👤 العملاء — التعديل والحذف والاستيراد الجماعي.
 *
 * المرجع: `D:\elos-full\db.js` — 13047 (update) · 13125 (delete) ·
 * 12978 (bulk-import).
 *
 * ما تحرسه هذه المجموعة — حالة القاعدة:
 *   · **الحقول المُرسلة وحدها تتغيّر**، و`rev` يزيد واحدًا في كل تعديل.
 *   · **`expected_rev` القديم يرفض الحفظ 409** — حفظ من جلسة فتحت نسخة قديمة
 *     لا يدوس تعديل جلسة أخرى.
 *   · **الهاتف فريد** بين النشطين، وتغييره إلى رقم عميل آخر مرفوض.
 *   · **الحذف ناعم إن كانت له مبيعات** (والسجل يبقى، والفاتورة لا تفقد
 *     مرجعها)، **وفعلي إن لم تكن** — ومع الحذف الفعلي تُمحى تسوياته.
 *   · **الحذف الناعم يخرج شاهدًا سحابيًا** لأن `syncClients` تفلتر
 *     `is_active = 1`، فلا يعرف الموبايل بالحذف بدونه.
 *   · **الاستيراد لا يُفشِل الملف لسطر واحد**: عدّادات خمسة، والفاشل في
 *     `errors`، والباقي يمرّ.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { ClientBackend } = require('../src/backend/clients');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-clcrud-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const clients = new ClientBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, clients, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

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
    return await fn({ app, d, call, sid });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-CL-1: التعديل يغيّر المُرسل وحده ويزيد rev', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('clients-add', 'POST', { name: 'أحمد علي', phone: '01001234567', address: 'طنطا' });
    assert.strictEqual(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id || created.body.client?.id;

    const res = await call('clients-update', 'POST', { id, name: 'أحمد علي حسن', category: 'vip' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.ok, true);
    assert.strictEqual(res.body.rev, 1);

    const row = d.prepare('SELECT * FROM clients WHERE id = ?').get(id);
    assert.strictEqual(row.name, 'أحمد علي حسن');
    assert.strictEqual(row.category, 'vip');
    assert.strictEqual(row.phone, '01001234567', 'الهاتف لم يُرسل فيبقى');
    assert.strictEqual(row.address, 'طنطا', 'العنوان لم يُرسل فيبقى');
    assert.strictEqual(row.rev, 1);

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'CLIENT_UPDATE'").get().n;
    assert.strictEqual(audit, 1);
  });
});

test('t-CL-2: هاتف مكرّر وrev قديم مرفوضان', async () => {
  await fresh(async ({ d, call }) => {
    const a = await call('clients-add', 'POST', { name: 'عميل أ', phone: '01111111111' });
    const b = await call('clients-add', 'POST', { name: 'عميل ب', phone: '01222222222' });
    const idA = a.body.id || a.body.client?.id;
    const idB = b.body.id || b.body.client?.id;

    const dup = await call('clients-update', 'POST', { id: idA, phone: '01222222222' });
    assert.strictEqual(dup.status, 400, JSON.stringify(dup.body));
    assert.match(dup.body.error, /مسجل لعميل آخر/);

    // تعديلان متتاليان: الثاني بـrev قديم يُرفض.
    const first = await call('clients-update', 'POST', { id: idB, name: 'عميل ب ١', expected_rev: 0 });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    assert.strictEqual(first.body.rev, 1);

    const stale = await call('clients-update', 'POST', { id: idB, name: 'عميل ب ٢', expected_rev: 0 });
    assert.strictEqual(stale.status, 409, JSON.stringify(stale.body));
    assert.match(stale.body.error, /اتعدّل من جلسة تانية/);
    assert.strictEqual(d.prepare('SELECT name FROM clients WHERE id = ?').get(idB).name, 'عميل ب ١');

    const missing = await call('clients-update', 'POST', { id: 999, name: 'x' });
    assert.strictEqual(missing.status, 404);
  });
});

test('t-CL-3: الحذف ناعم مع المبيعات وفعلي بدونها — مع شواهد المزامنة', async () => {
  await fresh(async ({ d, call }) => {
    const withSales = await call('clients-add', 'POST', { name: 'عميل عليه فاتورة' });
    const noSales = await call('clients-add', 'POST', { name: 'عميل فاضي' });
    const idWith = withSales.body.id || withSales.body.client?.id;
    const idWithout = noSales.body.id || noSales.body.client?.id;

    // جدول `sales` عندهم للبيع بجهاز: `device_id` مفتاح خارجي إلزامي،
    // و`sell_price` إلزامي — فالجهاز يُزرع أولًا.
    d.prepare("INSERT INTO devices (id, type, model, status, branch_id) VALUES (1, 'Apple', 'iPhone 11', 'sold', 1)").run();
    d.prepare(`INSERT INTO sales (device_id, sell_price, paid_now, client_id, status, branch_id)
               VALUES (1, 500, 200, ?, 'completed', 1)`).run(idWith);
    d.prepare("INSERT INTO client_adjustments (client_id, amount, description, branch_id) VALUES (?, 50, 'خصم', 1)").run(idWithout);

    // ناعم: عليه مبيعات
    const soft = await call('clients-delete', 'POST', { id: idWith });
    assert.strictEqual(soft.status, 200, JSON.stringify(soft.body));
    assert.strictEqual(soft.body.softDeleted, true);
    assert.strictEqual(soft.body.salesCount, 1);

    const row = d.prepare('SELECT is_active, deleted_at FROM clients WHERE id = ?').get(idWith);
    assert.strictEqual(row.is_active, 0);
    assert.ok(row.deleted_at);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) n FROM pending_supabase_deletes WHERE table_name = 'sync_clients' AND local_id = ?").get(idWith).n, 1,
      'شاهد سحابي للحذف الناعم'
    );
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM sales WHERE client_id = ?').get(idWith).n, 1, 'الفاتورة باقية');

    // فعلي: بلا مبيعات — وتسوياته تُمحى معه
    const hard = await call('clients-delete', 'POST', { id: idWithout });
    assert.strictEqual(hard.status, 200, JSON.stringify(hard.body));
    assert.strictEqual(hard.body.softDeleted, false);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM clients WHERE id = ?').get(idWithout).n, 0);
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM client_adjustments WHERE client_id = ?').get(idWithout).n, 0);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) n FROM pending_supabase_deletes WHERE table_name = 'sync_client_adjustments'").get().n, 1
    );

    // محذوف مرتين ⇒ 404 (لأن `is_active = 1` شرط في البحث)
    const again = await call('clients-delete', 'POST', { id: idWith });
    assert.strictEqual(again.status, 404);
  });
});

test('t-CL-4: الاستيراد الجماعي — عدّادات خمسة والفاشل لا يُفشل الملف', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('clients-bulk-import', 'POST', {
      clients: [
        { name: 'عميل ١', phone: '01000000001' },
        { name: 'عميل ٢', phone: '01000000002', category: 'vip', opening_balance: 100 },
        { name: '   ' },                       // بلا اسم ⇒ skippedNoName
        { name: 'عميل ٣', credit_limit: 500, address: 'المحلة' },
      ],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.added, 3);
    assert.strictEqual(res.body.skippedNoName, 1);
    assert.strictEqual(res.body.failed, 0);
    assert.strictEqual(res.body.total, 4);
    assert.strictEqual(res.body.updated, 0);

    const vip = d.prepare("SELECT * FROM clients WHERE name = 'عميل ٢'").get();
    assert.strictEqual(vip.category, 'vip');
    assert.strictEqual(vip.opening_balance, 100);
    assert.strictEqual(vip.client_type, 'sales');
    assert.strictEqual(vip.branch_id, 1);

    const audit = d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action = 'CLIENTS_BULK_IMPORT'").get().n;
    assert.strictEqual(audit, 1);
  });
});

test('t-CL-5: الاستيراد بـmode=update يعدّل الموجود، وadd يتخطّاه', async () => {
  await fresh(async ({ d, call }) => {
    const seeded = await call('clients-add', 'POST', { name: 'قديم', phone: '01555555555' });
    const id = seeded.body.id || seeded.body.client?.id;

    const add = await call('clients-bulk-import', 'POST', {
      clients: [{ name: 'قديم معدّل', existingId: id }],
    });
    assert.strictEqual(add.body.updated, 0);
    assert.strictEqual(add.body.skippedExisting, 1);
    assert.strictEqual(d.prepare('SELECT name FROM clients WHERE id = ?').get(id).name, 'قديم');

    const upd = await call('clients-bulk-import', 'POST', {
      mode: 'update',
      clients: [{ name: 'قديم معدّل', existingId: id, category: 'vip' }],
    });
    assert.strictEqual(upd.body.updated, 1, JSON.stringify(upd.body));
    assert.strictEqual(upd.body.skippedExisting, 0);
    const row = d.prepare('SELECT name, category FROM clients WHERE id = ?').get(id);
    assert.strictEqual(row.name, 'قديم معدّل');
    assert.strictEqual(row.category, 'vip');
  });
});

test('t-CL-6: الاستيراد يرفض جسمًا فارغًا وملفًا بترميز مكسور', async () => {
  await fresh(async ({ d, call }) => {
    const empty = await call('clients-bulk-import', 'POST', { clients: [] });
    assert.strictEqual(empty.status, 400);
    assert.match(empty.body.error, /لا توجد بيانات للاستيراد/);

    const broken = await call('clients-bulk-import', 'POST', {
      clients: [{ name: 'عميل \uFFFD\uFFFD' }, { name: 'عميل \uFFFD\uFFFD' }, { name: 'عميل \uFFFD\uFFFD' }],
    });
    assert.strictEqual(broken.status, 400, JSON.stringify(broken.body));
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM clients').get().n, 0, 'الملف المكسور لا يُستورد جزئيًا');
  });
});

test('t-CL-7: بلا جلسة مسارات الكتابة مرفوضة 401', async () => {
  await fresh(async ({ d, call }) => {
    for (const [route, body] of [
      ['clients-update', { id: 1, name: 'x' }],
      ['clients-delete', { id: 1 }],
      ['clients-bulk-import', { clients: [{ name: 'x' }] }],
    ]) {
      const res = await call(route, 'POST', body, null);
      assert.strictEqual(res.status, 401, `${route} بلا جلسة`);
    }
    assert.strictEqual(d.prepare('SELECT COUNT(*) n FROM clients').get().n, 0);
  });
});

test('t-CL-8: بطاقة العميل السريعة — ثلاثة مصادر وتنبيه الحد الائتماني', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('clients-add', 'POST', { name: 'عميل POS', phone: '01099999999' });
    const id = created.body.id || created.body.client?.id;
    d.prepare("UPDATE clients SET credit_limit = 1000 WHERE id = ?").run(id);

    d.prepare("INSERT INTO devices (id, type, model, status, branch_id) VALUES (1, 'Apple', 'iPhone 11', 'sold', 1)").run();
    d.prepare(`INSERT INTO sales (device_id, sell_price, paid_now, client_id, status, branch_id)
               VALUES (1, 500, 100, ?, 'completed', 1)`).run(id);
    d.prepare("INSERT INTO accessories (id, name, quantity, purchase_price, sell_price, branch_id) VALUES (9, 'شاحن', 5, 40, 90, 1)").run();
    d.prepare(`INSERT INTO accessory_movements
                 (accessory_id, client_id, type, quantity, quantity_before, quantity_after, total_price, paid_amount, branch_id)
               VALUES (9, ?, 'sale', -1, 5, 4, 90, 90, 1)`).run(id);
    d.prepare(`INSERT INTO safe_transactions (type, amount, description, reference_type, reference_id, branch_id)
               VALUES ('deposit', 100, 'تحصيل', 'client_payment', ?, 1)`).run(id);

    const res = await call(`client-recent?id=${id}&limit=10`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.client.id, id);
    assert.strictEqual(res.body.transactions.length, 3, JSON.stringify(res.body.transactions));
    const types = res.body.transactions.map((t) => t.type).sort();
    assert.deepStrictEqual(types, ['accessory_sale', 'device_sale', 'payment']);
    assert.ok(res.body.client.balance > 0, 'الرصيد محسوب من التعريف الكانوني');
    assert.strictEqual(res.body.creditWarning, null, 'أقل من ٨٠٪');

    // الحد الائتماني: الرصيد الحقيقي مقابل 1000 — نضبط الحد ليجعل النسبة ≥ ٨٠٪
    d.prepare("UPDATE clients SET credit_limit = ? WHERE id = ?")
      .run(Math.max(1, Math.floor(res.body.client.balance * 0.9)), id);
    const warn = await call(`client-recent?id=${id}`);
    assert.strictEqual(warn.status, 200);
    assert.ok(warn.body.creditWarning, 'التنبيه يظهر عند ٨٠٪');
    assert.strictEqual(warn.body.creditWarning.level, 'exceeded');

    const missing = await call('client-recent?id=9999');
    assert.strictEqual(missing.status, 404);
    const noId = await call('client-recent');
    assert.strictEqual(noId.status, 400);
  });
});

test('t-CL-9: قيود الحساب — العميل من جدوله والمورد بلا قيود عكس المسح', async () => {
  await fresh(async ({ d, call }) => {
    const c = await call('clients-add', 'POST', { name: 'عميل قيود' });
    const id = c.body.id || c.body.client?.id;
    d.prepare("INSERT INTO client_adjustments (client_id, amount, description, branch_id) VALUES (?, 75, 'خصم', 1)").run(id);
    d.prepare("INSERT INTO client_adjustments (client_id, amount, description, branch_id, deleted_at) VALUES (?, 10, 'ملغي', 1, datetime('now','localtime'))").run(id);

    const res = await call(`account-adjustments?account_type=client&account_id=${id}`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1, 'المحذوف ناعمًا لا يظهر');
    assert.strictEqual(res.body[0].amount, 75);

    // المورد: قيد يدوي يظهر، وقيد عكس مسح الخزنة لا يظهر.
    d.prepare("INSERT INTO suppliers (id, name, branch_id) VALUES (5, 'مورد', 1)").run();
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, notes, branch_id)
               VALUES (5, 'adjustment', 30, 'تسوية يدوية', 1)`).run();
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, notes, reference_type, branch_id)
               VALUES (5, 'adjustment', 30, 'عكس مسح', 'safe_tx_delete', 1)`).run();

    const sup = await call('account-adjustments?account_type=supplier&account_id=5');
    assert.strictEqual(sup.status, 200, JSON.stringify(sup.body));
    assert.strictEqual(sup.body.length, 1, 'قيد عكس المسح لا يُعرض كقيد يدوي');
    assert.strictEqual(sup.body[0].description, 'تسوية يدوية');

    const bad = await call('account-adjustments?account_type=x&account_id=5');
    assert.strictEqual(bad.status, 400);
    const badId = await call('account-adjustments?account_type=client');
    assert.strictEqual(badId.status, 400);
  });
});

test('t-CL-8: بطاقة العميل السريعة — ثلاثة مصادر وتنبيه الحد الائتماني', async () => {
  await fresh(async ({ d, call }) => {
    const created = await call('clients-add', 'POST', { name: 'عميل POS', phone: '01099999999' });
    const id = created.body.id || created.body.client?.id;
    d.prepare("UPDATE clients SET credit_limit = 1000 WHERE id = ?").run(id);

    d.prepare("INSERT INTO devices (id, type, model, status, branch_id) VALUES (1, 'Apple', 'iPhone 11', 'sold', 1)").run();
    d.prepare(`INSERT INTO sales (device_id, sell_price, paid_now, client_id, status, branch_id)
               VALUES (1, 500, 100, ?, 'completed', 1)`).run(id);
    d.prepare("INSERT INTO accessories (id, name, quantity, purchase_price, sell_price, branch_id) VALUES (9, 'شاحن', 5, 40, 90, 1)").run();
    d.prepare(`INSERT INTO accessory_movements
                 (accessory_id, client_id, type, quantity, quantity_before, quantity_after, total_price, paid_amount, branch_id)
               VALUES (9, ?, 'sale', -1, 5, 4, 90, 90, 1)`).run(id);
    d.prepare(`INSERT INTO safe_transactions (type, amount, description, reference_type, reference_id, branch_id)
               VALUES ('deposit', 100, 'تحصيل', 'client_payment', ?, 1)`).run(id);

    const res = await call(`client-recent?id=${id}&limit=10`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.client.id, id);
    assert.strictEqual(res.body.transactions.length, 3, JSON.stringify(res.body.transactions));
    const types = res.body.transactions.map((t) => t.type).sort();
    assert.deepStrictEqual(types, ['accessory_sale', 'device_sale', 'payment']);
    assert.ok(res.body.client.balance > 0, 'الرصيد محسوب من التعريف الكانوني');
    assert.strictEqual(res.body.creditWarning, null, 'أقل من ٨٠٪');

    // الحد الائتماني: الرصيد الحقيقي مقابل 1000 — نضبط الحد ليجعل النسبة ≥ ٨٠٪
    d.prepare("UPDATE clients SET credit_limit = ? WHERE id = ?")
      .run(Math.max(1, Math.floor(res.body.client.balance * 0.9)), id);
    const warn = await call(`client-recent?id=${id}`);
    assert.strictEqual(warn.status, 200);
    assert.ok(warn.body.creditWarning, 'التنبيه يظهر عند ٨٠٪');
    assert.strictEqual(warn.body.creditWarning.level, 'exceeded');

    const missing = await call('client-recent?id=9999');
    assert.strictEqual(missing.status, 404);
    const noId = await call('client-recent');
    assert.strictEqual(noId.status, 400);
  });
});

test('t-CL-9: قيود الحساب — العميل من جدوله والمورد بلا قيود عكس المسح', async () => {
  await fresh(async ({ d, call }) => {
    const c = await call('clients-add', 'POST', { name: 'عميل قيود' });
    const id = c.body.id || c.body.client?.id;
    d.prepare("INSERT INTO client_adjustments (client_id, amount, description, branch_id) VALUES (?, 75, 'خصم', 1)").run(id);
    d.prepare("INSERT INTO client_adjustments (client_id, amount, description, branch_id, deleted_at) VALUES (?, 10, 'ملغي', 1, datetime('now','localtime'))").run(id);

    const res = await call(`account-adjustments?account_type=client&account_id=${id}`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1, 'المحذوف ناعمًا لا يظهر');
    assert.strictEqual(res.body[0].amount, 75);

    // المورد: قيد يدوي يظهر، وقيد عكس مسح الخزنة لا يظهر.
    d.prepare("INSERT INTO suppliers (id, name, branch_id) VALUES (5, 'مورد', 1)").run();
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, notes, branch_id)
               VALUES (5, 'adjustment', 30, 'تسوية يدوية', 1)`).run();
    d.prepare(`INSERT INTO supplier_transactions (supplier_id, type, amount, notes, reference_type, branch_id)
               VALUES (5, 'adjustment', 30, 'عكس مسح', 'safe_tx_delete', 1)`).run();

    const sup = await call('account-adjustments?account_type=supplier&account_id=5');
    assert.strictEqual(sup.status, 200, JSON.stringify(sup.body));
    assert.strictEqual(sup.body.length, 1, 'قيد عكس المسح لا يُعرض كقيد يدوي');
    assert.strictEqual(sup.body[0].description, 'تسوية يدوية');

    const bad = await call('account-adjustments?account_type=x&account_id=5');
    assert.strictEqual(bad.status, 400);
    const badId = await call('account-adjustments?account_type=client');
    assert.strictEqual(badId.status, 400);
  });
});

test('t-CL-10: دفتر نقاط الولاء — الرصيد مجموع الدفتر لا العمود المخزّن', async () => {
  await fresh(async ({ d, call }) => {
    const c = await call('clients-add', 'POST', { name: 'عميل نقاط' });
    const id = c.body.id || c.body.client?.id;

    // العمود المخزّن متأخر قصدًا (١٠٠) والدفتر يقول ٤٠ — الدفتر هو الحقيقة.
    d.prepare('UPDATE clients SET loyalty_points = 100 WHERE id = ?').run(id);
    d.prepare(`INSERT INTO loyalty_transactions (client_id, points, kind, note, branch_id)
               VALUES (?, 50, 'earn', 'بيع', 1)`).run(id);
    d.prepare(`INSERT INTO loyalty_transactions (client_id, points, kind, note, branch_id)
               VALUES (?, -10, 'redeem', 'استبدال', 1)`).run(id);

    const res = await call(`loyalty-transactions?client_id=${id}`);
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.balance, 40, 'الرصيد من الدفتر');
    assert.strictEqual(res.body.transactions.length, 2);
    assert.strictEqual(Number(res.body.transactions[0].points), -10, 'الأحدث أولًا');

    const bad = await call('loyalty-transactions');
    assert.strictEqual(bad.status, 400);
  });
});
