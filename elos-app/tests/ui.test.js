'use strict';

/**
 * اختبارات الشاشة — t31..t36، وt38، وt39، وt41.
 *
 * المرحلة 9 استبدلت ريندررنا بشجرتهم بايتًا ببايت، فما كان يقيس DOM عندنا
 * صار يقيس الحمولة التي تعبر القناة. الحكم على الأرقام لم يحتج نافذة قبل
 * ولا بعد؛ وما كان يقيس صفحتنا المحذوفة تحوّل إلى ما نملكه فعلًا: الجسر.
 *
 * t31 الفاحص الساكن نفسه: نماذج معلومة تُقبل وتُرفض، والتعليقات والنصوص
 *     تُفرَّغ. صار يحرّس الفاحص لا الريندرر — والريندرر شجرتهم ويحسب بحكم
 *     أنه تطبيق بيع؛ من يحرس «لا حساب في الكود الذي نكتبه» هو t54.
 * t32 من طرف إلى طرف عبر معالجات IPC بلا نافذة، والحكم على القاعدة.
 * t33 رفض المرتجع: نص الخطأ هو نص الـbackend حرفًا، ولا كتابة.
 * t34 الشاشات الثلاث: نفس سلسلة الأرقام التي تعرضها الشاشة، عبر نفس
 *     المعالجات، وبلا نافذة. الصور نفسها ليست هنا — انظر npm run shots.
 * t35 إرسال من شاشة قديمة: E_RETURN_STALE_VIEW، والدرج يتحرك مرة واحدة،
 *     والجسر يقرأ الرمز من دالة البحث لا من جسم الطلب.
 * t36 دفتر اليوم الفارغ: يعرض آخر يوم فيه حركة، ويقول ذلك صراحةً.
 * t38 السقفان: الوحدة والفاتورة، كلاهما من الـbackend، ويصلان إلى الشاشة
 *     رقمًا ونصًّا موسومًا — فلا تُنسّق ولا تختار أيّهما.
 * t39 القاعدة مشغولة: E_DB_BUSY لا ERR_SQLITE_ERROR، ولا كتابة.
 * t41 سبب نقص سقف الوحدة عن سعرها: جملة من الـbackend تظهر معه وحدها،
 *     وتحمل المُعاد سابقًا. الردّ يحمل نصًّا أو null، وهو قرار الإظهار.
 *
 * لا نافذة في هذا الملف: npm test لا يفتح Electron. اللقطات في tools/shots.js
 * وحده، لأن الصورة تحتاج نافذة ترسم؛ والحكم على الأرقام لا يحتاجها.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend } = require('../src/backend/returns');
const { DeviceBackend } = require('../src/backend/devices');
const { CHANNELS, registerIpc } = require('../src/main/ipc');
const { tempDir, dbPaths, cleanup, fakeIpc } = require('./helpers');
const { codeOnly, violations } = require('./renderer-scan');

const ROOT = path.join(__dirname, '..');

// ══════════════════════════════════════════════════════════════════
// t31 — كاشف الحساب الساكن
// ══════════════════════════════════════════════════════════════════

/**
 * يفرّغ التعليقات ونصوص السلاسل من المصدر، ويُبقي تعابير `${...}` داخل
 * القوالب كودًا — لأن `${a * b}` حساب مخفي في نص.
 *
 * دالة تكرارية: القالب قد يحتوي تعبيرًا، والتعبير قد يحتوي قالبًا.
 */
test('t31 — كاشف الحساب الساكن: النماذج تُقبل وتُرفض، والتعليقات والنصوص تُفرَّغ', () => {
  // FIXTURE  نصوص معلومة — لا قاعدة ولا بيع
  // ADDS     (أ) نظيفان يمرّان، ومخالفان يُرفضان
  //          (ب) الحساب داخل `${…}` في قالب يبقى كودًا — لا يمرّ مخفيًّا في نص
  //          (ج) الحساب في تعليق أو في سلسلة لا يُرفض: الرسالة تخصّ كودًا
  //
  // لماذا تغيّر موضوعه: كان يقرأ ملفات الريندرر ويفشل البناء إن فيها حسابًا.
  // الريندرر صار شجرتهم (الخطوة 1) وهو يحسب بحكم أنه تطبيق بيع كامل — فحصه
  // كان سيُحمرّ الأبد بلا أن يُصلح شيئًا. صار يحرّس **الفاحص** نفسه، وهو ما
  // يعتمد عليه t54 في فحص الجسر: فاحصٌ لا يرى شيئًا يمرّر t54 بلا فحص.
  const clean = [
    "const el = document.getElementById('x'); el.textContent = d.totalText;",
    'const label = `${it.name} — المتاح ${it.quantity}`;',
  ];
  const dirty = [
    'const total = price * qty;',
    'el.textContent = (a / b).toFixed(2);',
  ];

  for (const s of clean) {
    assert.deepStrictEqual(violations(s), [], `نموذج نظيف رُفض خطأً: ${s}`);
  }
  assert.ok(violations(dirty[0]).length > 0, 'الضرب لم يُكتشف');
  assert.ok(violations(dirty[1]).length > 0, 'القسمة/التقريب لم يُكتشف');

  // الحساب داخل قالب: `${a * b}` كود لا نص، فالتفريغ يجب أن يُبقيه
  assert.ok(violations('const s = `${a * b}`;').length > 0, 'حساب داخل ${} مرّ مخفيًّا');
  assert.match(codeOnly('const s = `${a * b}`;'), /\*/, 'التفريغ أبقى تعبير القالب');

  // والتعليق والسلسلة يُفرَّغان: لا يُرفض كود لأنه يشرح أو يطبع معادلة
  assert.deepStrictEqual(violations('// price * qty'), [], 'تعليق رُفض');
  assert.deepStrictEqual(violations("const s = 'price * qty';"), [], 'سلسلة رُفضت');
  assert.ok(!/\*/.test(codeOnly('// price * qty')), 'التعليق لم يُفرَّغ');
});

// ══════════════════════════════════════════════════════════════════
// حَمالة IPC بلا نافذة
// ══════════════════════════════════════════════════════════════════

/**
 * @param {Function} fn
 * @param {{busyTimeout?: number}} [opts] يمرَّر إلى AppDatabase — t39 يقصّره
 *   حتى لا ينتظر الاختبار خمس ثوانٍ كاملة في كل تشغيل. نفس المسار، نفس الخطأ.
 */
