'use strict';

/**
 * اختبارات المرتجع — t15..t30، وt37.
 *
 * كل اختبار يبدأ بكتلة FIXTURE / ADDS: الصنف وتكلفته وسعره وكميته، وما يضيفه
 * الاختبار فوق ذلك. لا رقم في المتن بلا أصل مذكور هنا.
 *
 * كل قياس يُقرأ باستعلام مستقل عن الكود الذي كتب الصف.
 *
 * t29 يعمل بعمليتين منفصلتين على اتصالين مستقلين — التزامن لا يُحاكى على
 * اتصال واحد. t30 يقارن سجلّين: ما يقوله صف البيع وما تقوله قيود الدرج.
 * t37 يقف على حدّ السقف من الجهتين: فوقه رفض، وتحته رسوم، وعنده لا رسوم.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync, fork } = require('child_process');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend, openUnits } = require('../src/backend/returns');
const { walletTypeFor } = require('../src/backend/wallets');
const { DatabaseSync } = require('node:sqlite');
const { BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');

/** قاعدة نظيفة + الشريحتان جاهزتان */
function fresh(fn) {
  const dir = tempDir('elos-return-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  const returns = new ReturnBackend({ db: app });
  slice.provision();
  try {
    return fn({ app, slice, returns, dbPath, dir });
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
// المرتجع
// ══════════════════════════════════════════════════════════════════

test('t15 — إرجاع 1 من 3: المخزون +1، حركة واحدة، والاسترداد وحدة واحدة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120  →  على الرف 7 · ثم إرجاع 1  →  على الرف 8
  //          سعر الوحدة في البيعة = 120 / 3 = 40  →  الاسترداد 40 · الرسوم 0
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    const r = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });

    assert.strictEqual(r.quantity, 1);
    assert.strictEqual(r.unitPrice, 40, 'سعر الوحدة من المدفوع ÷ الكمية');
    assert.strictEqual(r.refundAmount, 40);
    assert.strictEqual(r.refundableAfter, 80, 'بقي من المدفوع 80 — وحدتان');
    assert.strictEqual(r.status, 'completed', 'إرجاع جزئي لا يغلق البيعة');

    const onHand = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(onHand, 8, '10 − 3 + 1');

    const rows = rawAll(dbPath, "SELECT id, quantity q, unit_price u, total_price t FROM accessory_movements WHERE type = 'return'");
    assert.strictEqual(rows.length, 1, 'حركة إرجاع واحدة');
    assert.strictEqual(Number(rows[0].q), 1, 'كمية موجبة — البضاعة عادت');
    assert.strictEqual(Number(rows[0].t), -40, 'قيمة سالبة على الحركة');

    const out = raw(dbPath, "SELECT ref, kind FROM cash_ledger WHERE kind = 'out'");
    assert.strictEqual(out.ref, 'accessory_return', 'مرجع قيد الخروج');
  });
});

test('t16 — إرجاع آخر قطعة ثم طلب واحدة أخرى: رفض صريح بلا حركة ولا قيد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 2 × 40 = 80  →  على الرف 8 · إرجاع 1 (المتاح 1) · إرجاع 1 (آخر قطعة)
  //          ثم طلب 1 أخرى  →  المتاح 0  ⇒  رفض E_RETURN_QUANTITY_EXCEEDED
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });

    returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });
    const last = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });
    assert.strictEqual(last.availableAfter, 0, 'لا متاح بعد آخر قطعة');
    assert.strictEqual(last.status, 'returned', 'البيعة أُغلقت بالإرجاع الكامل');

    const before = {
      movements: rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length,
      cash: rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'out'").length,
      stock: Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q),
    };

    assert.throws(
      () => returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 }),
      (e) => e.code === 'E_RETURN_QUANTITY_EXCEEDED',
      'يجب أن يُرفض صراحةً'
    );

    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length, before.movements, 'لا حركة جديدة');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'out'").length, before.cash, 'لا قيد جديد');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), before.stock, 'المخزون لم يتغير');
    assert.strictEqual(Number(raw(dbPath, 'SELECT returned_quantity r FROM accessory_movements WHERE id = ?', [sale.saleId]).r), 2, 'المرتجع تراكم إلى 2');
  });
});

test('t17 — طلب استرداد 999 على وحدة بـ 40: رفض صريح بلا كتابة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 1 × 40 = 40  →  على الرف 9 · الدرج 40
  //          إرجاع 1 بطلب استرداد 999  ⇒  السقف 40  ⇒  رفض E_RETURN_INVALID_AMOUNT
  //          والرسالة تحمل الرقمين: 999 و40
  //
  //          كان هذا الاختبار يتوقّع القصّ إلى 40. القصّ ليس تسامحًا: الكاشير
  //          يظن أنه أرجع 999 والعميل أخذ 40، أو العكس. الطلب الخاطئ يُرفض.
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40 });

    const snapshot = () => ({
      movements: rawAll(dbPath, 'SELECT id FROM accessory_movements ORDER BY id').length,
      cash: rawAll(dbPath, 'SELECT id FROM cash_ledger ORDER BY id').length,
      stock: Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q),
      counter: raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'return'"),
      refund: Number(raw(dbPath, 'SELECT refund_amount r FROM accessory_movements WHERE id = ?', [sale.saleId]).r || 0),
      returned: Number(raw(dbPath, 'SELECT returned_quantity q FROM accessory_movements WHERE id = ?', [sale.saleId]).q || 0),
    });
    const before = snapshot();

    let caught = null;
    try {
      returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1, refundAmount: 999 });
    } catch (err) {
      caught = err;
    }

    assert.ok(caught, 'طلب 999 على سقف 40 يجب أن يُرفض');
    assert.strictEqual(caught.code, 'E_RETURN_INVALID_AMOUNT');
    assert.ok(caught.message.includes('999'), `الرسالة تسمّي المطلوب: ${caught.message}`);
    assert.ok(caught.message.includes('40'), `والسقف: ${caught.message}`);
    assert.strictEqual(caught.details.requested, 999, 'المطلوب في التفاصيل');
    assert.strictEqual(caught.details.cap, 40, 'والسقف في التفاصيل');

    assert.deepStrictEqual(snapshot(), before, 'لا كتابة بعد الرفض');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'out'").length, 0, 'لا قيد خروج');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length, 0, 'لا حركة إرجاع');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), 9, 'المخزون لم يعد');
    assert.strictEqual(before.counter.n, 0, 'عدّاد المرتجع صفر — لا RET- محروق');
  });
});

