'use strict';

/**
 * مزامنة الفروع — branch-sync/status وbranch-sync/now عبر هب تيمو.
 * الزر في الواجهة ينادي POST branch-sync/now ويقرأ result.pushed/applied
 * أو result.error/result.skipped. هنا: مدير فقط، نقل فعلي بين قاعدتي
 * فرعين بمحرك المزامنة، وفشل صريح بلا نجاح مزيف.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SettingsBackend } = require('../src/backend/settings');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const engine = require('../src/sync/engine');
const idBlocks = require('../src/sync/id-blocks');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function openDb(branchId) {
  const dir = tempDir('elos-bsync-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع تاني',0,1)").run();
  d.prepare('INSERT INTO sync_control (id, branch_id, sync_enabled, applying) VALUES (1, ?, 1, 0)').run(branchId);
  idBlocks.seedIdBlocks(d);
  return { dir, app, d };
}

async function fresh(fn, hubImpl) {
  const a = openDb(1);
  const b = openDb(2);
  const settings = new SettingsBackend({ db: a.app });
  const auth = createAuth({ app: a.app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' });
  const hub = hubImpl(a, b);
  const ctx = { app: a.app, settings, auth, hub };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const cashierSid = auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId;
  const call = async (route, method = 'GET', as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => '{}',
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    return await fn({ a, b, call, sid, cashierSid });
  } finally {
    engine.forgetSchemaCaches();
    a.app.close(); b.app.close();
    cleanup(a.dir); cleanup(b.dir);
  }
}

const relayHub = (a, b) => ({
  getStatus: () => ({ lastSync: null, lastError: null, queued: engine.pendingCount(a.d), cursor: 0 }),
  async syncOnce() {
    const pending = engine.collectPending(a.d);
    const r = engine.applyRemote(b.d, pending.changes);
    engine.markSent(a.d, pending.marks);
    return { pushed: pending.changes.length, applied: r.applied + r.deleted, queued: 0, cursor: 1 };
  },
});

test('branch-sync/status يعيد حالة الهب والمعلّق', () => fresh(async ({ call }) => {
  const r = await call('branch-sync/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.configured, true);
  assert.strictEqual(typeof r.body.pending, 'number');
}, relayHub));

test('branch-sync/now ينقل تغيير فرع لفرع آخر فعليًا', () => fresh(async ({ a, b, call }) => {
  a.d.prepare("INSERT INTO devices (id, type, model, condition, status, branch_id) VALUES (1,'Apple','iPhone 15','used','in_stock',1)").run();
  assert.ok(engine.pendingCount(a.d) > 0, 'لا قيود معلّقة قبل المزامنة');
  const r = await call('branch-sync/now', 'POST');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.success, true);
  assert.ok(r.body.result.pushed > 0, 'لم يُدفع شيء');
  const row = b.d.prepare('SELECT model, branch_id FROM devices WHERE id = 1').get();
  assert.ok(row, 'الجهاز لم يصل للفرع الثاني');
  assert.strictEqual(row.model, 'iPhone 15');
  assert.strictEqual(row.branch_id, 1);
}, relayHub));

test('branch-sync/now للمدير فقط', () => fresh(async ({ call, cashierSid }) => {
  const r = await call('branch-sync/now', 'POST', cashierSid);
  assert.strictEqual(r.status, 403);
}, relayHub));

test('branch-sync/now فشل الهب صريح بلا نجاح مزيف', () => fresh(async ({ call }) => {
  const r = await call('branch-sync/now', 'POST');
  assert.strictEqual(r.body.success, false);
  assert.match(r.body.result.error, /ترخيص/);
}, () => ({
  getStatus: () => ({ lastSync: null, lastError: 'no licence', queued: 0, cursor: 0 }),
  async syncOnce() { throw new Error('لا ترخيص بعد: فعّل أو ابدأ تجربة قبل المزامنة'); },
})));
