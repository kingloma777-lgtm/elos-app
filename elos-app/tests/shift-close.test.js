'use strict';

/**
 * 🧾 تقفيل الشفت الكبير — `POST shift-close` (db.js:20004-21200):
 *   · الحراس: درج فارغ / لا توجد حركات جديدة منذ آخر تقفيل / التقفيلة المكررة
 *   · التقفيلة الكاملة من دفتر الدرج: مبيعات الأجهزة/الإكسسوار/قطع الغيار صافيًا
 *     + العاكسات (تعديل فاتورة) + العمولات + تحصيلات العملاء + التحويلات الداخلية
 *     + تحويلات الأموال + فائض سحب الخزنة (توزيع نسبي) + مصروف مشتريات POS
 *     + الإيداعات/السحوبات (المفصلة والاحتياطية مع استثناء «ربح صافي»)
 *     + فرق الكاش (زيادة/عجز)
 *   · الختم: `cash_ledger.shift_id` + إغلاق `user_shifts` + `shift_closings`
 *   · حارس الرصيد السالب: وضع الدفعة (منع = تراجع كامل / تحذير = حدث سالب)
 *   · الاحتياطي العكسي (قاعدة بلا دفتر درج) + مسار بلا جلسة + عزل الفرع
 *   · البوابة: الصلاحيات (cash_ledger كتابة) و404 لغير POST
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SafeReportBackend } = require('../src/backend/safe-report');
const { ShiftCloseBackend, ShiftCloseError, BLOCK_MESSAGE } = require('../src/backend/shift-close');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function fresh(opts = {}) {
  const dir = tempDir('elos-shift-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1, 'HQ', 'الرئيسية', 1, 1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2, 'BR2', 'فرع تاني', 0, 1)").run();
  d.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (1, 'owner', 'x', 'admin')").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin', branchId: 1 });
  auth.createUser({ username: 'cashier', password: 'cashier-1234', role: 'cashier', branchId: 1 });
  // دور يقرأ دفتر الدرج فقط (بلا كتابة) — البوابة ترفض POST بشكل {error}
  d.prepare('INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)')
    .run('ledgerro', JSON.stringify({ homePage: 'index.html', pages: ['index.html'], resources: { cash_ledger: { read: true, write: false } }, capabilities: {} }));
  auth.createUser({ username: 'ledgerro', password: 'pass-1234', role: 'ledgerro', branchId: 1 });

  // محافظ: 10 كاش افتراضية، 12 محفظة إلكترونية افتراضية، 13 بنك افتراضي، 14 كاش فرع 2
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (10, 'الدرج الرئيسي', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (12, 'فودافون كاش', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (13, 'حساب بنكي', 'bank', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (id, name, type, is_default, is_active, branch_id) VALUES (14, 'درج فرع 2', 'cash', 1, 1, 2)").run();

  d.prepare("INSERT OR IGNORE INTO warehouses (id, name, type, is_active, branch_id) VALUES (1, 'مخزن الأجهزة', 'devices', 1, 1)").run();

  if (!opts.noOpeningSafe) {
    // رصيد الخزنة الافتتاحي (كاش) — 100,000
    d.prepare(`INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, wallet_id, branch_id)
      VALUES ('deposit', 100000, 'رصيد افتتاحي', 'رصيد اختباري', 'cash', 'cash', 10, 1)`).run();
  }

  const safeReport = new SafeReportBackend({ db: app, views });
  const shiftClose = new ShiftCloseBackend({ db: app, safeReport });
  const ctx = { app, slice, views, auth, safeReport, shiftClose };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sids = {
    owner: auth.login({ username: 'owner', password: 'owner-1234' }).sessionId,
    cashier: auth.login({ username: 'cashier', password: 'cashier-1234' }).sessionId,
    ledgerro: auth.login({ username: 'ledgerro', password: 'pass-1234' }).sessionId,
  };

  const call = async (route, method = 'POST', body = null, as = sids.owner) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', as]]),
    });
    return { status: res.status, body: await res.json() };
  };

  /** صف دفتر درج مع خيارات الحقول */
  const ledger = (o) => {
    const row = Object.assign({
      kind: 'in', amount: 0, ref: 'sale', note: null, category: null,
      wallet_type: 'cash', wallet_id: 10, user_id: 1, username: 'owner',
      branch_id: 1, created_at: '2026-06-01 10:00:00',
    }, o);
    const info = d.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, category, wallet_type, wallet_id, user_id, username, branch_id, created_at)
      VALUES (@kind, @amount, @ref, @note, @category, @wallet_type, @wallet_id, @user_id, @username, @branch_id, @created_at)`).run(row);
    return info.lastInsertRowid;
  };

  const safeRows = (refId = null) => {
    if (refId === null) {
      return d.prepare(`SELECT type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by
        FROM safe_transactions WHERE reference_type = 'shift_closing' ORDER BY id`).all();
    }
    return d.prepare(`SELECT type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by
      FROM safe_transactions WHERE reference_type = 'shift_closing' AND reference_id = ? ORDER BY id`).all(refId);
  };

  return { dir, app, db: d, auth, safeReport, shiftClose, ctx, call, sids, ledger, safeRows, close: () => { app.close(); cleanup(dir); } };
}

async function run(fn, opts) {
  const f = fresh(opts);
  try { await fn(f); } finally { f.close(); }
}

const count = (f, sql, ...p) => Number(f.db.prepare(sql).get(...p).n || 0);

test('s01 البوابة: صلاحية cash_ledger كتابة · 404 لغير POST · الحراس (درج فارغ)', async () => {
  await run(async (f) => {
    // دور بلا كتابة على دفتر الدرج → 403 من البوابة (شكل {error} بلا error_code)
    const r403 = await f.call('shift-close', 'POST', {}, f.sids.ledgerro);
    assert.strictEqual(r403.status, 403);
    assert.ok(r403.body.error);
    assert.strictEqual(r403.body.error_code, undefined);

    // GET shift-close: فعل خاطئ على عائلة منفّذة → 404 Route not found
    // (4.3.1 parity, batch12 — لا 501 NOT_IMPLEMENTED)
    const r404 = await f.call('shift-close', 'GET', null, f.sids.owner);
    assert.strictEqual(r404.status, 404);
    assert.deepStrictEqual(r404.body, { error: 'Route not found: shift-close' });

    // قاعدة بلا دفتر درج وبلا أرقام → 400 «الدرج فارغ»
    const r400 = await f.call('shift-close', 'POST', {});
    assert.strictEqual(r400.status, 400);
    assert.deepStrictEqual(r400.body, { error: 'لا توجد حركات لتقفيلها - الدرج فارغ' });
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM shift_closings'), 0);
    assert.strictEqual(f.safeRows().length, 0);

    // بعد وجود صف في دفتر الدرج: نفس الجسم الفارغ → ما زال «الدرج فارغ»
    f.ledger({ kind: 'in', amount: 500, ref: 'sale', wallet_id: 10 });
    const r400b = await f.call('shift-close', 'POST', {});
    assert.strictEqual(r400b.status, 400);
    assert.deepStrictEqual(r400b.body, { error: 'لا توجد حركات لتقفيلها - الدرج فارغ' });
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM shift_closings'), 0);

    // الكاشير يملك cash_ledger كتابة → يمرّ من البوابة (لا 403)، ونافذته هو فاضية
    // (الصف اللي فوق للمستخدم owner) → حارس «لا توجد حركات جديدة»
    const rCashier = await f.call('shift-close', 'POST', {}, f.sids.cashier);
    assert.strictEqual(rCashier.status, 400);
    assert.deepStrictEqual(rCashier.body, { error: 'لا توجد حركات جديدة لتقفيلها منذ آخر تقفيل' });
  });
});

test('s02 التقفيلة الكاملة: كل بنود دفتر الدرج + الختم + user_shifts + فرق الكاش + مصروف POS', async () => {
  await run(async (f) => {
    const d = f.db;
    // صفوف دفتر الدرج للمستخدم 1 / الفرع 1
    f.ledger({ kind: 'in', amount: 10000, ref: 'sale', wallet_type: 'cash', wallet_id: 10 });                       // مبيعات أجهزة كاش
    f.ledger({ kind: 'out', amount: 1000, ref: 'return', wallet_type: 'cash', wallet_id: 10 });                      // مرتجع جهاز كاش
    f.ledger({ kind: 'in', amount: 5000, ref: 'sale', wallet_type: 'mobile_wallet', wallet_id: 12 });                // مبيعات أجهزة محفظة
    f.ledger({ kind: 'in', amount: 2000, ref: 'accessory_sale_1', wallet_type: 'cash', wallet_id: 10 });             // إكسسوار
    f.ledger({ kind: 'out', amount: 500, ref: 'accessory_return', wallet_type: 'cash', wallet_id: 10 });             // مرتجع إكسسوار
    f.ledger({ kind: 'in', amount: 1200, ref: 'repair_part_sale_9', wallet_type: 'bank', wallet_id: 13 });           // قطع غيار
    f.ledger({ kind: 'out', amount: 300, ref: 'sale_edit_reversal', category: 'sale_edit:accessory', wallet_type: 'cash', wallet_id: 10 });
    f.ledger({ kind: 'out', amount: 700, ref: 'sale_edit_reversal', category: 'sale_edit:repair_part', wallet_type: 'bank', wallet_id: 13 });
    f.ledger({ kind: 'out', amount: 800, ref: 'sale_edit_reversal', wallet_type: 'cash', wallet_id: 10 });           // عاكس أجهزة (بلا فئة)
    f.ledger({ kind: 'in', amount: 250, ref: 'money_transfer_commission_1', wallet_type: 'cash', wallet_id: 10 });   // عمولة تحويل
    f.ledger({ kind: 'in', amount: 3000, ref: 'client_payment_5', wallet_type: 'cash', wallet_id: 10 });             // تحصيل عميل كاش
    f.ledger({ kind: 'in', amount: 1500, ref: 'client_payment_6', wallet_type: 'mobile_wallet', wallet_id: 12 });    // تحصيل عميل محفظة
    f.ledger({ kind: 'out', amount: 1000, ref: 'wallet_transfer', wallet_type: 'cash', wallet_id: 10 });             // تحويل داخلي صادر
    f.ledger({ kind: 'in', amount: 1000, ref: 'wallet_transfer', wallet_type: 'mobile_wallet', wallet_id: 12 });     // تحويل داخلي وارد
    f.ledger({ kind: 'in', amount: 400, ref: 'safe_withdraw', note: '[POS] سحب من الخزنة لشراء جهاز HP-0001', wallet_type: 'cash', wallet_id: 10 });
    f.ledger({ kind: 'out', amount: 2000, ref: 'money_transfer_out_1', wallet_type: 'cash', wallet_id: 10 });        // تحويل أموال صادر
    f.ledger({ kind: 'in', amount: 2000, ref: 'money_transfer_in_1', wallet_type: 'mobile_wallet', wallet_id: 12 }); // تحويل أموال وارد
    f.ledger({ kind: 'in', amount: 600, ref: 'deposit', category: 'ربح صافي', wallet_type: 'cash', wallet_id: 10 }); // ربح صافي (مستثنى من الإيداع)
    f.ledger({ kind: 'in', amount: 900, ref: 'deposit', category: 'إيداع', wallet_type: 'cash', wallet_id: 10 });     // إيداع عادي
    // صفوف خارج نطاق الختم: مستخدم تاني على نفس الفرع + نفس المستخدم على فرع تاني
    const otherUserRow = f.ledger({ kind: 'in', amount: 333, ref: 'sale', user_id: 2, username: 'cashier', branch_id: 1 });
    const otherBranchRow = f.ledger({ kind: 'in', amount: 444, ref: 'sale', user_id: 1, username: 'owner', branch_id: 2, wallet_id: 14, wallet_type: 'cash' });

    // شفتات مفتوحة: (1) للمستخدم 1 على الفرع 1، (2) للمستخدم 1 على الفرع 2، (3) للمستخدم 2 على الفرع 1
    const openShift = d.prepare(`INSERT INTO user_shifts (user_id, username, opened_at, opening_balance, status, branch_id)
      VALUES (?, ?, '2026-06-01 09:00:00', 0, 'open', ?)`);
    openShift.run(1, 'owner', 1);
    openShift.run(1, 'owner', 2);
    openShift.run(2, 'cashier', 1);

    const payload = {
      shift_date: '2026-06-01',
      sales_count: 2, sales_cash: 10000, sales_card: 5000, sales_transfer: 0,
      deposits_count: 1, deposits_total: 900,
      withdraws_count: 1, withdraws_total: 200,
      returns_count: 1, returns_total: 1000, returns_total_cash: 1000,
      pos_purchases_count: 1, pos_purchases_total: 500, pos_purchases_cash: 500,
      safe_withdraws_total: 400, safe_withdraws_cash: 400,
      client_payments_cash: 3000, client_payments_mobile: 1500,
      transfer_commissions_total: 250,
      final_cash: 12550, final_mobile: 7750, final_bank: 0,
      cash_verified: true, actual_cash: 12650,
      notes: 'ملاحظة التقفيل',
    };

    const r = await f.call('shift-close', 'POST', payload);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.ok, true);
    assert.strictEqual(r.body.id, 1);
    assert.strictEqual(typeof r.body.closed_at, 'string');
    assert.ok(r.body.closed_at.length > 0);
    // ⚠️ الأصل بيحسب totalToSafe قبل ما يحسب فائض السحب (فائض = 0 وقتها):
    //    15000+4500+900+0+250−200−1000 = 19450 − 100 مصروف POS = 19350
    assert.strictEqual(r.body.total_to_safe, 19350);
    assert.strictEqual(r.body.cash_difference, 1100); // 12650 − 11550
    assert.strictEqual(r.body.pos_purchases_total, 500);

    // صف shift_closings
    const sc = d.prepare('SELECT * FROM shift_closings WHERE id = 1').get();
    assert.ok(sc);
    assert.strictEqual(sc.shift_date, '2026-06-01');
    assert.strictEqual(sc.closed_by, 'owner');
    assert.strictEqual(sc.user_id, 1);
    assert.strictEqual(sc.sales_count, 2);
    assert.strictEqual(sc.sales_cash, 10000);
    assert.strictEqual(sc.sales_card, 5000);
    assert.strictEqual(sc.sales_transfer, 0);
    assert.strictEqual(sc.sales_total, 15000);
    assert.strictEqual(sc.deposits_count, 1);
    assert.strictEqual(sc.deposits_total, 900);
    assert.strictEqual(sc.withdraws_count, 1);
    assert.strictEqual(sc.withdraws_total, 200);
    assert.strictEqual(sc.expected_cash, 11550);
    assert.strictEqual(sc.actual_cash, 12650);
    assert.strictEqual(sc.cash_difference, 1100);
    assert.strictEqual(sc.total_to_safe, 19350);
    assert.strictEqual(sc.notes, 'ملاحظة التقفيل');
    assert.strictEqual(sc.status, 'completed');
    assert.strictEqual(sc.branch_id, 1);

    // الختم: كل صفوف (مستخدم 1 / فرع 1) اتختمت بـ shift_id = 1، والبقية لأ
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM cash_ledger WHERE branch_id = 1 AND user_id = 1 AND shift_id = 1'), 19);
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM cash_ledger WHERE branch_id = 1 AND user_id = 1 AND shift_id IS NULL'), 0);
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(otherUserRow).shift_id, null);
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(otherBranchRow).shift_id, null);

    // user_shifts: شفت (1/1) اتقفل بالرصيد الفعلي، والبقية مفتوحة زي ما هي
    const shifts = d.prepare('SELECT * FROM user_shifts ORDER BY id').all();
    assert.strictEqual(shifts.length, 3);
    assert.strictEqual(shifts[0].status, 'closed');
    assert.strictEqual(shifts[0].closing_balance, 12650);
    assert.strictEqual(shifts[0].shift_closing_id, 1);
    assert.ok(shifts[0].closed_at);
    assert.strictEqual(shifts[1].status, 'open');
    assert.strictEqual(shifts[1].closing_balance, null);
    assert.strictEqual(shifts[2].status, 'open');

    // صفوف الخزنة بالترتيب والوصف الكامل
    const rows = f.safeRows(1);
    const brief = rows.map((x) => [x.type, x.amount, x.category, x.payment_method, x.wallet_type, x.wallet_id, x.description, x.created_by]);
    assert.deepStrictEqual(brief, [
      ['deposit', 8200, 'إيرادات مبيعات أجهزة (نقدي)', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - إيرادات مبيعات أجهزة (نقدي) كاش سائل', 'owner'],
      ['deposit', 5000, 'إيرادات مبيعات أجهزة (محفظة)', 'card', 'mobile_wallet', 12, 'تقفيل شفت 2026-06-01 - إيرادات مبيعات أجهزة (محفظة) محفظة إلكترونية', 'owner'],
      ['deposit', 1200, 'إيرادات مبيعات إكسسوارات (نقدي)', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - إيرادات مبيعات إكسسوارات (نقدي) كاش سائل', 'owner'],
      ['deposit', 500, 'إيرادات مبيعات قطع غيار (تحويل)', 'transfer', 'bank', 13, 'تقفيل شفت 2026-06-01 - إيرادات مبيعات قطع غيار (تحويل) حساب بنكي', 'owner'],
      ['deposit', 250, 'إيرادات عمولات تحويلات', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - عمولات تحويلات', 'owner'],
      ['deposit', 3000, 'تحصيل ديون (نقدي)', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - تحصيل ديون عملاء كاش سائل', 'owner'],
      ['deposit', 1500, 'تحصيل ديون (محفظة)', 'card', 'mobile_wallet', 12, 'تقفيل شفت 2026-06-01 - تحصيل ديون عملاء محفظة إلكترونية', 'owner'],
      ['withdrawal', 1000, 'تحويل داخلي صادر', 'cash', 'cash', 10, 'شفت 2026-06-01 - صادر الدرج الرئيسي', 'owner'],
      ['deposit', 1000, 'تحويل داخلي وارد', 'card', 'mobile_wallet', 12, 'شفت 2026-06-01 - وارد فودافون كاش', 'owner'],
      ['deposit', 300, 'إيداعات درج الكاش', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - 1 إيداع', 'owner'],
      ['expense', 200, 'مسحوبات درج الكاش', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - 1 سحب', 'owner'],
      ['withdrawal', 2000, 'تحويل أموال صادر', 'cash', 'cash', 10, 'شفت 2026-06-01 - تحويل أموال صادر (الدرج الرئيسي)', 'owner'],
      ['deposit', 2000, 'تحويل أموال وارد', 'card', 'mobile_wallet', 12, 'شفت 2026-06-01 - تحويل أموال وارد (فودافون كاش)', 'owner'],
      ['deposit', 400, 'استرداد رصيد سحب الخزنة', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - استرداد رصيد سحب الخزنة (الدرج الرئيسي)', 'owner'],
      ['deposit', 250, 'استرداد رصيد سحب الخزنة', 'card', 'mobile_wallet', 12, 'تقفيل شفت 2026-06-01 - استرداد رصيد سحب الخزنة (محفظة)', 'owner'],
      ['expense', 100, 'شراء أجهزة من العملاء', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - شراء 1 جهاز (مدفوع من رصيد الدرج)', 'owner'],
      ['deposit', 1100, 'زيادة كاش', 'cash', 'cash', 10, 'تقفيل شفت 2026-06-01 - زيادة في الكاش', 'owner'],
    ]);

    // حارس الدفعة اتمسح بعد الالتزام
    assert.strictEqual(count(f, "SELECT COUNT(*) n FROM settings WHERE key = '__safe_guard_batch'"), 0);
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM safe_negative_events'), 0);

    // أرصدة الخزنة النهائية: كاش 100000+11150 = 111150 · محفظة 5000+1500+1000+2000+250 = 9750 · بنك 500
    assert.strictEqual(f.safeReport.walletBalance({ walletId: 10, walletType: 'cash' }), 111150);
    assert.strictEqual(f.safeReport.walletBalance({ walletId: 12, walletType: 'mobile_wallet' }), 9750);
    assert.strictEqual(f.safeReport.walletBalance({ walletId: 13, walletType: 'bank' }), 500);

    // تقفيلة مكررة بنفس الأرقام: النافذة بقت فاضية → 400 «لا توجد حركات جديدة»
    const r2 = await f.call('shift-close', 'POST', payload);
    assert.strictEqual(r2.status, 400);
    assert.deepStrictEqual(r2.body, { error: 'لا توجد حركات جديدة لتقفيلها منذ آخر تقفيل' });
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM shift_closings'), 1);
    assert.strictEqual(f.safeRows().length, 17);
  });
});

test('s03 حارس الرصيد السالب: منع = 500 وتراجع كامل · allow_warn = حدث سالب', async () => {
  await run(async (f) => {
    const d = f.db;
    f.ledger({ kind: 'in', amount: 5000, ref: 'sale', wallet_type: 'cash', wallet_id: 10 });
    d.prepare(`INSERT INTO user_shifts (user_id, username, opened_at, opening_balance, status, branch_id)
      VALUES (1, 'owner', '2026-06-01 09:00:00', 0, 'open', 1)`).run();
    const payload = {
      shift_date: '2026-06-01', sales_count: 1, sales_cash: 5000,
      withdraws_count: 1, withdraws_total: 200000,
      withdraws_details: [{ amount: 200000, category: 'مصروف كبير' }],
    };

    // السياسة الافتراضية = block → الرصيد السالب يرفض التقفيلة كلها
    const r = await f.call('shift-close', 'POST', payload);
    assert.strictEqual(r.status, 500);
    assert.deepStrictEqual(r.body, { error: 'shift_close_failed: ' + BLOCK_MESSAGE });

    // تراجع كامل: لا صف تقفيلة، لا ختم، لا صفوف خزنة، لا علامة دفعة، الشفت لسه مفتوح
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM shift_closings'), 0);
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM cash_ledger WHERE shift_id IS NOT NULL'), 0);
    assert.strictEqual(f.safeRows().length, 0);
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM safe_transactions'), 1); // رصيد افتتاحي فقط
    assert.strictEqual(count(f, "SELECT COUNT(*) n FROM settings WHERE key = '__safe_guard_batch'"), 0);
    assert.strictEqual(count(f, 'SELECT COUNT(*) n FROM safe_negative_events'), 0);
    assert.strictEqual(d.prepare('SELECT status FROM user_shifts WHERE id = 1').get().status, 'open');

    // السياسة = allow_warn → التقفيلة تنجح ويتسجل حدث رصيد سالب للمحفظة المتأثرة
    d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0, 'safeNegativePolicy', 'allow_warn', 'general')").run();
    const rw = await f.call('shift-close', 'POST', payload);
    assert.strictEqual(rw.status, 200, JSON.stringify(rw.body));
    assert.strictEqual(rw.body.ok, true);
    assert.strictEqual(rw.body.total_to_safe, -195000);
    assert.strictEqual(rw.body.cash_difference, 0);
    const rows = f.safeRows(rw.body.id);
    assert.deepStrictEqual(rows.map((x) => [x.type, x.amount, x.category]), [
      ['deposit', 5000, 'إيرادات مبيعات أجهزة (نقدي)'],
      ['expense', 200000, 'مصروف كبير'],
    ]);
    const ev = d.prepare('SELECT * FROM safe_negative_events').all();
    assert.strictEqual(ev.length, 1);
    assert.strictEqual(ev[0].wallet_type, 'cash');
    assert.strictEqual(ev[0].wallet_id, 10);
    assert.strictEqual(ev[0].balance_after, -95000);
    assert.strictEqual(count(f, "SELECT COUNT(*) n FROM settings WHERE key = '__safe_guard_batch'"), 0);
  });
});

test('s04 مبيعات آجلة بلا صفوف درج: تقفيلة بأصفار + عجز الكاش (cash_verified)', async () => {
  await run(async (f) => {
    const d = f.db;
    // بيعة آجلة: مفيش صف في cash_ledger خالص، بس صف sale مكتمل للمستخدم 1 على الفرع 1
    d.prepare(`INSERT INTO devices (id, type, model, imei1, purchase_cost, expected_price, status, warehouse_id, branch_id, created_at)
      VALUES (1, 'Apple', 'iPhone 11', '356000000000111', 4000, 5000, 'sold', 1, 1, '2026-01-01 00:00:00')`).run();
    d.prepare(`INSERT INTO sales (device_id, sell_price, discount, cost_at_sale, status, invoice_number, paid_now, user_id, created_at, branch_id)
      VALUES (1, 5000, 0, 4000, 'completed', 'INV-DEF', 0, 1, '2026-06-01 10:00:00', 1)`).run();

    const r = await f.call('shift-close', 'POST', { shift_date: '2026-06-01', sales_count: 1 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.total_to_safe, 0);
    assert.strictEqual(r.body.cash_difference, 0);
    const sc = d.prepare('SELECT * FROM shift_closings WHERE id = ?').get(r.body.id);
    assert.strictEqual(sc.expected_cash, 0);
    assert.strictEqual(sc.total_to_safe, 0);
    assert.strictEqual(f.safeRows(r.body.id).length, 0);
  });
});

test('s05 التفاصيل المفصلة: إيداعات/سحوبات + استثناء «ربح صافي» + عجز كاش + closed_by مخصص', async () => {
  await run(async (f) => {
    const d = f.db;
    f.ledger({ kind: 'in', amount: 2000, ref: 'sale', wallet_type: 'cash', wallet_id: 10 });
    const payload = {
      shift_date: '2026-06-01', closed_by: 'كاشير',
      sales_count: 1, sales_cash: 2000,
      deposits_count: 2, deposits_total: 1500,
      deposits_details: [
        { amount: 1000, category: 'إيداع', description: 'من الكاشير' },
        { amount: 500, category: 'ربح صافي' }, // مستثنى — اتسجل وقت الإيداع
        { amount: 0, category: 'صفر' },
      ],
      withdraws_count: 2, withdraws_total: 300,
      withdraws_details: [
        { amount: 200, category: 'كهرباء', description: 'فاتورة' },
        { amount: 100, category: '' },
      ],
      cash_verified: 1, actual_cash: 1700, // expected = 2000 → عجز 300
    };
    const r = await f.call('shift-close', 'POST', payload);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.cash_difference, -300);
    assert.strictEqual(r.body.total_to_safe, 3200); // 2000 + 1500 − 300

    const sc = d.prepare('SELECT * FROM shift_closings WHERE id = ?').get(r.body.id);
    assert.strictEqual(sc.closed_by, 'كاشير');
    assert.strictEqual(sc.expected_cash, 2000);
    assert.strictEqual(sc.actual_cash, 1700);
    assert.strictEqual(sc.cash_difference, -300);
    assert.strictEqual(sc.total_to_safe, 3200);

    const rows = f.safeRows(r.body.id).map((x) => [x.type, x.amount, x.category, x.description, x.created_by]);
    assert.deepStrictEqual(rows, [
      ['deposit', 2000, 'إيرادات مبيعات أجهزة (نقدي)', 'تقفيل شفت 2026-06-01 - إيرادات مبيعات أجهزة (نقدي) كاش سائل', 'كاشير'],
      ['deposit', 1000, 'إيداع', 'إيداع - من الكاشير', 'كاشير'],
      ['expense', 200, 'كهرباء', 'كهرباء - فاتورة', 'كاشير'],
      ['expense', 100, 'مصروفات أخرى', 'تقفيل شفت 2026-06-01 - مصروفات أخرى', 'كاشير'],
      ['expense', 300, 'عجز كاش', 'تقفيل شفت 2026-06-01 - عجز في الكاش', 'كاشير'],
    ]);
  });
});

test('s06 الاحتياطي العكسي (بلا دفتر درج): مبيعات وتحصيلات من أرقام الواجهة + المحافظ الافتراضية', async () => {
  await run(async (f) => {
    const payload = {
      shift_date: '2026-06-01',
      sales_count: 3, sales_cash: 1000, sales_card: 500, sales_transfer: 300,
      client_payments_cash: 100, client_payments_mobile: 50, client_payments_bank: 25,
    };
    const r = await f.call('shift-close', 'POST', payload);
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.total_to_safe, 1975); // 1800 + 175
    assert.strictEqual(r.body.cash_difference, 0);
    const rows = f.safeRows(r.body.id).map((x) => [x.type, x.amount, x.category, x.description, x.payment_method, x.wallet_type, x.wallet_id]);
    // ترتيب الأصل: تحصيلات العملاء أولًا (قسم 2.4) ثم الاحتياطي العكسي للمبيعات
    assert.deepStrictEqual(rows, [
      ['deposit', 100, 'تحصيل ديون (نقدي)', 'تقفيل شفت 2026-06-01 - تحصيل ديون عملاء كاش', 'cash', 'cash', 10],
      ['deposit', 50, 'تحصيل ديون (محفظة)', 'تقفيل شفت 2026-06-01 - تحصيل ديون عملاء محفظة', 'card', 'mobile_wallet', 12],
      ['deposit', 25, 'تحصيل ديون (تحويل)', 'تقفيل شفت 2026-06-01 - تحصيل ديون عملاء بنك', 'transfer', 'bank', 13],
      ['deposit', 1000, 'إيرادات مبيعات نقدي', 'تقفيل شفت 2026-06-01 - مبيعات نقدي', 'cash', 'cash', 10],
      ['deposit', 500, 'إيرادات مبيعات محفظة', 'تقفيل شفت 2026-06-01 - مبيعات فودافون كاش/محفظة', 'card', 'mobile_wallet', 12],
      ['deposit', 300, 'إيرادات مبيعات تحويل', 'تقفيل شفت 2026-06-01 - مبيعات تحويل بنكي/إنستاباي', 'transfer', 'bank', 13],
    ]);
  });
});

test('s07 عزل الفرع والمستخدم + مسار بلا جلسة (user_id IS NULL)', async () => {
  // عزل الفرع والمستخدم
  await run(async (f) => {
    const d = f.db;
    const mine = f.ledger({ kind: 'in', amount: 1000, ref: 'sale', user_id: 1, branch_id: 1 });
    const otherUser = f.ledger({ kind: 'in', amount: 500, ref: 'sale', user_id: 2, username: 'cashier', branch_id: 1 });
    const otherBranch = f.ledger({ kind: 'in', amount: 700, ref: 'sale', user_id: 1, branch_id: 2, wallet_id: 14 });
    const ins = d.prepare(`INSERT INTO user_shifts (user_id, username, opened_at, opening_balance, status, branch_id) VALUES (?, ?, '2026-06-01 09:00:00', 0, 'open', ?)`);
    ins.run(1, 'owner', 1); ins.run(1, 'owner', 2); ins.run(2, 'cashier', 1);

    const r = await f.call('shift-close', 'POST', { shift_date: '2026-06-01', sales_count: 1, sales_cash: 1000 });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(mine).shift_id, r.body.id);
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(otherUser).shift_id, null);
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(otherBranch).shift_id, null);
    const sh = d.prepare('SELECT id, status FROM user_shifts ORDER BY id').all();
    assert.deepStrictEqual(sh.map((x) => x.status), ['closed', 'open', 'open']);
    // expected_cash لا يشمل صفوف المستخدم التاني ولا الفرع التاني
    assert.strictEqual(d.prepare('SELECT expected_cash FROM shift_closings WHERE id = ?').get(r.body.id).expected_cash, 1000);
  });

  // مسار بلا جلسة: يختم صفوف user_id IS NULL فقط، و closed_by = 'system'
  await run(async (f) => {
    const d = f.db;
    const anon = f.ledger({ kind: 'in', amount: 700, ref: 'sale', user_id: null, username: null, branch_id: 1 });
    const userRow = f.ledger({ kind: 'in', amount: 900, ref: 'sale', user_id: 1, branch_id: 1 });
    d.prepare(`INSERT INTO user_shifts (user_id, username, opened_at, opening_balance, status, branch_id) VALUES (1, 'owner', '2026-06-01 09:00:00', 0, 'open', 1)`).run();

    const out = f.shiftClose.close({ shift_date: '2026-06-01', sales_count: 1, sales_cash: 700 }, null);
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.total_to_safe, 700);
    const sc = d.prepare('SELECT * FROM shift_closings WHERE id = ?').get(out.id);
    assert.strictEqual(sc.closed_by, 'system');
    assert.strictEqual(sc.user_id, null);
    // بلا مستخدم: الكاش المتوقع بيجمع كل صفوف الفرع غير المختومة (الأنون 700 + المستخدم 900)
    assert.strictEqual(sc.expected_cash, 1600);
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(anon).shift_id, out.id);
    assert.strictEqual(d.prepare('SELECT shift_id FROM cash_ledger WHERE id = ?').get(userRow).shift_id, null);
    assert.strictEqual(d.prepare('SELECT status FROM user_shifts WHERE id = 1').get().status, 'open');
    assert.strictEqual(f.safeRows(out.id).length, 1);
    assert.strictEqual(f.safeRows(out.id)[0].created_by, 'system');

    // شفت_تاريخ افتراضي = تاريخ اليوم عند غياب shift_date
    const out2 = f.shiftClose.close({ sales_count: 1, sales_cash: 900 }, { userId: 1, username: 'owner' });
    const today = new Date().toISOString().split('T')[0];
    assert.strictEqual(d.prepare('SELECT shift_date FROM shift_closings WHERE id = ?').get(out2.id).shift_date, today);
  });
});
