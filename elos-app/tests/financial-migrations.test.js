'use strict';

/**
 * Workstream C (production gates 02): financial precision + numbered
 * migrations. Synthetic isolated DBs only.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { AppDatabase, runMigrations, pendingMigrations, MIGRATIONS } = require('../src/db');
const { roundMoney, addMoney, subMoney, sumMoney, mulMoneyQty, toMinor } = require('../src/backend/money');
const { SCHEMA, tempDir, dbPaths, cleanup } = require('./helpers');

function openApp(dir) {
  return new AppDatabase({ ...dbPaths(dir), schemaPath: SCHEMA }).open();
}

/** Rewind a migrated DB to the pre-migration v1 state, as an old install. */
function rewindToV1(app) {
  app.db.exec('DROP TABLE IF EXISTS schema_migrations');
  for (const idx of [
    'ux_accessories_branch_barcode_active', 'ux_installment_payments_plan_number',
    'ux_held_invoice_items_line', 'ux_purchase_order_items_line',
  ]) app.db.exec(`DROP INDEX IF EXISTS ${idx}`);
  app.db.pragma('user_version = 1');
}

test('money: exact decimal rounding, half away from zero (JS/SQLite halves agree)', () => {
  // SQLite ROUND(1.005,2)=1.00 and ROUND(2.675,2)=2.67; old JS gave
  // 10.075->10.07 and -1.005->-1.00. Decimal-exact: all halves up in magnitude.
  assert.equal(roundMoney(1.005, 2), 1.01);
  assert.equal(roundMoney(2.675, 2), 2.68);
  assert.equal(roundMoney(10.075, 2), 10.08);
  assert.equal(roundMoney(-1.005, 2), -1.01);
  assert.equal(roundMoney(0.125, 2), 0.13);
  assert.equal(roundMoney(0.1 + 0.2, 2), 0.3);
  assert.equal(roundMoney(12.1245, 3), 12.125); // KWD 3dp
  assert.equal(roundMoney(12.125, 3), 12.125);
  assert.equal(roundMoney(9999999.995, 2), 10000000);
  assert.equal(roundMoney(0.0049, 2), 0);
  assert.equal(roundMoney(0.005, 2), 0.01);
});

test('money: minor-unit arithmetic has no drift at volume', () => {
  assert.equal(sumMoney(Array(100000).fill(0.01), 2), 1000);
  assert.equal(addMoney(0.1, 0.2, 2), 0.3);
  assert.equal(subMoney(1, 0.99, 2), 0.01);
  assert.equal(mulMoneyQty(19.99, 3, 2), 59.97);
  assert.equal(mulMoneyQty(0.01, 100000, 2), 1000);
  assert.equal(toMinor('1234.565', 2), 123457n);
  assert.throws(() => roundMoney(1), TypeError); // dp still mandatory
});

test('migrations: fresh DB applies v2 once, reopen is a no-op', () => {
  const dir = tempDir('elos-finmig-');
  try {
    let app = openApp(dir);
    assert.deepEqual(app.migrationsApplied, [2]);
    assert.equal(app.migrationBackup, null); // fresh: nothing to protect
    assert.equal(app.db.pragma('user_version', { simple: true }), 2);
    const ledger = app.db.prepare('SELECT version, name, applied_at FROM schema_migrations').all();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].version, 2);
    app.close();

    app = openApp(dir);
    assert.deepEqual(app.migrationsApplied, []);
    assert.equal(app.migrationBackup, null);
    const again = app.db.prepare('SELECT applied_at FROM schema_migrations WHERE version = 2').get();
    assert.equal(again.applied_at, ledger[0].applied_at);
    app.close();
  } finally { cleanup(dir); }
});

test('migrations: v1 upgrade snaps float noise, preserves amounts, protective copy kept', () => {
  const dir = tempDir('elos-finmig-');
  try {
    let app = openApp(dir);
    rewindToV1(app);
    app.db.prepare("INSERT INTO suppliers (name, balance, branch_id) VALUES ('s1', ?, 1)").run(0.30000000000000004);
    app.db.prepare("INSERT INTO clients (name, balance, branch_id) VALUES ('c1', ?, 1)").run(999.999999999);
    app.db.prepare("INSERT INTO devices (type, model, purchase_cost, branch_id) VALUES ('phone', 'm', ?, 1)").run(1234.567891); // legit >2dp cost: untouched
    app.close();

    app = openApp(dir);
    assert.deepEqual(app.migrationsApplied, [2]);
    assert.ok(app.migrationBackup && fs.existsSync(app.migrationBackup), 'protective copy exists');
    assert.equal(app.db.prepare("SELECT balance FROM suppliers WHERE name='s1'").get().balance, 0.3);
    assert.equal(app.db.prepare("SELECT balance FROM clients WHERE name='c1'").get().balance, 1000);
    assert.equal(app.db.prepare("SELECT purchase_cost FROM devices WHERE model='m'").get().purchase_cost, 1234.567891);
    const detail = JSON.parse(app.db.prepare('SELECT detail FROM schema_migrations WHERE version=2').get().detail);
    assert.ok(detail.snappedRows >= 2);
    app.close();

    // The protective copy is the pre-migration DB: v1, noisy value intact.
    const { openDb } = require('../src/db/connection');
    const bak = openDb(path.join(dir, path.basename(app.migrationBackup)), { readonly: true });
    assert.equal(bak.pragma('user_version', { simple: true }), 1);
    assert.equal(bak.prepare("SELECT balance FROM suppliers WHERE name='s1'").get().balance, 0.30000000000000004);
    bak.close();
  } finally { cleanup(dir); }
});

