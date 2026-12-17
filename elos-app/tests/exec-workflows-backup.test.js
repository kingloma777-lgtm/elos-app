'use strict';
/**
 * Exec workflows + backup (2026-12-17) — deterministic, synthetic, isolated.
 *
 * Defect fixed here: settings backup/restore dialogs were preload stubs
 * returning {canceled:true} with no main IPC handler, so neither create
 * (via dialog) nor restore worked from the UI. Restore is now staged,
 * verified, applied at boot before the DB opens, with a protective copy
 * and rollback. This suite proves that path end to end, the encrypted
 * hub backup integrity failures, create-backup guards/permissions, and
 * one persisted journey across the 25 workflow areas.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const B = (n) => require(`../src/backend/${n}`);
const { SliceBackend } = B('slice');
const { SettingsBackend } = B('settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const archive = require('../src/main/backup-archive');
const restore = require('../src/main/backup-restore');
const hubCrypto = require('../src/main/hub-crypto');
const { tempDir, cleanup } = require('./helpers');

function dataPaths(dir) {
  const dataDir = path.join(dir, 'data');
  return {
    dataDir,
    dbPath: path.join(dataDir, 'db', 'elos.db'),
    metaPath: path.join(dataDir, 'db', 'elos.meta.db'),
  };
}

function openApp(dir) {
  const p = dataPaths(dir);
  const app = new AppDatabase({ dbPath: p.dbPath, metaPath: p.metaPath });
  app.open();
  return { app, ...p };
}

function seedMarker(app, value) {
  app.db.prepare("DELETE FROM settings WHERE branch_id = 0 AND key = 'exec.marker'").run();
  app.db.prepare(
    "INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'exec.marker', ?, 'test')"
  ).run(value);
}
function markerOf(app) {
  const row = app.db.prepare("SELECT value FROM settings WHERE key = 'exec.marker'").get();
  return row ? row.value : null;
}

// ── Backup restore: staged apply ─────────────────────────────────────
test('exec backup: staged restore applies at boot, protective copy kept, data exact', () => {
  const dir = tempDir('elos-exec-bk-');
  let ctx = openApp(dir);
  try {
    seedMarker(ctx.app, 'before-backup');
    fs.writeFileSync(path.join(ctx.dataDir, 'device.json'), JSON.stringify({ install_id: 'synthetic-1' }));
    const file = path.join(dir, 'manual.temo');
    archive.writeArchive({ db: ctx.app.db, destPath: file, dataDir: ctx.dataDir, appVersion: '1.0.0' });

    // Live data moves on after the backup.
    seedMarker(ctx.app, 'after-backup');
    ctx.app.close();

    const staged = restore.stageRestore({ archiveFile: file, dataDir: ctx.dataDir, actor: { username: 'owner' } });
    assert.ok(staged.tables > 0);
    assert.ok(fs.existsSync(restore.markerPath(ctx.dataDir)), 'marker written');

    const applied = restore.applyPendingRestore({ dataDir: ctx.dataDir });
    assert.equal(applied.applied, true, JSON.stringify(applied));
    assert.ok(fs.existsSync(path.join(applied.protective, 'db', 'elos.db')), 'protective copy exists');
    assert.equal(fs.existsSync(restore.markerPath(ctx.dataDir)), false, 'marker cleared');

    ctx = openApp(dir);
    assert.equal(markerOf(ctx.app), 'before-backup', 'restored value exact');
    assert.equal(ctx.app.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    ctx.app.close();

    // Idempotent boot: nothing pending, nothing applied.
    assert.deepEqual(restore.applyPendingRestore({ dataDir: ctx.dataDir }), { applied: false, reason: 'none' });
  } finally {
    try { ctx.app.close(); } catch (_e) { /* already closed */ }
    cleanup(dir);
  }
});

test('exec backup: corrupt/truncated/tampered archive stages nothing, live untouched', () => {
  const dir = tempDir('elos-exec-bk2-');
  const ctx = openApp(dir);
  try {
    seedMarker(ctx.app, 'live');
    const file = path.join(dir, 'good.temo');
    archive.writeArchive({ db: ctx.app.db, destPath: file, dataDir: ctx.dataDir });
    const full = fs.readFileSync(file);

    const variants = {
      truncated: full.subarray(0, full.length - 64),
      tamperedPayload: Buffer.from(full),
      garbage: Buffer.from('not a temo backup at all'),
      empty: Buffer.alloc(0),
    };
    variants.tamperedPayload[full.length - 10] ^= 0xff;
    for (const [name, bytes] of Object.entries(variants)) {
      const bad = path.join(dir, `${name}.temo`);
      fs.writeFileSync(bad, bytes);
      assert.throws(
        () => restore.stageRestore({ archiveFile: bad, dataDir: ctx.dataDir }),
        /.+/,
        `${name} must be rejected`
      );
      assert.equal(fs.existsSync(restore.markerPath(ctx.dataDir)), false, `${name}: no marker`);
    }
    assert.throws(() => restore.stageRestore({ archiveFile: path.join(dir, 'missing.temo'), dataDir: ctx.dataDir }));
    assert.equal(markerOf(ctx.app), 'live', 'live DB untouched');
  } finally {
    ctx.app.close();
    cleanup(dir);
  }
});

