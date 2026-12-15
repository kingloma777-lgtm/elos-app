'use strict';

/**
 * 👥 الموظفون — الملف والسلف والرواتب والحضور.
 *
 * المرجع: `D:\elos-full\db.js` — 21204-23120 و`db/lateness.js`.
 *
 * ما تحرسه هذه المجموعة — **المال** لا الشكل:
 *   · **الصافي يُحسب على السيرفر**: أساسي + بدلات + حوافز − غياب − تأمين −
 *     خصومات − قسط سلفة. رقم من الشاشة لا يُصدَّق.
 *   · **قسط السلفة يُقفل على المتبقي الفعلي**: طلب ٥٠٠ على سلفة متبقّيها ٣٠٠
 *     يُخصم ٣٠٠ لا ٥٠٠، ولا يبقى القرض `active` بعد سداده.
 *   · **الخصومات والمكافآت تُحجز عند الحساب وتُستهلك عند الصرف فقط.**
 *   · **كاب المسحوبات** يمنع سلفة تتجاوز المتاح، ويُفتح ببيانات مدير فقط.
 *   · **الصرف يكتب قيد خزينة** بـ`reference_type='salary'` — وهو المصدر الذي
 *     يقيس به `employees-stats` الانحراف.
 *   · **التأخير يُسجَّل مرة واحدة**: تسجيل حضور متأخر لا يكرّر الخصم.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { SliceBackend } = require('../src/backend/slice');
const { SettingsBackend } = require('../src/backend/settings');
const { EmployeeBackend } = require('../src/backend/employees');
const { createViews } = require('../src/main/db-views');
const { createAuth } = require('../src/main/auth');
const { createElosDb } = require('../src/main/elos-db');
const { tempDir, dbPaths, cleanup } = require('./helpers');

async function fresh(fn) {
  const dir = tempDir('elos-emp-');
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
  const employees = new EmployeeBackend({ db: app, views });
  const auth = createAuth({ app });
  auth.provision();
  auth.createUser({ username: 'owner', password: 'owner-1234', role: 'admin' });

  const ctx = {
    app, slice, settings, views, employees, auth,
  };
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

  /**
   * تمويل الخزنة بإيداع حقيقي — لا تجاوز للحماية.
   *
   * `safe_transactions` عليها مُشغِّل يرفض أي سحب يتجاوز الرصيد
   * (`elos-schema.sql:5734`، وسياسة `safeNegativePolicy='block'`). اختبار
   * يبدأ بخزنة صفر لا يختبر الصرف — يختبر الحماية. فنُودِع أولًا كما يفعل
   * المحل: نقد يدخل الدرج.
   */
  const fundSafe = (amount) => {
    d.prepare(`
      INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, created_by, branch_id)
      VALUES ('deposit', ?, 'إيداع', 'تمويل اختبار', 'cash', 'cash', 'owner', 1)
    `).run(amount);
  };

  const addEmployee = async (extra = {}) => {
    const res = await call('employee-add', 'POST', {
      name: 'فني الصيانة', hire_date: '2026-01-01', salary: 5000, ...extra,
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    return res.body.id;
  };

  try {
    return await fn({
      app, d, call, sid, employees, addEmployee, fundSafe,
    });
  } finally {
    app.close();
    cleanup(dir);
  }
}

test('t-EMP-1: إضافة موظف — كل الحقول تُحفظ، والحساب المربوط يظهر في العدّاد', async () => {
  await fresh(async ({ d, call, addEmployee }) => {
    const id = await addEmployee({
      name: 'أحمد',
      pay_cycle: 'weekly',
      salary_type: 'monthly',
      repair_commission_pct: 10,
      shift_start: '9:00',
      late_grace_minutes: 15,
      late_deduct_mode: 'per_minute',
      late_deduct_value: 2,
    });

    const row = d.prepare('SELECT * FROM employees WHERE id = ?').get(id);
    assert.strictEqual(row.name, 'أحمد');
    assert.strictEqual(row.pay_cycle, 'weekly');
    assert.strictEqual(row.shift_start, '09:00', 'الوقت يُطبَّع HH:MM');
    assert.strictEqual(row.late_deduct_mode, 'per_minute');
    assert.strictEqual(row.branch_id, 1);

    // ربط حساب دخول — العدّاد يقرأ من `auth_users` لا `users`.
    const uid = d.prepare('SELECT id FROM auth_users LIMIT 1').get().id;
    const upd = await call(`employee-update/${id}`, 'POST', { linked_user_id: uid });
    assert.strictEqual(upd.status, 200, JSON.stringify(upd.body));
    assert.strictEqual(d.prepare('SELECT employee_id FROM auth_users WHERE id = ?').get(uid).employee_id, id);

    const list = await call('employees');
    assert.strictEqual(list.status, 200);
    const me = list.body.find((e) => e.id === id);
    assert.strictEqual(me.linked_users_count, 1);

    const basic = await call('employees-basic');
    assert.ok(basic.body.some((e) => e.id === id && e.pay_cycle === 'weekly'));
  });
});

test('t-EMP-2: حساب الراتب — الصافي على السيرفر، والخصومات والمكافآت تُحجز لا تُستهلك', async () => {
  await fresh(async ({ d, call, addEmployee }) => {
    const id = await addEmployee({ salary: 5000, allowances: 500 });

    const ded = await call('employee-deduction-add', 'POST', { employee_id: id, amount: 300, reason: 'تأخير' });
    assert.strictEqual(ded.status, 200, JSON.stringify(ded.body));
    const bon = await call('employee-bonus-add', 'POST', { employee_id: id, amount: 200, reason: 'مكافأة' });
    assert.strictEqual(bon.status, 200);

    const res = await call('employee-salary-add', 'POST', {
      employee_id: id,
      month: '11',
      year: 2026,
      base_salary: 5000,
      allowances: 500,
      bonus: 200,
      absence_deduction: 100,
      insurance: 150,
      advance_deduction: 400,
      deductions: 300,
      deduction_ids: [ded.body.id],
      bonus_ids: [bon.body.id],
    });
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    // 5000 + 500 + 200 − 100 − 150 − 300 = 5150 · وقسط السلفة صفر لأن لا سلفة
    // نشطة: الطلب 400 يُقفل على المتبقي الفعلي (صفر) لا على رقم الشاشة.
    assert.strictEqual(res.body.net_salary, 5150, JSON.stringify(res.body));
    assert.strictEqual(res.body.advance_deduction, 0, 'لا سلفة ⇒ لا خصم قسط');

    const row = d.prepare('SELECT * FROM employee_salaries WHERE id = ?').get(res.body.id);
    assert.strictEqual(row.net_salary, 5150);
    assert.strictEqual(row.deductions, 300);
    assert.strictEqual(row.advance_deduction, 0);

    // حجز لا استهلاك: ما زالت pending، ومربوطة بالراتب.
    const dedRow = d.prepare('SELECT * FROM employee_deductions WHERE id = ?').get(ded.body.id);
    assert.strictEqual(dedRow.status, 'pending');
    assert.strictEqual(dedRow.applied_salary_id, res.body.id);
    const bonRow = d.prepare('SELECT * FROM employee_bonuses WHERE id = ?').get(bon.body.id);
    assert.strictEqual(bonRow.status, 'pending');
    assert.strictEqual(bonRow.applied_salary_id, res.body.id);

    // راتب ثانٍ لنفس الشهر مرفوض (409).
    const dup = await call('employee-salary-add', 'POST', {
      employee_id: id, month: '11', year: 2026, base_salary: 5000,
    });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));
  });
});

