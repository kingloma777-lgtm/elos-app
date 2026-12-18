'use strict';

/**
 * 👥 الموظفون — الملف والسلف والرواتب والحضور والعمولات والتارجت.
 *
 * المرجع: `D:\elos-full\db.js` — 21204 (employees-basic) · 21209 (employees) ·
 * 21250 (statement) · 21383 (salaries) · 21417 (salary-add) · 21716
 * (salary-delete) · 21740/21750/21785 (salary deductions) · 21813 (attendance)
 * · 21867 (clock) · 21903 (attendance-add) · 22014 (attendance-delete) ·
 * 22028 (stats) · 22107 (advances) · 22137 (availability) · 22146
 * (advance-add) · 22306-22340 (approve/reject/pay/delete) · 22367-22485
 * (deductions/bonuses/apply) · 22485-22556 (vacations) · 22557 (salary-pay) ·
 * 22656 (update) · 22815 (day-summary) · 22900 (sales-summary) · 22962
 * (delete) · 22988 (add).
 *
 * ومساعدات الملف في الأصل: `db.js:1207` (computeEmployeeSalesTotal) · `1305`
 * (getEmployeeMonthAvailability) · `1414-1450` (payrollWeekStart/salaryMonthKeys/
 * isLiveSalaryId) · `1452` (getEmployeeWeekAvailability) · `522` (shiftTimeOrNull)
 * · `527` (applyLatenessOnCheckIn) · `db/lateness.js` (المعادلة، منقولة إلى
 * `src/backend/lateness.js`).
 *
 * ═══ القواعد التي يقوم عليها الملف ═══
 *   • **الصافي يُحسب هنا لا في الواجهة.** أي رقم يصل من الشاشة قابل للتلاعب،
 *     والصافي هو ما يخرج من الخزنة.
 *   • **الخصومات والمكافآت المعلّقة تُحجز ولا تُستهلك عند الحساب** — تُستهلك
 *     عند الصرف. حجزٌ بلا استهلاك يعني خصمًا يُحسب مرتين؛ واستهلاكٌ بلا حجز
 *     يعني خصمًا يضيع.
 *   • **قسط السلفة يُقفل على المتبقي الفعلي** لا على الرقم المطلوب: قرض ١٠٠٠
 *     على ٣ أقساط كان يبقى `active` بعد الثالث ويُخصم قسط رابع.
 *   • **العمولات تُحجز بالراتب لا بالشهر** (`applied_salary_id`): عمولة تسجّلت
 *     بعد حساب الراتب لا تُعلَّم «مصروفة» بلا أن تدخل في أي مبلغ.
 *   • **كاب المسحوبات** يُقرأ من `_availability` — نفس الدالة التي يقرأ منها
 *     كشف الحساب، وإلا قال الكشف رقمًا والحارس رقمًا آخر.
 *   • **الربط بحساب الدخول على `auth_users.employee_id`** لا `users.employee_id`:
 *     حسابات هذا المنتج في `auth_users` (المرحلة 13)، و`users` تبقى فارغة.
 *     لو قُرئت `users` لعاد كل موظف بلا حساب مربوط، ولما سقطت مبيعاته من
 *     التارجت والعمولة بلا أن يشتكي أحد.
 */

const {
  ValidationError, NotFoundError, ConflictError,
} = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, moneyEpsilon, roundMoney, isValidMoney } = require('./money');
const { deleteWithTombstones } = require('./cloud-tombstones');
const {
  num, reqStr, posInt, sanitizeText, sanitizeEnum,
} = require('./text');
const { currentBranchId, readSetting } = require('./settings');
const lateness = require('./lateness');
const { ensureWalletId } = require('./wallet-guard');
const PayWeek = require('../renderer/js/pay-week.js');

/** أسماء الشهور العربية — صيغة `month` القديمة في الصفوف (db.js:1417). */
const AR_MONTHS = Object.freeze([
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
]);