test('t18 — استرداد 30 على وحدة بـ 40: الباقي 10 يبقى قابلًا للاسترداد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 1 × 40 = 40  →  الدرج 40 · إرجاع 1 بطلب استرداد 30
  //          الاسترداد 30 · المتبقي 10 (لا «رسوم») · المتاح يبقى 1
  //          ثم إرجاع 10 في مرتجع ثانٍ: الوحدة لا تعود مرتين، والمال يُقفل
  //
  //          هذه هي الحالة التي كانت تُغلق الفاتورة على عميل باقٍ له 10:
  //          كان المتاح يصير 0 لأن العدّاد نزل بالكمية لا بالمال.
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40 });

    const r = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1, refundAmount: 30 });

    assert.strictEqual(r.refundAmount, 30);
    assert.strictEqual(r.refundableAfter, 10, 'الباقي من المدفوع 10 — مال لا غرامة');
    assert.strictEqual(r.status, 'completed', 'الفاتورة لم تُغلق: بقي مال');
    assert.strictEqual(r.availableAfter, 1, 'والمتاح وحدة واحدة — الباقي قابل للاسترداد');

    const saleRow = raw(dbPath, 'SELECT refund_amount r, return_fee f FROM accessory_movements WHERE id = ?', [sale.saleId]);
    assert.strictEqual(Number(saleRow.r), 30);
    assert.strictEqual(Number(saleRow.f || 0), 0, 'لا رسوم تُكتب على صف البيعة');

    const out = raw(dbPath, "SELECT amount a FROM cash_ledger WHERE kind = 'out'");
    assert.strictEqual(Number(out.a), 30, 'الدرج يسجّل 30 لا 40');

    const balance = raw(dbPath,
      "SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b FROM cash_ledger");
    assert.strictEqual(Number(balance.b), 10, '40 داخل − 30 خارج');

    // ── الباقي يُسترد فعلًا: المرتجع الثاني مال لا بضاعة ──
    const stockBefore = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(stockBefore, 10, 'الوحدة عادت مرة واحدة: 10 − 1 + 1');

    const r2 = returns.createReturn({
      saleId: sale.saleId,
      openQtySeen: returns.availableToReturn(sale.saleId),
      quantity: 1,
      refundAmount: 10,
    });
    assert.strictEqual(r2.refundAmount, 10, 'الـ10 المتبقية استُردت');
    assert.strictEqual(r2.refundableAfter, 0, 'وأُغلقت الفاتورة الآن');
    assert.strictEqual(r2.status, 'returned');
    assert.strictEqual(r2.stockDelta, 0, 'الوحدة عادت سابقًا — لا تعود مرتين');
    assert.strictEqual(
      Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q),
      stockBefore,
      'المخزون لم يتحرك في المرتجع المالي'
    );

    const totalOut = raw(dbPath,
      "SELECT COALESCE(SUM(amount), 0) s FROM cash_ledger WHERE kind = 'out'");
    assert.strictEqual(Number(totalOut.s), 40, 'مجموع ما خرج = المدفوع بالضبط، لا 50');
  });
});

test('t19 — قيد الخروج على نفس wallet_id الذي دخل عليه البيع', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     المحفظة الافتراضية #1 موجودة أولًا (is_default=1) · محفظة ثانية #2 (is_default=0)
  //          بيع 1 × 40 على #2 · إرجاع 1
  //          قيد الخروج يجب أن يحمل wallet_id = 2، لا الافتراضية 1
  fresh(({ app, slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);

    // الافتراضية أولًا حتى تأخذ #1، وإلا أخذت المحفظة الثانية الرقم 1 ومرّ الاختبار بلا معنى
    const w1 = app.db.prepare(
      `INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
       VALUES ('الخزنة النقدية', 'cash', 1, 1, 1)`
    ).run();
    const ins = app.db.prepare(
      `INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
       VALUES ('خزنة الفرع الثانية', 'cash', 1, 0, 1)`
    ).run();

    const defaultWallet = Number(w1.lastInsertRowid);
    const secondWallet = Number(ins.lastInsertRowid);
    assert.strictEqual(defaultWallet, 1, 'الافتراضية #1');
    assert.strictEqual(secondWallet, 2, 'الثانية #2 — رقم مختلف فعلًا');

    const sale = slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40, walletId: secondWallet });
    const r = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });

    const inRow = raw(dbPath, "SELECT wallet_id w FROM cash_ledger WHERE kind = 'in'");
    const outRow = raw(dbPath, "SELECT wallet_id w FROM cash_ledger WHERE kind = 'out'");

    assert.strictEqual(Number(inRow.w), secondWallet, 'البيع دخل على المحفظة الثانية');
    assert.strictEqual(Number(outRow.w), secondWallet, 'المرتجع خرج من نفس المحفظة');
    assert.notStrictEqual(Number(outRow.w), defaultWallet, 'ليس الافتراضية');
    assert.strictEqual(r.walletId, secondWallet);
    assert.strictEqual(Number(outRow.w), Number(inRow.w));
  });
});

test('t20 — مجموع الحركات = الرصيد على الرف بعد المرتجعات أيضًا', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 (→7) · إرجاع 1 (→8) · بيع 2 (→6) · إرجاع 2 (→8)
  //          المجموع المتوقع للحركات = 10 − 3 + 1 − 2 + 2 = 8
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);

    const s1 = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    returns.createReturn({ saleId: s1.saleId, openQtySeen: returns.availableToReturn(s1.saleId), quantity: 1 });
    const s2 = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });
    returns.createReturn({ saleId: s2.saleId, openQtySeen: returns.availableToReturn(s2.saleId), quantity: 2 });

    const sum = Number(raw(dbPath, 'SELECT COALESCE(SUM(quantity),0) s FROM accessory_movements WHERE accessory_id = ?', [it.itemId]).s);
    const onHand = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);

    assert.strictEqual(sum, 8, 'مجموع الحركات');
    assert.strictEqual(onHand, 8, 'الرصيد على الرف');
    assert.strictEqual(sum, onHand, 'المجموع = الرصيد بعد المرتجعات');
    assert.strictEqual(slice.movementSum(it.itemId), onHand, 'ودالة الشريحة توافق');
  });
});

