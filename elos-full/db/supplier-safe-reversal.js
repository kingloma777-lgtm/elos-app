const { roundMoney } = require('./money');
// db/supplier-safe-reversal.js — مسح حركة مورد من الخزنة بيعكسها على دفتر المورد
//
// 🔴 البق (ورقة الموظفين 2026-11-01): «لو مسحت سداد مورد من الخزنة الفلوس مش
//    بترجع للمورد تاني». مسح الحركة من الخزنة كان soft-delete للصف بس، وقيد
//    الدفتر (supplier_transactions) والرصيد المخزّن (suppliers.balance) بيفضلوا
//    زي ما هم: الخزنة رجعلها المبلغ والمورد لسه شايفه مستلمه.
//
// ليه العملاء مش محتاجين ده: رصيد العميل مشتق من safe_transactions نفسها
// (`deleted_at IS NULL`)، فمسح الحركة بيرجّع الدين لوحده. المورد رصيده من
// دفتره هو، ومفيش ربط بين صف الخزنة وصف الدفتر (reference_id في الخزنة = id
// المورد مش القيد). عشان كده بنكتب **قيد عكسي** بدل ما ندوّر على القيد الأصلي
// ونمسحه: الكشف بيحكي القصة (سداد ثم إلغاؤه) والمشتق = المخزّن بالبناء.
//
// الإشارات في stats.supplierBalanceSQL: adjustment بإشارته.
//   سداد/صرف لمورد (supplier_payment)  → المستحق رجع يزيد  → adjustment +المبلغ
//   قبض من مورد (supplier_receipt)       → المستحق رجع يقل   → adjustment −المبلغ

const REVERSIBLE = {
  supplier_payment: { sign: +1, label: 'إلغاء سداد — اتمسح من الخزنة' },
  supplier_receipt: { sign: -1, label: 'إلغاء قبض — اتمسح من الخزنة' },
};

/**
 * يعكس أثر حركة خزنة اتمسحت على دفتر المورد. لازم يتنادى جوه نفس الـtransaction
 * بتاعة المسح. بيرجّع {supplier_id, amount, balance_after} أو null لو الحركة
 * مش حركة مورد.
 * التكرار آمن: لو الحركة دي اتعكست قبل كده (reference_id = id الحركة) مابيعملش حاجة.
 */
function reverseSupplierSafeTx(db, row, deletedBy) {
  const rule = row && REVERSIBLE[row.reference_type];
  if (!rule || !row.reference_id) return null;
  const amount = roundMoney(Math.abs(Number(row.amount) || 0));
  if (!(amount > 0)) return null;

  const done = db.prepare(`SELECT 1 FROM supplier_transactions WHERE reference_type = 'safe_tx_delete' AND reference_id = ?`).get(row.id);
  if (done) return null;

  const supplier = db.prepare(`SELECT id, balance FROM suppliers WHERE id = ?`).get(row.reference_id);
  if (!supplier) return null;

  const signed = rule.sign * amount;
  const before = Number(supplier.balance) || 0;
  const after = roundMoney(before + signed);
  db.prepare(`UPDATE suppliers SET balance = ? WHERE id = ?`).run(after, supplier.id);
  db.prepare(`
    INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after,
      reference_type, reference_id, payment_method, notes, created_by)
    VALUES (?, 'adjustment', ?, ?, ?, 'safe_tx_delete', ?, ?, ?, ?)
  `).run(supplier.id, signed, before, after, row.id, (row.wallet_type && row.wallet_type !== 'cash') ? 'transfer' : 'cash',
         `${rule.label} (حركة #${row.id})`, deletedBy || 'system');
  return { supplier_id: supplier.id, amount: signed, balance_after: after };
}

module.exports = { reverseSupplierSafeTx, REVERSIBLE };