function harness(fn, opts = {}) {
  const dir = tempDir('elos-ui-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath, busyTimeout: opts.busyTimeout });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const returns = new ReturnBackend({ db: app });
  const devices = new DeviceBackend({ db: app });

  const ipc = fakeIpc();
  registerIpc(ipc, { session: () => ({ userId: 1, username: 'owner', role: 'admin' }), backend: () => ({ app, slice, returns, devices }) });

  try {
    return fn({ ipc, app, slice, returns, devices, dbPath, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

function raw(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}

function rawAll(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

const SEED = { name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 };

// ══════════════════════════════════════════════════════════════════
// t32 — بيع ثم مرتجع من طرف إلى طرف، والحكم على القاعدة
// ══════════════════════════════════════════════════════════════════

test('t32 — بيع ثم مرتجع عبر معالجات IPC: القاعدة هي الحكم', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 نقدًا  →  الرف 7 · الدرج 120
  //          ثم إرجاع 1 وحدة          →  الرف 8 · الدرج 80 · RET-000001
  harness(({ ipc, dbPath }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    assert.strictEqual(item.ok, true, JSON.stringify(item));
    const accessoryId = item.data.itemId;

    // ── البيع: نيّة فقط ──
    const sale = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 3, paymentMethod: 'cash' });
    assert.strictEqual(sale.ok, true, JSON.stringify(sale));
    assert.strictEqual(sale.data.invoiceNumber, 'ACC-000001');
    assert.strictEqual(sale.data.totalText, '120.00');
    assert.strictEqual(sale.data.unitPriceText, '40.00');
    assert.strictEqual(sale.data.stockBefore, 10);
    assert.strictEqual(sale.data.stockAfter, 7);
    assert.strictEqual(sale.data.drawerBeforeText, '0.00');
    assert.strictEqual(sale.data.drawerAfterText, '120.00');

    const saleRow = raw(dbPath,
      `SELECT id, type, quantity, total_price, invoice_number, payment_method
         FROM accessory_movements WHERE type = 'sale'`);
    assert.strictEqual(saleRow.invoice_number, 'ACC-000001');
    assert.strictEqual(Number(saleRow.quantity), -3, 'الكمية سالبة على الحركة');
    assert.strictEqual(Number(saleRow.total_price), 120);

    const cashIn = raw(dbPath, "SELECT amount, ref, wallet_id FROM cash_ledger WHERE kind = 'in'");
    assert.strictEqual(Number(cashIn.amount), 120);
    assert.strictEqual(cashIn.ref, `accessory_sale_${saleRow.id}`);
    assert.ok(cashIn.wallet_id !== null, 'القيد على محفظة حقيقية');

    // ── فتح الفاتورة للمرتجع ──
    const look = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(look.ok, true, JSON.stringify(look));
    assert.strictEqual(look.data.openQty, 3);
    assert.strictEqual(look.data.paidText, '120.00');
    assert.strictEqual(look.data.unitCapText, '40.00', 'سقف الوحدة');
    assert.strictEqual(look.data.invoiceCapText, '120.00', 'سقف الفاتورة = كل المتاح');
    assert.strictEqual(look.data.drawerText, '120.00');
    assert.strictEqual(look.data.canReturn, true);

    // ── المرتجع ──
    const ret = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: look.data.openQty,
    });
    assert.strictEqual(ret.ok, true, JSON.stringify(ret));
    assert.strictEqual(ret.data.returnInvoiceNumber, 'RET-000001');
    assert.strictEqual(ret.data.invoiceNumber, 'ACC-000001');
    assert.strictEqual(ret.data.refundText, '40.00');
    assert.strictEqual(ret.data.refundableAfterText, '80.00', 'بقي من المدفوع 80');
    assert.strictEqual(ret.data.stockBefore, 7);
    assert.strictEqual(ret.data.stockAfter, 8);
    assert.strictEqual(ret.data.drawerBeforeText, '120.00');
    assert.strictEqual(ret.data.drawerAfterText, '80.00');

    // ── القاعدة هي الحكم ──
    const retRow = raw(dbPath,
      `SELECT invoice_number, quantity, unit_price, total_price, paid_amount, notes
         FROM accessory_movements WHERE type = 'return'`);
    assert.strictEqual(retRow.invoice_number, 'RET-000001');
    assert.strictEqual(Number(retRow.quantity), 1);
    assert.strictEqual(Number(retRow.total_price), -40);
    assert.strictEqual(Number(retRow.paid_amount), -40);
    assert.ok(retRow.notes.includes('ACC-000001'), retRow.notes);

    const saleAfter = raw(dbPath,
      'SELECT returned_quantity, refund_amount, status FROM accessory_movements WHERE type = \'sale\'');
    assert.strictEqual(Number(saleAfter.returned_quantity), 1);
    assert.strictEqual(Number(saleAfter.refund_amount), 40);

    const onHand = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [accessoryId]).q);
    assert.strictEqual(onHand, 8, '10 − 3 + 1');

    const outRow = raw(dbPath, "SELECT amount, ref, wallet_id FROM cash_ledger WHERE kind = 'out'");
    assert.strictEqual(Number(outRow.amount), 40);
    assert.strictEqual(outRow.ref, 'accessory_return');
    assert.strictEqual(Number(outRow.wallet_id), Number(cashIn.wallet_id), 'نفس محفظة البيع');

    const balance = raw(dbPath,
      "SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b FROM cash_ledger");
    assert.strictEqual(Number(balance.b), 80);

    // ── الدفتر: صفوف اليوم كما هي ──
    const led = ipc.invoke(CHANNELS.ledger, {});
    assert.strictEqual(led.ok, true, JSON.stringify(led));
    assert.strictEqual(led.data.rows.length, 2, 'قيد داخل وقيد خارج');
    assert.deepStrictEqual(led.data.rows.map((r) => r.kindLabel), ['دخل', 'خروج']);
    assert.deepStrictEqual(led.data.rows.map((r) => r.amountText), ['120.00', '40.00']);
    assert.strictEqual(led.data.totals.netText, '80.00');
    assert.ok(led.data.rows.every((r) => r.walletName), 'كل صف يعرف محفظته');

    // ── القراءة المشتركة تعكس كل ذلك ──
    const st = ipc.invoke(CHANNELS.state, null);
    assert.strictEqual(st.ok, true, JSON.stringify(st));
    assert.strictEqual(st.data.items[0].stock, 8);
    assert.strictEqual(st.data.drawer.text, '80.00');
    assert.strictEqual(st.data.report.count, 1);
    assert.strictEqual(st.data.report.totalText, '120.00');
  });
});

