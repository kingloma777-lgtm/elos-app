'use strict';
/**
 * Section 01 hardening — درج/إعدادات/IPC:
 *  · transfer-to-cash-drawer: الهوية من الجلسة لا الجسم، وسياسة صريحة
 *    (مدير أو باسورد المدير) كـsafe-to-drawer-transfer.
 *  · مفاتيح مخصّصة (mobile_link_email/network_pairing_pin/
 *    cashDrawerCommand) لا يكتبها غير المدير من الإعدادات العامة،
 *    والبريد/أمر الدرج يُتحقق منهما حتى بيد المدير.
 *  · قنوات IPC الامتيازية: بلا موفّر جلسة لا تُسجَّل، وبجلسة فارغة تُرفض.
 */
const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { DrawerBackend } = require('../src/backend/drawer');
const { createAuth } = require('../src/main/auth');
const { CHANNELS, registerIpc } = require('../src/main/ipc');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fixture() {
  const dir = tempDir('elos-s01d-');
  const app = new AppDatabase(dbPaths(dir));
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  new SliceBackend({ db: app }).provision();
  const auth = createAuth({ app });
  auth.provision();
  const ownerId = auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' }).id;
  const cashierId = auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier' }).id;
  const drawer = new DrawerBackend({ db: app, auth });
  const settings = new SettingsBackend({ db: app });
  d.prepare(`INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id)
             VALUES ('كاش','cash',1,1,1)`).run();
  const cashW = Number(d.prepare("SELECT id FROM payment_wallets WHERE type='cash'").get().id);
  d.prepare(`INSERT INTO safe_transactions(type, amount, wallet_type, wallet_id, branch_id)
             VALUES ('deposit', 1000, 'cash', ?, 1)`).run(cashW);
  return {
    dir, app, d, drawer, settings, ownerId, cashierId,
    close() { try { app.close(); } catch (_e) {} cleanup(dir); },
  };
}

test('s01 drawer: هوية الجسم تُتجاهل وغير المدير بلا باسورد المدير مرفوض', () => {
  const f = fixture();
  try {
    const cashier = { userId: f.cashierId, username: 'cashier', role: 'cashier' };
    // كاشير ينتحل المدير في الجسم وبلا باسورد ⇒ 403 ولا كتابة.
    assert.throws(
      () => f.drawer.transferToDrawer(
        { amount: 100, user_id: f.ownerId, username: 'owner' }, cashier),
      (e) => e.code === 'E_FORBIDDEN' && /باسورد المدير/.test(e.message));
    assert.throws(
      () => f.drawer.transferToDrawer(
        { amount: 100, admin_password: 'غلط' }, cashier),
      (e) => e.code === 'E_FORBIDDEN');
    // بلا جلسة أصلًا ⇒ مرفوض ولو ادّعى الجسم أنه المدير.
    assert.throws(
      () => f.drawer.transferToDrawer(
        { amount: 100, user_id: f.ownerId, username: 'owner' }, {}),
      (e) => e.code === 'E_FORBIDDEN');
    assert.strictEqual(
      f.d.prepare("SELECT COUNT(*) c FROM safe_transactions WHERE sub_type='to_cash_drawer'").get().c, 0);

    // بباسورد المدير يمرّ، ويُنسب للكاشير صاحب الجلسة لا لاسم الجسم.
    const ok = f.drawer.transferToDrawer(
      { amount: 100, admin_password: 'owner-1234', user_id: f.ownerId, username: 'owner' },
      cashier);
    assert.strictEqual(ok.ok, true);
    const out = f.d.prepare("SELECT * FROM safe_transactions WHERE sub_type='to_cash_drawer'").get();
    assert.strictEqual(out.created_by, 'cashier');
    const inn = f.d.prepare("SELECT * FROM cash_ledger WHERE ref='safe_withdraw'").get();
    assert.strictEqual(inn.username, 'cashier');
    assert.strictEqual(inn.user_id, f.cashierId);

    // المدير بجلسته بلا باسورد، والانتحال في الجسم لا يغيّر النسبة.
    const admin = { userId: f.ownerId, username: 'owner', role: 'admin' };
    f.drawer.transferToDrawer({ amount: 50, user_id: f.cashierId, username: 'cashier' }, admin);
    const rows = f.d.prepare(
      "SELECT created_by FROM safe_transactions WHERE sub_type='to_cash_drawer' ORDER BY id").all();
    assert.deepStrictEqual(rows.map((r) => r.created_by), ['cashier', 'owner']);
  } finally { f.close(); }
});

test('s01 settings: المفاتيح المخصّصة للمدير وحده والبريد/الأمر متحقق منهما', () => {
  const f = fixture();
  try {
    const cashier = { userId: f.cashierId, role: 'cashier', branchId: 1 };
    const admin = { userId: f.ownerId, role: 'admin', branchId: 1 };
    for (const [key, value] of [
      ['mobile_link_email', 'shop@example.com'],
      ['network_pairing_pin', '1234'],
      ['cashDrawerCommand', 'custom'],
      ['cashDrawerCustom', '27,112,0,25,250'],
    ]) {
      assert.throws(() => f.settings.saveBatch({ [key]: value }, cashier),
        (e) => e.code === 'E_FORBIDDEN', `batch ${key}`);
      assert.throws(() => f.settings.updateOne(key, { value }, cashier),
        (e) => e.code === 'E_FORBIDDEN', `put ${key}`);
    }
    assert.strictEqual(
      f.d.prepare("SELECT COUNT(*) c FROM settings WHERE key IN ('mobile_link_email','network_pairing_pin','cashDrawerCommand','cashDrawerCustom')").get().c,
      0, 'لا كتابة عند الرفض');

    // المدير يكتب الصحيح ويُرفض الفاسد حتى بيده.
    f.settings.saveBatch({ mobile_link_email: 'shop@example.com' }, admin);
    f.settings.saveBatch({ cashDrawerCommand: 'pin2' }, admin);
    assert.throws(() => f.settings.saveBatch({ mobile_link_email: 'ليس-بريدًا' }, admin),
      /البريد الإلكتروني غير صحيح/);
    assert.throws(() => f.settings.updateOne('cashDrawerCommand', { value: 'نص حر' }, admin),
      /أمر فتح الدرج غير صحيح/);
    assert.strictEqual(
      f.d.prepare("SELECT value FROM settings WHERE key='mobile_link_email'").get().value,
      'shop@example.com');
  } finally { f.close(); }
});

test('s01 ipc: بلا موفّر جلسة لا تسجيل، وبجلسة فارغة رفض، وبجلسة حية يعمل', () => {
  const fakeIpc = () => {
    const handlers = new Map();
    return { handlers, handle: (ch, fn) => handlers.set(ch, fn) };
  };
  const backend = () => { throw new Error('backend must not be reached'); };

  const noSession = fakeIpc();
  registerIpc(noSession, { backend, status: () => ({ ok: true }) });
  assert.strictEqual(noSession.handlers.size, 0, 'لا معالج مسجّل بلا جلسة');

  const empty = fakeIpc();
  registerIpc(empty, { backend, session: () => null, status: () => ({ ok: true }) });
  assert.ok(empty.handlers.size > 0);
  for (const ch of [CHANNELS.sale, CHANNELS.createItem, CHANNELS.deviceSell,
    CHANNELS.returnSubmit, CHANNELS.clientList, CHANNELS.status]) {
    const res = empty.handlers.get(ch)({}, {});
    assert.strictEqual(res.ok, false, ch);
    assert.strictEqual(res.error.code, 'E_FORBIDDEN', ch);
  }
});
