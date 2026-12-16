'use strict';

/**
 * اختبارات الجهاز — t42..t48.
 *
 * النموذج المُنفَّذ: **وحدة واحدة، لا كمية** (الأدلة في رأس devices.js).
 * لذلك كل قياس هنا على `status` و`quantity = 1` الثابتة، لا على رصيد يتناقص.
 *
 * كل اختبار يبدأ بكتلة FIXTURE / ADDS. كل قياس يُقرأ باستعلام مستقل عن
 * الكود الذي كتب الصف.
 */

const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { ReturnBackend } = require('../src/backend/returns');
const { DeviceBackend } = require('../src/backend/devices');
const { CHANNELS, registerIpc } = require('../src/main/ipc');
const { BASELINE, tempDir, dbPaths, cleanup, fakeIpc } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const SEED = { name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 };

/** جهاز واحد: هاتف مستعمل بتكلفة 500 وسعر متوقع 700 */
const PHONE = {
  type: 'Apple',
  model: 'iPhone 13',
  storage: '128GB',
  color: 'أسود',
  condition: 'used',
  imei1: '356789012345678',
  imei2: '356789012345679',
  purchaseCost: 500,
  expectedPrice: 700,
};

function fresh(fn) {
  const dir = tempDir('elos-device-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  const returns = new ReturnBackend({ db: app });
  const devices = new DeviceBackend({ db: app });
  slice.provision();
  try {
    return fn({ app, slice, returns, devices, dbPath, dir });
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

// ══════════════════════════════════════════════════════════════════
// الإدخال
// ══════════════════════════════════════════════════════════════════

test('t42 — إدخال جهاز: in_stock · quantity 1 · بمعرّفه الدولي', () => {
  // FIXTURE  جهاز: Apple iPhone 13 · 128GB · أسود · مستعمل · تكلفة 500 · متوقع 700
  //          IMEI1 356789012345678 · IMEI2 356789012345679
  // ADDS     لا شيء فوق ذلك — إدخال واحد
  //          ⇒ status = in_stock · quantity = 1 · imei1 كما أُدخل · صف واحد
  fresh(({ devices, dbPath }) => {
    const d = devices.createDevice(PHONE);

    assert.strictEqual(d.deviceId, 1, 'أول جهاز');
    assert.strictEqual(d.status, 'in_stock', 'الحالة الابتدائية');
    assert.strictEqual(d.quantity, 1, 'الجهاز وحدة، لا رصيد');
    assert.strictEqual(d.imei1, PHONE.imei1);
    assert.strictEqual(d.purchaseCost, 500);
    assert.strictEqual(d.expectedPrice, 700);

    const row = raw(dbPath, 'SELECT * FROM devices WHERE id = ?', [d.deviceId]);
    assert.strictEqual(row.status, 'in_stock');
    assert.strictEqual(Number(row.quantity), 1);
    assert.strictEqual(row.imei1, PHONE.imei1);
    assert.strictEqual(row.imei2, PHONE.imei2);
    assert.strictEqual(row.model, 'iPhone 13');
    assert.strictEqual(row.type, 'Apple');
    assert.strictEqual(Number(row.purchase_cost), 500);
    assert.strictEqual(row.condition, 'used');
    assert.strictEqual(Number(row.branch_id), 1);

    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM devices').length, 1, 'صف جهاز واحد');
    // الإدخال لا يمسّ الدرج ولا عدّادات الفواتير: جهاز في المخزون ليس بيعة
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM cash_ledger').length, 0, 'لا قيد نقدي');
    assert.strictEqual(rawAll(dbPath, "SELECT id FROM sales").length, 0, 'لا بيعة');
  });
});

test('t42b — إدخال ناقص يُرفض قبل أي كتابة: بلا موديل، وبحالة غير معروفة', () => {
  // FIXTURE  لا شيء
  // ADDS     (أ) بلا model  ⇒  ValidationError بلا صف
  //          (ب) condition = 'broken' (خارج القائمة) ⇒  رفض بلا صف
  fresh(({ devices, dbPath }) => {
    assert.throws(
      () => devices.createDevice({ type: 'Apple', purchaseCost: 500 }),
      (e) => e.code === 'E_INVALID_INPUT'
    );
    assert.throws(
      () => devices.createDevice({ ...PHONE, condition: 'broken' }),
      (e) => e.code === 'E_INVALID_INPUT'
    );
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM devices').length, 0, 'لا صف اخترع نفسه');
  });
});

// ══════════════════════════════════════════════════════════════════
// البيع
// ══════════════════════════════════════════════════════════════════

test('t43 — بيع جهاز: الحالة sold · صف sales واحد · cost_at_sale لقطة', () => {
  // FIXTURE  جهاز: Apple iPhone 13 · تكلفة 500 · متوقع 700
  // ADDS     بيع بـ 700 وخصم 20  ⇒  الصافي 680 · مدفوع 680
  //          ⇒ SAL-000001 · صف sales واحد · cost_at_sale = 500 · قيد درج واحد 680
  fresh(({ devices, dbPath }) => {
    const d = devices.createDevice(PHONE);
    const s = devices.sellDevice({ deviceId: d.deviceId, sellPrice: 700, discount: 20 });

    assert.strictEqual(s.invoiceNumber, 'SAL-000001', 'رقم الفاتورة من عدّاد sale');
    assert.strictEqual(s.sellPrice, 700);
    assert.strictEqual(s.discount, 20);
    assert.strictEqual(s.net, 680, '700 − 20');
    assert.strictEqual(s.paid, 680, 'مدفوع افتراضيًا = الصافي');
    assert.strictEqual(s.costAtSale, 500, 'لقطة التكلفة');
    assert.strictEqual(s.profit, 180, '680 − 0 ضريبة − 500');
    assert.strictEqual(s.deviceStatus, 'sold');

    const sales = rawAll(dbPath, 'SELECT * FROM sales');
    assert.strictEqual(sales.length, 1, 'صف بيعة واحد بالضبط');
    const row = sales[0];
    assert.strictEqual(Number(row.device_id), d.deviceId);
    assert.strictEqual(Number(row.sell_price), 700);
    assert.strictEqual(Number(row.discount), 20);
    assert.strictEqual(Number(row.paid_now), 680);
    assert.strictEqual(row.invoice_number, 'SAL-000001');
    assert.strictEqual(Number(row.cost_at_sale), 500, 'اللقطة على الصف');
    assert.strictEqual(Number(row.vat_amount), 0);
    assert.strictEqual(Number(row.vat_rate), 0);
    assert.strictEqual(row.payment_method, 'cash');
    assert.strictEqual(row.status, 'completed');
    assert.strictEqual(row.client_id, null, 'بلا عميل — نقدًا');

    const dev = raw(dbPath, 'SELECT status, quantity, purchase_cost FROM devices WHERE id = ?', [d.deviceId]);
    assert.strictEqual(dev.status, 'sold', 'الجهاز خرج من المخزون بالحالة');
    assert.strictEqual(Number(dev.quantity), 1, 'الكمية لم تُمسّ — النموذج وحدة لا رصيد');
    assert.strictEqual(Number(dev.purchase_cost), 500, 'تكلفة الجهاز كما هي');

    const cash = rawAll(dbPath, "SELECT * FROM cash_ledger WHERE kind = 'in'");
    assert.strictEqual(cash.length, 1, 'قيد نقدي واحد');
    assert.strictEqual(Number(cash[0].amount), 680);
    assert.strictEqual(cash[0].ref, 'sale', 'مرجع الأصل للجهاز (db.js:7507)');
    assert.ok(cash[0].note.includes(`فاتورة#${s.saleId}`), `الملاحظة تسمّي صف البيعة: ${cash[0].note}`);
    assert.ok(cash[0].note.includes('iPhone 13'), `وتسمّي الجهاز: ${cash[0].note}`);
  });
});

test('t44 — بيع جهاز مباع: رفض بلا كتابة ولا رقم محروق', () => {
  // FIXTURE  جهاز: Apple iPhone 13 · تكلفة 500
  // ADDS     بيعة أولى ناجحة (SAL-000001)
  //          بيعة ثانية لنفس الجهاز  ⇒  E_DEVICE_NOT_IN_STOCK
  //          ⇒ صف sales واحد · قيد واحد · العدّاد 1 · لا رقم ثانٍ
  fresh(({ devices, dbPath }) => {
    const d = devices.createDevice(PHONE);
    devices.sellDevice({ deviceId: d.deviceId, sellPrice: 700 });

    const before = {
      sales: rawAll(dbPath, 'SELECT id FROM sales').length,
      cash: rawAll(dbPath, 'SELECT id FROM cash_ledger').length,
      counter: Number(raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'sale'").n),
      status: raw(dbPath, 'SELECT status s FROM devices WHERE id = ?', [d.deviceId]).s,
    };

    assert.throws(
      () => devices.sellDevice({ deviceId: d.deviceId, sellPrice: 650 }),
      (e) => e.code === 'E_DEVICE_NOT_IN_STOCK',
      'الجهاز المباع لا يُباع مرتين'
    );

    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM sales').length, before.sales, 'لا صف بيعة ثانٍ');
    assert.strictEqual(rawAll(dbPath, 'SELECT id FROM cash_ledger').length, before.cash, 'لا قيد ثانٍ');
    assert.strictEqual(
      Number(raw(dbPath, "SELECT last_number n FROM invoice_counters WHERE type = 'sale'").n),
      before.counter,
      'العدّاد لم يتحرك — لا SAL- محروق'
    );
    assert.strictEqual(raw(dbPath, 'SELECT status s FROM devices WHERE id = ?', [d.deviceId]).s, 'sold');

    // جهاز غير موجود أصلًا: ليس خطأ المخزون بل عدم وجود
    assert.throws(
      () => devices.sellDevice({ deviceId: 999, sellPrice: 700 }),
      (e) => e.code === 'E_NOT_FOUND'
    );
  });
});

test('t45 — تغيير purchase_cost بعد البيع لا يحرّك ربح البيعة القديمة', () => {
  // FIXTURE  جهاز: تكلفة 500 · متوقع 700
  // ADDS     بيع بـ 700 بلا خصم  ⇒  ربح البيعة 200 (لقطة 500)
  //          ثم purchase_cost يصير 900 على الجهاز
  //          ⇒ cost_at_sale ما زال 500، والربح المحسوب من الصف 200
  //          والدليل أن الحساب يقرأ اللقطة: 700 − 900 = −200 لو قرأ الحال.
  fresh(({ app, devices, dbPath }) => {
    const d = devices.createDevice(PHONE);
    const s = devices.sellDevice({ deviceId: d.deviceId, sellPrice: 700 });
    assert.strictEqual(s.costAtSale, 500);

    const profitOf = (saleId) => Number(raw(dbPath,
      `SELECT COALESCE(sell_price,0) - COALESCE(discount,0) - COALESCE(vat_amount,0)
              - COALESCE(cost_at_sale, 0) AS p
         FROM sales WHERE id = ?`, [saleId]).p);

    assert.strictEqual(profitOf(s.saleId), 200, 'قبل التغيير');

    app.db.prepare("UPDATE devices SET purchase_cost = 900 WHERE id = ?").run(d.deviceId);

    assert.strictEqual(
      Number(raw(dbPath, 'SELECT cost_at_sale c FROM sales WHERE id = ?', [s.saleId]).c),
      500,
      'اللقطة لم تتحرك بتغيّر الحال'
    );
    assert.strictEqual(profitOf(s.saleId), 200, 'وربح البيعة القديمة كما هو');
    assert.strictEqual(Number(raw(dbPath, 'SELECT purchase_cost c FROM devices WHERE id = ?', [d.deviceId]).c), 900, 'الجهاز نفسه تغيّر');
  });
});

test('t46 — SAL- يتقدّم وحده: عدّادا ACC- و RET- لا يتحركان', () => {
  // FIXTURE  الصنف: كابل شحن Type-C · التكلفة 25 · سعر البيع 40 · الكمية الافتتاحية 10
  //          جهاز: Apple iPhone 13 · تكلفة 500
  // ADDS     بيعة إكسسوار 1 (ACC-000001) · مرتجعها (RET-000001)
  //          ثم بيعتان للجهاز (SAL-000001، SAL-000002)
  //          ⇒ sale = 2 · accessory_sale = 1 · return = 1
  fresh(({ slice, returns, devices, dbPath }) => {
    const it = slice.createItem(SEED);
    const acc = slice.createSale({ itemId: it.itemId, quantity: 1, unitPrice: 40 });
    assert.strictEqual(acc.invoiceNumber, 'ACC-000001');
    const ret = returns.createReturn({
      saleId: acc.saleId,
      openQtySeen: returns.availableToReturn(acc.saleId),
      quantity: 1,
    });
    assert.strictEqual(ret.returnInvoiceNumber, 'RET-000001');

    const before = Object.fromEntries(
      rawAll(dbPath, 'SELECT type, last_number n FROM invoice_counters ORDER BY type')
        .map((r) => [r.type, Number(r.n)])
    );
    assert.deepStrictEqual(before, { accessory_sale: 1, expense: 0, held: 0, held_purchase: 0, purchase: 0, repair: 0, return: 1, sale: 0, stocktake: 0 }, 'العدّادات الافتراضية + ما تقدّم');

    const a = devices.createDevice({ ...PHONE, imei1: '111111111111111' });
    const b = devices.createDevice({ ...PHONE, imei1: '222222222222222' });
    const s1 = devices.sellDevice({ deviceId: a.deviceId, sellPrice: 700 });
    const s2 = devices.sellDevice({ deviceId: b.deviceId, sellPrice: 700 });

    assert.strictEqual(s1.invoiceNumber, 'SAL-000001', 'أول جهاز');
    assert.strictEqual(s2.invoiceNumber, 'SAL-000002', 'ثاني جهاز — نفس العدّاد يتقدّم');

    const after = Object.fromEntries(
      rawAll(dbPath, 'SELECT type, last_number n FROM invoice_counters ORDER BY type')
        .map((r) => [r.type, Number(r.n)])
    );
    assert.deepStrictEqual(after, { accessory_sale: 1, expense: 0, held: 0, held_purchase: 0, purchase: 0, repair: 0, return: 1, sale: 2, stocktake: 0 }, 'SAL- وحده تقدّم');
  });
});

test('t47 — قيد بيع الجهاز يحمل wallet_id مثل مسار الإكسسوار', () => {
  // FIXTURE  جهاز: Apple iPhone 13 · تكلفة 500
  //          محفظتان: #1 افتراضية · #2 ثانية
  // ADDS     بيع الجهاز على المحفظة #2 عبر القناة (device:sell)
  //          ⇒ القيد على #2 لا #1، ومعه wallet_type، والرصيد على #2 وحده
  fresh(({ app, slice, returns, devices, dbPath }) => {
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
    assert.strictEqual(wallet1, 1, 'الافتراضية #1');
    assert.strictEqual(wallet2, 2, 'الثانية #2 — رقم مختلف فعلًا');

    const ipc = fakeIpc();
    registerIpc(ipc, { session: () => ({ userId: 1, username: 'owner', role: 'admin' }), backend: () => ({ app, slice, returns, devices }) });

    const made = ipc.invoke(CHANNELS.deviceCreate, PHONE);
    assert.strictEqual(made.ok, true, JSON.stringify(made));

    const sold = ipc.invoke(CHANNELS.deviceSell, {
      deviceId: made.data.deviceId,
      sellPrice: 700,
      walletId: wallet2,
    });
    assert.strictEqual(sold.ok, true, JSON.stringify(sold));
    assert.strictEqual(sold.data.invoiceNumber, 'SAL-000001');
    assert.strictEqual(sold.data.netText, '700.00');
    assert.strictEqual(sold.data.profitText, '200.00');
    assert.strictEqual(sold.data.costAtSaleText, '500.00');
    assert.strictEqual(sold.data.walletId, wallet2, 'النتيجة تعرف محفظتها');

    const cash = rawAll(dbPath, "SELECT * FROM cash_ledger WHERE kind = 'in'");
    assert.strictEqual(cash.length, 1, 'قيد واحد');
    assert.strictEqual(Number(cash[0].wallet_id), wallet2, 'على المحفظة المختارة');
    assert.notStrictEqual(Number(cash[0].wallet_id), wallet1, 'لا الافتراضية');
    assert.strictEqual(cash[0].wallet_type, 'cash', 'والنوع مكتوب لا ضمني');
    assert.strictEqual(cash[0].ref, 'sale');
    assert.strictEqual(Number(cash[0].amount), 700);

    const balanceOf = (id) => Number(raw(dbPath,
      `SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0) b
         FROM cash_ledger WHERE wallet_id = ?`, [id]).b);
    assert.strictEqual(balanceOf(wallet2), 700, 'الدرج على #2');
    assert.strictEqual(balanceOf(wallet1), 0, 'والافتراضية لم تُمسّ');

    // غياب المحفظة الصريحة ⇒ الافتراضية، لا NULL: القيد لا يبقى بلا محفظة
    const made2 = ipc.invoke(CHANNELS.deviceCreate, { ...PHONE, imei1: '999999999999999' });
    const sold2 = ipc.invoke(CHANNELS.deviceSell, { deviceId: made2.data.deviceId, sellPrice: 700 });
    assert.strictEqual(sold2.ok, true, JSON.stringify(sold2));
    assert.strictEqual(sold2.data.walletId, wallet1, 'بلا اختيار ⇒ الافتراضية');
    const second = raw(dbPath,
      "SELECT wallet_id w FROM cash_ledger WHERE kind = 'in' ORDER BY id DESC LIMIT 1");
    assert.strictEqual(Number(second.w), wallet1);
  });
});

// ══════════════════════════════════════════════════════════════════
// t48 — لا شيء انكسر
// ══════════════════════════════════════════════════════════════════

test('t48 — كل الأسراب الأخرى خضراء (slice · returns · ui · tx · shell · clients · inventory) وخط الأساس لم يتغير', () => {
  // FIXTURE  لا صنف ولا جهاز — تشغيل الأسراب الأخرى كعمليات منفصلة
  // ADDS     لا شيء: القراءة من مخرجات المشغّل ومن config/baseline.ref.json
  //
  // لا يُشغّل devices.test.js نفسه: t48 يقع داخله، فتشغيله من هنا يعني
  // استدعاءً لا ينتهي. لذلك t42..t47 و t62..t63 لا تُغطّى من هذه الحلقة بل
  // بتشغيل الملف ذاته — وهذا سبب تسمية الاختبار بأسماء الملفات التي يُشغّلها
  // فعلًا، لا «t1..t47».
  const suites = [
    { file: 'slice.test.js', pass: 18 },      // t1..t14 + الخطوات الخمس
    { file: 'returns.test.js', pass: 19 },    // t15..t30 + t37 + t60, t61
    { file: 'ui.test.js', pass: 9 },          // t31..t36 + t38, t39, t41
    { file: 'tx.test.js', pass: 1 },          // t40
    { file: 'shell.test.js', pass: 9 },       // t49..t59 — سقط t52 وt57 وt69 مع شِلّنا (المرحلة 9)
    { file: 'clients.test.js', pass: 3 },     // t64..t66 — المرحلة 8 · B
    { file: 'inventory.test.js', pass: 2 },   // t67, t68 — المرحلة 8 · C
  ];

  for (const s of suites) {
    // windows-fix: انظر t22 — NODE_TEST_CONTEXT الموروثة تفسد TAP الابن
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--test-reporter=tap', path.join(__dirname, s.file)], {
      encoding: 'utf8',
      cwd: ROOT,
      env,
    });
    const out = `${run.stdout || ''}\n${run.stderr || ''}`;
    const pass = /^# pass (\d+)$/m.exec(out);
    const fail = /^# fail (\d+)$/m.exec(out);

    assert.ok(pass, `لم أقرأ محصلة ${s.file}:\n${out.slice(-2000)}`);
    assert.strictEqual(Number(fail[1]), 0, `${s.file} فيها فشل:\n${out.slice(-2000)}`);
    assert.strictEqual(Number(pass[1]), s.pass, `${s.file}: عدد الاختبارات تغيّر`);
  }

  fresh(({ app }) => {
    const st = app.status(BASELINE);
    assert.strictEqual(st.tables, 116); // windows-fix ledger: 4.3.1 store schema M206/M207 (+4 store tables), baseline regenerated
    assert.strictEqual(st.fks, 75);
    assert.strictEqual(st.indexes, 357); // +7 store indexes (baseline.ref)
    assert.strictEqual(st.triggers, 519); // +5 store triggers (baseline.ref)
    assert.strictEqual(st.views, 2);
    assert.strictEqual(st.sqlHash, BASELINE.sqlHash, 'بصمة المخطط لم تتغير');
    assert.strictEqual(st.sqlObjects, BASELINE.sqlObjects);
    for (const row of st.rows) assert.strictEqual(row.ok, true, `الصف «${row.label}» مخالف`);
  });
});

// ══════════════════════════════════════════════════════════════════
// المرحلة 8 — مرتجع الجهاز
// ══════════════════════════════════════════════════════════════════

test('t62 — مرتجع جهاز: يعود in_stock، قيد واحد، والاسترداد من المدفوع', () => {
  // FIXTURE  جهاز: iPhone 13 · التكلفة 500 · السعر المتوقع 700
  // ADDS     إدخال ثم بيع بـ700 نقدًا  ⇒  SAL-000001 · الجهاز sold · الدرج 700
  //          فتح الرقم SAL-000001 من نفس قناة المرتجع  ⇒  kind=device · المتبقي 700
  //          مرتجع كامل  ⇒  in_stock · sales.returned · RET-000001 · الدرج 0
  //
  //          ما لا يُلمس: cost_at_sale. لقطة التكلفة تاريخ، وإرجاع البضاعة
  //          لا يعيد كتابة التاريخ — ولذلك يُقرأ قبل وبعد.
  fresh(({ app, devices, returns, dbPath }) => {
    const d = devices.createDevice(PHONE);
    const sale = devices.sellDevice({ deviceId: d.deviceId, sellPrice: 700 });
    assert.strictEqual(sale.invoiceNumber, 'SAL-000001');

    const costBefore = raw(dbPath, 'SELECT cost_at_sale c, paid_now p FROM sales WHERE id = ?', [sale.saleId]);
    assert.strictEqual(Number(costBefore.c), 500, 'لقطة التكلفة عند البيع');

    const look = returns.findDeviceSaleByInvoice('SAL-000001');
    assert.strictEqual(look.kind, 'device');
    assert.strictEqual(look.openQty, 1);
    assert.strictEqual(look.refundable, 700);
    assert.strictEqual(look.canReturn, true);

    const r = returns.createDeviceReturn({ saleId: look.saleId, openQtySeen: look.openQty });
    assert.strictEqual(r.returnInvoiceNumber, 'RET-000001');
    assert.strictEqual(r.refundAmount, 700);
    assert.strictEqual(r.refundableAfter, 0);
    assert.strictEqual(r.deviceStatus, 'in_stock');
    assert.strictEqual(r.deviceReturnedNow, true);
    assert.strictEqual(r.drawerBalanceAfter, 0, '700 − 700');

    // ── الحالة والقيد والتكلفة ──
    assert.strictEqual(raw(dbPath, 'SELECT status s FROM devices WHERE id = ?', [d.deviceId]).s, 'in_stock');

    const saleRow = raw(dbPath,
      'SELECT status, refund_amount, return_invoice_number, cost_at_sale FROM sales WHERE id = ?', [sale.saleId]);
    assert.strictEqual(saleRow.status, 'returned');
    assert.strictEqual(Number(saleRow.refund_amount), 700);
    assert.strictEqual(saleRow.return_invoice_number, 'RET-000001');
    assert.strictEqual(Number(saleRow.cost_at_sale), 500, 'cost_at_sale لم يُلمس');

    const outs = rawAll(dbPath, "SELECT amount, ref, note FROM cash_ledger WHERE kind = 'out'");
    assert.strictEqual(outs.length, 1, 'قيد خروج واحد — لا قيد «سحب من الخزنة» ولا ثانٍ');
    assert.strictEqual(Number(outs[0].amount), 700);
    assert.strictEqual(outs[0].ref, 'return');
    assert.ok(String(outs[0].note).includes('RET-000001'), 'القيد يسمّي رقم المرتجع');
    assert.ok(String(outs[0].note).includes('فاتورة#' + sale.saleId), 'ويسمّي البيعة');

    // ── والبيعة تُرفض ثانية ──
    assert.throws(
      () => returns.createDeviceReturn({ saleId: sale.saleId, openQtySeen: 1 }),
      (e) => e.code === 'E_RETURN_STALE_VIEW' || e.code === 'E_RETURN_NOT_RETURNABLE',
      'لا مرتجع ثانٍ على بيعة مُرتجعة'
    );
  });
});

test('t63 — مرتجع جهاز جزئي: الجهاز يعود مرة، والباقي يبقى مالًا', () => {
  // FIXTURE  جهاز: iPhone 13 · التكلفة 500 · السعر المتوقع 700
  // ADDS     بيع بـ700 · مرتجع 400  ⇒  in_stock · المتبقي 300 · sales.status=completed
  //          مرتجع ثانٍ 300  ⇒  الجهاز لا يعود مرتين (deviceReturnedNow=false)
  //          ولا استرداد ثالث  ⇒  المتبقي 0 · الفاتورة أُغلقت
  //
  //          نفس قاعدة الإكسسوار: المال يحرّك المتاح، والبضاعة تتحرك مرة.
  fresh(({ devices, returns, dbPath }) => {
    const d = devices.createDevice(PHONE);
    const sale = devices.sellDevice({ deviceId: d.deviceId, sellPrice: 700 });

    const first = returns.createDeviceReturn({ saleId: sale.saleId, openQtySeen: 1, refundAmount: 400 });
    assert.strictEqual(first.refundAmount, 400);
    assert.strictEqual(first.refundableAfter, 300, 'بقي 300 مستحقًا');
    assert.strictEqual(first.availableAfter, 1, 'والبيعة ما زالت مفتوحة');
    assert.strictEqual(first.deviceReturnedNow, true, 'الجهاز عاد في المرتجع الأول');

    const look = returns.findDeviceSaleByInvoice('SAL-000001');
    assert.strictEqual(look.refundable, 300);
    assert.strictEqual(look.openQty, 1);
    assert.strictEqual(look.status, 'completed', 'البيعة لم تُغلق: بقي مال');
    assert.strictEqual(look.deviceStatus, 'in_stock');

    const second = returns.createDeviceReturn({ saleId: sale.saleId, openQtySeen: look.openQty });
    assert.strictEqual(second.refundAmount, 300);
    assert.strictEqual(second.refundableAfter, 0);
    assert.strictEqual(second.deviceReturnedNow, false, 'لم يعد الجهاز مرتين');

    const outs = rawAll(dbPath, "SELECT amount FROM cash_ledger WHERE kind = 'out' ORDER BY id");
    assert.strictEqual(outs.length, 2, 'قيدان — قيد لكل مبلغ خرج');
    assert.strictEqual(Number(outs[0].amount) + Number(outs[1].amount), 700, '400 + 300 = المدفوع');
    assert.strictEqual(Number(raw(dbPath, 'SELECT cost_at_sale c FROM sales WHERE id = ?', [sale.saleId]).c), 500);
  });
});