// ══════════════════════════════════════════════════════════════════
// t33 — الرفض: نص الـbackend حرفًا، ولا كتابة
// ══════════════════════════════════════════════════════════════════

test('t33 — مرتجع مرفوض: نص خطأ الـbackend حرفًا، ولا كتابة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 2 × 40 = 80
  //          (أ) طلب إرجاع 5 > المتاح 2  ⇒  E_RETURN_QUANTITY_EXCEEDED
  //          (ب) سحب 60 من الدرج (80 → 20) ثم إرجاع 1 سقفه 40  ⇒  E_RETURN_INSUFFICIENT_DRAWER
  harness(({ ipc, app, returns, dbPath }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    const accessoryId = item.data.itemId;
    const sale = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 2, paymentMethod: 'cash' });
    assert.strictEqual(sale.ok, true);

    const snapshot = () => ({
      movements: rawAll(dbPath, 'SELECT id, type FROM accessory_movements ORDER BY id').length,
      cash: rawAll(dbPath, 'SELECT id FROM cash_ledger ORDER BY id').length,
      stock: Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [accessoryId]).q),
      counter: raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'return'"),
      returned: Number(raw(dbPath, "SELECT returned_quantity q FROM accessory_movements WHERE type = 'sale'").q || 0),
    });

    // ── (أ) كمية أكبر من المتاح ──
    const before1 = snapshot();
    const over = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 5,
      refundAmount: '',
      openQtySeen: 2, // ما رآه المستدعي: بيع 2 ولم يُرجع شيء
    });

    assert.strictEqual(over.ok, false, 'يجب أن يُرفض');
    assert.strictEqual(over.error.code, 'E_RETURN_QUANTITY_EXCEEDED');

    // النص المعروض = نص الـbackend نفسه، حرفًا بحرف
    let backendMessage = null;
    try {
      returns.createReturn({ saleId: sale.data.saleId, openQtySeen: returns.availableToReturn(sale.data.saleId), quantity: 5 });
    } catch (err) {
      backendMessage = err.message;
    }
    assert.ok(backendMessage, 'الـbackend نفسه يرفض');
    assert.strictEqual(over.error.message, backendMessage, 'الرسالة المعروضة هي رسالة الـbackend');

    assert.deepStrictEqual(snapshot(), before1, 'لا كتابة بعد الرفض (أ)');

    // ── (ب) الدرج لا يكفي ──
    const walletId = Number(raw(dbPath, "SELECT wallet_id w FROM cash_ledger WHERE kind = 'in'").w);
    app.db.prepare(
      `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
       VALUES ('out', 60, 'drawer_withdrawal', 'سحب مشروع', 'cash', ?, 1, datetime('now','localtime'))`
    ).run(walletId);

    const before2 = snapshot();
    const short = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: 2, // الرؤية لم تتغير — الرفض هنا للدرج لا للرؤية
    });

    assert.strictEqual(short.ok, false, 'يجب أن يُرفض');
    assert.strictEqual(short.error.code, 'E_RETURN_INSUFFICIENT_DRAWER');

    let backendMessage2 = null;
    try {
      returns.createReturn({ saleId: sale.data.saleId, openQtySeen: returns.availableToReturn(sale.data.saleId), quantity: 1 });
    } catch (err) {
      backendMessage2 = err.message;
    }
    assert.strictEqual(short.error.message, backendMessage2, 'الرسالة المعروضة هي رسالة الـbackend');
    assert.ok(short.error.message.includes('20'), `الرسالة تحمل رصيد الدرج: ${short.error.message}`);

    assert.deepStrictEqual(snapshot(), before2, 'لا كتابة بعد الرفض (ب)');

    const balance = raw(dbPath,
      "SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b FROM cash_ledger WHERE wallet_id = ?",
      [walletId]);
    assert.strictEqual(Number(balance.b), 20, 'الدرج ما زال 20');
  });
});


// ══════════════════════════════════════════════════════════════════
// t34 — الشاشات الثلاث: نفس سلسلة الأرقام، بلا نافذة
// ══════════════════════════════════════════════════════════════════

