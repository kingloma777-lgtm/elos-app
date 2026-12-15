'use strict';

/**
 * 💸 السلف القائمة — `db.js:18537`.
 *
 * السلفة صفّ `deposit` بالنوع الفرعي `loan_received`، وسدادها `withdrawal`
 * بالنوع الفرعي `loan_payment` ومرجع `loan`. ما تحرسه هذه المجموعة:
 *   · **المسدَّد يخرج من القائمة** — سلفة سُدِّدت ليست دَينًا.
 *   · **السداد الجزئي يُخصم** — `outstanding = amount - paid`.
 *   · **المحذوف ناعمًا لا يظهر** لا في السلفة ولا في السداد.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-loan-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = { app, slice, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;

  const call = async (route, method = 'GET', body = null, as = sid) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map(as ? [['x-session-id', as]] : []),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    return await fn({ app, d, call });
  } finally {
    app.close();
    cleanup(dir);
  }
}

const loan = (d, id, amount, extra = {}) => d.prepare(`
  INSERT INTO safe_transactions (id, type, sub_type, amount, description, branch_id, deleted_at)
  VALUES (?, 'deposit', 'loan_received', ?, ?, 1, ?)
`).run(id, amount, extra.description || 'سلفة', extra.deletedAt || null);

const repay = (d, id, loanId, amount, extra = {}) => d.prepare(`
  INSERT INTO safe_transactions (id, type, sub_type, amount, reference_type, reference_id, branch_id, deleted_at)
  VALUES (?, 'withdrawal', 'loan_payment', ?, 'loan', ?, 1, ?)
`).run(id, amount, loanId, extra.deletedAt || null);

test('t-LOAN-1: السلفة القائمة = المبلغ ناقص المسدَّد، والمسدَّد كاملًا يخرج', async () => {
  await fresh(async ({ d, call }) => {
    loan(d, 1, 1000);
    loan(d, 2, 500);
    repay(d, 10, 2, 500);   // سداد كامل للسلفة ٢

    const res = await call('loans-outstanding');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1, JSON.stringify(res.body));
    assert.strictEqual(res.body[0].id, 1);
    assert.strictEqual(Number(res.body[0].amount), 1000);
    assert.strictEqual(Number(res.body[0].paid), 0);
    assert.strictEqual(res.body[0].outstanding, 1000);
  });
});

test('t-LOAN-2: السداد الجزئي يُخصم، والمحذوف ناعمًا لا يظهر', async () => {
  await fresh(async ({ d, call }) => {
    loan(d, 1, 1000);
    repay(d, 10, 1, 300);
    loan(d, 2, 800, { deletedAt: "datetime('now','localtime')" }); // ملاحظة: نصّ لا يُنفَّذ
    repay(d, 11, 1, 200, { deletedAt: "datetime('now','localtime')" });

    // نضبط الحذف الناعم بقيم فعلية (الوسيط نصّ لا تعبير SQL).
    d.prepare("UPDATE safe_transactions SET deleted_at = datetime('now','localtime') WHERE id = 2").run();
    d.prepare("UPDATE safe_transactions SET deleted_at = datetime('now','localtime') WHERE id = 11").run();

    const res = await call('loans-outstanding');
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.length, 1);
    const row = res.body[0];
    assert.strictEqual(row.id, 1);
    assert.strictEqual(Number(row.paid), 300, 'السداد المحذوف ناعمًا لا يُحسب');
    assert.strictEqual(row.outstanding, 700);

    // والقائمة مرتبة بالأقدم أولًا.
    loan(d, 3, 400);
    const sorted = await call('loans-outstanding');
    assert.deepStrictEqual(sorted.body.map((r) => r.id), [1, 3]);
  });
});
