// db/repair-invoice-sync.js — فاتورة الصيانة بتمشي ورا التذكرة
//
// 🔑 المشكلة (النسر فون، 2026-10-15، حساب الفني يوسف عمرو): فاتورة الصيانة
//    بتتعمل مرة واحدة (أول ما التذكرة تتحول «جاري الإصلاح» أو «جاهز» أو من
//    زرار إصدار الفاتورة) وماكانتش بتتحدّث لو التكلفة اتغيّرت بعدها. وعمولة
//    الفني بتتحسب من `subtotal_labor` بتاع الفاتورة، فـ:
//      • فاتورة اتعملت والتكلفة صفر، والتكلفة بقت 300 → عمولة 0 بدل 150
//      • فاتورة على القطعة بس (80)، والأجرة 20 اتضافت بعدها → عمولة 0 بدل 10
//      • التكلفة نزلت من 250 لـ160 بعد الفاتورة → عمولة 125 بدل 80
//    والفاتورة نفسها كانت بتطبع وتدخل التقارير بإجمالي غير اللي العميل دفعه.
//
// القاعدة: نفس حساب إنشاء الفاتورة بالظبط (القطع بسعر البيع المسجّل على
// التذكرة، والأجرة = إجمالي التذكرة − القطع)، والخصم والضريبة اللي اتحطوا
// يدوي على الفاتورة بيفضلوا زي ما هم. رقم الفاتورة وتاريخها مابيتغيروش.

const { ticketAllocated } = require('./repair-allocations');
const PARTS_SQL = `
  SELECT rtp.id, rtp.qty, rtp.unit_price, rtp.unit_cost, rp.name AS part_name, rp.sell_price AS part_sell_price
  FROM repair_ticket_parts rtp
  JOIN repair_parts rp ON rtp.part_id = rp.id
  WHERE rtp.ticket_id = ? AND rtp.status IN ('reserved', 'consumed', 'deducted')
`;

const unitPriceOf = (part) => (part.unit_price && part.unit_price > 0
  ? part.unit_price
  : (part.part_sell_price && part.part_sell_price > 0 ? part.part_sell_price : part.unit_cost));

const r2 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

/**
 * بيرجّع فاتورة التذكرة على أرقامها الحالية. null لو مفيش فاتورة،
 * false لو كانت مظبوطة أصلاً، true لو اتعدّلت.
 */
function syncRepairInvoice(db, ticketId, opts = {}) {
  const inv = db.prepare(`SELECT * FROM repair_invoices WHERE ticket_id = ?`).get(ticketId);
  if (!inv) return null;
  const ticket = db.prepare(`SELECT total_cost FROM repair_tickets WHERE id = ?`).get(ticketId);
  if (!ticket) return null;

  const parts = db.prepare(PARTS_SQL).all(ticketId);
  const partsSubtotal = r2(parts.reduce((s, p) => s + p.qty * unitPriceOf(p), 0));
  const laborCost = r2(Math.max(0, (ticket.total_cost || 0) - partsSubtotal));
  const total = r2(laborCost + partsSubtotal - (inv.discount || 0) + (inv.tax || 0));

  const payments = db.prepare(`
    SELECT kind, amount, method, wallet_type, created_at FROM repair_payments
    WHERE ticket_id = ? ORDER BY created_at ASC
  `).all(ticketId);
  // 🔧 + تحصيل الكشف المتوزّع على التذكرة — نفس حساب إنشاء الفاتورة (db/repair-allocations.js)
  const paidTotal = r2(payments.reduce((s, p) => s + (p.kind === 'refund' ? -p.amount : p.amount), 0)
    + ticketAllocated(db, ticketId));
  const remaining = r2(Math.max(0, total - paidTotal));

  const same = r2(inv.subtotal_labor) === laborCost && r2(inv.subtotal_parts) === partsSubtotal
    && r2(inv.total) === total && r2(inv.paid_total) === paidTotal && r2(inv.remaining) === remaining;
  if (same) return false;

  db.prepare(`
    UPDATE repair_invoices
    SET subtotal_labor = ?, subtotal_parts = ?, total = ?, paid_total = ?, remaining = ?, payment_summary_json = ?
    WHERE id = ?
  `).run(laborCost, partsSubtotal, total, paidTotal, remaining,
    JSON.stringify(payments.map(p => ({ kind: p.kind, amount: p.amount, method: p.method, wallet_type: p.wallet_type, created_at: p.created_at }))),
    inv.id);

  // البنود من جديد بنفس شكل الإنشاء (أجرة + قطعة لكل صف)
  // 🌿 فرع البند = فرع الفاتورة صريح (مش trigger الختم) — جوه نافذة الترقيات
  //    (`applying = 1`، Migration 193) الختم مابيشتغلش والبند كان بياخد 1.
  // opts.onItems({ deleted, inserted }): مفاتيح البنود اللي اتشالت/اتضافت —
  //    الترقية بتقيّدها في صندوق الصادر بإيدها (الـtrigger مقفول برضه).
  const oldIds = opts.onItems
    ? db.prepare(`SELECT id FROM repair_invoice_items WHERE invoice_id = ? AND type IN ('labor', 'part')`).all(inv.id).map(r => r.id)
    : [];
  db.prepare(`DELETE FROM repair_invoice_items WHERE invoice_id = ? AND type IN ('labor', 'part')`).run(inv.id);
  const ins = db.prepare(`
    INSERT INTO repair_invoice_items (invoice_id, type, ref_id, name, qty, unit_price, line_total, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, (SELECT branch_id FROM sync_control WHERE id = 1), 1))
  `);
  const itemBranch = inv.branch_id == null ? null : inv.branch_id;
  const newIds = [];
  if (laborCost > 0) newIds.push(Number(ins.run(inv.id, 'labor', ticketId, 'أجرة الصيانة', 1, laborCost, laborCost, itemBranch).lastInsertRowid));
  for (const p of parts) {
    const up = unitPriceOf(p);
    newIds.push(Number(ins.run(inv.id, 'part', p.id, p.part_name, p.qty, up, r2(p.qty * up), itemBranch).lastInsertRowid));
  }
  if (opts.onItems) opts.onItems({ invoiceId: inv.id, deleted: oldIds, inserted: newIds });
  return true;
}

module.exports = { syncRepairInvoice };