test('t34 — أرقام الشاشات الثلاث من نفس المعالجات، بلا نافذة', () => {
  // FIXTURE  قاعدة فارغة · صنف «كابل شحن Type-C» تكلفة 25 سعر 40 افتتاحي 10
  // ADDS     إدخال مخزون 5 من شاشة التحضير  ⇒  الرف 15
  //          بيع 3 × 40 = 120 نقدًا        ⇒  الرف 12 · الدرج 120
  //          إرجاع 1                       ⇒  الرف 13 · الدرج 80
  //
  //          هذه أرقام اللقطات نفسها (artifacts/phase5/capture.json): الصورة
  //          تُثبت أن الرقم وصل إلى العين، وهذا الاختبار يُثبت أنه صحيح.
  //          اللقطة تحتاج نافذة ترسم؛ الحكم على الرقم لا يحتاجها.
  harness(({ ipc }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    assert.strictEqual(item.ok, true, JSON.stringify(item));
    const accessoryId = item.data.itemId;

    // ── شاشة التحضير: 5 وحدات فوق العشر الافتتاحية ──
    const stockIn = ipc.invoke(CHANNELS.stockIn, { itemId: accessoryId, quantity: 5, unitCost: 25 });
    assert.strictEqual(stockIn.ok, true, JSON.stringify(stockIn));
    assert.strictEqual(ipc.invoke(CHANNELS.state, null).data.items[0].stock, 15, '10 + 5');

    // ── شاشة البيع: 3 وحدات نقدًا ──
    const sale = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 3, paymentMethod: 'cash' });
    assert.strictEqual(sale.ok, true, JSON.stringify(sale));
    assert.match(sale.data.invoiceNumber, /^ACC-\d{6}$/, 'رقم الفاتورة كما يُعرض');
    assert.strictEqual(sale.data.totalText, '120.00');
    assert.strictEqual(sale.data.stockBefore, 15);
    assert.strictEqual(sale.data.stockAfter, 12);
    assert.strictEqual(sale.data.drawerBeforeText, '0.00');
    assert.strictEqual(sale.data.drawerAfterText, '120.00');

    // ── شاشة المرتجع: فتح الفاتورة ثم إرجاع وحدة ──
    const look = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: sale.data.invoiceNumber });
    assert.strictEqual(look.ok, true, JSON.stringify(look));
    assert.strictEqual(look.data.openQty, 3);
    assert.strictEqual(look.data.unitCapText, '40.00', 'سقف الوحدة');
    assert.strictEqual(look.data.invoiceCapText, '120.00', 'سقف الفاتورة = كل المتاح');
    assert.strictEqual(look.data.drawerText, '120.00');
    assert.strictEqual(look.data.canReturn, true);

    const ret = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: sale.data.invoiceNumber,
      quantity: 1,
      refundAmount: '',
      openQtySeen: look.data.openQty,
    });
    assert.strictEqual(ret.ok, true, JSON.stringify(ret));
    assert.match(ret.data.returnInvoiceNumber, /^RET-\d{6}$/, 'رقم المرتجع كما يُعرض');
    assert.strictEqual(ret.data.refundText, '40.00');
    assert.strictEqual(ret.data.refundableAfterText, '80.00', 'بقي من المدفوع 80');
    assert.strictEqual(ret.data.stockBefore, 12);
    assert.strictEqual(ret.data.stockAfter, 13);
    assert.strictEqual(ret.data.drawerBeforeText, '120.00');
    assert.strictEqual(ret.data.drawerAfterText, '80.00');

    // ── الدفتر: الصافي كما يُعرض ──
    const led = ipc.invoke(CHANNELS.ledger, {});
    assert.strictEqual(led.ok, true, JSON.stringify(led));
    assert.strictEqual(led.data.rows.length, 2);
    assert.strictEqual(led.data.totals.netText, '80.00');
    assert.ok(led.data.totals.summary.includes('داخل 120.00'), led.data.totals.summary);
    assert.ok(led.data.totals.summary.includes('خارج 40.00'), led.data.totals.summary);

    // ── الحالة المشتركة تعكس كل ذلك ──
    const st = ipc.invoke(CHANNELS.state, null);
    assert.strictEqual(st.data.items[0].stock, 13);
    assert.strictEqual(st.data.drawer.text, '80.00');
  });
});

// ══════════════════════════════════════════════════════════════════
// t35 — الشاشة القديمة لا تكتب
// ══════════════════════════════════════════════════════════════════

test('t35 — إرسال من شاشة قديمة: E_RETURN_STALE_VIEW ولا كتابة، والدرج يتحرك مرة واحدة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120  ⇒  الرف 7 · الدرج 120
  //          فتح الفاتورة للشاشة الأولى  ⇒  رأت المتاح 3
  //          مرتجع من مسار آخر (كتابة مباشرة)  ⇒  المتاح صار 2 · الدرج 80
  //          ثم إرسال الشاشة الأولى وهي تحمل 3  ⇒  E_RETURN_STALE_VIEW بلا كتابة
  harness(({ ipc, returns, dbPath }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    const accessoryId = item.data.itemId;
    const sale = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 3, paymentMethod: 'cash' });
    assert.strictEqual(sale.ok, true, JSON.stringify(sale));

    // ── الشاشة الأولى: فتحت الفاتورة ورأت 3 ──
    const look = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(look.ok, true, JSON.stringify(look));
    assert.strictEqual(look.data.openQty, 3, 'الشاشة رأت 3');

    // ── مسار آخر يكتب أولًا ──
    // كتابة مباشرة لا عبر return:submit، حتى يكون الفارق في الرؤية لا في القناة
    returns.createReturn({ saleId: look.data.saleId, openQtySeen: 3, quantity: 1 });

    const snapshot = () => ({
      movements: rawAll(dbPath, 'SELECT id, type FROM accessory_movements ORDER BY id').length,
      cash: rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'out' ORDER BY id").length,
      stock: Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [accessoryId]).q),
      counter: raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'return'"),
      refund: Number(raw(dbPath, 'SELECT refund_amount r FROM accessory_movements WHERE id = ?', [look.data.saleId]).r || 0),
    });
    const before = snapshot();

    // ── الشاشة القديمة تُرسل ما رأته: 3 ──
    const stale = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: look.data.openQty,
    });

    assert.strictEqual(stale.ok, false, 'يجب أن يُرفض');
    assert.strictEqual(stale.error.code, 'E_RETURN_STALE_VIEW');
    assert.ok(stale.error.message.includes('3'), `الرسالة تسمّي ما رأته: ${stale.error.message}`);
    assert.ok(stale.error.message.includes('2'), `والحال الآن: ${stale.error.message}`);
    assert.deepStrictEqual(stale.error.details, { saleId: look.data.saleId, seen: 3, available: 2 });

    assert.deepStrictEqual(snapshot(), before, 'لا كتابة بعد الرفض');

    // ── الحارس لا يُتجاوَز بغياب الحقل ──
    const missing = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
    });
    assert.strictEqual(missing.ok, false, 'غياب الرمز ليس تجاوزًا له');
    assert.strictEqual(missing.error.code, 'E_INVALID_INPUT');
    assert.ok(missing.error.message.includes('openQtySeen'), missing.error.message);
    assert.deepStrictEqual(snapshot(), before, 'لا كتابة عند غياب الحقل أيضًا');

    // ── الدرج تحرك مرة واحدة: 120 ← 80 ──
    const outs = rawAll(dbPath, "SELECT amount FROM cash_ledger WHERE kind = 'out' ORDER BY id");
    assert.strictEqual(outs.length, 1, 'قيد خروج واحد');
    assert.strictEqual(Number(outs[0].amount), 40);
    const balance = raw(dbPath,
      "SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b FROM cash_ledger");
    assert.strictEqual(Number(balance.b), 80, '120 − 40 مرة واحدة');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [accessoryId]).q), 8, '7 + 1 مرة واحدة');
    assert.strictEqual(Number(raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'return'").n), 1, 'لا رقم محروق');

    // ── والرمز لا يُؤخذ من طلب مسار الريندرر ──
    // windows-fix: مسارا return-sale/return-invoice صارا نقلًا حرفيًا من
    // الأصل (batch6، 18/18 MATCHED) والأصل لا يعرف `openQtySeen` أصلًا —
    // فالجسر لا يخترع حارسًا فوق عقد الريندرر. الحارس يعيش في قناة IPC
    // الداخلية وحدها: الشاشة ترسل ما رأته (`p.openQtySeen`) والـbackend
    // يقارنه بالحال — وهو ما أثبته الجزء الوظيفي أعلاه (رفض + لا كتابة).
    const bridge = fs.readFileSync(path.join(ROOT, 'src', 'main', 'elos-db.js'), 'utf8');
    assert.strictEqual((bridge.match(/openQtySeen/g) || []).length, 0,
      'جسر الريندرر لا يعرف openQtySeen — عقد الأصل كما هو');
    const ipcSrc = fs.readFileSync(path.join(ROOT, 'src', 'main', 'ipc.js'), 'utf8');
    assert.strictEqual((ipcSrc.match(/openQtySeen:\s*p\.openQtySeen/g) || []).length, 2,
      'موضعا IPC: مرتجع الجهاز ومرتجع الإكسسوار، والرمز مما رأته الشاشة');
  });
});

