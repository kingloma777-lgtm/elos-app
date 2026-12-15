'use strict';

/**
 * تسوية مرتجع التوريد مع المورد — منقول حرفًا من `elos-full/db/supplier-return.js`.
 *
 * 🔑 القاعدة: المرتجع يخصم من **الآجل المتبقي على نفس الفاتورة/التوريدة**
 *    أولًا، والباقي فقط هو ما كان مدفوعًا فعلًا ويستحق استردادًا (كاش/محفظة/
 *    بنك) أو يُسجَّل رصيدًا دائنًا. قبل ذلك كان الحساب على رصيد المورد
 *    الإجمالي: فاتورة آجل بالكامل + رصيد مخزَّن صفر ⇒ السيرفر يكتب «قبض من
 *    المورد» ويُودع في الخزنة فلوسًا لم تُدفع أصلًا (2026-09-15).
 *
 * الإشارات في دفتر المورد: «مرتجع» موجب ويخصم، «قبض» موجب ويزيد — فالاسترداد
 * النقدي = مرتجع + قبض بنفس القيمة (صافي صفر على المخزَّن)، وخصم الدين/الرصيد
 * الدائن = مرتجع فقط.
 */

const { roundMoney, moneyDp } = require('./money');

/** التقريب بعشرات العملة المضبوطة في الإعدادات — لا ٢ ثابتة. */
const r2 = (db, n) => roundMoney(Number(n) || 0, moneyDp(db));

/**
 * تقسيم قيمة المرتجع: `{debtPart}` يخصم من آجل المصدر، `{cashPart}` كان مدفوعًا.
 * `priorReturned` = قيمة المرتجعات السابقة من نفس المصدر (تأكل من الآجل أولًا).
 */
function splitReturn({ total, paid, priorReturned, refund }) {
  const unpaidLeft = Math.max(0, roundMoney((Number(total) || 0) - (Number(paid) || 0) - (Number(priorReturned) || 0), 2));
  const debtPart = roundMoney(Math.min(Number(refund) || 0, unpaidLeft), 2);
  const cashPart = roundMoney((Number(refund) || 0) - debtPart, 2);
  return { unpaidLeft, debtPart, cashPart };
}

/** فاتورة توريد (إكسسوارات أو قطع صيانة): المدفوع مخزَّن على الفاتورة نفسها */
function invoiceSource(db, invoiceId, priorReturned) {
  const inv = db.prepare('SELECT total_amount, paid_amount FROM purchase_invoices WHERE id = ?').get(invoiceId);
  if (!inv) return null;
  return {
    total: Number(inv.total_amount) || 0,
    paid: Number(inv.paid_amount) || 0,
    priorReturned: Number(priorReturned) || 0,
  };
}

/** توريد سريع إكسسوارات: المدفوع مخزَّن على الحركة (`paid_amount`) */
function accessoryQuickSource(db, movementId) {
  const mv = db.prepare('SELECT total_price, paid_amount, payment_method FROM accessory_movements WHERE id = ?').get(movementId);
  if (!mv) return null;
  const priorReturned = db.prepare(`
    SELECT COALESCE(SUM(ABS(total_price)), 0) AS t FROM accessory_movements
    WHERE type = 'return' AND reference_type IN ('quick_return', 'purchase_return') AND reference_id = ?
  `).get(movementId).t || 0;
  const paid = mv.payment_method === 'deferred' ? 0 : (Number(mv.paid_amount) || 0);
  return { total: Number(mv.total_price) || 0, paid, priorReturned };
}

/** المرتجعات السابقة من فاتورة إكسسوارات */
function accessoryInvoicePriorReturned(db, invoiceId) {
  return db.prepare(`
    SELECT COALESCE(SUM(ABS(total_price)), 0) AS t FROM accessory_movements
    WHERE type = 'return' AND reference_type = 'invoice_return' AND reference_id = ?
  `).get(invoiceId).t || 0;
}

/**
 * توريد سريع قطع صيانة: الحركة ليس فيها عمود مدفوع — الإجمالي والسداد من دفتر
 * المورد (قيد `purchase` + قيد `payment` بنفس المرجع). ومن غير مورد التوريد
 * نقدي كله.
 */
