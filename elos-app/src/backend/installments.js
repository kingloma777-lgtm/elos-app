'use strict';

/**
 * 📋 الأقساط — خطط التقسيط والعقود والتحصيل والتسوية المبكرة والطواقم.
 *
 * المرجع: `D:\elos-full\db.js` — 24106-25060.
 *
 * ═══ ما يجب أن يُفهَم قبل قراءة الكود ═══
 * لعقد التقسيط **ثلاثة دفاتر**:
 *   • `installment_plans`        — العقد (الإجمالي، المقدم، الفائدة، الجدول).
 *   • `installment_payments`     — جدول الأقساط (لكل قسط مبلغه واستحقاقه).
 *   • `installment_collections`  — **كل حركة تحصيل** سطر مستقل. هو مصدر
 *     «اتحصّل كام وإمتى ومين حصّل» و«محصّل الشهر» — لا حالة القسط وحدها.
 *
 * والقواعد المالية المنقولة كما هي:
 *
 *   • **الدفعة الجزئية تُحصَّل من الأصل فقط**، والغرامة تُحصَّل مرة واحدة
 *     مع آخر دفعة تقفل القسط (`willComplete`) — لا على كل دفعة جزئية.
 *   • **الزيادة على القسط** (`carry_forward`) تُخصم من الأقساط الجاية
 *     بالترتيب، ولكل قسط اتخصم منه حركة تحصيل مستقلة.
 *   • **الغرامة إيراد إضافي** لا يقلّل أصل دين العميل؛ الدين ينقص بالأصل
 *     فقط (`totalPrincipal`).
 *   • **`installment-create` بيع جهاز + خطة + جدول + خزينة في معاملة واحدة**:
 *     الجهاز يُباع، المقدم والمصاريف الإدارية تدخل الدرج، والعمولة على ربح
 *     الجهاز (`بيع − خصم − تكلفة`)، والفائدة والمصاريف إيراد تمويل.
 *   • **الحذف (أدمن) بلا أي تحصيل فقط**؛ عقد عليه تحصيلات يُرفض حذفه لأن
 *     فلوسًا دخلت الخزنة ولها إيصالات. والحذف يعكس كل أثر الإنشاء: الجهاز
 *     للمخزن، البيعة تُمسح، المقدم يُشال/يُعكس، العمولة والنقاط تُعكس.
 *   • **كل حذف على جدول يُرفع للسحابة يمرّ من `deleteWithTombstones`**.
 */

const {
  BackendError, ValidationError, NotFoundError, ConflictError, ForbiddenError, CODES,
} = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, roundMoney, isValidMoney, strictNum, strictId } = require('./money');
const { currentBranchId } = require('./settings');
const { reqStr, num, posInt, posNum } = require('./text');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { reverseSalesCommission } = require('./sale-reversals');
const loyalty = require('./loyalty');
const { touchRow } = require('../sync/touch');

