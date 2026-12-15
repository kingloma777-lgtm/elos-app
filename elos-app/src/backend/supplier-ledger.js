'use strict';

/**
 * 🛒 دفتر بيع المورد — `supplierBuyerOr400` · `supplierSaleLedger`
 * منقولان حرفيًا من `db.js:1780-1815` (Migration 159).
 *
 * البيع للمورد: بدل ما يعمل دين على عميل، بيقلّل اللي إحنا مدينين للمورد
 * بقيد واحد على `supplier_transactions` (`type='sale'`، والمرتجع
 * `sale_return` بقيد مضاد — لا يُعدَّل القيد الأصلي).
 *
 * `markTableModified` (محرّك المزامنة) غير موجود في هذه الشريحة — يُستدعى
 * بلا أثر، كما في بقية الوحدات.
 */

const { roundMoney, moneyDp } = require('./money');

const markTableModified = () => {};

/** خطأ «المورد غير موجود» — الأصل يرميه كـ`Response` نصّي 404. */
class SupplierNotFoundError extends Error {
  constructor(message = 'المورد غير موجود أو غير نشط', status = 404) {
    super(message);
    this.name = 'SupplierNotFoundError';
    this.status = status;
  }
}

/** `supplierBuyerOr400(supplierId)` — db.js:1780 */
function supplierBuyerOr400(db, supplierId) {
  if (!supplierId) return null;
  const sup = db.prepare(
    'SELECT id, name, balance FROM suppliers WHERE id = ? AND COALESCE(is_active, 1) = 1 AND deleted_at IS NULL'
  ).get(supplierId);
  if (!sup) throw new SupplierNotFoundError();
  return sup;
}

/** `supplierSaleLedger({…, reverse})` — db.js:1792 */
function supplierSaleLedger(db, { supplierId, amount, invoiceNumber, refType, refId, note, user, reverse } = {}) {
  const dp = moneyDp(db);
  const amt = roundMoney(Number(amount || 0), dp);
  if (!(amt > 0)) return null;
  const sup = db.prepare('SELECT id, name, balance FROM suppliers WHERE id = ?').get(supplierId);
  if (!sup) throw new Error('supplier_not_found');
  const before = roundMoney(Number(sup.balance) || 0, dp);
  const after = roundMoney(reverse ? before + amt : before - amt, dp);

  db.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, supplierId);
  db.prepare(`
    INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after,
      reference_type, reference_id, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    supplierId, reverse ? 'sale_return' : 'sale', amt, before, after,
    refType || (reverse ? 'pos_sale_return' : 'pos_sale'), refId || null,
    note || `${reverse ? 'مرتجع بيعة' : 'بيع'} للمورد${invoiceNumber ? ' - فاتورة ' + invoiceNumber : ''}`,
    user || 'system'
  );
  markTableModified('suppliers');
  markTableModified('supplier_transactions');
  return { before, after, amount: amt };
}

module.exports = { supplierBuyerOr400, supplierSaleLedger, SupplierNotFoundError, markTableModified };
