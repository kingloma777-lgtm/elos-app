'use strict';

/**
 * 🛠️ تذاكر الصيانة — القراءات (الشريحة الأولى من cluster الصيانة).
 *
 * المرجع: `D:\elos-full\db.js` الأسطر 33664–41170.
 * كل دالة هنا تقابل راوتًا حقيقيًا في الأصل، واسمها هو اسم الراوت بصيغة
 * camelCase. القواعد اللي لازم تفضل كما هي:
 *
 *   • **نافذة الشفت** = من آخر تقفيل صيانة **مش متفتح تاني** — نفس التعريف
 *     في `stats` و`shift-details` و`close-day` و`shift-cash` (مصدر واحد في
 *     `repair-helpers.js`).
 *   • **الإيراد = التحصيلات الفعلية** (`repair_payments` بعد طرح المرتجع)،
 *     مش إجمالي التذاكر. و«القطع المستهلكة بس» (consumed/deducted/damaged)
 *     هي اللي تدخل التكلفة — المحجوزة (reserved) لحد التسليم.
 *   • **المدفوع على التذكرة** = مباشر + تحصيل الكشف المتوزّع
 *     (`repair-allocations.js`) في كل مكان بلا استثناء.
 *   • نطاق **الحراس** = فرع الجهاز (`_own`)؛ نطاق **العرض** = `views.scope`
 *     اللي يتبع `?branch_scope=`. الخلط بينهم كان يخلّي قفل فرع يجمّد فرع تاني.
 *
 * الأرقام النقدية تُقرأ من SQL وتُدار عبر `money()` (تقريب على خانة الإعداد)
 * — القاعدة المشروحة في `repair-helpers.js`.
 */

const {
  BackendError, ValidationError, NotFoundError, ConflictError, ForbiddenError,
} = require('./errors');
const { withTransaction } = require('./tx');
const {
  reqStr, num, posInt, sanitizeText, sanitizeNotes, sanitizeName, sanitizePhone, sanitizeEnum,
} = require('./text');
const loyalty = require('./loyalty');
const { currentBranchId, readSetting } = require('./settings');
const { roundMoney, moneyDp, moneyEpsilon, isValidMoney, isValidQty, strictNum, strictId } = require('./money');
const country = require('./country');
const allocations = require('./repair-allocations');
const helpers = require('./repair-helpers');
const { ownerWithdrawalWhere } = require('../main/statement');
const ElosRepairWarranty = require('../renderer/js/repair-warranty-text.js');
const { dateRangeSargable } = require('./date-range');
const { walletAvailable, safeNegativeBlocked } = require('./safe-balance');
const { ensureWalletId } = require('./wallets');
const { ensureWalletId: ensureLedgerWalletId } = require('./wallet-guard');
const { supplierBalanceSQL } = require('../main/db-views');
const { resolvePosSeller, recordSalesCommission } = require('./sales-ops');
const { resolveVat } = require('./vat');
const { supplierBuyerOr400, supplierSaleLedger, SupplierNotFoundError } = require('./supplier-ledger');
const { heldReservedQty } = require('./held-guard');

/** خطأ مسار `repairs/:id/parts/reserve` — الأصل يردّ `{error}` بحالته. */
class ReserveError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ReserveError';
    this.status = status;
  }
}

/** خطأ مسار `repair-part-sale` — الأصل يردّ `{error}` بحالته (لا `code`/`details`). */
class PartSaleError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PartSaleError';
    this.status = status;
  }
}

const {
  repairScanCode, repairPublicToken, branchSegment, repairTicketPrefix,
  warrantyDaysOf, defaultRepairWarrantyDays, generateRepairTicketNo,
  generateAdjustmentTicketNo, sanitizeTicketAttachments, repairShiftSince,
  repairShiftPayoutWhere, repairShiftPayoutTotals, effectiveCostSQL,
  isRepairPeriodClosed, isRepairDayClosed, checkRepairTicketLock,
  resolveTicketTechForCharge, damagedPartDeduction, damageChargeView,
} = helpers;


// Audit-B: مبالغ الاستلام — سالب/نصّي/ضخم كان يُقبل فيُفسد المتبقي والخزنة.
const MAX_REPAIR_MONEY = 100000000;
function repairMoney(raw, field, label) {
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > MAX_REPAIR_MONEY) {
    throw new ValidationError('repairs', field, `${label} غير صحيح — اكتب رقم بين صفر و${MAX_REPAIR_MONEY}`);
  }
  return n;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STRIP_PHONE = (a) => `REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(${a},''),' ',''),'-',''),'+',''),'(','')`;

class RepairBackend {
  constructor({ db, views, held } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة الصيانة');
    this.app = db;
    this.views = views || null;
    this.held = held || null;
  }