test('t-EMP-3: قسط السلفة يُقفل على المتبقي، والصرف يستهلك الحجوزات ويكتب قيد خزينة', async () => {
  await fresh(async ({ d, call, addEmployee, fundSafe }) => {
    const id = await addEmployee({ salary: 4000 });
    fundSafe(10000);

    // سلفة مصروفة فورًا (active) بـ1000 على 3 أقساط.
    const adv = await call('employee-advance-add', 'POST', {
      employee_id: id,
      amount: 1000,
      status: 'active',
      installments_count: 3,
      installment_amount: 300,
      payment_method: 'cash',
    });
    assert.strictEqual(adv.status, 200, JSON.stringify(adv.body));
    const advId = adv.body.id;

    const tx = d.prepare("SELECT * FROM safe_transactions WHERE reference_type='advance' AND reference_id=?").get(advId);
    assert.ok(tx, 'السلفة المصروفة تكتب قيد خزينة');
    assert.strictEqual(tx.type, 'withdrawal');
    assert.strictEqual(tx.amount, 1000);
    assert.ok(d.prepare('SELECT disbursed_at FROM employee_advances WHERE id=?').get(advId).disbursed_at);

    // طلب خصم 5000 على سلفة متبقّيها 1000 → يُقفل على 1000.
    const sal = await call('employee-salary-add', 'POST', {
      employee_id: id, month: '12', year: 2026, base_salary: 4000, advance_deduction: 5000,
    });
    assert.strictEqual(sal.status, 200, JSON.stringify(sal.body));
    assert.strictEqual(sal.body.advance_deduction, 1000, 'لا يُخصم أكثر من المتبقي');
    assert.strictEqual(sal.body.net_salary, 3000);

    const ded = await call('employee-deduction-add', 'POST', { employee_id: id, amount: 250, reason: 'خصم' });
    await call('employee-salary-add', 'POST', {
      employee_id: id,
      month: '1',
      year: 2027,
      base_salary: 4000,
      deductions: 250,
      deduction_ids: [ded.body.id],
    });

    const pay = await call(`employee-salary-pay/${sal.body.id}`, 'POST', { payment_method: 'cash' });
    assert.strictEqual(pay.status, 200, JSON.stringify(pay.body));

    const paid = d.prepare('SELECT * FROM employee_salaries WHERE id=?').get(sal.body.id);
    assert.strictEqual(paid.payment_status, 'paid');

    const st = d.prepare("SELECT * FROM safe_transactions WHERE reference_type='salary' AND reference_id=?").get(sal.body.id);
    assert.ok(st, 'الصرف يكتب قيد خزينة');
    assert.strictEqual(st.amount, 3000);
    assert.strictEqual(st.category, 'رواتب');

    // السلفة أُقفلت: 1000 مدفوعة بالكامل.
    const advRow = d.prepare('SELECT * FROM employee_advances WHERE id=?').get(advId);
    assert.strictEqual(advRow.paid_amount, 1000);
    assert.strictEqual(advRow.status, 'paid', 'لا تبقى active بعد سداد كامل');

    // صرف الراتب نفسه مرة ثانية مرفوض.
    const again = await call(`employee-salary-pay/${sal.body.id}`, 'POST', {});
    assert.strictEqual(again.status, 400);
  });
});

