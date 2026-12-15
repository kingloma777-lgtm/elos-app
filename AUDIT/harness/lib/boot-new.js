'use strict';
/**
 * Adapter: the REBUILT system (D:/temo/elos-app), booted outside Electron on a
 * throwaway copy of its database. Same `call()` surface as the reference
 * adapter so a single scenario script can drive both.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = 'D:/temo/elos-app';

function boot({ seed = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-new-'));
  const dbPath = path.join(dir, 'elos.db');
  const metaPath = path.join(dir, 'elos.meta.db');

  const { AppDatabase } = require(path.join(APP, 'src/db'));
  const { SliceBackend } = require(path.join(APP, 'src/backend/slice'));
  const { ReturnBackend } = require(path.join(APP, 'src/backend/returns'));
  const { DeviceBackend } = require(path.join(APP, 'src/backend/devices'));
  const { ClientBackend } = require(path.join(APP, 'src/backend/clients'));
  const { InventoryBackend } = require(path.join(APP, 'src/backend/inventory'));
  const { RepairBackend } = require(path.join(APP, 'src/backend/repairs'));
  const { InstallmentBackend } = require(path.join(APP, 'src/backend/installments'));
  const { ExpensesBackend } = require(path.join(APP, 'src/backend/expenses'));
  const { PurchasesBackend } = require(path.join(APP, 'src/backend/purchases'));
  const { TransfersBackend } = require(path.join(APP, 'src/backend/transfers'));
  const { SalesOpsBackend } = require(path.join(APP, 'src/backend/sales-ops'));
  const { ReportsOpsBackend } = require(path.join(APP, 'src/backend/reports-ops'));
  const { MiscOpsBackend } = require(path.join(APP, 'src/backend/misc-ops'));
  const { SalesLedgerBackend } = require(path.join(APP, 'src/backend/sales-ledger'));
  const { HeldInvoicesBackend } = require(path.join(APP, 'src/backend/held-invoices'));
  const { HeldPurchasesBackend } = require(path.join(APP, 'src/backend/held-purchases'));
  const { PosCheckoutBackend } = require(path.join(APP, 'src/backend/pos-checkout'));
  const { SafeReportBackend } = require(path.join(APP, 'src/backend/safe-report'));
  const { ShiftCloseBackend } = require(path.join(APP, 'src/backend/shift-close'));
  const { createViews } = require(path.join(APP, 'src/main/db-views'));
  const { createAuth, hashPassword } = require(path.join(APP, 'src/main/auth'));
  const { createElosDb } = require(path.join(APP, 'src/main/elos-db'));

  const appDb = new AppDatabase({ dbPath, metaPath });
  appDb.open();

  const ctx = {};
  ctx.app = appDb;
  ctx.slice = new SliceBackend({ db: appDb });
  ctx.slice.provision();
  ctx.returns = new ReturnBackend({ db: appDb });
  ctx.devices = new DeviceBackend({ db: appDb });
  ctx.clients = new ClientBackend({ db: appDb });
  ctx.inventory = new InventoryBackend({ db: appDb });
  ctx.views = createViews({ app: appDb });
  ctx.installments = new InstallmentBackend({ db: appDb, views: ctx.views });
  ctx.expenses = new ExpensesBackend({ db: appDb, views: ctx.views });
  ctx.purchases = new PurchasesBackend({ db: appDb, views: ctx.views });
  ctx.transfers = new TransfersBackend({ db: appDb, views: ctx.views });
  ctx.salesOps = new SalesOpsBackend({ db: appDb, views: ctx.views });
  ctx.reportsOps = new ReportsOpsBackend({ db: appDb, views: ctx.views });
  ctx.auth = createAuth({ app: appDb });
  ctx.auth.provision();
  ctx.miscOps = new MiscOpsBackend({ db: appDb, views: ctx.views, auth: ctx.auth });
  ctx.salesLedger = new SalesLedgerBackend({ db: appDb, views: ctx.views });
  ctx.held = new HeldInvoicesBackend({ db: appDb, views: ctx.views });
  ctx.repairs = new RepairBackend({ db: appDb, views: ctx.views, held: ctx.held });
  ctx.heldPurchases = new HeldPurchasesBackend({ db: appDb, views: ctx.views, held: ctx.held });
  ctx.posCheckout = new PosCheckoutBackend({ db: appDb, held: ctx.held });
  ctx.safeReport = new SafeReportBackend({ db: appDb, views: ctx.views });
  ctx.shiftClose = new ShiftCloseBackend({ db: appDb, safeReport: ctx.safeReport });
  ctx.licence = null;

  const handler = createElosDb({ backend: () => ctx, counter: () => {} });

  let sessionId = null;
  const api = {
    name: 'rebuilt',
    dir,
    dbPath,
    ctx,
    handler,
    async call(route, { method = 'GET', body, session = sessionId } = {}) {
      const init = { method, headers: {} };
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      if (session) init.headers['x-session-id'] = session;
      const res = await handler(new Request(`elos-db://${route}`, init));
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { __raw: text }; }
      return { status: res.status, json, text };
    },
    /** create an admin user with a known password, then log in through the real route */
    async loginAsAdmin(password = 'AuditPass123!') {
      // The rebuilt system replaced `users` with auth_roles/auth_users/auth_sessions.
      // Use its own createUser so the row is shaped exactly as it expects.
      const existing = appDb.db.prepare('SELECT id FROM auth_users WHERE UPPER(username) = ?').get('AUDITOR');
      if (existing) {
        const { hash, salt } = hashPassword(password);
        appDb.db.prepare('UPDATE auth_users SET password_hash = ?, password_salt = ?, is_active = 1 WHERE id = ?')
          .run(hash, salt, existing.id);
      } else {
        ctx.auth.createUser({ username: 'AUDITOR', password, fullName: 'Auditor', role: 'admin' });
      }
      const out = await api.call('login', { method: 'POST', body: { username: 'AUDITOR', password } });
      if (out.status === 200 && out.json && out.json.sessionId) sessionId = out.json.sessionId;
      return out;
    },
    raw(sql, params = []) { return appDb.db.prepare(sql).all(...params); },
    close() { try { appDb.close(); } catch (_e) {} },
  };
  return api;
}

module.exports = { boot };