// ══════════════════════════════════════════════════════════════════
// t36 — دفتر اليوم الفارغ
// ══════════════════════════════════════════════════════════════════

test('t36 — يوم فارغ: الدفتر يعرض آخر يوم فيه حركة ويقول ذلك، لا صفحة بيضاء', () => {
  // FIXTURE  قاعدة فارغة · لا بيع اليوم · محفظة #1 نقدية
  // ADDS     (أ) قيد واحد بتاريخ أمس فقط  ⇒  ledger:day بلا تاريخ يعرض أمس،
  //              ويصرّح fallback:true، و dateLabel يشرح السبب على الشاشة
  //          (ب) تاريخ صريح  ⇒  fallback:false — التصريح يخصّ الافتراضي وحده
  //          (ج) قيد اليوم  ⇒  يعود إلى اليوم بـ fallback:false
  harness(({ ipc, app, dbPath }) => {
    const today = raw(dbPath, "SELECT date('now','localtime') d").d;
    const yesterday = raw(dbPath, "SELECT date('now','localtime','-1 day') d").d;
    assert.notStrictEqual(today, yesterday, 'يومان مختلفان');

    const w = app.db.prepare(
      `INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
       VALUES ('الخزنة النقدية', 'cash', 1, 1, 1)`
    ).run();
    const walletId = Number(w.lastInsertRowid);

    app.db.prepare(
      `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
       VALUES ('in', 500, 'cash_deposit', 'إيداع أمس', 'cash', ?, 1, ?)`
    ).run(walletId, `${yesterday} 10:00:00`);

    // ── (أ) لا صفوف اليوم ──
    const a = ipc.invoke(CHANNELS.ledger, {});
    assert.strictEqual(a.ok, true, JSON.stringify(a));
    assert.strictEqual(a.data.date, yesterday, 'عرض آخر يوم فيه حركة');
    assert.strictEqual(a.data.today, today, 'واليوم يُعاد أيضًا — لا يُترك ضمنيًا');
    assert.strictEqual(a.data.fallback, true);
    assert.strictEqual(a.data.dateLabel, `${yesterday} — آخر يوم فيه حركة`);
    assert.strictEqual(a.data.rows.length, 1);
    assert.strictEqual(a.data.rows[0].amountText, '500.00');
    assert.strictEqual(a.data.rows[0].walletName, 'الخزنة النقدية');
    assert.strictEqual(a.data.totals.netText, '500.00');

    // ── (ب) تاريخ صريح: ليس بديلًا، فلا يُعلَّم كبديل ──
    const b = ipc.invoke(CHANNELS.ledger, { date: yesterday });
    assert.strictEqual(b.ok, true, JSON.stringify(b));
    assert.strictEqual(b.data.date, yesterday);
    assert.strictEqual(b.data.fallback, false, 'التصريح يخصّ الافتراضي وحده');
    assert.strictEqual(b.data.dateLabel, yesterday, 'بلا شرح — لأن المستخدم اختار');

    // تاريخ لا حركة فيه: يبقى كما طُلب، فارغًا، بلا قفز إلى يوم آخر
    const empty = ipc.invoke(CHANNELS.ledger, { date: '2000-01-01' });
    assert.strictEqual(empty.ok, true, JSON.stringify(empty));
    assert.strictEqual(empty.data.date, '2000-01-01');
    assert.strictEqual(empty.data.fallback, false);
    assert.strictEqual(empty.data.rows.length, 0, 'البديل للافتراضي فقط، لا للاختيار');

    // صيغة غير صحيحة تُرفض صراحةً
    const bad = ipc.invoke(CHANNELS.ledger, { date: 'أمس' });
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.error.code, 'E_INVALID_INPUT');

    // ── (ج) قيد اليوم: يعود إلى اليوم بلا تصريح ──
    app.db.prepare(
      `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
       VALUES ('in', 20, 'cash_deposit', 'إيداع اليوم', 'cash', ?, 1, datetime('now','localtime'))`
    ).run(walletId);

    const c = ipc.invoke(CHANNELS.ledger, {});
    assert.strictEqual(c.data.date, today);
    assert.strictEqual(c.data.fallback, false);
    assert.strictEqual(c.data.dateLabel, today);
    assert.strictEqual(c.data.rows.length, 1, 'صف اليوم وحده — لا يخلط الأيام');
    assert.strictEqual(c.data.rows[0].amountText, '20.00');
  });
});

// ══════════════════════════════════════════════════════════════════
// t38 — سقفان، وكلاهما من الـbackend
// ══════════════════════════════════════════════════════════════════

