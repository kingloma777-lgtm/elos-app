'use strict';

/**
 * عكس آثار البيعة عند المرتجع — منقول من `elos-full`:
 *   · `reverseSalesCommission`  db.js:1094
 *   · `supplierSaleLedger(…, reverse:true)`  db.js:1792
 *   · `loyalty.reverseForSaleRef`  db/loyalty.js:371
 *
 * ⚠️ هذه الثلاثة **آثار جانبية للمال**، لا زينة: مرتجع بيعة بلا عكس عمولة
 *    البائع يجعل الموظف يقبض عمولة على بضاعة رجعت، وبلا عكس نقاط الولاء
 *    يجعل العميل يحتفظ بنقاط فاتورة ملغاة، وبلا عكس دفتر المورد يبقى دين
 *    المورد على حاله بعد أن استُلمت البضاعة.
 *
 * القاعدة الموروثة: **كلها لا تُفشل العملية** (`try/catch` داخلي عندهم).
 * أبقيناها لأن العكس فشله لا يجوز أن يمنع قبض المرتجع من العميل — لكنه
 * يُسجَّل في `console.warn` بنفس نصّ الأصل حتى لا يضيع.
 */

const { roundMoney, moneyDp } = require('./money');

/**
 * عكس عمولة البائع لبيع مرتجع — db.js:1094.
 *
 * يُكتب صف `entry_type='reversal'` بمبلغ سالب، ويُربط بالأصل عبر
 * `original_commission_id`. والمعكوس تراكمي: `alreadyReversed` يمنع تجاوز
 * أصل العمولة مع مرتجعات متتالية.
 *
 * @param {object} db
 * @param {object} o
 * @param {'device'|'accessory'|'repair_part'} o.saleType
 * @param {number} o.saleId
 * @param {number} o.fraction نسبة الجزء المرتجع (1 = كامل)
 * @param {string} [o.note]
 * @param {number} o.branchId فرع البيعة نفسها — لا فرع «العرض» ولا فرع الجلسة
 */
function reverseSalesCommission(db, { saleType, saleId, fraction = 1, note, branchId } = {}) {
  try {
    if (!(fraction > 0)) return 0;
    const f = Math.min(1, fraction);
    const branch = Number(branchId) || 1;
    const dp = moneyDp(db);

    const originals = db.prepare(`
      SELECT * FROM sales_commissions
      WHERE branch_id = ? AND sale_type = ? AND sale_id = ? AND entry_type = 'commission'
    `).all(branch, saleType, saleId);

    let total = 0;
    for (const c of originals) {
      const alreadyReversed = Number(db.prepare(`
        SELECT COALESCE(SUM(-commission_amount), 0) t FROM sales_commissions
        WHERE branch_id = ? AND entry_type = 'reversal' AND original_commission_id = ?
      `).get(branch, c.id).t) || 0;

      const remaining = roundMoney((Number(c.commission_amount) || 0) - alreadyReversed, dp);
      if (remaining <= 0) continue;

      const revAmount = Math.min(remaining, roundMoney((Number(c.commission_amount) || 0) * f, dp));
      if (revAmount <= 0) continue;

      db.prepare(`
        INSERT INTO sales_commissions (employee_id, employee_name, user_id, invoice_number, sale_type, sale_id, profit_base, commission_pct, commission_amount, entry_type, original_commission_id, status, note, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'reversal', ?, 'pending', ?, ?)
      `).run(
        c.employee_id, c.employee_name, c.user_id, c.invoice_number, saleType, saleId,
        -roundMoney((Number(c.profit_base) || 0) * f, dp), c.commission_pct, -revAmount,
        c.id, note || 'عكس عمولة - مرتجع', branch
      );
      total += revAmount;
    }
    return total;
  } catch (e) {
    console.warn('[SALES-COMM] reverse failed:', e.message);
    return 0;
  }
}

/**
 * عكس نقاط الولاء المكتسبة على مرجع — db/loyalty.js:371.
 *
 * يُكتب صف `kind='reverse'` بنقاط سالبة لكل عميل، تراكميًا: المتبقي غير
 * المعكوس = المكتسب − المعكوس. والمرتجع الجزئي يأخذ `floor(earned × f)`.
 *
 * @returns {number} مجموع النقاط المعكوسة
 */
function reverseLoyaltyForRef(db, { refType, refId, fraction = 1, note, userId, username } = {}) {
  try {
    if (!(fraction > 0)) return 0;
    const f = Math.min(1, Number(fraction) || 0);
    const ref = String(refId);

    const rows = db.prepare(`
      SELECT client_id, COALESCE(SUM(points), 0) AS pts FROM loyalty_transactions
      WHERE kind = 'earn' AND ref_type = ? AND ref_id = ?
      GROUP BY client_id
    `).all(refType, ref);

    let total = 0;
    for (const row of rows) {
      const earned = Number(row.pts) || 0;
      if (earned <= 0) continue;

      const alreadyReversed = Number(db.prepare(`
        SELECT COALESCE(SUM(-points), 0) AS pts FROM loyalty_transactions
        WHERE kind = 'reverse' AND ref_type = ? AND ref_id = ? AND client_id = ?
      `).get(refType, ref, row.client_id).pts) || 0;

      const remaining = earned - alreadyReversed;
      if (remaining <= 0) continue;

      const toReverse = f >= 1 ? remaining : Math.min(remaining, Math.floor(earned * f));
      if (toReverse <= 0) continue;

      db.prepare(`
        INSERT INTO loyalty_transactions
          (client_id, kind, points, ref_type, ref_id, note, user_id, username)
        VALUES (?, 'reverse', ?, ?, ?, ?, ?, ?)
      `).run(row.client_id, -toReverse, refType, ref, note || 'عكس نقاط - مرتجع',
        userId || null, username || null);
      total += toReverse;
    }
    return total;
  } catch (e) {
    console.warn('[LOYALTY] reverseForSaleRef failed:', e.message);
    return 0;
  }
}

/**
 * عكس قيد بيع للمورد — `supplierSaleLedger({…, reverse:true})`، db.js:1792.
 *
 * البيع للمورد زاد رصيده بالآجل؛ فمرتجع البيع ينقصه بنفس المبلغ، بقيد
 * `type='sale_return'` ونفس المرجع `pos_sale_return`. لا يمسّ إلا الآجل:
 * المدفوع للمورد لا يُردّ من هذا المسار.
 */
function reverseSupplierSale(db, { supplierId, amount, refType, refId, note, user } = {}) {
  const dp = moneyDp(db);
  const amt = roundMoney(Number(amount) || 0, dp);
  if (!(amt > 0)) return null;

  const sup = db.prepare('SELECT id, name, balance FROM suppliers WHERE id = ?').get(supplierId);
  if (!sup) throw new Error('supplier_not_found');

  const before = roundMoney(Number(sup.balance) || 0, dp);
  const after = roundMoney(before + amt, dp);

  db.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, supplierId);
  db.prepare(`
    INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after,
      reference_type, reference_id, notes, created_by)
    VALUES (?, 'sale_return', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    supplierId, amt, before, after,
    refType || 'pos_sale_return', refId || null,
    note || 'مرتجع بيعة للمورد', user || 'system'
  );
  return { before, after, amount: amt };
}

module.exports = { reverseSalesCommission, reverseLoyaltyForRef, reverseSupplierSale };