test('exec backup: tamper between stage and boot is rejected, live kept, no boot loop', () => {
  const dir = tempDir('elos-exec-bk3-');
  let ctx = openApp(dir);
  try {
    seedMarker(ctx.app, 'v1');
    const file = path.join(dir, 'v1.temo');
    archive.writeArchive({ db: ctx.app.db, destPath: file, dataDir: ctx.dataDir });
    seedMarker(ctx.app, 'v2-live');
    ctx.app.close();

    const staged = restore.stageRestore({ archiveFile: file, dataDir: ctx.dataDir });
    // Tamper with staged content after staging (valid SQLite, wrong rows):
    // table digests must catch it at boot re-verification.
    const { openDb, closeQuietly } = require('../src/db/connection');
    const stagedDb = openDb(path.join(staged.staging, 'db', 'elos.db'));
    stagedDb.prepare("UPDATE settings SET value = 'hacked' WHERE key = 'exec.marker'").run();
    closeQuietly(stagedDb);

    const applied = restore.applyPendingRestore({ dataDir: ctx.dataDir });
    assert.equal(applied.applied, false, JSON.stringify(applied));
    assert.equal(fs.existsSync(restore.markerPath(ctx.dataDir)), false, 'marker cleared: no boot loop');
    assert.deepEqual(restore.applyPendingRestore({ dataDir: ctx.dataDir }), { applied: false, reason: 'none' });

    ctx = openApp(dir);
    assert.equal(markerOf(ctx.app), 'v2-live', 'live data preserved');
    ctx.app.close();
  } finally {
    try { ctx.app.close(); } catch (_e) { /* already closed */ }
    cleanup(dir);
  }
});

test('exec backup: writeArchive never overwrites an existing backup (race-safe)', () => {
  const dir = tempDir('elos-exec-bk4-');
  const ctx = openApp(dir);
  try {
    seedMarker(ctx.app, 'first');
    const file = path.join(dir, 'same.temo');
    archive.writeArchive({ db: ctx.app.db, destPath: file, dataDir: ctx.dataDir });
    const firstBytes = fs.readFileSync(file);
    seedMarker(ctx.app, 'second');
    assert.throws(
      () => archive.writeArchive({ db: ctx.app.db, destPath: file, dataDir: ctx.dataDir }),
      /موجود بالفعل/
    );
    assert.ok(fs.readFileSync(file).equals(firstBytes), 'original backup bytes unchanged');
    // No tmp litter left behind.
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp-')), []);
  } finally {
    ctx.app.close();
    cleanup(dir);
  }
});

// ── Encrypted hub backup integrity ───────────────────────────────────
test('exec backup: encrypted hub backup round-trips; wrong secret/tamper/truncate fail closed', () => {
  const plain = Buffer.from('SQLite format 3\0 synthetic-pos-sale-42 '.repeat(500));
  const opts = { licenceKey: 'SYNTHETIC-KEY', deviceSecret: 'synthetic-device-secret-0123456789' };
  const cipher = hubCrypto.encryptBuffer(plain, opts);
  assert.ok(!cipher.includes(Buffer.from('synthetic-pos-sale-42')), 'ciphertext leaks no plaintext');
  assert.ok(hubCrypto.decryptBuffer(cipher, opts).equals(plain), 'round-trip exact');

  assert.throws(() => hubCrypto.decryptBuffer(cipher, { ...opts, deviceSecret: 'wrong-secret-0123456789abcdef' }));
  const tampered = Buffer.from(cipher);
  tampered[tampered.length - 5] ^= 0x01;
  assert.throws(() => hubCrypto.decryptBuffer(tampered, opts));
  assert.throws(() => hubCrypto.decryptBuffer(cipher.subarray(0, cipher.length - 20), opts));
  assert.throws(() => hubCrypto.decryptBuffer(Buffer.concat([cipher, Buffer.from('extra')]), opts));
  assert.throws(() => hubCrypto.decryptBuffer(Buffer.from('garbage'), opts));
});