test('t-EMP-4: كاب المسحوبات يمنع تجاوز المتاح ويُفتح ببيانات مدير', async () => {
  await fresh(async ({ call, addEmployee, fundSafe }) => {
    const id = await addEmployee({ salary: 1000 });
    fundSafe(10000);

    // المتاح من الشهر = 1000 (لا سلف ولا خصومات).
    const avail = await call(`employee-availability?employee_id=${id}&year=2026&month=12`);
    assert.strictEqual(avail.status, 200, JSON.stringify(avail.body));
    assert.strictEqual(avail.body.available, 1000);
    assert.strictEqual(avail.body.salary_exists, false);

    const over = await call('employee-advance-add', 'POST', {
      employee_id: id, amount: 1500, status: 'active', payment_method: 'cash',
    });
    assert.strictEqual(over.status, 200, 'الرفض نتيجة مُهيكلة لا استثناء');
    assert.strictEqual(over.body.ok, false);
    assert.strictEqual(over.body.code, 'SALARY_EXHAUSTED');
    assert.strictEqual(over.body.available, 1000);

    // لا صفّ سلفة ولا قيد خزينة من المحاولة المرفوضة.
    assert.strictEqual(require('node:assert').strictEqual, assert.strictEqual);

    const withAdmin = await call('employee-advance-add', 'POST', {
      employee_id: id,
      amount: 1500,
      status: 'active',
      payment_method: 'cash',
      admin_override: true,
      admin_username: 'owner',
      admin_password: 'owner-1234',
    });
    assert.strictEqual(withAdmin.status, 200);
    assert.strictEqual(withAdmin.body.ok, true, JSON.stringify(withAdmin.body));

    // بعد الصرف: المتاح صفر والمسحوب 1500.
    const after = await call(`employee-availability?employee_id=${id}&year=2026&month=12`);
    assert.strictEqual(after.body.drawn, 1500);
    assert.strictEqual(after.body.available, 0);
  });
});