test('t38 — سقفان من الـbackend: الوحدة 40 ثابتة، والفاتورة تنقص 120 ← 80 ← 110', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120  ⇒  على الرف 7 · الدرج 120
  //          فتح الفاتورة  ⇒  openQty 3 · unitCap 40 · invoiceCap 120
  //          إرجاع وحدة    ⇒  openQty 2 · unitCap 40 · invoiceCap 80
  //          إرجاع 10 فقط  ⇒  invoiceCap 110 · unitCap 10 · المتاح 3
  //
  //          الاثنان يعبران القناة جاهزين: الشاشة تعرضهما ولا تحسب أيّهما.
  //          الفرق بينهما هو ما كان يجعل القصّ يبدو معقولًا: الكاشير يرى
  //          120 ويطلب 120 لوحدة سقفها 40.
  //
  //          والحالة الثالثة تُثبت عكس ما كان هذا الاختبار يُثبته قبل التصحيح:
  //          بعد استرداد 10 من 120، سقف الفاتورة 110 لا 80 — لأن الـ30 التي
  //          لم تُسترد ما زالت دَينًا على المحل، وهي بعينها الحالة التي كان
  //          النموذج القديم يُغلقها باسم «رسوم». وسقف الوحدة ينزل إلى 10 مع
  //          أن المتاح 3: المال هو ما يحكم، لا العدّاد.
  harness(({ ipc }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    const accessoryId = item.data.itemId;
    const sale = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 3, paymentMethod: 'cash' });
    assert.strictEqual(sale.ok, true, JSON.stringify(sale));

    const first = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(first.ok, true, JSON.stringify(first));
    assert.strictEqual(first.data.openQty, 3);
    assert.strictEqual(first.data.unitCap, 40, 'سقف الوحدة');
    assert.strictEqual(first.data.unitCapText, '40.00');
    assert.strictEqual(first.data.unitCapLabel, 'سقف الوحدة');
    assert.strictEqual(first.data.invoiceCap, 120, 'سقف الفاتورة');
    assert.strictEqual(first.data.invoiceCapText, '120.00');
    assert.strictEqual(first.data.invoiceCapLabel, 'سقف الفاتورة (كل المتاح)');

    const ret = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: first.data.openQty,
    });
    assert.strictEqual(ret.ok, true, JSON.stringify(ret));

    const second = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(second.ok, true, JSON.stringify(second));
    assert.strictEqual(second.data.openQty, 2, 'وحدة عادت');
    assert.strictEqual(second.data.unitCap, 40, 'سقف الوحدة لا يتغير');
    assert.strictEqual(second.data.unitCapText, '40.00');
    assert.strictEqual(second.data.invoiceCap, 80, 'سقف الفاتورة نقص بمقدار وحدة');
    assert.strictEqual(second.data.invoiceCapText, '80.00');

    // ── سقف الفاتورة هو المال الباقي، لا عدّاد الوحدات ──
    // بيع ثانٍ: 3 × 40 = 120، ثم إرجاع وحدة باسترداد 10 فقط.
    // الباقي من المدفوع = 110، والوحدات التي عادت = 1، فالمتاح 3 بالمال
    // (وحدة سُدّد منها 10 فقط، ووحدتان لم تُمسّا).
    // النموذج القديم كان يقول 80 لأن المتاح صار 2، ويُسجّل الـ30 «رسومًا»
    // فلا تُسترد أبدًا. السقف الصحيح 110: كل ما دفع العميل ولم يعُد إليه.
    const sale2 = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 3, paymentMethod: 'cash' });
    assert.strictEqual(sale2.ok, true, JSON.stringify(sale2));
    assert.strictEqual(sale2.data.invoiceNumber, 'ACC-000002', 'البيعة الثانية');

    const look2 = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000002' });
    assert.strictEqual(look2.ok, true, JSON.stringify(look2));
    const partial = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000002',
      quantity: 1,
      refundAmount: 10,
      openQtySeen: look2.data.openQty,
    });
    assert.strictEqual(partial.ok, true, JSON.stringify(partial));
    assert.strictEqual(partial.data.refundText, '10.00', 'أُعيد 10 كما طُلب');
    assert.strictEqual(partial.data.refundableAfterText, '110.00', 'والباقي 110 ما زال مستحقًا');
    assert.strictEqual(partial.data.availableAfter, 3, 'المتاح لا ينزل: المال لم يُقفل');

    const third = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000002' });
    assert.strictEqual(third.ok, true, JSON.stringify(third));
    assert.strictEqual(third.data.openQty, 3, 'ثلاث وحدات ما زال لها مال');
    assert.strictEqual(third.data.paidText, '120.00');
    assert.strictEqual(third.data.refundedText, '10.00', 'والباقي من المدفوع 110');
    assert.strictEqual(third.data.unitCap, 40, 'سقف الوحدة ما زال سعره: الباقي 110 أكبر من 40');
    assert.strictEqual(third.data.invoiceCap, 110, 'سقف الفاتورة = كل ما بقي من المدفوع');
    assert.strictEqual(third.data.capNote, null, 'ولا سبب: سقف الوحدة لم ينقص عن السعر');

    // ومرتجع واحد بكل المتاح: سقفه 40 × 3 = 120 لكن الباقي 110، فيُرفض 120
    const tooMuch = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000002',
      quantity: 3,
      refundAmount: 120,
      openQtySeen: third.data.openQty,
    });
    assert.strictEqual(tooMuch.ok, false, 'لا يُسترد أكثر مما بقي');
    assert.strictEqual(tooMuch.error.code, 'E_RETURN_INVALID_AMOUNT');
    assert.ok(tooMuch.error.message.includes('110'), 'والرسالة تحمل السقف الحقيقي');

    // ── والحمولة تحمل السقفين جاهزين: رقمًا ونصًّا موسومًا ──
    // كان هنا فحص لصفحة `pages/return.html` عندنا. الصفحة ذهبت مع استبدال
    // الشجرة، فبقي ما يخصّنا: أن الردّ لا يترك للشاشة عملًا — كل سقف معه
    // نصّه بمنازل العملة ووسمه، فلا تحتاج أن تُنسّق ولا أن تختار أيّهما.
    for (const [cap, label] of [['unitCap', 'unitCapLabel'], ['invoiceCap', 'invoiceCapLabel']]) {
      assert.strictEqual(typeof third.data[cap], 'number', `${cap} رقم`);
      assert.match(third.data[`${cap}Text`], /^\d+\.\d{2}$/, `${cap}Text منسَّق بمنزلتين`);
      assert.strictEqual(typeof third.data[label], 'string', `${label} موجود`);
    }
    assert.strictEqual(third.data.unitCapLabel, 'سقف الوحدة');
    assert.strictEqual(third.data.invoiceCapLabel, 'سقف الفاتورة (كل المتاح)');
  });
});

