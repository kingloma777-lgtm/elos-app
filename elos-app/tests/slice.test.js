'use strict';

/**
 * الاختبارات الرقمية للشريحة — t1..t14.
 * كل اختبار يعمل على قاعدة مبنية من الصفر داخل مجلد مؤقت، ويقيس القاعدة نفسها
 * باستعلام مستقل عن الكود الذي كتبها. الرقم لا يُؤخذ من مخرجات الدالة المدروسة.
 *
 * كل اختبار يبدأ بكتلة «FIXTURE / ADDS»: الصنف وتكلفته وسعره وكميته،
 * وما يضيفه الاختبار فوق ذلك. لا رقم في متن الاختبار بلا أصل مذكور هنا.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync, fork } = require('child_process');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { roundMoney } = require('../src/backend/money');
const { DatabaseSync } = require('node:sqlite');
const { BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

const ROOT = path.join(__dirname, '..');

/** قاعدة نظيفة + شريحة جاهزة */
function fresh(fn) {
  const dir = tempDir('elos-slice-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  try {
    return fn({ app, slice, dbPath, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

/** استعلام مستقل تمامًا عن SliceBackend */
function raw(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}

/** نفس الاستقلال، لصفوف متعددة */
function rawAll(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}

const SEED = { name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 };

// ══════════════════════════════════════════════════════════════════
// الأساس — t1..t8 (بقيت كما هي، وأُضيف لها بيان التجهيزة)
// ══════════════════════════════════════════════════════════════════

test('t2 — مجموع حركات الصنف = الرصيد على الرف', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     إدخال مخزون 5 بسعر تكلفة 25  →  على الرف 15 · حركتان (افتتاحية + إدخال)
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);                              // +10
    slice.stockIn({ itemId: it.itemId, quantity: 5, unitCost: 25 }); // +5

    const sum = Number(raw(dbPath, 'SELECT COALESCE(SUM(quantity),0) s FROM accessory_movements WHERE accessory_id = ?', [it.itemId]).s);
    const onHand = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);

    assert.strictEqual(sum, 15, 'مجموع الحركات = 10 + 5');
    assert.strictEqual(onHand, 15, 'الرصيد على الرف');
    assert.strictEqual(sum, onHand);
  });
});

test('الخطوة 2 — إدخال المخزون يزيد الرصيد ويكتب حركة قبل/بعد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     إدخال مخزون 5 بتكلفة 25  →  قبل 10 · بعد 15 · سعر الوحدة 25
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const r = slice.stockIn({ itemId: it.itemId, quantity: 5, unitCost: 25 });

    assert.strictEqual(r.quantityBefore, 10);
    assert.strictEqual(r.quantityAfter, 15);

    const mv = raw(dbPath, 'SELECT type, quantity q, quantity_before b, quantity_after a, unit_price u FROM accessory_movements WHERE id = ?', [r.movementId]);
    assert.strictEqual(mv.type, 'in');
    assert.strictEqual(Number(mv.q), 5);
    assert.strictEqual(Number(mv.b), 10);
    assert.strictEqual(Number(mv.a), 15);
    assert.strictEqual(Number(mv.u), 25);
  });
});

test('t1 — المخزون قبل − 3 = المخزون بعد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 بسعر 40  →  10 − 3 = 7
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const before = slice.stock(it.itemId);
    assert.strictEqual(before, 10, 'المخزون الافتتاحي');

    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    const after = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(after, before - 3, `المتوقع ${before - 3} · الفعلي ${after}`);
    assert.strictEqual(sale.quantityAfter, after, 'ما أعادته الدالة يطابق القاعدة');
  });
});

test('t3 — إجمالي الفاتورة = مجموع (الكمية × سعر الوحدة) بمنزلتين', () => {
  // FIXTURE  الصنف: واقي شاشة · التكلفة 12.345 · سعر البيع 19.995 · الكمية الافتتاحية 8
  // ADDS     بيع 3 بسعر 19.995  →  59.985 مقرّبة لمنزلتين = 59.99
  //          لا يوجد إعداد عملة في هذه القاعدة ⇒ الافتراضي منزلتان
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem({ name: 'واقي شاشة', purchasePrice: 12.345, salePrice: 19.995, openingQty: 8 });
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 19.995 });

    const expected = roundMoney(3 * 19.995, 2);   // منزلتان صريحتان — لا دالة بسقف ثابت
    assert.strictEqual(sale.total, expected, 'ما أعادته الدالة');
    assert.strictEqual(sale.total, 59.99, 'التقريب لمنزلتين');

    const row = raw(dbPath, "SELECT total_price t, unit_price u, -quantity q FROM accessory_movements WHERE type='sale'");
    assert.strictEqual(roundMoney(row.q * row.u, 2), roundMoney(row.t, 2), 'القاعدة: qty × price = total');
    assert.strictEqual(roundMoney(row.t, 2), expected);
  });
});

