'use strict';

/**
 * تعبئة المرحلة 10 — بيانات حقيقية لشاشات حقيقية.
 *
 * القاعدة: **من الشريحة نفسها** حيث توجد دالة (بيع جهاز، بيع إكسسوار)، لأن
 * الهدف أن تُثبت اللقطة أن المسار يعمل لا أن الجدول مملوء. وما لا دالة له
 * بعد (إعدادات، محافظ، مخازن، قطع صيانة، خزنة) يُكتب بـINSERT صريح، ويُقال.
 *
 * idempotent: لا يضيف شيئًا إن كان الجدول غير فارغ.
 *
 *   node tools/seed-phase10.js
 */

const path = require('path');
const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { ClientBackend } = require('../src/backend/clients');

const dir = path.join(__dirname, '..', 'data', 'db');
const app = new AppDatabase({
  dbPath: path.join(dir, 'elos.db'),
  metaPath: path.join(dir, 'elos.meta.db'),
  schemaPath: path.join(__dirname, '..', 'src', 'db', 'schema', 'elos-schema.sql'),
});

app.open();
const db = app.db;
const slice = new SliceBackend({ db: app });
slice.provision();
const devices = new DeviceBackend({ db: app });
const clients = new ClientBackend({ db: app });

const count = (t) => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
const report = {};

// ── الفرع الحالي ───────────────────────────────────────────────────
// كل نطاق العرض يقرأ `sync_control.branch_id`، و`isHq` يقرأ `branches.is_hq`.
if (count('branches') === 0) {
  db.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الفرع الرئيسي', 1, 1)").run();
}
if (db.prepare('SELECT COUNT(*) c FROM sync_control').get().c === 0) {
  db.prepare('INSERT INTO sync_control (id, branch_id) VALUES (1, 1)').run();
} else {
  db.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
}
report.branch = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get().branch_id;

// ── الإعدادات: العملة والخانات العشرية ─────────────────────────────
// أول ما يُوصَّل لأن كل صياغة مال عندهم تقرأهما.
if (count('settings') === 0) {
  const rows = [
    ['currency', 'EGP', 'general', 'عملة العرض'],
    ['decimal_places', '2', 'general', 'عدد الخانات العشرية'],
    ['company_name', 'ELOS', 'general', 'اسم الشركة'],
    ['company_phone', '01000000000', 'general', 'هاتف الشركة'],
    ['printer_enabled', 'false', 'printer', 'الطابعة معطّلة في هذه الشريحة'],
    ['receipt_footer', 'شكرًا لتعاملكم معنا', 'receipt', 'تذييل الإيصال'],
  ];
  const ins = db.prepare('INSERT INTO settings (branch_id, key, value, category, description) VALUES (0, ?, ?, ?, ?)');
  for (const [k, v, c, d] of rows) ins.run(k, v, c, d);
}
report.settings = count('settings');

// ── المحافظ ────────────────────────────────────────────────────────
if (count('payment_wallets') === 0) {
  const ins = db.prepare('INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, 1, 1, 1)');
  ins.run('كاش - افتراضي', 'cash');
  ins.run('محفظة إلكترونية - افتراضي', 'mobile_wallet');
  ins.run('حساب بنكي - افتراضي', 'bank');
}
report.wallets = count('payment_wallets');

// ── المخازن ────────────────────────────────────────────────────────
if (count('warehouses') === 0) {
  const ins = db.prepare('INSERT INTO warehouses (name, type, icon, is_active, branch_id) VALUES (?, ?, ?, 1, 1)');
  ins.run('مخزن الأجهزة', 'devices', '📱');
  ins.run('مخزن الإكسسوارات', 'accessories', '🔌');
}
report.warehouses = count('warehouses');

// ── قطع الصيانة ────────────────────────────────────────────────────
if (count('repair_parts') === 0) {
  const ins = db.prepare('INSERT INTO repair_parts (name, category, qty, unit_cost, sell_price, min_qty, branch_id) VALUES (?, ?, ?, ?, ?, 2, 1)');
  ins.run('شاشة iPhone 13', 'شاشات', 6, 1800, 2600);
  ins.run('بطارية Samsung A54', 'بطاريات', 9, 450, 750);
}
report.repair_parts = count('repair_parts');

// ── أجهزة للبيع (نُبقيها في المخزن) ────────────────────────────────
if (count('devices') < 4) {
  devices.createDevice({ type: 'Xiaomi', model: 'Redmi Note 13', storage: '256', ram: '8', color: 'أسود', condition: 'new', imei1: '356000000000011', purchaseCost: 6200, expectedPrice: 7900 });
  devices.createDevice({ type: 'Samsung', model: 'Galaxy A55', storage: '128', ram: '8', color: 'أزرق', condition: 'like_new', imei1: '356000000000028', purchaseCost: 9500, expectedPrice: 12200 });
}
report.devices = count('devices');

// ── بيع جهاز نقدًا وبآجل جزئي — عبر شريحتنا ────────────────────────
if (count('sales') === 0) {
  const stock = db.prepare("SELECT id, expected_price FROM devices WHERE status = 'in_stock' ORDER BY id").all();
  const client = clients.list({ limit: 1 })[0] || clients.create({ name: 'عميل نقدي' });
  if (stock.length >= 2) {
    // (١) بيع كامل: يملأ «مبيعات اليوم» و«ربح اليوم» برقم حقيقي.
    devices.sellDevice({
      deviceId: stock[0].id,
      sellPrice: stock[0].expected_price,
      discount: 0,
      paidNow: stock[0].expectedPrice,
      clientId: null,
      paymentMethod: 'cash',
    });
    // (٢) بيع ثانٍ بعميل مسجَّل — نقدًا كاملًا.
    //     شريحتنا ترفض الآجل صراحةً (E_DEVICE_CREDIT_NOT_SUPPORTED)، فلا
    //     نختلق دَينًا: رصيد العميل يبقى صفرًا لأنه استعلام على دَين غير موجود.
    devices.sellDevice({
      deviceId: stock[1].id,
      sellPrice: stock[1].expected_price,
      discount: 0,
      paidNow: stock[1].expected_price,
      clientId: client.clientId,
      paymentMethod: 'cash',
    });
  }
}
report.sales = count('sales');

// ── بيع إكسسوار — عبر شريحتنا ─────────────────────────────────────
const accStock = db.prepare('SELECT id FROM accessories WHERE quantity > 0 ORDER BY id LIMIT 1').get();
if (accStock && db.prepare("SELECT COUNT(*) c FROM accessory_movements WHERE type = 'sale'").get().c === 0) {
  slice.createSale({ itemId: accStock.id, quantity: 3, paymentMethod: 'cash' });
}
report.accessory_sales = db.prepare("SELECT COUNT(*) c FROM accessory_movements WHERE type = 'sale'").get().c;

// ── الخزنة ─────────────────────────────────────────────────────────
if (count('safe_transactions') === 0) {
  const ins = db.prepare("INSERT INTO safe_transactions (type, amount, category, description, created_at, branch_id) VALUES (?, ?, 'capital', ?, datetime('now','localtime'), 1)");
  ins.run('deposit', 20000, 'رأس مال افتتاحي');
  ins.run('expense', 1500, 'مصروف تشغيلي');
}
report.safe = count('safe_transactions');

console.log(JSON.stringify({ ok: true, ...report }));
app.close();
