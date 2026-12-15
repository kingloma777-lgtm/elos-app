'use strict';

/**
 * 🧾 توزيع دفعة العميل على تذاكر الصيانة — منقول حرفًا من
 * `D:\elos-full\db\repair-allocations.js` (151 سطرًا).
 *
 * 🔴 المشكلة التي يحلّها: عميل عليه ٣ تذاكر صيانة، الكاشير يستلم منه من كشف
 *    الحساب في صفحة العملاء، ويرجع «استلام دفعة» في الصيانة يلاقي التذاكر لسه
 *    عليها نفس الفلوس. السبب: «المتبقي» على التذكرة بيتحسب من `repair_payments`
 *    بس، وتحصيل الكشف بيكتب `client_payment` في الخزنة أو الدرج من غير ربط
 *    بأي تذكرة. رصيد العميل الإجمالي كان صح، بس التذاكر بتفضل مفتوحة
 *    والكاشير ممكن يحصّل مرتين.
 *
 * 🔑 ليه جدول توزيعات ومش صف في `repair_payments`: `repair_payments` بتقعد في
 *    «صندوق الصيانة» لحد تقفيل يومية الصيانة وبعدين تنزل الخزنة، وتحصيل الكشف
 *    نزل الخزنة/الدرج خلاص — لو كتبناه هناك الفلوس هتتحسب مرتين (التقفيلة +
 *    الموقف المالي + رصيد العميل). التوزيعات **ربط بس، مش فلوس**:
 *      · بتدخل في «المتبقي» على التذكرة (القائمة، الدفع، الفاتورة، النقاط).
 *      · **مابتدخلش** في `clientBalanceSQL` ولا كشف العميل ولا الحسابات العامة —
 *        التحصيل بيتطرح هناك أصلًا كـ`client_payment`، ودخولها = طرح مرتين.
 *      · مسح حركة الخزنة الأصلية بيلغي توزيعها تلقائيًا (فلتر `deleted_at`).
 *
 * القرار (أسامة 2026-11-01): التوزيع الأقدم الأول، والكاشير يقدر يحدد بنفسه.
 * المدفوعات القديمة قبل التحديث **مابتتوزعش** — التوزيع بيبدأ من بعد التحديث.
 *
 * ⚠️ فرق تقني واحد: `roundMoney` عندنا يطلب `dp` صراحةً، فكل دالة تستقبله من
 * `moneyDp(db)` عند النداء بدل افتراضي داخلي. لا فرق في النتيجة.
 */

const { roundMoney, moneyDp, moneyEpsilon } = require('./money');
const { deleteWithTombstones } = require('./cloud-tombstones');

/** صافي التذكرة بعد الخصم — نفس معادلة `clientBalanceSQL` بالحرف */
function ticketNetSQL(A) {
  return `(CASE
      WHEN ${A}.discount_type = 'percentage' AND COALESCE(${A}.discount_value, 0) > 0
        THEN COALESCE(${A}.total_cost, ${A}.package_price, 0) * (1 - MIN(${A}.discount_value, 100) / 100.0)
      WHEN ${A}.discount_type = 'fixed' AND COALESCE(${A}.discount_value, 0) > 0
        THEN MAX(0, COALESCE(${A}.total_cost, ${A}.package_price, 0) - ${A}.discount_value)
      ELSE COALESCE(${A}.total_cost, ${A}.package_price, 0)
    END)`;
}

/** المدفوع على التذكرة مباشرةً (`repair_payments`) */
function ticketDirectPaidSQL(A) {
  return `COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
    FROM repair_payments rp WHERE rp.ticket_id = ${A}.id), 0)`;
}

/** المتوزّع على التذكرة من تحصيلات الكشف الحيّة */
function ticketAllocatedSQL(A) {
  return `COALESCE((SELECT SUM(cpa.amount) FROM client_payment_allocations cpa
    WHERE cpa.ticket_id = ${A}.id
      AND (cpa.source <> 'safe' OR EXISTS (SELECT 1 FROM safe_transactions cst
            WHERE cst.id = cpa.source_id AND cst.deleted_at IS NULL))), 0)`;
}

/** نفس اللي فوق لتذكرة واحدة بالـid */
function ticketAllocated(db, ticketId) {
  return roundMoney(
    Number(db.prepare(`SELECT ${ticketAllocatedSQL('t')} AS a FROM (SELECT ? AS id) t`).get(ticketId).a) || 0,
    moneyDp(db)
  );
}

/**
 * تذاكر العميل المفتوحة اللي عليها باقي، الأقدم الأول. الفلاتر نفس فلاتر دين
 * الصيانة في `clientBalanceSQL` بالظبط: التذكرة اللي مش داخلة رصيد العميل
 * (`ledger_defer` قبل التسليم، ملغية، مستردة) مايتوزّعش عليها.
 */
