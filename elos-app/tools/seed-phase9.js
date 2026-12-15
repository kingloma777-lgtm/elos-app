'use strict';

/**
 * تعبئة بيانات المرحلة 9 — عبر شريحتنا الخلفية نفسها، لا بـINSERT يدوي.
 *
 * الغرض: أن تُثبت اللقطتان أن جسرنا يوصل بيانات حقيقية إلى واجهتهم، لا أن
 * الصفحة تعرض «لا توجد أجهزة» لأن القاعدة فارغة. الأصناف والأجهزة والعملاء
 * تُنشأ بنفس الدوال التي تناديها شاشاتنا وقنواتنا — فإن نجحت التعبئة فقد
 * نجح المسار، وإن فشلت ظهر الفشل هنا لا في صورة.
 *
 *   node tools/seed-phase9.js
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
const slice = new SliceBackend({ db: app });
slice.provision();
const devices = new DeviceBackend({ db: app });
const clients = new ClientBackend({ db: app });

const before = {
  devices: app.db.prepare('SELECT COUNT(*) c FROM devices').get().c,
  accessories: app.db.prepare('SELECT COUNT(*) c FROM accessories').get().c,
  clients: app.db.prepare('SELECT COUNT(*) c FROM clients').get().c,
};

if (before.devices === 0 && before.accessories === 0 && before.clients === 0) {
  slice.createItem({ name: 'كابل شحن Type-C', category: 'كابلات', purchasePrice: 18, salePrice: 40, openingQty: 25 });
  slice.createItem({ name: 'شاحن 25 واط', category: 'شواحن', purchasePrice: 95, salePrice: 180, openingQty: 12 });
  slice.createItem({ name: 'سماعة بلوتوث', category: 'سماعات', purchasePrice: 210, salePrice: 390, openingQty: 6 });
  slice.createItem({ name: 'جراب سيليكون', category: 'جرابات', purchasePrice: 25, salePrice: 60, openingQty: 3 });

  devices.createDevice({
    type: 'Apple', model: 'iPhone 13', storage: '128GB', color: 'أزرق',
    condition: 'used', imei1: '356789012345671', purchaseCost: 9000, expectedPrice: 11500,
  });
  devices.createDevice({
    type: 'Samsung', model: 'Galaxy A54', storage: '256GB', color: 'أسود',
    condition: 'new', imei1: '356789012345672', purchaseCost: 7200, expectedPrice: 8900,
  });
  devices.createDevice({
    type: 'Xiaomi', model: 'Redmi Note 12', storage: '128GB', color: 'رمادي',
    condition: 'used', imei1: '356789012345673', purchaseCost: 4100, expectedPrice: 5300,
  });

  clients.create({ name: 'أحمد علي', phone: '01001234567', address: 'المعادي' });
  clients.create({ name: 'منى حسن', phone: '01112223334', category: 'vip' });
  clients.create({ name: 'سعيد إبراهيم', phone: '01223334445' });
}

const after = {
  devices: app.db.prepare('SELECT COUNT(*) c FROM devices').get().c,
  accessories: app.db.prepare('SELECT COUNT(*) c FROM accessories').get().c,
  clients: app.db.prepare('SELECT COUNT(*) c FROM clients').get().c,
  inStock: app.db.prepare("SELECT COUNT(*) c FROM devices WHERE status='in_stock'").get().c,
};

console.log(JSON.stringify({ before, after }, null, 2));
app.close();