test('t6 — تشغيل الشريحة مرتين: فاتورتان والمخزون −6 (حتمية لا تكرار)', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 20
  // ADDS     بيعان، كل منهما 3 بسعر 40  →  المخزون 20 − 6 = 14 · ACC-000001 ثم ACC-000002
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem({ ...SEED, openingQty: 20 });

    const run = () => slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    const s1 = run();
    const s2 = run();

    assert.notStrictEqual(s1.invoiceNumber, s2.invoiceNumber, 'رقمان مختلفان');
    assert.strictEqual(s1.invoiceNumber, 'ACC-000001');
    assert.strictEqual(s2.invoiceNumber, 'ACC-000002');

    const stock = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(stock, 14, '20 − 6');
  });
});

test('الخطوتان 3 و4 — حركة البيع سالبة وتحمل رقم الفاتورة، والرصيد يُرفض عند النقص', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 بسعر 40  →  قبل 10 · بعد 7 · ثم محاولة بيع 99 (أكبر من المتاح 7) تُرفض
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    const mv = raw(dbPath, 'SELECT type, quantity q, quantity_before b, quantity_after a, invoice_number n FROM accessory_movements WHERE id = ?', [sale.saleId]);
    assert.strictEqual(mv.type, 'sale');
    assert.strictEqual(Number(mv.q), -3, 'الكمية سالبة');
    assert.strictEqual(Number(mv.b), 10);
    assert.strictEqual(Number(mv.a), 7);
    assert.strictEqual(mv.n, 'ACC-000001', 'الحركة تشير إلى الفاتورة');

    // محاولة بيع أكثر من المتاح: رفض صريح، ولا تغيير في المخزون
    assert.throws(
      () => slice.createSale({ itemId: it.itemId, quantity: 99, unitPrice: 40 }),
      (e) => e.code === 'E_INSUFFICIENT_STOCK'
    );
    assert.strictEqual(Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q), 7, 'المخزون لم يتغير');
  });
});

test('t4 — رصيد الدرج = مجموع قيود النقد', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 · بيع 2 × 40 = 80  →  رصيد الدرج 200
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });  // 120
    slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });  // 80

    const sum = Number(raw(dbPath,
      "SELECT COALESCE(SUM(CASE WHEN kind='in' THEN amount ELSE -amount END),0) b FROM cash_ledger WHERE wallet_type='cash'").b);

    assert.strictEqual(sum, 200);
    assert.strictEqual(slice.cashBalance(), sum, 'الدالة تطابق الاستعلام المستقل');
  });
});

test('الخطوة 5 — قيد نقدي بإجمالي الفاتورة، ومرجعه رقم الحركة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 بسعر 40  →  قيد نقدي 120 · مرجعه accessory_sale_<movementId> · نوعه cash
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    const c = raw(dbPath, 'SELECT kind, amount, ref, wallet_type w FROM cash_ledger WHERE id = ?', [sale.cashEntryId]);
    assert.strictEqual(c.kind, 'in');
    assert.strictEqual(Number(c.amount), 120, 'إجمالي الفاتورة');
    assert.strictEqual(c.ref, `accessory_sale_${sale.saleId}`, 'المرجع يربط القيد بالحركة');
    assert.strictEqual(c.w, 'cash');
    assert.strictEqual(sale.cashAmount, sale.total);
  });
});

test('t5 — إجمالي التقرير = إجمالي الفاتورة', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 بسعر 40  →  فاتورة واحدة · إجمالي التقرير 120
  fresh(({ slice }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    const rep = slice.salesReport();
    assert.strictEqual(rep.count, 1);
    assert.strictEqual(rep.total, sale.total, 'التقرير = الفاتورة');
    assert.strictEqual(rep.invoices[0].invoiceNumber, sale.invoiceNumber);
  });
});