function openTickets(db, clientId, excludeTicketId) {
  const dp = moneyDp(db);
  const eps = moneyEpsilon(dp);
  return db.prepare(`
    SELECT rt.id, rt.ticket_no, rt.created_at, rt.branch_id,
      ROUND(${ticketNetSQL('rt')} - ${ticketDirectPaidSQL('rt')} - ${ticketAllocatedSQL('rt')}, ${dp}) AS remaining
    FROM repair_tickets rt
    WHERE rt.client_id = ? AND rt.status NOT IN ('cancelled','refunded')
      AND COALESCE(rt.cancel_pending, 0) = 0
      AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')
    ORDER BY rt.created_at ASC, rt.id ASC
  `).all(clientId).filter((t) => t.remaining > eps && t.id !== excludeTicketId);
}

/**
 * يوزّع تحصيل الكشف على تذاكر الصيانة. لازم يتنادى جوه نفس الـtransaction
 * بتاعة التحصيل، بعد كتابة صف الخزنة/الدرج.
 *   `plan`: `[{ticket_id, amount}]` لو الكاشير حدد بنفسه، وإلا الأقدم الأول.
 *   الباقي بعد التذاكر بيفضل على حساب العميل العام (فواتير الأجهزة وغيره).
 * بيرجّع `[{ticket_id, ticket_no, amount}]`.
 */
function allocateClientPayment(db, { clientId, amount, source, sourceId, plan, createdBy, excludeTicketId }) {
  if (!clientId || !sourceId || !['safe', 'cash_ledger'].includes(source)) return [];
  const dp = moneyDp(db);
  const eps = moneyEpsilon(dp);
  const r2 = (n) => roundMoney(Number(n) || 0, dp);

  let left = r2(amount);
  if (!(left > 0)) return [];
  const open = openTickets(db, clientId, excludeTicketId);
  if (!open.length) return [];

  const rows = [];
  if (Array.isArray(plan)) {
    const byId = new Map(open.map((t) => [t.id, t]));
    for (const p of plan) {
      const want = r2(p && p.amount);
      if (!(want > 0)) continue;
      const t = byId.get(Number(p.ticket_id));
      if (!t) throw new Error('تذكرة مش مفتوحة على العميل ده أو مالهاش باقي');
      if (want - t.remaining > eps) throw new Error(`المبلغ على تذكرة #${t.ticket_no} أكبر من الباقي عليها (${t.remaining})`);
      if (want - left > eps) throw new Error('التوزيع على التذاكر أكبر من المبلغ المستلم');
      rows.push({ t, amount: want });
      left = r2(left - want);
    }
  } else {
    for (const t of open) {
      if (!(left > eps)) break;
      const slice = r2(Math.min(left, t.remaining));
      rows.push({ t, amount: slice });
      left = r2(left - slice);
    }
  }

  const ins = db.prepare(`
    INSERT INTO client_payment_allocations (client_id, ticket_id, amount, source, source_id, created_by, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, 1))
  `);
  const ev = db.prepare("INSERT INTO repair_events (ticket_id, event_type, note, created_by) VALUES (?, 'payment', ?, ?)");
  for (const { t, amount: a } of rows) {
    ins.run(clientId, t.id, a, source, sourceId, createdBy || 'system', t.branch_id);
    ev.run(t.id, `دفع ${a} من حساب العميل (تحصيل من الكشف)`, createdBy || 'system');
  }
  return rows.map(({ t, amount: a }) => ({ ticket_id: t.id, ticket_no: t.ticket_no, amount: a }));
}

/**
 * التذكرة اتلغت/اترجعت/اتمسحت: التحصيل اللي كان نازل عليها بيتنقل على باقي
 * تذاكر العميل المفتوحة (الأقدم الأول)، واللي يفضل بيبقى رصيد دائن للعميل.
 * من غيره التحصيل يفضل محبوس على تذكرة ميتة والتذاكر التانية باين عليها باقي
 * والعميل في الحقيقة دافع. مفيش فلوس بتتحرك: رصيد العميل مابيقراش التوزيعات
 * أصلًا. لازم يتنادى جوه transaction العملية.
 */
function releaseTicketAllocations(db, ticketId, createdBy) {
  const rows = db.prepare(`
    SELECT cpa.* FROM client_payment_allocations cpa
    WHERE cpa.ticket_id = ?
      AND (cpa.source <> 'safe' OR EXISTS (SELECT 1 FROM safe_transactions cst
            WHERE cst.id = cpa.source_id AND cst.deleted_at IS NULL))
  `).all(ticketId);
  if (!rows.length) return [];
  // ☁️ التوزيعات بقت بتترفع (`sync_client_payment_allocations`) → الحذف بشاهد سحابة
  deleteWithTombstones(db, 'client_payment_allocations', 'ticket_id = ?', ticketId);
  const moved = [];
  for (const r of rows) {
    moved.push(...allocateClientPayment(db, {
      clientId: r.client_id,
      amount: r.amount,
      source: r.source,
      sourceId: r.source_id,
      createdBy,
      excludeTicketId: ticketId,
    }));
  }
  return moved;
}

module.exports = {
  ticketNetSQL,
  ticketDirectPaidSQL,
  ticketAllocatedSQL,
  ticketAllocated,
  openTickets,
  allocateClientPayment,
  releaseTicketAllocations,
};