// ── Full harness for route-level journey ─────────────────────────────
async function fresh(fn) {
  const dir = tempDir('elos-exec-wf-');
  const { app, dataDir } = openApp(dir);
  const d = app.db;
  d.prepare("INSERT INTO branches (id,code,name,is_hq,is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'B2','فرع٢',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id,branch_id) VALUES (1,1)').run();
  const slice = new SliceBackend({ db: app }); slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app }); auth.provision();
  const held = new (B('held-invoices').HeldInvoicesBackend)({ db: app, views });
  const safeReport = new (B('safe-report').SafeReportBackend)({ db: app, views });
  const ctx = {
    app, slice, views, auth, held, safeReport,
    settings: new SettingsBackend({ db: app }),
    returns: new (B('returns').ReturnBackend)({ db: app }),
    devices: new (B('devices').DeviceBackend)({ db: app }),
    clients: new (B('clients').ClientBackend)({ db: app }),
    inventory: new (B('inventory').InventoryBackend)({ db: app }),
    day: new (B('day').DayBackend)({ db: app }),
    accessories: new (B('accessories').AccessoryBackend)({ db: app, views }),
    guard: new (B('device-guard').DeviceGuardBackend)({ db: app }),
    repairParts: new (B('repair-parts').RepairPartBackend)({ db: app }),
    sku: new (B('inventory-sku').InventorySkuBackend)({ db: app, views }),
    purchaseReturns: new (B('purchase-returns').PurchaseReturnBackend)({ db: app }),
    accessoryReturn: new (B('accessory-return').AccessoryReturnBackend)({ db: app }),
    warehouses: new (B('warehouses').WarehouseBackend)({ db: app, views }),
    branches: new (B('branches').BranchBackend)({ db: app }),
    branchRequests: new (B('branches').BranchRequestBackend)({ db: app }),
    branchTransfers: new (B('branch-transfers').BranchTransferBackend)({ db: app }),
    suppliers: new (B('suppliers').SupplierBackend)({ db: app, views }),
    employees: new (B('employees').EmployeeBackend)({ db: app, views }),
    stocktakes: new (B('stocktakes').StocktakeBackend)({ db: app, views }),
    debtors: new (B('debtors').DebtorBackend)({ db: app, views }),
    safe: new (B('safe').SafeBackend)({ db: app }),
    paymentWallets: new (B('payment-wallets').PaymentWalletBackend)({ db: app }),
    shiftClose: new (B('shift-close').ShiftCloseBackend)({ db: app, safeReport }),
    drawer: new (B('drawer').DrawerBackend)({ db: app, auth }),
    partners: new (B('partners').PartnerBackend)({ db: app }),
    installments: new (B('installments').InstallmentBackend)({ db: app, views }),
    expenses: new (B('expenses').ExpensesBackend)({ db: app, views }),
    purchases: new (B('purchases').PurchasesBackend)({ db: app, views }),
    transfers: new (B('transfers').TransfersBackend)({ db: app, views }),
    salesOps: new (B('sales-ops').SalesOpsBackend)({ db: app, views }),
    reportsOps: new (B('reports-ops').ReportsOpsBackend)({ db: app, views }),
    miscOps: new (B('misc-ops').MiscOpsBackend)({ db: app, views, auth }),
    salesLedger: new (B('sales-ledger').SalesLedgerBackend)({ db: app, views }),
    heldPurchases: new (B('held-purchases').HeldPurchasesBackend)({ db: app, views, held }),
    posCheckout: new (B('pos-checkout').PosCheckoutBackend)({ db: app, held }),
    repairs: new (B('repairs').RepairBackend)({ db: app, views, held }),
    licence: require('../src/main/licence').createLicence({ app, dataDir }), hub: null,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch (_e) { parsed = { __raw: text }; }
    return { status: res.status, body: parsed };
  };
  const ids = {}; const sessions = {};
  ids.owner = auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 }).id;
  ids.branchAdmin = auth.createUser({ username: 'b2admin', password: 'b2-12345', role: 'admin', branchId: 2 }).id;
  ids.cashier = auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 }).id;
  sessions.owner = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  sessions.branchAdmin = auth.createSession(ids.branchAdmin).id;
  sessions.cashier = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
  d.prepare("INSERT OR IGNORE INTO warehouses (id,name,type,is_active,branch_id) VALUES (1,'main','devices',1,1),(3,'acc','accessories',1,1)").run();
  d.prepare("INSERT INTO payment_wallets (id,name,type,is_default,is_active,branch_id) VALUES (10,'drawer','cash',1,1,1)").run();
  try {
    return await fn({ dir, dataDir, app, d, ctx, auth, call, ids, sessions });
  } finally {
    try { app.close(); } catch (_e) { /* already closed */ }
    cleanup(dir);
  }
}