/** `roundMoney` عند الأصل بلا dp صريح — منازل العملة من القاعدة. */
class InstallmentBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة الأقساط');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  /**
   * أخطاء المعاملة عند الأصل تُغلَّف برسالة العملية وحالة 500
   * (`err('فشل في …: ' + error.message, 500)`) — لا رسالة SQLite الخام.
   * خطأ عادي (لا BackendError) حتى يترجمه الموزِّع إلى 500 بنفس النص.
   */
  _txWrapped(prefix, fn) {
    try { return this._tx(fn); } catch (e) { throw new Error(prefix + (e && e.message ? e.message : String(e))); }
  }

  _dp() { return moneyDp(this.conn); }

  _r(v) { return roundMoney(v, this._dp()); }

  _branch() { return currentBranchId(this.conn); }

  /** `ownBranchOnly(alias)` — db.js:381: فرع الجهاز وحده، بلا نطاق عرض. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  /** `branchScope(alias, url)` — db.js:348: نطاق العرض. */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }

  /** فرع العرض الفعلي: فرع المستخدم المربوط إن وُجد، وإلا فرع الجهاز. */
  _viewBranch() {
    if (this.views && typeof this.views.currentBranch === 'function') {
      return Number(this.views.currentBranch()) || 1;
    }
    return this._branch();
  }

  /** هل فرع العرض هو الرئيسي — `isHqDevice()` عندهم (db.js:286). */
  _isHq() {
    // Violent-audit: مربوط بفرع الرئيسي ليس مشرف HQ — كان يرى أقساط
    // كل الفروع (اسم/رقم) وينشئ خططًا لعملاء فروع أخرى.
    if (this.views && typeof this.views.boundBranch === 'function' && this.views.boundBranch()) return false;
    if (this.views && typeof this.views.isHq === 'function') return Boolean(this.views.isHq());
    try {
      const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(this._branch());
      return Boolean(row && row.is_hq);
    } catch (_e) { return false; }
  }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  /**
   * `recordSalesCommission` — db.js:1077.
   * البائع مربوط بالمستخدم عبر `users.employee_id` (أو موظف مختار صراحةً).
   * فشلها لا يُفشل البيعة (`try/catch` داخلي عندهم).
   */
  _recordCommission({ userId, sellerEmployeeId, invoiceNumber, saleType, saleId, profit }) {
    try {
      let emp = null;
      if (sellerEmployeeId) {
        const e = this.conn.prepare(
          "SELECT id, name, sales_commission_pct FROM employees WHERE id = ? AND status = 'active'"
        ).get(Number(sellerEmployeeId));
        emp = (e && Number(e.sales_commission_pct) > 0) ? e : null;
      } else if (userId) {
        const e = this.conn.prepare(`
          SELECT e.id, e.name, e.sales_commission_pct
          FROM users u JOIN employees e ON e.id = u.employee_id
          WHERE u.id = ? AND e.status = 'active'
        `).get(Number(userId));
        emp = (e && Number(e.sales_commission_pct) > 0) ? e : null;
      }
      if (!emp) return;
      const dp = this._dp();
      const profitBase = roundMoney(Number(profit) || 0, dp);
      if (profitBase <= 0) return;
      const pct = Number(emp.sales_commission_pct) || 0;
      const amount = dp === 3
        ? Math.round(profitBase * pct * 10) / 1000
        : Math.round(profitBase * pct) / 100;
      if (amount <= 0) return;
      this.conn.prepare(`
        INSERT INTO sales_commissions
          (employee_id, employee_name, user_id, invoice_number, sale_type, sale_id,
           profit_base, commission_pct, commission_amount, entry_type, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'commission', 'pending')
      `).run(emp.id, emp.name, userId, invoiceNumber || null, saleType, saleId, profitBase, pct, amount);
    } catch (e) { console.warn('[SALES-COMM] record failed:', e.message); }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /installment-plans — db.js:24107 · خطة أقساط مبسّطة
  // ══════════════════════════════════════════════════════════════════
  createPlan(p = {}) {
    const clientId = posInt(p.client_id, 'معرف العميل مطلوب', 'client_id');
    const totalAmount = posNum(p.total_amount, 'المبلغ الإجمالي مطلوب', 'total_amount');
    if (p.down_payment !== undefined && !isValidMoney(p.down_payment)) {
      throw new BackendError(CODES.INVALID_INPUT, 'مبلغ خطة الأقساط غير صالح');
    }
    const downPayment = num(p.down_payment, 0);
    const installmentsCount = posInt(p.installments_count, 'عدد الأقساط مطلوب', 'installments_count');
    const frequency = p.frequency || 'monthly';
    if (!['monthly', 'weekly'].includes(frequency)) {
      throw new BackendError(CODES.INVALID_INPUT, 'دورية الأقساط غير صحيحة');
    }
    if (p.sale_id !== undefined && p.sale_id !== null && p.sale_id !== '' && strictId(p.sale_id) === null) {
      throw new BackendError(CODES.INVALID_INPUT, 'معرف البيع غير صحيح');
    }
    const startDate = reqStr(p.start_date, 'تاريخ أول قسط مطلوب', 'start_date');
    const saleId = p.sale_id || null;
    const saleType = p.sale_type || 'device';
    const invoiceNumber = p.invoice_number || null;
    const deviceName = p.device_name || '';
    const notes = p.notes || '';

    // 🛡️ Audit-A: مقدم سالب/أكبر من الإجمالي، عدد أقساط ضخم (100000 صف
    // وتذكير)، تاريخ غير صالح (500)، وعميل فرع آخر (خطة بفرع الجهاز
    // باسم عميل فرع آخر تتسرب لقائمة الفرع).
    if (!isValidMoney(totalAmount) || !isValidMoney(downPayment)) {
      throw new BackendError(CODES.INVALID_INPUT, 'مبلغ خطة الأقساط غير صالح');
    }
    if (downPayment > totalAmount + 0.005) {
      throw new BackendError(CODES.INVALID_INPUT, 'المقدم أكبر من إجمالي الخطة');
    }
    if (installmentsCount < 1 || installmentsCount > 120) {
      throw new BackendError(CODES.INVALID_INPUT, 'عدد الأقساط غير صحيح');
    }
    const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
    const parsedDate = dateParts ? new Date(startDate + 'T00:00:00') : null;
    if (!dateParts || Number.isNaN(parsedDate.getTime())
        || parsedDate.getFullYear() !== Number(dateParts[1])
        || parsedDate.getMonth() + 1 !== Number(dateParts[2])
        || parsedDate.getDate() !== Number(dateParts[3])
        || Number(dateParts[1]) < 2000 || Number(dateParts[1]) > 2100) {
      throw new BackendError(CODES.INVALID_INPUT, 'تاريخ أول قسط غير صحيح');
    }
    const client = this.conn.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
    if (!client || (!this._isHq() && Number(client.branch_id) !== this._viewBranch())) {
      throw new BackendError(CODES.NOT_FOUND, 'العميل غير موجود');
    }

    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);
    const remainingAmount = Math.max(0, totalAmount - downPayment);
    const installmentAmount = r(remainingAmount / installmentsCount);

    const planId = this._txWrapped('فشل في إنشاء خطة الأقساط: ', () => {
      const planResult = this.conn.prepare(`
        INSERT INTO installment_plans
          (sale_id, sale_type, client_id, total_amount, down_payment, remaining_amount,
           installments_count, installment_amount, frequency, start_date, status, notes, invoice_number, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
      `).run(saleId, saleType, clientId, totalAmount, downPayment, remainingAmount,
        installmentsCount, installmentAmount, frequency, startDate, notes, invoiceNumber,
        Number(client.branch_id) || this._viewBranch());
      const id = Number(planResult.lastInsertRowid);

      for (let i = 0; i < installmentsCount; i++) {
        // تاريخ الاستحقاق — نفس دلالة الأصل حرفًا (toISOString هنا، لا المحلي).
        const dueDate = new Date(startDate);
        if (frequency === 'monthly') {
          dueDate.setMonth(dueDate.getMonth() + i);
        } else if (frequency === 'weekly') {
          dueDate.setDate(dueDate.getDate() + (i * 7));
        }
        const dueDateStr = dueDate.toISOString().slice(0, 10);

        const amount = (i === installmentsCount - 1)
          ? r(remainingAmount - installmentAmount * (installmentsCount - 1))
          : installmentAmount;

        const reminderResult = this.conn.prepare(`
          INSERT INTO reminders (title, description, reminder_date, reminder_time, category, priority, status, related_type, related_id)
          VALUES (?, ?, ?, '09:00', 'payment', 'high', 'pending', 'client', ?)
        `).run(
          `قسط ${i + 1}/${installmentsCount} - ${client.name}`,
          `قسط ${amount.toLocaleString()} ج.م - ${deviceName || 'فاتورة'} ${invoiceNumber ? '#' + invoiceNumber : ''}`,
          dueDateStr,
          clientId
        );

        this.conn.prepare(`
          INSERT INTO installment_payments (plan_id, installment_number, due_date, amount, status, reminder_id, branch_id)
          VALUES (?, ?, ?, ?, 'pending', ?, ?)
        `).run(id, i + 1, dueDateStr, amount, reminderResult.lastInsertRowid,
          Number(client.branch_id) || this._viewBranch());
      }
      return id;
    });

    return {
      ok: true,
      id: planId,
      message: `تم إنشاء خطة تقسيط (${installmentsCount} ${frequency === 'monthly' ? 'شهر' : 'أسبوع'})`,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /installment-plans — db.js:24187
  // ══════════════════════════════════════════════════════════════════
  listPlans(url) {
    const q = url && url.searchParams ? url.searchParams : new URLSearchParams();
    const clientId = q.get('client_id');
    const status = q.get('status');
    const search = (q.get('q') || '').trim();
    const lim = Math.min(Math.max(parseInt(q.get('limit') || '0', 10) || 0, 0), 500);
    const offset = Math.max(parseInt(q.get('offset') || '0', 10) || 0, 0);

    let where = ` WHERE ${this._scope('ip', url)} AND 1=1`;
    const args = [];
    if (clientId) { where += ` AND ip.client_id = ?`; args.push(Number(clientId)); }
    if (status) { where += ` AND ip.status = ?`; args.push(status); }
    if (search) {
      const like = '%' + search + '%';
      where += ` AND (c.name LIKE ? OR c.phone LIKE ? OR ip.device_name LIKE ? OR ip.invoice_number LIKE ?)`;
      args.push(like, like, like, like);
    }

    const rows = this.conn.prepare(`
      SELECT ip.*, c.name as client_name, c.phone as client_phone,
             (SELECT COUNT(*) FROM installment_payments pay
               WHERE pay.plan_id = ip.id AND pay.status != 'paid'
                 AND pay.due_date < date('now','localtime')) AS overdue_count,
             (SELECT COALESCE(SUM(pay.amount), 0) FROM installment_payments pay
               WHERE pay.plan_id = ip.id AND pay.status != 'paid'
                 AND pay.due_date < date('now','localtime')) AS overdue_amount,
             (SELECT COUNT(*) FROM installment_payments pay
               WHERE pay.plan_id = ip.id AND pay.status = 'paid') AS paid_count,
             (SELECT COALESCE(SUM(pay.paid_amount), 0) FROM installment_payments pay
               WHERE pay.plan_id = ip.id) AS paid_amount,
             (SELECT MIN(pay.due_date) FROM installment_payments pay
               WHERE pay.plan_id = ip.id AND pay.status != 'paid') AS next_due_date
      FROM installment_plans ip
      LEFT JOIN clients c ON c.id = ip.client_id
      ${where}
      ORDER BY ip.created_at DESC
      ${lim ? 'LIMIT ? OFFSET ?' : ''}`).all(...(lim ? [...args, lim, offset] : args));

    // بدون limit: مصفوفة كما يتوقّعها `clients.html`.
    if (!lim) return rows;

    const total = this.conn.prepare(
      `SELECT COUNT(*) AS cnt FROM installment_plans ip
       LEFT JOIN clients c ON c.id = ip.client_id ${where}`
    ).get(...args).cnt;
    return {
      ok: true, plans: rows, total, offset, limit: lim,
      has_more: offset + rows.length < total,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /installment-plans/:id — db.js:24244
  // ══════════════════════════════════════════════════════════════════
  planDetail(id, url) {
    const plan = this.conn.prepare(`
      SELECT ip.*, c.name as client_name, c.phone as client_phone
      FROM installment_plans ip
      LEFT JOIN clients c ON c.id = ip.client_id
      WHERE ip.id = ?
    `).get(id);
    if (!plan) throw new BackendError(CODES.NOT_FOUND, 'خطة الأقساط غير موجودة');

    const payments = this.conn.prepare(`
      SELECT * FROM installment_payments WHERE ${this._scope('', url)} AND plan_id = ? ORDER BY installment_number
    `).all(id);

    const paidCount = payments.filter((x) => x.status === 'paid').length;
    const paidTotal = payments.reduce((s, x) => s + (Number(x.paid_amount) || 0), 0);

    return { ...plan, payments, paid_count: paidCount, paid_total: paidTotal };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /installment-pay/:id — db.js:24265 · سداد قسط (كامل/جزئي/زيادة)
  // ══════════════════════════════════════════════════════════════════
  pay(paymentId, p = {}, actor = {}) {
    const session = actor || {};
    const payment = this.conn.prepare(`
      SELECT ip.*, ipl.client_id, ipl.invoice_number, ipl.id as plan_id, ipl.installments_count,
             ipl.sale_id, ipl.late_fee_per_day, ipl.branch_id AS plan_branch_id, c.name as client_name
      FROM installment_payments ip
      JOIN installment_plans ipl ON ipl.id = ip.plan_id
      LEFT JOIN clients c ON c.id = ipl.client_id
      WHERE ip.id = ?
    `).get(paymentId);

    if (!payment) throw new BackendError(CODES.NOT_FOUND, 'القسط غير موجود');
    const boundPay = Number(session.branchId) || 0;
    if (boundPay && Number(payment.plan_branch_id) !== boundPay) {
      throw new BackendError(CODES.NOT_FOUND, 'القسط غير موجود');
    }
    if (payment.status === 'paid') throw new BackendError(CODES.INVALID_INPUT, 'هذا القسط مدفوع بالفعل');

    const paymentMethod = String(p.payment_method || 'cash').trim().toLowerCase();
    if (!['cash', 'card', 'transfer', 'check', 'bank', 'wallet', 'mobile_wallet', 'instapay', 'visa'].includes(paymentMethod)) {
      throw new BackendError(CODES.INVALID_INPUT, 'طريقة الدفع غير صحيحة');
    }
    const walletType = p.wallet_type || paymentMethod;
    if (!['cash', 'card', 'transfer', 'check', 'bank', 'wallet', 'mobile_wallet', 'instapay', 'visa'].includes(String(walletType).trim().toLowerCase())) {
      throw new BackendError(CODES.INVALID_INPUT, 'نوع المحفظة غير صحيح');
    }
    if (p.wallet_id !== undefined && p.wallet_id !== null && p.wallet_id !== '' && strictId(p.wallet_id) === null) {
      throw new BackendError(CODES.INVALID_INPUT, 'معرف المحفظة غير صحيح');
    }
    const walletId = p.wallet_id ? strictId(p.wallet_id) : null;
    if (walletId !== null) {
      const w = this.conn.prepare('SELECT id FROM payment_wallets WHERE id = ? AND is_active = 1 AND branch_id = ?')
        .get(walletId, Number(payment.plan_branch_id) || this._viewBranch());
      if (!w) throw new BackendError(CODES.NOT_FOUND, 'المحفظة غير موجودة أو معطلة');
    }
    const fromPos = p.from_pos === true;

    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);

    // 🕒 غرامة التأخير: أيام التأخير × غرامة اليوم
    const todayStr = new Date().toLocaleDateString('en-CA');
    const msPerDay = 24 * 60 * 60 * 1000;
    const daysLate = Math.max(0, Math.round((new Date(todayStr) - new Date(payment.due_date)) / msPerDay));
    const perDay = Number(payment.late_fee_per_day || 0);
    const computedLateFee = r(daysLate * perDay);
    if (p.late_fee !== undefined && p.late_fee !== null && p.late_fee !== ''
        && !isValidMoney(p.late_fee)) {
      throw new BackendError(CODES.INVALID_INPUT, 'غرامة التأخير غير صالحة');
    }
    const lateFeeRaw = (p.late_fee !== undefined && p.late_fee !== null && p.late_fee !== '')
      ? strictNum(p.late_fee)
      : computedLateFee;

    // 💵 السداد الجزئي: `amount` = الجزء المحصّل من أصل القسط.
    const alreadyPaid = r(Number(payment.paid_amount) || 0);
    const dueLeft = r(Number(payment.amount) - alreadyPaid);
    if (dueLeft <= 0.005) throw new BackendError(CODES.INVALID_INPUT, 'القسط ده متحصّل بالكامل');

    let principal = dueLeft;
    const carryForward = p.carry_forward === true;
    let carryExtra = 0;
    if (p.amount !== undefined && p.amount !== null && p.amount !== '') {
      if (!isValidMoney(p.amount, { positive: true })) {
        throw new BackendError(CODES.INVALID_INPUT, 'المبلغ المحصّل لازم يكون أكبر من صفر');
      }
      principal = r(strictNum(p.amount));
      if (!isFinite(principal) || principal <= 0) {
        throw new BackendError(CODES.INVALID_INPUT, 'المبلغ المحصّل لازم يكون أكبر من صفر');
      }
      if (principal > dueLeft + 0.005) {
        if (!carryForward) {
          throw new BackendError(CODES.INVALID_INPUT, `المبلغ أكبر من المتبقّي على القسط (${dueLeft})`);
        }
        carryExtra = r(principal - dueLeft);
        principal = dueLeft;
      }
    }

    // الأقساط اللي هتاخد الزيادة — المفتوحة اللي بعد القسط ده بالترتيب
    const carryTargets = [];
    if (carryExtra > 0) {
      const nextOnes = this.conn.prepare(`
        SELECT * FROM installment_payments
        WHERE plan_id = ? AND status != 'paid' AND id != ?
        ORDER BY installment_number
      `).all(payment.plan_id, paymentId);
      let left = carryExtra;
      for (const n of nextOnes) {
        if (left <= 0.005) break;
        const nLeft = r(Number(n.amount) - (Number(n.paid_amount) || 0));
        if (nLeft <= 0.005) continue;
        const take = r(Math.min(nLeft, left));
        carryTargets.push({ row: n, take, completes: take >= nLeft - 0.005 });
        left = r(left - take);
      }
      if (left > 0.005) {
        throw new BackendError(CODES.INVALID_INPUT,
          `الزيادة (${carryExtra}) أكبر من المتبقّي على باقي أقساط العقد`);
      }
    }

    const willComplete = (alreadyPaid + principal) >= Number(payment.amount) - 0.005;
    // ⚠️ الغرامة تُحصَّل مرة واحدة مع آخر دفعة تقفل القسط.
    const lateFee = willComplete ? lateFeeRaw : 0;
    const totalPrincipal = r(principal + carryExtra);
    const totalCollected = r(totalPrincipal + lateFee);

    this._txWrapped('فشل في سداد القسط: ', () => {
      // 1) سطر مستقل لكل عملية تحصيل
      this.conn.prepare(`
        INSERT INTO installment_collections
          (plan_id, payment_id, amount, late_fee, payment_method, wallet_type, wallet_id, user_id, username)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(payment.plan_id, paymentId, principal, lateFee, paymentMethod, walletType, walletId,
        session.userId, session.username);

      // 2) ملخّص القسط
      if (willComplete) {
        this.conn.prepare(`
          UPDATE installment_payments
          SET status = 'paid', paid_amount = amount, paid_date = datetime('now','localtime'),
              payment_method = ?, wallet_type = ?, wallet_id = ?,
              late_fee = COALESCE(late_fee,0) + ?, days_late = ?
          WHERE id = ?
        `).run(paymentMethod, walletType, walletId, lateFee, daysLate, paymentId);
      } else {
        this.conn.prepare(`
          UPDATE installment_payments
          SET paid_amount = COALESCE(paid_amount,0) + ?,
              payment_method = ?, wallet_type = ?, wallet_id = ?, days_late = ?
          WHERE id = ?
        `).run(principal, paymentMethod, walletType, walletId, daysLate, paymentId);
        // 4.3.1: جزئي — paid_date فاضي فالرفع التزايدي مش هيلقطه (db.js:24416).
        touchRow(this.conn, 'installment_payments', paymentId);
      }

      // 2.ب — الزيادة على الأقساط الجاية
      for (const t of carryTargets) {
        this.conn.prepare(`
          INSERT INTO installment_collections
            (plan_id, payment_id, amount, late_fee, payment_method, wallet_type, wallet_id, user_id, username, notes)
          VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?)
        `).run(payment.plan_id, t.row.id, t.take, paymentMethod, walletType, walletId,
          session.userId, session.username, `زيادة من تحصيل القسط ${payment.installment_number}`);
        if (t.completes) {
          this.conn.prepare(`
            UPDATE installment_payments
            SET status = 'paid', paid_amount = amount, paid_date = datetime('now','localtime'),
                payment_method = ?, wallet_type = ?, wallet_id = ?,
                notes = COALESCE(notes,'') || ' [سُدّد مقدمًا مع القسط ${payment.installment_number}]'
            WHERE id = ?
          `).run(paymentMethod, walletType, walletId, t.row.id);
          if (t.row.reminder_id) {
            this.conn.prepare(`UPDATE reminders SET status = 'completed', completed_at = datetime('now','localtime') WHERE id = ?`).run(t.row.reminder_id);
          }
        } else {
          this.conn.prepare(`
            UPDATE installment_payments
            SET paid_amount = COALESCE(paid_amount,0) + ?, payment_method = ?, wallet_type = ?, wallet_id = ?
            WHERE id = ?
          `).run(t.take, paymentMethod, walletType, walletId, t.row.id);
          touchRow(this.conn, 'installment_payments', t.row.id);
        }
      }

      // 3) تسجيل في الدرج أو الخزنة (المحصّل + الزيادة + الغرامة)
      const carryNote = carryExtra > 0
        ? ` + زيادة ${carryExtra} اتخصمت من ${carryTargets.map((t) => 'قسط ' + t.row.installment_number).join('، ')}`
        : '';
      const part = (willComplete ? '' : ` (دفعة جزئية — متبقّي ${r(dueLeft - principal)})`) + carryNote;
      const desc = `سداد قسط ${payment.installment_number}/${payment.installments_count} - ${payment.client_name} - فاتورة ${payment.invoice_number || ''}${lateFee > 0 ? ` (غرامة تأخير ${lateFee} ج.م)` : ''}${part}`;
      if (fromPos) {
        this.conn.prepare(`
          INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
          VALUES ('in', ?, ?, ?, ?, ?, ?, ?)
        `).run(totalCollected, `installment_${payment.plan_id}`, desc, walletType, walletId, session.userId, session.username);
      } else {
        this.conn.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'تحصيل أقساط', ?, ?, ?, ?, 'installment', ?, ?)
        `).run(totalCollected, desc,
          paymentMethod === 'mobile_wallet' ? 'card' : paymentMethod === 'bank' ? 'transfer' : paymentMethod,
          walletType, walletId, payment.plan_id, session.username);
      }

      // 3.ب — تقليل دين العميل بالمحصّل من **أصل** الأقساط فقط
      if (payment.sale_id) {
        this.conn.prepare(`UPDATE sales SET paid_now = ROUND(paid_now + ?, ?) WHERE id = ?`).run(totalPrincipal, this._dp(), payment.sale_id);
      }

      // 4) التذكير يُقفل عند اكتمال القسط فقط
      if (willComplete && payment.reminder_id) {
        this.conn.prepare(`UPDATE reminders SET status = 'completed', completed_at = datetime('now','localtime') WHERE id = ?`).run(payment.reminder_id);
      }

      // 5) اكتمال الخطة عند سداد كل الأقساط
      const remaining = this.conn.prepare(`SELECT COUNT(*) as cnt FROM installment_payments WHERE plan_id = ? AND status != 'paid'`).get(payment.plan_id);
      if (remaining.cnt === 0) {
        this.conn.prepare(`UPDATE installment_plans SET status = 'completed' WHERE id = ?`).run(payment.plan_id);
      }
      // 4.3.1: أي دفعة بتغيّر «المتبقي» المرفوع مع صف الخطة، وصف الخطة نفسه
      // مابيتغيّرش فيه تاريخ — يتلمس مع كل دفعة ناجحة (db.js:24486).
      touchRow(this.conn, 'installment_plans', payment.plan_id);
    });

    const leftAfter = r(dueLeft - principal);
    const carried = carryTargets.map((t) => ({
      installment_number: t.row.installment_number, applied: t.take, completed: t.completes,
    }));
    const carryMsg = carryExtra > 0
      ? ` + ${carryExtra} اتخصمت من ${carried.map((c) => `القسط ${c.installment_number}${c.completed ? ' (اتقفل)' : ''}`).join('، ')}`
      : '';
    return {
      ok: true,
      message: (willComplete
        ? `تم سداد القسط ${payment.installment_number} بالكامل`
        : `تم تحصيل دفعة جزئية — متبقّي ${leftAfter} على القسط ${payment.installment_number}`) + carryMsg,
      partial: !willComplete,
      collected: totalPrincipal,
      collected_on_installment: principal,
      carry_extra: carryExtra,
      carried,
      remaining_on_installment: leftAfter,
      late_fee: lateFee,
      days_late: daysLate,
      total_collected: totalCollected,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /installment-update/:planId — db.js:24482 · تعديل عقد
  // ══════════════════════════════════════════════════════════════════
  updatePlan(planId, p = {}, actor = {}) {
    const session = actor || {};
    const plan = this.conn.prepare(`
      SELECT ip.*, c.name as client_name FROM installment_plans ip
      LEFT JOIN clients c ON c.id = ip.client_id WHERE ip.id = ?
    `).get(planId);
    if (!plan) throw new BackendError(CODES.NOT_FOUND, 'العقد غير موجود');
    if (plan.status !== 'active') {
      throw new BackendError(CODES.INVALID_INPUT, 'العقد مش نشط — مفيش تعديل على عقد مكتمل');
    }

    const payments = this.conn.prepare(
      `SELECT * FROM installment_payments WHERE plan_id = ? ORDER BY installment_number`
    ).all(planId);
    const hasCollections = payments.some((x) => x.status === 'paid' || (Number(x.paid_amount) || 0) > 0.005);

    const has = (k) => p[k] !== undefined && p[k] !== null && p[k] !== '';
    const wantsSchedule = has('start_date') || has('months') || has('custom_monthly');
    if (wantsSchedule && hasCollections) {
      throw new BackendError(CODES.INVALID_INPUT,
        'العقد عليه تحصيلات — الجدول (التاريخ/الشهور/القسط) مش بيتعدل بعد أول تحصيل. ينفع تعدّل بيانات العقد بس.');
    }

    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);

    let schedule = null;
    if (wantsSchedule) {
      const months = has('months') ? posInt(p.months, 'عدد الشهور غير صحيح', 'months') : Number(plan.installments_count);
      if (months < 1 || months > 120) throw new BackendError(CODES.INVALID_INPUT, 'عدد الشهور غير صحيح');
      const startDate = has('start_date') ? reqStr(p.start_date, 'تاريخ أول قسط مطلوب', 'start_date') : plan.start_date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) throw new BackendError(CODES.INVALID_INPUT, 'تاريخ أول قسط غير صحيح');
      const payable = r(Number(plan.remaining_amount));
      const evenMonthly = r(payable / months);
      let monthly = evenMonthly;
      const customMonthly = has('custom_monthly') ? r(Math.max(0, Number(p.custom_monthly) || 0)) : 0;
      if (customMonthly > 0 && months > 1 &&
          customMonthly >= evenMonthly - 0.005 &&
          customMonthly * (months - 1) < payable) {
        monthly = customMonthly;
      }
      schedule = { months, startDate, payable, monthly };
    }

    this._txWrapped('فشل في تعديل العقد: ', () => {
      const sets = []; const args = [];
      const strField = (key, col, max) => {
        if (p[key] === undefined) return;
        const v = p[key] === null ? null : String(p[key]).trim().slice(0, max || 200);
        sets.push(`${col} = ?`); args.push(v || null);
      };
      strField('client_national_id', 'client_national_id', 40);
      strField('guarantor_name', 'guarantor_name', 120);
      strField('guarantor_phone', 'guarantor_phone', 40);
      strField('guarantor_national_id', 'guarantor_national_id', 40);
      strField('notes', 'notes', 2000);
      if (p.late_fee_per_day !== undefined) {
        sets.push('late_fee_per_day = ?');
        args.push(Math.max(0, Number(p.late_fee_per_day) || 0));
      }
      if (schedule) {
        sets.push('installments_count = ?', 'installment_amount = ?', 'start_date = ?');
        args.push(schedule.months, schedule.monthly, schedule.startDate);
      }
      if (sets.length) {
        args.push(planId);
        this.conn.prepare(`UPDATE installment_plans SET ${sets.join(', ')} WHERE id = ?`).run(...args);
        // 4.3.1: تعديل الخطة مابيحرّكش تاريخًا تبص عليه دالة الرفع (db.js:24588).
        touchRow(this.conn, 'installment_plans', planId);
      }

      if (schedule) {
        for (const old of payments) {
          if (old.reminder_id) this.conn.prepare(`DELETE FROM reminders WHERE id = ?`).run(old.reminder_id);
        }
        deleteWithTombstones(this.conn, 'installment_payments', 'plan_id = ?', planId);

        const baseDate = new Date(schedule.startDate + 'T00:00:00');
        const label = plan.device_name || 'جهاز';
        for (let i = 0; i < schedule.months; i++) {
          const due = new Date(baseDate);
          due.setMonth(due.getMonth() + i);
          const dueStr = due.toLocaleDateString('en-CA');
          const amount = (i === schedule.months - 1)
            ? r(schedule.payable - schedule.monthly * (schedule.months - 1))
            : schedule.monthly;
          const reminderResult = this.conn.prepare(`
            INSERT INTO reminders (title, description, reminder_date, reminder_time, category, priority, status, related_type, related_id)
            VALUES (?, ?, ?, '09:00', 'payment', 'high', 'pending', 'client', ?)
          `).run(`قسط ${i + 1}/${schedule.months} - ${plan.client_name || ''}`,
            `قسط ${amount.toLocaleString()} ج.م - ${label} #${plan.invoice_number || ''}`,
            dueStr, plan.client_id);
          this.conn.prepare(`INSERT INTO installment_payments (plan_id, installment_number, due_date, amount, status, reminder_id)
                      VALUES (?, ?, ?, ?, 'pending', ?)`).run(planId, i + 1, dueStr, amount, reminderResult.lastInsertRowid);
        }
      }
      this._audit('INSTALLMENT_PLAN_UPDATED', {
        plan_id: planId,
        schedule: schedule ? { months: schedule.months, start_date: schedule.startDate, monthly: schedule.monthly } : null,
        fields: sets,
      }, session.userId);
    });

    return {
      ok: true,
      rescheduled: !!schedule,
      message: schedule
        ? `تم تعديل العقد وإعادة توزيع الأقساط (${schedule.months} شهر × ${schedule.monthly})`
        : 'تم تعديل بيانات العقد',
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /installment-delete/:planId — db.js:24594 · مسح عقد (أدمن)
  // ══════════════════════════════════════════════════════════════════
  deletePlan(planId, actor = {}) {
    const session = actor || {};
    if (session.role !== 'admin') throw new ForbiddenError('installments', 'هذه العملية مخصصة للمديرين فقط');

    const plan = this.conn.prepare('SELECT * FROM installment_plans WHERE id = ?').get(planId);
    if (!plan) throw new BackendError(CODES.NOT_FOUND, 'العقد غير موجود');
    const payments = this.conn.prepare('SELECT * FROM installment_payments WHERE plan_id = ?').all(planId);
    const collections = this.conn.prepare('SELECT COUNT(*) c FROM installment_collections WHERE plan_id = ?').get(planId).c;
    const hasCollections = collections > 0
      || payments.some((x) => x.status === 'paid' || (Number(x.paid_amount) || 0) > 0.005);
    if (hasCollections) {
      throw new BackendError(CODES.INVALID_INPUT,
        'العقد عليه تحصيلات مسجّلة في الخزنة — مش بيتمسح. لو العميل هيقفل حسابه استخدم «تسوية مبكرة».');
    }

    const sale = plan.sale_id
      ? this.conn.prepare('SELECT * FROM sales WHERE id = ?').get(plan.sale_id)
      : null;
    let ledgerReversed = 0;
    let ledgerDeleted = 0;
    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);

    this._txWrapped('فشل في مسح العقد: ', () => {
      // 1) الجدول + التذكيرات + tombstones
      for (const pay of payments) {
        if (pay.reminder_id) this.conn.prepare('DELETE FROM reminders WHERE id = ?').run(pay.reminder_id);
      }
      deleteWithTombstones(this.conn, 'installment_payments', 'plan_id = ?', planId);
      deleteWithTombstones(this.conn, 'installment_plans', 'id = ?', planId);

      // 2) بيعة التقسيط: الجهاز للمخزن، الدرج، العمولة، الولاء، ثم الصف
      if (sale) {
        if (sale.device_id) {
          this.conn.prepare(`UPDATE devices SET status='in_stock', updated_at=datetime('now','localtime') WHERE id=?`).run(sale.device_id);
        }
        const rows = this.conn.prepare(
          `SELECT id, amount, wallet_type, wallet_id, shift_id FROM cash_ledger WHERE ${this._own('')} AND kind = 'in' AND ref = 'sale' AND note LIKE ?`
        ).all(`%فاتورة#${sale.id}%`);
        for (const row of rows) {
          if (!row.shift_id) {
            deleteWithTombstones(this.conn, 'cash_ledger', 'id = ?', row.id);
            ledgerDeleted += Number(row.amount) || 0;
          } else {
            this.conn.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
                        VALUES ('out', ?, 'cancel', ?, ?, ?, ?, ?)`)
              .run(row.amount, `عكس مقدم تقسيط - حذف عقد #${planId} فاتورة#${sale.id}`,
                row.wallet_type || 'cash', row.wallet_id, session.userId, session.username);
            ledgerReversed += Number(row.amount) || 0;
          }
        }
        try {
          reverseSalesCommission(this.conn, {
            saleType: 'device', saleId: sale.id, fraction: 1,
            note: `عكس عمولة - حذف عقد تقسيط #${planId}`, branchId: this._branch(),
          });
        } catch (_) { /* لا يُفشل الحذف */ }
        try {
          // الأصل لا يمرّر userId/username هنا — سطر العكس بلا فاعل (db.js:24643).
          loyalty.reverseForSaleRef(this.conn, {
            refType: 'sale', refId: sale.id, fraction: 1,
            note: `عكس نقاط - حذف عقد تقسيط #${planId}`,
          });
        } catch (_) { /* لا يُفشل الحذف */ }
        deleteWithTombstones(this.conn, 'sales', 'id = ?', sale.id);
      }

      this._audit('INSTALLMENT_PLAN_DELETED', {
        plan_id: planId, sale_id: plan.sale_id || null, client_id: plan.client_id,
        invoice_number: plan.invoice_number || null, down_payment: plan.down_payment,
        ledger_deleted: ledgerDeleted, ledger_reversed: ledgerReversed,
      }, session.userId);
    });

    return {
      ok: true,
      message: `تم مسح العقد${sale ? ' ورجّعنا الجهاز للمخزن' : ''}${(ledgerDeleted + ledgerReversed) > 0 ? ` وعكسنا ${r(ledgerDeleted + ledgerReversed)} من الدرج` : ''}`,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /installment-create — db.js:24664 · عقد تقسيط كامل
  // ══════════════════════════════════════════════════════════════════
  createContract(p = {}, actor = {}) {
    const session = actor || {};
    const idemKey = (typeof p.idempotency_key === 'string' && p.idempotency_key.trim())
      ? p.idempotency_key.trim() : null;
    if (idemKey) {
      const existing = this.conn.prepare(
        `SELECT id FROM installment_plans WHERE ${this._own('')} AND idempotency_key = ?`
      ).get(idemKey);
      if (existing) return { ok: true, id: existing.id, duplicate: true };
    }

    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);

    const deviceId = posInt(p.device_id, 'اختر الجهاز', 'device_id');
    const clientId = posInt(p.client_id, 'اختر العميل', 'client_id');
    const months = posInt(p.months, 'عدد الشهور مطلوب', 'months');
    if (months < 1 || months > 120) throw new BackendError(CODES.INVALID_INPUT, 'عدد الشهور غير صحيح');
    const annualRate = Math.max(0, Number(p.annual_rate || 0));
    const downPayment = Math.max(0, Number(p.down_payment || 0));
    const adminFees = Math.max(0, Number(p.admin_fees || 0));
    const lateFeePerDay = Math.max(0, Number(p.late_fee_per_day || 0));
    const discount = Math.max(0, Number(p.discount || 0));
    const startDate = reqStr(p.start_date, 'تاريخ أول قسط مطلوب', 'start_date');
    const paymentMethod = p.payment_method || 'cash';
    const walletType = p.wallet_type || (paymentMethod === 'card' ? 'mobile_wallet'
      : paymentMethod === 'transfer' || paymentMethod === 'bank' ? 'bank' : 'cash');
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    const notes = p.notes || '';

    // 🛡️ Audit-A: تاريخ غير صالح وعميل/جهاز فرع آخر.
    const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
    const parsedDate = dateParts ? new Date(startDate + 'T00:00:00') : null;
    if (!dateParts || Number.isNaN(parsedDate.getTime())
        || parsedDate.getFullYear() !== Number(dateParts[1])
        || parsedDate.getMonth() + 1 !== Number(dateParts[2])
        || parsedDate.getDate() !== Number(dateParts[3])
        || Number(dateParts[1]) < 2000 || Number(dateParts[1]) > 2100) {
      throw new BackendError(CODES.INVALID_INPUT, 'تاريخ أول قسط غير صحيح');
    }
    for (const f of ['down_payment', 'admin_fees', 'discount', 'annual_rate', 'principal']) {
      if (p[f] !== undefined && p[f] !== null && p[f] !== '' && !isValidMoney(p[f])) {
        throw new BackendError(CODES.INVALID_INPUT, 'مبلغ عقد الأقساط غير صالح');
      }
    }
    const client = this.conn.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
    if (!client || (!this._isHq() && Number(client.branch_id) !== this._viewBranch())) {
      throw new BackendError(CODES.NOT_FOUND, 'العميل غير موجود');
    }
    const dev = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(deviceId);
    if (!dev) throw new BackendError(CODES.NOT_FOUND, 'الجهاز غير موجود');
    if (dev.status !== 'in_stock') {
      throw new BackendError(CODES.INVALID_INPUT, 'الجهاز غير متاح في المخزن (تم بيعه أو محجوز)');
    }

    const rawPrice = (p.principal !== undefined && p.principal !== null && p.principal !== '')
      ? Number(p.principal) : Number(dev.expected_price || 0);
    const grossPrice = r(Math.max(0, rawPrice));
    const P = r(Math.max(0, grossPrice - discount)); // الأصل بعد الخصم
    if (P <= 0) throw new BackendError(CODES.INVALID_INPUT, 'سعر الجهاز يجب أن يكون أكبر من صفر');
    if (downPayment > P) throw new BackendError(CODES.INVALID_INPUT, 'المقدم لا يمكن أن يكون أكبر من سعر الجهاز');

    // 🧮 فائدة ثابتة (Flat)
    const financed = r(P - downPayment);
    const interest = r(financed * (annualRate / 100) * (months / 12));
    const payable = r(financed + interest);
    const evenMonthly = r(payable / months);
    let monthly = evenMonthly;
    const customMonthly = r(Math.max(0, Number(p.custom_monthly || 0)));
    if (customMonthly > 0 && months > 1 &&
        customMonthly >= evenMonthly - 0.005 &&
        customMonthly * (months - 1) < payable) {
      monthly = customMonthly;
    }

    const deviceLabel = [dev.type, dev.model, dev.storage, dev.color].filter(Boolean).join(' - ') || 'جهاز';
    const invoiceNumber = p.invoice_number || `INST-${Date.now()}`;
    const documentsJson = Array.isArray(p.documents)
      ? JSON.stringify(p.documents)
      : (typeof p.documents === 'string' && p.documents ? p.documents : null);

    let result;
    try {
      result = this._tx(() => {
        // 1) بيع الجهاز
        const drawerIn = r(downPayment + adminFees);
        const extraIncome = r(interest + adminFees);
        const saleInfo = this.conn.prepare(`
          INSERT INTO sales(device_id, sell_price, discount, extra_fees, customer_name, customer_phone,
                            client_id, paid_now, payment_method, invoice_number, user_id, username, cost_at_sale)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'installment', ?, ?, ?, ?)
        `).run(deviceId, grossPrice, discount, extraIncome, client.name, client.phone || null,
          clientId, drawerIn, invoiceNumber, session.userId, session.username,
          dev.purchase_cost != null ? dev.purchase_cost : null);
        const saleId = Number(saleInfo.lastInsertRowid);

        // 💰 عمولة البائع على ربح الجهاز (بيع − خصم − تكلفة)
        this._recordCommission({
          userId: session.userId, invoiceNumber, saleType: 'device', saleId,
          profit: grossPrice - discount - (dev.purchase_cost || 0),
        });

        this.conn.prepare(`UPDATE devices SET status='sold', updated_at=datetime('now','localtime') WHERE id=?`).run(deviceId);

        // 2) المقدم + المصاريف الإدارية → الدرج
        if (drawerIn > 0) {
          this.conn.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
                      VALUES ('in', ?, 'sale', ?, ?, ?, ?, ?)`)
            .run(drawerIn, `مقدم تقسيط${adminFees > 0 ? ' + مصاريف إدارية' : ''} ${deviceLabel} - فاتورة#${saleId}`,
              walletType, walletId, session.userId, session.username);
        }

        // 3) خطة الأقساط
        const planResult = this.conn.prepare(`
          INSERT INTO installment_plans
            (sale_id, sale_type, client_id, total_amount, down_payment, remaining_amount,
             installments_count, installment_amount, frequency, start_date, status, notes, invoice_number,
             interest_method, annual_rate, interest_amount, admin_fees, principal_amount, device_name,
             client_national_id, guarantor_name, guarantor_phone, guarantor_national_id, documents,
             late_fee_per_day, idempotency_key)
          VALUES (?, 'device', ?, ?, ?, ?, ?, ?, 'monthly', ?, 'active', ?, ?,
                  'flat', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(saleId, clientId, P, downPayment, payable, months, monthly, startDate, notes, invoiceNumber,
          annualRate, interest, adminFees, P, deviceLabel,
          p.client_national_id || null, p.guarantor_name || null, p.guarantor_phone || null,
          p.guarantor_national_id || null, documentsJson, lateFeePerDay, idemKey);
        const planId = Number(planResult.lastInsertRowid);

        // 4) جدول الأقساط + التذكيرات
        const baseDate = new Date(startDate + 'T00:00:00');
        for (let i = 0; i < months; i++) {
          const due = new Date(baseDate);
          due.setMonth(due.getMonth() + i);
          const dueStr = due.toLocaleDateString('en-CA');
          const amount = (i === months - 1)
            ? r(payable - monthly * (months - 1))
            : monthly;
          const reminderResult = this.conn.prepare(`
            INSERT INTO reminders (title, description, reminder_date, reminder_time, category, priority, status, related_type, related_id)
            VALUES (?, ?, ?, '09:00', 'payment', 'high', 'pending', 'client', ?)
          `).run(`قسط ${i + 1}/${months} - ${client.name}`,
            `قسط ${amount.toLocaleString()} ج.م - ${deviceLabel} #${invoiceNumber}`,
            dueStr, clientId);
          this.conn.prepare(`INSERT INTO installment_payments (plan_id, installment_number, due_date, amount, status, reminder_id)
                      VALUES (?, ?, ?, ?, 'pending', ?)`).run(planId, i + 1, dueStr, amount, reminderResult.lastInsertRowid);
        }
        return { planId, saleId };
      });
    } catch (error) {
      if (idemKey && /UNIQUE/i.test(error.message || '')) {
        const existing = this.conn.prepare(
          `SELECT id FROM installment_plans WHERE ${this._own('')} AND idempotency_key = ?`
        ).get(idemKey);
        if (existing) return { ok: true, id: existing.id, duplicate: true };
      }
      throw new Error('فشل في إنشاء العقد: ' + (error && error.message ? error.message : String(error)));
    }

    return {
      ok: true, id: result.planId, sale_id: result.saleId, invoice_number: invoiceNumber,
      principal: P, financed, interest, admin_fees: adminFees, payable, monthly, months,
      grand_total: r(downPayment + adminFees + payable),
      message: `تم إنشاء عقد تقسيط (${months} شهر) للعميل ${client.name}`,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /installment-settle/:planId — db.js:24813 · تسوية مبكرة
  // ══════════════════════════════════════════════════════════════════
  settlePlan(planId, p = {}, actor = {}) {
    const session = actor || {};
    const plan = this.conn.prepare(`
      SELECT ip.*, c.name as client_name FROM installment_plans ip
      LEFT JOIN clients c ON c.id = ip.client_id WHERE ip.id = ?
    `).get(planId);
    if (!plan) throw new BackendError(CODES.NOT_FOUND, 'العقد غير موجود');
    if (plan.status === 'completed') throw new BackendError(CODES.INVALID_INPUT, 'العقد مكتمل بالفعل');

    const unpaid = this.conn.prepare(
      `SELECT * FROM installment_payments WHERE ${this._own('')} AND plan_id = ? AND status != 'paid' ORDER BY installment_number`
    ).all(planId);
    if (!unpaid.length) throw new BackendError(CODES.INVALID_INPUT, 'لا توجد أقساط متبقية للتسوية');

    const paymentMethod = p.payment_method || 'cash';
    const walletType = p.wallet_type || (paymentMethod === 'card' ? 'mobile_wallet'
      : paymentMethod === 'transfer' || paymentMethod === 'bank' ? 'bank' : 'cash');
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;

    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);

    // ⚠️ المتبقّي = قيمة القسط ناقص أي دفعات جزئية اتحصّلت عليه.
    const unpaidSum = r(unpaid.reduce((s, x) => s + (Number(x.amount) - (Number(x.paid_amount) || 0)), 0));
    const totalInterest = Number(plan.interest_amount || 0);
    const months = Number(plan.installments_count || unpaid.length);
    // رد خطّي للفائدة غير المكتسبة عن الأقساط غير المدفوعة
    const rebateAuto = r(totalInterest * (unpaid.length / months));
    const rebate = (p.rebate !== undefined && p.rebate !== null && p.rebate !== '')
      ? Math.min(Math.max(0, Number(p.rebate) || 0), unpaidSum)
      : Math.min(rebateAuto, unpaidSum);
    const settlementCash = r(unpaidSum - rebate);

    this._txWrapped('فشل في التسوية المبكرة: ', () => {
      const insColl = this.conn.prepare(`
        INSERT INTO installment_collections
          (plan_id, payment_id, amount, late_fee, payment_method, wallet_type, wallet_id, user_id, username, notes)
        VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 'تسوية مبكرة')`);
      for (const u of unpaid) {
        const left = r(Number(u.amount) - (Number(u.paid_amount) || 0));
        if (left > 0.005) {
          insColl.run(planId, u.id, left, paymentMethod, walletType, walletId, session.userId, session.username);
        }
        this.conn.prepare(`UPDATE installment_payments SET status='paid', paid_amount=amount, paid_date=datetime('now','localtime'),
                    payment_method=?, wallet_type=?, wallet_id=?, notes=COALESCE(notes,'')||' [تسوية مبكرة]' WHERE id=?`)
          .run(paymentMethod, walletType, walletId, u.id);
        if (u.reminder_id) {
          this.conn.prepare(`UPDATE reminders SET status='completed', completed_at=datetime('now','localtime') WHERE id=?`).run(u.reminder_id);
        }
      }
      // الخزينة تستلم المبلغ الصافي
      const desc = `تسوية مبكرة - ${plan.client_name} - فاتورة ${plan.invoice_number || ''} (خصم فائدة ${rebate} ج.م)`;
      this.conn.prepare(`INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
                  VALUES ('deposit', ?, 'تحصيل أقساط', ?, ?, ?, ?, 'installment', ?, ?)`)
        .run(settlementCash, desc,
          paymentMethod === 'mobile_wallet' ? 'card' : paymentMethod === 'bank' ? 'transfer' : paymentMethod,
          walletType, walletId, planId, session.username);
      // تصفير دين العميل: الـ rebate خصم على البيعة والباقي مدفوع نقدًا
      if (plan.sale_id) {
        this.conn.prepare(`UPDATE sales SET discount = ROUND(discount + ?, ?), paid_now = ROUND(paid_now + ?, ?) WHERE id = ?`)
          .run(rebate, this._dp(), settlementCash, this._dp(), plan.sale_id);
      }
      this.conn.prepare(`UPDATE installment_plans SET status='completed', settled_early=1, settled_at=datetime('now','localtime') WHERE id=?`).run(planId);
    });

    return {
      ok: true,
      message: `تمت التسوية المبكرة (تحصيل ${settlementCash} ج.م، خصم فائدة ${rebate} ج.م)`,
      settlement_cash: settlementCash,
      rebate,
      unpaid_count: unpaid.length,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /installment-stats — db.js:24885
  // ══════════════════════════════════════════════════════════════════
  stats(url) {
    const today = new Date().toLocaleDateString('en-CA');
    const monthPrefix = today.slice(0, 7); // YYYY-MM

    // ⚠️ المستحق = قيمة القسط ناقص اللي اتحصّل منه (السداد الجزئي)
    const dueLeft = `(ip.amount - COALESCE(ip.paid_amount,0))`;
    const dueToday = this.conn.prepare(
      `SELECT COALESCE(SUM(${dueLeft}),0) v, COUNT(*) c FROM installment_payments ip WHERE ${this._scope('ip', url)} AND ip.status!='paid' AND ip.due_date = ?`
    ).get(today);
    const overdue = this.conn.prepare(
      `SELECT COALESCE(SUM(${dueLeft}),0) v, COUNT(*) c FROM installment_payments ip WHERE ${this._scope('ip', url)} AND ip.status!='paid' AND ip.due_date < ?`
    ).get(today);
    const collectedMonth = this.conn.prepare(`
      SELECT COALESCE(SUM(amount + COALESCE(late_fee,0)),0) v, COUNT(*) c
      FROM installment_collections WHERE ${this._scope('', url)} AND substr(collected_at,1,7) = ?`
    ).get(monthPrefix);
    const activeContracts = this.conn.prepare(
      `SELECT COUNT(*) c FROM installment_plans WHERE ${this._scope('', url)} AND status='active'`
    ).get();
    // Security (PARTIAL): original sums interest over ALL branches
    // (db.js:24944, no branchScope) — scoped here like every other leg.
    const interestProfit = this.conn.prepare(
      `SELECT COALESCE(SUM(interest_amount),0) v FROM installment_plans WHERE ${this._scope('', url)}`
    ).get();
    const outstanding = this.conn.prepare(
      `SELECT COALESCE(SUM(${dueLeft}),0) v, COUNT(*) c FROM installment_payments ip WHERE ${this._scope('ip', url)} AND ip.status!='paid'`
    ).get();

    return {
      ok: true,
      due_today: dueToday.v, due_today_count: dueToday.c,
      overdue: overdue.v, overdue_count: overdue.c,
      collected_month: collectedMonth.v, collected_month_count: collectedMonth.c,
      active_contracts: activeContracts.c,
      interest_profit: interestProfit.v,
      outstanding: outstanding.v, outstanding_count: outstanding.c,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /installment-due — db.js:24925 · طابور التحصيل
  // ══════════════════════════════════════════════════════════════════
  due(url) {
    const q = url && url.searchParams ? url.searchParams : new URLSearchParams();
    const scope = q.get('scope') || 'all';
    const today = new Date().toLocaleDateString('en-CA');
    const plus = (days) => {
      const d = new Date(); d.setDate(d.getDate() + days);
      return d.toLocaleDateString('en-CA');
    };

    const RANGES = {
      overdue: [null, plus(-1)],
      today: [today, today],
      week: [today, plus(7)],
      month: [today, plus(30)],
      all: [null, null],
    };
    const [from, to] = RANGES[scope] || RANGES.all;

    // 🔒 أمان (PARTIAL مقصود): استعلام الأصل (db.js:24970) بلا أي نطاق فرع،
    // فجهاز فرع عادي كان يشوف أقساط كل الفروع باسم العميل ورقمه. إشراف
    // الجهاز الرئيسي على كل الفروع سلوك أصلي مقصود فيبقى كما هو حرفيًا
    // (و`branch_scope` يُتجاهل عنده كما عندهم)، وغير الرئيسي يُقصر على
    // فرعه في القسط والعقد معًا، واسم/رقم عميل فرع آخر يُخفى من الـjoin.
    const hq = this._isHq();
    const me = this._viewBranch();
    const clientGuard = hq ? '' : ' AND c.branch_id = pay.branch_id';
    const branchGuard = hq ? '' : ` AND pay.branch_id = ${me} AND ipl.branch_id = ${me}`;

    let sql = `
      SELECT pay.id AS payment_id, pay.plan_id, pay.installment_number, pay.due_date,
             (pay.amount - COALESCE(pay.paid_amount,0)) AS amount,
             pay.amount AS full_amount, COALESCE(pay.paid_amount,0) AS paid_amount,
             ipl.installments_count, ipl.late_fee_per_day, ipl.device_name,
             ipl.invoice_number, ipl.client_id,
             c.name AS client_name, c.phone AS client_phone,
             CAST(julianday(date('now','localtime')) - julianday(pay.due_date) AS INTEGER) AS days_late,
             (SELECT COUNT(*) FROM installment_payments p2
               WHERE p2.plan_id = ipl.id AND p2.status = 'paid') AS paid_count
      FROM installment_payments pay
      JOIN installment_plans ipl ON ipl.id = pay.plan_id
      LEFT JOIN clients c ON c.id = ipl.client_id${clientGuard}
      WHERE pay.status != 'paid' AND ipl.status = 'active'${branchGuard}`;
    const args = [];
    if (from) { sql += ` AND pay.due_date >= ?`; args.push(from); }
    if (to) { sql += ` AND pay.due_date <= ?`; args.push(to); }
    sql += ` ORDER BY pay.due_date ASC, pay.id ASC`;

    const dp = this._dp();
    const r = (v) => roundMoney(v, dp);
    const rows = this.conn.prepare(sql).all(...args).map((row) => {
      const daysLate = Math.max(0, Number(row.days_late) || 0);
      const lateFee = r(daysLate * (Number(row.late_fee_per_day) || 0));
      return { ...row, days_late: daysLate, late_fee: lateFee, total_due: r(Number(row.amount) + lateFee) };
    });

    return {
      ok: true, scope, from, to, count: rows.length,
      total: r(rows.reduce((s, row) => s + row.total_due, 0)),
      rows,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /installment-breakdown — db.js:24988 · «الرقم ده جه منين»
  // ══════════════════════════════════════════════════════════════════
  breakdown(url) {
    const q = url && url.searchParams ? url.searchParams : new URLSearchParams();
    const kind = q.get('kind') || '';
    const today = new Date().toLocaleDateString('en-CA');
    const monthPrefix = today.slice(0, 7);

    // 🔒 أمان (PARTIAL مقصود): الأصل (db.js:25033) ينطّق الجدول الأساسي
    // بـbranchScope بس، والـjoin على الخطة/العميل بلا حارس — فجهاز فرع عادي
    // كان يشوف اسم/رقم عميل فرع آخر وجهاز/فاتورة خطة فرع آخر على صف قسطه.
    // إشراف الرئيسي سلوك أصلي فيبقى حرفيًا (الحرّاس فاضية عنده)، وغير
    // الرئيسي تُقصر الصفوف المضمومة على فرعه ويُخفى اسم/رقم عميل فرع آخر
    // (نفس نمط due() أعلاه). المبالغ/العدّ للصفوف الباقية لا تتغيّر.
    const hq = this._isHq();
    const me = this._viewBranch();
    const planGuard = hq ? '' : ` AND ipl.branch_id = ${me}`;
    const payGuard = hq ? '' : ` AND pay.branch_id = ${me}`;
    const clientGuard = (alias) => (hq ? '' : ` AND c.branch_id = ${alias}.branch_id`);
    const paidCountGuard = hq ? '' : ' AND p2.branch_id = ipl.branch_id';

    const unpaidRows = (whereExtra, params) => this.conn.prepare(`
      SELECT pay.id AS payment_id, pay.plan_id, pay.installment_number, pay.due_date,
             (pay.amount - COALESCE(pay.paid_amount,0)) AS amount,
             pay.amount AS full_amount, COALESCE(pay.paid_amount,0) AS paid_amount,
             ipl.device_name, ipl.invoice_number, ipl.late_fee_per_day,
             c.name AS client_name, c.phone AS client_phone,
             CAST(julianday(date('now','localtime')) - julianday(pay.due_date) AS INTEGER) AS days_late
      FROM installment_payments pay
      JOIN installment_plans ipl ON ipl.id = pay.plan_id
      LEFT JOIN clients c ON c.id = ipl.client_id${clientGuard('pay')}
      WHERE ${this._scope('pay', url)}${planGuard} AND pay.status != 'paid' ${whereExtra}
      ORDER BY pay.due_date ASC
    `).all(...params);

    let rows = [];
    let label = '';
    if (kind === 'due_today') {
      label = 'أقساط مستحقة النهاردة';
      rows = unpaidRows(`AND pay.due_date = ?`, [today]);
    } else if (kind === 'overdue') {
      label = 'أقساط فات موعدها';
      rows = unpaidRows(`AND pay.due_date < ?`, [today]);
    } else if (kind === 'outstanding') {
      label = 'كل الأقساط اللي لسه ماتحصّلتش';
      rows = unpaidRows(``, []);
    } else if (kind === 'collected') {
      label = 'تحصيلات الشهر';
      rows = this.conn.prepare(`
        SELECT col.id, col.payment_id, col.plan_id, col.amount, col.late_fee,
               col.collected_at AS paid_date, col.payment_method, col.username,
               pay.installment_number, pay.due_date, pay.amount AS full_amount, pay.status,
               ipl.device_name, ipl.invoice_number,
               c.name AS client_name, c.phone AS client_phone
        FROM installment_collections col
        JOIN installment_payments pay ON pay.id = col.payment_id
        JOIN installment_plans ipl ON ipl.id = col.plan_id
        LEFT JOIN clients c ON c.id = ipl.client_id${clientGuard('col')}
        WHERE ${this._scope('col', url)}${payGuard}${planGuard} AND substr(col.collected_at,1,7) = ?
        ORDER BY col.collected_at DESC, col.id DESC
      `).all(monthPrefix);
    } else if (kind === 'interest' || kind === 'active') {
      label = kind === 'interest' ? 'الفايدة لكل عقد' : 'العقود النشطة';
      rows = this.conn.prepare(`
        SELECT ipl.id AS plan_id, ipl.device_name, ipl.invoice_number, ipl.annual_rate,
               ipl.interest_amount, ipl.admin_fees, ipl.principal_amount, ipl.down_payment,
               ipl.remaining_amount, ipl.installments_count, ipl.status, ipl.created_at,
               c.name AS client_name, c.phone AS client_phone,
               (SELECT COUNT(*) FROM installment_payments p2
                 WHERE p2.plan_id = ipl.id AND p2.status = 'paid'${paidCountGuard}) AS paid_count
        FROM installment_plans ipl
        LEFT JOIN clients c ON c.id = ipl.client_id${clientGuard('ipl')}
        WHERE ${this._scope('ipl', url)}
        ${kind === 'active' ? `AND ipl.status = 'active'` : ``}
        ORDER BY ipl.created_at DESC
      `).all();
    } else {
      throw new BackendError(CODES.INVALID_INPUT, 'نوع تفكيك غير معروف');
    }

    return { ok: true, kind, label, count: rows.length, rows };
  }
}

module.exports = { InstallmentBackend };
