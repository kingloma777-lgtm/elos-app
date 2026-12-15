// db/repair-commission-resync.js — عمولة الفني بتمشي ورا التذكرة بعد التسليم
//
// 🔑 المشكلة (عميل «شارع العطار»، 2026-11-21، الفني ميلاد العربي 65%): العمولة
//    كانت بتتسجل **مرة واحدة** لحظة تحويل التذكرة لـ«تم التسليم»، ولو المبلغ
//    وقتها صفر مابيتكتبش قيد. والمحل بيسلّم الأول وبعدين يحدد التكلفة (أو
//    يعيّن الفني) من جوه التذكرة:
//      • استلام → تسليم على طول والتكلفة 0 → «تحديد التكلفة 1500» بعدها
//        → الفاتورة اتحدّثت (repair-invoice-sync) بس العمولة فضلت مش موجودة
//      • تسليم من غير فني → الفني اتعيّن بعد التسليم → مفيش عمولة
//    النتيجة: 13 تذكرة مُسلّمة، 6 بس ليهم عمولة.
//
// القاعدة: نفس حساب التسليم بالظبط (أجرة الفاتورة بعد خصم التذكرة وخصم
// الفاتورة × نسبة الموظف). بيتنادى بعد تعديل التكلفة أو الفني على تذكرة
// عدّت وقت الاحتساب (مُسلّمة، أو جاهزة لو إعداد المحل «عند الجاهزية»):
//   • مفيش قيد            → يتسجّل
//   • قيد معلّق ومش محجوز  → يتظبط على الرقم/الفني الجديد
//   • قيد اتصرف أو محجوز في مرتب → مايتلمسش (القرار للمدير)
// نظام التارجت بالعدد مش هنا — قيده بيتكتب وقت التسليم حتى لو المبلغ صفر.

const { syncRepairInvoice } = require('./repair-invoice-sync');
const { moneyDp, roundMoney } = require('./money');

const TECH_COLS = `id, name, repair_commission_pct, repair_incentive_mode, repair_target_count`;

function techOf(db, ticket) {
  let emp = ticket.assigned_tech_id
    ? db.prepare(`SELECT ${TECH_COLS} FROM employees WHERE id = ?`).get(ticket.assigned_tech_id)
    : null;
  if (!emp && ticket.assigned_tech_name) {
    emp = db.prepare(`
      SELECT ${TECH_COLS} FROM employees
      WHERE COALESCE(branch_id, 0) = COALESCE(?, 0) AND TRIM(name) = TRIM(?) COLLATE NOCASE AND status = 'active'
    `).get(ticket.branch_id, ticket.assigned_tech_name);
  }
  return emp || null;
}

/** أجرة الصيانة بعد الخصم — نفس معادلة التسليم (الفاتورة لازم تكون متحدّثة). */
function commissionBaseOf(db, ticket) {
  const inv = db.prepare(
    `SELECT subtotal_labor, subtotal_parts, discount FROM repair_invoices WHERE ticket_id = ?`
  ).get(ticket.id);
  let laborBase = 0, partsBase = 0;
  const invDiscount = inv ? (inv.discount || 0) : 0;
  if (inv) {
    laborBase = inv.subtotal_labor || 0;
    partsBase = inv.subtotal_parts || 0;
  } else {
    const fbParts = db.prepare(`
      SELECT rtp.qty, rtp.unit_price, rp.sell_price AS part_sell_price, rtp.unit_cost
      FROM repair_ticket_parts rtp JOIN repair_parts rp ON rtp.part_id = rp.id
      WHERE rtp.ticket_id = ? AND rtp.status IN ('consumed','deducted','reserved')
    `).all(ticket.id);
    partsBase = fbParts.reduce((s, pt) => {
      const up = pt.unit_price > 0 ? pt.unit_price : (pt.part_sell_price > 0 ? pt.part_sell_price : pt.unit_cost);
      return s + (pt.qty * up);
    }, 0);
    laborBase = Math.max(0, (ticket.total_cost || 0) - partsBase);
  }
  const grossTotal = laborBase + partsBase;
  const dv = ticket.discount_value || 0;
  let base = laborBase;
  if (ticket.discount_type === 'percentage' && dv > 0) {
    base = laborBase * (1 - Math.min(dv, 100) / 100);
  } else if (ticket.discount_type === 'fixed' && dv > 0 && grossTotal > 0) {
    base = Math.max(0, laborBase - Math.min(dv, grossTotal) * (laborBase / grossTotal));
  }
  if (invDiscount > 0 && grossTotal > 0) {
    base = Math.max(0, base - Math.min(invDiscount, grossTotal) * (laborBase / grossTotal));
  }
  return roundMoney(base);
}

