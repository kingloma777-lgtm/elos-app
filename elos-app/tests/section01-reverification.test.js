'use strict';
/**
 * Section 01 REOPENED — إعادة تحقق: سباق إلغاء الجلسة، تقنيع مفاتيح
 * الجلسات، والصلاحيات المخصّصة لكل مستخدم (كانت 409 والواجهة تبتلعها).
 */
const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { MiscOpsBackend } = require('../src/backend/misc-ops');
const { EmployeeBackend } = require('../src/backend/employees');
const { DrawerBackend } = require('../src/backend/drawer');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fixture() {
  const dir = tempDir('elos-s01r-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1),(2,'BR2','فرع2',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  const ctx = {
    app, slice, settings, views, auth,
    miscOps: new MiscOpsBackend({ db: app, views, auth }),
    employees: new EmployeeBackend({ db: app, views }),
    drawer: new DrawerBackend({ db: app, auth }),
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const call = async (route, method = 'GET', body = null, as = null) => {
    const res = await handle({
      url: `elos-db://${route}`, method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const ids = {
    owner: auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 0 }).id,
    branchAdmin: auth.createUser({ username: 'branchadmin', password: 'branch-1234', role: 'admin', branchId: 2 }).id,
    cashier: auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 2 }).id,
  };
  const sessions = {
    owner: auth.login({ username: 'owner', password: 'owner-1234' }).sessionId,
    branchAdmin: auth.createSession(ids.branchAdmin).id,
    cashier: auth.createSession(ids.cashier).id,
  };
  return {
    dir, app, d, auth, handle, call, ids, sessions,
    close() { try { app.close(); } catch (_e) {} cleanup(dir); },
  };
}

test('s01r: إلغاء الجلسة أثناء وصول الجسم يمنع العملية الحسّاسة', async () => {
  const f = fixture();
  try {
    let push;
    const stream = new ReadableStream({
      start(controller) { push = (chunk) => controller.enqueue(chunk); push.close = () => controller.close(); },
    });
    const req = new Request(`elos-db://users/${f.ids.cashier}`, {
      method: 'PUT',
      headers: { 'x-session-id': f.sessions.owner, 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    });
    const pending = f.handle(req);
    // الجسم لم يكتمل بعد؛ الجلسة تُلغى الآن ثم يصل باقي الجسم
    await new Promise((r) => setTimeout(r, 30));
    f.auth.destroySession(f.sessions.owner);
    push(new TextEncoder().encode(JSON.stringify({ display_name: 'مخترق' })));
    push.close();
    const res = await pending;
    assert.strictEqual(res.status, 401, 'جلسة ملغاة لا تنفّذ');
    assert.notStrictEqual(f.auth.userById(f.ids.cashier).full_name, 'مخترق', 'لا كتابة');
  } finally { f.close(); }
});

test('s01r: قائمة الجلسات لا تعرض bearer كاملًا والإنهاء بالبصمة يعمل', async () => {
  const f = fixture();
  try {
    const list = await f.call('sessions', 'GET', null, f.sessions.owner);
    assert.strictEqual(list.status, 200, JSON.stringify(list.body));
    const raw = JSON.stringify(list.body);
    assert.ok(!raw.includes(f.sessions.cashier), 'لا معرّف خام للكاشير');
    assert.ok(!raw.includes(f.sessions.owner), 'لا معرّف خام للمالك');
    const cashierRow = list.body.sessions.find((x) => x.username === 'cashier');
    assert.ok(cashierRow && cashierRow.sessionKey !== f.sessions.cashier);
    const term = await f.call('session-terminate', 'POST',
      { session_key: cashierRow.sessionKey }, f.sessions.owner);
    assert.strictEqual(term.status, 200, JSON.stringify(term.body));
    assert.strictEqual(term.body.killed, 1);
    assert.strictEqual(f.auth.session(f.sessions.cashier), null, 'الجلسة انتهت فعلًا');
    // البصمة نفسها لا تصلح bearer للدخول
    const reuse = await f.call('sessions', 'GET', null, cashierRow.sessionKey);
    assert.strictEqual(reuse.status, 401);
  } finally { f.close(); }
});

test('s01r: صلاحيات مخصّصة تُحفظ وتُفرض وتُرجع للقالب', async () => {
  const f = fixture();
  try {
    const before = await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.owner);
    assert.strictEqual(before.body.isCustom, false);
    const custom = JSON.parse(JSON.stringify(before.body.permissions));
    custom.pages = [...new Set([...custom.pages, 'reports.html'])];
    custom.resources.reports = { read: true, write: false, delete: false };
    custom.capabilities.canViewReports = true;
    const put = await f.call(`users/${f.ids.cashier}/permissions`, 'PUT',
      { permissions: custom }, f.sessions.owner);
    assert.strictEqual(put.status, 200, JSON.stringify(put.body));
    assert.strictEqual(put.body.isCustom, true);
    const after = await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.owner);
    assert.strictEqual(after.body.isCustom, true);
    assert.ok(after.body.permissions.pages.includes('reports.html'));
    // تُفرض على جلسة قائمة: الكاشير صار يقرأ التقارير
    const reports = await f.call('reports', 'GET', null, f.sessions.cashier);
    assert.notStrictEqual(reports.status, 403, `تقارير بعد المنح: ${reports.status}`);
    const del = await f.call(`users/${f.ids.cashier}/permissions`, 'DELETE', null, f.sessions.owner);
    assert.strictEqual(del.status, 200, JSON.stringify(del.body));
    const reset = await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.owner);
    assert.strictEqual(reset.body.isCustom, false);
  } finally { f.close(); }
});

test('s01r: صلاحيات مخصّصة لا تصعّد — لا نجمة ولا مجهول ولا إدارة بيد مدير فرع', async () => {
  const f = fixture();
  try {
    const base = (await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.owner)).body.permissions;
    const star = JSON.parse(JSON.stringify(base));
    star.resources['*'] = { read: true, write: true, delete: true };
    assert.strictEqual((await f.call(`users/${f.ids.cashier}/permissions`, 'PUT',
      { permissions: star }, f.sessions.owner)).status, 400, 'لا نجمة');
    const unknown = JSON.parse(JSON.stringify(base));
    unknown.resources.nope = { read: true, write: false, delete: false };
    assert.strictEqual((await f.call(`users/${f.ids.cashier}/permissions`, 'PUT',
      { permissions: unknown }, f.sessions.owner)).status, 400, 'لا مورد مجهول');
    const escalate = JSON.parse(JSON.stringify(base));
    escalate.resources.users = { read: true, write: true, delete: true };
    escalate.capabilities.canManageUsers = true;
    assert.strictEqual((await f.call(`users/${f.ids.cashier}/permissions`, 'PUT',
      { permissions: escalate }, f.sessions.branchAdmin)).status, 403,
    'مدير فرع لا يمنح إدارة مستخدمين');
    // ولا شيء كُتب من المحاولات الفاشلة
    const after = await f.call(`users/${f.ids.cashier}/permissions`, 'GET', null, f.sessions.owner);
    assert.strictEqual(after.body.isCustom, false, 'لا كتابة جزئية');
    // مدير فرع يمنح صلاحية عادية لموظف فرعه — مسموح
    const normal = JSON.parse(JSON.stringify(base));
    normal.resources.reports = { read: true, write: false, delete: false };
    assert.strictEqual((await f.call(`users/${f.ids.cashier}/permissions`, 'PUT',
      { permissions: normal }, f.sessions.branchAdmin)).status, 200);
  } finally { f.close(); }
});