test('migrations: unique indexes enforced, branch-scoped, empty barcode exempt', () => {
  const dir = tempDir('elos-finmig-');
  try {
    const app = openApp(dir);
    const ins = app.db.prepare(
      "INSERT INTO accessories (name, barcode, quantity, is_active, branch_id) VALUES (?, ?, 1, 1, ?)"
    );
    ins.run('a', 'BC1', 1);
    assert.throws(() => ins.run('b', 'BC1', 1), /UNIQUE/);
    ins.run('c', 'BC1', 2); // other branch: allowed (isolation)
    ins.run('d', '', 1);
    ins.run('e', '', 1); // empty barcode: exempt
    app.db.prepare("INSERT INTO installment_plans (client_id, total_amount, remaining_amount, installments_count, installment_amount, start_date, branch_id) VALUES (1, 100, 100, 2, 50, '2026-01-01', 1)").run();
    const plan = app.db.prepare('SELECT id FROM installment_plans').get().id;
    const pay = app.db.prepare(
      'INSERT INTO installment_payments (plan_id, installment_number, due_date, amount, branch_id) VALUES (?, ?, \'2026-02-01\', 50, 1)'
    );
    pay.run(plan, 1);
    assert.throws(() => pay.run(plan, 1), /UNIQUE/);
    pay.run(plan, 2);
    app.close();
  } finally { cleanup(dir); }
});

test('migrations: legacy duplicates skip that index (recorded), never delete rows', () => {
  const dir = tempDir('elos-finmig-');
  try {
    let app = openApp(dir);
    rewindToV1(app);
    const ins = app.db.prepare(
      "INSERT INTO accessories (name, barcode, quantity, is_active, branch_id) VALUES (?, 'DUP', 1, 1, 1)"
    );
    ins.run('a'); ins.run('b');
    app.close();

    app = openApp(dir); // must not fail boot
    assert.deepEqual(app.migrationsApplied, [2]);
    assert.equal(app.db.prepare("SELECT COUNT(*) c FROM accessories WHERE barcode='DUP'").get().c, 2);
    const detail = JSON.parse(app.db.prepare('SELECT detail FROM schema_migrations WHERE version=2').get().detail);
    assert.ok(detail.indexesSkipped.some(
      (s) => s.index === 'ux_accessories_branch_barcode_active' && s.reason === 'existing-duplicates'
    ));
    assert.ok(detail.indexesCreated.includes('ux_installment_payments_plan_number'));
    app.close();
  } finally { cleanup(dir); }
});

test('migrations: failure rolls back fully; retry succeeds; checksum/downgrade refused', () => {
  const dir = tempDir('elos-finmig-');
  try {
    const app = openApp(dir);
    const failing = [...MIGRATIONS, {
      version: 3, name: 'boom',
      up(db) {
        db.exec('CREATE TABLE mig_probe (x INTEGER)');
        db.exec('INSERT INTO mig_probe VALUES (1)');
        throw new Error('synthetic failure');
      },
    }];
    assert.throws(() => runMigrations(app.db, { migrations: failing }), /فشل الترحيل #3/);
    // Rolled back: no table, no ledger row, version unchanged.
    assert.equal(app.db.prepare("SELECT 1 FROM sqlite_master WHERE name='mig_probe'").get(), undefined);
    assert.equal(app.db.prepare('SELECT COUNT(*) c FROM schema_migrations WHERE version=3').get().c, 0);
    assert.equal(app.db.pragma('user_version', { simple: true }), 2);

    const fixed = [...MIGRATIONS, {
      version: 3, name: 'probe', up(db) { db.exec('CREATE TABLE mig_probe (x INTEGER)'); return {}; },
    }];
    assert.deepEqual(runMigrations(app.db, { migrations: fixed }).applied, [3]);
    assert.equal(app.db.pragma('user_version', { simple: true }), 3);
    // Edited history: same version, different body -> checksum refusal.
    const edited = [...MIGRATIONS, { version: 3, name: 'probe', up(db) { db.exec('SELECT 1'); } }];
    assert.throws(() => pendingMigrations(app.db, edited), /checksum/);
    // Downgrade: this build (knows v2) opening a v3 DB -> refusal.
    assert.throws(() => pendingMigrations(app.db), /أحدث|غير معروف/);
    app.close();
  } finally { cleanup(dir); }
});

test('migrations: protective-copy failure aborts before applying anything', () => {
  const dir = tempDir('elos-finmig-');
  try {
    const app = openApp(dir);
    rewindToV1(app);
    assert.throws(
      () => runMigrations(app.db, { beforeFirst: () => { throw new Error('disk full (synthetic)'); } }),
      /disk full/
    );
    assert.equal(app.db.pragma('user_version', { simple: true }), 1);
    assert.equal(app.db.prepare("SELECT 1 FROM sqlite_master WHERE name='schema_migrations'").get(), undefined);
    // And a clean retry still applies.
    assert.deepEqual(runMigrations(app.db).applied, [2]);
    app.close();
  } finally { cleanup(dir); }
});