test('t21 — بيعة مكررة بنفس رقم الفاتورة والصنف: duplicate بلا كتابة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 2 × 40 برقم خارجي ACC-900001  →  على الرف 8 · حركة واحدة · قيد واحد
  //          ثم نفس الرقم ونفس الصنف مرة أخرى  ⇒  duplicate:true بلا خصم ولا قيد
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const number = 'ACC-900001';

    const first = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40, invoiceNumber: number });
    assert.strictEqual(first.duplicate, false);
    assert.strictEqual(first.invoiceNumber, number);

    const stockAfterFirst = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);

    const again = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40, invoiceNumber: number });

    assert.strictEqual(again.duplicate, true, 'نجاح بلا كتابة');
    assert.strictEqual(again.saleId, first.saleId, 'نفس صف البيعة');
    assert.strictEqual(again.cashEntryId, first.cashEntryId, 'نفس القيد النقدي');

    const sales = rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'sale' AND invoice_number = ?", [number]);
    assert.strictEqual(sales.length, 1, 'حركة بيع واحدة');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'in'").length, 1, 'قيد نقدي واحد');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), stockAfterFirst, 'المخزون لم يُخصم مرتين');
  });
});

test('t22 — t1..t14 ما زالت خضراء وخط الأساس لم يتغير', () => {
  // FIXTURE  لا صنف ولا بيع — تشغيل شريحة الاختبارات كعملية منفصلة + قاعدة نظيفة
  // ADDS     لا شيء: القراءة من مخرجات المشغّل ومن config/baseline.ref.json
  // windows-fix: عملية الاختبار الأم تضع NODE_TEST_CONTEXT في البيئة؛
  // توريثها يجعل الابن يخرج بترميز V8 الثنائي بدل TAP فيستحيل قراءته.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ['--test-reporter=tap', path.join(__dirname, 'slice.test.js')], {
    encoding: 'utf8',
    cwd: ROOT,
    env,
  });
  const out = `${run.stdout || ''}\n${run.stderr || ''}`;
  const pass = /^# pass (\d+)$/m.exec(out);
  const fail = /^# fail (\d+)$/m.exec(out);

  assert.ok(pass, `لم أقرأ المحصلة:\n${out.slice(-2000)}`);
  assert.strictEqual(Number(fail[1]), 0, `شريحة 3 ما زالت حمراء:\n${out.slice(-2000)}`);
  assert.strictEqual(Number(pass[1]), 18, 't1..t14 + الخطوات الخمس');

  fresh(({ app }) => {
    const s = app.status(BASELINE);
    assert.strictEqual(s.tables, 116); // windows-fix ledger: 4.3.1 store schema M206/M207 (+4 store tables), baseline regenerated
    assert.strictEqual(s.fks, 75);
    assert.strictEqual(s.indexes, 357); // +7 store indexes (baseline.ref)
    assert.strictEqual(s.triggers, 519); // +5 store triggers (baseline.ref)
    assert.strictEqual(s.views, 2);
    assert.strictEqual(s.sqlHash, BASELINE.sqlHash, 'بصمة المخطط لم تتغير');
    assert.strictEqual(s.sqlObjects, BASELINE.sqlObjects);
    for (const row of s.rows) assert.strictEqual(row.ok, true, `الصف «${row.label}» مخالف`);
  });
});

test('t23 — طريقة دفع غير النقد تُرفض صراحةً قبل أي كتابة', () => {  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     لا بيع: محاولة بيع ببطاقة  →  ValidationError بلا حركة ولا قيد ولا خصم
  fresh(({ slice, dbPath }) => {
    assert.throws(
      () => walletTypeFor('card'),
      (e) => e.code === 'E_INVALID_INPUT',
      'walletTypeFor يجب أن يرفض غير النقد'
    );
    assert.strictEqual(walletTypeFor('cash'), 'cash', 'النقد يمر');

    const it = slice.createItem(SEED);
    assert.throws(
      () => slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40, paymentMethod: 'card' }),
      (e) => e.code === 'E_INVALID_INPUT'
    );

    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'sale'").length, 0, 'لا حركة بيع');
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM cash_ledger').length, 0, 'لا قيد نقدي');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), 10, 'المخزون كما هو');
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM payment_wallets').length, 0, 'لم تُنشأ محفظة');
  });
});

test('t24 — سعر الوحدة للاسترداد من المدفوع، لا من سعر الكتالوج', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 (مدفوع 120) · ثم paid_amount = 90 على صف البيعة
  //          البيع الآجل غير مدعوم — التعديل هنا فقط ليُثبت أن السعر يأتي من
  //          (paid_amount || total_price) ÷ الكمية كما في db.js:8619، لا من الكتالوج.
  //          إرجاع 1  ⇒  90 ÷ 3 = 30، لا 40.
  fresh(({ app, slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    app.db.prepare('UPDATE accessory_movements SET paid_amount = 90 WHERE id = ?').run(sale.saleId);

    const r = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });

    assert.strictEqual(r.unitPrice, 30, 'المدفوع 90 ÷ 3 وحدات');
    assert.strictEqual(r.maxRefund, 30, 'السقف 30 لا 40');
    assert.strictEqual(r.refundAmount, 30, 'الاسترداد 30');

    const catalog = Number(raw(dbPath, 'SELECT sale_price p FROM accessories WHERE id = ?', [it.itemId]).p);
    assert.strictEqual(catalog, 40, 'سعر الكتالوج ما زال 40 — والاسترداد لم يأخذ به');
  });
});
// المرحلة 4.1 — الثوابت النقدية الثلاثة
// ══════════════════════════════════════════════════════════════════