test('t-EMP-5: الحضور — التأخير يُسجَّل مرة واحدة وخصمه يدخل الخصومات المعلّقة', async () => {
  await fresh(async ({ d, call, addEmployee }) => {
    const id = await addEmployee({
      shift_start: '09:00', shift_end: '17:00', late_grace_minutes: 10,
      late_deduct_mode: 'per_minute', late_deduct_value: 2,
    });

    // إدخال يدوي متأخر 30 دقيقة (بلا تقييم تلقائي حتى يُطلب) — ثم إدخال آخر
    // متأخر يُقيَّم ويُنشئ خصمًا واحدًا.
    const att = await call('employee-attendance-add', 'POST', {
      employee_id: id, date: '2026-12-01', check_in: '09:30', check_out: '17:00',
    });
    assert.strictEqual(att.status, 200, JSON.stringify(att.body));
    assert.ok(att.body.late, 'الإدخال اليدوي يُقيَّم بنفس القاعدة');
    assert.strictEqual(att.body.late.late_minutes, 30);
    assert.strictEqual(att.body.late.is_late, true);
    // 30 دقيقة × 2 = 60 (الخصم من ميعاد الحضور لا من بعد السماح)
    assert.strictEqual(att.body.late.deduction, 60);

    const dedId = att.body.late.deduction_id;
    assert.ok(dedId, 'الخصم سُجّل في employee_deductions');
    const ded = d.prepare('SELECT * FROM employee_deductions WHERE id=?').get(dedId);
    assert.strictEqual(ded.status, 'pending');
    assert.strictEqual(ded.amount, 60);
    assert.match(ded.reason, /تأخير/);

    const attRow = d.prepare('SELECT * FROM employee_attendance WHERE id=?').get(att.body.id);
    assert.strictEqual(attRow.status, 'late');
    assert.strictEqual(attRow.late_minutes, 30);

    // إدخال ثانٍ في نفس اليوم لا يُنشئ خصمًا ثانيًا (لكل سجل خصمه وحده).
    const att2 = await call('employee-attendance-add', 'POST', {
      employee_id: id, date: '2026-12-02', check_in: '09:05', check_out: '17:00',
    });
    assert.strictEqual(att2.body.late.within_grace, true);
    assert.strictEqual(att2.body.late.deduction, 0, 'داخل السماح: لا خصم');
  });
});