const amountOf = (base, pct) => (moneyDp() === 3
  ? Math.round(base * pct * 10) / 1000
  : Math.round(base * pct) / 100);

/**
 * بيرجّع عمولة التذكرة على أرقامها الحالية.
 * opts.timing: 'delivered' (الافتراضي) | 'ready' — إعداد repairCommissionTiming
 * opts.insertOnly: يسجّل الناقص بس ومايعدّلش قيد موجود (للميجريشن)
 * بيرجّع: null (مش مطلوب) | 'inserted' | 'updated' | false (مظبوطة/متسابة)
 */
function resyncTicketCommission(db, ticketId, opts = {}) {
  const ticket = db.prepare(`SELECT * FROM repair_tickets WHERE id = ?`).get(ticketId);
  if (!ticket) return null;
  const due = ticket.status === 'delivered'
    || (opts.timing === 'ready' && ticket.status === 'ready' && !ticket.cancel_pending);
  if (!due) return null;

  const emp = techOf(db, ticket);
  if (!emp) return null;
  const targetMode = emp.repair_incentive_mode === 'target' && (emp.repair_target_count || 0) > 0;
  if (targetMode || !(emp.repair_commission_pct > 0)) return null;

  syncRepairInvoice(db, ticketId, { onItems: opts.onItems });
  const base = commissionBaseOf(db, ticket);
  const amount = amountOf(base, emp.repair_commission_pct);

  const existing = db.prepare(`
    SELECT * FROM technician_commissions
    WHERE ticket_id = ? AND entry_type = 'commission' AND status != 'reversed' ORDER BY id LIMIT 1
  `).get(ticketId);

  if (!existing) {
    if (!(amount > 0)) return false;
    // 🌿 الفرع صريح = فرع التذكرة. ماينفعش نعتمد على trigger الختم: شرطه
    //    `applying = 0`، وMigration 193 بتنادينا جوه نافذة الترقيات فالقيد كان
    //    بياخد الافتراضي 1 على جهاز فرع 2 → حارس الملكية يرفض أي تعديل بعدها.
    const info = db.prepare(`
      INSERT INTO technician_commissions (employee_id, employee_name, ticket_id, ticket_no, ticket_cost, commission_base, commission_pct, commission_amount, entry_type, status, note, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'commission', 'pending', ?, COALESCE(?, (SELECT branch_id FROM sync_control WHERE id = 1), 1))
    `).run(emp.id, emp.name, ticketId, ticket.ticket_no, (ticket.total_cost || 0), base,
      emp.repair_commission_pct, amount, opts.note || 'سُجّلت بعد التسليم (التكلفة/الفني اتحددوا بعده)',
      ticket.branch_id == null ? null : ticket.branch_id);
    if (opts.onInsert) opts.onInsert(Number(info.lastInsertRowid));
    return 'inserted';
  }

  if (opts.insertOnly) return false;
  if (existing.status !== 'pending' || existing.applied_salary_id) return false;
  const sameEmp = existing.employee_id === emp.id;
  if (sameEmp && Math.abs((existing.commission_amount || 0) - amount) <= 0.005) return false;
  db.prepare(`
    UPDATE technician_commissions
    SET employee_id = ?, employee_name = ?, commission_pct = ?, commission_base = ?, commission_amount = ?,
        ticket_cost = ?, note = COALESCE(note,'') || ' | عُدِّلت بعد التسليم'
    WHERE id = ?
  `).run(emp.id, emp.name, emp.repair_commission_pct, base, amount, (ticket.total_cost || 0), existing.id);
  return 'updated';
}

module.exports = { resyncTicketCommission, commissionBaseOf };