function partsQuickSource(db, movementId) {
  const mv = db.prepare('SELECT qty, unit_cost, supplier_id FROM repair_parts_movements WHERE id = ?').get(movementId);
  if (!mv) return null;
  const led = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN type = 'purchase' THEN amount ELSE 0 END), 0) AS total,
           COALESCE(SUM(CASE WHEN type = 'payment' THEN ABS(amount) ELSE 0 END), 0) AS paid,
           COUNT(CASE WHEN type = 'purchase' THEN 1 END) AS n
    FROM supplier_transactions WHERE reference_type = 'repair_parts_purchase' AND reference_id = ?
  `).get(movementId);
  const lineTotal = r2(db, Math.abs(Number(mv.qty) || 0) * (Number(mv.unit_cost) || 0));
  const total = led.n > 0 ? Number(led.total) || 0 : lineTotal;
  const paid = led.n > 0 ? Number(led.paid) || 0 : total; // لا قيد مورد = توريد نقدي
  return { total, paid, priorReturned: partsPriorReturned(db, 'quick_return', movementId) };
}

/** المرتجعات السابقة لقطع الصيانة من مصدر (فاتورة أو توريدة) */
function partsPriorReturned(db, refType, refId) {
  return db.prepare(`
    SELECT COALESCE(SUM(ABS(qty) * unit_cost), 0) AS t FROM repair_parts_movements
    WHERE reference_type = ? AND reference_id = ? AND qty < 0
  `).get(refType, refId).t || 0;
}

const WALLET_OF_OPTION = { refund_cash: 'cash', refund_wallet: 'mobile_wallet', refund_bank: 'bank' };
const OPTION_OF_WALLET = { cash: 'refund_cash', mobile_wallet: 'refund_wallet', bank: 'refund_bank' };
const WALLET_NAMES = { cash: 'كاش سائل', mobile_wallet: 'محفظة إلكترونية', bank: 'حساب بنكي' };
const SAFE_METHOD = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer' };

/**
 * حسم خيار التسوية للجزء المدفوع:
 *  · `settlement_option` صريح (refund_cash / refund_wallet / refund_bank / keep_credit)
 *  · وإلا النظام القديم: `refund_to_wallet` + `wallet_type` ⇒ استرداد على
 *    المحفظة هذه، أو رصيد دائن.
 */
function resolveOption({ settlementOption, refundToWallet, walletType }) {
  if (settlementOption && (settlementOption === 'keep_credit' || WALLET_OF_OPTION[settlementOption])) return settlementOption;
  if (refundToWallet) return OPTION_OF_WALLET[walletType] || 'refund_cash';
  return 'keep_credit';
}

/**
 * تنفيذ التسوية داخل معاملة المرتجع.
 * يعيد `{ creditPart, cashRefund, walletType, balanceBefore, balanceAfter }`.
 */
function applySupplierReturn(db, o) {
  const supplier = db.prepare('SELECT id, name, balance FROM suppliers WHERE id = ?').get(o.supplierId);
  if (!supplier) return null;
  const dp = moneyDp(db);
  const balanceBefore = Number(supplier.balance) || 0;
  const option = resolveOption(o);
  const walletType = WALLET_OF_OPTION[option] || o.walletType || 'cash';
  const cashRefund = option === 'keep_credit' ? 0 : roundMoney(o.cashPart, dp);
  const creditPart = roundMoney(o.debtPart + (option === 'keep_credit' ? o.cashPart : 0), dp);
  const refund = roundMoney(o.debtPart + o.cashPart, dp);

  const insTx = db.prepare(`
    INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'system')
  `);

  let balanceAfter = balanceBefore;
  const base = `مرتجع ${o.label}: ${o.itemsCount} صنف (${refund.toFixed(dp)} ج.م) - ${o.reason}`;

  // ① الجزء الذي يخصم من حساب المورد (آجل الفاتورة + الرصيد الدائن إن اختير)
  if (creditPart > 0) {
    balanceAfter = roundMoney(balanceBefore - creditPart, dp);
    db.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, o.supplierId);
    const tag = o.debtPart > 0 && creditPart > o.debtPart
      ? ` | خصم آجل ${roundMoney(o.debtPart, dp).toFixed(dp)} + رصيد دائن ${roundMoney(o.cashPart, dp).toFixed(dp)}`
      : (o.debtPart > 0 ? ' | خصم من الآجل' : ' | رصيد دائن');
    insTx.run(o.supplierId, 'return', creditPart, balanceBefore, balanceAfter, o.refType, o.refId, base + tag);
  }

  // ② الجزء المدفوع فعلًا والمورد يردّه: مرتجع + قبض (صافي صفر على الرصيد)
  //    + إيداع في الخزنة.
  if (cashRefund > 0) {
    insTx.run(o.supplierId, 'return', cashRefund, balanceAfter, balanceAfter, o.refType, o.refId,
      `${base} | استرداد ${WALLET_NAMES[walletType]}: ${cashRefund.toFixed(dp)} ج.م`);
    insTx.run(o.supplierId, 'receipt', cashRefund, roundMoney(balanceAfter - cashRefund, dp), balanceAfter, o.refType, o.refId,
      `استرداد ${WALLET_NAMES[walletType]} من المورد لمرتجع ${o.label}: ${cashRefund.toFixed(dp)} ج.م`);
    db.prepare(`
      INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
      VALUES ('deposit', ?, ?, ?, ?, ?, ?, ?, ?, 'system')
    `).run(cashRefund, o.safeCategory, `${o.safeDescription} - ${supplier.name} - ${WALLET_NAMES[walletType]}`,
      SAFE_METHOD[walletType] || 'cash', walletType, o.walletId || null, o.refType, o.refId);
  }

  return { option, creditPart, cashRefund, walletType, balanceBefore, balanceAfter };
}

module.exports = {
  splitReturn, resolveOption, applySupplierReturn,
  invoiceSource, accessoryQuickSource, accessoryInvoicePriorReturned, partsQuickSource, partsPriorReturned,
  WALLET_NAMES, SAFE_METHOD, WALLET_OF_OPTION,
};