// ══════════════════════════════════════════════════════════════════
// t39 — القاعدة مشغولة
// ══════════════════════════════════════════════════════════════════

test('t39 — القاعدة مشغولة: E_DB_BUSY للكاشير، لا ERR_SQLITE_ERROR، ولا كتابة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120  ⇒  الرف 7 · الدرج 120
  //          اتصال ثانٍ يحتجز قفل الكتابة (BEGIN IMMEDIATE) طوال النداء
  //          return:submit عبر المعالجات  ⇒  E_DB_BUSY بعد busy_timeout
  //          ولا كتابة، وبعد تحرير القفل يعمل نفس الطلب — الاتصال لم يفسد
  //
  //          busy_timeout مضبوط على 300ms لهذا الاختبار وحده: نفس المسار ونفس
  //          الخطأ، بلا انتظار خمس ثوانٍ في كل تشغيل.
  harness(({ ipc, dbPath }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    const accessoryId = item.data.itemId;
    const sale = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 3, paymentMethod: 'cash' });
    assert.strictEqual(sale.ok, true, JSON.stringify(sale));

    const snapshot = () => ({
      movements: rawAll(dbPath, 'SELECT id, type FROM accessory_movements ORDER BY id').length,
      cash: rawAll(dbPath, 'SELECT id FROM cash_ledger ORDER BY id').length,
      stock: Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [accessoryId]).q),
      counter: raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'return'"),
      returned: Number(raw(dbPath, "SELECT returned_quantity q FROM accessory_movements WHERE type = 'sale'").q || 0),
    });
    const before = snapshot();

    // ── اتصال ثانٍ يأخذ قفل الكتابة ويحتجزه ──
    const holder = new DatabaseSync(dbPath);
    holder.exec('BEGIN IMMEDIATE');

    let res;
    try {
      res = ipc.invoke(CHANNELS.returnSubmit, {
        invoiceNumber: 'ACC-000001',
        quantity: 1,
        refundAmount: '',
        openQtySeen: 3,
      });
    } finally {
      holder.exec('ROLLBACK');
      holder.close();
    }

    // ── الكاشير يقرأ رسالة، لا خطأ SQLite ──
    assert.strictEqual(res.ok, false, JSON.stringify(res));
    assert.strictEqual(res.error.code, 'E_DB_BUSY');
    assert.ok(res.error.message.length > 0, 'رسالة موجودة');
    assert.ok(!/ERR_SQLITE_ERROR|database is locked|SQLITE_BUSY/i.test(res.error.message),
      `الرسالة عربية لا تقنية: ${res.error.message}`);
    assert.strictEqual(res.error.details.retryable, true, 'الرمز يقول إنه قابل لإعادة المحاولة');

    // ── ولا كتابة ──
    assert.deepStrictEqual(snapshot(), before, 'لا كتابة تحت القفل');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'out'").length, 0, 'لا قيد خروج');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length, 0, 'لا حركة إرجاع');
    assert.strictEqual(before.counter.n, 0, 'لا RET- محروق');

    // ── القفل تحرّر: نفس الطلب ينجح، فالاتصال لم يبقَ في معاملة مفتوحة ──
    const retry = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: 3,
    });
    assert.strictEqual(retry.ok, true, JSON.stringify(retry));
    assert.strictEqual(retry.data.returnInvoiceNumber, 'RET-000001', 'أول رقم مرتجع يُصرف بعد التحرّر');
    assert.strictEqual(retry.data.refundText, '40.00');
  }, { busyTimeout: 300 });
});

// ══════════════════════════════════════════════════════════════════
// t41 — سبب نقص سقف الوحدة: جملة من الـbackend، أو لا صف
// ══════════════════════════════════════════════════════════════════