/** `db.js:522` — HH:MM أو null. */
function shiftTimeOrNull(v) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '').trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${String(Number(m[1])).padStart(2, '0')}:${m[2]}`;
}

/** `db.js:1430` — صيغ عمود month المتسجلة لشهر (رقم/رقم بصفر/اسم عربي). */
function salaryMonthKeys(month) {
  const m = Number(month);
  return [String(m), String(m).padStart(2, '0'), AR_MONTHS[m - 1] || String(m)];
}

/** `stats.isoDate` — تاريخ صالح أو null (لا نُبنى استعلامًا بتاريخ غير صالح). */
function isoDateOrNull(v) {
  const s = String(v == null ? '' : v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

class EmployeeBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الموظفين');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  /** فرع الجهاز/المستخدم المربوط — views.currentBranch يحترم تجاوز الجلسة. */
  _branch() {
    if (this.views && typeof this.views.currentBranch === 'function') {
      return Number(this.views.currentBranch()) || 1;
    }
    return Number(currentBranchId(this.conn)) || 1;
  }

  /** هل الجهاز في الفرع الرئيسي — `isHqDevice()` (db.js:286). */
  _isHq() {
    if (this.views && typeof this.views.isHq === 'function') return Boolean(this.views.isHq());
    try {
      const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(this._branch());
      return Boolean(row && row.is_hq);
    } catch (_e) { return false; }
  }

  /**
   * بوابة فرع الموظف (Batch15 security): الأصل يقرأ/يعدّل أي موظف بالمعرّف
   * من أي فرع (مرتب/رقم قومي/عمولات). عندنا: فرعنا، أو جهاز رئيسي
   * (إشراف HQ كما في branchScope) — وغير ذلك «غير موجود» بلا كشف وجود.
   */
  _gateEmployee(emp, route) {
    if (!emp || (Number(emp.branch_id) !== this._branch() && !this._isHq())) {
      throw new NotFoundError(route, 'employee', 'الموظف غير موجود');
    }
    return emp;
  }

  /** `branchScope(alias, url)` — db.js:348. */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** `ownBranchOnly(alias)` — db.js:381: فرع الجهاز وحده، بلا نطاق عرض. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** 🔒 موظف فرع الجهاز وحده للكتابة — الأصل بلا فحص في add (تسريب عبر الفروع). */
  _ownEmployeeOr404(route, empId) {
    const emp = this.conn.prepare(
      `SELECT id FROM employees WHERE ${this._own('')} AND id = ?`,
    ).get(empId);
    // Audit-B: المجهول كان يسقط على FK فيردّ 500 خامًا — 404 نظيف للكل.
    if (!emp) throw new NotFoundError(route, empId, 'الموظف غير موجود');
    return emp;
  }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  _eps() { return moneyEpsilon(this._dp()); }

  _r2(v) { return roundMoney(Number(v) || 0, this._dp()); }

  /** معرّف مستخدم صالح لعمود `audit_log.user_id` (FK على `users`). */
  _userIdOrNull(userId) {
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    return this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id) ? id : null;
  }

  _audit(action, details, userId) {
    try {
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), this._userIdOrNull(userId));
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  /** اسم الفاعل كما يُكتب في `created_by` — الأصل `requireAuth(req).session.username`. */
  _actorName(actor) {
    return (actor && actor.username) ? String(actor.username) : 'system';
  }

  /** أول يوم في أسبوع الرواتب — إعداد شركة `payrollWeekStart` (db.js:1414). */
  payrollWeekStart() {
    return PayWeek.normalizeWeekStart(readSetting(PayWeek.KEY, this.conn));
  }

  isWeekSalaryRow(row) { return PayWeek.isWeekRow(row); }

  /** «أسبوع 7–13 نوفمبر 2026» · «11/2026» (db.js:1421). */
  salaryPeriodText(s) {
    return PayWeek.rowWeekLabel(s) || `${s.month}/${s.year}`;
  }

  /** راتب لسه عايش (موجود ومش ملغي)؟ — db.js:1436. */
  isLiveSalaryId(id) {
    if (!id) return false;
    try {
      const r = this.conn.prepare('SELECT payment_status FROM employee_salaries WHERE id = ?').get(id);
      return !!r && r.payment_status !== 'cancelled';
    } catch (_e) { return false; }
  }

  /** حسابات الدخول المربوطة بالموظف — `auth_users.employee_id`. */
  _linkedUserIds(employeeId) {
    try {
      return this.conn.prepare('SELECT id FROM auth_users WHERE employee_id = ?').all(employeeId).map((u) => Number(u.id));
    } catch (_e) { return []; }
  }

  /**
   * 🎯 قيمة مبيعات الموظف الصافية في شهر — db.js:1207.
   *
   * «بيعة الموظف» = اختير هو البائع، أو لا بائع مختار والحساب مربوط به
   * (السلوك القديم). الملغي والمرتجع مستبعدان، والمرتجع الجزئي بنسبة الكمية.
   */
  computeSalesTotal(employeeId, year, month, scope = 'all') {
    const empty = {
      total: 0, devices: 0, accessories: 0, parts: 0, scope: scope || 'all', scoped_total: 0,
    };
    try {
      const ym = `${year}-${String(month).padStart(2, '0')}`;
      const empRow = this.conn.prepare('SELECT branch_id FROM employees WHERE id = ?').get(employeeId);
      const empBranch = empRow ? Number(empRow.branch_id) : this._branch();
      const ids = this._linkedUserIds(employeeId);
      const ph = ids.length ? ids.map(() => '?').join(',') : 'NULL';
      const MINE = `(seller_employee_id = ? OR (seller_employee_id IS NULL AND user_id IN (${ph})))`;

      const dev = this.conn.prepare(`
        SELECT COALESCE(SUM(sell_price - discount), 0) t FROM sales
        WHERE branch_id = ? AND ${MINE} AND status = 'completed' AND strftime('%Y-%m', created_at) = ?
      `).get(empBranch, employeeId, ...ids, ym).t || 0;

      const acc = this.conn.prepare(`
        SELECT COALESCE(SUM(
          CASE WHEN status = 'returned' THEN 0
               ELSE total_price * (1.0 - MIN(1.0, COALESCE(returned_quantity, 0) * 1.0 / MAX(ABS(quantity), 1)))
          END), 0) t
        FROM accessory_movements
        WHERE branch_id = ? AND type = 'sale' AND ${MINE} AND strftime('%Y-%m', created_at) = ?
      `).get(empBranch, employeeId, ...ids, ym).t || 0;

      const parts = this.conn.prepare(`
        SELECT COALESCE(SUM(
          CASE WHEN status = 'returned' THEN 0
               ELSE total_price * (1.0 - MIN(1.0, COALESCE(returned_quantity, 0) * 1.0 / MAX(ABS(quantity), 1)))
          END), 0) t
        FROM repair_parts_pos_sales
        WHERE branch_id = ? AND ${MINE} AND strftime('%Y-%m', created_at) = ?
      `).get(empBranch, employeeId, ...ids, ym).t || 0;

      const byScope = {
        all: dev + acc + parts, device: dev, accessory: acc, repair_part: parts,
      };
      const scopedRaw = byScope[scope] != null ? byScope[scope] : (dev + acc + parts);
      return {
        total: this._r2(dev + acc + parts),
        devices: this._r2(dev),
        accessories: this._r2(acc),
        parts: this._r2(parts),
        scope: scope || 'all',
        scoped_total: this._r2(scopedRaw),
      };
    } catch (e) {
      return empty;
    }
  }

  /**
   * 💵 المتاح للموظف من راتب الشهر — db.js:1305.
   *
   * `entitlement` = مستحقات الشهر (أساسي/ساعات + بدلات + عمولات ومكافآت
   * معلّقة غير محجوزة ≤ الشهر − خصومات معلّقة − أقساط السلف المقسطة).
   * `drawn` = سلف «القسط الواحد» المصروفة الشهر ده (+ صافي الراتب لو اتصرف).
   */
  availability(employeeId, year, month) {
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    const empty = {
      entitlement: 0, drawn: 0, available: 0, salary_exists: false, salary_paid: false,
    };
    try {
      const emp = this.conn.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
      if (!emp || (Number(emp.branch_id) !== this._branch() && !this._isHq())) return empty;

      // 📅 الموظف الأسبوعي: الكاب على راتب **الأسبوع** بنفس الصيغة.
      if (emp.pay_cycle === 'weekly') {
        const today = PayWeek.toYmd(new Date());
        const isCurrent = today.slice(0, 7) === ym;
        return this.weekAvailability(
          emp,
          isCurrent ? today : PayWeek.lastDayOfMonth(Number(year), Number(month)),
        );
      }

      const singleDrawn = this.conn.prepare(`
        SELECT COALESCE(SUM(amount), 0) t FROM employee_advances
        WHERE ${this._own('')} AND employee_id = ? AND status IN ('active','paid')
          AND COALESCE(installments_count, 1) <= 1
          AND strftime('%Y-%m', COALESCE(disbursed_at, created_at)) = ?
      `).get(employeeId, ym).t || 0;

      const keys = salaryMonthKeys(month);
      const sal = this.conn.prepare(`
        SELECT id, net_salary, payment_status FROM employee_salaries
        WHERE ${this._own('')} AND employee_id = ? AND year = ? AND payment_status != 'cancelled'
          AND (month = ? OR month = ? OR month = ?)
        ORDER BY id DESC LIMIT 1
      `).get(employeeId, year, ...keys);

      if (sal) {
        const net = this._r2(sal.net_salary);
        if (sal.payment_status === 'paid') {
          return {
            entitlement: net, drawn: this._r2(net + singleDrawn), available: 0, salary_exists: true, salary_paid: true,
          };
        }
        return {
          entitlement: net,
          drawn: this._r2(singleDrawn),
          available: Math.max(0, this._r2(net - singleDrawn)),
          salary_exists: true,
          salary_paid: false,
        };
      }

      let base = Number(emp.salary) || 0;
      if (emp.salary_type === 'hourly') {
        const hours = this.conn.prepare(`
          SELECT COALESCE(SUM(
            (julianday(COALESCE(s.check_out, s.check_in)) - julianday(s.check_in)) * 24
          ), 0) t
          FROM attendance_sessions s
          JOIN employee_attendance a ON a.id = s.attendance_id
          WHERE a.employee_id = ? AND strftime('%Y-%m', a.date) = ?
        `).get(employeeId, ym).t || 0;
        base = this._r2(hours * (Number(emp.hourly_rate) || 0));
      }
      const allowances = Number(emp.allowances) || 0;

      const pendingTechComm = this.conn.prepare(`
        SELECT COALESCE(SUM(commission_amount), 0) t FROM technician_commissions
        WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
          AND strftime('%Y-%m', created_at) <= ?
      `).get(employeeId, ym).t || 0;
      const pendingSalesComm = this.conn.prepare(`
        SELECT COALESCE(SUM(commission_amount), 0) t FROM sales_commissions
        WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
          AND strftime('%Y-%m', created_at) <= ?
      `).get(employeeId, ym).t || 0;

      let pendingBonuses = 0;
      let pendingDeductions = 0;
      try {
        pendingBonuses = this.conn.prepare(`
          SELECT COALESCE(SUM(amount), 0) t FROM employee_bonuses
          WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
        `).get(employeeId).t || 0;
      } catch (_e) { /* جدول قديم */ }
      try {
        pendingDeductions = this.conn.prepare(`
          SELECT COALESCE(SUM(amount), 0) t FROM employee_deductions
          WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
        `).get(employeeId).t || 0;
      } catch (_e) { /* جدول قديم */ }

      const monthlyInstallments = this.conn.prepare(`
        SELECT COALESCE(SUM(MIN(installment_amount, MAX(0, amount - COALESCE(paid_amount, 0)))), 0) t
        FROM employee_advances
        WHERE ${this._own('')} AND employee_id = ? AND status IN ('active','approved')
          AND COALESCE(installments_count, 1) > 1
      `).get(employeeId).t || 0;

      const entitlement = Math.max(0, this._r2(
        base + allowances + pendingTechComm + pendingSalesComm + pendingBonuses
        - pendingDeductions - monthlyInstallments,
      ));
      return {
        entitlement,
        drawn: this._r2(singleDrawn),
        available: Math.max(0, this._r2(entitlement - singleDrawn)),
        salary_exists: false,
        salary_paid: false,
      };
    } catch (e) {
      return empty;
    }
  }

  /** المتاح للموظف الأسبوعي من راتب الأسبوع اللي فيه `refDate` — db.js:1452. */
  weekAvailability(emp, refDate) {
    const wk = PayWeek.weekOf(refDate, this.payrollWeekStart());
    const period = {
      type: 'week', start: wk.start, end: wk.end, label: PayWeek.label(wk.start, wk.end),
    };
    const empty = {
      entitlement: 0, drawn: 0, available: 0, salary_exists: false, salary_paid: false, period,
    };
    try {
      const employeeId = emp.id;
      const singleDrawn = this.conn.prepare(`
        SELECT COALESCE(SUM(amount), 0) t FROM employee_advances
        WHERE ${this._own('')} AND employee_id = ? AND status IN ('active','paid')
          AND COALESCE(installments_count, 1) <= 1
          AND date(COALESCE(disbursed_at, created_at)) BETWEEN ? AND ?
      `).get(employeeId, wk.start, wk.end).t || 0;

      const sal = this.conn.prepare(`
        SELECT id, net_salary, payment_status FROM employee_salaries
        WHERE ${this._own('')} AND employee_id = ? AND payment_status != 'cancelled'
          AND period_type = 'week' AND period_start = ?
        ORDER BY id DESC LIMIT 1
      `).get(employeeId, wk.start);
      if (sal) {
        const net = this._r2(sal.net_salary);
        if (sal.payment_status === 'paid') {
          return {
            entitlement: net, drawn: this._r2(net + singleDrawn), available: 0, salary_exists: true, salary_paid: true, period,
          };
        }
        return {
          entitlement: net,
          drawn: this._r2(singleDrawn),
          available: Math.max(0, this._r2(net - singleDrawn)),
          salary_exists: true,
          salary_paid: false,
          period,
        };
      }

      let base = Number(emp.salary) || 0;
      if (emp.salary_type === 'hourly') {
        const hours = this.conn.prepare(`
          SELECT COALESCE(SUM(
            (julianday(COALESCE(s.check_out, s.check_in)) - julianday(s.check_in)) * 24
          ), 0) t
          FROM attendance_sessions s
          JOIN employee_attendance a ON a.id = s.attendance_id
          WHERE a.employee_id = ? AND a.date BETWEEN ? AND ?
        `).get(employeeId, wk.start, wk.end).t || 0;
        base = this._r2(hours * (Number(emp.hourly_rate) || 0));
      }
      const allowances = Number(emp.allowances) || 0;

      const pendingTechComm = this.conn.prepare(`
        SELECT COALESCE(SUM(commission_amount), 0) t FROM technician_commissions
        WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
          AND date(created_at) <= ?
      `).get(employeeId, wk.end).t || 0;
      const pendingSalesComm = this.conn.prepare(`
        SELECT COALESCE(SUM(commission_amount), 0) t FROM sales_commissions
        WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
          AND date(created_at) <= ?
      `).get(employeeId, wk.end).t || 0;

      let pendingBonuses = 0;
      let pendingDeductions = 0;
      try {
        pendingBonuses = this.conn.prepare(`
          SELECT COALESCE(SUM(amount), 0) t FROM employee_bonuses
          WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
        `).get(employeeId).t || 0;
      } catch (_e) { /* جدول قديم */ }
      try {
        pendingDeductions = this.conn.prepare(`
          SELECT COALESCE(SUM(amount), 0) t FROM employee_deductions
          WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
        `).get(employeeId).t || 0;
      } catch (_e) { /* جدول قديم */ }

      const installments = this.conn.prepare(`
        SELECT COALESCE(SUM(MIN(installment_amount, MAX(0, amount - COALESCE(paid_amount, 0)))), 0) t
        FROM employee_advances
        WHERE ${this._own('')} AND employee_id = ? AND status IN ('active','approved')
          AND COALESCE(installments_count, 1) > 1
      `).get(employeeId).t || 0;

      const entitlement = Math.max(0, this._r2(
        base + allowances + pendingTechComm + pendingSalesComm + pendingBonuses
        - pendingDeductions - installments,
      ));
      return {
        entitlement,
        drawn: this._r2(singleDrawn),
        available: Math.max(0, this._r2(entitlement - singleDrawn)),
        salary_exists: false,
        salary_paid: false,
        period,
      };
    } catch (e) {
      return empty;
    }
  }

  /**
   * ⏰ التقييم عند تسجيل الحضور — db.js:527.
   *
   * يُسجَّل الخصم **مرة واحدة** في `employee_deductions` (pending) فيدخل المرتب
   * الجاي تلقائيًا. الحالات اليدوية (إجازة/مرضي/غياب/نصف يوم) لا تُلمس.
   */
  _applyLatenessOnCheckIn(emp, attendanceId, date, checkIn, actor) {
    const late = lateness.computeLateness(emp, checkIn, this._dp());
    // موظف بلا ميعاد حضور صالح: لا تقييم أصلًا.
    if (lateness.toMinutes(emp && emp.shift_start) == null) return { ...late, skipped: true };
    const row = this.conn.prepare('SELECT id, status, late_deduction_id FROM employee_attendance WHERE id = ?').get(attendanceId);
    if (!row) return late;
    const evaluable = !row.status || row.status === 'present' || row.status === 'late';
    if (!evaluable) return { ...late, skipped: true };

    this.conn.prepare('UPDATE employee_attendance SET late_minutes = ?, status = ? WHERE id = ?')
      .run(late.late_minutes, late.is_late ? 'late' : 'present', attendanceId);

    let deductionId = row.late_deduction_id || null;
    if (late.is_late && late.deduction > 0 && !deductionId) {
      const info = this.conn.prepare(`
        INSERT INTO employee_deductions(employee_id, amount, reason, status, created_by, branch_id)
        VALUES (?, ?, ?, 'pending', ?, ?)
      `).run(emp.id, late.deduction, lateness.deductionReason(emp, date, checkIn, late), this._actorName(actor), this._branch());
      deductionId = Number(info.lastInsertRowid);
      this.conn.prepare('UPDATE employee_attendance SET late_deduction_id = ? WHERE id = ?').run(deductionId, attendanceId);
    }
    return { ...late, deduction_id: deductionId };
  }

  /** 🔐 تحقق مدير موحّد (auth.verifyAdminOnConn): قصّ/UPPER،
   * base_role=admin حصرًا، نشط، قفل محاولات، ربط فرع الجهاز، تدقيق. */
  _verifyAdmin(username, password) {
    try {
      if (typeof username !== 'string' || typeof password !== 'string') return null;
      const { verifyAdminOnConn } = require('../main/auth');
      const r = verifyAdminOnConn(this.conn, {
        username, password, source: 'employee-advance-override',
      });
      return r.ok ? r.user : null;
    } catch (_e) { return null; }
  }

  // ══════════════════════════════════════════════════════════════════
  // القراءة
  // ══════════════════════════════════════════════════════════════════

  /** GET /employees-basic — db.js:21204 · مودال سلفة الدرج في نقطة البيع. */
  basic(url) {
    // Batch15 security: الأصل بلا فلتر فرع (أسماء كل الفروع لأي كاشير).
    // عندنا نطاق العرض: فرعنا، والرئيسي يقدر يوسّع بـbranch_scope.
    return this.conn.prepare(`
      SELECT id, name, COALESCE(pay_cycle, 'monthly') AS pay_cycle
      FROM employees WHERE ${this._scope('', url)} AND status = 'active' ORDER BY name
    `).all();
  }

  /** GET /employees — db.js:21209 · `linked_users_count` من `auth_users`. */
  list(url) {
    const status = url.searchParams.get('status');
    const id = url.searchParams.get('id');
    const cols = `e.*, (SELECT COUNT(*) FROM auth_users u WHERE u.employee_id = e.id AND u.is_active = 1) AS linked_users_count`;
    if (id) {
      const row = this.conn.prepare(`SELECT ${cols} FROM employees e WHERE e.id = ?`).get(Number(id)) || null;
      // Batch19 cluster C (PARTIAL-security): الأصل يقرأ أي موظف بالمعرّف
      // من أي فرع (db.js:21257). عندنا: المربوط بفرع وجهاز الفرع لا يريان
      // إلا فرعهما (غياب كالمجهول، بلا كشف وجود)؛ إدارة جهاز HQ ترى أي
      // فرع كما الأصل (إشراف). canAccessBranch يفرّق المربوط بالرئيسي عن
      // إدارة HQ غير المربوطة.
      if (row && this.views && typeof this.views.canAccessBranch === 'function'
          && !this.views.canAccessBranch(row.branch_id)) return null;
      if (row && !(this.views && typeof this.views.canAccessBranch === 'function')
          && Number(row.branch_id) !== this._branch() && !this._isHq()) return null;
      return row;
    }
    let sql = `SELECT ${cols} FROM employees e WHERE ${this._scope('e', url)} AND 1=1`;
    const args = {};
    if (status) { sql += ' AND e.status=@status'; args.status = status; }
    sql += ' ORDER BY e.id DESC';
    return this.conn.prepare(sql).all(args);
  }

  /** GET /employee-statement — db.js:21250 · كشف حساب: كاش خارج + مستحق، لا رقم واحد. */
  statement(url) {
    const eid = posInt(url.searchParams.get('id'), 'invalid_employee_id');
    const emp = this._gateEmployee(
      this.conn.prepare('SELECT * FROM employees WHERE id = ?').get(eid), 'employee-statement');

    const from = isoDateOrNull(url.searchParams.get('from'));
    const to = isoDateOrNull(url.searchParams.get('to'));
    const range = (col) => {
      let s = '';
      if (from) s += ` AND date(${col}) >= date('${from}')`;
      if (to) s += ` AND date(${col}) <= date('${to}')`;
      return s;
    };
    const q = (sql) => {
      try { return this.conn.prepare(sql).all({ eid }); } catch (_e) { return []; }
    };

    const salaries = q(`
      SELECT s.id, 'salary' AS kind, s.net_salary AS amount,
             COALESCE(s.payment_date, s.created_at) AS at,
             (s.month || '/' || s.year) AS ref, s.period_type, s.period_start, s.period_end,
             s.base_salary, s.allowances, s.bonus, s.overtime, s.repair_commission,
             s.sales_commission, s.target_bonus, s.absence_deduction, s.insurance,
             s.advance_deduction, s.deductions
      FROM employee_salaries s
      WHERE ${this._scope('s', url)} AND s.employee_id = @eid AND s.payment_status = 'paid'
        ${range('COALESCE(s.payment_date, s.created_at)')}
      ORDER BY date(at), s.id`);

    const advances = q(`
      SELECT a.id, 'advance' AS kind, a.amount,
             COALESCE(a.disbursed_at, a.created_at) AS at,
             a.reason AS ref, a.status, a.paid_amount, a.installments_count
      FROM employee_advances a
      WHERE ${this._scope('a', url)} AND a.employee_id = @eid AND a.status IN ('active','paid','approved')
        ${range('COALESCE(a.disbursed_at, a.created_at)')}
      ORDER BY date(at), a.id`);

    const pendingBonuses = q(`
      SELECT id, 'bonus' AS kind, amount, created_at AS at, reason AS ref
      FROM employee_bonuses WHERE ${this._scope('', url)} AND employee_id = @eid AND status = 'pending' ${range('created_at')}`);
    const pendingDeductions = q(`
      SELECT id, 'deduction' AS kind, amount, created_at AS at, reason AS ref
      FROM employee_deductions WHERE ${this._scope('', url)} AND employee_id = @eid AND status = 'pending' ${range('created_at')}`);
    const pendingTechComm = q(`
      SELECT id, 'tech_commission' AS kind, commission_amount AS amount, created_at AS at,
             ('تذكرة ' || COALESCE(ticket_no,'')) AS ref
      FROM technician_commissions WHERE ${this._scope('', url)} AND employee_id = @eid AND status = 'pending' ${range('created_at')}`);
    const pendingSalesComm = q(`
      SELECT id, 'sales_commission' AS kind, commission_amount AS amount, created_at AS at,
             ('فاتورة ' || COALESCE(invoice_number,'')) AS ref
      FROM sales_commissions WHERE ${this._scope('', url)} AND employee_id = @eid AND status = 'pending' ${range('created_at')}`);
    const unpaidSalaries = q(`
      SELECT id, 'salary_due' AS kind, net_salary AS amount, created_at AS at,
             (month || '/' || year) AS ref, period_type, period_start, period_end
      FROM employee_salaries WHERE ${this._scope('', url)} AND employee_id = @eid AND payment_status = 'pending' ${range('created_at')}`);

    const LABEL = {
      salary: 'صرف راتب',
      advance: 'سلفة مصروفة',
      bonus: 'مكافأة معلّقة',
      deduction: 'خصم معلّق',
      tech_commission: 'عمولة فني معلّقة',
      sales_commission: 'عمولة مبيعات معلّقة',
      salary_due: 'راتب محسوب وما اتصرفش',
    };
    const CASH_OUT = new Set(['salary', 'advance']);

    const rows = [
      ...salaries, ...advances, ...pendingBonuses, ...pendingDeductions,
      ...pendingTechComm, ...pendingSalesComm, ...unpaidSalaries,
    ].map((r) => ({
      id: r.id,
      kind: r.kind,
      label: LABEL[r.kind] || r.kind,
      at: r.at,
      ref: PayWeek.rowWeekLabel(r) || r.ref || null,
      amount: this._r2(r.amount),
      // «نقدي» = كاش اتحرك فعلًا · «استحقاق» = التزام لسه ما اتصرفش
      nature: CASH_OUT.has(r.kind) ? 'cash' : 'accrual',
      sign: r.kind === 'deduction' ? -1 : 1,
      breakdown: r.kind === 'salary' ? {
        base: this._r2(r.base_salary),
        allowances: this._r2(r.allowances),
        bonus: this._r2(r.bonus),
        overtime: this._r2(r.overtime),
        repair_commission: this._r2(r.repair_commission),
        sales_commission: this._r2(r.sales_commission),
        target_bonus: this._r2(r.target_bonus),
        absence_deduction: this._r2(r.absence_deduction),
        insurance: this._r2(r.insurance),
        advance_deduction: this._r2(r.advance_deduction),
        other_deductions: this._r2(r.deductions),
      } : undefined,
    })).sort((a, b) => String(a.at).localeCompare(String(b.at)) || (a.id - b.id));

    const sumOf = (kind) => rows.filter((r) => r.kind === kind).reduce((a, r) => a + r.amount, 0);

    // المتبقي على السلف — رصيد لحظي، لا يدخل نطاق الفترة
    const advOutstanding = this._r2(this.conn.prepare(`
      SELECT COALESCE(SUM(MAX(0, a.amount - COALESCE(a.paid_amount, 0))), 0) AS t
      FROM employee_advances a
      WHERE ${this._scope('a', url)} AND a.employee_id = @eid AND a.status IN ('active','approved')
    `).get({ eid }).t || 0);

    const now = new Date();
    let availability = null;
    try { availability = this.availability(eid, now.getFullYear(), now.getMonth() + 1); } catch (_e) { /* لا يمنع الكشف */ }

    const accruedDue = this._r2(
      sumOf('bonus') + sumOf('tech_commission') + sumOf('sales_commission')
      + sumOf('salary_due') - sumOf('deduction'),
    );

    return {
      employee: {
        id: emp.id,
        name: emp.name,
        job_title: emp.job_title,
        department: emp.department,
        salary: this._r2(emp.salary),
        salary_type: emp.salary_type,
        pay_cycle: emp.pay_cycle || 'monthly',
        hire_date: emp.hire_date,
        status: emp.status,
      },
      period: { from, to },
      rows,
      summary: {
        cash_out: {
          salaries_paid: this._r2(sumOf('salary')),
          advances_disbursed: this._r2(sumOf('advance')),
          total: this._r2(sumOf('salary') + sumOf('advance')),
        },
        accrued_due: {
          pending_bonuses: this._r2(sumOf('bonus')),
          pending_tech_commissions: this._r2(sumOf('tech_commission')),
          pending_sales_commissions: this._r2(sumOf('sales_commission')),
          pending_deductions: this._r2(sumOf('deduction')),
          unpaid_salaries: this._r2(sumOf('salary_due')),
          total: accruedDue,
        },
        advances_outstanding: advOutstanding,
        current_month: availability,
      },
      note: 'الكاش الخارج والمستحق رقمين منفصلين عن قصد — الأول اتصرف فعلاً والتاني التزام لسه.',
    };
  }

  /** GET /employee-salaries — db.js:21383 · صفوف الأسابيع تحمل `period_label`. */
  salaries(url) {
    const employeeId = url.searchParams.get('employee_id');
    const year = url.searchParams.get('year');
    const month = url.searchParams.get('month');
    const status = url.searchParams.get('status');
    const search = (url.searchParams.get('search') || '').trim();
    const paginated = url.searchParams.has('page');
    const page = Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize'), 10) || 50));

    const fromSql = `FROM employee_salaries s LEFT JOIN employees e ON e.id=s.employee_id WHERE ${this._scope('s', url)} AND 1=1`;
    let whereSql = '';
    const args = {};

    if (employeeId) { whereSql += ' AND s.employee_id=@empId'; args.empId = Number(employeeId); }
    if (year) { whereSql += ' AND s.year=@year'; args.year = Number(year); }
    if (month) { whereSql += ' AND s.month=@month'; args.month = month; }
    if (status) { whereSql += ' AND s.payment_status=@status'; args.status = status; }
    if (search) { whereSql += ' AND e.name LIKE @search'; args.search = `%${search}%`; }

    let sql = `SELECT s.*, s.payment_status as status, e.name as employee_name ${fromSql}${whereSql}
               ORDER BY s.year DESC, s.month DESC, COALESCE(s.period_start, '') DESC, s.id DESC`;
    const withLabel = (list) => list.map((r) => (
      this.isWeekSalaryRow(r) ? { ...r, period_label: PayWeek.label(r.period_start, r.period_end) } : r
    ));
    if (!paginated) return withLabel(this.conn.prepare(sql).all(args));

    const total = this.conn.prepare(`SELECT COUNT(*) AS total ${fromSql}${whereSql}`).get(args).total;
    sql += ' LIMIT @limit OFFSET @offset';
    const rows = withLabel(this.conn.prepare(sql).all({ ...args, limit: pageSize, offset: (page - 1) * pageSize }));
    return {
      rows, total, page, pageSize,
    };
  }

  /** GET /employee-salary-deductions — db.js:21740 · خصومات مسمّاة على راتب قيد الانتظار. */
  salaryDeductions(url) {
    const salaryId = url.searchParams.get('salary_id');
    if (!salaryId) throw new ValidationError('employee-salary-deductions', 'salary_id', 'salary_id مطلوب');
    const rows = this.conn.prepare(
      `SELECT * FROM employee_salary_deductions WHERE ${this._own('')} AND salary_id = ? ORDER BY id ASC`,
    ).all(Number(salaryId));
    const total = rows.reduce((s, r) => s + (r.amount || 0), 0);
    return { deductions: rows, total };
  }

  /** GET /employee-attendance — db.js:21813 · `include_sessions=true` يضمّ الفترات. */
  attendance(url) {
    const employeeId = url.searchParams.get('employee_id');
    const date = url.searchParams.get('date');
    const month = url.searchParams.get('month');
    const status = url.searchParams.get('status');
    const fromDate = url.searchParams.get('from_date');
    const toDate = url.searchParams.get('to_date');
    const search = (url.searchParams.get('search') || '').trim();
    const paginated = url.searchParams.has('page');
    const page = Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize'), 10) || 50));
    const includeSessions = url.searchParams.get('include_sessions') === 'true';

    const fromSql = `FROM employee_attendance a LEFT JOIN employees e ON e.id=a.employee_id WHERE ${this._scope('a', url)} AND 1=1`;
    let whereSql = '';
    const args = {};

    if (employeeId) { whereSql += ' AND a.employee_id=@empId'; args.empId = Number(employeeId); }
    if (date) { whereSql += ' AND a.date=@date'; args.date = date; }
    if (month) { whereSql += " AND strftime('%Y-%m', a.date)=@month"; args.month = month; }
    if (status) { whereSql += ' AND a.status=@status'; args.status = status; }
    if (fromDate) { whereSql += ' AND a.date>=@fromDate'; args.fromDate = fromDate; }
    if (toDate) { whereSql += ' AND a.date<=@toDate'; args.toDate = toDate; }
    if (search) { whereSql += ' AND e.name LIKE @search'; args.search = `%${search}%`; }

    let sql = `SELECT a.*, e.name as employee_name ${fromSql}${whereSql}
               ORDER BY a.date DESC, a.employee_id ASC`;
    let total = null;
    if (paginated) {
      total = this.conn.prepare(`SELECT COUNT(*) AS total ${fromSql}${whereSql}`).get(args).total;
      sql += ' LIMIT @limit OFFSET @offset';
    }
    const attendances = paginated
      ? this.conn.prepare(sql).all({ ...args, limit: pageSize, offset: (page - 1) * pageSize })
      : this.conn.prepare(sql).all(args);

    if (includeSessions) {
      const stmt = this.conn.prepare(
        'SELECT * FROM attendance_sessions WHERE attendance_id=? ORDER BY session_number ASC',
      );
      for (const att of attendances) att.sessions = stmt.all(att.id);
    }

    return paginated ? {
      rows: attendances, total, page, pageSize,
    } : attendances;
  }

  /** GET /employees-stats — db.js:22028 · «التزام شهري» + مطابقة الخزينة والانحراف. */
  stats(url) {
    const totalEmployees = this.conn.prepare(
      `SELECT COUNT(*) c FROM employees WHERE ${this._scope('', url)} AND status='active'`,
    ).get().c || 0;

    // 📅 الأسبوعي راتبه للأسبوع → مكافئه الشهري (× 52 ÷ 12) ليبقى الكارت «التزام شهري».
    const monthlyPayroll = this.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN pay_cycle = 'weekly' THEN salary * 52.0 / 12 ELSE salary END),0) total
      FROM employees WHERE ${this._scope('', url)} AND status='active'
    `).get().total || 0;
    const pendingSalaries = this.conn.prepare(
      `SELECT COUNT(*) c FROM employee_salaries WHERE ${this._scope('', url)} AND payment_status='pending'`,
    ).get().c || 0;
    const todayAttendance = this.conn.prepare(
      `SELECT COUNT(*) c FROM employee_attendance WHERE ${this._scope('', url)} AND date=date('now','localtime') AND status='present'`,
    ).get().c || 0;

    let paidThisMonth = 0;
    let paidInSafe = 0;
    let driftCount = 0;
    let driftAmount = 0;
    try {
      // ⚠️ الرقمان **يُقارنان ببعض** (drift = رواتب مدفوعة بلا قيد خزينة)، فلازم
      //    يكونان بنفس النطاق بالظبط؛ وإلا ولّع تقرير الانحراف إنذارًا كاذبًا.
      const monthRange = {
        from: this.conn.prepare("SELECT date('now','localtime','start of month') d").get().d,
        to: this.conn.prepare("SELECT date('now','localtime','start of month','+1 month','-1 day') d").get().d,
      };
      paidThisMonth = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(net_salary),0) total FROM employee_salaries
        WHERE ${this._scope('', url)} AND payment_status='paid' AND date(payment_date) BETWEEN @from AND @to
      `).get(monthRange).total || 0);

      paidInSafe = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(st.amount),0) total FROM safe_transactions st
        WHERE ${this._scope('st', url)} AND st.reference_type='salary' AND st.deleted_at IS NULL
          AND date(st.created_at) BETWEEN @from AND @to
      `).get(monthRange).total || 0);

      const drift = this.conn.prepare(`
        SELECT COUNT(*) c, COALESCE(SUM(es.net_salary),0) total
        FROM employee_salaries es
        WHERE ${this._scope('es', url)} AND es.payment_status='paid'
          AND date(es.payment_date) BETWEEN @from AND @to
          AND NOT EXISTS (
            SELECT 1 FROM safe_transactions st
            WHERE st.reference_type='salary' AND st.reference_id = es.id AND st.deleted_at IS NULL
          )
      `).get(monthRange);
      driftCount = Number(drift && drift.c) || 0;
      driftAmount = Number(drift && drift.total) || 0;
    } catch (_e) { /* جدول المرتبات قد لا يكون موجودًا في قاعدة قديمة */ }

    let activeAdvances = 0;
    let pendingVacations = 0;
    try {
      activeAdvances = this.conn.prepare(
        `SELECT COUNT(*) c FROM employee_advances WHERE ${this._scope('', url)} AND status IN ('active','approved')`,
      ).get().c || 0;
      pendingVacations = this.conn.prepare(
        `SELECT COUNT(*) c FROM employee_vacations WHERE ${this._scope('', url)} AND status='pending'`,
      ).get().c || 0;
    } catch (_e) { /* جداول قديمة */ }

    return {
      totalEmployees,
      totalSalaries: monthlyPayroll,
      monthlyPayroll: this._r2(monthlyPayroll),
      paidThisMonth: this._r2(paidThisMonth),
      paidInSafe: this._r2(paidInSafe),
      salariesNotInSafe: { count: driftCount, amount: this._r2(driftAmount) },
      pendingSalaries,
      todayAttendance,
      activeAdvances,
      pendingVacations,
    };
  }

  /** GET /employee-advances — db.js:22107. */
  advances(url) {
    try {
      const employeeId = url.searchParams.get('employee_id');
      const status = url.searchParams.get('status');
      const search = (url.searchParams.get('search') || '').trim();
      const paginated = url.searchParams.has('page');
      const page = Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1);
      const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize'), 10) || 50));

      const fromSql = `FROM employee_advances a LEFT JOIN employees e ON e.id=a.employee_id WHERE ${this._scope('a', url)} AND 1=1`;
      let whereSql = '';
      const args = {};

      if (employeeId) { whereSql += ' AND a.employee_id=@empId'; args.empId = Number(employeeId); }
      if (status) { whereSql += ' AND a.status=@status'; args.status = status; }
      if (search) { whereSql += ' AND e.name LIKE @search'; args.search = `%${search}%`; }

      let sql = `SELECT a.*, e.name as employee_name ${fromSql}${whereSql} ORDER BY a.created_at DESC`;
      if (!paginated) return this.conn.prepare(sql).all(args);

      const total = this.conn.prepare(`SELECT COUNT(*) AS total ${fromSql}${whereSql}`).get(args).total;
      sql += ' LIMIT @limit OFFSET @offset';
      const rows = this.conn.prepare(sql).all({ ...args, limit: pageSize, offset: (page - 1) * pageSize });
      return {
        rows, total, page, pageSize,
      };
    } catch (_e) {
      return url.searchParams.has('page') ? {
        rows: [], total: 0, page: 1, pageSize: 50,
      } : [];
    }
  }

  /** GET /employee-availability — db.js:22137 · كاب المسحوبات + بروفايل الموظف. */
  availabilityRoute(url) {
    const empId = posInt(url.searchParams.get('employee_id'), 'invalid_employee_id');
    const now = new Date();
    const year = Number(url.searchParams.get('year')) || now.getFullYear();
    const month = Number(url.searchParams.get('month')) || (now.getMonth() + 1);
    const avail = this.availability(empId, year, month);
    return {
      employee_id: empId, year, month, ...avail,
    };
  }

  /** GET /employee-deductions — db.js:22367 · `available=1` = معلّق وغير محجوز. */
  deductions(url) {
    try {
      const employeeId = url.searchParams.get('employee_id');
      const status = url.searchParams.get('status');
      let sql = `SELECT d.*, e.name AS employee_name FROM employee_deductions d
                 LEFT JOIN employees e ON e.id=d.employee_id WHERE ${this._scope('d', url)} AND 1=1`;
      const args = {};
      if (employeeId) { sql += ' AND d.employee_id=@empId'; args.empId = Number(employeeId); }
      if (status) { sql += ' AND d.status=@status'; args.status = status; }
      if (url.searchParams.get('available') === '1') sql += ' AND d.applied_salary_id IS NULL';
      sql += ' ORDER BY d.created_at DESC';
      return this.conn.prepare(sql).all(args);
    } catch (_e) { return []; }
  }

  /** GET /employee-bonuses — db.js:22425. */
  bonuses(url) {
    try {
      const employeeId = url.searchParams.get('employee_id');
      const status = url.searchParams.get('status');
      let sql = `SELECT b.*, e.name AS employee_name FROM employee_bonuses b
                 LEFT JOIN employees e ON e.id=b.employee_id WHERE ${this._scope('b', url)} AND 1=1`;
      const args = {};
      if (employeeId) { sql += ' AND b.employee_id=@empId'; args.empId = Number(employeeId); }
      if (status) { sql += ' AND b.status=@status'; args.status = status; }
      if (url.searchParams.get('available') === '1') sql += ' AND b.applied_salary_id IS NULL';
      sql += ' ORDER BY b.created_at DESC';
      return this.conn.prepare(sql).all(args);
    } catch (_e) { return []; }
  }

  /** GET /employee-vacations — db.js:22485. */
  vacations(url) {
    try {
      const employeeId = url.searchParams.get('employee_id');
      const status = url.searchParams.get('status');
      const type = url.searchParams.get('type');

      let sql = `SELECT v.*, e.name as employee_name FROM employee_vacations v
                 LEFT JOIN employees e ON e.id=v.employee_id WHERE ${this._scope('v', url)} AND 1=1`;
      const args = {};

      if (employeeId) { sql += ' AND v.employee_id=@empId'; args.empId = Number(employeeId); }
      if (status) { sql += ' AND v.status=@status'; args.status = status; }
      if (type) { sql += ' AND v.vacation_type=@type'; args.type = type; }

      sql += ' ORDER BY v.created_at DESC';
      return this.conn.prepare(sql).all(args);
    } catch (_e) { return []; }
  }

  /** GET /employee-day-summary — db.js:22815 · تذاكر اليوم وعمولة كل تذكرة. */
  daySummary(url) {
    const empId = posInt(url.searchParams.get('employee_id'), 'معرف الموظف مطلوب');
    const day = (url.searchParams.get('date') || '').trim()
      || this.conn.prepare("SELECT date('now','localtime') d").get().d;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      throw new ValidationError('employee-day-summary', 'date', 'صيغة التاريخ غير صحيحة (YYYY-MM-DD)');
    }

    const emp = this._gateEmployee(
      this.conn.prepare('SELECT id, name, branch_id FROM employees WHERE id = ?').get(empId),
      'employee-day-summary');

    // الربط بالـID أولًا، والاسم احتياطي للتذاكر القديمة المسجّلة قبل ربط الـID.
    const tickets = this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.status, COALESCE(rt.cancel_pending, 0) AS cancel_pending,
             rt.customer_name, rt.device_brand, rt.device_model, rt.total_cost,
             rt.created_at, rt.ready_at, rt.delivered_at, rt.updated_at,
             COALESCE(paid.total_paid, 0) AS total_paid
      FROM repair_tickets rt
      LEFT JOIN (
        SELECT ticket_id, SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) AS total_paid
        FROM repair_payments GROUP BY ticket_id
      ) paid ON paid.ticket_id = rt.id
      WHERE ${this._own('rt')} AND (rt.assigned_tech_id = @empId
             OR (rt.assigned_tech_id IS NULL AND TRIM(COALESCE(rt.assigned_tech_name,'')) = TRIM(@empName) COLLATE NOCASE))
        AND (DATE(rt.created_at) = @d OR DATE(rt.ready_at) = @d
             OR DATE(rt.delivered_at) = @d OR DATE(rt.updated_at) = @d)
      ORDER BY rt.id DESC
    `).all({ empId, empName: emp.name, d: day });

    const dayCommissions = this.conn.prepare(`
      SELECT ticket_id, ticket_no, commission_amount, commission_pct, entry_type, status, note
      FROM technician_commissions
      WHERE ${this._own('')} AND employee_id = @empId AND DATE(created_at) = @d AND status != 'reversed'
    `).all({ empId, d: day });

    const commByTicket = {};
    let totalCommission = 0;
    for (const c of dayCommissions) {
      totalCommission += c.commission_amount || 0;
      if (c.ticket_id) commByTicket[c.ticket_id] = (commByTicket[c.ticket_id] || 0) + (c.commission_amount || 0);
    }

    const dateEq = (dt, d) => !!dt && String(dt).slice(0, 10) === d;
    const ticketsOut = tickets.map((t) => ({
      ...t,
      day_commission: this._r2(commByTicket[t.id] || 0),
      day_activity: dateEq(t.delivered_at, day) ? 'delivered'
        : dateEq(t.ready_at, day) ? 'ready'
          : dateEq(t.created_at, day) ? 'received' : 'updated',
    }));

    return {
      date: day,
      employee: { id: emp.id, name: emp.name },
      tickets: ticketsOut,
      total_tickets: tickets.length,
      delivered_count: tickets.filter((t) => t.status === 'delivered').length,
      total_commission: this._r2(totalCommission),
      commissions: dayCommissions,
    };
  }

  /** GET /employee-sales-summary — db.js:22900 · التارجت والمبيعات والعمولة المعلّقة. */
  salesSummary(url) {
    const empId = posInt(url.searchParams.get('employee_id'), 'invalid_employee_id');
    const year = Number(url.searchParams.get('year')) || new Date().getFullYear();
    const month = Number(url.searchParams.get('month')) || (new Date().getMonth() + 1);
    const emp = this._gateEmployee(this.conn.prepare(`
      SELECT id, name, sales_commission_pct, monthly_target, target_reward, over_target_pct, target_scope, branch_id
      FROM employees WHERE id = ?
    `).get(empId), 'employee-sales-summary');

    const empScope = emp.target_scope || 'all';
    const salesTotals = this.computeSalesTotal(empId, year, month, empScope);
    const ym = `${year}-${String(month).padStart(2, '0')}`;

    const pendingCommission = this.conn.prepare(`
      SELECT COALESCE(SUM(commission_amount), 0) t FROM sales_commissions
      WHERE ${this._scope('', url)} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
        AND strftime('%Y-%m', created_at) <= ?
    `).get(empId, ym).t || 0;

    const target = Number(emp.monthly_target) || 0;
    const achieved = salesTotals.scoped_total;
    let projectedBonus = 0;
    if (target > 0 && achieved >= target) {
      projectedBonus = (Number(emp.target_reward) || 0)
        + Math.round((achieved - target) * (Number(emp.over_target_pct) || 0)) / 100;
    }

    return {
      employee_id: empId,
      year,
      month,
      sales: salesTotals,
      pending_commission: this._r2(pendingCommission),
      target: {
        target_amount: target,
        reward_amount: Number(emp.target_reward) || 0,
        over_target_pct: Number(emp.over_target_pct) || 0,
        scope: empScope,
        achieved,
        achieved_pct: target > 0 ? Math.round((achieved / target) * 100) : null,
        projected_bonus: this._r2(projectedBonus),
      },
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // الملف: إضافة/تعديل/حذف
  // ══════════════════════════════════════════════════════════════════

  /** POST /employee-add — db.js:22988. */
  add(p, actor) {
    // Audit-456: راتب سالب/ضخم ونسب عمولة خارج 0..100 كانت تُحفظ كما هي.
    for (const f of ['salary', 'hourly_rate', 'allowances', 'monthly_target', 'target_reward']) {
      if (p && p[f] != null && p[f] !== ''
        && (!isValidMoney(p[f]) || Number(p[f]) > 10000000)) {
        throw new ValidationError('employee-add', f, 'مبلغ الموظف غير صحيح');
      }
    }
    for (const f of ['repair_commission_pct', 'sales_commission_pct', 'over_target_pct']) {
      if (p && p[f] != null && p[f] !== '') {
        const v = Number(p[f]);
        if (typeof p[f] === 'boolean' || Array.isArray(p[f])
          || !Number.isFinite(v) || v < 0 || v > 100) {
          throw new ValidationError('employee-add', f, 'نسبة العمولة يجب أن تكون بين 0 و 100');
        }
      }
    }
    if (p && p.linked_user_id !== undefined) this._checkLinkedUser(p.linked_user_id, this._branch());
    const info = this.conn.prepare(`
      INSERT INTO employees(name,phone,email,national_id,job_title,department,salary,salary_type,pay_cycle,hourly_rate,allowances,vacation_balance,hire_date,status,address,notes,repair_commission_pct,sales_commission_pct,monthly_target,target_reward,over_target_pct,target_scope,repair_incentive_mode,repair_target_count,repair_target_reward,repair_over_incentive_type,repair_over_incentive_value,shift_start,shift_end,late_grace_minutes,late_deduct_mode,late_deduct_value,branch_id,updated_at)
      VALUES (@name,@phone,@email,@nid,@title,@dept,@salary,@salaryType,@payCycle,@hourlyRate,@allowances,@vacBalance,@hireDate,@status,@address,@notes,@commissionPct,@salesPct,@monthlyTarget,@targetReward,@overTargetPct,@targetScope,@repairMode,@repairTargetCount,@repairTargetReward,@repairOverType,@repairOverValue,@shiftStart,@shiftEnd,@lateGrace,@lateMode,@lateValue,@branch,CASE WHEN @branch = 1 THEN NULL ELSE datetime('now','localtime') END)
    `).run({
      name: reqStr(p.name, 'name_required'),
      phone: (p.phone || '').trim() || null,
      email: (p.email || '').trim() || null,
      nid: (p.national_id || '').trim() || null,
      title: (p.job_title || '').trim() || null,
      dept: (p.department || '').trim() || null,
      salary: Number(p.salary) || 0,
      salaryType: p.salary_type || 'monthly',
      payCycle: p.pay_cycle === 'weekly' ? 'weekly' : 'monthly',
      hourlyRate: Number(p.hourly_rate) || 0,
      allowances: Number(p.allowances) || 0,
      vacBalance: Number(p.vacation_balance) || 21,
      hireDate: reqStr(p.hire_date, 'hire_date_required'),
      status: p.status || 'active',
      address: (p.address || '').trim() || null,
      notes: (p.notes || '').trim() || null,
      commissionPct: Number(p.repair_commission_pct) || 0,
      salesPct: Number(p.sales_commission_pct) || 0,
      monthlyTarget: Number(p.monthly_target) || 0,
      targetReward: Number(p.target_reward) || 0,
      overTargetPct: Number(p.over_target_pct) || 0,
      targetScope: ['all', 'device', 'accessory', 'repair_part'].includes(p.target_scope) ? p.target_scope : 'all',
      repairMode: ['commission', 'target'].includes(p.repair_incentive_mode) ? p.repair_incentive_mode : 'commission',
      repairTargetCount: Math.max(0, parseInt(p.repair_target_count, 10) || 0),
      repairTargetReward: Number(p.repair_target_reward) || 0,
      repairOverType: ['amount', 'percent'].includes(p.repair_over_incentive_type) ? p.repair_over_incentive_type : 'amount',
      repairOverValue: Number(p.repair_over_incentive_value) || 0,
      shiftStart: shiftTimeOrNull(p.shift_start),
      shiftEnd: shiftTimeOrNull(p.shift_end),
      lateGrace: Math.max(0, parseInt(p.late_grace_minutes, 10) || 0),
      lateMode: lateness.normalizeMode(p.late_deduct_mode),
      lateValue: Math.max(0, Number(p.late_deduct_value) || 0),
      branch: this._branch(),
    });

    const id = Number(info.lastInsertRowid);
    // 🔗 ربط حساب الدخول — أساس عمولة البائع والتارجت (`auth_users`).
    if (p.linked_user_id !== undefined) this._linkUser(id, p.linked_user_id);
    this._audit('EMPLOYEE_ADDED', { id, name: p.name }, actor && actor.userId);
    return { ok: true, id };
  }

  /** POST /employee-update/:id — db.js:22656 · جزئي: الغائب يبقى كما هو. */
  update(id, p, actor) {
    const cur = this._gateEmployee(
      this.conn.prepare('SELECT * FROM employees WHERE id=?').get(id), 'employee-update');
    for (const f of ['salary', 'hourly_rate', 'allowances', 'monthly_target', 'target_reward']) {
      if (p && p[f] != null && p[f] !== ''
        && (!isValidMoney(p[f]) || Number(p[f]) > 10000000)) {
        throw new ValidationError('employee-update', f, 'مبلغ الموظف غير صحيح');
      }
    }
    for (const f of ['repair_commission_pct', 'sales_commission_pct', 'over_target_pct']) {
      if (p && p[f] != null && p[f] !== '') {
        const v = Number(p[f]);
        if (typeof p[f] === 'boolean' || Array.isArray(p[f])
          || !Number.isFinite(v) || v < 0 || v > 100) {
          throw new ValidationError('employee-update', f, 'نسبة العمولة يجب أن تكون بين 0 و 100');
        }
      }
    }
    if (p && p.linked_user_id !== undefined) this._checkLinkedUser(p.linked_user_id, cur.branch_id);

    this.conn.prepare(`
      UPDATE employees SET
        name=@name, phone=@phone, email=@email, national_id=@nid,
        job_title=@title, department=@dept, salary=@salary,
        salary_type=@salaryType, hourly_rate=@hourlyRate, pay_cycle=@payCycle,
        allowances=@allowances, vacation_balance=@vacBalance,
        hire_date=@hireDate, status=@status, address=@address, notes=@notes,
        repair_commission_pct=@commissionPct,
        sales_commission_pct=@salesPct, monthly_target=@monthlyTarget,
        target_reward=@targetReward, over_target_pct=@overTargetPct,
        target_scope=@targetScope,
        repair_incentive_mode=@repairMode, repair_target_count=@repairTargetCount,
        repair_target_reward=@repairTargetReward,
        repair_over_incentive_type=@repairOverType, repair_over_incentive_value=@repairOverValue,
        shift_start=@shiftStart, shift_end=@shiftEnd, late_grace_minutes=@lateGrace,
        late_deduct_mode=@lateMode, late_deduct_value=@lateValue
      WHERE id=@id
    `).run({
      id,
      name: p.name != null ? String(p.name).trim() : cur.name,
      phone: p.phone != null ? String(p.phone).trim() : cur.phone,
      email: p.email != null ? String(p.email).trim() : cur.email,
      nid: p.national_id != null ? String(p.national_id).trim() : cur.national_id,
      title: p.job_title != null ? String(p.job_title).trim() : cur.job_title,
      dept: p.department != null ? String(p.department).trim() : cur.department,
      salary: p.salary != null ? Number(p.salary) : cur.salary,
      salaryType: p.salary_type != null ? String(p.salary_type) : (cur.salary_type || 'monthly'),
      payCycle: p.pay_cycle != null ? (p.pay_cycle === 'weekly' ? 'weekly' : 'monthly') : (cur.pay_cycle || 'monthly'),
      hourlyRate: p.hourly_rate != null ? Number(p.hourly_rate) : (cur.hourly_rate || 0),
      allowances: p.allowances != null ? Number(p.allowances) : (cur.allowances || 0),
      vacBalance: p.vacation_balance != null ? Number(p.vacation_balance) : (cur.vacation_balance || 21),
      hireDate: p.hire_date != null ? String(p.hire_date) : cur.hire_date,
      status: p.status != null ? String(p.status) : cur.status,
      address: p.address != null ? String(p.address).trim() : cur.address,
      notes: p.notes != null ? String(p.notes) : cur.notes,
      commissionPct: p.repair_commission_pct != null ? Number(p.repair_commission_pct) : (cur.repair_commission_pct || 0),
      salesPct: p.sales_commission_pct != null ? Number(p.sales_commission_pct) : (cur.sales_commission_pct || 0),
      monthlyTarget: p.monthly_target != null ? Number(p.monthly_target) : (cur.monthly_target || 0),
      targetReward: p.target_reward != null ? Number(p.target_reward) : (cur.target_reward || 0),
      overTargetPct: p.over_target_pct != null ? Number(p.over_target_pct) : (cur.over_target_pct || 0),
      targetScope: ['all', 'device', 'accessory', 'repair_part'].includes(p.target_scope)
        ? p.target_scope : (cur.target_scope || 'all'),
      repairMode: ['commission', 'target'].includes(p.repair_incentive_mode)
        ? p.repair_incentive_mode : (cur.repair_incentive_mode || 'commission'),
      repairTargetCount: p.repair_target_count != null
        ? Math.max(0, parseInt(p.repair_target_count, 10) || 0) : (cur.repair_target_count || 0),
      repairTargetReward: p.repair_target_reward != null
        ? Number(p.repair_target_reward) || 0 : (cur.repair_target_reward || 0),
      repairOverType: ['amount', 'percent'].includes(p.repair_over_incentive_type)
        ? p.repair_over_incentive_type : (cur.repair_over_incentive_type || 'amount'),
      repairOverValue: p.repair_over_incentive_value != null
        ? Number(p.repair_over_incentive_value) || 0 : (cur.repair_over_incentive_value || 0),
      shiftStart: p.shift_start !== undefined ? shiftTimeOrNull(p.shift_start) : (cur.shift_start || null),
      shiftEnd: p.shift_end !== undefined ? shiftTimeOrNull(p.shift_end) : (cur.shift_end || null),
      lateGrace: p.late_grace_minutes != null
        ? Math.max(0, parseInt(p.late_grace_minutes, 10) || 0) : (cur.late_grace_minutes || 0),
      lateMode: p.late_deduct_mode != null
        ? lateness.normalizeMode(p.late_deduct_mode) : (cur.late_deduct_mode || 'none'),
      lateValue: p.late_deduct_value != null
        ? Math.max(0, Number(p.late_deduct_value) || 0) : (cur.late_deduct_value || 0),
    });

    if (p.linked_user_id !== undefined) this._linkUser(id, p.linked_user_id);

    // ✅ تغيير نسبة العمولة يسري على المستحق غير المحجوز فقط، وبالتناسب
    //    (المبلغ × الجديدة ÷ القديمة) فيبقى أساس العمولة الأصلي لكل تذكرة.
    const newPct = p.repair_commission_pct != null ? Number(p.repair_commission_pct) : null;
    if (newPct != null && newPct > 0 && newPct !== Number(cur.repair_commission_pct || 0)) {
      // Exact decimal rescale per row (SQLite ROUND mis-rounds halves).
      for (const r of this.conn.prepare(`
        SELECT id, commission_amount, commission_pct FROM technician_commissions
        WHERE employee_id = ? AND entry_type = 'commission' AND status = 'pending'
          AND applied_salary_id IS NULL AND commission_pct > 0 AND commission_pct != ?
      `).all(id, newPct)) {
        this.conn.prepare('UPDATE technician_commissions SET commission_amount = ?, commission_pct = ? WHERE id = ?')
          .run(roundMoney(Number(r.commission_amount) * newPct / Number(r.commission_pct), this._dp()), newPct, r.id);
      }
    }

    const newSalesPct = p.sales_commission_pct != null ? Number(p.sales_commission_pct) : null;
    if (newSalesPct != null && newSalesPct > 0 && newSalesPct !== Number(cur.sales_commission_pct || 0)) {
      // Exact decimal rescale per row (SQLite ROUND mis-rounds halves).
      for (const r of this.conn.prepare(`
        SELECT id, commission_amount, commission_pct FROM sales_commissions
        WHERE employee_id = ? AND entry_type = 'commission' AND status = 'pending'
          AND applied_salary_id IS NULL AND commission_pct > 0 AND commission_pct != ?
      `).all(id, newSalesPct)) {
        this.conn.prepare('UPDATE sales_commissions SET commission_amount = ?, commission_pct = ? WHERE id = ?')
          .run(roundMoney(Number(r.commission_amount) * newSalesPct / Number(r.commission_pct), this._dp()), newSalesPct, r.id);
      }
    }

    this._audit('EMPLOYEE_UPDATED', { id }, actor && actor.userId);
    return { ok: true };
  }

  /**
   * Batch15 security: ربط حساب من فرع آخر بموظفنا (أو حساب شركة من جهاز
   * فرعي) ينقل نسبة المبيعات عبر الفروع. غير الموجود يبقى بلا أثر كالأصل.
   */
  _checkLinkedUser(linkedUserId, empBranch) {
    const luid = parseInt(linkedUserId, 10) || null;
    if (!luid) return;
    const user = this.conn.prepare('SELECT branch_id FROM auth_users WHERE id = ?').get(luid);
    if (!user) return;
    const ub = Number(user.branch_id) || 0;
    if ((ub !== 0 && ub !== Number(empBranch)) || (!this._isHq() && ub !== this._branch())) {
      throw new ValidationError('employee-link', 'linked_user_id', 'المستخدم غير موجود');
    }
  }

  /** ربط/فك ربط حساب الدخول — `db.js:22720`. */
  _linkUser(employeeId, linkedUserId) {
    const luid = parseInt(linkedUserId, 10) || null;
    this.conn.prepare('UPDATE auth_users SET employee_id = NULL WHERE employee_id = ?').run(employeeId);
    if (luid) this.conn.prepare('UPDATE auth_users SET employee_id = ? WHERE id = ?').run(employeeId, luid);
  }

  /** POST /employee-delete/:id — db.js:22962 · حماية التاريخ: موظف له سجل لا يُحذف. */
  remove(id, actor) {
    const employee = this._gateEmployee(
      this.conn.prepare('SELECT * FROM employees WHERE id=?').get(id), 'employee-delete');

    const safeCount = (sql) => {
      try { return this.conn.prepare(sql).get(id).c || 0; } catch (_e) { return 0; }
    };
    const history = [
      ['رواتب', safeCount('SELECT COUNT(*) c FROM employee_salaries WHERE employee_id=?')],
      ['سلف', safeCount('SELECT COUNT(*) c FROM employee_advances WHERE employee_id=?')],
      ['عمولات', safeCount('SELECT COUNT(*) c FROM technician_commissions WHERE employee_id=?')],
      ['خصومات', safeCount('SELECT COUNT(*) c FROM employee_deductions WHERE employee_id=?')],
      ['إجازات', safeCount('SELECT COUNT(*) c FROM employee_vacations WHERE employee_id=?')],
      ['حضور', safeCount('SELECT COUNT(*) c FROM employee_attendance WHERE employee_id=?')],
    ].filter(([, c]) => c > 0);

    if (history.length) {
      const parts = history.map(([k, c]) => `${k}: ${c}`).join('، ');
      throw new ValidationError(
        'employee-delete',
        'id',
        `الموظف عنده تاريخ مسجل (${parts}) — الحذف هيبوظ الكشوف القديمة. حوّله "غير نشط" بدل الحذف`,
      );
    }

    deleteWithTombstones(this.conn, 'employees', 'id=?', id);
    this._audit('EMPLOYEE_DELETED', { id, name: employee.name }, actor && actor.userId);
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // الرواتب
  // ══════════════════════════════════════════════════════════════════

  /**
   * POST /employee-salary-add — db.js:21417.
   *
   * يعيد `{confirm: {...}}` عند تداخل الفترات — المسار يردّها 409 بكود
   * `PERIOD_OVERLAP_CONFIRM` (الأصل يفعلها صراحةً، والواجهة القديمة تعتبرها فشلًا).
   */
  salaryAdd(p, actor) {
    const empId = posInt(p.employee_id, 'invalid_employee_id');

    // 📅 دورة الراتب: الأسبوعي بالأسبوع والشهري بالشهر — ولا صفّ من نوع الآخر.
    const cycleRow = this.conn.prepare('SELECT pay_cycle, branch_id FROM employees WHERE id=?').get(empId);
    if (cycleRow && Number(cycleRow.branch_id) !== this._branch()) {
      throw new NotFoundError('employee-salary-add', 'employee', 'الموظف غير موجود');
    }
    const isWeekly = (cycleRow && cycleRow.pay_cycle) === 'weekly';
    const wantsWeek = p.period_type === 'week'
      || (p.period_start != null && String(p.period_start).trim() !== '');
    if (isWeekly && !wantsWeek) {
      throw new ValidationError(
        'employee-salary-add', 'period_start',
        'الموظف ده راتبه أسبوعي — اختار الأسبوع اللي هتحسب عنه (مش الشهر)',
      );
    }
    if (!isWeekly && wantsWeek) {
      throw new ValidationError(
        'employee-salary-add', 'period_start',
        'الموظف ده راتبه شهري — حساب الأسبوع للموظفين الأسبوعيين بس (غيّر «دورة الراتب» من بيانات الموظف)',
      );
    }
    const confirmOverlap = p.confirm_period_overlap === true || p.confirm_period_overlap === 'true';
    const needConfirm = (message) => ({
      confirm: {
        ok: false, code: 'PERIOD_OVERLAP_CONFIRM', needs_confirm: true, error: message,
      },
    });

    let salMonth;
    let salYear;
    let week = null;
    if (isWeekly) {
      week = PayWeek.resolveWeekPeriod(String(p.period_start || '').trim(), this.payrollWeekStart());
      if (!week.ok) throw new ValidationError('employee-salary-add', 'period_start', week.error);
      salMonth = week.month;
      salYear = week.year;
    } else {
      salMonth = reqStr(p.month, 'month_required');
      salYear = posInt(p.year, 'year_required');
      // Audit-456: شهر 13/سنة 99999 كانا يصنعان راتبًا وهميًا قابلًا للصرف.
      const mNum0 = Number(salMonth);
      const monthOk = (Number.isInteger(mNum0) && mNum0 >= 1 && mNum0 <= 12)
        || AR_MONTHS.includes(salMonth);
      if (!monthOk) throw new ValidationError('employee-salary-add', 'month', 'شهر الراتب غير صحيح');
      if (salYear < 2000 || salYear > 2100) {
        throw new ValidationError('employee-salary-add', 'year', 'سنة الراتب غير صحيحة');
      }
    }
    for (const f of ['base_salary', 'allowances', 'bonus', 'overtime',
      'repair_commission', 'sales_commission', 'absence_deduction', 'insurance',
      'advance_deduction', 'deductions']) {
      if (p[f] != null && p[f] !== ''
        && (!isValidMoney(p[f]) || Number(p[f]) > 10000000)) {
        throw new ValidationError('employee-salary-add', f, 'مبلغ الراتب غير صحيح');
      }
    }

    if (week) {
      // ✅ راتب واحد لكل أسبوع، ولا أسبوعين متداخلين لنفس الموظف.
      const dupW = this.conn.prepare(`
        SELECT id, period_start, period_end FROM employee_salaries
        WHERE ${this._own('')} AND employee_id=? AND period_type='week' AND payment_status != 'cancelled'
          AND period_start <= ? AND period_end >= ?
        ORDER BY id LIMIT 1
      `).get(empId, week.end, week.start);
      if (dupW) {
        throw new ConflictError(
          'employee-salary-add',
          dupW.period_start === week.start
            ? 'فيه راتب متسجل بالفعل لنفس الموظف عن نفس الأسبوع — احذف القديم الأول لو عايز تعيد حسابه'
            : `الأسبوع ده متداخل مع راتب أسبوع ${PayWeek.label(dupW.period_start, dupW.period_end)} المتسجل للموظف`,
        );
      }
      // 🔁 من شهري لأسبوعي: أيام الأسبوع قد تكون دُفعت ضمن الشهر → تأكيد صريح.
      const monthly = [];
      for (const mt of PayWeek.monthsTouched(week.start, week.end)) {
        const keys = salaryMonthKeys(mt.month);
        const row = this.conn.prepare(`
          SELECT id FROM employee_salaries
          WHERE ${this._own('')} AND employee_id=? AND year=? AND month IN (?,?,?)
            AND COALESCE(period_type,'month')='month' AND payment_status != 'cancelled'
          LIMIT 1
        `).get(empId, mt.year, ...keys);
        if (row) monthly.push(`${AR_MONTHS[mt.month - 1]} ${mt.year}`);
      }
      if (monthly.length && !confirmOverlap) {
        return needConfirm(`الموظف متسجل له راتب شهري عن ${monthly.join(' و')} — وأيام من الأسبوع ده جوه الشهر ده. لو الراتب الشهري كان مغطي الأيام دي هتتدفع مرتين. متأكد إنك عايز تحسب الأسبوع؟`);
      }
    } else {
      // ✅ راتب واحد لكل موظف عن نفس الشهر — التكرار كان يصرف الأساسي والعمولة مرتين.
      const dup = this.conn.prepare(`
        SELECT id FROM employee_salaries
        WHERE ${this._own('')} AND employee_id=? AND month=? AND year=? AND payment_status != 'cancelled'
          AND COALESCE(period_type,'month')='month'
      `).get(empId, salMonth, salYear);
      if (dup) {
        throw new ConflictError(
          'employee-salary-add',
          'فيه راتب متسجل بالفعل لنفس الموظف عن نفس الشهر — احذف القديم الأول لو عايز تعيد حسابه',
        );
      }
      // 🔁 من أسبوعي لشهري: أسابيع متسجلة داخل الشهر → تأكيد صريح.
      const mNum = Number(salMonth);
      if (Number.isInteger(mNum) && mNum >= 1 && mNum <= 12) {
        const first = `${salYear}-${String(mNum).padStart(2, '0')}-01`;
        const last = PayWeek.lastDayOfMonth(Number(salYear), mNum);
        const wk = this.conn.prepare(`
          SELECT COUNT(*) c FROM employee_salaries
          WHERE ${this._own('')} AND employee_id=? AND period_type='week' AND payment_status != 'cancelled'
            AND period_start <= ? AND period_end >= ?
        `).get(empId, last, first).c || 0;
        if (wk > 0 && !confirmOverlap) {
          return needConfirm(`الموظف متسجل له ${wk} راتب أسبوعي في الشهر ده — الراتب الشهري الكامل هيدفع الأيام دي مرتين. متأكد؟ (الأفضل تقلل الأساسي بأيام الأسابيع المدفوعة)`);
        }
      }
    }

    // ✅ الأساسي ممكن يكون صفر (موظف بالعمولة فقط) — بس الراتب كله لا يكون فاضيًا.
    const baseSalary = Math.max(0, num(p.base_salary, 0));
    const allowances = num(p.allowances, 0);
    const bonus = num(p.bonus, 0);
    const overtime = num(p.overtime, 0);
    const repairCommission = num(p.repair_commission, 0);
    const salesCommission = num(p.sales_commission, 0);
    const absenceDeduction = num(p.absence_deduction, 0);
    const insurance = num(p.insurance, 0);

    // 🎯 مكافأة التارجت تُحسب هنا (مصدر الحقيقة) من إعدادات الموظف ومبيعات الشهر.
    const empRow = this.conn.prepare(
      'SELECT monthly_target, target_reward, over_target_pct, target_scope FROM employees WHERE id=?',
    ).get(empId);
    let targetBonus = 0;
    let targetAchieved = null;
    let empTarget = Number(empRow && empRow.monthly_target) || 0;
    const empScope = (empRow && empRow.target_scope) || 'all';
    let targetYear = salYear;
    let targetMonth = salMonth;
    if (empTarget > 0) {
      const tm = week ? PayWeek.monthEndInRange(week.start, week.end) : { year: salYear, month: Number(salMonth) };
      if (!tm) {
        empTarget = 0; // أسبوع في نص الشهر — لا تارجت عليه
      } else {
        const prev = this.conn.prepare(
          `SELECT applied_salary_id FROM employee_targets WHERE ${this._own('')} AND employee_id=? AND year=? AND month=?`,
        ).get(empId, tm.year, Number(tm.month));
        const alreadyGiven = prev && prev.applied_salary_id && this.isLiveSalaryId(prev.applied_salary_id);
        if (alreadyGiven) empTarget = 0;
        else {
          targetYear = tm.year;
          targetMonth = week ? String(tm.month).padStart(2, '0') : salMonth;
        }
      }
    }
    if (empTarget > 0) {
      targetAchieved = this.computeSalesTotal(empId, targetYear, targetMonth, empScope).scoped_total;
      if (targetAchieved >= empTarget) {
        targetBonus = this._r2(
          (Number(empRow.target_reward) || 0)
          + Math.round((targetAchieved - empTarget) * (Number(empRow.over_target_pct) || 0)) / 100,
        );
      }
    }

    if (baseSalary + allowances + bonus + overtime + repairCommission + salesCommission + targetBonus <= 0) {
      throw new ValidationError(
        'employee-salary-add', 'base_salary',
        'الراتب فاضي — لازم راتب أساسي أو عمولة أو بدلات أكبر من صفر',
      );
    }

    // ✅ قسط السلفة يُقفل على المتبقي فعليًا (مجموع السلف النشطة)، ولو لا سلفة نشطة لا يُخصم.
    let advanceDeduction = this._r2(num(p.advance_deduction, 0));
    if (advanceDeduction > 0) {
      const advRemaining = this.conn.prepare(`
        SELECT COALESCE(SUM(MAX(0, amount - COALESCE(paid_amount, 0))), 0) AS total
        FROM employee_advances
        WHERE ${this._own('')} AND employee_id = ? AND status IN ('active','approved')
      `).get(empId).total || 0;
      advanceDeduction = Math.min(advanceDeduction, Math.max(0, this._r2(advRemaining)));
    }

    const earnings = this._r2(
      baseSalary + allowances + bonus + overtime + repairCommission + salesCommission + targetBonus,
    );

    // ✅ الخصومات المعلّقة: يُحجز ما يسعه الراتب فقط — الباقي يبقى pending ويُرحّل.
    const targetDeductions = Math.max(0, num(p.deductions, 0));
    const dedIds = Array.isArray(p.deduction_ids)
      ? p.deduction_ids.map((x) => parseInt(x, 10)).filter(Boolean) : [];
    let dedRows = [];
    if (dedIds.length) {
      const ph = dedIds.map(() => '?').join(',');
      dedRows = this.conn.prepare(
        `SELECT * FROM employee_deductions WHERE ${this._own('')} AND id IN (${ph}) AND employee_id=? AND status='pending' AND applied_salary_id IS NULL ORDER BY id ASC`,
      ).all(...dedIds, empId);
    }
    const rowsSum = this._r2(dedRows.reduce((s, d) => s + (d.amount || 0), 0));
    const room = Math.max(0, this._r2(earnings - absenceDeduction - insurance - advanceDeduction));
    const manualExtra = this._r2(Math.min(Math.max(0, targetDeductions - rowsSum), room));
    let rowBudget = this._r2(Math.min(targetDeductions, room) - manualExtra);
    const reservedRows = [];
    for (const d of dedRows) {
      const amt = this._r2(d.amount || 0);
      if (amt <= rowBudget + 0.005) {
        reservedRows.push(d);
        rowBudget = this._r2(rowBudget - amt);
      }
    }
    const reservedSum = this._r2(reservedRows.reduce((s, d) => s + (d.amount || 0), 0));
    const otherDeductions = this._r2(manualExtra + reservedSum);

    const netSalary = Math.max(0, this._r2(
      earnings - (absenceDeduction + otherDeductions + advanceDeduction + insurance),
    ));

    let newSalaryId = null;
    this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO employee_salaries(employee_id,month,year,base_salary,allowances,bonus,overtime,deductions,absence_deduction,advance_deduction,insurance,repair_commission,sales_commission,target_bonus,net_salary,payment_date,payment_status,notes,period_type,period_start,period_end,branch_id)
        VALUES (@empId,@month,@year,@baseSalary,@allowances,@bonus,@overtime,@deductions,@absenceDeduction,@advanceDeduction,@insurance,@repairCommission,@salesCommission,@targetBonus,@netSalary,@paymentDate,@status,@notes,@periodType,@periodStart,@periodEnd,@branch)
      `).run({
        periodType: week ? 'week' : null,
        periodStart: week ? week.start : null,
        periodEnd: week ? week.end : null,
        empId,
        month: salMonth,
        year: salYear,
        baseSalary,
        allowances,
        bonus,
        overtime,
        deductions: otherDeductions,
        absenceDeduction,
        advanceDeduction,
        insurance,
        repairCommission,
        salesCommission,
        targetBonus,
        netSalary,
        paymentDate: (p.payment_date || '').trim() || null,
        status: p.payment_status || 'pending',
        notes: (p.notes || '').trim() || null,
        branch: this._branch(),
      });
      newSalaryId = Number(info.lastInsertRowid);

      // حجز الخصومات التي دخلت في الراتب (تبقى pending وتُستهلك عند الصرف)
      const reserveDed = this.conn.prepare(
        `UPDATE employee_deductions SET applied_salary_id=? WHERE ${this._own('')} AND id=? AND status='pending' AND applied_salary_id IS NULL`,
      );
      for (const d of reservedRows) reserveDed.run(newSalaryId, d.id);

      // 🎁 حجز المكافآت المعلّقة التي دخلت في بند الحوافز
      const bonusIds = Array.isArray(p.bonus_ids)
        ? p.bonus_ids.map((x) => parseInt(x, 10)).filter(Boolean) : [];
      const reserveBonus = this.conn.prepare(
        `UPDATE employee_bonuses SET applied_salary_id=? WHERE ${this._own('')} AND id=? AND employee_id=? AND status='pending' AND applied_salary_id IS NULL`,
      );
      for (const bid of bonusIds) reserveBonus.run(newSalaryId, bid, empId);

      // ✅ حجز العمولات المستحقة غير المحجوزة — شهر الراتب وكل ما قبله (ترحيل المتأخرات).
      if (repairCommission !== 0) {
        if (week) {
          this.conn.prepare(`
            UPDATE technician_commissions SET applied_salary_id=?
            WHERE ${this._own('')} AND employee_id=? AND status='pending' AND applied_salary_id IS NULL
              AND date(created_at)<=?
          `).run(newSalaryId, empId, week.end);
        } else {
          const ym = `${salYear}-${String(salMonth).padStart(2, '0')}`;
          this.conn.prepare(`
            UPDATE technician_commissions SET applied_salary_id=?
            WHERE ${this._own('')} AND employee_id=? AND status='pending' AND applied_salary_id IS NULL
              AND strftime('%Y-%m', created_at)<=?
          `).run(newSalaryId, empId, ym);
        }
      }

      if (salesCommission !== 0) {
        if (week) {
          this.conn.prepare(`
            UPDATE sales_commissions SET applied_salary_id=?
            WHERE ${this._own('')} AND employee_id=? AND status='pending' AND applied_salary_id IS NULL
              AND date(created_at)<=?
          `).run(newSalaryId, empId, week.end);
        } else {
          const ymSales = `${salYear}-${String(salMonth).padStart(2, '0')}`;
          this.conn.prepare(`
            UPDATE sales_commissions SET applied_salary_id=?
            WHERE ${this._own('')} AND employee_id=? AND status='pending' AND applied_salary_id IS NULL
              AND strftime('%Y-%m', created_at)<=?
          `).run(newSalaryId, empId, ymSales);
        }
      }

      // 🎯 تسجيل تقييم التارجت (snapshot) مربوطًا بالراتب ليُشال معه
      if (empTarget > 0 && targetAchieved != null) {
        this.conn.prepare(`
          INSERT INTO employee_targets(employee_id, year, month, target_amount, reward_amount, over_target_pct, achieved_amount, reward_given, status, applied_salary_id, scope, branch_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'evaluated', ?, ?, ?)
          ON CONFLICT(employee_id, year, month) DO UPDATE SET
            target_amount=excluded.target_amount, reward_amount=excluded.reward_amount,
            over_target_pct=excluded.over_target_pct, achieved_amount=excluded.achieved_amount,
            reward_given=excluded.reward_given, status='evaluated', applied_salary_id=excluded.applied_salary_id,
            scope=excluded.scope
        `).run(
          empId, targetYear, Number(targetMonth), empTarget, Number(empRow.target_reward) || 0,
          Number(empRow.over_target_pct) || 0, targetAchieved, targetBonus, newSalaryId, empScope,
          this._branch(),
        );
      }
    });

    return {
      ok: true,
      id: newSalaryId,
      net_salary: netSalary,
      deductions: otherDeductions,
      advance_deduction: advanceDeduction,
      deferred_deductions: dedRows.length - reservedRows.length,
      target_bonus: targetBonus,
      target_achieved: targetAchieved,
      target_amount: empTarget,
      period_type: week ? 'week' : 'month',
      period_start: week ? week.start : null,
      period_end: week ? week.end : null,
      period_label: week ? PayWeek.label(week.start, week.end) : null,
    };
  }

  /** POST /employee-salary-delete/:id — db.js:21716 · راتب مصروف لا يُحذف. */
  salaryDelete(rawId, actor) {
    const id = posInt(rawId, 'invalid_id');
    const salary = this.conn.prepare(
      `SELECT * FROM employee_salaries WHERE ${this._own('')} AND id = ?`,
    ).get(id);
    if (!salary) throw new NotFoundError('employee-salary-delete', 'salary', 'الراتب غير موجود');
    if (salary.payment_status === 'paid') {
      throw new ValidationError('employee-salary-delete', 'id', 'لا يمكن حذف راتب تم صرفه بالفعل');
    }

    this._tx(() => {
      this.conn.prepare(`DELETE FROM employee_salary_deductions WHERE ${this._own('')} AND salary_id = ?`).run(id);
      // فكّ الحجز → يعود للصرف في راتب جديد
      this.conn.prepare(`UPDATE employee_deductions SET applied_salary_id = NULL WHERE ${this._own('')} AND applied_salary_id = ? AND status = 'pending'`).run(id);
      this.conn.prepare(`UPDATE technician_commissions SET applied_salary_id = NULL WHERE ${this._own('')} AND applied_salary_id = ? AND status = 'pending'`).run(id);
      this.conn.prepare(`UPDATE sales_commissions SET applied_salary_id = NULL WHERE ${this._own('')} AND applied_salary_id = ? AND status = 'pending'`).run(id);
      deleteWithTombstones(this.conn, 'employee_targets', 'applied_salary_id = ?', id);
      this.conn.prepare(`UPDATE employee_bonuses SET applied_salary_id = NULL WHERE ${this._own('')} AND applied_salary_id = ? AND status = 'pending'`).run(id);
      this.conn.prepare('DELETE FROM employee_salaries WHERE id = ?').run(id);
    });

    return { ok: true };
  }

  /** POST /employee-salary-deduction-add — db.js:21750 · الخصم لا يجعل الصافي سالبًا. */
  salaryDeductionAdd(p, actor) {
    const salaryId = posInt(p.salary_id, 'invalid_salary_id');
    const name = (p.name || '').trim();
    const amount = num(p.amount, 0);
    if (!name) throw new ValidationError('employee-salary-deduction-add', 'name', 'اسم الخصم مطلوب');
    if (amount <= 0) {
      throw new ValidationError('employee-salary-deduction-add', 'amount', 'قيمة الخصم يجب أن تكون أكبر من صفر');
    }

    const salary = this.conn.prepare(
      `SELECT * FROM employee_salaries WHERE ${this._own('')} AND id = ?`,
    ).get(salaryId);
    if (!salary) throw new NotFoundError('employee-salary-deduction-add', 'salary', 'الراتب غير موجود');
    if (salary.payment_status === 'paid') {
      throw new ValidationError('employee-salary-deduction-add', 'salary_id', 'لا يمكن إضافة خصم لراتب تم صرفه');
    }
    // ✅ الصافي لا يصير سالبًا — صافٍ سالب كان يُسجَّل سحبًا بالسالب في الخزنة.
    if (amount > (salary.net_salary || 0)) {
      throw new ValidationError(
        'employee-salary-deduction-add', 'amount',
        `قيمة الخصم أكبر من صافي الراتب المتبقي (${this._r2(salary.net_salary || 0)} ج.م)`,
      );
    }

    this._tx(() => {
      this.conn.prepare(`
        INSERT INTO employee_salary_deductions (salary_id, employee_id, name, amount, created_by, branch_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(salaryId, salary.employee_id, name, amount, this._actorName(actor), this._branch());
      this.conn.prepare(`
        UPDATE employee_salaries
        SET deductions = COALESCE(deductions,0) + ?, net_salary = net_salary - ?
        WHERE id = ?
      `).run(amount, amount, salaryId);
    });
    return { ok: true };
  }

  /** POST /employee-salary-deduction-delete/:id — db.js:21785. */
  salaryDeductionDelete(rawId) {
    const id = posInt(rawId, 'invalid_id');
    const ded = this.conn.prepare(
      `SELECT * FROM employee_salary_deductions WHERE ${this._own('')} AND id = ?`,
    ).get(id);
    if (!ded) throw new NotFoundError('employee-salary-deduction-delete', 'deduction', 'الخصم غير موجود');
    const salary = this.conn.prepare(
      `SELECT * FROM employee_salaries WHERE ${this._own('')} AND id = ?`,
    ).get(ded.salary_id);
    if (salary && salary.payment_status === 'paid') {
      throw new ValidationError('employee-salary-deduction-delete', 'id', 'لا يمكن تعديل خصومات راتب تم صرفه');
    }

    this._tx(() => {
      this.conn.prepare('DELETE FROM employee_salary_deductions WHERE id = ?').run(id);
      if (salary) {
        this.conn.prepare(`
          UPDATE employee_salaries
          SET deductions = MAX(0, COALESCE(deductions,0) - ?), net_salary = net_salary + ?
          WHERE id = ?
        `).run(ded.amount, ded.amount, ded.salary_id);
      }
    });
    return { ok: true };
  }

  /**
   * POST /employee-salary-pay/:id — db.js:22557.
   *
   * الترتيب مقصود: الحالة ← قيد الخزينة ← استهلاك العمولات المحجوزة ←
   * استرداد قسط السلفة ← استهلاك الخصومات والمكافآت المحجوزة.
   */
  salaryPay(rawId, p, actor) {
    const id = posInt(rawId, 'invalid_id');
    const salary = this.conn.prepare(`
      SELECT s.*, e.name as employee_name FROM employee_salaries s
      LEFT JOIN employees e ON e.id=s.employee_id WHERE ${this._own('s')} AND s.id=?
    `).get(id);
    if (!salary) throw new NotFoundError('employee-salary-pay', 'salary', 'الراتب غير موجود');
    if (salary.payment_status === 'paid') {
      throw new ValidationError('employee-salary-pay', 'id', 'هذا الراتب مصروف بالفعل');
    }

    let paymentMethod = p.payment_method || 'cash';
    let walletType = p.wallet_type || paymentMethod;
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    // 🔒 محفظة صريحة: فرع الجهاز ونشطة فقط، ويُحجز بنوعها الفعلي —
    //    الأصل كان يكتب أي wallet_id أعمى (فرع تاني/موقوفة/وهمية).
    if (walletId) {
      const w = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`,
      ).get(walletId);
      if (!w) throw new NotFoundError('employee-salary-pay', 'wallet', 'المحفظة غير موجودة أو معطلة');
      walletType = w.type;
      paymentMethod = w.type;
    }
    const username = this._actorName(actor);

    this._tx(() => {
      this.conn.prepare(
        "UPDATE employee_salaries SET payment_status='paid', payment_date=datetime('now', 'localtime') WHERE id=?",
      ).run(id);

      // 💸 `repair_shift_salary` لما الصرف من مودال شفت الصيانة — يظهر في تقفيل اليومية.
      const salarySubType = p.source === 'repair_shift' ? 'repair_shift_salary' : null;
      const desc = this.isWeekSalaryRow(salary)
        ? `صرف راتب ${this.salaryPeriodText(salary)} — ${salary.employee_name || ''}`
        : `صرف راتب ${salary.employee_name || ''} - ${salary.month}/${salary.year}`;

      this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by, branch_id)
        VALUES ('withdrawal', ?, ?, 'رواتب', ?, ?, ?, ?, 'salary', ?, ?, ?)
      `).run(
        salarySubType, salary.net_salary, desc,
        paymentMethod === 'mobile_wallet' ? 'card' : paymentMethod === 'bank' ? 'transfer' : paymentMethod,
        walletType, walletId, id, username, this._branch(),
      );

      // ✅ تعليم العمولات المحجوزة **بالراتب** لا بالشهر — عمولة سُجّلت بعد الحساب
      //    لا تُعلَّم «مصروفة» بلا أن تدخل في أي مبلغ.
      this.conn.prepare(`UPDATE sales_commissions SET status='paid' WHERE ${this._own('')} AND applied_salary_id=? AND status='pending'`).run(id);
      const commPaid = this.conn.prepare(
        `UPDATE technician_commissions SET status='paid' WHERE ${this._own('')} AND applied_salary_id=? AND status='pending'`,
      ).run(id);

      // راتب حُسب قبل نظام الحجز — رجوع للتعليم بالشهر (غير المحجوز لرواتب أخرى فقط).
      if (commPaid.changes === 0 && (Number(salary.repair_commission) || 0) !== 0 && !this.isWeekSalaryRow(salary)) {
        const ymKey = `${salary.year}-${String(salary.month).padStart(2, '0')}`;
        this.conn.prepare(`
          UPDATE technician_commissions
          SET status = 'paid'
          WHERE ${this._own('')} AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
            AND strftime('%Y-%m', created_at) = ?
        `).run(salary.employee_id, ymKey);
      }

      // ✅ استرداد قسط السلفة: القسط خُصم أصلًا من الصافي، فهنا يُقدَّم عدّاد
      //    السلف فقط — بلا صفّ خزينة (لا كاش راجع). التوزيع بالأقدم أولًا،
      //    والإقفال بهامش قرش واحد لبواقي القسمة.
      let advLeftover = Number(salary.advance_deduction) || 0;
      if (advLeftover > 0) {
        const advList = this.conn.prepare(`
          SELECT * FROM employee_advances
          WHERE ${this._own('')} AND employee_id = ? AND status IN ('active','approved')
          ORDER BY created_at ASC
        `).all(salary.employee_id);
        for (const adv of advList) {
          if (advLeftover <= 0) break;
          const advRemaining = Math.max(0, (adv.amount || 0) - (adv.paid_amount || 0));
          if (advRemaining <= 0) continue;
          const credit = Math.min(advLeftover, advRemaining);
          let newPaid = roundMoney((adv.paid_amount || 0) + credit, this._dp());
          const newInst = (adv.paid_installments || 0) + 1;
          const closed = (adv.amount - newPaid) <= this._eps();
          if (closed) newPaid = adv.amount;
          this.conn.prepare('UPDATE employee_advances SET paid_amount=?, paid_installments=?, status=? WHERE id=?')
            .run(newPaid, newInst, closed ? 'paid' : 'active', adv.id);
          advLeftover = roundMoney(advLeftover - credit, this._dp());
        }
      }

      this.conn.prepare(`UPDATE employee_deductions SET status='applied', applied_at=datetime('now','localtime') WHERE ${this._own('')} AND applied_salary_id=? AND status='pending'`).run(id);
      this.conn.prepare(`UPDATE employee_bonuses SET status='applied', applied_at=datetime('now','localtime') WHERE ${this._own('')} AND applied_salary_id=? AND status='pending'`).run(id);
    });

    return { ok: true, message: `تم صرف راتب ${salary.employee_name} بنجاح` };
  }

  // ══════════════════════════════════════════════════════════════════
  // الحضور
  // ══════════════════════════════════════════════════════════════════

  /** POST /employee-clock — db.js:21867 · بتوقيت جهاز السيرفر لا جهاز الكاشير. */
  clock(p, actor) {
    const empId = posInt(p.employee_id, 'invalid_employee_id');
    if (p.action !== undefined && p.action !== 'in' && p.action !== 'out') {
      throw new ValidationError('employee-clock', 'action', 'إجراء الحضور غير صحيح (in / out)');
    }
    const action = p.action === 'out' ? 'out' : 'in';

    const emp = this.conn.prepare(`
      SELECT id, name, shift_start, shift_end, late_grace_minutes, late_deduct_mode, late_deduct_value
      FROM employees WHERE ${this._own('')} AND id = ?
    `).get(empId);
    if (!emp) throw new NotFoundError('employee-clock', empId, 'الموظف غير موجود');

    const now = this.conn.prepare("SELECT date('now','localtime') d, strftime('%H:%M','now','localtime') t").get();
    const row = this.conn.prepare(`SELECT * FROM employee_attendance WHERE ${this._own('')} AND employee_id = ? AND date = ?`).get(empId, now.d);

    if (action === 'in') {
      if (row && row.check_in) {
        throw new ConflictError('employee-clock', `${emp.name} مسجّل حضور النهارده من الساعة ${row.check_in}`);
      }
      let attId;
      if (row) {
        this.conn.prepare("UPDATE employee_attendance SET check_in = ?, status = 'present' WHERE id = ?").run(now.t, row.id);
        attId = row.id;
      } else {
        attId = Number(this.conn.prepare(
          "INSERT INTO employee_attendance(employee_id, date, check_in, status, branch_id) VALUES (?, ?, ?, 'present', ?)",
        ).run(empId, now.d, now.t, this._branch()).lastInsertRowid);
      }
      const late = this._applyLatenessOnCheckIn(emp, attId, now.d, now.t, actor);
      this._audit('EMPLOYEE_CLOCK_IN', {
        employee_id: empId, name: emp.name, time: now.t, late_minutes: late.late_minutes, deduction: late.deduction || 0,
      }, actor && actor.userId);
      return {
        ok: true,
        action: 'in',
        date: now.d,
        time: now.t,
        employee_name: emp.name,
        shift_start: emp.shift_start || null,
        late_minutes: late.late_minutes,
        within_grace: !!late.within_grace,
        is_late: !!late.is_late,
        deduction: late.deduction || 0,
        deduction_id: late.deduction_id || null,
      };
    }

    if (!row || !row.check_in) {
      throw new ConflictError('employee-clock', `${emp.name} مسجّلش حضور النهارده الأول`);
    }
    if (row.check_out) {
      throw new ConflictError('employee-clock', `${emp.name} مسجّل انصراف النهارده الساعة ${row.check_out}`);
    }
    this.conn.prepare('UPDATE employee_attendance SET check_out = ? WHERE id = ?').run(now.t, row.id);
    this._audit('EMPLOYEE_CLOCK_OUT', { employee_id: empId, name: emp.name, time: now.t }, actor && actor.userId);
    return {
      ok: true, action: 'out', date: now.d, time: now.t, check_in: row.check_in, employee_name: emp.name,
    };
  }

  /** POST /employee-attendance-add — db.js:21903 · الإدخال اليدوي يُقيَّم بنفس القاعدة. */
  attendanceAdd(p, actor) {
    const empId = posInt(p.employee_id, 'invalid_employee_id');
    const date = reqStr(p.date, 'date_required');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)
      || Number.isNaN(Date.parse(`${date}T00:00:00Z`))
      || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
      throw new ValidationError('employee-attendance-add', 'date', 'تاريخ الحضور غير صحيح');
    }
    // Audit-456: حضور في المستقبل البعيد (2099) كان يُسجَّل ويخصم تأخيرًا.
    {
      const today = this.conn.prepare("SELECT date('now','localtime','+1 day') d").get().d;
      if (date > today) {
        throw new ValidationError('employee-attendance-add', 'date', 'تاريخ الحضور في المستقبل');
      }
    }
    this._ownEmployeeOr404('employee-attendance-add', empId);
    const dupAtt = this.conn.prepare(
      `SELECT id FROM employee_attendance WHERE ${this._own('')} AND employee_id = ? AND date = ?`,
    ).get(empId, date);
    if (dupAtt) throw new ConflictError('employee-attendance-add', 'فيه سجل حضور لنفس الموظف في نفس اليوم بالفعل');

    // الأصل بلا معاملة: فشل جلسة لاحقة يترك صف الحضور وخصم التأخير قائمين.
    const info = this.conn.prepare(`
      INSERT INTO employee_attendance(employee_id,date,check_in,check_out,status,notes,branch_id)
      VALUES (@empId,@date,@checkIn,@checkOut,@status,@notes,@branch)
    `).run({
      empId,
      date,
      checkIn: (p.check_in || '').trim() || null,
      checkOut: (p.check_out || '').trim() || null,
      status: p.status || 'present',
      notes: (p.notes || '').trim() || null,
      branch: this._branch(),
    });
    const attendanceId = Number(info.lastInsertRowid);

    let lateInfo = null;
    const manualCheckIn = (p.check_in
      || (Array.isArray(p.sessions) && p.sessions[0] && p.sessions[0].check_in) || '').trim();
    if (manualCheckIn && p.skip_late_eval !== true) {
      const empRow = this.conn.prepare(`
        SELECT id, name, shift_start, shift_end, late_grace_minutes, late_deduct_mode, late_deduct_value
        FROM employees WHERE id = ?
      `).get(empId);
      if (empRow) lateInfo = this._applyLatenessOnCheckIn(empRow, attendanceId, date, manualCheckIn, actor);
    }

    if (Array.isArray(p.sessions) && p.sessions.length > 0) {
      const ins = this.conn.prepare(`
        INSERT INTO attendance_sessions(attendance_id,check_in,check_out,session_number,notes,branch_id)
        VALUES (@attId,@checkIn,@checkOut,@sessionNum,@notes,@branch)
      `);
      p.sessions.forEach((session, idx) => {
        if (session.check_in) {
          ins.run({
            attId: attendanceId,
            checkIn: session.check_in.trim(),
            checkOut: (session.check_out || '').trim() || null,
            sessionNum: idx + 1,
            notes: (session.notes || '').trim() || null,
            branch: this._branch(),
          });
        }
      });
    }
    return { ok: true, id: attendanceId, late: lateInfo };
  }

  /** POST /employee-attendance-delete/:id — db.js:22014 · خصم التأخير المعلّق يُشال معه. */
  attendanceDelete(id, actor) {
    const attId = posInt(id, 'invalid_id');
    const attRow = this.conn.prepare(
      'SELECT late_deduction_id, branch_id FROM employee_attendance WHERE id = ?',
    ).get(attId);
    if (!attRow) return { ok: true };
    // 🔒 حارس الملكية عندهم (M141 trigger) يرفض حذف صف فرع آخر بـ500
    if (Number(attRow.branch_id) !== Number(this._branch())) {
      throw new Error('هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
    }
    if (attRow.late_deduction_id) {
      this.conn.prepare(
        "DELETE FROM employee_deductions WHERE id = ? AND status = 'pending' AND applied_salary_id IS NULL",
      ).run(attRow.late_deduction_id);
    }
    this.conn.prepare('DELETE FROM attendance_sessions WHERE attendance_id=?').run(attId);
    deleteWithTombstones(this.conn, 'employee_attendance', 'id=?', attId);
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // فترات الحضور المتعددة — db.js:21991-22060 (4.3.1)
  // لا تناديها شاشة الريندرر في أيٍّ من النظامين (عميل موبايل/LAN)،
  // لكن غيابها كان 501 على عقد قائم. العزل: فرع الجهاز وحده في
  // القراءة والكتابة — الأصل يعدّل/يحذف بالمعرّف بلا فحص فرع،
  // وذاك تسريب لا يُنسخ (PARTIAL-security مقصود).
  // ══════════════════════════════════════════════════════════════════

  /** GET /attendance-sessions[?attendance_id=] — db.js:21991. */
  attendanceSessions(url) {
    const raw = url && url.searchParams ? url.searchParams.get('attendance_id') : null;
    let sql = `SELECT * FROM attendance_sessions WHERE ${this._own('')} AND 1=1`;
    const args = [];
    if (raw) {
      sql += ' AND attendance_id = ?';
      args.push(posInt(raw, 'invalid_attendance_id'));
    }
    sql += ' ORDER BY session_number ASC';
    return this.conn.prepare(sql).all(...args);
  }

  /** POST /attendance-session-add — db.js:22006 · الرقم التالي تلقائيًا. */
  attendanceSessionAdd(p = {}) {
    const attId = posInt(p.attendance_id, 'invalid_attendance_id');
    const checkIn = reqStr(p.check_in, 'check_in_required');
    const checkOut = (typeof p.check_out === 'string' ? p.check_out.trim() : '') || null;
    const notes = (typeof p.notes === 'string' ? p.notes.trim() : '') || null;
    const att = this.conn.prepare(
      `SELECT id FROM employee_attendance WHERE ${this._own('')} AND id = ?`,
    ).get(attId);
    if (!att) throw new NotFoundError('attendance-session-add', attId, 'سجل الحضور غير موجود');
    const last = this.conn.prepare(
      `SELECT MAX(session_number) AS max_num FROM attendance_sessions WHERE ${this._own('')} AND attendance_id = ?`,
    ).get(attId);
    const info = this.conn.prepare(`
      INSERT INTO attendance_sessions(attendance_id, check_in, check_out, session_number, notes, branch_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(attId, checkIn, checkOut, (Number(last && last.max_num) || 0) + 1, notes, this._branch());
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  /** POST /attendance-session-update/:id — db.js:22030. */
  attendanceSessionUpdate(id, p = {}) {
    const sessionId = posInt(id, 'invalid_id');
    const checkIn = reqStr(p.check_in, 'check_in_required');
    const checkOut = (typeof p.check_out === 'string' ? p.check_out.trim() : '') || null;
    const notes = (typeof p.notes === 'string' ? p.notes.trim() : '') || null;
    const info = this.conn.prepare(`
      UPDATE attendance_sessions SET check_in = ?, check_out = ?, notes = ?
      WHERE ${this._own('')} AND id = ?
    `).run(checkIn, checkOut, notes, sessionId);
    if (!info.changes) {
      throw new NotFoundError('attendance-session-update', sessionId, 'فترة الحضور غير موجودة');
    }
    return { ok: true };
  }

  /** POST /attendance-session-delete/:id — db.js:22047. */
  attendanceSessionDelete(id) {
    const sessionId = posInt(id, 'invalid_id');
    const info = this.conn.prepare(
      `DELETE FROM attendance_sessions WHERE ${this._own('')} AND id = ?`,
    ).run(sessionId);
    if (!info.changes) {
      throw new NotFoundError('attendance-session-delete', sessionId, 'فترة الحضور غير موجودة');
    }
    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // السلف
  // ══════════════════════════════════════════════════════════════════

  /**
   * 💵 فحص كاب المسحوبات — db.js:22164 و22220 (نفس المنطق في المسارين).
   * يعيد `{blocked: {...}}` أو `null`.
   */
  _advanceCap(empId, amount, p, source) {
    const capNow = new Date();
    const avail = this.availability(empId, capNow.getFullYear(), capNow.getMonth() + 1);
    const instCount = Number(p.installments_count) || 1;
    const chargeThisMonth = instCount > 1
      ? Math.min(amount, Number(p.installment_amount) || amount)
      : amount;
    if (chargeThisMonth <= avail.available + 0.005) return null;

    const admin = p.admin_override ? this._verifyAdmin(p.admin_username, p.admin_password) : null;
    if (!admin) {
      return {
        blocked: {
          ok: false,
          code: 'SALARY_EXHAUSTED',
          error: `الموظف استنفد راتب ${avail.period ? 'الأسبوع' : 'الشهر'} — المتاح ${avail.available.toFixed(this._dp())} ج.م فقط (يمكن للمدير تجاوز الحد)`,
          available: avail.available,
          entitlement: avail.entitlement,
          drawn: avail.drawn,
        },
      };
    }
    // الأصل: `source:'drawer'` في مسار الدرج وحده (db.js:22315) — بلا حقل في الإضافة.
    const details = {
      employee_id: empId, amount, available: avail.available, admin: admin.username,
    };
    if (source === 'drawer') details.source = 'drawer';
    this._audit('ADVANCE_CAP_OVERRIDE', details, admin.id);
    return null;
  }

  /** POST /employee-advance-add — db.js:22146 · `active` = صرف فوري. */
  advanceAdd(p, actor) {
    const empId = posInt(p.employee_id, 'invalid_employee_id');
    if (!isValidMoney(p.amount, { positive: true }) || Number(p.amount) > 10000000) {
      throw new ValidationError('employee-advance-add', 'amount', 'مبلغ السلفة يجب أن يكون أكبر من صفر');
    }
    const amount = Number(p.amount) || 0;
    const status = p.status || 'pending';
    if (!['pending', 'active', 'approved'].includes(status)) {
      throw new ValidationError('employee-advance-add', 'status', 'حالة السلفة غير صحيحة');
    }
    // Audit-456: أقساط 0/100000 كانت تُحفظ وتفسد حساب القسط.
    if (p.installments_count != null && p.installments_count !== '') {
      const ic = Number(p.installments_count);
      if (typeof p.installments_count === 'boolean' || Array.isArray(p.installments_count)
        || !Number.isInteger(ic) || ic < 1 || ic > 60) {
        throw new ValidationError('employee-advance-add', 'installments_count', 'عدد الأقساط يجب أن يكون بين 1 و 60');
      }
    }
    if (p.installment_amount != null && p.installment_amount !== ''
      && !isValidMoney(p.installment_amount)) {
      throw new ValidationError('employee-advance-add', 'installment_amount', 'قيمة القسط غير صحيحة');
    }
    const paymentMethod = p.payment_method || 'cash';
    const walletType = p.wallet_type || paymentMethod;
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    const username = this._actorName(actor);

    if (status === 'active' && amount > 0) {
      const cap = this._advanceCap(empId, amount, p, 'advance');
      if (cap) return cap.blocked;
    }

    // 🛡️ Batch15 security (PARTIAL vs original): original books an advance
    // for a cross-branch employee (name/salary leak, own-branch stamp) and
    // books safe_transactions to any supplied wallet_id blindly
    // (cross-branch/inactive/unknown, payload wallet_type). Guard both:
    // employee must belong to the device branch (unknown keeps original
    // FK/cap flow), supplied wallet must be own-branch + active and books
    // its actual type. Declared diffs in harness evidence.
    const empRow = this.conn.prepare('SELECT id, name, branch_id FROM employees WHERE id = ?').get(empId);
    if (empRow && Number(empRow.branch_id) !== Number(this._branch())) {
      throw new NotFoundError('employee-advance-add', 'employee', 'الموظف غير موجود');
    }
    let bookWalletType = walletType;
    let walletMismatch = false;
    if (walletId) {
      const w = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE branch_id = ${Number(this._branch())} AND id = ? AND is_active = 1`,
      ).get(walletId);
      if (!w) throw new NotFoundError('employee-advance-add', 'wallet', 'المحفظة غير موجودة أو معطلة');
      walletMismatch = w.type !== walletType;
      bookWalletType = w.type;
    }

    let advanceId = null;
    this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO employee_advances(employee_id,amount,installments_count,installment_amount,start_date,reason,status,payment_method,wallet_type,wallet_id,branch_id)
        VALUES (@empId,@amount,@count,@installment,@start,@reason,@status,@pm,@wt,@wid,@branch)
      `).run({
        empId,
        amount,
        count: Number(p.installments_count) || 1,
        installment: Number(p.installment_amount) || amount || 0,
        start: p.start_date || null,
        reason: (p.reason || '').trim() || null,
        status,
        pm: paymentMethod,
        wt: bookWalletType,
        wid: walletId,
        branch: this._branch(),
      });
      advanceId = Number(info.lastInsertRowid);

      // لو السلفة صُرفت فعلاً (active) → تخرج كاش من الخزينة/المحفظة كـ«مقدم راتب».
      // لا تحديث يدوي لرصيد المحفظة: `payment_wallets` بلا عمود `balance`، والرصيد
      // محسوب من `safe_transactions`، وقيد السحب فوقه يخصمه صحيحًا.
      if (status === 'active' && amount > 0) {
        const emp = empRow;
        const desc = `سلفة (مقدم راتب) - ${emp ? emp.name : ''}`;
        const stInfo = this.conn.prepare(`
          INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by, branch_id)
          VALUES ('withdrawal', 'advance', ?, 'سلف', ?, ?, ?, ?, 'advance', ?, 0, 1, ?, ?)
        `).run(
          amount, desc,
          walletMismatch
            ? (bookWalletType === 'mobile_wallet' ? 'card' : bookWalletType === 'bank' ? 'transfer' : 'cash')
            : (paymentMethod === 'mobile_wallet' ? 'card' : paymentMethod === 'bank' ? 'transfer' : paymentMethod),
          bookWalletType, walletId, advanceId, username, this._branch(),
        );
        this.conn.prepare("UPDATE employee_advances SET disbursement_tx_id=?, disbursed_at=datetime('now','localtime') WHERE id=?")
          .run(Number(stInfo.lastInsertRowid), advanceId);
      }
    });

    return { ok: true, id: advanceId };
  }

  /**
   * POST /drawer-employee-advance — db.js:22220.
   *
   * الفلوس تخرج من **الدرج** فعليًا ⇒ `cash_ledger` (لحسابات الشفت والكاش
   * المتوقع)، ولا `safe_transactions` هنا: السحب يُرحَّل للخزنة عند تقفيل
   * الشفت مثل أي مصروف درج، وإلا حُسب مرتين.
   */
  drawerAdvance(p, actor) {
    const empId = posInt(p.employee_id, 'invalid_employee_id');
    if (!isValidMoney(p.amount, { positive: true }) || Number(p.amount) > 10000000) throw new ValidationError('drawer-employee-advance', 'amount', 'المبلغ يجب أن يكون أكبر من صفر');
    const amount = Number(p.amount) || 0;
    const note = sanitizeText(p.note || '', 500);
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'معرف المحفظة غير صحيح') : null;
    const walletType = sanitizeEnum(p.wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');

    const emp = this.conn.prepare('SELECT id, name, branch_id FROM employees WHERE id=?').get(empId);
    // 🛡️ Batch15 security: cross-branch employee reads as not-found
    // (original returns the other branch's name and books the advance).
    if (!emp || Number(emp.branch_id) !== Number(this._branch())) {
      throw new NotFoundError('drawer-employee-advance', 'employee', 'الموظف غير موجود');
    }

    if (p.installments_count != null && p.installments_count !== '') {
      const ic = Number(p.installments_count);
      if (typeof p.installments_count === 'boolean' || Array.isArray(p.installments_count)
        || !Number.isInteger(ic) || ic < 1 || ic > 60) {
        throw new ValidationError('drawer-employee-advance', 'installments_count', 'عدد الأقساط يجب أن يكون بين 1 و 60');
      }
    }
    const cap = this._advanceCap(empId, amount, p, 'drawer');
    if (cap) return cap.blocked;

    // الأصل (db.js:22320): ensureWalletId — المعرّف الصريح يُقبل لو من فرعنا
    // ونشط ومن نفس النوع، وإلا الافتراضية من النوع (تُنشأ لو غائبة).
    const finalWalletId = ensureWalletId(this.conn, walletType, walletId);

    let advanceId = null;
    this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO employee_advances(employee_id,amount,installments_count,installment_amount,start_date,reason,status,payment_method,wallet_type,wallet_id,disbursed_at,branch_id)
        VALUES (?,?,?,?,date('now','localtime'),?,'active',?,?,?,datetime('now','localtime'),?)
      `).run(
        empId,
        amount,
        Number(p.installments_count) || 1,
        Number(p.installment_amount) || amount,
        note || 'سلفة من درج الكاش',
        walletType === 'bank' ? 'transfer' : walletType === 'mobile_wallet' ? 'card' : 'cash',
        walletType,
        finalWalletId,
        this._branch(),
      );
      advanceId = Number(info.lastInsertRowid);

      // خروج الفلوس من الدرج — منسوب للمستخدم الحالي (نافذة الشفت per-user).
      this.conn.prepare(`
        INSERT INTO cash_ledger (kind, amount, ref, wallet_type, wallet_id, note, category, user_id, username, branch_id)
        VALUES ('out', ?, ?, ?, ?, ?, 'سلفة موظف', ?, ?, ?)
      `).run(
        amount,
        `employee_advance_${advanceId}`,
        walletType,
        finalWalletId,
        `سلفة موظف - ${emp.name}${note ? ` — ${note}` : ''}`,
        this._userIdOrNull(actor && actor.userId),
        (actor && actor.username) ? String(actor.username) : 'unknown',
        this._branch(),
      );
    });

    return { ok: true, id: advanceId, employee_name: emp.name };
  }

  /** POST /employee-advance-approve/:id — db.js:22306. */
  _gateAdvance(id, route) {
    const adv = this.conn.prepare('SELECT * FROM employee_advances WHERE id=?').get(id);
    if (!adv) throw new NotFoundError(route, 'advance', 'السلفة غير موجودة');
    const emp = this.conn.prepare('SELECT branch_id FROM employees WHERE id = ?').get(adv.employee_id);
    const own = Number(adv.branch_id) === Number(this._branch())
      || (emp && Number(emp.branch_id) === Number(this._branch()));
    if (!own && !this._isHq()) throw new NotFoundError(route, 'advance', 'السلفة غير موجودة');
    return adv;
  }

  advanceApprove(rawId) {
    const id = posInt(rawId, 'invalid_id');
    // Audit-456: اعتماد/رفض/سداد بأي ترتيب وأي فرع كان يمر — آلة حالات.
    const adv = this._gateAdvance(id, 'employee-advance-approve');
    if (!['pending'].includes(adv.status)) {
      throw new ConflictError('employee-advance-approve', 'السلفة ليست بانتظار الاعتماد');
    }
    this.conn.prepare("UPDATE employee_advances SET status='active', approved_at=datetime('now', 'localtime') WHERE id=?").run(id);
    return { ok: true };
  }

  /** POST /employee-advance-reject/:id — db.js:22312. */
  advanceReject(rawId) {
    const id = posInt(rawId, 'invalid_id');
    const adv = this._gateAdvance(id, 'employee-advance-reject');
    if (!['pending'].includes(adv.status)) {
      throw new ConflictError('employee-advance-reject', 'لا يمكن رفض سلفة معتمدة أو مصروفة');
    }
    this.conn.prepare("UPDATE employee_advances SET status='rejected' WHERE id=?").run(id);
    return { ok: true };
  }

  /** POST /employee-advance-pay/:id — db.js:22318 · الإقفال بهامش قرش. */
  advancePay(rawId, p) {
    const id = posInt(rawId, 'invalid_id');
    if (p.amount != null && p.amount !== '' && !isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('employee-advance-pay', 'amount', 'مبلغ السداد غير صحيح');
    }
    const amount = Number(p.amount) || 0;
    const advance = this._gateAdvance(id, 'employee-advance-pay');
    if (!['active', 'approved'].includes(advance.status)) {
      throw new ConflictError('employee-advance-pay', 'السلفة ليست نشطة — لا يمكن سداد قسط منها');
    }

    const remaining = Math.max(0, (advance.amount || 0) - (advance.paid_amount || 0));
    const credit = Math.min(amount, remaining);
    let newPaid = roundMoney((advance.paid_amount || 0) + credit, this._dp());
    const newInstallments = (advance.paid_installments || 0) + 1;
    const closed = (advance.amount - newPaid) <= this._eps();
    if (closed) newPaid = advance.amount;

    this.conn.prepare('UPDATE employee_advances SET paid_amount=?, paid_installments=?, status=? WHERE id=?')
      .run(newPaid, newInstallments, closed ? 'paid' : 'active', id);

    return { ok: true, paid_amount: newPaid, status: closed ? 'paid' : 'active' };
  }

  /** POST /employee-advance-delete/:id — db.js:22340 · عكس حركة الخزينة (soft-delete). */
  advanceDelete(rawId, actor) {
    const id = posInt(rawId, 'invalid_id');
    const adv = this._gateAdvance(id, 'employee-advance-delete');
    // لو خُصم منها أقساط من الرواتب لا تُحذف — وإلا رجع كاش أكثر من اللازم.
    if ((adv.paid_amount || 0) > 0) {
      throw new ValidationError('employee-advance-delete', 'id', 'السلفة اتخصم منها أقساط بالفعل — لا يمكن حذفها');
    }

    this._tx(() => {
      if (adv.disbursement_tx_id) {
        this.conn.prepare("UPDATE safe_transactions SET deleted_at=datetime('now','localtime'), deleted_by=? WHERE id=? AND deleted_at IS NULL")
          .run(this._actorName(actor), adv.disbursement_tx_id);
      }
      this.conn.prepare('DELETE FROM employee_advances WHERE id=?').run(id);
    });

    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // الخصومات والمكافآت والإجازات
  // ══════════════════════════════════════════════════════════════════

  /** POST /employee-deduction-add — db.js:22383. */
  deductionAdd(p, actor) {
    if (!isValidMoney(p.amount, { positive: true }) || Number(p.amount) > 10000000) {
      throw new ValidationError('employee-deduction-add', 'amount', 'مبلغ الخصم يجب أن يكون أكبر من صفر');
    }
    this._ownEmployeeOr404('employee-deduction-add', posInt(p.employee_id, 'invalid_employee_id'));
    const info = this.conn.prepare(`
      INSERT INTO employee_deductions(employee_id, amount, reason, status, created_by, branch_id)
      VALUES (@empId, @amount, @reason, 'pending', @by, @branch)
    `).run({
      empId: posInt(p.employee_id, 'invalid_employee_id'),
      amount: Number(p.amount) || 0,
      reason: (p.reason || '').trim() || null,
      by: this._actorName(actor),
      branch: this._branch(),
    });
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  /** POST /employee-deduction-delete/:id — db.js:22399 · المعلّق وحده يُحذف. */
  deductionDelete(id, actor) {
    const dedId = posInt(id, 'invalid_id');
    const d = this.conn.prepare('SELECT * FROM employee_deductions WHERE id=?').get(dedId);
    if (!d) throw new NotFoundError('employee-deduction-delete', dedId, 'الخصم غير موجود');
    if (Number(d.branch_id) !== Number(this._branch())) {
      throw new Error('هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
    }
    if (d.status === 'applied') {
      throw new ValidationError('employee-deduction-delete', 'id', 'هذا الخصم اتخصم من راتب بالفعل — لا يمكن حذفه');
    }
    if (d.applied_salary_id) {
      throw new ValidationError('employee-deduction-delete', 'id', 'الخصم محجوز لراتب معلّق — احذف الراتب الأول');
    }

    this.conn.prepare('DELETE FROM employee_deductions WHERE id=?').run(dedId);

    // 👷 خصم قطعة تالفة: القطعة ترجع «هالك عادي» وحدها (الربط في صفّ الخصم) —
    //    نترك أثرًا في سجل التذكرة ليبقى التاريخ مفهومًا.
    if (d.repair_ticket_part_id) {
      try {
        const tp = this.conn.prepare(`
          SELECT rtp.ticket_id, rp.name FROM repair_ticket_parts rtp
          JOIN repair_parts rp ON rp.id = rtp.part_id WHERE rtp.id = ?
        `).get(d.repair_ticket_part_id);
        if (tp) {
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by) VALUES (?, 'note', ?, ?)")
            .run(
              tp.ticket_id,
              `↩️ الخصم على الفني للقطعة التالفة ${tp.name} (${d.amount} ج.م) اتلغى من شاشة الموظفين — القطعة بقت هالك عادي`,
              this._actorName(actor),
            );
        }
      } catch (_e) { /* أثر في السجل فقط — لا يوقف الحذف */ }
    }
    return { ok: true };
  }

  /** POST /employee-bonus-add — db.js:22441. */
  bonusAdd(p, actor) {
    if (!isValidMoney(p.amount, { positive: true }) || Number(p.amount) > 10000000) {
      throw new ValidationError('employee-bonus-add', 'amount', 'مبلغ المكافأة يجب أن يكون أكبر من صفر');
    }
    this._ownEmployeeOr404('employee-bonus-add', posInt(p.employee_id, 'invalid_employee_id'));
    const info = this.conn.prepare(`
      INSERT INTO employee_bonuses(employee_id, amount, reason, status, created_by, branch_id)
      VALUES (@empId, @amount, @reason, 'pending', @by, @branch)
    `).run({
      empId: posInt(p.employee_id, 'invalid_employee_id'),
      amount: Number(p.amount) || 0,
      reason: (p.reason || '').trim() || null,
      by: this._actorName(actor),
      branch: this._branch(),
    });
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  /** POST /employee-bonus-delete/:id — db.js:22457. */
  bonusDelete(id) {
    const bonusId = posInt(id, 'invalid_id');
    const b = this.conn.prepare('SELECT * FROM employee_bonuses WHERE id=?').get(bonusId);
    if (!b) throw new NotFoundError('employee-bonus-delete', bonusId, 'المكافأة غير موجودة');
    if (Number(b.branch_id) !== Number(this._branch())) {
      throw new Error('هذا السجل يخص فرعاً آخر — الحذف غير مسموح');
    }
    if (b.status === 'applied') {
      throw new ValidationError('employee-bonus-delete', 'id', 'المكافأة اتصرفت في راتب بالفعل — لا يمكن حذفها');
    }
    if (b.applied_salary_id) {
      throw new ValidationError('employee-bonus-delete', 'id', 'المكافأة محجوزة لراتب معلّق — احذف الراتب الأول');
    }
    deleteWithTombstones(this.conn, 'employee_bonuses', 'id=?', bonusId);
    return { ok: true };
  }

  /** POST /employee-deductions-apply — db.js:22469. */
  deductionsApply(p) {
    const ids = Array.isArray(p.ids) ? p.ids.map((x) => parseInt(x, 10)).filter(Boolean) : [];
    const salaryId = p.salary_id ? parseInt(p.salary_id, 10) : null;
    if (!ids.length) return { ok: true, applied: 0 };
    const placeholders = ids.map(() => '?').join(',');
    const info = this.conn.prepare(`
      UPDATE employee_deductions SET status='applied', applied_salary_id=?, applied_at=datetime('now','localtime')
      WHERE id IN (${placeholders}) AND status='pending' AND ${this._own('')}
    `).run(salaryId, ...ids);
    return { ok: true, applied: info.changes };
  }

  /** POST /employee-vacation-add — db.js:22506. */
  vacationAdd(p) {
    const empId = posInt(p.employee_id, 'invalid_employee_id');
    const emp = this.conn.prepare('SELECT branch_id FROM employees WHERE id = ?').get(empId);
    if (emp) this._gateEmployee(emp, 'employee-vacation-add');
    // Audit-456: تواريخ وهمية/معكوسة وأيام من العميل وحالة approved
    // جاهزة كانت تمر — الاعتماد هو من يخصم الرصيد، فالإنشاء pending دائمًا
    // والأيام تُحسب من التواريخ إن غابت ولا تتجاوز مدى الإجازة.
    const fromDate = reqStr(p.from_date, 'from_date_required');
    const toDate = reqStr(p.to_date, 'to_date_required');
    const validDay = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x)
      && !Number.isNaN(Date.parse(`${x}T00:00:00Z`))
      && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
    if (!validDay(fromDate) || !validDay(toDate) || toDate < fromDate) {
      throw new ValidationError('employee-vacation-add', 'from_date', 'تواريخ الإجازة غير صحيحة');
    }
    const spanDays = Math.round(
      (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / 86400000) + 1;
    if (spanDays > 366) {
      throw new ValidationError('employee-vacation-add', 'to_date', 'مدة الإجازة أكبر من المسموح');
    }
    let daysCount = spanDays;
    if (p.days_count != null && p.days_count !== '') {
      const dc = Number(p.days_count);
      if (typeof p.days_count === 'boolean' || Array.isArray(p.days_count)
        || !Number.isFinite(dc) || dc <= 0 || dc > spanDays) {
        throw new ValidationError('employee-vacation-add', 'days_count', 'عدد أيام الإجازة غير صحيح');
      }
      daysCount = dc;
    }
    const info = this.conn.prepare(`
      INSERT INTO employee_vacations(employee_id,vacation_type,from_date,to_date,days_count,reason,status,branch_id)
      VALUES (@empId,@type,@from,@to,@days,@reason,@status,@branch)
    `).run({
      empId,
      type: p.vacation_type || 'annual',
      from: fromDate,
      to: toDate,
      days: daysCount,
      reason: (p.reason || '').trim() || null,
      status: 'pending',
      branch: this._branch(),
    });
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  /** POST /employee-vacation-approve/:id — db.js:22523 · السنوية تُخصم من الرصيد. */
  _gateVacation(id, route) {
    const vacation = this.conn.prepare('SELECT * FROM employee_vacations WHERE id=?').get(id);
    if (!vacation) return null;
    const emp = this.conn.prepare('SELECT branch_id FROM employees WHERE id = ?').get(vacation.employee_id);
    const own = Number(vacation.branch_id) === this._branch()
      || (emp && Number(emp.branch_id) === this._branch());
    if (!own && !this._isHq()) throw new NotFoundError(route, 'vacation', 'الإجازة غير موجودة');
    return vacation;
  }

  vacationApprove(id) {
    const vacation = this._gateVacation(id, 'employee-vacation-approve');
    if (!vacation) throw new NotFoundError('employee-vacation-approve', 'vacation', 'الإجازة غير موجودة');
    // Audit-456: الاعتماد المكرر كان يخصم رصيد الإجازة كل مرة.
    if (vacation.status === 'approved') {
      throw new ConflictError('employee-vacation-approve', 'الإجازة معتمدة بالفعل');
    }
    if (vacation.status === 'rejected') {
      throw new ConflictError('employee-vacation-approve', 'الإجازة مرفوضة — أنشئ طلبًا جديدًا');
    }

    this._tx(() => {
      this.conn.prepare("UPDATE employee_vacations SET status='approved', approved_at=datetime('now', 'localtime') WHERE id=?").run(id);
      if (vacation.vacation_type === 'annual') {
        this.conn.prepare('UPDATE employees SET vacation_balance = vacation_balance - ? WHERE id=?')
          .run(vacation.days_count, vacation.employee_id);
      }
    });
    return { ok: true };
  }

  /** POST /employee-vacation-reject/:id — db.js:22542. */
  vacationReject(id) {
    const vacation = this._gateVacation(id, 'employee-vacation-reject');
    if (!vacation) throw new NotFoundError('employee-vacation-reject', 'vacation', 'الإجازة غير موجودة');
    if (vacation.status === 'rejected') {
      throw new ConflictError('employee-vacation-reject', 'الإجازة مرفوضة بالفعل');
    }
    this._tx(() => {
      // رفض بعد اعتماد يعيد رصيد الإجازة السنوية المخصوم.
      if (vacation.status === 'approved' && vacation.vacation_type === 'annual') {
        this.conn.prepare('UPDATE employees SET vacation_balance = vacation_balance + ? WHERE id=?')
          .run(vacation.days_count, vacation.employee_id);
      }
      this.conn.prepare("UPDATE employee_vacations SET status='rejected' WHERE id=?").run(id);
    });
    return { ok: true };
  }

  /** POST /employee-vacation-delete/:id — db.js:22548. */
  vacationDelete(id) {
    const vacation = this._gateVacation(id, 'employee-vacation-delete');
    if (!vacation) throw new NotFoundError('employee-vacation-delete', 'vacation', 'الإجازة غير موجودة');
    this._tx(() => {
      if (vacation.status === 'approved' && vacation.vacation_type === 'annual') {
        this.conn.prepare('UPDATE employees SET vacation_balance = vacation_balance + ? WHERE id=?')
          .run(vacation.days_count, vacation.employee_id);
      }
      this.conn.prepare('DELETE FROM employee_vacations WHERE id=?').run(id);
    });
    return { ok: true };
  }
}

module.exports = { EmployeeBackend, shiftTimeOrNull, salaryMonthKeys, AR_MONTHS };
