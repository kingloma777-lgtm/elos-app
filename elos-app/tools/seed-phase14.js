'use strict';

/**
 * بذر المرحلة 14 في قاعدة التطوير — **يوم عمل حقيقي** لا صفوف مكتوبة بيد.
 *
 * لماذا: الصور التي يطلبها الموجز (`home.png` فيها «صافي حركة الخزينة» وكل
 * مجاميعها) لا تُقاس على قاعدة فارغة. فالبذر يشغّل نفس `runDay` الذي يشغّله
 * `t161` على قرص حقيقي، ثم يُقلع التطبيق على النتيجة.
 *
 * لا يكتب صفًّا بـINSERT مباشر: كل خطوة تمرّ بالشريحة التي تمرّ بها الشاشة.
 *
 * التشغيل: `node tools/seed-phase14.js [--data <dir>]`
 */

const path = require('path');
const { AppDatabase } = require('../src/db');
const { createViews } = require('../src/main/db-views');
const { SliceBackend } = require('../src/backend/slice');
const { DeviceBackend } = require('../src/backend/devices');
const { ReturnBackend } = require('../src/backend/returns');
const { ClientBackend } = require('../src/backend/clients');
const { InventoryBackend } = require('../src/backend/inventory');
const { DayBackend } = require('../src/backend/day');
const { runDay } = require('./day-script');

function dataDir() {
  const i = process.argv.indexOf('--data');
  if (i >= 0) return process.argv[i + 1];
  return process.env.ELOS_DATA_DIR || path.join(__dirname, '..', 'data');
}

function stamp() {
  return String(Date.now()).slice(-6);
}

function main() {
  const base = path.join(dataDir(), 'db');
  const app = new AppDatabase({
    dbPath: path.join(base, 'elos.db'),
    metaPath: path.join(base, 'elos.meta.db'),
  });
  app.open();

  try {
    const d = app.db;
    const branch = d.prepare('SELECT id FROM branches ORDER BY id LIMIT 1').get();
    if (!branch) throw new Error('لا فرع في قاعدة التطوير — شغّل tools/seed-phase9.js أولًا');
    const branchId = branch.id;
    d.prepare('UPDATE sync_control SET branch_id = ? WHERE id = 1').run(branchId);

    const wallet = d.prepare('SELECT id FROM payment_wallets WHERE branch_id = ? AND is_default = 1 LIMIT 1').get(branchId);
    if (!wallet) throw new Error('لا محفظة افتراضية — شغّل tools/seed-phase9.js أولًا');

    const slice = new SliceBackend({ db: app });
    slice.provision();
    const devices = new DeviceBackend({ db: app });
    const returns = new ReturnBackend({ db: app });
    const clients = new ClientBackend({ db: app });
    const inventory = new InventoryBackend({ db: app });
    const day = new DayBackend({ db: app });

    const sfx = stamp();
    const item = slice.createItem({
      name: `كابل Type-C ${sfx}`,
      purchasePrice: 18,
      salePrice: 40,
      openingQty: 10,
    });
    const client = clients.create({ name: `أحمد ${sfx}`, phone: `0100${sfx}0` });
    const device = devices.createDevice({
      type: 'Apple', model: 'iPhone 13', storage: '128GB', color: 'أسود',
      condition: 'used', imei1: `35678901${sfx}1`, purchaseCost: 9000, expectedPrice: 11500,
    });

    const ctx = {
      day, slice, devices, returns, clients, inventory,
      deviceId: device.deviceId,
      clientId: client.clientId,
      accessoryId: item.itemId,
    };
    const out = runDay(ctx);

    const views = createViews({ app });
    const statement = views.dashboardKpis(new URL('elos-db://dashboard-kpis'));

    process.stdout.write(JSON.stringify({
      db: path.join(base, 'elos.db'),
      branchId,
      accessoryId: item.itemId,
      clientId: client.clientId,
      deviceId: device.deviceId,
      saleId: out.deviceSale ? out.deviceSale.saleId : null,
      shiftId: out.shift ? out.shift.shiftId : null,
      close: out.close || null,
      treasury: day.treasury(branchId),
      statement,
    }, null, 2) + '\n');
  } finally {
    try { app.close(); } catch (_e) { /* مقبض Windows */ }
  }
}

if (require.main === module) main();

module.exports = { dataDir };