test('t41 — سبب السقف: يظهر مع متاح > 0، ويحمل المُعاد، والباقي يُسترد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  //
  // ADDS  (أ) بيع وحدة واحدة 40  ⇒  ACC-000001 · سقف الوحدة 40 = سعرها · لا سبب
  //           إرجاعها باسترداد 30
  //           ⇒  المتبقي 10 · **المتاح 1** · سقف الوحدة 10 · السبب يظهر ويقول 30
  //           ⇒  ثم استرداد الـ10 في مرتجع ثانٍ: الوحدة لا تعود مرتين،
  //              والمال يُقفل عند 40 بالضبط
  //
  //           كان هذا الاختبار يُثبت العطب لا يُصلحه: بعد الـ30 كان المتاح 0،
  //           فكان السبب يشرح سقفًا لا سبيل إلى استخدامه. الآن السبب لا يظهر
  //           إلا حين يكون هناك ما يُرجع — لأن سبب نقص السقف هو نفسه وجود
  //           مال لم يُسترد.
  //
  //       (ب) بيع وحدتين 80  ⇒  ACC-000002 · سقف الوحدة 40
  //           إرجاع وحدة كاملة 40
  //           ⇒  المتاح 1 · أُعيد 40 · الباقي 40 = سعر الوحدة
  //           ⇒  السقف لم ينقص عن السعر، فلا سبب ولا صف
  //
  //       الجملة تُبنى في الـpresenter من أرقام الـbackend: الشاشة تضعها
  //       كما هي في textContent، وتُخفي الصف حين تكون null — ولا تحسب شيئًا.
  harness(({ ipc }) => {
    const item = ipc.invoke(CHANNELS.createItem, SEED);
    const accessoryId = item.data.itemId;

    // ── (أ) سقف الوحدة ينقص عن سعرها ──
    const saleA = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 1, paymentMethod: 'cash' });
    assert.strictEqual(saleA.ok, true, JSON.stringify(saleA));
    assert.strictEqual(saleA.data.invoiceNumber, 'ACC-000001');

    const before = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(before.ok, true, JSON.stringify(before));
    assert.strictEqual(before.data.unitCap, 40, 'السقف = السعر');
    assert.strictEqual(before.data.unitCapText, '40.00');
    assert.strictEqual(before.data.capNote, null, 'لا سبب حين السقف = السعر');

    const ret = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: 30,
      openQtySeen: before.data.openQty,
    });
    assert.strictEqual(ret.ok, true, JSON.stringify(ret));
    assert.strictEqual(ret.data.refundText, '30.00');
    assert.strictEqual(ret.data.refundableAfterText, '10.00', '30 من 40 ⇒ بقي 10');
    assert.strictEqual(ret.data.availableAfter, 1, 'والوحدة ما زالت مفتوحة');

    const after = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(after.ok, true, JSON.stringify(after));
    assert.strictEqual(after.data.openQty, 1, 'المتاح 1 لا 0 — الـ10 ما زالت قابلة للاسترداد');
    assert.strictEqual(after.data.canReturn, true, 'فالنموذج معروض، لا مخفيًا');
    assert.strictEqual(after.data.alreadyRefunded, 30, 'المُعاد من الفاتورة');
    assert.strictEqual(after.data.unitPriceText, '40.00', 'سعر الوحدة لم يتغير');
    assert.strictEqual(after.data.unitCap, 10, 'سقف الوحدة صار الباقي 10');
    assert.strictEqual(after.data.unitCapText, '10.00');
    assert.strictEqual(after.data.invoiceCap, 10, 'وسقف الفاتورة 10 — كل ما بقي');

    // ── الجملة: نص جاهز يحمل السبب والرقمين ──
    assert.strictEqual(typeof after.data.capNote, 'string', 'سبب السقف نص');
    assert.ok(after.data.capNote.includes('30.00'),
      `يذكر المُعاد سابقًا (30.00): ${after.data.capNote}`);
    assert.ok(after.data.capNote.includes('10.00'),
      `ويذكر السقف الفعلي (10.00): ${after.data.capNote}`);
    assert.ok(after.data.capNote.includes('40.00'),
      `ويذكر سعر الوحدة (40.00) ليعرف من أين نقص: ${after.data.capNote}`);
    assert.ok(!/[0-9]+(?:\.[0-9]+)?\s*[-+*/]/.test(after.data.capNote),
      `ولا عملية حسابية في النص: ${after.data.capNote}`);

    // ── (أ٢) استرداد الـ10 المتبقية: المال يُقفل، والوحدة لا تعود مرتين ──
    const stockBefore = ipc.invoke(CHANNELS.state, {}).data.items.find((x) => x.id === accessoryId).stock;
    const close = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000001',
      quantity: 1,
      refundAmount: '',
      openQtySeen: after.data.openQty,
    });
    assert.strictEqual(close.ok, true, JSON.stringify(close));
    assert.strictEqual(close.data.refundText, '10.00', 'الاسترداد = السقف = 10');
    assert.strictEqual(close.data.refundableAfterText, '0.00', 'ولا يبقى شيء');
    assert.strictEqual(close.data.availableAfter, 0, 'والفاتورة أُغلقت');
    assert.strictEqual(close.data.stockBefore, close.data.stockAfter, 'المخزون لم يتحرك — الوحدة عادت سابقًا');
    assert.strictEqual(
      ipc.invoke(CHANNELS.state, {}).data.items.find((x) => x.id === accessoryId).stock,
      stockBefore,
      'والرف كما كان'
    );

    const closed = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000001' });
    assert.strictEqual(closed.ok, true, JSON.stringify(closed));
    assert.strictEqual(closed.data.openQty, 0, 'لا متاح بعد إغلاق المال');
    assert.strictEqual(closed.data.canReturn, false, 'والنموذج يختفي');
    assert.strictEqual(closed.data.capNote, null, 'ولا سبب: لا سقف يُشرح');

    // ── (ب) سقف الوحدة يساوي سعرها: لا سبب ──
    const saleB = ipc.invoke(CHANNELS.sale, { accessoryId, quantity: 2, paymentMethod: 'cash' });
    assert.strictEqual(saleB.ok, true, JSON.stringify(saleB));
    assert.strictEqual(saleB.data.invoiceNumber, 'ACC-000002');

    const lookB = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000002' });
    assert.strictEqual(lookB.ok, true, JSON.stringify(lookB));
    assert.strictEqual(lookB.data.unitCap, 40);
    assert.strictEqual(lookB.data.capNote, null, 'قبل أي إرجاع: لا سبب');

    const retB = ipc.invoke(CHANNELS.returnSubmit, {
      invoiceNumber: 'ACC-000002',
      quantity: 1,
      refundAmount: '',
      openQtySeen: lookB.data.openQty,
    });
    assert.strictEqual(retB.ok, true, JSON.stringify(retB));
    assert.strictEqual(retB.data.refundText, '40.00', 'استرداد كامل للوحدة');

    const afterB = ipc.invoke(CHANNELS.returnLookup, { invoiceNumber: 'ACC-000002' });
    assert.strictEqual(afterB.ok, true, JSON.stringify(afterB));
    assert.strictEqual(afterB.data.openQty, 1);
    assert.strictEqual(afterB.data.alreadyRefunded, 40);
    assert.strictEqual(afterB.data.unitCap, 40, 'الباقي 40 = سعر الوحدة');
    assert.strictEqual(afterB.data.invoiceCap, 40, 'والمتاح وحدة واحدة');
    assert.strictEqual(afterB.data.capNote, null, 'السقف لم ينقص عن السعر ⇒ لا صف');

    // ── الحمولة تحمل القرار، ولا تُترك الشاشة تُنسّق شيئًا ──
    // كان هنا فحص لصفحة `pages/return.html` عندنا: صفّ السبب مخفيًّا في القالب،
    // وخلية تُملأ بـ`capNote`. الصفحة ذهبت مع استبدال الشجرة، فبقي ما يخصّنا:
    // أن إظهار الصف محسوم في الردّ نفسه (نصّ أو null)، وأن كل رقم مال يصل
    // منسَّقًا بمنزلتين — فلا تحتاج الشاشة `toFixed` ولا اختيار منزلة.
    assert.strictEqual(typeof after.data.capNote, 'string', 'وجود السبب ⇒ نص: الصف يظهر');
    assert.strictEqual(closed.data.capNote, null, 'وانتفاؤه ⇒ null: الصف يُخفى');
    for (const k of ['unitPriceText', 'paidText', 'refundedText', 'unitCapText', 'invoiceCapText', 'drawerText']) {
      assert.match(String(after.data[k]), /^\d+\.\d{2}$/, `${k} يصل منسَّقًا بمنزلتين`);
    }
  });
});
