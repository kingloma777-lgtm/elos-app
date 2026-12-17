'use strict';

/**
 * 🔧 مطابقة قسم الصيانة/المالية/الموظفين/التقارير — عيوب إعادة الفحص
 * 2026-12-17 (D1–D8): صيانة فورية، أرشيف قطع، إشعار واتساب دفعة عميل،
 * تقرير تحويلات لمدة، فترات حضور، شفت مستخدم، حدود محافظ التحويلات
 * المزروعة، فعل خاطئ 404، سحب شريك فوق الخزنة 400، نطاق كشف التكرار،
 * ومغلّف أخطاء القسم ({error} وحده / نص خام من posInt).
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { RepairBackend } = require('../src/backend/repairs');
const { EmployeeBackend } = require('../src/backend/employees');
const { SafeBackend } = require('../src/backend/safe');
const { SafeReportBackend } = require('../src/backend/safe-report');
const { ShiftCloseBackend } = require('../src/backend/shift-close');
const { PartnerBackend } = require('../src/backend/partners');
const { TransfersBackend } = require('../src/backend/transfers');
const { ClientBackend } = require('../src/backend/clients');
const { RepairPartBackend } = require('../src/backend/repair-parts');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { fixVendorRuntime, scrubBrand } = require('../src/main/brand-scrub');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const quick = require('../src/owned-ui/repairs/repair-quick');
const archive = require('../src/owned-ui/repair-parts/repair-archive');
// عند الدمج: واتساب الدفعة تنفيذه الوحيد pos-parity، ومدة التحويلات
// تحويلات brand-scrub وقت التقديم — لا ملفات مكررة.
const wa = require('../src/owned-ui/pos-parity/pos-parity').wa;

async function fresh(fn) {
  const dir = tempDir('elos-parity-repairs-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const d = app.db;
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (1,'HQ','الرئيسية',1,1)").run();
  d.prepare("INSERT INTO branches (id, code, name, is_hq, is_active) VALUES (2,'B2','فرع تاني',0,1)").run();
  d.prepare('INSERT OR IGNORE INTO sync_control (id, branch_id) VALUES (1, 1)').run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'currency','EGP','general')").run();
  d.prepare("INSERT INTO settings (branch_id, key, value, category) VALUES (0,'decimal_places','2','general')").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش', 'cash', 1, 1, 1)").run();
  d.prepare("INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('محفظة', 'mobile_wallet', 1, 1, 1)").run();
  d.prepare("INSERT INTO employees (name, status, hire_date, branch_id) VALUES ('فني أحمد', 'active', '2026-01-01', 1)").run();
  d.prepare("INSERT INTO clients (name, phone, balance, opening_balance, branch_id) VALUES ('عميل مديون', '01001234567', 1000, 1000, 1)").run();

  const slice = new SliceBackend({ db: app });
  slice.provision();
  const views = createViews({ app });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });
  const safeReport = new SafeReportBackend({ db: app, views });
  const ctx = {
    app, slice, views, auth, safeReport,
    settings: new SettingsBackend({ db: app }),
    repairs: new RepairBackend({ db: app, views }),
    employees: new EmployeeBackend({ db: app, views }),
    safe: new SafeBackend({ db: app }),
    partners: new PartnerBackend({ db: app }),
    transfers: new TransfersBackend({ db: app, views }),
    clients: new ClientBackend({ db: app }),
    repairParts: new RepairPartBackend({ db: app }),
    shiftClose: new ShiftCloseBackend({ db: app, safeReport }),
    licence: null, hub: null, updater: null,
  };
  const handle = createElosDb({ backend: () => ctx, counter: () => {} });
  const sid = auth.login({ username: 'owner', password: 'owner-1234' }).sessionId;
  const call = async (route, method = 'GET', body = null) => {
    const res = await handle({
      url: `elos-db://${route}`,
      method,
      text: async () => (body === null ? '' : JSON.stringify(body)),
      headers: new Map([['x-session-id', sid]]),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { __raw: text }; }
    return { status: res.status, body: json };
  };
  try {
    return await fn({ d, call, ctx, app });
  } finally {
    app.close();
    cleanup(dir);
  }
}

// ── D1a صيانة فورية + حالة المال ─────────────────────────────────────
test('D1a: moneyState — غير مسعّرة مع عربون ليست مدفوعة', () => {
  assert.deepStrictEqual(quick.moneyState(0, 200), { state: 'unpriced', remaining: 0, deposit: 200 });
  assert.deepStrictEqual(quick.moneyState(0, 0), { state: 'unpriced', remaining: 0, deposit: 0 });
  assert.deepStrictEqual(quick.moneyState(500, 200), { state: 'due', remaining: 300, deposit: 0 });
  assert.deepStrictEqual(quick.moneyState(500, 500), { state: 'paid', remaining: 0, deposit: 0 });
});

test('D1a: validateQuick/runQuick — تحقق وتسلسل وفشل خطوة يسمّيها', async () => {
  assert.strictEqual(quick.validateQuick({ device: '', customer: 'x', cost: 10 }).error, 'اكتب اسم الجهاز');
  assert.strictEqual(quick.validateQuick({ device: 'x', customer: '', cost: 10 }).error, 'اكتب اسم العميل');
  assert.strictEqual(quick.validateQuick({ device: 'x', customer: 'y', cost: 0 }).error, 'اكتب التكلفة (أكبر من صفر)');
  assert.strictEqual(quick.validateQuick({ device: 'x', customer: 'y', cost: 10, method: 'nope' }).method, 'cash');

  const calls = [];
  const okApi = async (endpoint, options) => {
    calls.push([endpoint, options.method, JSON.parse(options.body)]);
    return endpoint === 'repairs' ? { id: 7, ticket_no: 'R-1' } : { ok: true };
  };
  const ok = await quick.runQuick(okApi, { device: 'iPhone 13', customer: 'أحمد', cost: 300, method: 'bank' });
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(calls.map((c) => c[0]), [
    'repairs', 'repairs/7/payments', 'repairs/7/generate-invoice', 'repairs/7/status',
  ]);
  assert.strictEqual(calls[0][2].package_price, 300);
  assert.strictEqual(calls[1][2].wallet_type, 'bank');
  assert.strictEqual(calls[3][2].status, 'delivered');

  const failApi = async (endpoint) => {
    if (endpoint === 'repairs') return { id: 8, ticket_no: 'R-2' };
    throw new Error('API error: 400 - {"error":"المحفظة مقفولة"}');
  };
  const fail = await quick.runQuick(failApi, { device: 'x', customer: 'y', cost: 100, method: 'cash' });
  assert.strictEqual(fail.ok, false);
  assert.match(fail.error, /التذكرة R-2 اتسجلت، بس وقفت عند «تسجيل الدفعة»: المحفظة مقفولة/);
});

test('D1a: تسلسل الصيانة الفورية على المسارات الحقيقية — تذكرة مدفوعة متسلّمة بفاتورة', async () => {
  await fresh(async ({ d, call }) => {
    const api = async (endpoint, options) => {
      const r = await call(endpoint, options.method, JSON.parse(options.body));
      if (r.status !== 200) throw new Error(`API error: ${r.status} - ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const out = await quick.runQuick(api, { device: 'iPhone 13 — اسكرينة', customer: 'زبون واقف', cost: 300, method: 'cash' });
    assert.strictEqual(out.ok, true, JSON.stringify(out));
    const t = d.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(out.ticket.id);
    assert.strictEqual(t.status, 'delivered');
    assert.strictEqual(Number(t.total_cost), 300);
    const pays = d.prepare('SELECT * FROM repair_payments WHERE ticket_id = ?').all(t.id);
    assert.strictEqual(pays.length, 1);
    assert.strictEqual(Number(pays[0].amount), 300);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM repair_invoices WHERE ticket_id = ?').get(t.id).c, 1);
  });
});

// ── D1b أرشيف القطع ──────────────────────────────────────────────────
test('D1b: parseApiError/archiveRowsHtml — رسائل وتهريب', () => {
  const p = archive.parseApiError(new Error('API error: 409 - {"error":"باركود مؤرشف","archived_part_id":5}'));
  assert.strictEqual(p.status, 409);
  assert.strictEqual(p.data.archived_part_id, 5);
  assert.match(archive.parseApiError(new Error('API error: 403 - {}')).message, /للأدمن بس/);
  assert.strictEqual(archive.parseApiError(new Error('API error: 404 - {}')).message, 'القطعة غير موجودة');
  assert.match(archive.archiveRowsHtml([], null), /الأرشيف فاضي/);
  const html = archive.archiveRowsHtml([{ id: 3, name: '<b>x</b>', barcode: 'B"1' }], null);
  assert.ok(!html.includes('<b>x</b>'));
  assert.ok(html.includes('restoreArchivedRow(3)'));
});

test('D1b: قائمة الأرشيف والاسترجاع وباركود مؤرشف 409 بحقول علوية', async () => {
  await fresh(async ({ d, call }) => {
    const add = await call('repair-parts', 'POST', { name: 'بطارية', barcode: 'BAT-1', qty: 0, unit_cost: 50, sell_price: 80 });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));
    const id = add.body.id;
    d.prepare('UPDATE repair_parts SET is_active = 0 WHERE id = ?').run(id);

    const list = await call('repair-parts?all=true&archived=1');
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.some((r) => r.id === id), 'المؤرشفة في القائمة');
    const active = await call('repair-parts?all=true');
    assert.ok(!active.body.some((r) => r.id === id), 'وليست في النشطة');

    const dup = await call('repair-parts', 'POST', { name: 'بطارية تانية', barcode: 'BAT-1', qty: 1, unit_cost: 50, sell_price: 80 });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    assert.strictEqual(dup.body.archived_part_id, id);
    assert.strictEqual(dup.body.code, undefined, 'مغلّف القسم بلا code');

    const restore = await call(`repair-parts/${id}/restore`, 'POST', {});
    assert.strictEqual(restore.status, 200, JSON.stringify(restore.body));
    assert.strictEqual(restore.body.restored, true);
    assert.strictEqual(d.prepare('SELECT is_active FROM repair_parts WHERE id = ?').get(id).is_active, 1);
  });
});

// ── D1c واتساب دفعة العميل (التنفيذ الوحيد: pos-parity) ────────────
test('D1c: نص الإيصال ومرجع الدفعة وحقن واحد في الخزنة بلا تكرار', () => {
  const text = wa.buildClientPaymentWaText({
    shopName: 'محلنا', clientName: 'أحمد', amount: 400, remaining: 600, method: 'cash',
  });
  assert.match(text, /إيصال استلام دفعة/);
  assert.match(text, /المبلغ المستلم: 400\.00 ج\.م/);
  assert.match(text, /المتبقي عليك: 600\.00 ج\.م/);
  assert.match(wa.buildClientPaymentWaText({ amount: 100, remaining: 0 }), /تم سداد المديونية بالكامل/);
  assert.match(wa.paymentRef(9), /^client_payment_9_/);
  assert.strictEqual(wa.PREF_KEY, 'elos_client_payment_wa');
  // تنفيذ واحد: لا ملف خزنة منفصل، ولا خطافات safe.js في brand-scrub،
  // وحقن pos-parity في safe.html مرة واحدة من main.js.
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'src/owned-ui/safe/client-payment-wa.js')));
  const scrub = fs.readFileSync(path.join(__dirname, '..', 'src/main/brand-scrub.js'), 'utf8');
  assert.ok(!scrub.includes("rel === '/safe.js'"), 'لا خطافات واتساب مكررة في safe.js');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src/main/main.js'), 'utf8');
  assert.strictEqual((main.match(/pos-parity\.js/g) || []).length, 2, 'قائمة بيضاء + حقن واحد');
  assert.ok(main.includes("rel === '/safe.html'"), 'الخزنة ضمن صفحات pos-parity');
  const posParity = fs.readFileSync(
    path.join(__dirname, '..', 'src/owned-ui/pos-parity/pos-parity.js'), 'utf8');
  assert.strictEqual((posParity.match(/depositClientWhatsapp/g) || []).length >= 1, true);
});

// ── D1d تقرير المدة ──────────────────────────────────────────────────
test('D1d: تبويبة المدة وقت التقديم (تنفيذ واحد) وتقرير المدة من الباك إند', async () => {
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'src/owned-ui/transfers/report-range.js')),
    'لا overlay مدة مكرر');
  const html = fixVendorRuntime(scrubBrand(fs.readFileSync(
    path.join(__dirname, '..', 'src/renderer/transfers.html'), 'utf8')), '/transfers.html');
  for (const needle of ['data-m="range"', 'مدة (من يوم ليوم)', 'id="twRepFrom"', 'id="twRepTo"', 'twRepRangeBox']) {
    assert.ok(html.includes(needle), needle);
  }
  assert.strictEqual((html.match(/id="twRepRangeBox"/g) || []).length, 1, 'صندوق مدة واحد');
  const js = fixVendorRuntime(scrubBrand(fs.readFileSync(
    path.join(__dirname, '..', 'src/renderer/transfers.js'), 'utf8')), '/transfers.js');
  assert.ok(js.includes('function twRepLoadRange()'));
  assert.ok(js.includes("transfers-daily-report?from=' + encodeURIComponent(f) + '&to=' + encodeURIComponent(t)"));
  assert.ok(js.includes("n.mode === 'range'"), 'عنوان المدة من X إلى Y');
  assert.doesNotThrow(() => new Function(js));
  await fresh(async ({ call }) => {
    const r = await call('transfers-daily-report?from=2026-12-01&to=2026-12-17');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.mode, 'range');
    assert.strictEqual(r.body.date_from, '2026-12-01');
    assert.strictEqual(r.body.date_to, '2026-12-17');
    const bad = await call('transfers-daily-report?from=2026-12-17&to=2026-12-01');
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(Object.keys(bad.body), ['error'], 'مغلّف القسم');
  });
});

// ── حقن الواجهات والتحويلات وقت التقديم ──────────────────────────────
test('D1: الحقن في main.js والتحويلات تطبّق على ملفات البائع وتصحّ نحويًا', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src/main/main.js'), 'utf8');
  for (const [page, script] of [
    ['/repairs.html', 'repair-quick.js'], ['/repair-parts.html', 'repair-archive.js'],
  ]) {
    assert.ok(main.includes(`'${page}': '${script}'`), `${page} ← ${script}`);
    assert.ok(main.includes(`'${script}':`), `${script} في القائمة البيضاء`);
  }
  for (const f of ['repairs.js', 'repair-parts.js', 'transfers.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/renderer', f), 'utf8');
    const out = fixVendorRuntime(scrubBrand(src), '/' + f);
    assert.notStrictEqual(out, scrubBrand(src), `${f} تحوّل فعلًا`);
    assert.doesNotThrow(() => new Function(out), `${f} سليم نحويًا بعد التحويل`);
  }
  const repairs = fixVendorRuntime(
    fs.readFileSync(path.join(__dirname, '..', 'src/renderer/repairs.js'), 'utf8'), '/repairs.js');
  assert.ok(!/cost <= 0\.005 && paid <= 0\.005/.test(repairs), 'لا شرط عربون قديم');
  assert.strictEqual((repairs.match(/\(عربون /g) || []).length, 4, 'أربعة مواضع عربون');
});

// ── D2 فترات الحضور وشفت المستخدم ────────────────────────────────────
test('D2: attendance-sessions CRUD + عزل فرع + تحقق خام', async () => {
  await fresh(async ({ d, call }) => {
    const att = await call('employee-attendance-add', 'POST', {
      employee_id: 1, date: '2026-12-17', check_in: '09:00',
    });
    assert.strictEqual(att.status, 200, JSON.stringify(att.body));
    const attId = att.body.id || d.prepare('SELECT id FROM employee_attendance LIMIT 1').get().id;

    const add = await call('attendance-session-add', 'POST', {
      attendance_id: attId, check_in: '09:00', check_out: '13:00',
    });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));
    assert.strictEqual(add.body.ok, true);
    const add2 = await call('attendance-session-add', 'POST', { attendance_id: attId, check_in: '14:00' });
    assert.strictEqual(add2.status, 200);

    const list = await call(`attendance-sessions?attendance_id=${attId}`);
    assert.strictEqual(list.status, 200);
    assert.strictEqual(list.body.length, 2);
    assert.deepStrictEqual(list.body.map((s) => s.session_number), [1, 2]);

    const upd = await call(`attendance-session-update/${add.body.id}`, 'POST', { check_in: '09:00', check_out: '13:30', notes: 'تمام' });
    assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));
    assert.strictEqual(d.prepare('SELECT check_out FROM attendance_sessions WHERE id = ?').get(add.body.id).check_out, '13:30');

    const del = await call(`attendance-session-delete/${add2.body.id}`, 'POST', {});
    assert.strictEqual(del.status, 200);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM attendance_sessions').get().c, 1);

    const bad = await call('attendance-session-add', 'POST', { attendance_id: 'x', check_in: '09:00' });
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(bad.body, { __raw: 'invalid_attendance_id' });
    const noCheckIn = await call('attendance-session-add', 'POST', { attendance_id: attId });
    assert.deepStrictEqual(noCheckIn.body, { __raw: 'check_in_required' });

    // عزل فرع: سجل حضور فرع آخر لا يُلمس ولا يُرى
    d.prepare("INSERT INTO employees (name, status, hire_date, branch_id) VALUES ('فرع تاني', 'active', '2026-01-01', 2)").run();
    const otherEmp = d.prepare("SELECT id FROM employees WHERE branch_id = 2").get().id;
    d.prepare("INSERT INTO employee_attendance (employee_id, date, check_in, branch_id) VALUES (?, '2026-12-17', '09:00', 2)").run(otherEmp);
    const otherAtt = d.prepare('SELECT id FROM employee_attendance WHERE branch_id = 2').get().id;
    const cross = await call('attendance-session-add', 'POST', { attendance_id: otherAtt, check_in: '09:00' });
    assert.strictEqual(cross.status, 404);
    const crossList = await call(`attendance-sessions?attendance_id=${otherAtt}`);
    assert.deepStrictEqual(crossList.body, []);
  });
});

test('D2: user-shift open/current/ledger + تكرار الفتح + ملخص الدرج', async () => {
  await fresh(async ({ d, call }) => {
    const none = await call('user-shift/current');
    assert.deepStrictEqual(none.body, { shift: null, has_open_shift: false });
    assert.deepStrictEqual((await call('user-shift/ledger')).body, { ledger: [], shift_id: null });

    const bad = await call('user-shift/open', 'POST', { opening_balance: -5 });
    assert.strictEqual(bad.status, 400);

    const open = await call('user-shift/open', 'POST', { opening_balance: 500 });
    assert.strictEqual(open.status, 200, JSON.stringify(open.body));
    assert.strictEqual(open.body.ok, true);
    assert.match(open.body.message, /تم فتح الشفت بنجاح برصيد افتتاحي 500 ج\.م/);

    const dup = await call('user-shift/open', 'POST', { opening_balance: 100 });
    assert.strictEqual(dup.status, 400);
    assert.match(dup.body.error, /لديك شفت مفتوح بالفعل/);

    const userId = d.prepare('SELECT user_id FROM user_shifts WHERE id = ?').get(open.body.shift_id).user_id;
    d.prepare(`INSERT INTO cash_ledger (kind, amount, wallet_type, user_id, shift_id, ref, branch_id)
               VALUES ('in', 1000, 'cash', ?, ?, 'sale', 1)`).run(userId, open.body.shift_id);
    d.prepare(`INSERT INTO cash_ledger (kind, amount, wallet_type, user_id, shift_id, ref, branch_id)
               VALUES ('out', 200, 'cash', ?, ?, 'withdraw', 1)`).run(userId, open.body.shift_id);

    const cur = await call('user-shift/current');
    assert.strictEqual(cur.body.has_open_shift, true);
    assert.strictEqual(cur.body.shift.id, open.body.shift_id);
    assert.strictEqual(Number(cur.body.summary.sales_total), 1000);
    assert.strictEqual(Number(cur.body.summary.sales_cash), 1000);
    assert.strictEqual(Number(cur.body.summary.withdraws_total), 200);

    const ledger = await call('user-shift/ledger');
    assert.strictEqual(ledger.body.shift_id, open.body.shift_id);
    assert.strictEqual(ledger.body.ledger.length, 2);
  });
});

// ── D3 حدود محافظ التحويلات ──────────────────────────────────────────
test('D3: حدود المحافظ المزروعة 0/200k/400k والمتبقي الشهري', async () => {
  await fresh(async ({ d, call }) => {
    const rows = d.prepare('SELECT name, type, limit_monthly FROM transfer_wallets ORDER BY sort_order').all();
    assert.deepStrictEqual(rows.map((r) => [r.name, r.limit_monthly]), [
      ['كاش التحويلات', 0], ['فودافون كاش', 200000], ['انستاباي', 400000],
      ['اتصالات كاش', 200000], ['أورنج كاش', 200000],
    ]);
    const list = await call('transfer-wallets');
    assert.strictEqual(list.status, 200, JSON.stringify(list.body));
    const wallets = Array.isArray(list.body) ? list.body : list.body.wallets;
    const voda = wallets.find((w) => w.name === 'فودافون كاش');
    assert.strictEqual(Number(voda.remaining_monthly), 200000);
  });
});

test('D3: ترحيل مرة واحدة لصفوف مزروعة قديمة بحد صفر، واختيار المستخدم لا يُدهس', async () => {
  await fresh(async ({ d, ctx }) => {
    d.prepare("DELETE FROM settings WHERE key = 'transferWalletLimitsSeededV1'").run();
    d.prepare('UPDATE transfer_wallets SET limit_monthly = 0').run();
    d.prepare("INSERT INTO transfer_wallets (name, type, limit_monthly, sort_order) VALUES ('محفظتي', 'mobile_wallet', 0, 9)").run();
    ctx.slice.provision();
    const get = (name) => d.prepare('SELECT limit_monthly FROM transfer_wallets WHERE name = ?').get(name).limit_monthly;
    assert.strictEqual(get('فودافون كاش'), 200000);
    assert.strictEqual(get('انستاباي'), 400000);
    assert.strictEqual(get('كاش التحويلات'), 0);
    assert.strictEqual(get('محفظتي'), 0, 'محفظة مستخدم بلا حد تبقى');
    // بعد العلامة: صفر مقصود لا يُصلَح ثانية
    d.prepare("UPDATE transfer_wallets SET limit_monthly = 0 WHERE name = 'فودافون كاش'").run();
    ctx.slice.provision();
    assert.strictEqual(get('فودافون كاش'), 0);
  });
});

// ── D5 فعل خاطئ 404 + D8 مغلّف ───────────────────────────────────────
test('D5: فعل خاطئ على مسارات القسم 404 Route not found، والمجهول 501 صريح', async () => {
  await fresh(async ({ call }) => {
    for (const route of [
      'safe-transaction-add', 'safe-transaction-delete', 'safe-transfer-add',
      'safe-month-close', 'safe-to-drawer-transfer', 'transfer-create',
      'transfer-wallet', 'transfers-close-shift', 'wallet-sms-resolve',
      'repair-part-sale', 'repair-track/enable', 'bank-accounts/sync-wallets',
      'attendance-session-add', 'user-shift/open',
      'maintenance', 'repair', 'repairTickets', 'help', 'archive',
    ]) {
      const r = await call(route, 'GET');
      assert.strictEqual(r.status, 404, `${route}: ${JSON.stringify(r.body)}`);
      assert.strictEqual(r.body.error, `Route not found: ${route.toLowerCase()}`);
    }
    const unknown = await call('totally-unknown-route-xyz', 'GET');
    assert.strictEqual(unknown.status, 501, 'المجهول حقًا يبقى 501 لا نجاح وهمي');
  });
});

test('D5/D8: repairs حرفي بلا معرّف نص خام، وأخطاء القسم {error} وحده', async () => {
  await fresh(async ({ call }) => {
    for (const route of ['repairs/open-day', 'repairs/pay-tech-commission', 'repairs/shift-expense',
      'repairs/shift-fund', 'repairs/shift-supplier-payment', 'repairs/client-batch-payment',
      'repairs/by-barcode']) {
      const r = await call(route, 'GET');
      assert.strictEqual(r.status, 400, route);
      assert.deepStrictEqual(r.body, { __raw: 'معرف التذكرة غير صحيح' }, route);
    }
    const neg = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: -5 });
    assert.strictEqual(neg.status, 400);
    assert.deepStrictEqual(neg.body, { __raw: 'invalid_amount' });
    const emptyTicket = await call('repairs', 'POST', {});
    assert.strictEqual(emptyTicket.status, 400);
    assert.ok(emptyTicket.body.__raw, 'اسم العميل مطلوب نص خام كما الأصل');
    const emptyPart = await call('repair-parts', 'POST', {});
    assert.strictEqual(emptyPart.status, 400);
    assert.ok(emptyPart.body.__raw);
  });
});

// ── D6 سحب شريك فوق الخزنة ───────────────────────────────────────────
test('D6: سحب شريك فوق رصيد الخزنة 400 بلا كتابة جزئية', async () => {
  await fresh(async ({ d, call }) => {
    const add = await call('partners-add', 'POST', { name: 'شريك', share_percentage: 50, investment_amount: 1000 });
    assert.strictEqual(add.status, 200, JSON.stringify(add.body));
    const pid = add.body.id || d.prepare('SELECT id FROM partners LIMIT 1').get().id;
    const before = {
      tx: d.prepare('SELECT COUNT(*) c FROM partner_transactions').get().c,
      safe: d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c,
    };
    const over = await call('partner-transaction-add', 'POST', {
      partner_id: pid, type: 'withdrawal', amount: 999999,
    });
    assert.strictEqual(over.status, 400, JSON.stringify(over.body));
    assert.match(over.body.error, /رصيد الخزنة غير كافٍ/);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM partner_transactions').get().c, before.tx);
    assert.strictEqual(d.prepare('SELECT COUNT(*) c FROM safe_transactions').get().c, before.safe);
    // سحب في حدود الرصيد يمر
    const ok = await call('partner-transaction-add', 'POST', {
      partner_id: pid, type: 'withdrawal', amount: 400,
    });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  });
});

// ── D7 نطاق كشف التكرار ──────────────────────────────────────────────
test('D7: إيداع يدوي مطابق لرجل تقفيل بنوع محفظة واحد يُمسك تكرارًا', async () => {
  await fresh(async ({ d, call }) => {
    // رجل تقفيل يومية صيانة بمحفظة مختلفة المعرّف عن الافتراضية
    const otherWallet = d.prepare(
      "INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES ('كاش تاني', 'cash', 0, 1, 1)"
    ).run().lastInsertRowid;
    d.prepare(`INSERT INTO safe_transactions (type, amount, category, wallet_type, wallet_id, branch_id)
               VALUES ('deposit', 1000, 'repair_day_close', 'cash', ?, 1)`).run(otherWallet);
    const dup = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 1000, wallet_type: 'cash' });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
    assert.strictEqual(dup.body.duplicate, true);
    assert.ok(dup.body.existing_id);
    // نوع محفظة مختلف لا يُمسك
    const other = await call('safe-transaction-add', 'POST', { type: 'deposit', amount: 1000, wallet_type: 'mobile_wallet' });
    assert.strictEqual(other.status, 200, JSON.stringify(other.body));
  });
});

// ── لقطة أخيرة: مال/تذاكر/رواتب/شركاء ────────────────────────────────
test('لقطة أخيرة: صيانة فورية + تحصيل عميل + راتب + شريك — أرقام نهائية متسقة', async () => {
  await fresh(async ({ d, call }) => {
    await call('safe-transaction-add', 'POST', {
      type: 'deposit', amount: 20000, wallet_type: 'cash', skip_duplicate_check: true,
    });
    const api = async (endpoint, options) => {
      const r = await call(endpoint, options.method, JSON.parse(options.body));
      if (r.status !== 200) throw new Error(`API error: ${r.status} - ${JSON.stringify(r.body)}`);
      return r.body;
    };
    const quickOut = await quick.runQuick(api, { device: 'A55 — شاشة', customer: 'زبون', cost: 1500, method: 'cash' });
    assert.strictEqual(quickOut.ok, true, JSON.stringify(quickOut));

    const pay = await call('clients-payment', 'POST', {
      client_id: 1, amount: 400, payment_method: 'cash', wallet_type: 'cash',
    });
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));
    assert.strictEqual(Number(pay.body.new_balance), 600);

    const salary = await call('employee-salary-add', 'POST', {
      employee_id: 1, month: '12', year: 2026, base_salary: 5000, bonus: 500, deductions: 300,
    });
    assert.strictEqual(salary.status, 200, JSON.stringify(salary.body));
    const salaryId = salary.body.id || d.prepare('SELECT id FROM employee_salaries LIMIT 1').get().id;
    const paidSalary = await call(`employee-salary-pay/${salaryId}`, 'POST', {});
    assert.strictEqual(paidSalary.status, 200, JSON.stringify(paidSalary.body));
    const doublePay = await call(`employee-salary-pay/${salaryId}`, 'POST', {});
    assert.notStrictEqual(doublePay.status, 200, 'لا دفع راتب مرتين');

    const partner = await call('partners-add', 'POST', { name: 'شريك', share_percentage: 25, investment_amount: 2000 });
    assert.strictEqual(partner.status, 200, JSON.stringify(partner.body));

    const t = d.prepare('SELECT status, total_cost FROM repair_tickets WHERE id = ?').get(quickOut.ticket.id);
    assert.strictEqual(t.status, 'delivered');
    assert.strictEqual(Number(d.prepare(
      "SELECT COALESCE(SUM(amount),0) s FROM safe_transactions WHERE reference_type = 'client_payment' AND reference_id = 1"
    ).get().s), 400, 'تحصيل العميل مقيّد في الخزنة');
    const sal = d.prepare('SELECT net_salary, payment_status FROM employee_salaries WHERE id = ?').get(salaryId);
    assert.strictEqual(Number(sal.net_salary), 5200);
    assert.strictEqual(sal.payment_status, 'paid');
    const partnerTx = d.prepare('SELECT COALESCE(SUM(amount),0) s FROM partner_transactions').get().s;
    assert.strictEqual(Number(partnerTx), 2000);
  });
});