test('t7 — بوابة الشبكة تُفشل البناء عند أي محاولة', () => {
  // FIXTURE  لا قاعدة ولا صنف — ملفان نصيان فقط داخل مجلد مؤقت
  // ADDS     ملف فيه fetch (يجب أن يفشل) · نفس الملف بلا شبكة (يجب أن يمر) · src الحقيقي (يجب أن يمر)
  const dir = tempDir('elos-t7-');
  try {
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app', 'leak.js'), "'use strict';\nfetch('http://x');\n");

    // تشغيل السكربت كعملية منفصلة — نفس ما يفعله npm test
    const bad = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-network.js'), dir], { encoding: 'utf8' });
    assert.strictEqual(bad.status, 1, 'يجب أن تفشل');
    assert.match(bad.stdout, /fetch/);

    // ونفس الملف بلا شبكة → تمر
    fs.writeFileSync(path.join(dir, 'app', 'leak.js'), "'use strict';\nconst os = require('os');\n");
    const good = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-network.js'), dir], { encoding: 'utf8' });
    assert.strictEqual(good.status, 0, 'يجب أن تمر');

    // وأن src الحقيقي نظيف
    const real = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-network.js')], { encoding: 'utf8' });
    assert.strictEqual(real.status, 0, real.stdout);
  } finally { cleanup(dir); }
});

test('t8 — خط الأساس المرجعي لم يتغير: الأعداد + بصمة المحتوى', () => {
  // FIXTURE  لا صنف ولا بيع — قاعدة مبنية من المخطط المرجعي فقط
  // ADDS     لا شيء: القراءة من config/baseline.ref.json مباشرة
  fresh(({ app }) => {
    const s = app.status(BASELINE);
    assert.strictEqual(s.tables, 116); // windows-fix ledger: 4.3.1 store schema M206/M207 (+4 store tables), baseline regenerated
    assert.strictEqual(s.fks, 75);
    assert.strictEqual(s.indexes, 357); // +7 store indexes (baseline.ref)
    assert.strictEqual(s.triggers, 519); // +5 store triggers (baseline.ref)
    assert.strictEqual(s.views, 2);
    assert.strictEqual(s.sqlHash, BASELINE.sqlHash, 'بصمة المخطط');
    assert.strictEqual(s.sqlObjects, BASELINE.sqlObjects);

    for (const r of s.rows) assert.strictEqual(r.ok, true, `الصف «${r.label}» مخالف`);
  });
});

test('الخطوة 1 — الصنف يُنشأ بسعر تكلفة وسعر بيع وكمية افتتاحية', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     لا شيء فوق الإنشاء: حركة افتتاحية واحدة (adjustment) من 0 إلى 10
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);

    const row = raw(dbPath, 'SELECT name, purchase_price c, sale_price s, quantity q FROM accessories WHERE id = ?', [it.itemId]);
    assert.strictEqual(row.name, SEED.name);
    assert.strictEqual(Number(row.c), 25, 'سعر التكلفة');
    assert.strictEqual(Number(row.s), 40, 'سعر البيع');
    assert.strictEqual(Number(row.q), 10, 'الكمية الافتتاحية');

    // وحركة افتتاحية واحدة
    const mv = raw(dbPath, 'SELECT type, quantity, quantity_before b, quantity_after a FROM accessory_movements WHERE accessory_id = ?', [it.itemId]);
    assert.strictEqual(mv.type, 'adjustment');
    assert.strictEqual(Number(mv.quantity), 10);
    assert.strictEqual(Number(mv.b), 0);
    assert.strictEqual(Number(mv.a), 10);
  });
});

// ══════════════════════════════════════════════════════════════════
// المرحلة 3.1 — t9..t14
// ══════════════════════════════════════════════════════════════════

test('t9 — كل قيد نقدي يقف على محفظة حقيقية من نوع cash على الفرع 1', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 بسعر 40  →  قيد نقدي واحد بمبلغ 120 على محفظة cash/الفرع 1
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const sale = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });

    const c = raw(dbPath, 'SELECT amount, wallet_type wt, wallet_id wid FROM cash_ledger WHERE id = ?', [sale.cashEntryId]);
    assert.notStrictEqual(c.wid, null, 'wallet_id ليس NULL');
    assert.strictEqual(c.wt, 'cash');

    const w = raw(dbPath, 'SELECT type, branch_id b, is_active a FROM payment_wallets WHERE id = ?', [c.wid]);
    assert.ok(w, 'المعرّف يُحل إلى صف في payment_wallets');
    assert.strictEqual(w.type, 'cash');
    assert.strictEqual(Number(w.b), 1);
    assert.strictEqual(Number(w.a), 1, 'محفظة نشطة');
    assert.strictEqual(Number(c.amount), 120, 'مبلغ القيد = إجمالي الفاتورة');
  });
});

