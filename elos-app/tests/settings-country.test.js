'use strict';

/**
 * ⚙️ الإعدادات كدفعة + تجهيزات الدولة.
 *
 * المرجع: `D:\elos-full\db.js` — 23987 (POST /settings) · 24053 (PUT :key) ·
 * 4034 (first-setup) · 735 (applyCountryDefaults) · 875 (refreshHqBranchName)
 * و`D:\elos-full\renderer\js\country.js` (ملفات الدول).
 *
 * ما تحرسه هذه المجموعة — **حالة القاعدة** لا رمز الردّ:
 *   · كل مفتاح يُكتب في نطاقه: الشركة على `branch_id = 0`، والعتاد على الفرع.
 *     مفتاح طابعة في النطاق الخطأ يُزامَن لكل الفروع ⇒ جهاز يطبع على طابعة غيره.
 *   · مفاتيح `sync*` للمدير **وحده** — والفحص على الدور لا على الصلاحية:
 *     دور يملك `settings/write` كاملًا وليس `admin` يُرفض.
 *   · تغيير الدولة يزرع محافظها فعلًا (الكويت: K-NET + تحويل بنكي)، والزرع
 *     idempotent: حفظ نفس الدولة مرتين لا يضاعف المحافظ.
 *   · محافظ التحويلات المصرية تُقفل **بشرطين**: رصيد صفر ولا حركة واحدة.
 *     محفظة عليها رصيد أو عليها حركة تبقى نشطة — مال لا يختفي بتغيير إعداد.
 *   · العودة لمصر لا تُرجع شيئًا (عقد الأصل: لا عكس).
 *   · `companyName` يُسمّي الفرع الرئيسي.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { moneyDp } = require('../src/backend/money');
const country = require('../src/backend/country');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn, opts = {}) {
  const dir = tempDir('elos-set-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;

  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare('UPDATE sync_control SET branch_id = 1 WHERE id = 1').run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const settings = new SettingsBackend({ db: app });
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  // دور يملك صلاحيات المدير كاملة واسمه ليس `admin` — لإثبات أن فحص مفاتيح
  // المزامنة على الدور نفسه لا على الصلاحية (db/middleware.js:835).
  if (opts.withNotAdminPower) {
    d.prepare("INSERT INTO auth_roles (name, permissions, is_system) VALUES (?, ?, 0)").run(
      'power', JSON.stringify(auth.roleByName('admin').permissions)
    );
    auth.createUser({ username: 'power', password: 'power-1234', role: 'power' });
  }

  const ctx = { app, slice, settings, views, auth };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });

  const login = (username, password) => auth.login({ username, password }).sessionId;
  const sid = login('owner', 'owner-1234');
  const powerSid = opts.withNotAdminPower ? login('power', 'power-1234') : null;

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
    return await fn({ app, d, call, sid, powerSid, settings, auth });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-SET-1: الدفعة تُكتب في نطاق كل مفتاح — الشركة على 0 والعتاد على الفرع', async () => {
  await fresh(async ({ d, call }) => {
    const res = await call('settings', 'POST', {
      companyName: 'متجر النور',
      currency: 'ج.م',
      country: 'EG',
      printerDeviceName: 'XP-58',
      printerAutoCut: true,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.success, true);
    assert.deepStrictEqual(
      res.body.updatedKeys.sort(),
      ['companyName', 'country', 'currency', 'printerAutoCut', 'printerDeviceName']
    );

    const at = (k) => d.prepare('SELECT branch_id, value FROM settings WHERE key = ?').get(k);
    assert.strictEqual(at('companyName').branch_id, 0, 'اسم الشركة على مستوى الشركة');
    assert.strictEqual(at('companyName').value, 'متجر النور');
    assert.strictEqual(at('currency').branch_id, 0);
    assert.strictEqual(at('printerDeviceName').branch_id, 1, 'الطابعة على الفرع لا على الشركة');
    assert.strictEqual(at('printerDeviceName').value, 'XP-58');
    assert.strictEqual(at('printerAutoCut').value, 'true', 'المنطقي يُخزَّن نصًّا');
  });
});

test('t-SET-2: جسم فارغ مرفوض 400 ولا يُكتب شيء', async () => {
  await fresh(async ({ d, call }) => {
    const before = d.prepare('SELECT COUNT(*) AS n FROM settings').get().n;
    const res = await call('settings', 'POST', {});
    assert.strictEqual(res.status, 400);
    assert.match(res.body.error, /لا توجد بيانات للحفظ/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM settings').get().n, before);
  });
});

test('t-SET-3: مفاتيح المزامنة للمدير وحده — والفحص على الدور لا على الصلاحية', async () => {
  await fresh(async ({ d, call, powerSid }) => {
    // دور «power» يملك صلاحيات المدير كاملة واسمه ليس admin.
    const denied = await call('settings', 'POST', { syncUploadForBranches: '1' }, powerSid);
    assert.strictEqual(denied.status, 403, JSON.stringify(denied.body));
    assert.match(denied.body.error, /للمديرين فقط/);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'syncUploadForBranches'").get().n, 0,
      'لا يُكتب المفتاح عند الرفض'
    );

    // والمفتاح نفسه مسموح لنفس الدور لو لم يبدأ بـsync.
    const okOther = await call('settings', 'POST', { companyName: 'شركة' }, powerSid);
    assert.strictEqual(okOther.status, 200, JSON.stringify(okOther.body));

    // والمدير يكتبه.
    const okAdmin = await call('settings', 'POST', { syncUploadForBranches: '1' });
    assert.strictEqual(okAdmin.status, 200, JSON.stringify(okAdmin.body));
    assert.strictEqual(
      d.prepare("SELECT value FROM settings WHERE key = 'syncUploadForBranches'").get().value, '1'
    );
  }, { withNotAdminPower: true });
});

test('t-SET-4: مصر ← الكويت يزرع محافظ البنك (K-NET افتراضية + تحويل بنكي)', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('الخزنة النقدية','cash',1,1,1)").run();

    const res = await call('settings', 'POST', { country: 'KW', currency: 'د.ك' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.country_changes, undefined, 'الردّ بلا country_changes كما الأصل');

    const knet = d.prepare("SELECT * FROM payment_wallets WHERE name = 'K-NET'").get();
    assert.ok(knet, 'محفظة K-NET مطلوبة');
    assert.strictEqual(knet.type, 'bank');
    assert.strictEqual(knet.is_default, 1);
    assert.strictEqual(knet.branch_id, 1);

    const bank = d.prepare("SELECT * FROM payment_wallets WHERE name = 'تحويل بنكي'").get();
    assert.ok(bank, 'محفظة تحويل بنكي مطلوبة');
    assert.strictEqual(bank.type, 'bank');
    assert.strictEqual(bank.is_default, 0);

    // العملة تتبعت الدولة: 3 منازل، وضريبة صفر.
    assert.strictEqual(moneyDp(d), 3);
    assert.strictEqual(country.vatRate(d), 0);
  });
});

test('t-SET-5: الزرع idempotent — حفظ نفس الدولة ثانيةً لا يضاعف المحافظ', async () => {
  await fresh(async ({ d, call }) => {
    await call('settings', 'POST', { country: 'KW' });
    const first = d.prepare('SELECT COUNT(*) AS n FROM payment_wallets').get().n;

    const again = await call('settings', 'POST', { country: 'KW', companyName: 'اسم' });
    assert.strictEqual(again.status, 200, JSON.stringify(again.body));
    assert.strictEqual(again.body.country_changes, undefined, 'الردّ بلا country_changes كما الأصل');
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM payment_wallets').get().n, first);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) AS n FROM payment_wallets WHERE name = 'K-NET'").get().n, 1
    );
  });
});

test('t-SET-6: محفظة تحويلات مصرية تُقفل فقط برصيد صفر وبلا حركة', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare('DELETE FROM transfer_wallet_movements').run();
    d.prepare('DELETE FROM transfer_wallets').run();
    const tw = (id, name, balance) => d.prepare(
      'INSERT INTO transfer_wallets (id, name, type, balance, is_active, branch_id) VALUES (?, ?, ?, ?, 1, 1)'
    ).run(id, name, 'mobile_wallet', balance);
    tw(1, 'فودافون كاش', 0);        // تُقفل: صفر وبلا حركة
    tw(2, 'انستاباي', 250);         // تبقى: عليها رصيد
    tw(3, 'اتصالات كاش', 0);        // تبقى: عليها حركة
    tw(4, 'أورنج كاش', 0);          // تُقفل
    d.prepare(
      "INSERT INTO transfer_wallet_movements (wallet_id, kind, amount, ref) VALUES (3,'in',100,'x')"
    ).run();

    const res = await call('settings', 'POST', { country: 'KW' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    const act = (id) => d.prepare('SELECT is_active FROM transfer_wallets WHERE id = ?').get(id).is_active;
    assert.strictEqual(act(1), 0, 'فودافون كاش تُقفل');
    assert.strictEqual(act(4), 0, 'أورنج كاش تُقفل');
    assert.strictEqual(act(2), 1, 'محفظة عليها رصيد لا تُقفل');
    assert.strictEqual(act(3), 1, 'محفظة عليها حركة لا تُقفل');

    assert.strictEqual(res.body.country_changes, undefined, 'الردّ بلا country_changes كما الأصل');
  });
});

test('t-SET-7: محفظة البنك الافتراضية تُعاد تسميتها في صفّها لا بصفّ جديد', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare(
      "INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('حساب بنكي - افتراضي','bank',1,1,1)"
    ).run();
    const before = d.prepare('SELECT COUNT(*) AS n FROM payment_wallets').get().n;

    const res = await call('settings', 'POST', { country: 'KW' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    assert.strictEqual(
      d.prepare("SELECT COUNT(*) AS n FROM payment_wallets WHERE name = 'حساب بنكي - افتراضي'").get().n, 0,
      'الاسم القديم لا يبقى'
    );
    const knet = d.prepare("SELECT id, is_default FROM payment_wallets WHERE name = 'K-NET'").get();
    assert.ok(knet);
    assert.strictEqual(knet.is_default, 1);
    // صفّ واحد أُضيف فقط (تحويل بنكي) — البنك الافتراضي أُعيد تسميته.
    assert.strictEqual(d.prepare('SELECT COUNT(*) AS n FROM payment_wallets').get().n, before + 1);
    assert.strictEqual(res.body.country_changes, undefined, 'الردّ بلا country_changes كما الأصل');
  });
});

test('t-SET-8: العودة إلى مصر لا تُرجع شيئًا ولا تُعيد تفعيل محفظة', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare('DELETE FROM transfer_wallet_movements').run();
    d.prepare('DELETE FROM transfer_wallets').run();
    d.prepare(
      "INSERT INTO transfer_wallets (id, name, type, balance, is_active, branch_id) VALUES (1,'فودافون كاش','mobile_wallet',0,0,1)"
    ).run();

    const res = await call('settings', 'POST', { country: 'EG' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.country_changes, undefined, 'الردّ بلا country_changes كما الأصل');
    assert.strictEqual(
      d.prepare('SELECT is_active FROM transfer_wallets WHERE id = 1').get().is_active, 0,
      'لا عكس — المحافظ تُعدَّل من شاشة الخزنة'
    );
    assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM payment_wallets WHERE name = 'K-NET'").get().n, 0);
  });
});

test('t-SET-9: اسم الشركة يُسمّي الفرع الرئيسي، والفرع غير الرئيسي لا يُمسّ', async () => {
  await fresh(async ({ d, call }) => {
    d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع تاني',0,1)").run();

    const res = await call('settings', 'POST', { companyName: 'متجر الفتح' });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(d.prepare('SELECT name FROM branches WHERE id = 1').get().name, 'متجر الفتح');
    assert.strictEqual(d.prepare('SELECT name FROM branches WHERE id = 2').get().name, 'فرع تاني');

    // ونفس الأثر من مسار المفتاح الواحد (PUT) — المفتاح بحالة حروفه.
    const put = await call('settings/companyName', 'PUT', { value: 'متجر الفتح ٢' });
    assert.strictEqual(put.status, 200, JSON.stringify(put.body));
    assert.strictEqual(d.prepare('SELECT name FROM branches WHERE id = 1').get().name, 'متجر الفتح ٢');
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'companyname'").get().n, 0,
      'لا مفتاح بحروف صغيرة'
    );
  });
});

test('t-SET-10: التنصيب الأول بدولة الكويت يزرع محافظها ويرفع العلامة', async () => {
  await fresh(async ({ d, call }) => {
    // مستخدم قائم + علامة ضائعة: لا عامّ — المدير بجلسة (Section01 C2).
    const res = await call('settings/first-setup', 'POST', {
      companyName: 'متجر الكويت',
      country: 'KW',
      currency: 'د.ك',
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(res.body.setupCompleted, true);
    assert.strictEqual(res.body.country_changes, undefined, 'الردّ بلا country_changes كما الأصل');

    assert.strictEqual(d.prepare("SELECT value FROM settings WHERE key = 'setupCompleted'").get().value, 'true');
    assert.strictEqual(d.prepare("SELECT name FROM branches WHERE id = 1").get().name, 'متجر الكويت');
    assert.ok(d.prepare("SELECT id FROM payment_wallets WHERE name = 'K-NET'").get());
    assert.strictEqual(moneyDp(d), 3);
  });
});

test('t-SET-11: منازل الفلوس والضريبة تتبع الدولة في الملفات الأربعة', async () => {
  await fresh(async ({ d, call }) => {
    const expect = {
      EG: { dp: 2, vat: 14, ntra: true },
      KW: { dp: 3, vat: 0, ntra: false },
      SA: { dp: 2, vat: 15, ntra: false },
      AE: { dp: 2, vat: 5, ntra: false },
    };
    for (const [code, e] of Object.entries(expect)) {
      const res = await call('settings', 'POST', { country: code, currency: country.get(code).currencyIso });
      assert.strictEqual(res.status, 200, JSON.stringify(res.body));
      assert.strictEqual(moneyDp(d), e.dp, `منازل ${code}`);
      assert.strictEqual(country.vatRate(d), e.vat, `ضريبة ${code}`);
      assert.strictEqual(country.hasNtra(d), e.ntra, `NTRA ${code}`);
    }

    // الإعداد الصريح للضريبة يتقدّم على نسبة الدولة (منطقة حرة/إعفاء).
    await call('settings', 'POST', { country: 'EG', vatRate: '0' });
    assert.strictEqual(country.vatRate(d), 0);
  });
});

test('t-SET-12: الدفعة ذرّية — فشل مفتاح واحد يلغي كل المفاتيح', async () => {
  await fresh(async ({ d, call }) => {
    // جسم غير كائن لا يُترجم إلى مفاتيح «0»/«1».
    const arr = await call('settings', 'POST', [1, 2, 3]);
    assert.strictEqual(arr.status, 400, JSON.stringify(arr.body));
    assert.match(arr.body.error, /لا توجد بيانات للحفظ/);
    assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM settings WHERE key IN ('0','1','2')").get().n, 0);

    // بلا جلسة: 401 ولا كتابة.
    const bad = await call('settings', 'POST', { printerDeviceName: 'X' }, 'no-such-session');
    assert.strictEqual(bad.status, 401);
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'printerDeviceName'").get().n, 0,
      'لا كتابة بلا جلسة'
    );

    // فشل داخل المعاملة (مُحرَّض بمُشغِّل على الجدول) يلغي ما سبقه في نفس الدفعة.
    d.exec(`
      CREATE TRIGGER boom_settings BEFORE INSERT ON settings
      WHEN NEW.key = 'boomKey' BEGIN SELECT RAISE(ABORT, 'boom'); END;
    `);
    const boom = await call('settings', 'POST', { companyName: 'لن يُكتب', boomKey: '1' });
    assert.ok(boom.status >= 400, JSON.stringify(boom.body));
    assert.strictEqual(
      d.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'companyName'").get().n, 0,
      'اسم الشركة لا يُكتب إذا فشل مفتاح لاحق في نفس المعاملة'
    );
    d.exec('DROP TRIGGER boom_settings');
  });
});