  get conn() { return this.app.db; }
  _tx(fn) { return withTransaction(this.conn, fn); }
  _branch() { return currentBranchId(this.conn); }
  /** `ownBranchOnly(alias)` — db.js:381: فرع الجهاز وحده، بلا نطاق عرض. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }
  _dp() { return moneyDp(this.conn); }
  _country() {
    const rows = this.conn.prepare(
      "SELECT key, value FROM settings WHERE key IN ('country', 'currency') AND branch_id IN (0, ?) ORDER BY branch_id"
    ).all(this._branch());
    const settings = {};
    for (const r of rows) settings[r.key] = r.value;
    return country.get(settings);
  }
  _r2(v) { return roundMoney(Number(v) || 0, this._dp()); }
  _eps() { return moneyEpsilon(this._dp()); }
  _today() {
    const r = this.conn.prepare("SELECT date('now','localtime') d, datetime('now','localtime') t").get();
    return { d: r.d, t: r.t };
  }
  _actor(actor) {
    if (!actor) return { userId: null, username: 'system', role: null, branchId: this._branch() };
    return {
      userId: actor.userId ?? null,
      username: actor.username || 'system',
      role: actor.role || null,
      branchId: actor.branchId || this._branch(),
    };
  }
  _admin(actor) { return String(this._actor(actor).role) === 'admin'; }
  _requireAdmin(actor, message = 'صلاحيات غير كافية') {
    if (!this._admin(actor)) throw new ForbiddenError('repairs', message);
  }
  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0) {
        if (this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      }
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }
  _ticket(id, cols = 'rt.*', join = '') {
    const tid = posInt(id, 'معرف التذكرة غير صحيح');
    const row = this.conn.prepare(`SELECT ${cols} FROM repair_tickets rt ${join} WHERE rt.id = ?`).get(tid);
    if (!row) throw new NotFoundError('repairs', 'التذكرة غير موجودة');
    return row;
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📊 GET /repairs/stats — db.js:33664
  // ═══════════════════════════════════════════════════════════════════
  stats() {
    try {
      let lastClosingAt = null;
      try {
        const lastClosing = this.conn.prepare(`
          SELECT closed_at FROM repair_day_closings
          WHERE branch_id = ? AND (reopened_at IS NULL OR reopened_at = '')
          ORDER BY closed_at DESC LIMIT 1
        `).get(this._branch());
        if (lastClosing) lastClosingAt = lastClosing.closed_at;
      } catch (_e) { /* table may not exist yet */ }

      // حماية ضد فساد created_at، والقيمة parameter عشان الإندكس يشتغل.
      const sinceCondition = lastClosingAt
        ? 'AND created_at > @lastClosingAt AND LENGTH(created_at) >= 19'
        : 'AND LENGTH(created_at) >= 19';
      const sinceArgs = lastClosingAt ? { lastClosingAt } : {};

      const collections = this.conn.prepare(`
        SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) as total
        FROM repair_payments
        WHERE ${this._own('')} AND 1=1 ${sinceCondition}
      `).get(sinceArgs).total || 0;

      // القطع المستهلكة فقط للتذاكر اللي اتحصل منها في الشفت.
      const partsCost = this.conn.prepare(`
        SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) as total
        FROM repair_ticket_parts rtp
        WHERE rtp.status IN ('consumed', 'deducted', 'damaged')
        AND rtp.ticket_id IN (
          SELECT DISTINCT ticket_id FROM repair_payments
          WHERE ${this._own('')} AND 1=1 ${sinceCondition}
        )
      `).get(sinceArgs).total || 0;

      // بلا تقريب كما عندهم (db.js:33767): مجاميع خام، ولو بثلاث خانات.
      return {
        today_collections: collections,
        today_revenue: collections,
        today_repair_parts_cost: partsCost,
        today_repair_net_profit: collections - partsCost,
        since: lastClosingAt || null,
      };
    } catch (_e) {
      return {
        today_collections: 0, today_revenue: 0,
        today_repair_parts_cost: 0, today_repair_net_profit: 0, since: null,
      };
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📋 GET /repairs/shift-details — db.js:33731
  // ═══════════════════════════════════════════════════════════════════
  shiftDetails(actor) {
    const isAdmin = this._admin(actor);
    const sinceDateTime = repairShiftSince(this.conn);
    const payCond = sinceDateTime
      ? 'AND rp.created_at > @since AND LENGTH(rp.created_at) >= 19'
      : 'AND LENGTH(rp.created_at) >= 19';
    const sinceArgs = sinceDateTime ? { since: sinceDateTime } : {};
    const EFFECTIVE_COST = effectiveCostSQL('rt');

    const payments = this.conn.prepare(`
      SELECT rp.id, rp.ticket_id, rp.kind, rp.amount, rp.wallet_type, rp.note,
             rp.created_at, rp.created_by,
             rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_category, rt.device_brand, rt.device_model,
             rt.status as ticket_status, rt.delivered_at,
             rt.created_at as ticket_created_at, rt.assigned_tech_name,
             ${EFFECTIVE_COST} as effective_cost,
             CASE
               WHEN rp.kind = 'refund' THEN 'refund'
               WHEN rt.status = 'delivered' THEN 'final'
               ELSE 'deposit'
             END as effective_kind
      FROM repair_payments rp
      JOIN repair_tickets rt ON rp.ticket_id = rt.id
      WHERE ${this._own('rp')} AND 1=1 ${payCond}
      ORDER BY rp.created_at ASC, rp.id ASC
    `).all(sinceArgs);

    const walletTotals = { cash: 0, mobile_wallet: 0, bank: 0 };
    const byKind = { deposit: 0, deposit_count: 0, final: 0, final_count: 0, refund: 0, refund_count: 0 };
    const byUserMap = new Map();
    const ticketMap = new Map();
    let collections = 0;

    payments.forEach((p) => {
      const signed = p.kind === 'refund' ? -(p.amount || 0) : (p.amount || 0);
      collections += signed;
      if (walletTotals[p.wallet_type] !== undefined) walletTotals[p.wallet_type] += signed;
      if (p.effective_kind === 'refund') { byKind.refund += p.amount || 0; byKind.refund_count += 1; }
      else if (p.effective_kind === 'final') { byKind.final += p.amount || 0; byKind.final_count += 1; }
      else { byKind.deposit += p.amount || 0; byKind.deposit_count += 1; }

      const uname = p.created_by || 'غير معروف';
      const u = byUserMap.get(uname) || { user: uname, amount: 0, count: 0 };
      u.amount += signed; u.count += 1;
      byUserMap.set(uname, u);

      let t = ticketMap.get(p.ticket_id);
      if (!t) {
        t = {
          id: p.ticket_id, ticket_no: p.ticket_no, customer_name: p.customer_name,
          customer_phone: p.customer_phone,
          device: [p.device_brand, p.device_model].filter(Boolean).join(' ') || p.device_category || '',
          status: p.ticket_status, assigned_tech_name: p.assigned_tech_name,
          ticket_created_at: p.ticket_created_at, delivered_at: p.delivered_at,
          effective_cost: p.effective_cost || 0, collected: 0,
          payments: [], parts: [], parts_cost: 0, damaged_loss: 0, profit: 0,
        };
        ticketMap.set(p.ticket_id, t);
      }
      t.collected += signed;
      t.payments.push({
        id: p.id, kind: p.kind, effective_kind: p.effective_kind,
        amount: p.amount || 0, wallet_type: p.wallet_type,
        note: p.note || '', created_at: p.created_at, created_by: p.created_by || '',
      });
    });

    const ticketIds = [...ticketMap.keys()];
    if (ticketIds.length) {
      const ph = ticketIds.map(() => '?').join(',');
      this.conn.prepare(`
        SELECT ticket_id,
               COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) as paid
        FROM repair_payments
        WHERE ${this._own('')} AND ticket_id IN (${ph})
        GROUP BY ticket_id
      `).all(...ticketIds).forEach((r) => {
        const t = ticketMap.get(r.ticket_id);
        if (t) {
          t.paid_all_time = r.paid || 0;
          t.remaining = Math.max(0, (t.effective_cost || 0) - (r.paid || 0));
        }
      });
    }

    let partsCost = 0, damagedLoss = 0, partsQty = 0;
    if (isAdmin && ticketIds.length) {
      const ph = ticketIds.map(() => '?').join(',');
      this.conn.prepare(`
        SELECT rtp.ticket_id, rtp.qty, rtp.unit_cost, rtp.status,
               COALESCE(p.name, 'قطعة غيار') as part_name
        FROM repair_ticket_parts rtp
        LEFT JOIN repair_parts p ON p.id = rtp.part_id
        WHERE rtp.status IN ('consumed', 'deducted', 'damaged')
          AND rtp.ticket_id IN (${ph})
        ORDER BY rtp.ticket_id ASC, rtp.id ASC
      `).all(...ticketIds).forEach((r) => {
        const line = (r.qty || 0) * (r.unit_cost || 0);
        partsCost += line;
        partsQty += r.qty || 0;
        if (r.status === 'damaged') damagedLoss += line;
        const t = ticketMap.get(r.ticket_id);
        if (t) {
          t.parts.push({ part_name: r.part_name, qty: r.qty || 0, unit_cost: r.unit_cost || 0, total: line, status: r.status });
          t.parts_cost += line;
          if (r.status === 'damaged') t.damaged_loss += line;
        }
      });
    }

    const ticketsArr = [...ticketMap.values()].map((t) => ({
      ...t,
      paid_all_time: t.paid_all_time || 0,
      remaining: t.remaining !== undefined ? t.remaining : Math.max(0, (t.effective_cost || 0) - (t.collected || 0)),
      profit: isAdmin ? (t.collected - t.parts_cost) : 0,
    })).sort((a, b) => (b.collected || 0) - (a.collected || 0));

    const newCond = sinceDateTime ? 'AND rt.created_at > @since' : '';
    const newTickets = this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_category, rt.device_brand, rt.device_model, rt.status,
             rt.created_at, rt.created_by, rt.assigned_tech_name,
             ${EFFECTIVE_COST} as effective_cost,
             COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                       FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as paid
      FROM repair_tickets rt
      WHERE ${this._own('rt')} AND 1=1 ${newCond}
      ORDER BY rt.created_at ASC
    `).all(sinceArgs).map((t) => ({
      ...t,
      device: [t.device_brand, t.device_model].filter(Boolean).join(' ') || t.device_category || '',
      remaining: Math.max(0, (t.effective_cost || 0) - (t.paid || 0)),
    }));

    const deliveredCond = sinceDateTime ? 'AND rt.delivered_at > @since' : '';
    const deliveredTickets = this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_category, rt.device_brand, rt.device_model, rt.status,
             rt.delivered_at, rt.client_id, rt.assigned_tech_name,
             ${EFFECTIVE_COST} as effective_cost,
             COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                       FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as paid
      FROM repair_tickets rt
      WHERE ${this._own('rt')} AND rt.delivered_at IS NOT NULL ${deliveredCond}
      ORDER BY rt.delivered_at ASC
    `).all(sinceArgs).map((t) => ({
      ...t,
      device: [t.device_brand, t.device_model].filter(Boolean).join(' ') || t.device_category || '',
      remaining: Math.max(0, (t.effective_cost || 0) - (t.paid || 0)),
    }));
    const deferredTickets = deliveredTickets.filter((t) => t.status === 'delivered' && t.remaining > 0.001);

    const cancelledCond = sinceDateTime ? 'AND updated_at > @since' : '';
    const cancelledCount = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets
      WHERE ${this._own('')} AND status IN ('cancelled', 'canceled') ${cancelledCond}
    `).get(sinceArgs).count || 0;

    const payoutsCond = sinceDateTime ? 'AND created_at > @since' : '';
    const shiftPayouts = this.conn.prepare(`
      SELECT id, sub_type, amount, category, description, reference_id, created_at, created_by
      FROM safe_transactions
      WHERE ${this._own('')} AND deleted_at IS NULL
        AND ${repairShiftPayoutWhere()}
      ${payoutsCond}
      ORDER BY created_at
    `).all(sinceArgs);
    const payoutT = repairShiftPayoutTotals(shiftPayouts);

    return {
      since: sinceDateTime || null, until: this._today().t, is_admin: isAdmin,
      totals: {
        collections: collections, revenue: collections,
        payments_count: payments.length, tickets_count: ticketsArr.length,
        by_wallet: walletTotals, by_kind: byKind,
        parts_cost: partsCost, damaged_parts_loss: damagedLoss,
        parts_qty: partsQty, net_profit: isAdmin ? collections - partsCost : 0,
        new_tickets_count: newTickets.length,
        new_tickets_value: newTickets.reduce((s, t) => s + (t.effective_cost || 0), 0),
        delivered_count: deliveredTickets.length, cancelled_count: cancelledCount,
        deferred_count: deferredTickets.length,
        deferred_amount: deferredTickets.reduce((s, t) => s + t.remaining, 0),
        shift_expenses_total: payoutT.expenses,
        commissions_paid_total: payoutT.commissions,
        shift_funds_total: payoutT.funds,
        supplier_payments_total: payoutT.supplierPayments,
        expected_cash_in_drawer: (walletTotals.cash || 0) + payoutT.funds
          - payoutT.expenses - payoutT.commissions - payoutT.supplierPayments,
      },
      shift_payouts: shiftPayouts,
      by_user: [...byUserMap.values()].sort((a, b) => b.amount - a.amount),
      tickets: ticketsArr, new_tickets: newTickets,
      delivered_tickets: deliveredTickets, deferred_tickets: deferredTickets,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📈 GET /repairs/summary — db.js:34134
  // ═══════════════════════════════════════════════════════════════════
  summary(url) {
    const dateParam = url.searchParams.get('date');
    let targetDate;
    if (dateParam) {
      if (!DATE_RE.test(dateParam)) throw new ValidationError('repairs/summary', 'date', 'تنسيق التاريخ غير صحيح. استخدم YYYY-MM-DD');
      targetDate = dateParam;
    } else {
      targetDate = this._today().d;
    }
    const openTicketsCount = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets
      WHERE ${this._scope('', url)} AND status IN ('received', 'diagnosing', 'waiting_approval', 'in_repair')
    `).get().count;
    const readyCount = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets
      WHERE ${this._scope('', url)} AND status = 'ready'
    `).get().count;
    const deliveredTodayCount = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets
      WHERE ${this._scope('', url)} AND status = 'delivered'
      AND date(COALESCE(updated_at, created_at)) = date(?)
    `).get(targetDate).count;

    // الأصل يرجّع 0 صراحةً هنا (عنصر واجهة قديم) — لا نخترع رقمًا غيره.
    return {
      open_tickets_count: openTicketsCount,
      ready_count: readyCount,
      delivered_today_count: deliveredTodayCount,
      today_collections: 0,
      today_revenue: 0,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📅 GET /repairs/day-report — db.js:34306
  // ═══════════════════════════════════════════════════════════════════
  dayReport(url) {
    const rawDay = String(url.searchParams.get('date') || '').trim();
    const day = rawDay || this._today().d;
    if (!DATE_RE.test(day) || this.conn.prepare('SELECT date(?) AS d').get(day).d !== day) {
      throw new ValidationError('repairs/day-report', 'date', 'صيغة التاريخ غير صحيحة (YYYY-MM-DD)');
    }
    const CANCEL_SQL = "(rt.status IN ('cancelled','canceled','refunded') OR COALESCE(rt.cancel_pending, 0) = 1)";
    const DECIDED_SQL = `CASE
      WHEN ${CANCEL_SQL} THEN COALESCE(
        (SELECT MAX(e.created_at) FROM repair_events e WHERE e.ticket_id = rt.id AND e.event_type = 'cancel_pending'),
        (SELECT MIN(h.created_at) FROM repair_status_history h WHERE h.ticket_id = rt.id AND h.to_status IN ('cancelled','canceled','refunded')),
        rt.updated_at, rt.created_at)
      WHEN rt.status IN ('ready','delivered') THEN COALESCE(rt.ready_at, rt.delivered_at,
        (SELECT MIN(h.created_at) FROM repair_status_history h WHERE h.ticket_id = rt.id AND h.to_status IN ('ready','delivered')),
        rt.updated_at, rt.created_at)
      ELSE NULL END`;
    const rows = this.conn.prepare(`
      WITH base AS (
        SELECT rt.*,
          ${DECIDED_SQL} AS decided_at,
          CASE WHEN ${CANCEL_SQL} THEN 1 ELSE 0 END AS is_cancelled
        FROM repair_tickets rt
        WHERE ${this._scope('rt', url)} AND COALESCE(rt.is_adjustment, 0) = 0
          AND ${dateRangeSargable('rt.created_at', null, '@d')}
      )
      SELECT b.id, b.ticket_no, b.branch_id,
             (SELECT br.name FROM branches br WHERE br.id = b.branch_id) AS branch_name,
             b.customer_name, COALESCE(NULLIF(b.customer_phone, ''), c.phone) AS customer_phone,
             b.device_category, b.device_brand, b.device_model, b.issue_description,
             b.assigned_tech_name, b.status, COALESCE(b.cancel_pending, 0) AS cancel_pending,
             b.repair_result, b.repair_result_reason, b.is_cancelled,
             b.created_at, b.decided_at, b.ready_at, b.delivered_at,
             ${allocations.ticketNetSQL('b')} AS total,
             ${allocations.ticketDirectPaidSQL('b')} + ${allocations.ticketAllocatedSQL('b')} AS paid
      FROM base b
      LEFT JOIN clients c ON c.id = b.client_id
      WHERE b.decided_at IS NOT NULL AND ${dateRangeSargable('b.decided_at', '@d', '@d')}
      ORDER BY b.decided_at, b.id
    `).all({ d: day });

    const repaired = [], notRepaired = [];
    for (const t of rows) {
      const total = this._r2(t.total), paid = this._r2(t.paid);
      const remaining = t.is_cancelled ? 0 : this._r2(Math.max(0, total - paid));
      let result;
      if (t.is_cancelled) {
        result = ['not_repaired', 'refused'].includes(t.repair_result) ? t.repair_result
          : (t.status === 'refunded' ? 'refunded' : 'cancelled');
      } else {
        result = ['repaired', 'not_repaired', 'refused'].includes(t.repair_result) ? t.repair_result : 'repaired';
      }
      const reason = ElosRepairWarranty.resultTakesReason(result)
        ? (ElosRepairWarranty.cleanResultReason(t.repair_result_reason) || null) : null;
      const row = {
        id: t.id, ticket_no: t.ticket_no, branch_id: t.branch_id, branch_name: t.branch_name,
        customer_name: t.customer_name, customer_phone: t.customer_phone || null,
        device_category: t.device_category, device_brand: t.device_brand, device_model: t.device_model,
        issue_description: t.issue_description,
        tech_name: (t.assigned_tech_name || '').trim() || null,
        received_at: t.created_at, decided_at: t.decided_at, ready_at: t.ready_at,
        delivered_at: t.delivered_at, status: t.status, cancel_pending: t.cancel_pending,
        total, paid, remaining, result,
        result_source: t.repair_result ? 'explicit' : 'derived', result_reason: reason,
      };
      (result === 'repaired' ? repaired : notRepaired).push(row);
    }

    const stillOpen = this.conn.prepare(`
      SELECT COUNT(*) AS n FROM (
        SELECT rt.id, ${DECIDED_SQL} AS decided_at
        FROM repair_tickets rt
        WHERE ${this._scope('rt', url)} AND COALESCE(rt.is_adjustment, 0) = 0
          AND ${dateRangeSargable('rt.created_at', null, '@d')}
      ) x WHERE x.decided_at IS NULL OR x.decided_at >= date(@d, '+1 day')
    `).get({ d: day }).n;

    const byResult = { not_repaired: 0, refused: 0, cancelled: 0, refunded: 0 };
    for (const t of notRepaired) byResult[t.result] = (byResult[t.result] || 0) + 1;
    const sum = (arr, k) => this._r2(arr.reduce((s, t) => s + t[k], 0));
    return {
      date: day,
      summary: {
        repaired_count: repaired.length, not_repaired_count: notRepaired.length,
        not_repaired_by_result: byResult,
        repaired_total: sum(repaired, 'total'), repaired_paid: sum(repaired, 'paid'),
        repaired_remaining: sum(repaired, 'remaining'),
        still_in_repair_count: Number(stillOpen) || 0,
      },
      repaired, not_repaired: notRepaired,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🔍 GET /repairs-customer-suggest — db.js:35067
  // ═══════════════════════════════════════════════════════════════════
  customerSuggest(url) {
    const q = String(url.searchParams.get('q') || '').trim();
    if (q.length < 2) return [];
    const digits = q.replace(/\D/g, '');
    // `country.get` يطبّع الدولة الافتراضية من الإعدادات حين يُمرَّر undefined
    // (وهو ما يفعله `getSettingsFromCache()` في الأصل قبل أول قراءة).
    const keyLen = country.phoneMatchLen(this._country());
    const phoneKey = digits.length > keyLen ? digits.slice(-keyLen) : digits;
    const stripCol = STRIP_PHONE('customer_phone');
    let where = 'customer_name LIKE @name';
    const args = { name: `%${q}%` };
    if (phoneKey.length >= 3) {
      where += ` OR ${stripCol} LIKE @phone`;
      args.phone = `%${phoneKey}%`;
    }
    return this.conn.prepare(`
      SELECT customer_name AS name, customer_phone AS phone,
             MAX(created_at) AS last_at, COUNT(*) AS tickets
      FROM repair_tickets
      WHERE ${this._scope('', url)} AND client_id IS NULL AND customer_name IS NOT NULL AND customer_name != ''
        AND (${where})
      GROUP BY customer_name, COALESCE(customer_phone, '')
      ORDER BY last_at DESC
      LIMIT 8
    `).all(args);
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🏷️ GET /repairs/by-barcode/:code — db.js:35114
  // ═══════════════════════════════════════════════════════════════════
  byBarcode(rawInput) {
    let raw = String(rawInput || '');
    try { raw = decodeURIComponent(raw); } catch (_e) { /* keep as-is */ }
    raw = raw.trim();
    // بلا كود يسقط عند الأصل على repairs/:id فيرمي posInt نصًا خامًا.
    if (!rawInput) throw new ValidationError('input', 'code', 'معرف التذكرة غير صحيح');
    if (!raw) throw new ValidationError('repairs/by-barcode', 'code', 'الباركود مطلوب');
    const upper = raw.toUpperCase();
    const clean = upper.replace(/[-\s_]/g, '');
    const digits = raw.replace(/[^0-9]/g, '');
    const SELECT_TICKET = `
      SELECT rt.*, c.name as client_name, c.phone as client_phone
      FROM repair_tickets rt
      LEFT JOIN clients c ON rt.client_id = c.id AND c.branch_id = rt.branch_id
    `;
    const levels = [
      digits ? { sql: `${SELECT_TICKET} WHERE ${this._own('rt')} AND rt.scan_code = ? LIMIT 5`, args: [digits], how: 'scan_code' } : null,
      { sql: `${SELECT_TICKET} WHERE ${this._own('rt')} AND UPPER(rt.ticket_no) = ? LIMIT 5`, args: [upper], how: 'ticket_no' },
      { sql: `${SELECT_TICKET} WHERE ${this._own('rt')} AND UPPER(rt.barcode) = ? LIMIT 5`, args: [upper], how: 'barcode' },
      { sql: `${SELECT_TICKET} WHERE ${this._own('rt')} AND UPPER(REPLACE(REPLACE(rt.barcode, '-', ''), ' ', '')) = ? LIMIT 5`, args: [clean], how: 'barcode_clean' },
      { sql: `${SELECT_TICKET} JOIN repair_invoices ri ON ri.ticket_id = rt.id AND ri.branch_id = rt.branch_id WHERE ${this._own('rt')} AND UPPER(ri.invoice_no) = ? LIMIT 5`, args: [upper], how: 'invoice_no' },
      digits ? { sql: `${SELECT_TICKET} WHERE ${this._own('rt')} AND rt.scan_code IS NULL AND REPLACE(REPLACE(UPPER(rt.ticket_no), 'R-', ''), '-', '') = ? LIMIT 5`, args: [digits], how: 'ticket_no_digits' } : null,
    ].filter(Boolean);

    const ambiguous = (rows, how) => ({
      ok: false, ambiguous: true,
      // ⚠️ 200 مقصودة: apiRequest بيرمي على أي كود مش 2xx، فالواجهة مكانتش
      // هتشوف قايمة المرشحين. الفلاج هو المؤشر.
      error: `الكود ${raw} مربوط بأكتر من تذكرة (${rows.length}) — اختار التذكرة يدوي`,
      matched_by: how,
      candidates: rows.map((r) => ({
        id: r.id, ticket_no: r.ticket_no, customer_name: r.customer_name,
        device: [r.device_brand, r.device_model].filter(Boolean).join(' '), status: r.status,
      })),
    });

    let ticket = null, matchedBy = null;
    for (const level of levels) {
      const rows = this.conn.prepare(level.sql).all(...level.args);
      if (rows.length === 1) { ticket = rows[0]; matchedBy = level.how; break; }
      if (rows.length > 1) return ambiguous(rows, level.how);
    }
    if (!ticket && digits.length >= 4) {
      const byId = new Map();
      const suffix = `%${digits}`;
      this.conn.prepare(`${SELECT_TICKET} WHERE ${this._own('rt')} AND UPPER(rt.barcode) LIKE ? LIMIT 5`).all(suffix)
        .forEach((r) => byId.set(r.id, r));
      this.conn.prepare(`${SELECT_TICKET} JOIN repair_invoices ri ON ri.ticket_id = rt.id AND ri.branch_id = rt.branch_id WHERE ${this._own('rt')} AND UPPER(ri.invoice_no) LIKE ? LIMIT 5`).all(suffix)
        .forEach((r) => byId.set(r.id, r));
      const rows = [...byId.values()];
      if (rows.length === 1) { ticket = rows[0]; matchedBy = 'legacy_suffix'; }
      else if (rows.length > 1) return ambiguous(rows, 'legacy_suffix');
    }
    if (!ticket) throw new NotFoundError('repairs/by-barcode', raw, `مفيش تذكرة بالكود ${raw}`);

    const payments = this.conn.prepare(
      'SELECT * FROM repair_payments WHERE ticket_id = ? AND branch_id = ? ORDER BY created_at ASC'
    ).all(ticket.id, ticket.branch_id);
    const statusHistory = this.conn.prepare(
      'SELECT * FROM repair_status_history WHERE ticket_id = ? AND branch_id = ? ORDER BY created_at DESC'
    ).all(ticket.id, ticket.branch_id);
    const allocRow = this.conn.prepare(`
      SELECT COALESCE(SUM(cpa.amount), 0) AS a FROM client_payment_allocations cpa
      WHERE cpa.ticket_id = ? AND cpa.branch_id = ?
        AND (cpa.source <> 'safe' OR EXISTS (SELECT 1 FROM safe_transactions cst
              WHERE cst.id = cpa.source_id AND cst.deleted_at IS NULL))`
    ).get(ticket.id, ticket.branch_id);
    const accountPaid = roundMoney(Number(allocRow.a) || 0, this._dp());
    return {
      ...ticket, matched_by: matchedBy, scanned_code: raw,
      payments, status_history: statusHistory, account_paid: accountPaid,
      total_paid: payments.reduce((sum, p) => sum + (p.kind !== 'refund' ? p.amount : -p.amount), 0) + accountPaid,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🎫 GET /repairs/:id — db.js:35262
  // ═══════════════════════════════════════════════════════════════════
  detail(id) {
    const ticket = this._ticket(id,
      'rt.*, c.name as client_name, c.phone as client_phone',
      'LEFT JOIN clients c ON rt.client_id = c.id');
    const latestAdjustment = this.conn.prepare(`
      SELECT * FROM repair_tickets
      WHERE original_repair_id = ? AND is_adjustment = 1
      ORDER BY created_at DESC LIMIT 1
    `).get(ticket.id);
    if (latestAdjustment) {
      const mergeFields = ['customer_name', 'customer_phone', 'client_id', 'device_category',
        'device_brand', 'device_model', 'imei_or_serial', 'issue_description',
        'accessories_received', 'device_passcode', 'package_price', 'warranty_days', 'assigned_tech_name'];
      mergeFields.forEach((f) => {
        if (latestAdjustment[f] !== null && latestAdjustment[f] !== undefined) ticket[f] = latestAdjustment[f];
      });
      ticket._has_amendments = true;
      ticket._latest_amendment_id = latestAdjustment.id;
    }
    if (ticket.accessories_received) {
      try { ticket.accessories_received = JSON.parse(ticket.accessories_received); }
      catch (_e) { ticket.accessories_received = null; }
    }
    ticket.status_history = this.conn.prepare(`
      SELECT * FROM repair_status_history WHERE ticket_id = ? ORDER BY created_at ASC
    `).all(ticket.id);
    ticket.is_financially_closed = (ticket.delivered_at && isRepairPeriodClosed(this.conn, ticket.delivered_at)) ? 1 : 0;
    try {
      if (ticket.warranty_parent_id) {
        ticket.warranty_parent = this.conn.prepare(
          'SELECT id, ticket_no, delivered_at, warranty_days FROM repair_tickets WHERE id = ?'
        ).get(ticket.warranty_parent_id) || null;
      }
      ticket.warranty_claims = this.conn.prepare(
        'SELECT id, ticket_no, status, created_at FROM repair_tickets WHERE warranty_parent_id = ? ORDER BY id'
      ).all(ticket.id);
    } catch (_e) { ticket.warranty_claims = []; }
    return ticket;
  }

  /** GET /repairs/:id/adjustments — db.js:35336 */
  adjustments(id) {
    const tid = posInt(id, 'معرف التذكرة غير صحيح');
    return this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.status, rt.total_cost, rt.created_at,
             rt.adjustment_reason, rt.created_by,
             COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
               FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as paid_amount
      FROM repair_tickets rt
      WHERE rt.original_repair_id = ? AND rt.is_adjustment = 1
      ORDER BY rt.created_at DESC
    `).all(tid);
  }

  /** GET /repairs/:id/aggregates — db.js:35365 */
  aggregates(id) {
    const original = this.conn.prepare(`
      SELECT id, total_cost,
        COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
          FROM repair_payments rp WHERE rp.ticket_id = repair_tickets.id), 0) as paid_amount
      FROM repair_tickets WHERE id = ?
    `).get(posInt(id, 'معرف التذكرة غير صحيح'));
    if (!original) throw new NotFoundError('repairs/aggregates', 'التذكرة غير موجودة');
    const original_total = original.total_cost || 0;
    const original_paid = original.paid_amount || 0;
    const adjustmentsData = this.conn.prepare(`
      SELECT rt.total_cost,
        COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
          FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as paid_amount
      FROM repair_tickets rt
      WHERE rt.original_repair_id = ? AND rt.is_adjustment = 1
    `).all(original.id);
    let adjustments_total_delta = 0, adjustments_paid_delta = 0;
    adjustmentsData.forEach((adj) => {
      adjustments_total_delta += adj.total_cost || 0;
      adjustments_paid_delta += adj.paid_amount || 0;
    });
    const final_total = original_total + adjustments_total_delta;
    const final_paid = original_paid + adjustments_paid_delta;
    return {
      original: {
        total: this._r2(original_total), paid: this._r2(original_paid),
        remaining: this._r2(Math.max(0, original_total - original_paid)),
      },
      adjustments: { total_delta: this._r2(adjustments_total_delta), paid_delta: this._r2(adjustments_paid_delta) },
      final: {
        total: this._r2(final_total), paid: this._r2(final_paid),
        remaining: this._r2(Math.max(0, final_total - final_paid)),
      },
    };
  }

  /** GET /repairs/:id/events — db.js:35559 */
  events(id) {
    const tid = posInt(id, 'معرف التذكرة غير صحيح');
    this._ticket(tid, 'rt.id');
    return this.conn.prepare('SELECT * FROM repair_events WHERE ticket_id = ? ORDER BY created_at DESC').all(tid);
  }

  /** GET /repairs/:id/payments — db.js:36855 */
  payments(id) {
    const tid = posInt(id, 'معرف التذكرة غير صحيح');
    const ticket = this._ticket(tid, 'rt.id, rt.ticket_no, rt.total_cost, rt.discount_type, rt.discount_value');
    const payments = this.conn.prepare('SELECT * FROM repair_payments WHERE ticket_id = ? ORDER BY created_at DESC').all(tid);
    const accountPaid = allocations.ticketAllocated(this.conn, tid);
    const totalPaid = payments.reduce((sum, p) => sum + (p.kind === 'refund' ? -p.amount : p.amount), 0) + accountPaid;
    const totalCost = ticket.total_cost || 0;
    let discountAmount = 0;
    if (ticket.discount_type === 'percentage' && (ticket.discount_value || 0) > 0) {
      discountAmount = totalCost * Math.min(ticket.discount_value, 100) / 100;
    } else if (ticket.discount_type === 'fixed' && (ticket.discount_value || 0) > 0) {
      discountAmount = Math.min(ticket.discount_value, totalCost);
    }
    const finalTotal = Math.max(0, totalCost - discountAmount);
    return {
      payments, total_paid: this._r2(totalPaid), account_paid: this._r2(accountPaid),
      remaining: this._r2(Math.max(0, finalTotal - totalPaid)),
      total_cost: this._r2(totalCost), discount_type: ticket.discount_type,
      discount_value: ticket.discount_value || 0, discount_amount: this._r2(discountAmount),
      final_total: this._r2(finalTotal),
    };
  }

  /** 🛡️ GET /repairs-warranty-check — db.js:35857 */
  warrantyCheck(url) {
    const imei = String(url.searchParams.get('imei') || '').trim();
    const digits = String(url.searchParams.get('phone') || '').replace(/\D/g, '');
    const keyLen = country.phoneMatchLen(this._country());
    const phoneKey = digits.length > keyLen ? digits.slice(-keyLen) : digits;
    const useImei = imei.length >= 4;
    const usePhone = phoneKey.length >= Math.min(keyLen, 7);
    if (!useImei && !usePhone) return [];
    const stripCol = STRIP_PHONE('rt.customer_phone');
    const conds = [];
    const args = {};
    if (useImei) { conds.push("TRIM(COALESCE(rt.imei_or_serial,'')) = @imei COLLATE NOCASE"); args.imei = imei; }
    if (usePhone) { conds.push(`${stripCol} LIKE @phone`); args.phone = `%${phoneKey}`; }
    return this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_brand, rt.device_model, rt.imei_or_serial, rt.issue_description,
             rt.delivered_at, rt.warranty_days,
             date(rt.delivered_at, '+' || rt.warranty_days || ' days') AS warranty_until,
             CAST(julianday(date(rt.delivered_at, '+' || rt.warranty_days || ' days')) - julianday(date('now','localtime')) AS INTEGER) AS days_left,
             ${useImei ? "CASE WHEN TRIM(COALESCE(rt.imei_or_serial,'')) = @imei COLLATE NOCASE THEN 'imei' ELSE 'phone' END" : "'phone'"} AS matched_by
      FROM repair_tickets rt
      WHERE ${this._scope('rt', url)}
        AND rt.status = 'delivered' AND COALESCE(rt.is_adjustment, 0) = 0
        AND rt.delivered_at IS NOT NULL AND COALESCE(rt.warranty_days, 0) > 0
        AND date(rt.delivered_at, '+' || rt.warranty_days || ' days') >= date('now','localtime')
        AND (${conds.join(' OR ')})
      ORDER BY (matched_by = 'imei') DESC, rt.delivered_at DESC
      LIMIT 5
    `).all(args);
  }

  /** 🔒 GET /repairs/day-locked/:date — db.js:38963 */
  dayLocked(dateParam) {
    if (!DATE_RE.test(String(dateParam))) throw new ValidationError('repairs/day-locked', 'date', 'تنسيق التاريخ غير صحيح');
    try {
      const closing = this.conn.prepare(`
        SELECT id, closed_by, closed_at FROM repair_day_closings WHERE ${this._own('')} AND closing_date = ?
      `).get(dateParam);
      return { date: dateParam, is_locked: !!closing, closing: closing || null };
    } catch (_e) {
      return { date: dateParam, is_locked: false, closing: null };
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // 💵 كاش شفت الصيانة المتاح — db.js:38000
  // ═══════════════════════════════════════════════════════════════════
  _shiftCashAvailable() {
    const since = repairShiftSince(this.conn);
    const sinceCond = since ? 'AND created_at > @since' : '';
    const args = since ? { since } : {};
    const shiftCash = this.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) t
      FROM repair_payments WHERE ${this._own('')} AND wallet_type = 'cash' ${sinceCond}
    `).get(args).t || 0;
    const payoutRows = this.conn.prepare(`
      SELECT sub_type, amount FROM safe_transactions
      WHERE ${this._own('')} AND deleted_at IS NULL
        AND ${repairShiftPayoutWhere()}
      ${sinceCond}
    `).all(args);
    const fundsTotal = payoutRows.filter((x) => x.sub_type === 'repair_shift_fund')
      .reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const paidOut = payoutRows.filter((x) => x.sub_type !== 'repair_shift_fund')
      .reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const cashWallet = this.conn.prepare(`
      SELECT id FROM payment_wallets
      WHERE ${this._own('')} AND type = 'cash' AND is_default = 1 AND is_active = 1 LIMIT 1
    `).get();
    const safeCash = walletAvailable(
      this.conn, 'cash', cashWallet ? cashWallet.id : null, this._branch(), this._dp(),
    );
    return {
      available: safeCash + shiftCash + fundsTotal,
      drawerCash: shiftCash + fundsTotal - paidOut,
      safeCash, shiftCash, fundsTotal, paidOut,
      cashWalletId: cashWallet ? cashWallet.id : null, since,
    };
  }

  /** GET /repairs/shift-cash — db.js:38034 */
  shiftCash() {
    const c = this._shiftCashAvailable();
    return {
      drawer_cash: this._r2(c.drawerCash),
      safe_cash: this._r2(c.safeCash),
      collections_cash: this._r2(c.shiftCash),
      funds_total: this._r2(c.fundsTotal),
      paid_out: this._r2(c.paidOut),
      available: this._r2(c.available),
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📊 تقفيل شفت الصيانة — db.js:37788 · 37921
  // ═══════════════════════════════════════════════════════════════════
  /** GET /repairs/shift/preview — db.js:37788 */
  shiftPreview(url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (!from || !to) throw new ValidationError('repairs/shift/preview', 'range', 'من تاريخ وإلى تاريخ مطلوبان');
    const paymentsByWallet = this.conn.prepare(`
      SELECT rp.wallet_type,
             SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END) as total
      FROM repair_payments rp
      JOIN repair_tickets rt ON rp.ticket_id = rt.id
      WHERE ${this._own('rp')} AND date(rp.created_at) >= date(?) AND date(rp.created_at) <= date(?)
      GROUP BY rp.wallet_type
    `).all(from, to);
    const walletTotals = { cash: 0, mobile_wallet: 0, bank: 0 };
    paymentsByWallet.forEach((p) => {
      if (p.wallet_type === 'cash') walletTotals.cash = p.total || 0;
      if (p.wallet_type === 'mobile_wallet') walletTotals.mobile_wallet = p.total || 0;
      if (p.wallet_type === 'bank') walletTotals.bank = p.total || 0;
    });
    const invoicesPaid = this.conn.prepare(`
      SELECT SUM(paid_total) as total FROM repair_invoices
      WHERE date(created_at) >= date(?) AND date(created_at) <= date(?)
    `).get(from, to);
    const invoicesTotal = (invoicesPaid && invoicesPaid.total) || 0;
    const expectedCash = walletTotals.cash + walletTotals.mobile_wallet + walletTotals.bank + invoicesTotal;
    return {
      from, to, by_wallet: walletTotals, invoices_total: invoicesTotal,
      expected_cash: expectedCash,
      breakdown: {
        payments_cash: walletTotals.cash,
        payments_mobile: walletTotals.mobile_wallet,
        payments_bank: walletTotals.bank,
        invoices: invoicesTotal,
      },
    };
  }

  /** GET /repairs/shift/closings — db.js:37921 */
  shiftClosings(url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    let sql = `SELECT * FROM repair_shift_closings WHERE ${this._own('')} AND 1=1`;
    const params = [];
    if (from) { sql += ' AND date(closed_at) >= date(?)'; params.push(from); }
    if (to) { sql += ' AND date(closed_at) <= date(?)'; params.push(to); }
    sql += ' ORDER BY closed_at DESC';
    return this.conn.prepare(sql).all(...params);
  }

  /** GET /repairs/shift-suppliers — db.js:38135 */
  shiftSuppliers() {
    const rows = this.conn.prepare(`
      SELECT s.id, s.name, s.phone,
             ROUND(${supplierBalanceSQL('s')}, ${this._dp()}) AS balance,
             COALESCE(s.balance, 0) AS stored_balance
      FROM suppliers s
      WHERE ${this._own('s')}
        AND (COALESCE(s.is_active, 1) = 1 AND s.deleted_at IS NULL)
        AND COALESCE(s.balance, 0) > 0
      ORDER BY s.name
    `).all();
    return { rows };
  }

  /** GET /repairs/pending-commissions — db.js:38191 */
  pendingCommissions() {
    const rows = this.conn.prepare(`
      SELECT id, employee_id, employee_name, ticket_no, commission_amount, entry_type, created_at
      FROM technician_commissions
      WHERE ${this._own('')} AND status = 'pending' AND applied_salary_id IS NULL
      ORDER BY employee_name, created_at
    `).all();
    return { rows };
  }

  /** GET /repairs/close-day — db.js:38275 */
  closeDayPreview(actor) {
    const isAdmin = ['admin', 'super_admin'].includes(String(this._actor(actor).role));
    const lastClosing = this.conn.prepare(`
      SELECT id, closing_date, closed_at, closed_by FROM repair_day_closings
      WHERE ${this._own('')} AND (reopened_at IS NULL OR reopened_at = '')
      ORDER BY closed_at DESC LIMIT 1
    `).get();
    const sinceSince = lastClosing ? lastClosing.closed_at : null;
    const sinceArgs = sinceSince ? { since: sinceSince } : {};
    const since = (col) => (sinceSince ? `AND ${col} > @since` : '');

    const newTickets = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets WHERE ${this._own('')} AND 1=1 ${since('created_at')}
    `).get(sinceArgs).count || 0;
    const deliveredTickets = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets WHERE ${this._own('')} AND delivered_at IS NOT NULL ${since('delivered_at')}
    `).get(sinceArgs).count || 0;
    const cancelledTickets = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets
      WHERE ${this._own('')} AND status IN ('cancelled', 'canceled') ${since('updated_at')}
    `).get(sinceArgs).count || 0;
    const openTickets = this.conn.prepare(`
      SELECT COUNT(*) as count FROM repair_tickets
      WHERE ${this._own('')} AND status NOT IN ('delivered', 'cancelled', 'canceled')
    `).get().count || 0;

    const paymentsByWallet = this.conn.prepare(`
      SELECT wallet_type,
             SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) as total
      FROM repair_payments
      WHERE ${this._own('')} AND 1=1 ${since('created_at')}
      GROUP BY wallet_type
    `).all(sinceArgs);
    const walletTotals = { cash: 0, mobile_wallet: 0, bank: 0 };
    paymentsByWallet.forEach((p) => {
      if (p.wallet_type === 'cash') walletTotals.cash = p.total || 0;
      if (p.wallet_type === 'mobile_wallet') walletTotals.mobile_wallet = p.total || 0;
      if (p.wallet_type === 'bank') walletTotals.bank = p.total || 0;
    });
    const totalCollections = walletTotals.cash + walletTotals.mobile_wallet + walletTotals.bank;

    const paymentsDetailed = this.conn.prepare(`
      SELECT rp.kind, rp.amount, rt.status as ticket_status,
             CASE
               WHEN rp.kind = 'refund' THEN 'refund'
               WHEN rt.status = 'delivered' THEN 'final'
               ELSE 'deposit'
             END as effective_kind
      FROM repair_payments rp
      JOIN repair_tickets rt ON rp.ticket_id = rt.id
      WHERE ${this._own('rp')} AND 1=1 ${since('rp.created_at')}
    `).all(sinceArgs);
    const kindBreakdown = { deposit: 0, final: 0, refund: 0, deposit_count: 0, final_count: 0, refund_count: 0 };
    paymentsDetailed.forEach((p) => {
      switch (p.effective_kind) {
        case 'deposit': kindBreakdown.deposit += p.amount || 0; kindBreakdown.deposit_count += 1; break;
        case 'final': kindBreakdown.final += p.amount || 0; kindBreakdown.final_count += 1; break;
        case 'refund': kindBreakdown.refund += p.amount || 0; kindBreakdown.refund_count += 1; break;
        default: break;
      }
    });

    const revenue = totalCollections;
    const deferredRow = this.conn.prepare(`
      SELECT COUNT(*) as ticket_count, COALESCE(SUM(deferred), 0) as total
      FROM (
        SELECT (
          CASE
            WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
              THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
            WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
              THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
            ELSE COALESCE(rt.total_cost, rt.package_price, 0)
          END
          - COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                      FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0)
        ) as deferred
        FROM repair_tickets rt
        WHERE ${this._own('rt')} AND rt.delivered_at IS NOT NULL
          ${since('rt.delivered_at')}
          AND rt.status = 'delivered'
      )
      WHERE deferred > 0.001
    `).get(sinceArgs) || { ticket_count: 0, total: 0 };

    const deferredTicketsList = this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_brand, rt.device_model, rt.delivered_at, rt.client_id,
             CASE
               WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
                 THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
               WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
                 THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
               ELSE COALESCE(rt.total_cost, rt.package_price, 0)
             END as effective_cost,
             COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                       FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as paid
      FROM repair_tickets rt
      WHERE ${this._own('rt')} AND rt.delivered_at IS NOT NULL
        ${since('rt.delivered_at')}
        AND rt.status = 'delivered'
    `).all(sinceArgs).map((t) => ({
      ...t, remaining: Math.max(0, (t.effective_cost || 0) - (t.paid || 0)),
    })).filter((t) => t.remaining > 0.001);

    let partsCost = 0;
    let damagedPartsLoss = 0;
    let netProfit = 0;
    if (isAdmin) {
      partsCost = this.conn.prepare(`
        SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) as total
        FROM repair_ticket_parts rtp
        WHERE rtp.status IN ('consumed', 'deducted', 'damaged')
        AND rtp.ticket_id IN (
          SELECT DISTINCT ticket_id FROM repair_payments
          WHERE ${this._own('')} AND 1=1 ${since('created_at')}
        )
      `).get(sinceArgs).total || 0;
      damagedPartsLoss = this.conn.prepare(`
        SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) as total
        FROM repair_ticket_parts rtp
        WHERE rtp.status = 'damaged'
        AND rtp.ticket_id IN (
          SELECT DISTINCT ticket_id FROM repair_payments
          WHERE ${this._own('')} AND 1=1 ${since('created_at')}
        )
      `).get(sinceArgs).total || 0;
      netProfit = revenue - partsCost;
    }

    const shiftPayouts = this.conn.prepare(`
      SELECT id, sub_type, amount, category, description, created_at, created_by
      FROM safe_transactions
      WHERE ${this._own('')} AND deleted_at IS NULL
        AND ${repairShiftPayoutWhere()}
      ${since('created_at')}
      ORDER BY created_at
    `).all(sinceArgs);
    const payoutT = repairShiftPayoutTotals(shiftPayouts);

    return {
      since: sinceSince || null,
      last_closing_at: sinceSince || null,
      last_closing: lastClosing ? {
        id: lastClosing.id,
        closing_date: lastClosing.closing_date,
        closed_at: lastClosing.closed_at,
        closed_by: lastClosing.closed_by,
      } : null,
      is_closed: false,
      stats: {
        new_tickets: newTickets,
        delivered: deliveredTickets,
        cancelled: cancelledTickets,
        open: openTickets,
      },
      financial: {
        revenue,
        collections: totalCollections,
        by_wallet: walletTotals,
        by_kind: kindBreakdown,
        parts_cost: partsCost,
        damaged_parts_loss: damagedPartsLoss,
        net_profit: netProfit,
        deferred_amount: Math.max(0, deferredRow.total || 0),
        deferred_count: deferredRow.ticket_count || 0,
        deferred_tickets: deferredTicketsList,
        shift_payouts: shiftPayouts,
        shift_expenses_total: payoutT.expenses,
        commissions_paid_total: payoutT.commissions,
        shift_funds_total: payoutT.funds,
        supplier_payments_total: payoutT.supplierPayments,
        expected_cash_in_drawer: (walletTotals.cash || 0) + payoutT.funds
          - payoutT.expenses - payoutT.commissions - payoutT.supplierPayments,
      },
      is_admin: isAdmin,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📊 قائمة تقفيلات يومية الصيانة وتفاصيلها — db.js:39212 · 39234
  // ═══════════════════════════════════════════════════════════════════
  dayClosings(url) {
    const limit = parseInt(url.searchParams.get('limit'), 10) || 50;
    const closings = this.conn.prepare(`
      SELECT * FROM repair_day_closings
      WHERE ${this._scope('', url)}
      ORDER BY closing_date DESC, closed_at DESC, id DESC
      LIMIT ?
    `).all(limit);
    return { closings };
  }

  closingDetails(id) {
    const closingId = parseInt(id, 10);
    const closing = this.conn.prepare('SELECT * FROM repair_day_closings WHERE id = ?').get(closingId);
    // بوّابة الفرع: المربوط بفرع/جهاز غير رئيسي لا يفتح تقفيلة فرع آخر
    // (الأصل يجلب بالمعرّف بلا نطاق — تسريب؛ هنا 404 كغير الموجود).
    if (!closing || (this.views && typeof this.views.canAccessBranch === 'function'
      && !this.views.canAccessBranch(Number(closing.branch_id) || 1))) {
      throw new NotFoundError('repair-day-closings', 'closing', 'التقفيل غير موجود');
    }
    const closedAt = closing.closed_at;
    const branch = Number(closing.branch_id) || 1;

    const prevClosing = this.conn.prepare(`
      SELECT closed_at FROM repair_day_closings
      WHERE branch_id = ? AND closed_at < ? AND (reopened_at IS NULL OR reopened_at = '')
      ORDER BY closed_at DESC LIMIT 1
    `).get(branch, closedAt);
    const since = prevClosing ? prevClosing.closed_at : null;
    const sinceRp = since ? 'AND rp.created_at > @since' : '';
    const sinceCreated = since ? 'AND created_at > @since' : '';
    const sinceDelivered = since ? 'AND delivered_at > @since' : '';
    const args = since ? { since, closedAt } : { closedAt };

    const payments = this.conn.prepare(`
      SELECT rp.id, rp.ticket_id, rp.kind, rp.amount, rp.wallet_type, rp.note,
             rp.created_at, rp.created_by,
             rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_model, rt.device_brand, rt.device_category,
             rt.total_cost, rt.status as ticket_status, rt.delivered_at,
             CASE
               WHEN rp.kind = 'refund' THEN 'refund'
               WHEN rt.status = 'delivered' AND rt.delivered_at <= @closedAt
                 ${since ? 'AND rt.delivered_at > @since' : ''} THEN 'final'
               ELSE 'deposit'
             END as effective_kind
      FROM repair_payments rp
      JOIN repair_tickets rt ON rp.ticket_id = rt.id
      WHERE rt.branch_id = @branch AND rp.created_at <= @closedAt ${sinceRp}
      ORDER BY rp.created_at DESC
    `).all({ ...args, branch });

    const deliveredTickets = this.conn.prepare(`
      SELECT id, ticket_no, customer_name, device_model, device_brand, total_cost, delivered_at,
        COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                  FROM repair_payments rp WHERE rp.ticket_id = repair_tickets.id), 0) AS paid
      FROM repair_tickets
      WHERE branch_id = @branch AND delivered_at IS NOT NULL AND delivered_at <= @closedAt
        ${sinceDelivered}
        AND (is_adjustment = 0 OR is_adjustment IS NULL)
    `).all({ ...args, branch });

    const newTickets = this.conn.prepare(`
      SELECT id, ticket_no, customer_name, device_model, device_brand, total_cost, status
      FROM repair_tickets
      WHERE branch_id = @branch AND created_at <= @closedAt ${sinceCreated}
    `).all({ ...args, branch });

    const deferredTickets = this.conn.prepare(`
      SELECT rt.id, rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_brand, rt.device_model, rt.delivered_at, rt.client_id,
             CASE
               WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
                 THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
               WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
                 THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
               ELSE COALESCE(rt.total_cost, rt.package_price, 0)
             END as effective_cost,
             COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                       FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0) as paid
      FROM repair_tickets rt
      WHERE rt.branch_id = @branch AND rt.delivered_at IS NOT NULL AND rt.delivered_at <= @closedAt
        ${sinceDelivered.replace('delivered_at', 'rt.delivered_at')}
        AND rt.status = 'delivered'
    `).all({ ...args, branch }).map((t) => ({
      ...t, remaining: Math.max(0, (t.effective_cost || 0) - (t.paid || 0)),
    })).filter((t) => t.remaining > 0.001);

    const deferredAmount = deferredTickets.reduce((s, t) => s + t.remaining, 0);
    return {
      closing, payments, delivered_tickets: deliveredTickets,
      new_tickets: newTickets, deferred_tickets: deferredTickets,
      deferred_amount: deferredAmount, deferred_count: deferredTickets.length,
    };
  }

  /** GET /repairs/:id/parts — db.js:40474 */
  parts(id) {
    const ticketId = posInt(id, 'معرف التذكرة غير صحيح');
    const ticket = this.conn.prepare(
      'SELECT id, ticket_no, branch_id, assigned_tech_id, assigned_tech_name FROM repair_tickets WHERE id = ?'
    ).get(ticketId);
    if (!ticket) throw new NotFoundError('repairs/parts', 'التذكرة غير موجودة');
    const ticketParts = this.conn.prepare(`
      SELECT rtp.id, rtp.ticket_id, rtp.part_id, rtp.qty, rtp.unit_cost, rtp.unit_price,
             rtp.status, rtp.created_at, rtp.updated_at, rtp.source_movement_id,
             rp.name as part_name, rp.category as part_category, rp.sku as part_sku,
             rp.sell_price as part_sell_price,
             rpm.supplier_id as source_supplier_id, rpm.status as source_movement_status,
             s.name as source_supplier_name
      FROM repair_ticket_parts rtp
      JOIN repair_parts rp ON rtp.part_id = rp.id
      LEFT JOIN repair_parts_movements rpm ON rtp.source_movement_id = rpm.id
      LEFT JOIN suppliers s ON rpm.supplier_id = s.id
      WHERE rtp.ticket_id = ?
      ORDER BY COALESCE(rtp.updated_at, rtp.created_at) DESC
    `).all(ticketId);
    ticketParts.forEach((tp) => {
      if (!tp.unit_price || tp.unit_price === 0) {
        tp.unit_price = tp.part_sell_price && tp.part_sell_price > 0 ? tp.part_sell_price : tp.unit_cost;
      }
    });
    let techCharge = null;
    try {
      const t = resolveTicketTechForCharge(this.conn, ticket);
      techCharge = {
        available: t.available, employee_id: t.employee_id, employee_name: t.employee_name,
        reason: t.reason, message: t.message,
      };
    } catch (_e) {
      techCharge = { available: false, employee_id: null, employee_name: null, reason: 'error', message: 'تعذّر قراءة فني التذكرة' };
    }
    ticketParts.forEach((tp) => {
      tp.tech_charge = techCharge;
      if (tp.status === 'damaged') {
        let d = null;
        try { d = damagedPartDeduction(this.conn, tp.id); } catch (_e) { d = null; }
        tp.damage_charge_to = d ? 'technician' : 'shop';
        tp.damage_charge = damageChargeView(d);
      } else {
        tp.damage_charge_to = null;
        tp.damage_charge = null;
      }
    });
    return ticketParts;
  }


  // ═══════════════════════════════════════════════════════════════════
  // POST /repairs/:id/parts/reserve — db.js:40840
  // ═══════════════════════════════════════════════════════════════════
  reservePart(id, p, actor) {
    const a = this._actor(actor);
    const ticketId = posInt(id, 'معرف التذكرة غير صحيح');
    const body = p || {};
    const partId = posInt(body.part_id, 'معرف القطعة غير صحيح');
    const qty = num(body.qty, 0);
    if (qty <= 0) throw new ReserveError('الكمية يجب أن تكون أكبر من صفر', 400);

    const ticket = this.conn.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(ticketId);
    // 🔒 تذكرة فرع الجهاز فقط — الأصل بلا مرشّح فرع فيحجز على تذكرة فرع
    // تاني من جهاز فرع مختلف (PARTIAL-security مقصود).
    if (!ticket || (ticket.branch_id != null && Number(ticket.branch_id) !== this._branch())) {
      throw new ReserveError('التذكرة غير موجودة', 404);
    }
    const lockError = checkRepairTicketLock(this.conn, ticket, a);
    if (lockError) throw new ReserveError(lockError, 403);
    if (body.add_to_total === true
      && ['delivered', 'refunded', 'cancelled', 'canceled'].includes(ticket.status)) {
      throw new ReserveError('التذكرة مقفولة (مُسلَّمة/مُرتجعة/ملغية) — مينفعش يتصرف عليها قطعة', 409);
    }
    const part = this.conn.prepare(
      'SELECT id, qty, unit_cost, sell_price, wholesale_price, branch_id FROM repair_parts WHERE id = ?'
    ).get(partId);
    if (!part) throw new ReserveError('القطعة غير موجودة', 404);
    if (part.branch_id != null && Number(part.branch_id) !== this._branch()) {
      throw new ReserveError('القطعة دي في مخزن فرع تاني — لازم تتحول لفرعك الأول', 400);
    }
    if (part.qty === 0) throw new ReserveError('لا يمكن حجز هذه القطعة - الكمية غير متوفرة', 400);
    const reservedQty = this.conn.prepare(`
      SELECT COALESCE(SUM(qty), 0) as total FROM repair_ticket_parts
      WHERE ${this._own('')} AND part_id = ? AND status = 'reserved'
    `).get(partId).total || 0;
    const availableQty = part.qty - reservedQty - heldReservedQty(this.conn, 'repair_part', partId);
    if (qty > availableQty) {
      throw new ReserveError(`الكمية المتاحة غير كافية. المتاح: ${availableQty.toFixed(this._dp())}`, 400);
    }
    const priceMode = body.price_mode === 'wholesale' ? 'wholesale' : 'retail';
    let unitPrice = parseFloat(part.sell_price || 0) > 0 ? parseFloat(part.sell_price) : parseFloat(part.unit_cost || 0);
    if (priceMode === 'wholesale' && parseFloat(part.wholesale_price || 0) > 0) {
      unitPrice = parseFloat(part.wholesale_price);
    }
    const unitCost = parseFloat(part.unit_cost || 0);
    const branchId = this._branch();
    const ticketPartId = this._tx(() => {
      const reservedNow = (this.conn.prepare(
        "SELECT COALESCE(SUM(qty), 0) AS t FROM repair_ticket_parts WHERE part_id = ? AND status = 'reserved'"
      ).get(partId).t || 0) + heldReservedQty(this.conn, 'repair_part', partId);
      const fresh = this.conn.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(partId);
      const freshQty = fresh ? fresh.qty : 0;
      if (qty > (freshQty - reservedNow) + 0.0001) {
        throw new Error(`الكمية المتاحة غير كافية. المتاح: ${(freshQty - reservedNow).toFixed(this._dp())}`);
      }
      const sourceMovementId = body.source_movement_id ? parseInt(body.source_movement_id, 10) : null;
      const info = this.conn.prepare(`
        INSERT INTO repair_ticket_parts (ticket_id, part_id, qty, unit_cost, unit_price, status, source_movement_id, updated_at, branch_id)
        VALUES (?, ?, ?, ?, ?, 'reserved', ?, datetime('now', 'localtime'), ?)
      `).run(ticketId, partId, qty, unitCost, unitPrice, sourceMovementId, branchId);
      this.conn.prepare(`
        INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id)
        VALUES (?, ?, 'reserve', ?, ?, ?, ?)
      `).run(partId, ticketId, qty, part.unit_cost, `حجز لصالح تذكرة #${ticketId}`, branchId);
      if (body.add_to_total === true) {
        const base = Number(ticket.total_cost != null ? ticket.total_cost : ticket.package_price) || 0;
        const newTotal = roundMoney(base + qty * unitPrice, this._dp());
        this.conn.prepare(`
          UPDATE repair_tickets SET total_cost = ?, updated_at = datetime('now', 'localtime'), updated_by = ?
          WHERE id = ?
        `).run(newTotal, a.username, ticketId);
        this.conn.prepare(`
          INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id)
          VALUES (?, 'note', ?, ?, ?)
        `).run(ticketId, `الإجمالي زاد بسعر القطعة: ${base.toFixed(this._dp())} ← ${newTotal.toFixed(this._dp())} ج.م`, a.username, branchId);
        this._syncRepairInvoice(ticketId);
        this._resyncTicketCommission(ticketId, readSetting('repairCommissionTiming', this.conn));
      }
      return Number(info.lastInsertRowid);
    });
    const partName = this.conn.prepare('SELECT name FROM repair_parts WHERE id = ?').get(partId).name;
    this.conn.prepare(`
      INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id)
      VALUES (?, 'note', ?, ?, ?)
    `).run(ticketId, `حجز قطعة: ${partName} ×${qty}${priceMode === 'wholesale' ? ' (سعر جملة)' : ''}`, a.username, branchId);
    this._audit('REPAIR_PART_RESERVED', { ticket_id: ticketId, part_id: partId, qty, price_mode: priceMode }, a.userId);
    return { ok: true, ticket_part_id: ticketPartId };
  }

  /** فاتورة الصيانة تمشي ورا التذكرة — db/repair-invoice-sync.js */
  _syncRepairInvoice(ticketId) {
    const db = this.conn;
    const inv = db.prepare('SELECT * FROM repair_invoices WHERE ticket_id = ?').get(ticketId);
    if (!inv) return null;
    const ticket = db.prepare('SELECT total_cost FROM repair_tickets WHERE id = ?').get(ticketId);
    if (!ticket) return null;
    const r2 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
    const unitOf = (pt) => (pt.unit_price && pt.unit_price > 0
      ? pt.unit_price
      : (pt.part_sell_price && pt.part_sell_price > 0 ? pt.part_sell_price : pt.unit_cost));
    const parts = db.prepare(`
      SELECT rtp.id, rtp.qty, rtp.unit_price, rtp.unit_cost, rp.name AS part_name, rp.sell_price AS part_sell_price
      FROM repair_ticket_parts rtp JOIN repair_parts rp ON rtp.part_id = rp.id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('reserved', 'consumed', 'deducted')
    `).all(ticketId);
    const partsSubtotal = r2(parts.reduce((s, pt) => s + pt.qty * unitOf(pt), 0));
    const laborCost = r2(Math.max(0, (ticket.total_cost || 0) - partsSubtotal));
    const total = r2(laborCost + partsSubtotal - (inv.discount || 0) + (inv.tax || 0));
    const payments = db.prepare(`
      SELECT kind, amount, method, wallet_type, created_at FROM repair_payments
      WHERE ticket_id = ? ORDER BY created_at ASC
    `).all(ticketId);
    const paidTotal = r2(payments.reduce((s, pm) => s + (pm.kind === 'refund' ? -pm.amount : pm.amount), 0)
      + allocations.ticketAllocated(db, ticketId));
    const remaining = r2(Math.max(0, total - paidTotal));
    const same = r2(inv.subtotal_labor) === laborCost && r2(inv.subtotal_parts) === partsSubtotal
      && r2(inv.total) === total && r2(inv.paid_total) === paidTotal && r2(inv.remaining) === remaining;
    if (same) return false;
    db.prepare(`
      UPDATE repair_invoices
      SET subtotal_labor = ?, subtotal_parts = ?, total = ?, paid_total = ?, remaining = ?, payment_summary_json = ?
      WHERE id = ?
    `).run(laborCost, partsSubtotal, total, paidTotal, remaining,
      JSON.stringify(payments.map((pm) => ({
        kind: pm.kind, amount: pm.amount, method: pm.method, wallet_type: pm.wallet_type, created_at: pm.created_at,
      }))), inv.id);
    db.prepare("DELETE FROM repair_invoice_items WHERE invoice_id = ? AND type IN ('labor', 'part')").run(inv.id);
    const ins = db.prepare(`
      INSERT INTO repair_invoice_items (invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, (SELECT branch_id FROM sync_control WHERE id = 1), 1))
    `);
    const itemBranch = inv.branch_id == null ? null : inv.branch_id;
    if (laborCost > 0) ins.run(inv.id, 'labor', ticketId, 'أجرة الصيانة', 1, laborCost, laborCost, itemBranch);
    for (const pt of parts) {
      const up = unitOf(pt);
      ins.run(inv.id, 'part', pt.id, pt.part_name, pt.qty, up, r2(pt.qty * up), itemBranch);
    }
    return true;
  }

  /** عمولة الفني تمشي ورا التذكرة — db/repair-commission-resync.js */
  _resyncTicketCommission(ticketId, timing) {
    const db = this.conn;
    const ticket = db.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(ticketId);
    if (!ticket) return null;
    const due = ticket.status === 'delivered'
      || (timing === 'ready' && ticket.status === 'ready' && !ticket.cancel_pending);
    if (!due) return null;
    let emp = ticket.assigned_tech_id
      ? db.prepare('SELECT id, name, repair_commission_pct, repair_incentive_mode, repair_target_count FROM employees WHERE id = ?').get(ticket.assigned_tech_id)
      : null;
    if (!emp && ticket.assigned_tech_name) {
      emp = db.prepare(`
        SELECT id, name, repair_commission_pct, repair_incentive_mode, repair_target_count FROM employees
        WHERE COALESCE(branch_id, 0) = COALESCE(?, 0) AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'
      `).get(ticket.branch_id, ticket.assigned_tech_name);
    }
    if (!emp) return null;
    if ((emp.repair_incentive_mode === 'target' && (emp.repair_target_count || 0) > 0)
      || !(emp.repair_commission_pct > 0)) return null;
    this._syncRepairInvoice(ticketId);
    const inv = db.prepare('SELECT subtotal_labor, subtotal_parts, discount FROM repair_invoices WHERE ticket_id = ?').get(ticket.id);
    let laborBase = 0; let partsBase = 0;
    const invDiscount = inv ? (inv.discount || 0) : 0;
    if (inv) { laborBase = inv.subtotal_labor || 0; partsBase = inv.subtotal_parts || 0; } else {
      const fb = db.prepare(`
        SELECT rtp.qty, rtp.unit_price, rp.sell_price AS part_sell_price, rtp.unit_cost
        FROM repair_ticket_parts rtp JOIN repair_parts rp ON rtp.part_id = rp.id
        WHERE rtp.ticket_id = ? AND rtp.status IN ('consumed','deducted','reserved')
      `).all(ticket.id);
      partsBase = fb.reduce((s, pt) => {
        const up = pt.unit_price > 0 ? pt.unit_price : (pt.part_sell_price > 0 ? pt.part_sell_price : pt.unit_cost);
        return s + pt.qty * up;
      }, 0);
      laborBase = Math.max(0, (ticket.total_cost || 0) - partsBase);
    }
    const grossTotal = laborBase + partsBase;
    const dv = ticket.discount_value || 0;
    let base = laborBase;
    if (ticket.discount_type === 'percentage' && dv > 0) base = laborBase * (1 - Math.min(dv, 100) / 100);
    else if (ticket.discount_type === 'fixed' && dv > 0 && grossTotal > 0) {
      base = Math.max(0, laborBase - Math.min(dv, grossTotal) * (laborBase / grossTotal));
    }
    if (invDiscount > 0 && grossTotal > 0) {
      base = Math.max(0, base - Math.min(invDiscount, grossTotal) * (laborBase / grossTotal));
    }
    base = roundMoney(base, this._dp());
    const amount = this._dp() === 3
      ? Math.round(base * emp.repair_commission_pct * 10) / 1000
      : Math.round(base * emp.repair_commission_pct) / 100;
    const existing = db.prepare(`
      SELECT * FROM technician_commissions
      WHERE ticket_id = ? AND entry_type = 'commission' AND status != 'reversed' ORDER BY id LIMIT 1
    `).get(ticketId);
    if (!existing) {
      if (!(amount > 0)) return false;
      db.prepare(`
        INSERT INTO technician_commissions (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, note, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'commission', 'pending', ?, COALESCE(?, (SELECT branch_id FROM sync_control WHERE id = 1), 1))
      `).run(emp.id, emp.name, ticketId, ticket.ticket_no, ticket.total_cost || 0, base,
        emp.repair_commission_pct, amount, 'سُجّلت بعد التسليم (التكلفة/الفني اتحددوا بعده)',
        ticket.branch_id == null ? null : ticket.branch_id);
      return 'inserted';
    }
    if (existing.status !== 'pending' || existing.applied_salary_id) return false;
    if (existing.employee_id === emp.id && Math.abs((existing.commission_amount || 0) - amount) <= 0.005) return false;
    db.prepare(`
      UPDATE technician_commissions
      SET employee_id = ?, employee_name = ?, commission_pct = ?, commission_base = ?, commission_amount = ?,
          ticket_cost = ?, note = COALESCE(note,'') || ' | عُدِّلت بعد التسليم'
      WHERE id = ?
    `).run(emp.id, emp.name, emp.repair_commission_pct, base, amount, ticket.total_cost || 0, existing.id);
    return 'updated';
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🧾 الفواتير — db.js:37494 · 37698 · 37739
  // ═══════════════════════════════════════════════════════════════════
  invoiceNumber() {
    const counter = this.conn.prepare("SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'repair'").get(this._branch());
    if (!counter) throw new NotFoundError('repairs/invoice-number', 'عداد فواتير الصيانة غير موجود');
    const newNumber = counter.last_number + 1;
    const invoiceNumber = `${counter.prefix}${String(newNumber).padStart(counter.padding, '0')}`;
    return { success: true, invoiceNumber, type: 'repair', number: newNumber };
  }

  invoices(url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    let sql = `
      SELECT ri.*, rt.ticket_no, rt.customer_name, rt.customer_phone,
             COALESCE(u.display_name, ri.created_by) AS created_by_name
      FROM repair_invoices ri
      JOIN repair_tickets rt ON ri.ticket_id = rt.id AND rt.branch_id = ri.branch_id
      LEFT JOIN users u ON u.username = ri.created_by
      WHERE ${this._scope('ri', url)} AND 1=1
    `;
    const params = [];
    if (from) { sql += ' AND date(ri.created_at) >= date(?)'; params.push(from); }
    if (to) { sql += ' AND date(ri.created_at) <= date(?)'; params.push(to); }
    sql += ' ORDER BY ri.created_at DESC';
    return this.conn.prepare(sql).all(...params);
  }

  // ═══════════════════════════════════════════════════════════════════
  // ✍️ كتابة الصيانة — db.js:34635-39234
  // ═══════════════════════════════════════════════════════════════════

  /** صافي التذكرة بعد الخصم — `repairTicketNet` في الأصل (db.js:553). */
  _net(t) {
    const base = Number(t.total_cost != null ? t.total_cost : t.package_price) || 0;
    const dv = Number(t.discount_value) || 0;
    if (t.discount_type === 'percentage' && dv > 0) return Math.max(0, base * (1 - Math.min(dv, 100) / 100));
    if (t.discount_type === 'fixed' && dv > 0) return Math.max(0, base - dv);
    return Math.max(0, base);
  }

  _paidDirect(id) {
    const r = this.conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) AS t
      FROM repair_payments WHERE ticket_id = ?
    `).get(id);
    return Number((r && r.t) || 0);
  }

  _allocated(id) {
    try { return Number(allocations.ticketAllocated(this.conn, id)) || 0; } catch (_e) { return 0; }
  }

  _setting(key) {
    const row = this.conn.prepare(
      'SELECT value FROM settings WHERE branch_id IN (?, 0) AND key = ? ORDER BY branch_id DESC LIMIT 1'
    ).get(this._branch(), key);
    return row ? row.value : null;
  }

  /** المحفظة الافتراضية لنوعها في فرع الجهاز — أو null. */
  _wallet(type) {
    return this.conn.prepare(`
      SELECT * FROM payment_wallets
      WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1
    `).get(type) || null;
  }

  /** حركة خزنة — كل صفوف الصيانة تحمل `branch_id` الفرع الحالي. */
  _safeTx(row) {
    this.conn.prepare(`
      INSERT INTO safe_transactions
        (type, sub_type, amount, category, description, payment_method,
         wallet_type, wallet_id, reference_type, reference_id, created_by,
         affects_capital, affects_profit, branch_id)
      VALUES
        (@type, @sub_type, @amount, @category, @description, @payment_method,
         @wallet_type, @wallet_id, @reference_type, @reference_id, @created_by,
         @affects_capital, @affects_profit, @branch_id)
    `).run({
      sub_type: null, category: 'صيانة', description: '', payment_method: 'cash',
      wallet_type: 'cash', wallet_id: null, reference_type: 'repair_shift',
      reference_id: null, affects_capital: 0, affects_profit: 0,
      branch_id: this._branch(), ...row,
    });
  }

  /** كاش اليومية المتاح — نفس `repairShiftCashAvailable` (db.js:38000). */
  _shiftCash() {
    const c = this._shiftCashAvailable();
    return { ...c, wallet: this._wallet('cash') };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🎫 POST /repairs — db.js:34635
  // ═══════════════════════════════════════════════════════════════════
  create(p, actor) {
    const a = this._actor(actor);
    const customerName = reqStr(p.customer_name, 'اسم العميل مطلوب');
    const deviceCategory = reqStr(p.device_category, 'فئة الجهاز مطلوبة');
    const issueDescription = reqStr(p.issue_description, 'وصف المشكلة مطلوب');
    const packagePriceIn = repairMoney(p.package_price, 'package_price', 'سعر الصيانة');
    const depositIn = repairMoney(p.deposit_amount, 'deposit_amount', 'العربون') || 0;
    if (packagePriceIn != null && depositIn > packagePriceIn) {
      throw new ValidationError('repairs', 'deposit_amount', 'العربون أكبر من سعر الصيانة');
    }
    const ticketNo = generateRepairTicketNo(this.conn);

    // باركود الصيانة — عدّاد الفرع، والاحتياطي على مستوى الشركة (فهرس فريد عام).
    let barcode = null;
    const cfg = this.conn.prepare(
      "SELECT * FROM barcode_config WHERE branch_id = ? AND type = 'repair'"
    ).get(this._branch());
    if (cfg) {
      const next = (Number(cfg.last_number) || 0) + 1;
      barcode = `${cfg.prefix || 'RP'}${String(next).padStart(Number(cfg.numeric_length) || 6, '0')}`;
      this.conn.prepare(
        "UPDATE barcode_config SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'repair'"
      ).run(next, this._branch());
    } else {
      const max = this.conn.prepare(
        "SELECT MAX(CAST(SUBSTR(barcode, 3) AS INTEGER)) AS n FROM repair_tickets WHERE barcode LIKE 'RP%'"
      ).get();
      barcode = `RP${String((Number(max && max.n) || 0) + 1).padStart(6, '0')}`;
    }

    const clientId = p.client_id ? posInt(p.client_id, 'معرف العميل غير صحيح') : null;
    const customerPhone = p.customer_phone ? sanitizePhone(p.customer_phone) : null;
    const deviceBrand = p.device_brand ? sanitizeText(p.device_brand, 100) : null;
    const deviceModel = p.device_model ? sanitizeText(p.device_model, 100) : null;
    const imei = p.imei_or_serial ? sanitizeText(p.imei_or_serial, 100) : null;
    const accessories = p.accessories_received ? JSON.stringify(p.accessories_received) : null;
    const passcode = p.device_passcode ? sanitizeText(p.device_passcode, 50) : null;
    const packagePrice = packagePriceIn;
    const warrantyDays = warrantyDaysOf(p.warranty_days, 'أيام الضمان غير صحيحة');

    let warrantyParent = null;
    if (p.warranty_parent_id) {
      warrantyParent = this.conn.prepare(
        'SELECT id, ticket_no, status FROM repair_tickets WHERE id = ? AND COALESCE(is_adjustment,0) = 0'
      ).get(posInt(p.warranty_parent_id, 'تذكرة الضمان غير صحيحة'));
      if (!warrantyParent || warrantyParent.status !== 'delivered') {
        throw new ValidationError('repairs', 'warranty_parent_id', 'تذكرة الضمان الأصلية مش موجودة أو لسه ماتسلّمتش');
      }
    }
    const techName = p.assigned_tech_name ? sanitizeText(p.assigned_tech_name, 100) : null;
    const techId = techName
      ? (this.conn.prepare(
        `SELECT id FROM employees WHERE ${this._own('')} AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'`
      ).get(techName) || {}).id || null
      : null;
    const receivedBy = p.received_by ? sanitizeText(p.received_by, 100) : null;

    if (imei) {
      const dup = this.conn.prepare(`
        SELECT ticket_no FROM repair_tickets
        WHERE imei_or_serial = ? AND status NOT IN ('delivered','cancelled','canceled','refunded')
        ORDER BY id DESC LIMIT 1
      `).get(imei);
      if (dup) {
        throw new ConflictError('repairs',
          `فيه تذكرة صيانة مفتوحة بالفعل لنفس الجهاز (${dup.ticket_no}). اقفلها أو سلّمها قبل فتح تذكرة جديدة لنفس الجهاز.`);
      }
    }

    const deposit = depositIn;
    const validWallets = ['cash', 'mobile_wallet', 'bank'];
    let depositType = 'cash';
    let depositWalletId = null;
    if (p.deposit_wallet_type) {
      depositType = sanitizeEnum(p.deposit_wallet_type, validWallets, 'cash');
    } else if (p.deposit_wallet_id) {
      depositWalletId = parseInt(p.deposit_wallet_id, 10);
      const w = this.conn.prepare(`SELECT type FROM payment_wallets WHERE ${this._own('')} AND id = ?`).get(depositWalletId);
      if (w) depositType = sanitizeEnum(w.type, validWallets, 'cash');
    }
    if (!depositWalletId) {
      const w = this._wallet(depositType);
      if (w) depositWalletId = w.id;
    }

    const ledgerDefer = (clientId && p.ledger_defer) ? 1 : 0;
    const expectedCost = repairMoney(p.expected_cost, 'expected_cost', 'التكلفة المتوقعة');
    const intakeNotes = p.notes ? sanitizeNotes(p.notes) : null;
    const attachments = sanitizeTicketAttachments(p.attachments);
    const publicToken = repairPublicToken();

    const out = this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO repair_tickets (
          ticket_no, barcode, scan_code, public_token, client_id, customer_name, customer_phone,
          device_category, device_brand, device_model, imei_or_serial,
          issue_description, accessories_received, device_passcode,
          status, package_price, total_cost, warranty_days, assigned_tech_name, assigned_tech_id,
          received_by, ledger_defer, expected_cost, notes, attachments, created_by, branch_id
        ) VALUES (
          @ticket_no, @barcode, @scan_code, @public_token, @client_id, @customer_name, @customer_phone,
          @device_category, @device_brand, @device_model, @imei_or_serial,
          @issue_description, @accessories_received, @device_passcode,
          'received', @package_price, @total_cost, @warranty_days, @assigned_tech_name, @assigned_tech_id,
          @received_by, @ledger_defer, @expected_cost, @notes, @attachments, @created_by, @branch_id
        )
      `).run({
        ticket_no: ticketNo,
        barcode,
        scan_code: repairScanCode(ticketNo),
        public_token: publicToken,
        client_id: clientId,
        customer_name: sanitizeName(customerName),
        customer_phone: customerPhone,
        device_category: sanitizeText(deviceCategory, 100),
        device_brand: deviceBrand,
        device_model: deviceModel,
        imei_or_serial: imei,
        issue_description: sanitizeNotes(issueDescription),
        accessories_received: accessories,
        device_passcode: passcode,
        package_price: packagePrice,
        total_cost: packagePrice || 0,
        warranty_days: warrantyDays,
        assigned_tech_name: techName,
        assigned_tech_id: techId,
        received_by: receivedBy,
        ledger_defer: ledgerDefer,
        expected_cost: expectedCost,
        notes: intakeNotes,
        attachments,
        created_by: a.username,
        branch_id: this._branch(),
      });
      const id = Number(info.lastInsertRowid);

      if (warrantyParent) {
        this.conn.prepare('UPDATE repair_tickets SET warranty_parent_id = ? WHERE id = ?').run(warrantyParent.id, id);
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'warranty_claim', ?, ?, ?)")
          .run(id, `🛡️ استلام في الضمان — التذكرة الأصلية #${warrantyParent.ticket_no}`, a.username, this._branch());
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'warranty_return', ?, ?, ?)")
          .run(warrantyParent.id, `🛡️ الجهاز رجع في الضمان — تذكرة #${ticketNo}`, a.username, this._branch());
      }
      this.conn.prepare('INSERT INTO repair_status_history (ticket_id, from_status, to_status, created_by, branch_id) VALUES (?, NULL, ?, ?, ?)')
        .run(id, 'received', a.username, this._branch());
      this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, from_status, to_status, created_by, branch_id) VALUES (?, 'received', NULL, 'received', ?, ?)")
        .run(id, a.username, this._branch());

      if (deposit > 0) {
        this.conn.prepare(`
          INSERT INTO repair_payments (ticket_id, kind, amount, method, wallet_type, wallet_id, note, created_by, branch_id)
          VALUES (?, 'deposit', ?, ?, ?, ?, 'عربون عند الاستلام', ?, ?)
        `).run(id, deposit, 'cash', depositType, depositWalletId, a.username, this._branch());
      }
      return { id };
    });

    this._audit('REPAIR_TICKET_CREATED', { ticket_id: out.id, ticket_no: ticketNo, barcode }, a.userId);
    return {
      ok: true, id: out.id, ticket_no: ticketNo, barcode,
      scan_code: repairScanCode(ticketNo), public_token: publicToken,
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 📦 POST /repairs-batch — db.js:34851 · كل الأجهزة أو لا شيء
  // ═══════════════════════════════════════════════════════════════════
  createBatch(p, actor) {
    const a = this._actor(actor);
    const customerName = reqStr(p.customer_name, 'اسم العميل مطلوب');
    const devices = Array.isArray(p.devices) ? p.devices : [];
    if (devices.length < 2) throw new ValidationError('repairs', 'devices', 'الاستلام الجماعي محتاج جهازين على الأقل — الجهاز الواحد بيتسجل عادي');
    if (devices.length > 20) throw new ValidationError('repairs', 'devices', 'الحد الأقصى 20 جهاز في الاستلام الواحد');

    const clientId = p.client_id ? posInt(p.client_id, 'معرف العميل غير صحيح') : null;
    const customerPhone = p.customer_phone ? sanitizePhone(p.customer_phone) : null;
    if (clientId) {
      const clientRow = this.conn.prepare('SELECT branch_id FROM clients WHERE id = ?').get(clientId);
      if (clientRow && Number(clientRow.branch_id) !== this._branch()) {
        throw new ValidationError('repairs', 'client_id', 'معرف العميل غير صحيح');
      }
    }
    const ledgerDefer = (clientId && p.ledger_defer) ? 1 : 0;
    const deposit = repairMoney(p.deposit_amount, 'deposit_amount', 'العربون') || 0;
    const batchTotal = devices.reduce((sum, d) => sum + (repairMoney(d.package_price, 'package_price', 'سعر الصيانة') || 0), 0);
    if (deposit > batchTotal && batchTotal > 0) {
      throw new ValidationError('repairs', 'deposit_amount', 'العربون أكبر من إجمالي أسعار الصيانة');
    }
    let depositType = 'cash';
    let depositWalletId = null;
    if (p.deposit_wallet_id) {
      depositWalletId = parseInt(p.deposit_wallet_id, 10);
      const w = this.conn.prepare(`SELECT type FROM payment_wallets WHERE ${this._own('')} AND id = ?`).get(depositWalletId);
      if (w) depositType = sanitizeEnum(w.type, ['cash', 'mobile_wallet', 'bank'], 'cash');
      else depositWalletId = null;
    }

    const seen = new Set();
    const parents = [];
    const days = [];
    devices.forEach((d, i) => {
      if (!d.device_category || !String(d.device_category).trim()) {
        throw new ValidationError('repairs', 'devices', `فئة الجهاز مطلوبة (الجهاز رقم ${i + 1})`);
      }
      parents[i] = null;
      if (d.warranty_parent_id) {
        const wp = this.conn.prepare(
          `SELECT id, ticket_no, status FROM repair_tickets WHERE ${this._own('')} AND id = ? AND COALESCE(is_adjustment,0) = 0`)
          .get(posInt(d.warranty_parent_id, `تذكرة الضمان غير صحيحة (الجهاز رقم ${i + 1})`));
        if (!wp || wp.status !== 'delivered') {
          throw new ValidationError('repairs', 'devices', `تذكرة الضمان الأصلية مش موجودة أو لسه ماتسلّمتش (الجهاز رقم ${i + 1})`);
        }
        parents[i] = wp;
      }
      if (!d.issue_description || !String(d.issue_description).trim()) {
        throw new ValidationError('repairs', 'devices', `وصف المشكلة مطلوب (الجهاز رقم ${i + 1})`);
      }
      days[i] = warrantyDaysOf(d.warranty_days, `أيام الضمان غير صحيحة (الجهاز رقم ${i + 1})`);
      const imei = d.imei_or_serial ? String(d.imei_or_serial).trim() : '';
      if (imei) {
        if (seen.has(imei)) throw new ConflictError('repairs', `نفس السيريال (${imei}) متكرر في أكتر من جهاز في الدفعة`);
        seen.add(imei);
        const dup = this.conn.prepare(`
          SELECT ticket_no FROM repair_tickets
          WHERE ${this._own('')} AND imei_or_serial = ? AND status NOT IN ('delivered','cancelled','canceled','refunded')
          ORDER BY id DESC LIMIT 1
        `).get(imei);
        if (dup) throw new ConflictError('repairs', `فيه تذكرة صيانة مفتوحة بالفعل للجهاز بالسيريال ${imei} (${dup.ticket_no}). اقفلها الأول.`);
      }
    });

    const out = this._tx(() => {
      const prefix = repairTicketPrefix('R', undefined, this.conn);
      const maxTicket = this.conn.prepare(
        `SELECT ticket_no FROM repair_tickets WHERE ${this._own('')} AND ticket_no LIKE ? ORDER BY ticket_no DESC LIMIT 1`
      ).get(`${prefix}%`);
      let next = 1;
      if (maxTicket) {
        const n = parseInt(maxTicket.ticket_no.slice(prefix.length), 10);
        if (!Number.isNaN(n)) next = n + 1;
      }
      const ticketNos = devices.map((_, i) => prefix + String(next + i).padStart(6, '0'));
      const groupNo = ticketNos[0];

      const barcodes = [];
      const cfg = this.conn.prepare("SELECT * FROM barcode_config WHERE branch_id = ? AND type = 'repair'").get(this._branch());
      if (cfg) {
        const start = (Number(cfg.last_number) || 0) + 1;
        for (let i = 0; i < devices.length; i++) {
          barcodes.push(`${cfg.prefix || 'RP'}${String(start + i).padStart(Number(cfg.numeric_length) || 6, '0')}`);
        }
        this.conn.prepare("UPDATE barcode_config SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = 'repair'")
          .run(start + devices.length - 1, this._branch());
      }

      const created = [];
      devices.forEach((d, i) => {
        const techName = d.assigned_tech_name ? sanitizeText(String(d.assigned_tech_name), 100) : null;
        const techId = techName
          ? (this.conn.prepare(
            `SELECT id FROM employees WHERE ${this._own('')} AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'`
          ).get(techName) || {}).id || null
          : null;
        const packagePrice = repairMoney(d.package_price, 'package_price', 'سعر الصيانة');
        const token = repairPublicToken();
        const info = this.conn.prepare(`
          INSERT INTO repair_tickets (
            ticket_no, barcode, scan_code, public_token, group_no, client_id, customer_name, customer_phone,
            device_category, device_brand, device_model, imei_or_serial,
            issue_description, accessories_received, device_passcode,
            status, package_price, total_cost, warranty_days, assigned_tech_name, assigned_tech_id,
            received_by, ledger_defer, expected_cost, notes, created_by, branch_id
          ) VALUES (
            @ticket_no, @barcode, @scan_code, @public_token, @group_no, @client_id, @customer_name, @customer_phone,
            @device_category, @device_brand, @device_model, @imei_or_serial,
            @issue_description, @accessories_received, @device_passcode,
            'received', @package_price, @total_cost, @warranty_days, @assigned_tech_name, @assigned_tech_id,
            @received_by, @ledger_defer, @expected_cost, @notes, @created_by, @branch_id
          )
        `).run({
          ticket_no: ticketNos[i], barcode: barcodes[i] || null, scan_code: repairScanCode(ticketNos[i]),
          public_token: token, group_no: groupNo, client_id: clientId,
          customer_name: sanitizeName(customerName), customer_phone: customerPhone,
          device_category: sanitizeText(String(d.device_category), 100),
          device_brand: d.device_brand ? sanitizeText(String(d.device_brand), 100) : null,
          device_model: d.device_model ? sanitizeText(String(d.device_model), 100) : null,
          imei_or_serial: d.imei_or_serial ? sanitizeText(String(d.imei_or_serial), 100) : null,
          issue_description: sanitizeNotes(String(d.issue_description)),
          accessories_received: d.accessories_received ? JSON.stringify(d.accessories_received) : null,
          device_passcode: d.device_passcode ? sanitizeText(String(d.device_passcode), 50) : null,
          package_price: packagePrice, total_cost: packagePrice || 0, warranty_days: days[i],
          assigned_tech_name: techName, assigned_tech_id: techId,
          received_by: d.received_by ? sanitizeText(String(d.received_by), 100) : null,
          ledger_defer: ledgerDefer,
          expected_cost: repairMoney(d.expected_cost, 'expected_cost', 'التكلفة المتوقعة'),
          notes: d.notes ? sanitizeNotes(String(d.notes)) : null,
          created_by: a.username, branch_id: this._branch(),
        });
        const tid = Number(info.lastInsertRowid);
        this.conn.prepare('INSERT INTO repair_status_history (ticket_id, from_status, to_status, created_by, branch_id) VALUES (?, NULL, ?, ?, ?)')
          .run(tid, 'received', a.username, this._branch());
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, from_status, to_status, note, created_by, branch_id) VALUES (?, 'received', NULL, 'received', ?, ?, ?)")
          .run(tid, `استلام ضمن مجموعة ${groupNo} (${devices.length} أجهزة)`, a.username, this._branch());
        const wp = parents[i];
        if (wp) {
          this.conn.prepare('UPDATE repair_tickets SET warranty_parent_id = ? WHERE id = ?').run(wp.id, tid);
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'warranty_claim', ?, ?, ?)")
            .run(tid, `🛡️ استلام في الضمان — التذكرة الأصلية #${wp.ticket_no}`, a.username, this._branch());
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'warranty_return', ?, ?, ?)")
            .run(wp.id, `🛡️ الجهاز رجع في الضمان — تذكرة #${ticketNos[i]}`, a.username, this._branch());
        }
        created.push({ id: tid, ticket_no: ticketNos[i], barcode: barcodes[i] || null, scan_code: repairScanCode(ticketNos[i]), public_token: token });
      });

      if (deposit > 0) {
        this.conn.prepare(`
          INSERT INTO repair_payments (ticket_id, kind, amount, method, wallet_type, wallet_id, note, created_by, branch_id)
          VALUES (?, 'deposit', ?, ?, ?, ?, ?, ?, ?)
        `).run(created[0].id, deposit, 'cash', depositType, depositWalletId, `عربون مجموعة ${groupNo}`, a.username, this._branch());
      }
      return { groupNo, created };
    });

    this._audit('REPAIR_BATCH_CREATED',
      { group_no: out.groupNo, count: out.created.length, ticket_ids: out.created.map((t) => t.id) }, a.userId);
    return { ok: true, group_no: out.groupNo, tickets: out.created };
  }

  // ═══════════════════════════════════════════════════════════════════
  // PUT /repairs/:id — db.js:35619
  // ═══════════════════════════════════════════════════════════════════
  update(id, p, actor) {
    const a = this._actor(actor);
    const ticket = this._ticket(id);
    const keys = Object.keys(p || {});
    const onlyResult = keys.length > 0 && keys.every((k) => k === 'repair_result' || k === 'repair_result_reason');

    if (!onlyResult) {
      const lock = checkRepairTicketLock(this.conn, ticket, a);
      if (lock) throw new ForbiddenError('repairs', lock);
    }
    const TERMINAL = ['delivered', 'refunded', 'cancelled', 'canceled'];
    if (TERMINAL.includes(ticket.status) && a.role !== 'admin' && !onlyResult) {
      throw new ConflictError('repairs', 'لا يمكن تعديل تذكرة في حالة نهائية (مُسلَّمة/مُرتجعة/ملغية). راجع المدير لو محتاج تعديل.');
    }

    const sets = [];
    const args = {};
    let linkedClient = null;

    if (p.client_id !== undefined) {
      const newId = p.client_id ? posInt(p.client_id, 'معرف العميل غير صحيح') : null;
      const cur = ticket.client_id ? Number(ticket.client_id) : null;
      if (newId !== cur) {
        if (cur) throw new ConflictError('repairs', 'التذكرة مربوطة بعميل مسجّل بالفعل — مينفعش تتنقل لعميل تاني أو تتشال من هنا');
        const c = this.conn.prepare(`SELECT id, name, is_active FROM clients WHERE ${this._own('')} AND id = ?`).get(newId);
        if (!c) throw new NotFoundError('repairs', 'العميل غير موجود');
        if (Number(c.is_active) !== 1) throw new ValidationError('repairs', 'client_id', 'العميل ده موقوف — فعّله من صفحة العملاء الأول');
        sets.push('client_id = @client_id');
        args.client_id = newId;
        linkedClient = c;
        if (ticket.status !== 'delivered') {
          sets.push('ledger_defer = @ledger_defer');
          args.ledger_defer = (p.ledger_defer === 0 || p.ledger_defer === false || p.ledger_defer === '0') ? 0 : 1;
        }
      }
    }
    if (p.customer_name !== undefined) {
      sets.push('customer_name = @customer_name');
      args.customer_name = sanitizeName(reqStr(p.customer_name, 'اسم العميل مطلوب'));
    }
    if (p.customer_phone !== undefined) {
      sets.push('customer_phone = @customer_phone');
      args.customer_phone = p.customer_phone ? sanitizePhone(p.customer_phone) : null;
    }
    if (p.repair_result !== undefined) {
      const rr = String(p.repair_result || '').trim();
      if (rr && !['repaired', 'not_repaired', 'refused'].includes(rr)) {
        throw new ValidationError('repairs', 'repair_result', 'نتيجة صيانة غير معروفة');
      }
      sets.push('repair_result = @repair_result');
      args.repair_result = rr || null;
    }
    if (p.repair_result_reason !== undefined) {
      sets.push('repair_result_reason = @repair_result_reason');
      args.repair_result_reason = p.repair_result_reason ? sanitizeNotes(p.repair_result_reason) : null;
    }
    if (p.device_category !== undefined) {
      sets.push('device_category = @device_category');
      args.device_category = sanitizeText(reqStr(p.device_category, 'فئة الجهاز مطلوبة'), 100);
    }
    if (p.device_brand !== undefined) {
      sets.push('device_brand = @device_brand');
      args.device_brand = p.device_brand ? sanitizeText(p.device_brand, 100) : null;
    }
    if (p.device_model !== undefined) {
      sets.push('device_model = @device_model');
      args.device_model = p.device_model ? sanitizeText(p.device_model, 100) : null;
    }
    if (p.imei_or_serial !== undefined) {
      sets.push('imei_or_serial = @imei_or_serial');
      args.imei_or_serial = p.imei_or_serial ? sanitizeText(p.imei_or_serial, 100) : null;
    }
    if (p.issue_description !== undefined) {
      sets.push('issue_description = @issue_description');
      args.issue_description = sanitizeNotes(reqStr(p.issue_description, 'وصف المشكلة مطلوب'));
    }
    if (p.accessories_received !== undefined) {
      sets.push('accessories_received = @accessories_received');
      args.accessories_received = p.accessories_received ? JSON.stringify(p.accessories_received) : null;
    }
    if (p.device_passcode !== undefined) {
      sets.push('device_passcode = @device_passcode');
      args.device_passcode = p.device_passcode ? sanitizeText(p.device_passcode, 50) : null;
    }
    if (p.package_price !== undefined) {
      const price = repairMoney(p.package_price, 'package_price', 'سعر الصيانة');
      const collected = Number(this.conn.prepare(
        'SELECT COALESCE(SUM(amount),0) AS s FROM repair_payments WHERE ticket_id = ?'
      ).get(ticket.id).s) || 0;
      if (price < collected) {
        throw new ConflictError('repairs',
          'لا يمكن خفض سعر الصيانة عن المبلغ المحصّل بالفعل');
      }
      sets.push('package_price = @package_price', 'total_cost = @package_price');
      args.package_price = price;
    }
    if (p.warranty_days !== undefined) {
      sets.push('warranty_days = @warranty_days');
      args.warranty_days = warrantyDaysOf(p.warranty_days, 'أيام الضمان غير صحيحة');
    }
    if (p.assigned_tech_name !== undefined) {
      const name = p.assigned_tech_name ? sanitizeText(p.assigned_tech_name, 100) : null;
      sets.push('assigned_tech_name = @assigned_tech_name');
      args.assigned_tech_name = name;
      args.assigned_tech_id = name
        ? (this.conn.prepare(
          `SELECT id FROM employees WHERE ${this._own('')} AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'`
        ).get(name) || {}).id || null
        : null;
      sets.push('assigned_tech_id = @assigned_tech_id');
    }
    if (p.tech_bonus_type !== undefined) {
      sets.push('tech_bonus_type = @tech_bonus_type');
      args.tech_bonus_type = p.tech_bonus_type ? sanitizeText(p.tech_bonus_type, 50) : null;
    }
    if (p.tech_bonus_value !== undefined) {
      sets.push('tech_bonus_value = @tech_bonus_value');
      args.tech_bonus_value = p.tech_bonus_value != null ? num(p.tech_bonus_value, 0) : null;
    }
    if (p.notes !== undefined) {
      sets.push('notes = @notes');
      args.notes = p.notes ? sanitizeNotes(p.notes) : null;
    }

    if (!sets.length) return { ok: true };
    sets.push("updated_at = datetime('now','localtime')", 'updated_by = @updated_by');
    args.updated_by = a.username;
    args.id = Number(ticket.id);

    this._tx(() => {
      this.conn.prepare(`UPDATE repair_tickets SET ${sets.join(', ')} WHERE id = @id`).run(args);
      if (linkedClient) {
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'client_linked', ?, ?, ?)")
          .run(ticket.id, `اتربطت بالعميل المسجّل: ${linkedClient.name} (#${linkedClient.id})`, a.username, this._branch());
      }
      if (p.repair_result_reason !== undefined) {
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'repair_result_reason', ?, ?, ?)")
          .run(ticket.id, `سبب النتيجة: ${args.repair_result_reason || '—'}`, a.username, this._branch());
      }
    });
    this._audit('REPAIR_TICKET_UPDATED', { ticket_id: Number(ticket.id) }, a.userId);

    if (p.repair_result !== undefined || p.repair_result_reason !== undefined) {
      const saved = this.conn.prepare('SELECT repair_result, repair_result_reason FROM repair_tickets WHERE id = ?').get(ticket.id);
      return { ok: true, repair_result: saved.repair_result, repair_result_reason: saved.repair_result_reason };
    }
    return { ok: true };
  }

  // PUT /repairs/:id/warranty — repairs.js warranty-days edit. Dedicated
  // route so delivered tickets (terminal for generic update) can be edited.
  setWarranty(id, p, actor) {
    const a = this._actor(actor);
    const ticket = this._ticket(id);
    if (Number(ticket.branch_id || 1) !== Number(a.branchId || this._branch())
        && Number(a.branchId || 0) !== 0) {
      throw new NotFoundError('repairs', 'التذكرة غير موجودة');
    }
    if (!p || p.warranty_days === undefined) {
      throw new ValidationError('repairs', 'warranty_days', 'أيام الضمان غير صحيحة');
    }
    const days = warrantyDaysOf(p.warranty_days, 'أيام الضمان غير صحيحة');
    this._tx(() => {
      this.conn.prepare("UPDATE repair_tickets SET warranty_days = ?, updated_at = datetime('now','localtime'), updated_by = ? WHERE id = ?")
        .run(days, a.username, ticket.id);
      this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'warranty_updated', ?, ?, ?)")
        .run(ticket.id, days ? `الضمان بقى ${days} يوم` : 'اتلغى ضمان التذكرة', a.username, ticket.branch_id || this._branch());
    });
    this._audit('REPAIR_WARRANTY_UPDATED', { ticket_id: Number(ticket.id), warranty_days: days }, a.userId);
    return { ok: true, warranty_days: days };
  }

  // ═══════════════════════════════════════════════════════════════════
  // DELETE /repairs/:id — db.js:36650 (أدمن فقط)
  // ═══════════════════════════════════════════════════════════════════
  remove(id, actor, url) {
    const a = this._actor(actor);
    if (a.role !== 'admin') throw new ForbiddenError('repairs', 'حذف التذاكر متاح للأدمن فقط');
    const ticket = this._ticket(id);
    const lock = checkRepairTicketLock(this.conn, ticket, a);
    if (lock) throw new ForbiddenError('repairs', lock);

    const cascade = url && String(url.searchParams.get('cascade')) === '1';
    const adjustments = this.conn.prepare('SELECT id, ticket_no FROM repair_tickets WHERE original_repair_id = ?').all(ticket.id);
    if (adjustments.length && !cascade) {
      throw new ValidationError('repairs', 'id',
        `لا يمكن حذف التذكرة - يوجد ${adjustments.length} تذكرة تعديل مرتبطة (${adjustments.map((x) => x.ticket_no).join(', ')}). يجب حذفها أولاً.`);
    }

    const deleteOne = (t) => {
      const tid = Number(t.id);
      // ١. عكس المدفوعات التي رُحّلت للخزنة في تقفيل يومي (وما لم يُرحّل لا شيء له).
      for (const pay of this.conn.prepare('SELECT * FROM repair_payments WHERE ticket_id = ?').all(tid)) {
        const amt = Number(pay.amount) || 0;
        if (amt <= 0 || !pay.wallet_type) continue;
        if (!isRepairPeriodClosed(this.conn, pay.created_at)) continue;
        const wt = pay.wallet_type;
        const pm = wt === 'cash' ? 'cash' : (wt === 'mobile_wallet' ? 'card' : 'transfer');
        const isRefund = pay.kind === 'refund';
        this._safeTx({
          type: isRefund ? 'deposit' : 'withdrawal',
          amount: amt,
          category: 'صيانة',
          description: `${isRefund ? 'عكس استرداد' : 'استرجاع دفعة'} - حذف تذكرة #${t.ticket_no}`,
          payment_method: pm,
          wallet_type: wt,
          wallet_id: (this._wallet(wt) || {}).id || null,
          reference_type: 'repair_delete',
          reference_id: tid,
          created_by: a.username,
        });
      }
      // ٢. القطع المستهلكة ترجع للمخزون، والمحجوزة تُفك.
      const consumed = this.conn.prepare(`
        SELECT rtp.*, rp.name AS part_name FROM repair_ticket_parts rtp
        JOIN repair_parts rp ON rp.id = rtp.part_id
        WHERE rtp.ticket_id = ? AND rtp.status IN ('consumed','deducted')
      `).all(tid);
      for (const cp of consumed) {
        this.conn.prepare('UPDATE repair_parts SET qty = qty + ? WHERE id = ?').run(cp.qty, cp.part_id);
        this.conn.prepare("INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id) VALUES (?, ?, 'restore', ?, ?, ?, ?)")
          .run(cp.part_id, tid, cp.qty, cp.unit_cost, `إعادة للمخزون - حذف تذكرة #${t.ticket_no}`, this._branch());
      }
      const reserved = this.conn.prepare("SELECT * FROM repair_ticket_parts WHERE ticket_id = ? AND status = 'reserved'").all(tid);
      for (const rp of reserved) {
        this.conn.prepare("UPDATE repair_ticket_parts SET status = 'released' WHERE id = ?").run(rp.id);
      }
      // ٣. العمولات: المعلّقة تُحذف، والمصروفة تُعكس بقيد سالب.
      for (const tc of this.conn.prepare(`SELECT * FROM technician_commissions WHERE ${this._own('')} AND ticket_id = ?`).all(tid)) {
        if (tc.entry_type === 'commission' && tc.status === 'pending') {
          this.conn.prepare('DELETE FROM technician_commissions WHERE id = ?').run(tc.id);
        } else if (tc.entry_type === 'commission' && tc.status === 'paid') {
          this.conn.prepare(`
            INSERT INTO technician_commissions (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, note, branch_id)
            VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 'reversal', 'pending', ?, ?)
          `).run(tc.employee_id, tc.employee_name, tc.ticket_no,
            -(tc.ticket_cost || 0), -(tc.commission_base || 0), tc.commission_pct, -(tc.commission_amount || 0),
            `عكس عمولة مدفوعة - حذف تذكرة ${tc.ticket_no || '#' + tid}`, this._branch());
          this.conn.prepare("UPDATE technician_commissions SET status = 'reversed' WHERE id = ?").run(tc.id);
        }
      }
      // ٤. حذف الأبناء ثم التذكرة (لا نعتمد على ترتيب CASCADE وحده).
      const invoices = this.conn.prepare('SELECT id FROM repair_invoices WHERE ticket_id = ?').all(tid);
      for (const inv of invoices) {
        this.conn.prepare('DELETE FROM repair_invoice_items WHERE invoice_id = ?').run(inv.id);
      }
      this.conn.prepare('DELETE FROM repair_invoices WHERE ticket_id = ?').run(tid);
      this.conn.prepare('DELETE FROM repair_payments WHERE ticket_id = ?').run(tid);
      this.conn.prepare('DELETE FROM repair_status_history WHERE ticket_id = ?').run(tid);
      this.conn.prepare('DELETE FROM repair_events WHERE ticket_id = ?').run(tid);
      this.conn.prepare('UPDATE repair_parts_movements SET ticket_id = NULL WHERE ticket_id = ?').run(tid);
      this.conn.prepare('DELETE FROM repair_ticket_parts WHERE ticket_id = ?').run(tid);
      this.conn.prepare('DELETE FROM repair_tickets WHERE id = ?').run(tid);
    };

    const count = this._tx(() => {
      if (cascade) {
        for (const adj of adjustments) {
          const row = this.conn.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(adj.id);
          if (row) deleteOne(row);
        }
      }
      deleteOne(ticket);
      return cascade ? adjustments.length : 0;
    });

    this._audit('REPAIR_TICKET_DELETED', { ticket_id: Number(ticket.id), ticket_no: ticket.ticket_no }, a.userId);
    return { ok: true, deleted_id: Number(ticket.id), ticket_no: ticket.ticket_no, cascade_deleted: count };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 💵 POST /repairs/:id/payments — db.js:37141
  // ═══════════════════════════════════════════════════════════════════
  _resolvePayment(p) {
    const isDeferred = p.is_deferred === true || p.method === 'deferred';
    if (isDeferred) {
      throw new ValidationError('repairs', 'method',
        'الدفع الآجل من قسم الدفع اتقفل — سلّم الجهاز والمتبقي هيتسجّل على حساب العميل (تسليم آجل)');
    }
    const method = sanitizeEnum(p.method, ['cash', 'mobile_wallet', 'bank', 'card', 'transfer'], 'cash');
    const note = p.note ? sanitizeNotes(p.note) : null;
    const map = { cash: 'cash', mobile_wallet: 'mobile_wallet', card: 'mobile_wallet', bank: 'bank', transfer: 'bank' };
    const walletType = map[method] || 'cash';
    let walletId = p.wallet_id ? posInt(p.wallet_id, 'معرف المحفظة غير صحيح') : null;
    if (walletId) {
      const w = this.conn.prepare(`SELECT * FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`).get(walletId);
      if (!w) throw new NotFoundError('repairs', 'wallet', 'المحفظة غير موجودة أو معطلة');
      if (w.type !== walletType) throw new ValidationError('repairs', 'wallet_id', 'نوع المحفظة لا يتطابق مع طريقة الدفع');
    } else {
      const w = this._wallet(walletType);
      if (w) walletId = w.id;
    }
    return { method, note, walletType, walletId };
  }

  _writePayment(ticket, amount, pm, a) {
    const direct = this._paidDirect(ticket.id);
    const alloc = this._allocated(ticket.id);
    const paidBefore = direct + alloc;
    const totalCost = Number(ticket.total_cost) || 0;
    const remainingBefore = Math.max(0, totalCost - paidBefore);
    const dp = this._dp();

    let kind = 'partial';
    if (totalCost > 0 && (remainingBefore - amount) <= this._eps()) kind = 'final';
    else if (paidBefore === 0) kind = 'deposit';

    const info = this.conn.prepare(`
      INSERT INTO repair_payments (ticket_id, kind, amount, method, wallet_type, wallet_id, note, created_by, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(ticket.id, kind, amount, pm.method, pm.walletType, pm.walletId, pm.note, a.username, this._branch());

    const labels = { cash: 'كاش', mobile_wallet: 'محفظة إلكترونية', card: 'محفظة إلكترونية', bank: 'تحويل بنكي', transfer: 'تحويل بنكي' };
    this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'payment', ?, ?, ?)")
      .run(ticket.id, `دفع ${roundMoney(amount, dp).toFixed(dp)} ج.م - ${labels[pm.method] || 'كاش'}${pm.note ? ' - ' + pm.note : ''}`, a.username, this._branch());

    const newPaid = paidBefore + amount;
    let loyaltyEarned = 0;
    if (ticket.client_id) {
      const netTicket = this._net({ ...ticket, total_cost: totalCost });
      const already = loyalty.accruedAmountForRef(this.conn, 'repair_ticket', ticket.id);
      loyaltyEarned = loyalty.accrueOnSale(this.conn, {
        clientId: ticket.client_id, category: 'repair_part', netTotal: netTicket,
        paidNow: Math.max(0, newPaid - already), refType: 'repair_ticket', refId: ticket.id,
        userId: a.userId, username: a.username,
        note: `نقاط تذكرة صيانة ${ticket.ticket_no || ticket.id}`,
      }) || 0;
    }
    return {
      paymentId: Number(info.lastInsertRowid), kind, total_paid: newPaid,
      remaining: Math.max(0, totalCost - newPaid),
      total_cost: totalCost, loyaltyEarned,
    };
  }

  addPayment(id, p, actor) {
    const a = this._actor(actor);
    const ticket = this._ticket(id);
    const lock = checkRepairTicketLock(this.conn, ticket, a);
    if (lock) throw new ConflictError('repairs', lock);
    if (['cancelled', 'refunded'].includes(ticket.status)) {
      throw new ConflictError('repairs', 'التذكرة ملغية — مينفعش تستلم عليها');
    }

    const amount = num(p.amount, 0);
    if (!(amount > 0)) throw new ValidationError('repairs', 'amount', 'المبلغ يجب أن يكون أكبر من صفر');

    const totalCost = Number(ticket.total_cost) || 0;
    if (totalCost > 0) {
      const remaining = Math.max(0, totalCost - this._paidDirect(ticket.id) - this._allocated(ticket.id));
      if (amount > remaining + 0.01) {
        throw new ValidationError('repairs', 'amount',
          `المبلغ (${amount.toFixed(this._dp())}) أكبر من المتبقي (${remaining.toFixed(this._dp())})`);
      }
    }
    const pm = this._resolvePayment(p);
    const r = this._tx(() => this._writePayment(ticket, amount, pm, a));
    this._audit('REPAIR_PAYMENT_ADDED', { ticket_id: Number(ticket.id), payment_id: r.paymentId, method: pm.method, amount }, a.userId);
    // أسماء الحقول كما يقرأها ريندررهم (db.js:37194) — لا نسخة ثانية.
    return {
      ok: true,
      payment_id: r.paymentId,
      total_paid: r.total_paid,
      remaining: r.remaining,
      total_cost: r.total_cost,
      loyalty_earned: r.loyaltyEarned || 0,
    };
  }

  /** POST /repairs/client-batch-payment — db.js:37073 */
  clientBatchPayment(p, actor) {
    const a = this._actor(actor);
    const clientId = posInt(p.client_id, 'معرف العميل غير صحيح');
    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) throw new ValidationError('repairs', 'items', 'اختر تذكرة واحدة على الأقل');
    if (items.length > 200) throw new ValidationError('repairs', 'items', 'عدد التذاكر أكبر من المسموح');
    const pm = this._resolvePayment(p);

    const results = this._tx(() => {
      const seen = new Set();
      const out = [];
      for (const it of items) {
        const tid = posInt(it && it.ticket_id, 'معرف التذكرة غير صحيح');
        if (seen.has(tid)) throw new ValidationError('repairs', 'items', `التذكرة ${tid} مكررة في الطلب`);
        seen.add(tid);
        const amount = num(it.amount, 0);
        if (!(amount > 0)) throw new ValidationError('repairs', 'amount', 'المبلغ يجب أن يكون أكبر من صفر');
        // 🔒 فرع الجهاز بس: الأصل (db.js:37171) بيجيب التذكرة من غير فلتر
        // فرع فيقدر كاشير فرع يدفع على تذكرة فرع تاني. قاعدة المستخدم:
        // لا تسريب فلوس بين الفروع — التذكرة برّه الفرع = غير موجودة.
        const ticket = this.conn.prepare(
          `SELECT * FROM repair_tickets WHERE ${this._own('')} AND id = ?`).get(tid);
        if (!ticket) throw new NotFoundError('repairs', 'ticket', `التذكرة ${tid} غير موجودة`);
        const label = ticket.ticket_no || tid;
        if (Number(ticket.client_id) !== clientId) {
          throw new ValidationError('repairs', 'client_id', `التذكرة ${label} مش تبع العميل ده`);
        }
        if (['cancelled', 'refunded'].includes(ticket.status)) {
          throw new ValidationError('repairs', 'items', `التذكرة ${label} ملغية — مينفعش تستلم عليها`);
        }
        const lock = checkRepairTicketLock(this.conn, ticket, a);
        if (lock) throw new ConflictError('repairs', `التذكرة ${label}: ${lock}`);
        const totalCost = Number(ticket.total_cost) || 0;
        if (totalCost > 0) {
          const remaining = Math.max(0, totalCost - this._paidDirect(tid) - this._allocated(tid));
          if (amount > remaining + 0.01) {
            throw new ValidationError('repairs', 'amount',
            `التذكرة ${label}: المبلغ (${amount.toFixed(this._dp())}) أكبر من المتبقي (${remaining.toFixed(this._dp())})`);
          }
        }
        const r = this._writePayment(ticket, amount, pm, a);
        out.push({ ticket_id: tid, ticket_no: ticket.ticket_no, amount, ...r });
      }
      return out;
    });

    const dp = this._dp();
    const total = results.reduce((s, r) => s + r.amount, 0);
    for (const r of results) {
      this._audit('REPAIR_PAYMENT_ADDED', { ticket_id: r.ticket_id, payment_id: r.paymentId, method: pm.method, amount: r.amount, batch: true }, a.userId);
    }
    return {
      ok: true, total: roundMoney(total, dp), count: results.length,
      payments: results.map((r) => ({
        ticket_id: r.ticket_id, ticket_no: r.ticket_no, payment_id: r.paymentId, kind: r.kind,
        amount: r.amount, total_paid: r.total_paid, remaining: r.remaining, loyalty_earned: r.loyaltyEarned || 0,
      })),
      loyalty_earned: results.reduce((s, r) => s + (r.loyaltyEarned || 0), 0),
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // PUT /repairs/:id/total_cost — db.js:37337
  // ═══════════════════════════════════════════════════════════════════
  setTotalCost(id, p, actor) {
    const a = this._actor(actor);
    const ticket = this._ticket(id);
    const lock = checkRepairTicketLock(this.conn, ticket, a);
    if (lock) throw new ConflictError('repairs', lock);
    if (['delivered', 'refunded', 'cancelled', 'canceled'].includes(ticket.status) && a.role !== 'admin') {
      throw new ConflictError('repairs', 'لا يمكن تعديل تكلفة تذكرة في حالة نهائية (مُسلَّمة/مُرتجعة/ملغية). راجع المدير لو محتاج تعديل.');
    }
    const totalCost = num(p.total_cost, 0);
    if (totalCost < 0) throw new ValidationError('repairs', 'total_cost', 'التكلفة الإجمالية يجب أن تكون أكبر من أو تساوي صفر');
    const discountType = (p.discount_type === 'percentage' || p.discount_type === 'fixed') ? p.discount_type : null;
    const discountValue = num(p.discount_value, 0);
    let discountAmount = 0;
    if (discountType === 'percentage' && discountValue > 0) discountAmount = totalCost * Math.min(discountValue, 100) / 100;
    else if (discountType === 'fixed' && discountValue > 0) discountAmount = Math.min(discountValue, totalCost);
    const finalTotal = Math.max(0, totalCost - discountAmount);
    const dp = this._dp();

    const paid = this._paidDirect(ticket.id);
    if (finalTotal < paid - 0.005) {
      throw new ConflictError('repairs',
        `الإجمالي الجديد (${finalTotal.toFixed(dp)} ج.م) أقل من المحصّل من العميل (${paid.toFixed(dp)} ج.م). ` +
        `الفرق ${(paid - finalTotal).toFixed(dp)} ج.م مستحق للعميل — سجّل استرداد من التذكرة بدل ما تنزّل الإجمالي.`);
    }

    const out = this._tx(() => {
      this.conn.prepare(`
        UPDATE repair_tickets SET total_cost = ?, discount_type = ?, discount_value = ?,
          updated_at = datetime('now','localtime'), updated_by = ? WHERE id = ?
      `).run(totalCost, discountType, discountValue, a.username, ticket.id);
      let note = `تحديد تكلفة الصيانة: ${totalCost.toFixed(dp)} ج.م`;
      if (discountAmount > 0) {
        note += ` | خصم: ${discountType === 'percentage' ? `${discountValue}%` : `${discountValue.toFixed(dp)} ج.م`} (-${discountAmount.toFixed(dp)} ج.م) | بعد الخصم: ${finalTotal.toFixed(dp)} ج.م`;
      }
      this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'note', ?, ?, ?)")
        .run(ticket.id, note, a.username, this._branch());
      const paidAll = this._paidDirect(ticket.id) + this._allocated(ticket.id);
      return {
        total_cost: roundMoney(totalCost, dp), total_paid: roundMoney(paidAll, dp),
        remaining: roundMoney(Math.max(0, finalTotal - paidAll), dp),
        discount_type: discountType, discount_value: discountValue,
        discount_amount: roundMoney(discountAmount, dp), final_total: roundMoney(finalTotal, dp),
      };
    });
    this._audit('REPAIR_TOTAL_COST_UPDATED', { ticket_id: Number(ticket.id), total_cost: totalCost }, a.userId);
    return { ok: true, warning: null, ...out };
  }

  /** POST /repairs/:id/events — db.js:35580 */
  addEvent(id, p, actor) {
    const a = this._actor(actor);
    const ticket = this._ticket(id);
    const lock = checkRepairTicketLock(this.conn, ticket, a);
    if (lock) throw new ConflictError('repairs', lock);
    const note = reqStr(p.note, 'الملاحظة مطلوبة');
    const info = this.conn.prepare(
      "INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'note', ?, ?, ?)"
    ).run(ticket.id, sanitizeNotes(note), a.username, this._branch());
    return { ok: true, event_id: Number(info.lastInsertRowid) };
  }

  /** POST /repairs/attachments — db.js:34614 */
  setAttachments(p, actor) {
    const a = this._actor(actor);
    const ticketId = posInt(p.ticket_id, 'معرف التذكرة غير صحيح');
    const json = sanitizeTicketAttachments(p.attachments);
    const exists = this.conn.prepare(
      `SELECT id FROM repair_tickets WHERE ${this._own('')} AND id = ?`).get(ticketId);
    if (!exists) throw new NotFoundError('repairs', ticketId, 'التذكرة غير موجودة');
    this.conn.prepare("UPDATE repair_tickets SET attachments = ?, updated_at = datetime('now','localtime') WHERE id = ?")
      .run(json, ticketId);
    this._audit('REPAIR_ATTACHMENTS_UPDATED', { ticket_id: ticketId, count: json ? JSON.parse(json).length : 0 }, a.userId);
    return { ok: true };
  }

  // ═══════════════════════════════════════════════════════════════════
  // PUT /repairs/:id/status — db.js:35891
  // ═══════════════════════════════════════════════════════════════════
  setStatus(id, p, actor) {
    const a = this._actor(actor);
    const ticket = this._ticket(id);
    const lock = checkRepairTicketLock(this.conn, ticket, a);
    if (lock) throw new ForbiddenError('repairs', lock);

    const valid = ['received', 'diagnosing', 'waiting_approval', 'in_repair', 'in_progress', 'ready', 'delivered', 'cancelled', 'canceled', 'refunded'];
    const raw = sanitizeEnum(p.status, valid, ticket.status);
    const ALIASES = { in_progress: 'in_repair', canceled: 'cancelled' };
    const newStatus = ALIASES[raw] || raw;
    const note = p.note ? sanitizeNotes(p.note) : null;
    const dp = this._dp();

    if (newStatus === ticket.status) throw new ValidationError('repairs', 'status', 'الحالة الحالية هي نفس الحالة الجديدة');
    if (['delivered', 'cancelled', 'refunded'].includes(ticket.status)) {
      throw new ConflictError('repairs', 'لا يمكن تغيير حالة تذكرة في حالة نهائية (مُسلَّمة/ملغية/مُرتجعة). للاسترداد استخدم المرتجع.');
    }

    let rrToSet;
    if (p.repair_result !== undefined) {
      const rr = String(p.repair_result || '').trim();
      if (rr && !['repaired', 'not_repaired', 'refused'].includes(rr)) {
        throw new ValidationError('repairs', 'repair_result', 'نتيجة صيانة غير معروفة');
      }
      rrToSet = rr || null;
    }
    const rrReason = p.repair_result_reason !== undefined
      ? (p.repair_result_reason ? sanitizeNotes(p.repair_result_reason) : null) : undefined;

    const wasCancelPending = !!ticket.cancel_pending;
    let stage = null;
    let effective = newStatus;
    if (newStatus === 'cancelled' && !wasCancelPending) { stage = 'mark'; effective = 'ready'; }
    else if (wasCancelPending && (newStatus === 'delivered' || newStatus === 'cancelled')) { stage = 'finalize'; effective = 'cancelled'; }
    else if (wasCancelPending) { stage = 'clear'; }

    const isDelivered = effective === 'delivered';
    const isFinal = effective === 'cancelled' || stage === 'mark';
    const isReady = effective === 'ready' && stage !== 'mark';

    const out = this._tx(() => {
      this.conn.prepare(`
        UPDATE repair_tickets SET status = ?, cancel_pending = ?, updated_at = datetime('now','localtime'), updated_by = ?
        WHERE id = ?
      `).run(effective, stage === 'mark' ? 1 : 0, a.username, ticket.id);

      if (rrToSet !== undefined) this.conn.prepare('UPDATE repair_tickets SET repair_result = ? WHERE id = ?').run(rrToSet, ticket.id);
      if (rrReason !== undefined) this.conn.prepare('UPDATE repair_tickets SET repair_result_reason = ? WHERE id = ?').run(rrReason, ticket.id);

      this.conn.prepare(`
        INSERT INTO repair_status_history (ticket_id, from_status, to_status, note, created_by, branch_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(ticket.id, ticket.status, effective, note, a.username, this._branch());
      this.conn.prepare(`
        INSERT INTO repair_events (ticket_id, event_type, from_status, to_status, note, created_by, branch_id)
        VALUES (?, 'status_change', ?, ?, ?, ?, ?)
      `).run(ticket.id, ticket.status, effective, note, a.username, this._branch());

      if (stage === 'mark') {
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'cancel_pending', ?, ?, ?)")
          .run(ticket.id, '🚫 تم إلغاء الصيانة — الجهاز جاهز للتسليم (بانتظار استلام العميل)', a.username, this._branch());
      } else if (stage === 'finalize') {
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'cancel_finalized', ?, ?, ?)")
          .run(ticket.id, '📦 تم تسليم جهاز التذكرة الملغية للعميل — إقفال نهائي', a.username, this._branch());
        this.conn.prepare("UPDATE repair_tickets SET delivered_at = datetime('now','localtime') WHERE id = ?").run(ticket.id);
      } else if (stage === 'clear') {
        this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'cancel_reverted', ?, ?, ?)")
          .run(ticket.id, '↩️ تم التراجع عن الإلغاء — التذكرة رجعت للعمل', a.username, this._branch());
      }

      if (isReady) {
        this.conn.prepare('UPDATE repair_tickets SET ready_at = COALESCE(ready_at, datetime(\'now\',\'localtime\')) WHERE id = ?').run(ticket.id);
      }

      if (isDelivered) {
        this.conn.prepare("UPDATE repair_tickets SET delivered_at = datetime('now','localtime') WHERE id = ?").run(ticket.id);
        const wd = p.warranty_days !== undefined
          ? (warrantyDaysOf(p.warranty_days) ?? 0)
          : (ticket.warranty_days != null ? ticket.warranty_days : defaultRepairWarrantyDays());
        this.conn.prepare('UPDATE repair_tickets SET warranty_days = ? WHERE id = ?').run(wd, ticket.id);
        if (wd > 0) {
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'warranty', ?, ?, ?)")
            .run(ticket.id, `🛡️ ضمان ${wd} يوم من التسليم`, a.username, this._branch());
        }
        const existingInvoice = this.conn.prepare('SELECT id FROM repair_invoices WHERE ticket_id = ?').get(ticket.id);
        if (!existingInvoice && a.role !== 'admin') {
          throw new ConflictError('repairs', 'يجب إنشاء فاتورة قبل التسليم. يرجى الاتصال بالمدير');
        }
        if (!existingInvoice) this._createInvoice(ticket, a);

        // استهلاك القطع المحجوزة — خصم ذرّي محروس.
        const reserved = this.conn.prepare(`
          SELECT rtp.*, rp.name AS part_name FROM repair_ticket_parts rtp
          JOIN repair_parts rp ON rp.id = rtp.part_id
          WHERE rtp.ticket_id = ? AND rtp.status = 'reserved'
        `).all(ticket.id);
        for (const rp of reserved) {
          const dec = this.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ? AND qty >= ?')
            .run(rp.qty, rp.part_id, rp.qty);
          if (!dec.changes) {
            const avail = this.conn.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(rp.part_id);
            throw new ConflictError('repairs',
              `الكمية المتاحة غير كافية لخصم القطعة "${rp.part_name}". المتاح: ${Number((avail && avail.qty) || 0)}، المطلوب: ${rp.qty}`);
          }
          this.conn.prepare("UPDATE repair_ticket_parts SET status = 'consumed', updated_at = datetime('now','localtime') WHERE id = ?").run(rp.id);
          this.conn.prepare("INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id) VALUES (?, ?, 'consume', ?, ?, ?, ?)")
            .run(rp.part_id, ticket.id, rp.qty, rp.unit_cost, `استهلاك عند التسليم - تذكرة #${ticket.id}`, this._branch());
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'part_consumed', ?, ?, ?)")
            .run(ticket.id, `استهلاك قطعة: ${rp.part_name} ×${rp.qty} (تكلفة: ${(rp.qty * rp.unit_cost).toFixed(dp)} ج.م)`, a.username, this._branch());
        }
        this._accrueCommission(ticket, a);
      } else if (isFinal) {
        const reserved = this.conn.prepare(`
          SELECT rtp.*, rp.name AS part_name FROM repair_ticket_parts rtp
          JOIN repair_parts rp ON rp.id = rtp.part_id
          WHERE rtp.ticket_id = ? AND rtp.status = 'reserved'
        `).all(ticket.id);
        for (const rp of reserved) {
          this.conn.prepare("UPDATE repair_ticket_parts SET status = 'released' WHERE id = ?").run(rp.id);
          this.conn.prepare("INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id) VALUES (?, ?, 'release', ?, ?, ?, ?)")
            .run(rp.part_id, ticket.id, rp.qty, rp.unit_cost, `فك حجز عند إلغاء التذكرة #${ticket.id}`, this._branch());
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'part_released', ?, ?, ?)")
            .run(ticket.id, `فك حجز قطعة: ${rp.part_name} - الكمية: ${rp.qty}`, a.username, this._branch());
        }

        // استرداد عربون عند الإلغاء — يُقيَّد في repair_payments فقط، والتصفية في التقفيل.
        if (p.refund === true && Number(p.refund_amount) > 0) {
          const refund = num(p.refund_amount, 0);
          const collected = this._paidDirect(ticket.id);
          if (refund > collected + 0.01) {
            throw new ValidationError('repairs', 'refund_amount',
              `مبلغ الاسترداد (${refund.toFixed(dp)}) أكبر من المبلغ المحصّل (${collected.toFixed(dp)})`);
          }
          const rwt = sanitizeEnum(p.refund_wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');
          const rwid = p.refund_wallet_id ? posInt(p.refund_wallet_id, 'معرف المحفظة غير صحيح') : (this._wallet(rwt) || {}).id || null;
          this.conn.prepare(`
            INSERT INTO repair_payments (ticket_id, kind, amount, method, wallet_type, wallet_id, note, created_by, branch_id)
            VALUES (?, 'refund', ?, ?, ?, ?, 'استرداد عربون - إلغاء التذكرة', ?, ?)
          `).run(ticket.id, refund, rwt, rwt, rwid, a.username, this._branch());
          this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'payment_refund', ?, ?, ?)")
            .run(ticket.id, `استرداد مبلغ ${refund.toFixed(dp)} ج.م`, a.username, this._branch());
        }

        if (ticket.client_id) {
          loyalty.reverseForSaleRef(this.conn, { refType: 'repair_ticket', refId: ticket.id, fraction: 1, note: `عكس نقاط - إلغاء تذكرة ${ticket.ticket_no || ticket.id}`, userId: a.userId, username: a.username });
          loyalty.restoreRedeemedForRef(this.conn, { refType: 'repair_ticket', refId: ticket.id, note: `إرجاع نقاط مستبدلة - إلغاء تذكرة ${ticket.ticket_no || ticket.id}`, userId: a.userId, username: a.username });
        }

        // ↩️ عكس عمولة مسجلة لهذه التذكرة (معلّقة تُحذف، ومصروفة تُعكس).
        this._reverseCommission(ticket, 'إلغاء التذكرة', a);
      } else if (ticket.client_id && stage === 'clear') {
        loyalty.undoReversalForRef(this.conn, { refType: 'repair_ticket', refId: ticket.id, note: `إرجاع نقاط معكوسة - تراجع عن إلغاء تذكرة ${ticket.ticket_no || ticket.id}`, userId: a.userId, username: a.username });
      }

      return {
        status: effective,
        cancel_stage: stage,
        ticket: this.conn.prepare('SELECT * FROM repair_tickets WHERE id = ?').get(ticket.id),
        status_history: this.conn.prepare('SELECT * FROM repair_status_history WHERE ticket_id = ? ORDER BY created_at DESC LIMIT 10').all(ticket.id),
        events: this.conn.prepare('SELECT * FROM repair_events WHERE ticket_id = ? ORDER BY created_at DESC LIMIT 10').all(ticket.id),
      };
    });

    this._audit('REPAIR_STATUS_CHANGED', { ticket_id: Number(ticket.id), from_status: ticket.status, to_status: out.status, cancel_stage: out.cancel_stage || undefined }, a.userId);
    return { ok: true, ...out };
  }

  /** فاتورة صيانة تلقائية عند التسليم — db.js:36126 */
  _createInvoice(ticket, a) {
    const dp = this._dp();
    // عداد الصيانة يُبذر مرة واحدة كما في ترحيل الأصل (Migration 30):
    // `REP-` · 0 · 6 — أول فاتورة `REP-000001`.
    let counter = this.conn.prepare("SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'repair'").get(this._branch());
    if (!counter) {
      this.conn.prepare(`
        INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
        VALUES (?, 'repair', 'REP-', 0, 6)
      `).run(this._branch());
      counter = this.conn.prepare("SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'repair'").get(this._branch());
    }
    if (!counter) throw new ConflictError('repairs', 'عداد فواتير الصيانة غير موجود');
    const next = (Number(counter.last_number) || 0) + 1;
    const invoiceNo = `${counter.prefix}${String(next).padStart(Number(counter.padding) || 4, '0')}`;

    const parts = this.conn.prepare(`
      SELECT rtp.*, rp.name AS part_name, rp.sell_price AS part_sell_price
      FROM repair_ticket_parts rtp JOIN repair_parts rp ON rp.id = rtp.part_id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('consumed','deducted','reserved')
    `).all(ticket.id);
    const unitOf = (pt) => (pt.unit_price && pt.unit_price > 0 ? pt.unit_price
      : (pt.part_sell_price && pt.part_sell_price > 0 ? pt.part_sell_price : pt.unit_cost));
    const partsSubtotal = parts.reduce((s, pt) => s + pt.qty * unitOf(pt), 0);
    const labor = Math.max(0, (Number(ticket.total_cost) || 0) - partsSubtotal);
    const total = labor + partsSubtotal;
    const paid = this._paidDirect(ticket.id) + this._allocated(ticket.id);
    const remaining = Math.max(0, total - paid);
    const summary = this.conn.prepare('SELECT kind, amount, method, wallet_type, created_at FROM repair_payments WHERE ticket_id = ? ORDER BY created_at').all(ticket.id);

    this.conn.prepare('UPDATE invoice_counters SET last_number = ?, updated_at = datetime(\'now\',\'localtime\') WHERE branch_id = ? AND type = \'repair\'')
      .run(next, this._branch());
    const info = this.conn.prepare(`
      INSERT INTO repair_invoices
        (invoice_no, ticket_id, created_at, delivered_at, subtotal_labor, subtotal_parts, discount, tax, total, paid_total, remaining, payment_summary_json, created_by, branch_id)
      VALUES (?, ?, datetime('now','localtime'), datetime('now','localtime'), ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
    `).run(invoiceNo, ticket.id, labor, partsSubtotal, total, paid, remaining, JSON.stringify(summary), a.username, this._branch());
    const invoiceId = Number(info.lastInsertRowid);

    if (labor > 0) {
      this.conn.prepare(`
        INSERT INTO repair_invoice_items (invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
        VALUES (?, 'labor', ?, 'أجرة الصيانة', 1, ?, ?, ?)
      `).run(invoiceId, ticket.id, labor, labor, this._branch());
    }
    for (const pt of parts) {
      const unit = unitOf(pt);
      this.conn.prepare(`
        INSERT INTO repair_invoice_items (invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
        VALUES (?, 'part', ?, ?, ?, ?, ?, ?)
      `).run(invoiceId, pt.id, pt.part_name, pt.qty, unit, pt.qty * unit, this._branch());
    }
    this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'invoice_created', ?, ?, ?)")
      .run(ticket.id, `تم إنشاء فاتورة تلقائياً: ${invoiceNo}`, a.username, this._branch());
    return { invoiceId, invoiceNo, total, labor, partsSubtotal, remaining };
  }

  /** عمولة الفني عند التسليم — db.js:36015 (نظاما commission و target). */
  _accrueCommission(ticket, a) {
    if (!ticket.assigned_tech_id && !ticket.assigned_tech_name) return;
    const cols = `id, name, repair_commission_pct, repair_incentive_mode, repair_target_count,
                  repair_target_reward, repair_over_incentive_type, repair_over_incentive_value, branch_id`;
    let emp = ticket.assigned_tech_id
      ? this.conn.prepare(`SELECT ${cols} FROM employees WHERE id = ?`).get(ticket.assigned_tech_id) : null;
    if (!emp && ticket.assigned_tech_name) {
      emp = this.conn.prepare(`
        SELECT ${cols} FROM employees WHERE ${this._own('')}
          AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'
      `).get(ticket.assigned_tech_name);
    }
    if (!emp) {
      this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'commission_skipped', ?, ?, ?)")
        .run(ticket.id, `⚠️ لم تُسجل عمولة: الفني "${ticket.assigned_tech_name}" مش مطابق لأي موظف (اتعدل اسمه؟)`, a.username, this._branch());
      return;
    }
    const mode = emp.repair_incentive_mode === 'target' && (Number(emp.repair_target_count) || 0) > 0 ? 'target' : 'commission';
    if (mode === 'commission' && !(Number(emp.repair_commission_pct) > 0)) return;

    const parts = this.conn.prepare(`
      SELECT rtp.qty, rtp.unit_price, rtp.unit_cost, rp.sell_price AS part_sell_price
      FROM repair_ticket_parts rtp JOIN repair_parts rp ON rtp.part_id = rp.id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('consumed','deducted','reserved')
    `).all(ticket.id);
    const partsBase = parts.reduce((s, pt) => {
      const up = pt.unit_price > 0 ? pt.unit_price : (pt.part_sell_price > 0 ? pt.part_sell_price : pt.unit_cost);
      return s + pt.qty * up;
    }, 0);
    const laborBase = Math.max(0, (Number(ticket.total_cost) || 0) - partsBase);

    const gross = laborBase + partsBase;
    const dv = Number(ticket.discount_value) || 0;
    let base = laborBase;
    if (ticket.discount_type === 'percentage' && dv > 0) base = laborBase * (1 - Math.min(dv, 100) / 100);
    else if (ticket.discount_type === 'fixed' && dv > 0 && gross > 0) {
      base = Math.max(0, laborBase - Math.min(dv, gross) * (laborBase / gross));
    }
    base = roundMoney(base, this._dp());
    const existing = this.conn.prepare(`
      SELECT id, status, applied_salary_id, commission_amount FROM technician_commissions
      WHERE ${this._own('')} AND ticket_id = ? AND entry_type = 'commission' AND status != 'reversed'
    `).get(ticket.id);

    if (mode === 'commission') {
      const amount = roundMoney(base * (Number(emp.repair_commission_pct) || 0) / 100, this._dp());
      if (amount > 0 && !existing) {
        this.conn.prepare(`
          INSERT INTO technician_commissions
            (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, branch_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'commission', 'pending', ?)
        `).run(emp.id, emp.name, ticket.id, ticket.ticket_no, Number(ticket.total_cost) || 0,
          base, emp.repair_commission_pct, amount, this._branch());
      } else if (existing && existing.status === 'pending' && !existing.applied_salary_id
          && Math.abs((Number(existing.commission_amount) || 0) - amount) > 0.005) {
        this.conn.prepare('UPDATE technician_commissions SET commission_base = ?, commission_amount = ? WHERE id = ?')
          .run(base, amount, existing.id);
      }
      return;
    }

    if (existing) return;
    const N = Number(emp.repair_target_count) || 0;
    const ym = this.conn.prepare("SELECT strftime('%Y-%m','now','localtime') AS m").get().m;
    const n = this.conn.prepare(`
      SELECT COUNT(*) AS c FROM repair_tickets
      WHERE ${this._own('')} AND assigned_tech_id = ? AND status = 'delivered'
        AND COALESCE(cancel_pending, 0) = 0
        AND strftime('%Y-%m', COALESCE(delivered_at, updated_at)) = ?
    `).get(emp.id, ym).c;
    const overType = emp.repair_over_incentive_type === 'percent' ? 'percent' : 'amount';
    const overValue = Number(emp.repair_over_incentive_value) || 0;
    let amount = 0;
    let pct = 0;
    let note;
    if (n > N && overValue > 0) {
      amount = overType === 'percent' ? roundMoney(base * overValue / 100, this._dp()) : roundMoney(overValue, this._dp());
      pct = overType === 'percent' ? overValue : 0;
      note = `حافز فوق التارجت (${n}/${N})`;
    } else {
      note = `ضمن التارجت (${Math.min(n, N)}/${N})`;
    }
    this.conn.prepare(`
      INSERT INTO technician_commissions
        (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, note, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'commission', 'pending', ?, ?)
    `).run(emp.id, emp.name, ticket.id, ticket.ticket_no, Number(ticket.total_cost) || 0, base, pct, amount, note, this._branch());
    const reward = Number(emp.repair_target_reward) || 0;
    if (n >= N && reward > 0) {
      const existsReward = this.conn.prepare(`
        SELECT id FROM technician_commissions
        WHERE ${this._own('')} AND employee_id = ? AND entry_type = 'target_reward' AND status != 'reversed'
          AND strftime('%Y-%m', created_at) = ?
      `).get(emp.id, ym);
      if (!existsReward) {
        this.conn.prepare(`
          INSERT INTO technician_commissions
            (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, note, branch_id)
          VALUES (?, ?, NULL, NULL, 0, 0, 0, ?, 'target_reward', 'pending', ?, ?)
        `).run(emp.id, emp.name, reward, `مكافأة تحقيق تارجت الصيانة (${N} جهاز) - ${ym}`, this._branch());
      }
    }
  }

  _reverseCommission(ticket, reason, a) {
    const orig = this.conn.prepare(`
      SELECT * FROM technician_commissions
      WHERE ${this._own('')} AND ticket_id = ? AND entry_type = 'commission' AND status != 'reversed'
      ORDER BY id LIMIT 1
    `).get(ticket.id);
    if (!orig) return;
    const amt = Number(orig.commission_amount) || 0;
    let clawback = orig.status === 'paid';
    if (!clawback && orig.applied_salary_id) {
      const sal = this.conn.prepare('SELECT id, payment_status FROM employee_salaries WHERE id = ?').get(orig.applied_salary_id);
      if (sal && sal.payment_status === 'pending' && amt !== 0) {
        this.conn.prepare('UPDATE employee_salaries SET repair_commission = MAX(0, COALESCE(repair_commission,0) - ?), net_salary = MAX(0, net_salary - ?) WHERE id = ?')
          .run(amt, amt, sal.id);
      } else if (sal && sal.payment_status === 'paid') {
        clawback = true;
      }
    }
    if (clawback) {
      this.conn.prepare(`
        INSERT INTO technician_commissions
          (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, note, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reversal', 'pending', ?, ?)
      `).run(orig.employee_id, orig.employee_name, ticket.id, orig.ticket_no,
        -(orig.ticket_cost || 0), -(orig.commission_base || 0), orig.commission_pct, -amt,
        `عكس عمولة مصروفة - ${reason}`, this._branch());
      this.conn.prepare("UPDATE technician_commissions SET status = 'reversed' WHERE id = ?").run(orig.id);
    } else {
      this.conn.prepare('DELETE FROM technician_commissions WHERE id = ?').run(orig.id);
    }
    this.conn.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by, branch_id) VALUES (?, 'commission_reversed', ?, ?, ?)")
      .run(ticket.id, `إلغاء حافز الفني ${orig.employee_name}: ${amt.toFixed(this._dp())} ج.م — ${reason}`, a.username, this._branch());
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🧾 POST /repairs/close-day — db.js:38557
  // ═══════════════════════════════════════════════════════════════════
  _ensureClosingColumns() {
    const cols = this.conn.prepare('PRAGMA table_info(repair_day_closings)').all().map((c) => c.name);
    for (const [name, type] of [
      ['shift_expenses_total', 'REAL DEFAULT 0'], ['commissions_paid_total', 'REAL DEFAULT 0'],
      ['shift_funds_total', 'REAL DEFAULT 0'], ['reopened_at', 'TEXT'], ['reopened_by', 'TEXT'],
      ['reopened_reason', 'TEXT'], ['reopen_reason', 'TEXT'],
      ['branch_id', 'INTEGER NOT NULL DEFAULT 1'],
    ]) {
      if (!cols.includes(name)) this.conn.exec(`ALTER TABLE repair_day_closings ADD COLUMN ${name} ${type}`);
    }
  }

  closeDay(p, actor) {
    const a = this._actor(actor);
    this._ensureClosingColumns();
    const dp = this._dp();
    const last = this.conn.prepare(`
      SELECT closed_at FROM repair_day_closings
      WHERE ${this._own('')} AND (reopened_at IS NULL OR reopened_at = '')
      ORDER BY closed_at DESC LIMIT 1
    `).get();
    const since = last ? last.closed_at : null;
    const sinceCond = (col) => (since ? `AND ${col} > @since` : '');
    const args = since ? { since } : {};

    const newTickets = this.conn.prepare(`SELECT COUNT(*) AS n FROM repair_tickets WHERE ${this._own('')} AND 1=1 ${sinceCond('created_at')}`).get(args).n || 0;
    const delivered = this.conn.prepare(`SELECT COUNT(*) AS n FROM repair_tickets WHERE ${this._own('')} AND delivered_at IS NOT NULL ${sinceCond('delivered_at')}`).get(args).n || 0;
    const cancelled = this.conn.prepare(`SELECT COUNT(*) AS n FROM repair_tickets WHERE ${this._own('')} AND status IN ('cancelled','canceled') ${sinceCond('updated_at')}`).get(args).n || 0;
    const open = this.conn.prepare(`SELECT COUNT(*) AS n FROM repair_tickets WHERE ${this._own('')} AND status NOT IN ('delivered','cancelled','canceled')`).get().n || 0;

    const byWallet = { cash: 0, mobile_wallet: 0, bank: 0 };
    this.conn.prepare(`
      SELECT wallet_type, SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) AS total
      FROM repair_payments WHERE ${this._own('')} AND 1=1 ${sinceCond('created_at')} GROUP BY wallet_type
    `).all(args).forEach((r) => { if (byWallet[r.wallet_type] !== undefined) byWallet[r.wallet_type] = r.total || 0; });
    const collections = byWallet.cash + byWallet.mobile_wallet + byWallet.bank;

    const partsCost = this.conn.prepare(`
      SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) AS total FROM repair_ticket_parts rtp
      WHERE rtp.status IN ('consumed','deducted','damaged')
        AND rtp.ticket_id IN (SELECT DISTINCT ticket_id FROM repair_payments WHERE ${this._own('')} AND 1=1 ${sinceCond('created_at')})
    `).get(args).total || 0;
    const damagedLoss = this.conn.prepare(`
      SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) AS total FROM repair_ticket_parts rtp
      WHERE rtp.status = 'damaged'
        AND rtp.ticket_id IN (SELECT DISTINCT ticket_id FROM repair_payments WHERE ${this._own('')} AND 1=1 ${sinceCond('created_at')})
    `).get(args).total || 0;

    const payouts = this.conn.prepare(`
      SELECT sub_type, amount FROM safe_transactions
      WHERE ${this._own('')} AND deleted_at IS NULL AND ${repairShiftPayoutWhere()} ${sinceCond('created_at')}
    `).all(args);
    const payoutT = repairShiftPayoutTotals(payouts);
    const netProfit = collections - partsCost;
    const notes = p.notes ? sanitizeNotes(p.notes) : null;
    const today = this._today().d;

    let out;
    try {
      out = this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO repair_day_closings (
          closing_date, new_tickets, delivered_tickets, cancelled_tickets, open_tickets,
          revenue, collections, cash_total, mobile_wallet_total, bank_total,
          parts_cost, damaged_parts_loss, net_profit, shift_expenses_total, commissions_paid_total,
          shift_funds_total, notes, closed_by, branch_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(today, newTickets, delivered, cancelled, open,
        collections, collections, byWallet.cash, byWallet.mobile_wallet, byWallet.bank,
        partsCost, damagedLoss, netProfit, payoutT.expenses, payoutT.commissions,
        payoutT.funds, notes, a.username, this._branch());
      const closingId = Number(info.lastInsertRowid);

      const walletIds = {};
      const walletId = (t) => {
        if (!walletIds[t]) walletIds[t] = Number(ensureLedgerWalletId(this.conn, t, null));
        return walletIds[t];
      };
      const post = (type, amount, wt, pm, label) => this._safeTx({
        type, amount, category: 'repair_day_close',
        description: `تقفيل يومية الصيانة ${today} - ${label}`,
        payment_method: pm, wallet_type: wt, wallet_id: walletId(wt),
        reference_type: 'repair_day_closing', reference_id: closingId, created_by: a.username,
      });

      if (payoutT.funds > 0) post('deposit', payoutT.funds, 'cash', 'cash', 'استرداد تمويل اليومية');
      if (byWallet.cash > 0) post('deposit', byWallet.cash, 'cash', 'cash', 'نقدي');
      else if (byWallet.cash < 0) post('withdrawal', Math.abs(byWallet.cash), 'cash', 'cash', 'استرداد نقدي');
      if (byWallet.mobile_wallet > 0) post('deposit', byWallet.mobile_wallet, 'mobile_wallet', 'card', 'محفظة إلكترونية');
      else if (byWallet.mobile_wallet < 0) post('withdrawal', Math.abs(byWallet.mobile_wallet), 'mobile_wallet', 'card', 'استرداد محفظة إلكترونية');
      if (byWallet.bank > 0) post('deposit', byWallet.bank, 'bank', 'transfer', 'بنك');
      else if (byWallet.bank < 0) post('withdrawal', Math.abs(byWallet.bank), 'bank', 'transfer', 'استرداد بنك');

      return { closingId };
      });
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error('فشل تقفيل اليومية: ' + e.message);
    }

    this._audit('REPAIR_DAY_CLOSED', { closing_id: out.closingId, date: today, since, revenue: collections, collections }, a.userId);
    return { ok: true, closing_id: out.closingId, date: today };
  }

  /** POST /repairs/open-day — db.js:38850 (أدمن). */
  openDay(p, actor) {
    const a = this._actor(actor);
    this._requireAdmin(a, 'هذه العملية مخصصة للمديرين فقط');
    this._ensureClosingColumns();
    const date = reqStr(p.date, 'التاريخ مطلوب');
    const reopenReason = p.reason ? sanitizeNotes(p.reason) : null;
    if (!DATE_RE.test(date)) throw new ValidationError('repairs', 'date', 'تنسيق التاريخ غير صحيح. استخدم YYYY-MM-DD');
    const reopenId = p.closing_id != null && p.closing_id !== '' ? Number(p.closing_id) : null;
    if (reopenId !== null && (!Number.isInteger(reopenId) || reopenId <= 0)) {
      throw new ValidationError('repairs', 'closing_id', 'رقم التقفيلة غير صحيح');
    }
    try {
      const closing = reopenId !== null
        ? this.conn.prepare(
          `SELECT id, closing_date, closed_at, reopened_at, collections, shift_funds_total
           FROM repair_day_closings WHERE ${this._own('')} AND id = ? AND closing_date = ?`).get(reopenId, date)
        : this.conn.prepare(`
          SELECT id, closing_date, closed_at, reopened_at, collections, shift_funds_total
          FROM repair_day_closings WHERE ${this._own('')} AND closing_date = ?
          ORDER BY (reopened_at IS NULL OR reopened_at = '') DESC, closed_at DESC, id DESC LIMIT 1
        `).get(date);
      if (!closing) {
        throw new NotFoundError('repairs', 'closing', 'لم يتم تقفيل هذا اليوم. لا يمكن إعادة الفتح');
      }
      if (closing.reopened_at) throw new ConflictError('repairs', 'تم إعادة فتح هذا اليوم مسبقاً');

      // كل حركات الخزنة بتاعة التقفيلة — بلا فلتر deleted_at (db.js:38934)
      const txns = this.conn.prepare(`
        SELECT id, type, amount, category, description, payment_method, wallet_type, wallet_id
        FROM safe_transactions
        WHERE reference_type = 'repair_day_closing' AND reference_id = ? AND category = 'repair_day_close'
      `).all(closing.id);
      const postedNothing = (Number(closing.collections) || 0) === 0
        && (Number(closing.shift_funds_total) || 0) === 0;
      if (!txns.length && !postedNothing) {
        throw new NotFoundError('repairs', 'closing-tx',
          'لم يتم العثور على معاملات الخزنة المرتبطة بهذا التقفيل');
      }
      const newer = this.conn.prepare(`
        SELECT id, closed_at FROM repair_day_closings
        WHERE ${this._own('')} AND (reopened_at IS NULL OR reopened_at = '')
          AND (closed_at > ? OR (closed_at = ? AND id > ?))
        ORDER BY closed_at DESC, id DESC LIMIT 1
      `).get(closing.closed_at, closing.closed_at, closing.id);
      if (newer && !postedNothing) {
        throw new ConflictError('repairs',
          `فيه تقفيلة أحدث لسه سارية (#${newer.id} — ${newer.closed_at}). افتح الأحدث الأول`);
      }

      this._tx(() => {
        for (const t of txns) {
          this._safeTx({
            type: t.type === 'withdrawal' ? 'deposit' : 'withdrawal',
            amount: t.amount, category: 'repair_day_reopen',
            description: `عكس تقفيل يومية الصيانة ${date}${t.wallet_type === 'cash' ? ' - نقدي' : t.wallet_type === 'mobile_wallet' ? ' - محفظة إلكترونية' : ' - بنك'}`,
            payment_method: t.payment_method, wallet_type: t.wallet_type,
            wallet_id: t.wallet_id || null,
            reference_type: 'repair_day_closing', reference_id: closing.id, created_by: a.username,
          });
        }
        this.conn.prepare(`
          UPDATE repair_day_closings
          SET reopened_at = datetime('now','localtime'), reopened_by = ?, reopen_reason = ?
          WHERE id = ?
        `).run(a.username, reopenReason, closing.id);
      });
      this._audit('REPAIR_DAY_REOPENED', {
        closing_id: closing.id, date, reason: reopenReason,
        reversed_transactions: txns.length,
      }, a.userId);
      return { ok: true, closing_id: closing.id, date, reversed_transactions: txns.length };
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error('فشل إعادة فتح اليومية: ' + e.message);
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🧾 تقفيل الشفت والتمويل والمصروف والعمولات والسداد — db.js:37858-38275
  // ═══════════════════════════════════════════════════════════════════
  shiftClose(p, actor) {
    const a = this._actor(actor);
    const from = reqStr(p.from_time, 'من وقت مطلوب');
    const to = reqStr(p.to_time, 'إلى وقت مطلوب');
    const expected = num(p.expected_cash, 0);
    const actual = num(p.actual_cash, expected);
    const diff = roundMoney(actual - expected, this._dp());
    const info = this.conn.prepare(`
      INSERT INTO repair_shift_closings
        (closed_at, from_time, to_time, expected_cash, actual_cash, diff, by_wallet_json, notes, created_by, branch_id)
      VALUES (datetime('now','localtime'), ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(from, to, expected, actual, diff,
      p.by_wallet_json ? JSON.stringify(p.by_wallet_json) : null,
      p.notes ? sanitizeNotes(p.notes) : null, a.username, this._branch());
    this._audit('REPAIR_SHIFT_CLOSED', { closing_id: Number(info.lastInsertRowid), from_time: from, to_time: to, expected_cash: expected, actual_cash: actual, diff }, a.userId);
    return { ok: true, closing_id: Number(info.lastInsertRowid), from_time: from, to_time: to, expected_cash: expected, actual_cash: actual, diff };
  }

  shiftFund(p, actor) {
    const a = this._actor(actor);
    const amount = num(p.amount, 0);
    if (!(amount > 0)) throw new ValidationError('repairs', 'amount', 'المبلغ غير صحيح');
    const cash = this._shiftCash();
    if (safeNegativeBlocked(this.conn) && amount > cash.safeCash + 0.005) {
      throw new ValidationError('repairs', 'amount',
        `مفيش كاش كافي في محفظة الكاش بالخزينة الرئيسية (المتاح: ${cash.safeCash.toFixed(this._dp())} ج.م) — المحافظ الإلكترونية مش بتموّل درج كاش`);
    }
    let info;
    try {
      info = this.conn.prepare(`
        INSERT INTO safe_transactions
          (type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, created_by, affects_capital, affects_profit, branch_id)
        VALUES ('withdrawal', 'repair_shift_fund', ?, 'تمويل يومية الصيانة', ?, 'cash', 'cash', ?, 'repair_shift', ?, 0, 0, ?)
      `).run(amount, p.notes ? sanitizeNotes(p.notes) : 'سحب من الخزينة الرئيسية لتمويل يومية الصيانة',
        cash.wallet ? cash.wallet.id : null, a.username, this._branch());
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error('فشل تمويل اليومية: ' + e.message);
    }
    this._audit('REPAIR_SHIFT_FUNDED', { id: Number(info.lastInsertRowid), amount }, a.userId);
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  shiftExpense(p, actor) {
    const a = this._actor(actor);
    const amount = num(p.amount, 0);
    if (!(amount > 0)) throw new ValidationError('repairs', 'amount', 'المبلغ غير صحيح');
    const category = reqStr(p.category, 'فئة المصروف مطلوبة');
    const description = p.description ? sanitizeNotes(p.description) : null;
    let kind = 'operating';
    try {
      const cat = this.conn.prepare('SELECT kind FROM expense_categories WHERE name = ?').get(category);
      if (cat && cat.kind) kind = cat.kind;
    } catch (_e) { /* الجدول قد لا يكون موجودًا */ }
    const isOwner = kind === 'owner_withdrawal';
    const cash = this._shiftCash();
    const available = cash.available;
    if (safeNegativeBlocked(this.conn) && amount > available + 0.005) {
      throw new ValidationError('repairs', 'amount',
        `المبلغ أكبر من الكاش المتاح (خزنة + درج الصيانة): ${available.toFixed(this._dp())} ج.م`);
    }
    let info;
    try {
      info = this.conn.prepare(`
        INSERT INTO safe_transactions
          (type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, created_by, affects_capital, affects_profit, branch_id)
        VALUES ('expense', 'repair_shift_expense', ?, ?, ?, 'cash', 'cash', ?, 'repair_shift', ?, ?, ?, ?)
      `).run(amount, sanitizeText(category, 100), description || `مصروف صيانة - ${category}`,
        cash.wallet ? cash.wallet.id : null, a.username, isOwner ? 1 : 0, isOwner ? 0 : 1, this._branch());
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error('فشل تسجيل المصروف: ' + e.message);
    }
    this._audit('REPAIR_SHIFT_EXPENSE', { id: Number(info.lastInsertRowid), amount, category }, a.userId);
    return { ok: true, id: Number(info.lastInsertRowid) };
  }

  shiftSupplierPayment(p, actor) {
    const a = this._actor(actor);
    const supplierId = posInt(p.supplier_id, 'اختر المورد');
    const amount = num(p.amount, 0);
    if (!(amount > 0)) throw new ValidationError('repairs', 'amount', 'المبلغ غير صحيح');
    const dp = this._dp();
    const cash = this._shiftCash();
    const walletId = cash.wallet ? cash.wallet.id : null;

    let out;
    try {
      out = this._tx(() => {
      const supplier = this.conn.prepare(`SELECT * FROM suppliers WHERE ${this._own('')} AND id = ?`).get(supplierId);
      if (!supplier) throw new NotFoundError('suppliers', 'supplier', 'المورد غير موجود');
      const before = Number(supplier.balance) || 0;
      if (before <= 0) throw new ValidationError('suppliers', 'amount', `لا يوجد رصيد مستحق لهذا المورد (الرصيد الحالي: ${before.toFixed(dp)} ج.م)`);
      if (amount > before) throw new ValidationError('suppliers', 'amount', `المبلغ المدخل (${amount.toFixed(dp)} ج.م) أكبر من المستحق للمورد (${before.toFixed(dp)} ج.م)`);
      if (safeNegativeBlocked(this.conn) && amount > cash.available + 0.005) {
        throw new ValidationError('repairs', 'amount', `المبلغ أكبر من الكاش المتاح (خزنة + درج الصيانة): ${cash.available.toFixed(dp)} ج.م`);
      }
      const info = this.conn.prepare(`
        INSERT INTO safe_transactions
          (type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by, affects_capital, affects_profit, branch_id)
        VALUES ('withdrawal', 'repair_shift_supplier_payment', ?, 'سداد موردين', ?, 'cash', 'cash', ?, 'supplier_payment', ?, ?, 0, 0, ?)
      `).run(amount, `سداد للمورد: ${supplier.name} — من يومية الصيانة`, walletId, supplierId, a.username, this._branch());
      this.conn.prepare(`
        INSERT INTO supplier_transactions (supplier_id, type, amount, balance_before, balance_after, payment_method, notes, created_by, branch_id)
        VALUES (?, 'payment', ?, ?, ?, 'cash', ?, ?, ?)
      `).run(supplierId, amount, before, before - amount,
        p.notes ? `سداد من يومية الصيانة — ${sanitizeNotes(p.notes)}` : 'سداد من يومية الصيانة',
        a.username, this._branch());
      this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(before - amount, supplierId);
      return { id: Number(info.lastInsertRowid), before, name: supplier.name };
      });
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error('فشل سداد المورد: ' + e.message);
    }
    this._audit('REPAIR_SHIFT_SUPPLIER_PAYMENT', { id: out.id, supplier_id: supplierId, amount }, a.userId);
    return { ok: true, id: out.id, supplier_id: supplierId, supplier_name: out.name, amount, balance_after: out.before - amount };
  }

  payTechCommission(p, actor) {
    const a = this._actor(actor);
    const employeeId = posInt(p.employee_id, 'معرف الفني غير صحيح');
    const ids = Array.isArray(p.commission_ids)
      ? p.commission_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!ids.length) throw new ValidationError('repairs', 'commission_ids', 'اختر عمولة واحدة على الأقل');
    const dp = this._dp();

    const out = this._tx(() => {
      const emp = this.conn.prepare(`SELECT id, name FROM employees WHERE ${this._own('')} AND id = ?`).get(employeeId);
      if (!emp) throw new NotFoundError('repairs', 'الفني غير موجود', 'الفني غير موجود');
      const ph = ids.map(() => '?').join(',');
      const rows = this.conn.prepare(`
        SELECT id, commission_amount FROM technician_commissions
        WHERE ${this._own('')} AND id IN (${ph}) AND employee_id = ? AND status = 'pending' AND applied_salary_id IS NULL
      `).all(...ids, employeeId);
      if (rows.length !== ids.length) {
        throw new ConflictError('repairs', 'في عمولات من المختارة اتصرفت أو اتربطت بمرتب بالفعل — حدّث القائمة وحاول تاني');
      }
      // بلا تقريب كما عندهم (db.js:38313): الإجمالي الخام هو اللي بيتصرف وبيتسجّل.
      const total = rows.reduce((s, r) => s + (Number(r.commission_amount) || 0), 0);
      if (!(total > 0)) throw new ValidationError('repairs', 'commission_ids', 'إجمالي العمولات المختارة صفر');
      const cash = this._shiftCash();
      if (safeNegativeBlocked(this.conn) && total > cash.available + 0.005) {
        throw new ValidationError('repairs', 'amount', `الإجمالي أكبر من الكاش المتاح (خزنة + درج الصيانة): ${cash.available.toFixed(dp)} ج.م`);
      }
      const mark = this.conn.prepare(`
        UPDATE technician_commissions SET status = 'paid', note = COALESCE(note,'') || ' | صُرفت كاش من شفت الصيانة'
        WHERE id = ? AND status = 'pending' AND applied_salary_id IS NULL
      `);
      for (const r of rows) {
        if (!mark.run(r.id).changes) throw new ConflictError('repairs', 'تعارض: عمولة اتغيرت أثناء الصرف — أعد المحاولة');
      }
      const info = this.conn.prepare(`
        INSERT INTO safe_transactions
          (type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by, affects_capital, affects_profit, branch_id)
        VALUES ('expense', 'repair_tech_commission', ?, 'عمولات فنيين', ?, 'cash', 'cash', ?, 'repair_shift', ?, ?, 0, 1, ?)
      `).run(total, `صرف عمولة الفني ${emp.name} (${rows.length} عمولة)`,
        cash.wallet ? cash.wallet.id : null, employeeId, a.username, this._branch());
      return { id: Number(info.lastInsertRowid), total, count: rows.length };
    });
    this._audit('REPAIR_TECH_COMMISSION_PAID', { id: out.id, employee_id: employeeId, total: out.total, count: out.count }, a.userId);
    return { ok: true, ...out };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 🛒 POST /repair-part-sale — db.js:27525 · بيع قطعة غيار من نقطة البيع
  // ═══════════════════════════════════════════════════════════════════
  partSale(p, actor) {
    const a = this._actor(actor);
    const sellerId = a.userId || null;
    const sellerUsername = a.username || 'unknown';
    const dp = this._dp();
    try {
      const _posSeller = resolvePosSeller(this.conn, p);
      if (_posSeller.error) throw new PartSaleError(_posSeller.error, 400);
      const posSeller = _posSeller.seller;

      // Violent-audit: كمية 0/''/null/true كانت تصير 1.
      const partId = strictId(p.part_id);
      if (partId === null) throw new PartSaleError('معرف قطعة الغيار مطلوب', 400);
      if (p.quantity !== undefined && !isValidQty(p.quantity)) {
        throw new PartSaleError('الكمية يجب أن تكون عددًا صحيحًا أكبر من صفر', 400);
      }
      const quantity = p.quantity === undefined ? 1 : strictNum(p.quantity);
      for (const f of ['unit_price', 'discount', 'total_price', 'paid_amount', 'extra_fees']) {
        if (p[f] !== undefined && !isValidMoney(p[f])) throw new PartSaleError('مبلغ البيع غير صالح', 400);
      }
      const unitPrice = p.unit_price === undefined ? 0 : strictNum(p.unit_price);
      const discount = p.discount === undefined ? 0 : strictNum(p.discount);
      const totalPrice = p.total_price !== undefined ? strictNum(p.total_price) : (unitPrice * quantity - discount);
      const paidAmount = p.paid_amount !== undefined ? strictNum(p.paid_amount) : totalPrice;
      const clientId = p.client_id ? strictId(p.client_id) : null;
      if (p.client_id && clientId === null) throw new PartSaleError('معرف العميل غير صحيح', 400);
      const clientName = p.client_name || '';
      const clientPhone = p.client_phone || '';
      const paymentMethod = p.payment_method || 'cash';
      const paymentMethods = p.payment_methods || [];  // ✅ استقبال المحافظ المحددة
      const notes = p.notes || '';
      const invoiceNumber = p.invoice_number || null;
      const extraFees = p.extra_fees === undefined ? 0 : strictNum(p.extra_fees);

      // 🛒 البيع للمورد (Migration 159) — الطرف إما عميل إما مورد.
      const supplierId = p.supplier_id ? strictId(p.supplier_id) : null;
      if (p.supplier_id && supplierId === null) throw new PartSaleError('معرف المورد غير صحيح', 400);
      if (supplierId && clientId) throw new PartSaleError('لا يمكن اختيار عميل ومورد لنفس الفاتورة', 400);
      let supplierBuyer = null;
      if (supplierId) supplierBuyer = supplierBuyerOr400(this.conn, supplierId);

      if (!partId) throw new PartSaleError('معرف قطعة الغيار مطلوب', 400);
      if (quantity <= 0) throw new PartSaleError('الكمية يجب أن تكون أكبر من صفر', 400);
      // 🛡️ Audit-A: كمية كسرية ومدفوع أكبر من الإجمالي وخصم أكبر منه.
      if (!isValidQty(quantity)) throw new PartSaleError('الكمية يجب أن تكون عددًا صحيحًا', 400);
      if (!isValidMoney(unitPrice) || !isValidMoney(totalPrice) || !isValidMoney(paidAmount)
          || !isValidMoney(discount) || !isValidMoney(extraFees)) {
        throw new PartSaleError('مبلغ البيع غير صالح', 400);
      }
      if (discount > unitPrice * quantity + extraFees + 0.005) {
        throw new PartSaleError('الخصم أكبر من إجمالي البيع', 400);
      }
      if (paidAmount > Math.max(totalPrice, unitPrice * quantity - discount) + extraFees + 0.005) {
        throw new PartSaleError('المبلغ المدفوع أكبر من المستحق', 400);
      }

      // التحقق من وجود القطعة والكمية
      const part = this.conn.prepare(`SELECT * FROM repair_parts WHERE id = ?`).get(partId);
      if (!part) throw new PartSaleError('قطعة الغيار غير موجودة', 404);
      if (part.qty < quantity) throw new PartSaleError(`الكمية المتاحة (${part.qty}) أقل من المطلوبة (${quantity})`, 400);

      // 🔒 المحجوز لتذاكر الصيانة **مش معروض للبيع**: الحجز مابينقصش `qty`
      //    (بيتخصم عند الاستهلاك)، فمن غير الفحص ده نقطة البيع كانت بتبيع
      //    قطعة الفني حاجزها لتذكرة شغال عليها والتذكرة تقف بلا قطعة.
      const reservedForTickets = this.conn.prepare(`
        SELECT COALESCE(SUM(qty), 0) t FROM repair_ticket_parts WHERE part_id = ? AND status = 'reserved'
      `).get(partId).t || 0;
      if (part.qty - reservedForTickets < quantity) {
        throw new PartSaleError(`الكمية المتاحة للبيع غير كافية — المخزون ${part.qty} منه ${reservedForTickets} محجوز لتذاكر صيانة (المتاح للبيع ${Math.max(0, part.qty - reservedForTickets)})`, 400);
      }

      const costPrice = part.unit_cost || 0; // ✅ FIX: كان purchase_price (غير موجود) → unit_cost
      // 🧾 الضريبة داخلة في total_price — الوعاء من غير الرسوم الإضافية
      const { vat, rate: vatRate } = resolveVat(this.conn, p.vat_amount, totalPrice - extraFees);
      // ✅ FIX: الربح = السعر بعد الخصم - الضريبة - التكلفة
      const totalCost = costPrice * quantity;
      const profit = totalPrice - vat - totalCost;

      // ⛔ سياسة البيع بالخسارة (من الإعدادات): block = رفض البيع بسعر أقل من التكلفة
      const lossPolicy = readSetting('lossSalePolicy', this.conn) || 'allow_warn';
      if (lossPolicy === 'block' && costPrice > 0 && (totalPrice - vat) < totalCost) {
        throw new PartSaleError(`البيع بالخسارة غير مسموح — "${part.name}" سعره أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)`, 400);
      }

      // حفظ الكمية قبل وبعد (تُعاد قراءتها داخل الـ transaction لمنع race condition)
      let quantityBefore = part.qty;
      let quantityAfter = part.qty - quantity;

      // ✅ FIX (#1/#5 idempotency): امنع تكرار نفس البيعة عند إعادة المحاولة
      if (invoiceNumber) {
        const dup = this.conn.prepare(`SELECT id FROM repair_parts_pos_sales WHERE ${this._own('')} AND invoice_number = ? AND part_id = ?`).get(invoiceNumber, partId);
        if (dup) {
          return {
            ok: true, duplicate: true, sale_id: Number(dup.id), quantity, total_price: totalPrice,
            paid_amount: paidAmount, remaining: totalPrice - paidAmount, profit,
            message: 'تم تسجيل هذا البيع مسبقاً',
          };
        }
      }

      // ✅ FIX: لف كل العمليات في transaction واحدة لضمان الاتساق
      const txResult = this._tx(() => {
        // ✅ FIX (oversell): إعادة القراءة + خصم محمي داخل الـ transaction لمنع البيع المزدوج للوحدة الأخيرة
        const fresh = this.conn.prepare(`SELECT qty FROM repair_parts WHERE id = ?`).get(partId);
        if (!fresh) throw new Error('قطعة الغيار غير موجودة');
        // 🔒 إعادة فحص المحجوز جوّه الـtransaction (نفس نمط راوت الحجز P0.2) —
        //    حجز اتعمل بين الفحص الأول والخصم مايتسمحش يتباع من تحته
        const rsvNow = this.conn.prepare(`SELECT COALESCE(SUM(qty), 0) t FROM repair_ticket_parts WHERE part_id = ? AND status = 'reserved'`).get(partId).t || 0;
        if (fresh.qty - rsvNow < quantity) {
          throw new Error(`الكمية المتاحة للبيع غير كافية — المخزون ${fresh.qty} منه ${rsvNow} محجوز لتذاكر صيانة (المتاح للبيع ${Math.max(0, fresh.qty - rsvNow)})`);
        }
        const heldB = this.held || (this._heldLazy || (this._heldLazy = new (require('./held-invoices').HeldInvoicesBackend)({ db: this.app })));
        heldB.assertQtyAvailable('repair_part', partId, quantity); // P4: + المحجوز لفواتير معلّقة
        quantityBefore = fresh.qty;
        quantityAfter = fresh.qty - quantity;
        const dec = this.conn.prepare(`UPDATE repair_parts SET qty = qty - ? WHERE id = ? AND qty >= ?`).run(quantity, partId, quantity);
        if (dec.changes === 0) throw new Error(`الكمية المتاحة (${fresh.qty}) أقل من المطلوبة (${quantity}) — قد تكون بيعت من جهاز آخر`);

        // تسجيل حركة البيع في repair_parts_movements
        const result = this.conn.prepare(`
          INSERT INTO repair_parts_movements (
            part_id, type, qty, unit_cost, note, created_at, branch_id
          ) VALUES (?, 'pos_sale', ?, ?, ?, datetime('now', 'localtime'), ?)
        `).run(
          partId,
          -quantity,
          unitPrice,
          `بيع POS - الفاتورة: ${invoiceNumber || 'بدون'} - العميل: ${clientName || 'نقدي'} - هاتف: ${clientPhone || '-'}`,
          this._branch()
        );
        const movementId = Number(result.lastInsertRowid);

        // تسجيل البيع في جدول خاص لمبيعات قطع الغيار من POS
        const rpPaymentMethodsJson = (paymentMethods && paymentMethods.length > 0) ? JSON.stringify(paymentMethods) : null;
        const rpsInfo = this.conn.prepare(`
          INSERT INTO repair_parts_pos_sales (
            part_id, movement_id, quantity, quantity_before, quantity_after,
            unit_price, total_price, paid_amount, cost_price, profit, discount, extra_fees, vat_amount, vat_rate,
            client_id, buyer_supplier_id, client_name, client_phone, payment_method, payment_methods, notes, invoice_number,
            user_id, username, is_wholesale, created_at, branch_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), ?)
        `).run(
          partId,
          movementId,
          quantity,
          quantityBefore,
          quantityAfter,
          unitPrice,
          totalPrice,
          paidAmount,
          costPrice,
          profit,
          discount,
          extraFees,
          vat,
          vatRate,
          clientId,
          supplierId,
          clientName,
          clientPhone,
          paymentMethod,
          rpPaymentMethodsJson,
          notes,
          invoiceNumber,
          sellerId,
          sellerUsername,
          (p.is_wholesale === 1 || p.is_wholesale === true) ? 1 : 0,
          this._branch()
        );
        const rpsId = Number(rpsInfo.lastInsertRowid);

        // 💰 عمولة البائع على ربح قطعة الغيار — saleId = movement_id (نفس مفتاح
        // pos-checkout والمرتجعات، مش id بتاع repair_parts_pos_sales)
        if (posSeller && rpsId) {
          this.conn.prepare(`UPDATE repair_parts_pos_sales SET seller_employee_id = ?, seller_employee_name = ? WHERE id = ?`).run(posSeller.id, posSeller.name, rpsId);
        }
        // 📝 ملاحظة الفاتورة (M186)
        if (invoiceNumber && p.invoice_note !== undefined && p.invoice_note !== null) {
          try {
            const note = sanitizeNotes(String(p.invoice_note).replace(/\r\n?/g, '\n'), 300).trim();
            if (note) {
              this.conn.prepare(`
                INSERT INTO invoice_notes (invoice_number, note) VALUES (?, ?)
                ON CONFLICT(invoice_number) DO UPDATE SET note = excluded.note, updated_at = datetime('now', 'localtime')
              `).run(String(invoiceNumber), note);
            }
          } catch (e) { console.warn('[INVOICE-NOTE] save failed for ' + invoiceNumber + ':', e.message); }
        }
        recordSalesCommission(this.conn, {
          userId: sellerId, sellerEmployeeId: posSeller && posSeller.id, invoiceNumber,
          saleType: 'repair_part', saleId: movementId,
          profit: profit,
        });

        // ⭐ نقاط الولاء — المرجع هو صف repair_parts_pos_sales (مش الحركة)
        loyalty.accrueOnSale(this.conn, {
          clientId, category: 'repair_part',
          netTotal: totalPrice - vat, paidNow: paidAmount,
          refType: 'repair_part_sale', refId: rpsId,
          isWholesale: (p.is_wholesale === 1 || p.is_wholesale === true),
          userId: sellerId, username: sellerUsername,
        });

        // 🛒 الآجل على المورد بيتقيّد على دفتره (بيقلّل اللي إحنا مدينين له)
        if (supplierId) {
          const supDue = Math.max(0, totalPrice + extraFees - Math.max(0, paidAmount));
          if (supDue > 0) {
            supplierSaleLedger(this.conn, {
              supplierId, amount: supDue, invoiceNumber,
              refType: 'pos_sale', refId: rpsId, user: sellerUsername,
              note: ('بيع للمورد ' + (supplierBuyer ? supplierBuyer.name : '')
                + (invoiceNumber ? ' - فاتورة ' + invoiceNumber : '')).trim(),
            });
          }
        }

        // تسجيل في درج الكاش (cash_ledger)
        if (paidAmount > 0) {
          const walletTypeMap = {
            'cash': 'cash',
            'mobile_wallet': 'mobile_wallet',
            'instapay': 'mobile_wallet',
            'bank': 'bank',
            'transfer': 'bank',
            'visa': 'mobile_wallet'
          };

          // ✅ دعم المحافظ المتعددة (split payment) مع wallet_id
          if (paymentMethods && paymentMethods.length > 0) {
            const totalPaymentMethods = paymentMethods.reduce((sum, pm) => sum + Number(pm.amount || 0), 0);
            let distributedSoFar = 0;

            paymentMethods.forEach((pm, index) => {
              const pmOriginalAmount = Number(pm.amount || 0);
              if (pmOriginalAmount <= 0) return;

              let pmAmount;
              if (index === paymentMethods.length - 1) {
                pmAmount = roundMoney((paidAmount - distributedSoFar), dp);
              } else {
                const ratio = totalPaymentMethods > 0 ? (pmOriginalAmount / totalPaymentMethods) : 0;
                pmAmount = roundMoney(paidAmount * ratio, dp);
              }
              distributedSoFar += pmAmount;
              if (pmAmount <= 0) return;

              // 🔄 استبدال: تحصيل عيني — مفيش حركة كاش في اللدجر/المحافظ
              if (pm.method === 'trade_in') return;

              const pmWalletType = walletTypeMap[pm.method] || 'cash';
              const pmWalletId = ensureLedgerWalletId(this.conn, pmWalletType, pm.wallet_id);

              this.conn.prepare(`
                INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, created_at, branch_id)
                VALUES ('in', ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), ?)
              `).run(
                pmAmount,
                `repair_part_sale_${movementId}`,
                `بيع قطعة غيار: ${part.name} - ${quantity} قطعة (${pm.method})`,
                pmWalletType,
                pmWalletId,
                sellerId,
                sellerUsername,
                this._branch()
              );
            });
          } else {
            // حالة الدفع الواحد (بدون payment_methods array)
            const walletType = walletTypeMap[paymentMethod] || 'cash';
            const walletId = ensureLedgerWalletId(this.conn, walletType, null);

            this.conn.prepare(`
              INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, created_at, branch_id)
              VALUES ('in', ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'), ?)
            `).run(
              paidAmount,
              `repair_part_sale_${movementId}`,
              `بيع قطعة غيار: ${part.name} - ${quantity} قطعة (${paymentMethod})`,
              walletType,
              walletId,
              sellerId,
              sellerUsername,
              this._branch()
            );
          }
        }

        const remaining = totalPrice - paidAmount;
        return { sale_id: movementId, remaining };
      });

      return {
        ok: true,
        sale_id: Number(txResult.sale_id),
        part_name: part.name,
        quantity,
        total_price: totalPrice,
        paid_amount: paidAmount,
        remaining: txResult.remaining,
        profit,
      };
    } catch (error) {
      console.error('[REPAIR-PART-SALE] Error:', error);
      if (error instanceof SupplierNotFoundError) throw error;
      if (error instanceof PartSaleError) throw error;
      throw new PartSaleError('فشل بيع قطعة الغيار: ' + error.message, 400);
    }
  }

  /** `resolveVat` — db.js:497: الضريبة جزء من الإجمالي، والمعدل من الدولة/الإعداد. */
  _resolveVat(sent, gross) {
    const dp = this._dp();
    const g = Math.max(0, Number(gross) || 0);
    const v = roundMoney(Number(sent) || 0, dp);
    const rate = Number(country.vatRate(this.conn)) || 0;
    if (!(v > 0) || !(g > 0) || !(rate > 0)) return { vat: 0, rate: 0 };
    const expected = roundMoney(g * rate / (100 + rate), dp);
    const vat = Math.abs(v - expected) <= 0.05 ? v : expected;
    return { vat: Math.min(vat, g), rate };
  }

  invoiceDetail(invoiceNo, url) {
    const invoice = this.conn.prepare(`
      SELECT ri.*, rt.ticket_no, rt.customer_name, rt.customer_phone,
             rt.device_category, rt.device_brand, rt.device_model,
             rt.imei_or_serial, rt.issue_description, rt.accessories_received,
             c.name as client_name, c.phone as client_phone, c.address
      FROM repair_invoices ri
      JOIN repair_tickets rt ON ri.ticket_id = rt.id AND rt.branch_id = ri.branch_id
      LEFT JOIN clients c ON rt.client_id = c.id AND c.branch_id = rt.branch_id
      WHERE ${this._scope('ri', url)} AND ri.invoice_no = ?
    `).get(invoiceNo);
    if (!invoice) throw new NotFoundError('repairs/invoices', invoiceNo, 'الفاتورة غير موجودة');
    const items = this.conn.prepare('SELECT * FROM repair_invoice_items WHERE invoice_id = ? ORDER BY type, id').all(invoice.id);
    return { invoice, items };
  }
}

module.exports = {
  RepairBackend,
  PartSaleError,
  DATE_RE,
  STRIP_PHONE,
};