test('t10 — بيعان متتاليان يكتبان نفس wallet_id ولا يُنشئان محفظة ثانية', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 ثم بيع 2 × 40 = 80  →  محفظة واحدة · معرّف واحد للقيدين
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const s1 = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    const s2 = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });

    const c1 = raw(dbPath, 'SELECT wallet_id w FROM cash_ledger WHERE id = ?', [s1.cashEntryId]);
    const c2 = raw(dbPath, 'SELECT wallet_id w FROM cash_ledger WHERE id = ?', [s2.cashEntryId]);

    assert.notStrictEqual(c1.w, null);
    assert.strictEqual(c2.w, c1.w, 'نفس المحفظة للقيدين');

    const wallets = rawAll(dbPath, "SELECT id FROM payment_wallets WHERE type = 'cash' AND branch_id = 1");
    assert.strictEqual(wallets.length, 1, 'محفظة نقدية واحدة فقط — لم تُنشأ ثانية');
    assert.strictEqual(Number(wallets[0].id), Number(c1.w));
  });
});

test('t11 — مجموع النقد مجمَّعًا بالمحفظة لليوم = إجمالي البيع، صف واحد بلا دلو NULL', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 × 40 = 120 · بيع 2 × 40 = 80  →  صف تجميع واحد بإجمالي 200
  fresh(({ slice, dbPath }) => {
    const it = slice.createItem(SEED);
    const s1 = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    const s2 = slice.createSale({ itemId: it.itemId, quantity: 2, unitPrice: 40 });
    const expected = 200;   // 120 + 80

    const rows = rawAll(dbPath,
      `SELECT wallet_id AS walletId,
              SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END) AS total
         FROM cash_ledger
        WHERE date(created_at) = date('now','localtime')
        GROUP BY wallet_id`);

    assert.strictEqual(rows.length, 1, 'صف تجميع واحد لا أكثر');
    assert.notStrictEqual(rows[0].walletId, null, 'لا دلو NULL — القيد يحمل محفظة');
    assert.strictEqual(Number(rows[0].total), expected);
    assert.strictEqual(Number(rows[0].total), s1.total + s2.total);
  });
});

test('t12 — منازل التقريب تتبع العملة: KWD بثلاث منازل، EGP بمنزلتين', () => {
  // FIXTURE  الصنف: واقي شاشة · التكلفة 12.345 · سعر البيع 19.995 · الكمية الافتتاحية 12
  // ADDS     إعداد العملة في القاعدة (لا في الكود):
  //            currency=KWD ⇒ بيع 3 × 19.995 = 59.985  (ثلاث منازل)
  //            currency=EGP ⇒ بيع 3 × 19.995 = 59.99   (منزلتان)
  fresh(({ app, slice, dbPath }) => {
    const it = slice.createItem({ name: 'واقي شاشة', purchasePrice: 12.345, salePrice: 19.995, openingQty: 12 });
    const setCurrency = (code) => {
      app.db.prepare(
        `INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'currency', ?, 'currency')
         ON CONFLICT(branch_id, key) DO UPDATE SET value = excluded.value`
      ).run(code);
    };

    setCurrency('KWD');
    const kwd = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 19.995 });
    assert.strictEqual(kwd.total, 59.985, 'KWD: 3 × 19.995 بثلاث منازل');

    setCurrency('EGP');
    const egp = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 19.995 });
    assert.strictEqual(egp.total, 59.99, 'EGP: 3 × 19.995 بمنزلتين');

    // والقاعدة تحمل نفس الرقمين، لا ما قالته الدالة فقط
    const rows = rawAll(dbPath, "SELECT total_price t FROM accessory_movements WHERE type = 'sale' ORDER BY id");
    assert.deepStrictEqual(rows.map((r) => Number(r.t)), [59.985, 59.99]);
  });
});