test('t25 — سقف تراكمي: 10.00 على 6 وحدات لا تصير 10.02', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 6 × (10 ÷ 6) = 10.00  →  على الرف 4 · ثم ستة مرتجعات، كل واحد وحدة
  //          سعر الوحدة = 10.00 ÷ 6 = 1.6666666666666667  ⇒  سقف المرتجع 1.67
  //          1.67 × 6 = 10.02  ⇒  المرتجع السادس يمتص الفرق: 1.65 لا 1.67
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 6, unitPrice: 10 / 6 });
    assert.strictEqual(sale.total, 10, 'البيعة 10.00 بالضبط');

    const refunds = [];
    const remaining = [];
    for (let i = 0; i < 6; i += 1) {
      const r = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });
      refunds.push(r.refundAmount);
      remaining.push(r.remainingPaid);
    }

    assert.deepStrictEqual(
      refunds,
      [1.67, 1.67, 1.67, 1.67, 1.67, 1.65],
      'خمسة بالتقريب العادي، والسادس يمتص الفرق'
    );
    assert.strictEqual(remaining[5], 1.65, 'الباقي من المدفوع قبل المرتجع الأخير');

    const out = raw(dbPath,
      "SELECT COALESCE(SUM(amount), 0) s, count(*) c FROM cash_ledger WHERE kind = 'out' AND ref = 'accessory_return'");
    assert.strictEqual(Number(out.c), 6, 'ستة قيود خروج');
    assert.strictEqual(Number(Number(out.s).toFixed(2)), 10.00, 'مجموع الخارج = المدفوع بالضبط');

    const saleRow = raw(dbPath, 'SELECT refund_amount r, return_fee f, returned_quantity q FROM accessory_movements WHERE id = ?', [sale.saleId]);
    assert.strictEqual(Number(saleRow.r), 10, 'الاسترداد المتراكم = 10.00');
    assert.strictEqual(Number(saleRow.f), 0, 'لا رسوم — العميل لم يخسر فرق التقريب');
    assert.strictEqual(Number(saleRow.q), 6, 'كل الوحدات عادت');
  });
});

test('t26 — المرتجع رقمه RET-000001 والبيعة تبقى ACC-000001', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 برقم ACC-000001 · إرجاع 1 وحدة
  //          حركة الإرجاع تحمل RET-000001، وملاحظتها تسمّي ACC-000001
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    assert.strictEqual(sale.invoiceNumber, 'ACC-000001', 'البيعة أخذت ACC-000001');

    const r = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });
    assert.strictEqual(r.returnInvoiceNumber, 'RET-000001', 'المرتجع أخذ RET-000001');

    const ret = raw(dbPath,
      `SELECT invoice_number n, notes, unit_price u, total_price t, paid_amount p, quantity q
         FROM accessory_movements WHERE type = 'return'`);
    assert.strictEqual(ret.n, 'RET-000001', 'رقم المرتجع على حركته');
    assert.ok(ret.notes.includes('ACC-000001'), `الملاحظة تسمّي فاتورة البيع: ${ret.notes}`);
    assert.ok(!ret.notes.includes('RET-'), `ولا تسمّي رقمها هي: ${ret.notes}`);
    assert.strictEqual(Number(ret.q), 1, 'كمية موجبة');
    assert.strictEqual(Number(ret.u), 40, 'وحدة الحركة = 40 ÷ 1');
    assert.strictEqual(Number(ret.t), -40, 'total_price سالب');
    assert.strictEqual(Number(ret.p), -40, 'paid_amount سالب');

    const saleRow = raw(dbPath, 'SELECT invoice_number n, returned_quantity q FROM accessory_movements WHERE id = ?', [sale.saleId]);
    assert.strictEqual(saleRow.n, 'ACC-000001', 'صف البيع لم يأخذ رقم المرتجع');
    assert.strictEqual(Number(saleRow.q), 1, 'returned_quantity = 1 — الترقيم لا يمسّها');

    const counters = rawAll(dbPath, 'SELECT type, prefix, last_number n FROM invoice_counters ORDER BY type');
    assert.deepStrictEqual(
      counters.map((c) => `${c.type}:${c.prefix}${c.n}`),
      ['accessory_sale:ACC-1', 'expense:EXP-0', 'held:H-0', 'held_purchase:HP-0', 'purchase:PUR-0', 'repair:REP-0', 'return:RET-1', 'sale:SAL-0', 'stocktake:ST-0'],
      'عدّادان مستقلان'
    );
  });
});

test('t27 — مرتجع يفشل بعد حجز الرقم لا يحرقه', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيعتان × 3 وحدات · مرتجع ناجح على الأولى (RET-000001)
  //          ثم مرتجع على الثانية يفشل بقيد خارج مفروض (trigger مؤقت) بعد حجز RET-000002
  //          ⇒ العدّاد يبقى 1، ولا حركة ولا خصم مخزون · والإعادة تأخذ RET-000002
  fresh(({ app, slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const a = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    const b = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    assert.strictEqual(returns.createReturn({ saleId: a.saleId, openQtySeen: returns.availableToReturn(a.saleId), quantity: 1 }).returnInvoiceNumber, 'RET-000001');

    // فشل مقصود بعد حجز الرقم: أي قيد خارج على الدرج يفشل المعاملة كلها
    app.db.exec(`
      CREATE TEMP TRIGGER abort_return_cash BEFORE INSERT ON cash_ledger
      WHEN NEW.kind = 'out'
      BEGIN SELECT RAISE(ABORT, 'اختبار: فشل مقصود بعد حجز الرقم'); END;
    `);

    const stockBefore = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    const cashBefore = rawAll(dbPath, 'SELECT id FROM cash_ledger').length;
    const mvBefore = rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length;

    assert.throws(
      () => returns.createReturn({ saleId: b.saleId, openQtySeen: returns.availableToReturn(b.saleId), quantity: 1 }),
      /فشل مقصود بعد حجز الرقم/,
      'المعاملة يجب أن تفشل'
    );

    app.db.exec('DROP TRIGGER abort_return_cash');

    const counter = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'return'");
    assert.strictEqual(Number(counter.n), 1, 'العدّاد لم يتحرك — الرقم لم يُحرق');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), stockBefore, 'المخزون كما هو');
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM cash_ledger').length, cashBefore, 'لا قيد جديد');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length, mvBefore, 'لا حركة إرجاع جديدة');
    assert.strictEqual(Number(raw(dbPath, 'SELECT returned_quantity q FROM accessory_movements WHERE id = ?', [b.saleId]).q || 0), 0, 'صف البيعة لم يمسّ');

    const retry = returns.createReturn({ saleId: b.saleId, openQtySeen: returns.availableToReturn(b.saleId), quantity: 1 });
    assert.strictEqual(retry.returnInvoiceNumber, 'RET-000002', 'نفس الرقم الذي كان سيأخذه');
  });
});