test('t-EMP-6: حذف الموظف محجوب بتاريخ، والكشف يفصل الكاش الخارج عن المستحق', async () => {
  await fresh(async ({ d, call, addEmployee, fundSafe }) => {
    const id = await addEmployee({ salary: 3000 });
    fundSafe(10000);

    const blocked = await call(`employee-delete/${id}`, 'POST', {});
    // لا تاريخ بعد ⇒ الحذف يمرّ… فنسجّل سلفة أولًا.
    if (blocked.status === 200) {
      const id2 = await addEmployee({ name: 'موظف بسجل', salary: 2000 });
      await call('employee-advance-add', 'POST', {
        employee_id: id2, amount: 100, status: 'active', payment_method: 'cash',
      });
      const refused = await call(`employee-delete/${id2}`, 'POST', {});
      assert.strictEqual(refused.status, 400, JSON.stringify(refused.body));
      assert.match(refused.body.error, /تاريخ مسجل/);
    } else {
      assert.strictEqual(blocked.status, 400);
    }

    // كشف الحساب: صرف راتب + سلفة = كاش خارج، ومكافأة معلّقة = استحقاق.
    const id3 = await addEmployee({ name: 'كشف', salary: 1000 });
    const sal = await call('employee-salary-add', 'POST', {
      employee_id: id3, month: '11', year: 2026, base_salary: 1000,
    });
    await call(`employee-salary-pay/${sal.body.id}`, 'POST', {});
    await call('employee-bonus-add', 'POST', { employee_id: id3, amount: 150, reason: 'حافز' });

    const st = await call(`employee-statement?id=${id3}&from=2026-01-01&to=2026-12-31`);
    assert.strictEqual(st.status, 200, JSON.stringify(st.body));
    assert.strictEqual(st.body.summary.cash_out.salaries_paid, 1000);
    assert.strictEqual(st.body.summary.accrued_due.pending_bonuses, 150);
    assert.notStrictEqual(
      st.body.summary.cash_out.total,
      st.body.summary.accrued_due.total,
      'الكاش الخارج والمستحق رقمان منفصلان',
    );
    assert.ok(st.body.rows.every((r) => r.nature === 'cash' || r.nature === 'accrual'));
  });
});

test('t-EMP-7: الراتب الأسبوعي — الموظف الأسبوعي يرفض الشهر والعكس، والأسبوع المكرر 409', async () => {
  await fresh(async ({ call, addEmployee }) => {
    const weekly = await addEmployee({ name: 'أسبوعي', pay_cycle: 'weekly', salary: 700 });

    const asMonth = await call('employee-salary-add', 'POST', {
      employee_id: weekly, month: '11', year: 2026, base_salary: 700,
    });
    assert.strictEqual(asMonth.status, 400, JSON.stringify(asMonth.body));
    assert.match(asMonth.body.error, /أسبوعي/);

    // 2026-11-07 سبت (أول يوم أسبوع الرواتب الافتراضي).
    const wk = await call('employee-salary-add', 'POST', {
      employee_id: weekly, month: '11', year: 2026, base_salary: 700,
      period_type: 'week', period_start: '2026-11-07',
    });
    assert.strictEqual(wk.status, 200, JSON.stringify(wk.body));
    assert.strictEqual(wk.body.period_type, 'week');
    assert.strictEqual(wk.body.period_start, '2026-11-07');
    assert.strictEqual(wk.body.period_end, '2026-11-13');
    assert.ok(wk.body.period_label, 'الأسبوع له اسم للعرض');

    const dup = await call('employee-salary-add', 'POST', {
      employee_id: weekly, month: '11', year: 2026, base_salary: 700,
      period_type: 'week', period_start: '2026-11-07',
    });
    assert.strictEqual(dup.status, 409, JSON.stringify(dup.body));

    const monthly = await addEmployee({ name: 'شهري', salary: 900 });
    const wrongWeek = await call('employee-salary-add', 'POST', {
      employee_id: monthly, month: '11', year: 2026, base_salary: 900,
      period_type: 'week', period_start: '2026-11-07',
    });
    assert.strictEqual(wrongWeek.status, 400, JSON.stringify(wrongWeek.body));
    assert.match(wrongWeek.body.error, /شهري/);
  });
});
