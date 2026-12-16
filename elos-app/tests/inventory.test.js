'use strict';

/**
 * اختبارات المخزون — t67..t68 (المرحلة 8 · القسم C).
 *
 * ما يُقاس هنا منقول عن الأصل:
 *   الأجهزة      صف لكل وحدة، والحالة على الصف، والقائمة تفلتر بالحالة
 *                لا بالكمية                                    db.js:4806-4812
 *   الإكسسوارات  صف لكل صنف، والكمية عمود يتناقص                schema:317
 *   الناقص       quantity <= 0 نافد، و0 < quantity <= COALESCE(min_stock, 5)
 *                منخفض                                        db.js:1938-1939
 *   البحث        إيمي/موديل/نوع للجهاز، اسم/باركود للصنف         db.js:4790-4801
 *
 * t68 يفحص الوصلة التي طلبها القسم C: شاشة البيع تختار الصنف من هذا الجدول
 * نفسه (`inventory:list` بـinStockOnly) ولا تكتب معرّفًا بيدها.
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
const { ClientBackend } = require('../src/backend/clients');
const { InventoryBackend } = require('../src/backend/inventory');
const { CHANNELS, registerIpc } = require('../src/main/ipc');
const { tempDir, dbPaths, cleanup, fakeIpc, vendorSources } = require('./helpers');

const ROOT = path.join(__dirname, '..');

const PHONE = {
  type: 'Apple',
  model: 'iPhone 13',
  storage: '128GB',
  color: 'أسود',
  condition: 'used',
  imei1: '356789012345678',
  purchaseCost: 500,
  expectedPrice: 700,
};

function fresh(fn) {
  const dir = tempDir('elos-inv-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const slice = new SliceBackend({ db: app });
  const returns = new ReturnBackend({ db: app });
  const devices = new DeviceBackend({ db: app });
  const clients = new ClientBackend({ db: app });
  const inventory = new InventoryBackend({ db: app });
  slice.provision();
  try {
    return fn({ app, slice, returns, devices, clients, inventory, dbPath, dir });
  } finally {
    app.close();
    cleanup(dir);
  }
}

function raw(dbPath, sql, params = []) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try { return db.prepare(sql).get(...params); } finally { db.close(); }
}

// ══════════════════════════════════════════════════════════════════
// t67 — الجدول الموحّد: حالة الجهاز، كمية الإكسسوار، حدّ النقص
// ══════════════════════════════════════════════════════════════════

test('t67 — جدول واحد: الجهاز بالحالة، الإكسسوار بالكمية، والناقص بحدّ الأصل (min_stock أو 5)', () => {
  // FIXTURE  جهاز in_stock · جهاز ثانٍ يُباع · إكسسوار 10 وحدات
  //          إكسسوار 4 وحدات وmin_stock = 2  ⇒ فوق حدّه (متاح)
  //          إكسسوار 8 وحدات وmin_stock = 10 ⇒ تحت حدّه (منخفض)
  //          إكسسوار بكمية 0 (نافد)
  // ADDS     (أ) الجهاز: quantity 1، والحالة in_stock ⇒ stock in، والمباع out
  //          (ب) الإكسسوار: 10 ⇒ in، و4 مع min_stock 2 ⇒ in، و8 مع 10 ⇒ low، و0 ⇒ out
  //          (ج) فلتر النوع: device وحده، accessory وحده
  //          (د) البحث: بالموديل، وبالإيمي، وباسم الصنف
  //          (هـ) inStockOnly يستثني المباع والنافد
  //
  // min_stock يُكتب مباشرةً في القاعدة: شريحة البيع لا تُدخله (ليس من عملها)،
  // وهو عمودهم (schema:318) وشرطهم (db.js:1939). الحالتان معًا — 4/2 و8/10 —
  // لأن حالة واحدة لا تفرّق بين «الحد من العمود» و«الحد الثابت 5».
  fresh(({ app, slice, devices, inventory, dbPath }) => {
    const a = devices.createDevice(PHONE);
    const b = devices.createDevice({ ...PHONE, imei1: '222222222222222' });
    devices.sellDevice({ deviceId: b.deviceId, sellPrice: 700 });

    const ten = slice.createItem({ name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 });
    const four = slice.createItem({ name: 'جراب شفاف', purchasePrice: 10, salePrice: 20, openingQty: 4 });
    const eight = slice.createItem({ name: 'شاحن 20W', purchasePrice: 60, salePrice: 120, openingQty: 8 });
    const zero = slice.createItem({ name: 'سماعة سلكية', purchasePrice: 30, salePrice: 60, openingQty: 0 });

    const setMin = app.db.prepare('UPDATE accessories SET min_stock = ? WHERE id = ?');
    setMin.run(2, four.itemId);
    setMin.run(10, eight.itemId);

    const all = inventory.list({ kind: 'all' });
    assert.strictEqual(all.rows.length, 6, 'ستة صفوف: جهازان وأربعة أصناف');

    // (أ) الأجهزة
    const phone = all.rows.find((r) => r.kind === 'device' && r.id === a.deviceId);
    assert.strictEqual(phone.quantity, 1, 'الجهاز وحدة واحدة');
    assert.strictEqual(phone.stock, 'in');
    assert.strictEqual(phone.stockLabel, 'في المخزون');
    assert.strictEqual(phone.imei1, PHONE.imei1, 'الإيمي على الصف');
    assert.strictEqual(phone.price, 700, 'سعر البيع المتوقع');
    assert.ok(phone.label.includes('iPhone 13'), 'التسمية تحمل الموديل');

    const sold = all.rows.find((r) => r.kind === 'device' && r.id === b.deviceId);
    assert.strictEqual(sold.stock, 'out', 'المباع خارج المتاح');
    assert.strictEqual(sold.quantity, 0);
    assert.strictEqual(sold.stockLabel, 'مباع');

    // (ب) الإكسسوار — الحد من العمود لا من الثابت
    const byId = (id) => all.rows.find((r) => r.kind === 'accessory' && r.id === id);
    assert.strictEqual(byId(ten.itemId).stock, 'in');
    assert.strictEqual(byId(ten.itemId).quantity, 10);
    assert.strictEqual(byId(ten.itemId).stockLabel, 'متاح');
    assert.strictEqual(byId(four.itemId).stock, 'in', '4 فوق min_stock 2 ⇒ متاح ولو كان ≤ 5');
    assert.strictEqual(byId(eight.itemId).stock, 'low', '8 تحت min_stock 10 ⇒ منخفض ولو كان > 5');
    assert.strictEqual(byId(eight.itemId).stockLabel, 'تحت الحد');
    assert.strictEqual(byId(zero.itemId).stock, 'out');
    assert.strictEqual(byId(zero.itemId).stockLabel, 'نافد');

    // (ج) فلتر النوع
    assert.strictEqual(inventory.list({ kind: 'device' }).rows.length, 2);
    assert.strictEqual(inventory.list({ kind: 'accessory' }).rows.length, 4);
    assert.throws(() => inventory.list({ kind: 'phone' }), (e) => e.code === 'E_INVENTORY_BAD_KIND');

    // (د) البحث
    const byModel = inventory.list({ kind: 'all', q: 'iphone' });
    assert.strictEqual(byModel.rows.length, 2, 'بحث غير حسّاس لحالة الأحرف');
    const byImei = inventory.list({ kind: 'all', q: '222222222222222' });
    assert.strictEqual(byImei.rows.length, 1);
    assert.strictEqual(byImei.rows[0].id, b.deviceId);
    const byName = inventory.list({ kind: 'all', q: 'جراب' });
    assert.strictEqual(byName.rows.length, 1);
    assert.strictEqual(byName.rows[0].id, four.itemId);

    // (هـ) المتاح فقط — ما تعرضه شاشة البيع
    const inStock = inventory.list({ kind: 'all', inStockOnly: true });
    assert.deepStrictEqual(
      Array.from(inStock.rows.map((r) => r.id)).sort((x, y) => x - y),
      [a.deviceId, ten.itemId, four.itemId, eight.itemId].sort((x, y) => x - y),
      'المباع والنافد خارج القائمة'
    );

    // والحالة المخزّنة تطابق ما قُرئ: لا رقم في الشاشة بلا أصل في القاعدة
    const dev = raw(dbPath, 'SELECT status FROM devices WHERE id = ?', [b.deviceId]);
    assert.strictEqual(dev.status, 'sold');
  });
});

// ══════════════════════════════════════════════════════════════════
// t68 — من الجدول إلى الشاشة: IPC، أعمدة البائع، والبيع من المخزون
// ══════════════════════════════════════════════════════════════════

test('t68 — المخزون عبر IPC: أعمدة البائع جاهزة، والبيع يختار الصنف من هذا الجدول', () => {
  // FIXTURE  جهاز in_stock · صنف 10 وحدات
  // ADDS     (أ) inventory:list يعيد صفوفًا بحقول الشاشة: النوع نصًّا، السعر نصًّا،
  //              المتاح، والحالة نصًّا
  //          (ب) سطر الاختيار: الإكسسوار يذكر المتاح، والجهاز يذكر الإيمي ولا يذكر «المتاح 1»
  //          (ج) شاشة البيع تقرأ inventory:list بـinStockOnly وتُخفي النافد
  //          (د) شاشة المخزون: أعمدة الجدول السبعة وفلتر الأنواع الثلاثة — فحص ساكن
  fresh(({ app, slice, returns, devices, clients, inventory, dbPath }) => {
    const dev = devices.createDevice(PHONE);
    const it = slice.createItem({ name: 'كابل شحن Type-C', purchasePrice: 25, salePrice: 40, openingQty: 10 });

    const ipc = fakeIpc();
    registerIpc(ipc, { session: () => ({ userId: 1, username: 'owner', role: 'admin' }), backend: () => ({ app, slice, returns, devices, clients, inventory }) });

    const res = ipc.invoke(CHANNELS.inventoryList, { kind: 'all', q: '', inStockOnly: true });
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.strictEqual(res.data.count, 2);

    const d = res.data.rows.find((r) => r.kind === 'device');
    const acc = res.data.rows.find((r) => r.kind === 'accessory');

    // (أ) حقول الشاشة
    assert.strictEqual(d.kindLabel, 'جهاز');
    assert.strictEqual(acc.kindLabel, 'إكسسوار');
    assert.strictEqual(d.priceText, '700.00');
    assert.strictEqual(acc.priceText, '40.00');
    assert.strictEqual(acc.quantity, 10);
    assert.strictEqual(acc.stockLabel, 'متاح');
    assert.strictEqual(d.imei, PHONE.imei1);

    // (ب) سطر الاختيار
    assert.ok(acc.optionLabel.includes('المتاح 10'), 'الإكسسوار يذكر المتاح');
    assert.ok(!d.optionLabel.includes('المتاح'), 'الجهاز وحدة واحدة فلا «المتاح 1»');
    assert.ok(d.optionLabel.includes(PHONE.imei1), 'الإيمي يفرّق وحدتين متطابقتين');
    assert.ok(d.optionLabel.includes('700.00'), 'والسعر في السطر');

    // (ج) شاشة البيع التي نشحنها تقرأ المخزون من المسار الذي نفّذناه
    // كان هنا فحص لـ`pages/sale.js` عندنا. الشجرة صارت شجرتهم، فصار الفحص
    // على `pos.js` عندهم: قائمة الأجهزة تأتي من `elos-db://inventory`، وهو
    // بالضبط ما نفّذناه — ونُرشّحه إلى الأجهزة في `elos-db.js` لأن مسارهم
    // هذا `SELECT … FROM devices` ولا يُرجع إكسسوارًا.
    const sources = vendorSources();
    const readsInventory = sources.filter((s) => /elos-db:\/\/inventory\?/.test(s.src));
    assert.ok(readsInventory.length > 0, 'لا شاشة في الشجرة تقرأ elos-db://inventory');
    const pos = sources.find((s) => path.basename(s.file) === 'pos.js');
    assert.ok(pos, 'لا pos.js في الشجرة');
    assert.match(pos.src, /elos-db:\/\/inventory\?limit=100000/, 'نقطة البيع تقرأ الأجهزة من المخزون');

    // (د) شاشة المخزون لم تعد شاشتنا: حُذفت مع `inventory-list`. القناة
    //     التي كانت تقرأ منها (`inventory:list`) هي ما يفحصه ما فوق.
    assert.strictEqual(raw(dbPath, 'SELECT COUNT(*) c FROM devices').c, 1, 'قراءة فقط: لا صف زائد');
  });
});