test('t28 — الدرج لا يصير سالبًا: استرداد أكبر من رصيد محفظته يُرفض بلا كتابة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     محفظة #1 (افتراضية) ومحفظة #2 · بيع 3 × 40 = 120 على #2  →  درج #2 = 120 · الرف 7
  //          ثم قيد خروج مشروع 100 على #2  →  درج #2 = 20
  //          ثم إيداع 500 على #1  →  درج #1 = 500، والمجموع على كل المحافظ 520
  //          إرجاع 1 وحدة سقفه 40 > 20  ⇒  رفض E_RETURN_INSUFFICIENT_DRAWER
  //          الحارس على محفظة البيعة وحدها: لو جمع كل المحافظ لمرّ (520 > 40).
  fresh(({ app, slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);

    const w1 = app.db.prepare(
      `INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
       VALUES ('الخزنة النقدية', 'cash', 1, 1, 1)`
    ).run();
    const w2 = app.db.prepare(
      `INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
       VALUES ('خزنة الفرع الثانية', 'cash', 1, 0, 1)`
    ).run();
    const wallet1 = Number(w1.lastInsertRowid);
    const wallet2 = Number(w2.lastInsertRowid);

    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40, walletId: wallet2 });

    app.db.prepare(
      `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
       VALUES ('out', 100, 'drawer_withdrawal', 'سحب مشروع من الدرج', 'cash', ?, 1, datetime('now','localtime'))`
    ).run(wallet2);

    app.db.prepare(
      `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
       VALUES ('in', 500, 'cash_deposit', 'إيداع في محفظة أخرى', 'cash', ?, 1, datetime('now','localtime'))`
    ).run(wallet1);

    const balanceOf = (id) => Number(raw(dbPath,
      `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
         FROM cash_ledger WHERE wallet_id = ?`, [id]).b);
    const balanceAll = () => Number(raw(dbPath,
      "SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b FROM cash_ledger").b);

    assert.strictEqual(balanceOf(wallet2), 20, 'درج البيعة: 120 − 100');
    assert.strictEqual(balanceOf(wallet1), 500, 'المحفظة الأخرى');
    assert.strictEqual(balanceAll(), 520, 'المجموع على كل المحافظ — يكفي 40 وزيادة');

    const stockBefore = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    const counterBefore = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'return'");

    assert.throws(
      () => returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 }),
      (e) => e.code === 'E_RETURN_INSUFFICIENT_DRAWER',
      'الصرف فوق رصيد محفظته يجب أن يُرفض صراحةً'
    );

    assert.strictEqual(balanceOf(wallet2), 20, 'درج البيعة ما زال 20');
    assert.strictEqual(balanceOf(wallet1), 500, 'المحفظة الأخرى لم تُمسّ');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), stockBefore, 'المخزون لم يتغير');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length, 0, 'لا حركة إرجاع');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM cash_ledger WHERE ref = 'accessory_return'").length, 0, 'لا قيد مرتجع');
    assert.strictEqual(Number(raw(dbPath, 'SELECT returned_quantity q FROM accessory_movements WHERE id = ?', [sale.saleId]).q || 0), 0, 'صف البيعة لم يمسّ');

    const counterAfter = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'return'");
    assert.strictEqual(counterAfter.n, counterBefore.n, 'عدّاد المرتجع لم يتحرّك');
    assert.strictEqual(counterAfter.n, 0, 'عدّاد المرتجع صفر — لا رقم محروق');
  });
});

// ══════════════════════════════════════════════════════════════════
// المرحلة 5.1 — التزامن والاتفاق بين السجلّين
// ══════════════════════════════════════════════════════════════════

/**
 * يطلق مرتجعين في نفس اللحظة، كل واحد في عملية منفصلة باتصاله المستقل.
 *
 * النسخة نفسها المستخدمة في raceSales (slice.test.js): العامل يفتح القاعدة،
 * يعلن جهوزيته، ثم ينتظر «go» — فلا يبدأ أحدهما قبل أن يكون الآخر مستعدًا.
 * الفارق الوحيد: العامل هنا يقرأ المتاح بنفسه ويمرّره كـ openQtySeen، تمامًا
 * كما تفعل الشاشة بعد return:lookup.
 */
function raceReturns(dbPath, a, b) {
  const worker = path.join(__dirname, 'fixtures', 'return-worker.js');

  const spawnOne = (cfg) => {
    const child = fork(worker, [JSON.stringify(cfg)], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const st = { child, result: null, stderr: '' };
    child.stderr.on('data', (d) => { st.stderr += d.toString(); });
    child.stdout.resume();

    const ready = new Promise((resolve, reject) => {
      child.once('message', (m) => {
        if (m && m.ready) resolve();
        else reject(new Error('استجابة غير متوقعة من العامل: ' + JSON.stringify(m)));
      });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (!st.result) reject(new Error(`العامل خرج مبكرًا (${code}) ${st.stderr}`));
      });
    });

    const done = new Promise((resolve) => {
      child.on('message', (m) => { if (m && !m.ready) st.result = m; });
      child.once('exit', () => resolve(st.result || { ok: false, code: 'E_WORKER_NO_RESULT' }));
    });

    return { child, ready, done };
  };

  const x = spawnOne(a);
  const y = spawnOne(b);

  return Promise.all([x.ready, y.ready]).then(async () => {
    // كلاهما فتح اتصاله بالفعل — الآن أطلق المرتجعين معًا
    x.child.send('go');
    y.child.send('go');
    return Promise.all([x.done, y.done]);
  });
}