test('exec backup routes: permissions, live-file guard, history, audit', async () => {
  await fresh(async ({ dir, dataDir, d, call, sessions }) => {
    const dest = path.join(dir, 'route-backup.temo');
    // Cashier and branch-2 admin cannot export the whole company DB.
    for (const as of [sessions.cashier, sessions.branchAdmin, null]) {
      const denied = await call('create-backup', 'POST', { customPath: dest }, as);
      assert.ok(denied.status >= 400 || denied.body.success === false, `denied: ${JSON.stringify(denied)}`);
      assert.equal(fs.existsSync(dest), false);
    }
    // Owner cannot aim the archive at live DB files or non-.temo names.
    for (const bad of [
      path.join(dataDir, 'db', 'elos.db'),
      path.join(dataDir, 'db', 'elos.meta.db'),
      path.join(dataDir, 'device.json'),
      path.join(dir, 'backup.db'),
    ]) {
      const r = await call('create-backup', 'POST', { customPath: bad }, sessions.owner);
      assert.equal(r.body.success, false, `${bad}: ${JSON.stringify(r.body)}`);
    }
    const ok = await call('create-backup', 'POST', { customPath: dest }, sessions.owner);
    assert.equal(ok.body.success, true, JSON.stringify(ok.body));
    assert.ok(fs.existsSync(dest));
    // Duplicate create to same path fails, original intact.
    const dup = await call('create-backup', 'POST', { customPath: dest }, sessions.owner);
    assert.equal(dup.body.success, false);
    const hist = await call('backup-history', 'GET', null, sessions.owner);
    assert.equal(hist.body.success, true);
    assert.ok(hist.body.history.some((h) => h.file === dest), 'history lists backup');
    assert.ok(d.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='BACKUP_CREATED'").get().n >= 1, 'audit row');
  });
});

test('exec workflows: persisted journey across 25 areas + restart + backup/restore', async () => {
  await fresh(async ({ dir, dataDir, app, d, call, sessions, auth }) => {
    const ok = (r, label) => assert.ok(r.status < 300, `${label}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const S = sessions.owner;

    // 1 login / 2 setup / 3 users
    ok(await call('settings/check-setup', 'GET', null, S), 'setup check');
    const badLogin = await call('login', 'POST', { username: 'owner', password: 'wrong-pass' });
    assert.ok(badLogin.status >= 400 || badLogin.body.success === false, 'wrong login rejected');
    ok(await call('login', 'POST', { username: 'owner', password: 'owner-1234' }), 'login');
    auth.createUser({ username: 'seller1', password: 'seller-1234', role: 'cashier', branchId: 1 });
    ok(await call('users', 'GET', null, S), 'users list');

    // 4 products / 5 categories / 6 inventory
    const acc = await call('accessories', 'POST', {
      name: 'جراب تنفيذي', barcode: 'EXEC-BC-1', purchase_price: 100, sale_price: 250, quantity: 10, warehouse_id: 3,
    }, S);
    ok(acc, 'accessory create');
    const accId = acc.body.id || d.prepare("SELECT id FROM accessories WHERE barcode='EXEC-BC-1'").get().id;
    ok(await call('expense-categories', 'GET', null, S), 'categories');
    d.prepare("INSERT INTO devices (type,model,imei1,purchase_cost,expected_price,status,warehouse_id,branch_id) VALUES ('Apple','iPhone','EXEC-IMEI-1',5000,8000,'in_stock',1,1)").run();
    const deviceId = d.prepare("SELECT id FROM devices WHERE imei1='EXEC-IMEI-1'").get().id;
    ok(await call('inventory', 'GET', null, S), 'inventory');
    ok(await call('devices', 'GET', null, S), 'devices');

    // 7 purchases / 8 suppliers
    const sup = await call('suppliers-add', 'POST', { name: 'مورد تنفيذي', phone: '01000000009' }, S);
    ok(sup, 'supplier create');
    ok(await call('suppliers', 'GET', null, S), 'suppliers list');
    ok(await call('purchases', 'GET', null, S), 'purchases list');

    // 11 customers / 10 drawers (fund) / 9 POS (persisted, duplicate-safe)
    const client = await call('clients-add', 'POST', { name: 'عميل تنفيذي', phone: '01001230009' }, S);
    ok(client, 'client create');
    const clientId = client.body.id || d.prepare("SELECT id FROM clients WHERE phone='01001230009'").get().id;
    ok(await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 100000, wallet_id: 10 }, S), 'drawer fund');
    const posBody = {
      invoice_number: 'EXEC-POS-1', client_id: clientId,
      items: [{ kind: 'accessory', accessory_id: accId, quantity: 2, unit_price: 250, total_price: 500, paid_amount: 500 }],
    };
    const [p1, p2] = await Promise.all([
      call('pos-checkout', 'POST', posBody, S),
      call('pos-checkout', 'POST', posBody, S),
    ]);
    ok(p1, 'pos'); ok(p2, 'pos duplicate');
    assert.equal(d.prepare('SELECT quantity FROM accessories WHERE id=?').get(accId).quantity, 8, 'stock moved once');

    // 12 installments (device sale on plan)
    const inst = await call('installment-create', 'POST', {
      device_id: deviceId, client_id: clientId, months: 2, start_date: '2026-01-01',
      annual_rate: 0, down_payment: 2000, principal: 8000,
    }, S);
    ok(inst, 'installment create');
    assert.equal(d.prepare('SELECT status FROM devices WHERE id=?').get(deviceId).status, 'sold');

    // 13 expenses / 14 employees / 15 partners / 16 maintenance
    ok(await call('expenses-list', 'GET', null, S), 'expenses list');
    const emp = await call('employee-add', 'POST', { name: 'موظف تنفيذي', salary: 6000, hire_date: '2026-01-01' }, S);
    ok(emp, 'employee add');
    ok(await call('employees', 'GET', null, S), 'employees list');
    const partner = await call('partners-add', 'POST', {
      name: 'شريك تنفيذي', investment_amount: 50000, profit_share_all: 50, wallet_type: 'cash',
    }, S);
    ok(partner, 'partner add');
    const repair = await call('repairs', 'POST', {
      customer_name: 'عميل صيانة', customer_phone: '01000000008', device_category: 'هاتف',
      device_model: 'X', issue_description: 'شاشة', package_price: 1000,
      deposit_amount: 300, deposit_wallet_type: 'cash',
    }, S);
    ok(repair, 'repair create');

    // 17 branches / 18 HQ / 19 reports / 20 settings
    ok(await call('branches', 'GET', null, S), 'branches');
    ok(await call('dashboard-kpis', 'GET', null, S), 'hq dashboard');
    ok(await call('reports-pricing-margin', 'GET', null, S), 'reports');
    ok(await call('settings', 'GET', null, S), 'settings get');

    // 21 storefront / 22 LAN / 23 licensing (simulated: no live service)
    ok(await call('store/summary', 'GET', null, S), 'store summary');
    const lan = await call('api/network/current-config', 'GET', null, S);
    assert.ok(lan.status < 500, `lan config ${lan.status}`);
    const licence = await call('license/status', 'GET', null, S);
    assert.ok(licence.status < 500, `licence status ${licence.status}`);

    // 24 returns surface / 25 backup-restore
    ok(await call('sales', 'GET', null, S), 'sales list');
    const backupFile = path.join(dir, 'journey.temo');
    const bk = await call('create-backup', 'POST', { customPath: backupFile }, S);
    assert.equal(bk.body.success, true, JSON.stringify(bk.body));

    // Restart persistence: close + reopen, POS + stock + sale survive.
    app.close();
    const reopened = openApp(dir);
    try {
      assert.equal(
        reopened.app.db.prepare('SELECT quantity FROM accessories WHERE id=?').get(accId).quantity, 8,
        'stock persisted across restart'
      );
      assert.ok(
        reopened.app.db.prepare("SELECT COUNT(*) n FROM accessory_movements WHERE invoice_number='EXEC-POS-1'").get().n >= 1,
        'POS movement persisted across restart'
      );
      assert.equal(reopened.app.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.equal(reopened.app.db.prepare('PRAGMA foreign_key_check').all().length, 0);
    } finally {
      reopened.app.close();
    }

    // Restore the journey backup into the same data dir (boot apply).
    const staged = restore.stageRestore({ archiveFile: backupFile, dataDir, actor: { username: 'owner' } });
    assert.ok(staged.tables > 0);
    const applied = restore.applyPendingRestore({ dataDir });
    assert.equal(applied.applied, true, JSON.stringify(applied));
    const restored = openApp(dir);
    try {
      assert.equal(
        restored.app.db.prepare('SELECT quantity FROM accessories WHERE id=?').get(accId).quantity, 8,
        'restored stock exact'
      );
    } finally {
      restored.app.close();
    }
  });
});