test('t13 — بيعان متزامنان يتجاوزان المخزون: واحد ينجح وواحد يُرفض، والرصيد لا يصير سالبًا', async () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 1
  // ADDS     عمليتان منفصلتان (اتصالان مستقلان) تبيعان 1 كلٌّ منهما في نفس اللحظة
  //          مجموعهما 2 > المتاح 1  →  نجاح واحد · رفض E_INSUFFICIENT_STOCK واحد · الرصيد 0
  const dir = tempDir('elos-slice-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  slice.provision();

  try {
    const it = slice.createItem({ ...SEED, openingQty: 1 });

    const results = await raceSales(dbPath, it.itemId, 1);

    const ok = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);
    assert.strictEqual(ok.length, 1, 'نجاح واحد بالضبط');
    assert.strictEqual(rejected.length, 1, 'رفض واحد بالضبط');
    assert.strictEqual(rejected[0].code, 'E_INSUFFICIENT_STOCK', `كود الرفض: ${JSON.stringify(rejected[0])}`);
    assert.strictEqual(rejected[0].requested, 1, 'المرفوض طلب 1');
    assert.ok(
      rejected[0].available === 0 || rejected[0].available === 1,
      `الحارس قرأ رصيدًا حقيقيًا (0 أو 1)، لا قيمة مخترعة: ${rejected[0].available}`
    );
    assert.ok(ok[0].invoiceNumber, 'البيع الناجح حمل رقم فاتورة');

    const q = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(q, 0, '1 − 1 = 0');
    assert.ok(q >= 0, 'الرصيد لم يصبح سالبًا');

    const cashRows = rawAll(dbPath, 'SELECT amount FROM cash_ledger');
    assert.strictEqual(cashRows.length, 1, 'قيد نقدي واحد فقط — للبيع الناجح');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t14 — فشل بعد حجز رقم الفاتورة لا يحرق الرقم: العدّاد كما هو والتالي يأخذه', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  // ADDS     بيع 3 يُفشل عمدًا بعد حجز الرقم (مُشغِّل مؤقت على حركة البيع)
  //          ثم بيع 3 سليم  →  العدّاد 0 بعد الفشل · الرقم ACC-000001 يعود للتالي
  fresh(({ app, slice, dbPath }) => {
    const it = slice.createItem(SEED);

    // مُشغِّل مؤقت داخل قاعدة الاختبار فقط — يفشل بعد أن يكون الرقم قد حُجز
    app.db.exec(
      `CREATE TRIGGER t14_fail_after_invoice AFTER INSERT ON accessory_movements
         WHEN NEW.type = 'sale'
       BEGIN
         SELECT RAISE(ABORT, 't14: فشل متعمد بعد حجز الرقم');
       END`
    );

    assert.throws(
      () => slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 }),
      (e) => /t14:/.test(String(e.message)),
      'البيع يجب أن يفشل'
    );

    const c1 = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'accessory_sale'");
    assert.strictEqual(Number(c1.n), 0, 'العدّاد لم يتقدم — الرقم لم يُحرق');

    const stockAfterFail = Number(raw(dbPath, 'SELECT quantity q FROM accessories WHERE id = ?', [it.itemId]).q);
    assert.strictEqual(stockAfterFail, 10, 'المخزون عاد كما كان بالتراجع');

    app.db.exec('DROP TRIGGER t14_fail_after_invoice');

    const s = slice.createSale({ itemId: it.itemId, quantity: 3, unitPrice: 40 });
    assert.strictEqual(s.invoiceNumber, 'ACC-000001', 'نفس الرقم الذي كان سيُحرق');

    const c2 = raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE branch_id = 1 AND type = 'accessory_sale'");
    assert.strictEqual(Number(c2.n), 1);
  });
});

// ══════════════════════════════════════════════════════════════════
// مساعد t13 — عمليتان منفصلتان على نفس ملف القاعدة، تُطلقان معًا
// ══════════════════════════════════════════════════════════════════
function raceSales(dbPath, itemId, quantity) {
  const worker = path.join(__dirname, 'fixtures', 'sale-worker.js');
  const spawnOne = () => {
    const child = fork(worker, [JSON.stringify({ dbPath, itemId, quantity })], {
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

  const a = spawnOne();
  const b = spawnOne();

  return Promise.all([a.ready, b.ready]).then(async () => {
    // كلاهما فتح اتصاله بالفعل — الآن أطلق البيعين معًا
    a.child.send('go');
    b.child.send('go');
    return Promise.all([a.done, b.done]);
  });
}