test('t29 — درجان يتسابقان: مرتجع واحد ينجح والآخر يُرفض، والرصيد لا يصير سالبًا', async () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     محفظة #1 نقدية (افتراضية) · بيعتان × 3 × 40 = 120 كلتاهما على #1
  //          ⇒ الدرج 240 · على الرف 4
  //          سحب مشروع 200  ⇒  الدرج 40
  //          مرتجعان متزامنان على بيعتين مختلفتين: 40 + 40 = 80 > 40
  //          ⇒ نجاح واحد، ورفض واحد بـ E_RETURN_INSUFFICIENT_DRAWER، والدرج 0 لا −40
  //
  //          على بيعتين لا على بيعة واحدة: لو كانا على بيعة واحدة لسبقهما حارس
  //          الرؤية القديمة (t35) إلى الرفض، وما وصل الاختبار إلى حارس الدرج.
  //
  //          ملاحظة على المسار: المرتجعان يُنفَّذان في عمليتين، ولكل واحدة اتصالها.
  //          التزامن هنا حقيقي لا محاكى على اتصال واحد.

  const dir = tempDir('elos-race-return-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();

  try {
    const slice = new SliceBackend({ db: app });
    slice.provision();
    const it = slice.createItem(SEED);

    const w1 = app.db.prepare(
      `INSERT INTO payment_wallets (name, type, is_active, is_default, branch_id)
       VALUES ('الخزنة النقدية', 'cash', 1, 1, 1)`
    ).run();
    const wallet1 = Number(w1.lastInsertRowid);

    const saleA = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40, walletId: wallet1 });
    const saleB = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40, walletId: wallet1 });

    app.db.prepare(
      `INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, branch_id, created_at)
       VALUES ('out', 200, 'drawer_withdrawal', 'سحب مشروع قبل التسابق', 'cash', ?, 1, datetime('now','localtime'))`
    ).run(wallet1);

    const balanceOf = () => Number(raw(dbPath,
      `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
         FROM cash_ledger WHERE wallet_id = ?`, [wallet1]).b);

    assert.strictEqual(balanceOf(), 40, '240 داخل − 200 خارج');
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), 4, '10 − 3 − 3');

    const results = await raceReturns(
      dbPath,
      { dbPath, saleId: saleA.saleId, quantity: 1 },
      { dbPath, saleId: saleB.saleId, quantity: 1 }
    );

    const ok = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);

    assert.strictEqual(ok.length, 1, `نجاح واحد بالضبط — وصل: ${JSON.stringify(results)}`);
    assert.strictEqual(rejected.length, 1, 'رفض واحد بالضبط');
    assert.strictEqual(
      rejected[0].code,
      'E_RETURN_INSUFFICIENT_DRAWER',
      `كود الرفض: ${JSON.stringify(rejected[0])}`
    );
    assert.strictEqual(Number(ok[0].refund), 40, 'الناجح استرد 40');
    assert.strictEqual(Number(ok[0].drawerAfter), 0, 'الدرج صفر بعد الصرف — لا سالب');

    const finalBalance = balanceOf();
    assert.strictEqual(finalBalance, 0, 'الرصيد النهائي 0');
    assert.ok(finalBalance >= 0, 'الرصيد لم يصبح سالبًا في أي لحظة مرئية');

    assert.strictEqual(
      rawAll(dbPath, "SELECT id FROM cash_ledger WHERE kind = 'out' AND ref = 'accessory_return'").length,
      1,
      'قيد خروج واحد — للمرتجع الناجح'
    );
    assert.strictEqual(
      rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length,
      1,
      'حركة إرجاع واحدة'
    );
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), 5, '4 + 1 مرة واحدة');

    const counter = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'return'");
    assert.strictEqual(Number(counter.n), 1, 'رقم مرتجع واحد صُرف — المرفوض لم يحرق رقمًا');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t30 — السجلّان يتفقان: refund_amount على صف البيع = مجموع قيود الخروج لرقم RET-', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120  ⇒  على الرف 7 · الدرج 120
  //          (أ) إرجاع 1 كامل           ⇒ 40   · التراكم 40
  //          (ب) إرجاع 1 باسترداد 25    ⇒ 25   · التراكم 65  (الرسوم 15)
  //          (ج) إرجاع 1 كامل           ⇒ 40   · التراكم 105
  //
  //          الشرط في كل مرحلة: عمود refund_amount على صف البيع = مجموع
  //          cash_ledger.amount للصفوف kind='out' التي تحمل رقم المرتجع نفسه.
  //          الربط بالرقم لا بالمبلغ: مبلغان متساويان كانا سيمرّان بالحظ.
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    // مجموع ما خرج لهذا الرقم بالتحديد — لاحقة الرقم في الملاحظة
    const outSum = (retNo) => Number(raw(dbPath,
      "SELECT COALESCE(SUM(amount), 0) s FROM cash_ledger WHERE kind = 'out' AND note LIKE ?",
      [`%${retNo}`]).s);

    const saleRefund = () => Number(raw(dbPath,
      'SELECT refund_amount r FROM accessory_movements WHERE id = ?', [sale.saleId]).r || 0);

    const outCount = () => Number(raw(dbPath,
      "SELECT count(*) c FROM cash_ledger WHERE kind = 'out'").c);

    // ── (أ) مرتجع واحد كامل ──
    const r1 = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });
    assert.strictEqual(r1.refundAmount, 40);
    assert.strictEqual(outCount(), 1, 'قيد خروج واحد بعد أول مرتجع');
    assert.strictEqual(saleRefund(), 40, '(أ) صف البيع يقول 40');
    assert.strictEqual(outSum(r1.returnInvoiceNumber), 40, '(أ) قيود RET-000001 تجمع 40');

    // ── (ب) مرتجع جزئي: 25 من سقف 40 ──
    const r2 = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1, refundAmount: 25 });
    assert.strictEqual(r2.refundAmount, 25);
    assert.strictEqual(r2.refundableAfter, 55, 'الباقي 55 — لا رسوم تُغلق الباقي');
    assert.strictEqual(outCount(), 2);
    assert.strictEqual(saleRefund(), 65, '(ب) صف البيع تراكم إلى 65');
    assert.strictEqual(outSum(r2.returnInvoiceNumber), 25, '(ب) قيود RET-000002 تجمع 25');
    assert.strictEqual(outSum(r1.returnInvoiceNumber), 40, '(ب) ولم يمسّ قيود RET-000001');

    // ── (ج) عدة مرتجعات على نفس البيعة ──
    const r3 = returns.createReturn({ saleId: sale.saleId, openQtySeen: returns.availableToReturn(sale.saleId), quantity: 1 });
    assert.strictEqual(r3.refundAmount, 40);
    assert.strictEqual(outCount(), 3, 'قيد لكل مرتجع، لا أكثر');
    assert.strictEqual(saleRefund(), 105, '(ج) صف البيع 40 + 25 + 40');

    const outs = rawAll(dbPath, "SELECT amount, note FROM cash_ledger WHERE kind = 'out' ORDER BY id");
    const total = outs.reduce((s, r) => s + Number(r.amount), 0);
    assert.strictEqual(Number(total.toFixed(2)), saleRefund(), 'مجموع كل قيود الخروج = refund_amount');

    // كل قيد منسوب إلى رقم مرتجع موجود — لا قيد بلا اسم
    const retNos = rawAll(dbPath,
      "SELECT invoice_number n FROM accessory_movements WHERE type = 'return' ORDER BY id").map((r) => r.n);
    assert.strictEqual(retNos.length, 3, 'ثلاثة أرقام مرتجع');
    for (const row of outs) {
      const named = retNos.filter((n) => String(row.note).endsWith(n));
      assert.strictEqual(named.length, 1, `القيد «${row.note}» يجب أن يسمّي مرتجعًا واحدًا بالضبط`);
    }

    // مجموع ما نُسب لكل رقم = المجموع الكلي: لا صف يتيم ولا صف يُحسب مرتين
    const perReturn = retNos.reduce((s, n) => s + outSum(n), 0);
    assert.strictEqual(Number(perReturn.toFixed(2)), Number(total.toFixed(2)), 'التوزيع يغطي المجموع بالضبط');

    // والحركات نفسها: مجموع paid_amount السالبة على المرتجعات = ما خرج
    const mvPaid = Number(raw(dbPath,
      "SELECT COALESCE(SUM(paid_amount), 0) s FROM accessory_movements WHERE type = 'return'").s);
    assert.strictEqual(Number(Math.abs(mvPaid).toFixed(2)), saleRefund(), 'حركات الإرجاع وقيود الدرج متطابقة');
  });
});

// ══════════════════════════════════════════════════════════════════
// المرحلة 5.1 — التزامن والاتفاق بين السجلّين
// ══════════════════════════════════════════════════════════════════

/**
 * يطلق مرتجعين في نفس اللحظة، كل واحد في عملية منفصلة باتصاله المستقل.
 *
 * النسخة نفسها المستخدمة في raceSales (slice.test.js): العامل يفتح القاعدة،
 * يعلن جهوزيته، ثم ينتظر «go» — فلا يبدأ أحدهما قبل أن يكون الآخر مستعدًا.
 * الفارق الوحيد: العامل هنا يقرأ المتاح بنفسه ويمرّره كـ openQtySeen، تمامًا
 * كما تفعل الشاشة بعد return:lookup.
 */
function raceReturns(dbPath, a, b) {
  const worker = path.join(__dirname, 'fixtures', 'return-worker.js');

  const spawnOne = (cfg) => {
    const child = fork(worker, [JSON.stringify(cfg)], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const st = { child, result: null, stderr: '' };
    child.stderr.on('data', (d) => { st.stderr += d.toString(); });
    child.stdout.resume();

    const ready = new Promise((resolve, reject) => {
      child.once('message', (m) => {
        if (m && m.ready) resolve();
        else reject(new Error('استجابة غير متوقعة من العامل: ' + JSON.stringify(m)));
      });
      child.once('error', reject);
      child.once('exit', (code) => {
        if (!st.result) reject(new Error(`العامل خرج مبكرًا (${code}) ${st.stderr}`));
      });
    });

    const done = new Promise((resolve) => {
      child.on('message', (m) => { if (m && !m.ready) st.result = m; });
      child.once('exit', () => resolve(st.result || { ok: false, code: 'E_WORKER_NO_RESULT' }));
    });

    return { child, ready, done };
  };

  const x = spawnOne(a);
  const y = spawnOne(b);

  return Promise.all([x.ready, y.ready]).then(async () => {
    // كلاهما فتح اتصاله بالفعل — الآن أطلق المرتجعين معًا
    x.child.send('go');
    y.child.send('go');
    return Promise.all([x.done, y.done]);
  });
}

// ══════════════════════════════════════════════════════════════════
// المرحلة 5.2 — السقف حدّ لا يُقصّ
// ══════════════════════════════════════════════════════════════════

test('t37 — الحدّ من الجهتين: 30 يُقبل ويبقى 10، 999 رفض، 40 يقفل، 40.0000001 بلا رفض', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     أربع بيعات، كل واحدة 1 × 40  ⇒  على الرف 6 · الدرج 160
  //          (أ) استرداد 30        ⇒  refund 30 · متبقٍّ 10 · المتاح يبقى 1
  //          (ب) استرداد 999       ⇒  رفض · لا كتابة
  //          (ج) استرداد 40        ⇒  refund 40 · متبقٍّ 0 · أُغلقت
  //          (د) استرداد 40.0000001 ⇒ مقبول كـ40     — ضجيج عائم لا طلب
  //
  //          (د) هي سبب الهامش: مساواة صارمة كانت سترفض 40.0000001 على سقف 40،
  //          وهو نفس المبلغ في كل عملة. الهامش نصف أصغر وحدة، فلا يمرّ فرق حقيقي.
  //
  //          ولم يبقَ في الجدول عمود «رسوم»: الفرق في (أ) ليس غرامة، بل مال
  //          ما زال مستحقًا — وهذا بالضبط ما يجعل (أ) قابلًا للاستكمال.
  fresh(({ slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const mk = () => slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40 });
    const a = mk();
    const b = mk();
    const c = mk();
    const d = mk();

    const refundOf = (saleId) => returns.createReturn({
      saleId,
      openQtySeen: returns.availableToReturn(saleId),
      quantity: 1,
    });

    // (أ) أقل من السقف: يُقبل، والباقي مال لا غرامة
    const low = returns.createReturn({ saleId: a.saleId, openQtySeen: 1, quantity: 1, refundAmount: 30 });
    assert.strictEqual(low.maxRefund, 40, 'السقف 40');
    assert.strictEqual(low.refundAmount, 30, 'أُعيد 30 كما طُلب — لا قصّ ولا رفع');
    assert.strictEqual(low.refundableAfter, 10, 'والباقي 10 ما زال مستحقًا');
    assert.strictEqual(low.availableAfter, 1, 'والمتاح لا ينزل: المال لم يُقفل');
    assert.strictEqual(returns.availableToReturn(a.saleId), 1, 'والقراءة التالية تقول الشيء نفسه');

    // (ب) فوق السقف: يُرفض، ولا شيء يُكتب
    const cashBefore = rawAll(dbPath, 'SELECT id FROM cash_ledger').length;
    const mvBefore = rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length;
    assert.throws(
      () => returns.createReturn({ saleId: b.saleId, openQtySeen: 1, quantity: 1, refundAmount: 999 }),
      (e) => e.code === 'E_RETURN_INVALID_AMOUNT' && e.message.includes('999') && e.message.includes('40'),
      'فوق السقف رفض، والرسالة تحمل الرقمين'
    );
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM cash_ledger').length, cashBefore, 'لا قيد');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM accessory_movements WHERE type = 'return'").length, mvBefore, 'لا حركة');
    assert.strictEqual(returns.availableToReturn(b.saleId), 1, 'البيعة المرفوضة ما زالت كاملة');

    // (ج) عند السقف بالضبط: تُقفل، لا متبقٍّ
    const exact = refundOf(c.saleId);
    assert.strictEqual(exact.refundAmount, 40);
    assert.strictEqual(exact.refundableAfter, 0, 'لا باقٍ ⇒ الفاتورة أُغلقت');
    assert.strictEqual(exact.status, 'returned');

    // (د) فوق السقف بمقدار لا يغيّر المبلغ: يُقبل
    const noise = returns.createReturn({ saleId: d.saleId, openQtySeen: 1, quantity: 1, refundAmount: 40.0000001 });
    assert.strictEqual(noise.refundAmount, 40, 'الضجيج العائم يُقرأ 40');
    assert.strictEqual(noise.refundableAfter, 0, 'ولا يبقى شيء على ضجيج');

    // ما خرج فعلًا = 30 + 40 + 40
    const out = raw(dbPath, "SELECT COALESCE(SUM(amount),0) s, count(*) c FROM cash_ledger WHERE kind = 'out'");
    assert.strictEqual(Number(out.c), 3, 'ثلاثة قيود — المرفوض لم يترك أثرًا');
    assert.strictEqual(Number(Number(out.s).toFixed(2)), 110, '30 + 40 + 40');
  });
});

// ══════════════════════════════════════════════════════════════════
// المرحلة 8 — نموذج الاسترداد: المال هو ما يحرّك المتاح
// ══════════════════════════════════════════════════════════════════

test('t60 — المتاح من المال: ceil(الباقي ÷ سعر الوحدة)، والوحدة لا تُغلق بمرتجع ناقص', () => {
  // FIXTURE  لا صنف ولا قاعدة — الدالة وحدها، بجدول حالات مكتوب قبل التنفيذ
  // ADDS     الحالة (ب) هي العطب نفسه: وحدة بـ40 استُرد منها 30، فالباقي 10
  //          ⇒ المتاح 1 لا 0. والحالة (ج) بعد استرداد كل المال ⇒ 0.
  const cases = [
    // [totalQty, unitPrice, refundable, expected, why]
    [1, 40, 40, 1, 'لم يُسترد شيء: وحدة كاملة'],
    [1, 40, 10, 1, 'استُرد 30 من 40: الوحدة ما زالت مفتوحة'],
    [1, 40, 0.01, 1, 'بقي قرش: ما زالت مفتوحة'],
    [1, 40, 0, 0, 'استُرد كل المال: أُغلقت'],
    [3, 40, 120, 3, 'فاتورة كاملة'],
    [3, 40, 80, 2, 'وحدة عادت كاملة'],
    [3, 40, 110, 3, 'وحدة سُدّد منها 10 فقط: المال يغطي ثلاث وحدات'],
    [2, 40, 200, 2, 'لا يتجاوز عدد وحدات الفاتورة'],
    [6, 10 / 6, 1.65, 1, 'باقي التقريب بعد خمس وحدات من ست'],
    [3, 40, 40.0000001, 1, 'ضجيج عوم قرب عدد صحيح لا يصير 2 (والسقف الأعلى 3 فلا يستره)'],
    [2, 0, 10, 0, 'سعر وحدة صفر: لا وحدات'],
  ];

  for (const [qty, price, refundable, expected, why] of cases) {
    assert.strictEqual(openUnits(qty, price, refundable, 2), expected, why);
  }
});

test('t61 — المُسترد لكل سطر بيع مُشتق من صفوف المرتجع القائمة: لا ترحيل ولا عمود جديد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 · إرجاع 1 كاملًا (40) · إرجاع 1 بـ25
  //          ⇒  (أ) refund_amount على صف البيع = SUM(−total_price) على صفوف
  //                 المرتجع التي تسمّي الفاتورة نفسها — اشتقاق، لا عمود جديد
  //             (ب) وبصمة المخطط كما هي: baseline.ref لم يتحرك
  //
  //          هذا هو سبب عدم وجود migrations/ في هذه المرحلة: المبلغ مُشتق
  //          من الصفوف الموجودة، فلم يكن هناك ما يُهاجَر.
  fresh(({ app, slice, returns, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    returns.createReturn({ saleId: sale.saleId, openQtySeen: 3, quantity: 1 });
    returns.createReturn({ saleId: sale.saleId, openQtySeen: 2, quantity: 1, refundAmount: 25 });

    // (أ) الاشتقاق من صفوف المرتجع وحدها
    const derived = raw(dbPath,
      `SELECT COALESCE(SUM(-total_price), 0) s, count(*) c
         FROM accessory_movements
        WHERE type = 'return' AND notes LIKE ?`, ['%فاتورة#ACC-000001%']);
    const onSale = raw(dbPath,
      'SELECT refund_amount r FROM accessory_movements WHERE id = ?', [sale.saleId]);

    assert.strictEqual(Number(derived.c), 2, 'صفّا مرتجع');
    assert.strictEqual(Number(Number(derived.s).toFixed(2)), 65, '40 + 25 مشتقة من الصفوف');
    assert.strictEqual(Number(onSale.r), 65, 'وهي نفسها ما يقوله صف البيع');
    assert.strictEqual(
      Number(Number(derived.s).toFixed(2)),
      Number(Number(onSale.r).toFixed(2)),
      'طريقتان مستقلتان، رقم واحد'
    );

    // (ب) والمتاح مشتق أيضًا — من صف البيع وحده، بلا عمود جديد
    const row = raw(dbPath,
      'SELECT quantity q, paid_amount p, refund_amount r FROM accessory_movements WHERE id = ?', [sale.saleId]);
    // كمية صف البيع سالبة (خروج)، فالسعر يُقسم على قيمتها المطلقة
    const qty = Math.abs(Number(row.q));
    const recomputed = openUnits(qty, Number(row.p) / qty, Number(row.p) - Number(row.r), 2);
    assert.strictEqual(recomputed, returns.availableToReturn(sale.saleId), 'نفس الرقم من الصف نفسه');
    assert.strictEqual(recomputed, 2, 'بقي من 120 خمسة وستون: وحدتان');

    // (ج) ولا عمود جديد: المخطط كما هو
    const st = app.status(BASELINE);
    assert.strictEqual(st.sqlHash, BASELINE.sqlHash, 'بصمة المخطط لم تتحرك — لا ترحيل');
    const cols = rawAll(dbPath, 'PRAGMA table_info(sales)').map((c) => c.name);
    assert.ok(!cols.includes('refundable'), 'ولا عمود «refundable» مخترع');
    assert.ok(!cols.includes('open_qty'), 'ولا «open_qty»');
  });
});
