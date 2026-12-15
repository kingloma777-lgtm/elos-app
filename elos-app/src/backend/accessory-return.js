'use strict';

/**
 * إرجاع إكسسوار مباع — `POST /accessory-return`.
 *
 * المرجع: `D:\elos-full\db.js:27333-27522`.
 *
 * 🔑 دلالته: **مرتجع كامل لحركة بيع واحدة** (`type='sale'`)، لا جزئي. الكمية
 *    تُقرأ من الحركة نفسها (`|quantity|`)، والمال يخرج من درج المحفظة التي
 *    دخل فيها البيع، ويُقيَّد في `safe_transactions` كـ`withdrawal` (خارج من
 *    الدرج) لا `refund` — و`refund` ليست في `CHECK type` أصلًا فكان المسار
 *    يفشل دائمًا قبل إصلاحهم.
 *
 * الآثار الجانبية الثلاثة (عمولة البائع · نقاط الولاء · دفتر المورد) في
 * `sale-reversals.js` — وكلها لا تُفشل العملية، كما عندهم.
 *
 * ⚠️ لا مستهلك لهذا المسار في شجرة `elos-full/renderer` — مسجَّل في
 *    `authz.gen.json` فقط. نُفِّذ للأثر المالي الكامل لا لأجل الواجهة،
 *    ومُعلَن في `VIA_EXTERNAL` باختبار `phase9`.
 */

const { BackendError, CODES } = require('./errors');
const { posInt, posNum } = require('./text');
const { moneyDp } = require('./money');
const { withTransaction } = require('./tx');
const { drawerBalance, ensureWalletId } = require('./wallets');
const { reverseSalesCommission, reverseLoyaltyForRef, reverseSupplierSale } = require('./sale-reversals');

/** طرق الدفع المقبولة على المرتجع — نفس قائمة الأصل (db.js:27362). */
const REFUND_METHODS = ['cash', 'mobile_wallet', 'bank'];

class AccessoryReturnBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لمرتجع الإكسسوار');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  _userIdOrNull(userId) {
    if (userId === null || userId === undefined || userId === '') return null;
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

  /**
   * @param {object} payload `{ sale_id, refund_amount, reason, method, wallet_id }`
   * @param {object} actor   `{ userId, username, branchId }`
   */
  returnSoldAccessory(payload = {}, actor = {}) {
    const p = payload || {};
    const dp = this._dp();
    const branchId = Number(actor.branchId) || 1;

    const saleId = posInt(p.sale_id, 'invalid_sale_id', 'sale_id');
    const refundAmount = posNum(p.refund_amount, 'invalid_refund_amount', 'refund_amount');
    const reason = String(p.reason || '').trim();
    const method = p.method || 'cash';

    // بيانات البيع الأصلي
    const sale = this.conn.prepare(`
      SELECT am.*, a.name as accessory_name, a.id as acc_id
      FROM accessory_movements am
      LEFT JOIN accessories a ON am.accessory_id = a.id
      WHERE am.id = ? AND am.type = 'sale'
    `).get(saleId);
    if (!sale) throw new BackendError(CODES.NOT_FOUND, 'عملية البيع غير موجودة', { sale_id: saleId });
    if (sale.status === 'returned') {
      throw new BackendError(CODES.CONFLICT, 'تم إرجاع هذا المنتج مسبقاً', { sale_id: saleId });
    }

    // 🛡️ الحارس يقيس على **المحفظة التي سيُصرف منها فعلًا**: نوعها من `method`،
    //    ومعرّفها من الطلب ثم من قيد البيع الأصلي — لا مجموع كل المحافظ.
    const guardWalletType = REFUND_METHODS.includes(method) ? method : 'cash';
    let guardWalletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    if (!guardWalletId) {
      const origLedger = this.conn.prepare(`
        SELECT wallet_id FROM cash_ledger
        WHERE ref = ? AND kind = 'in' AND wallet_id IS NOT NULL
        ORDER BY id DESC LIMIT 1
      `).get(`accessory_sale_${saleId}`);
      if (origLedger && origLedger.wallet_id) guardWalletId = origLedger.wallet_id;
    }
    const currentBalance = drawerBalance(this.conn, guardWalletType, guardWalletId, branchId, dp);
    if (refundAmount > currentBalance) {
      throw new BackendError(CODES.INVALID_INPUT,
        `رصيد المحفظة في الدرج مش كافي للمرتجع — المتاح: ${currentBalance.toFixed(dp)} ج.م. ` +
        'اسحب من الخزينة لدرج الكاش الأول أو اختار محفظة تانية.',
        { wallet_type: guardWalletType, wallet_id: guardWalletId, available: currentBalance, requested: refundAmount });
    }

    const quantity = Math.abs(Number(sale.quantity) || 0);
    const refundWalletType = method === 'cash' ? 'cash' : (method === 'bank' ? 'bank' : 'mobile_wallet');

    // معرّف محفظة الصرف: الطلب ← قيد البيع الأصلي ← افتراضية النوع
    let walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    if (!walletId) {
      const origAccLedger = this.conn.prepare(`
        SELECT wallet_id FROM cash_ledger
        WHERE ref LIKE 'accessory_sale_%' AND note LIKE ? AND kind = 'in'
        ORDER BY created_at DESC LIMIT 1
      `).get(`%#${saleId}%`);
      if (origAccLedger && origAccLedger.wallet_id) walletId = origAccLedger.wallet_id;
      else walletId = ensureWalletId(this.conn, refundWalletType, null);
    }

    const userId = this._userIdOrNull(actor.userId);
    const username = actor.username || 'unknown';

    this._tx(() => {
      // ١. حالة البيع الأصلي
      this.conn.prepare(`
        UPDATE accessory_movements
        SET status = 'returned', return_reason = ?, refund_amount = ?, returned_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(reason, refundAmount, saleId);

      // ٢. عكس قيد المورد لو الإكسسوار كان مبيعًا له آجل
      if (sale.buyer_supplier_id) {
        const supDue = Math.max(0, (Number(sale.total_price) || 0) - Math.max(0, Number(sale.paid_amount) || 0));
        if (supDue > 0) {
          reverseSupplierSale(this.conn, {
            supplierId: sale.buyer_supplier_id,
            amount: supDue,
            refType: 'pos_sale_return',
            refId: saleId,
            user: username,
            note: `مرتجع إكسسوار للمورد - حركة#${saleId}`,
          });
        }
      }

      // ٣. عكس العمولة والنقاط — المسار ده مرتجع كامل (fraction = 1)
      reverseSalesCommission(this.conn, {
        saleType: 'accessory',
        saleId,
        fraction: 1,
        note: `عكس عمولة - مرتجع إكسسوار#${saleId}`,
        branchId: Number(sale.branch_id) || branchId,
      });
      reverseLoyaltyForRef(this.conn, {
        refType: 'accessory_sale',
        refId: saleId,
        fraction: 1,
        note: `عكس نقاط - مرتجع إكسسوار#${saleId}`,
        userId,
        username,
      });

      // ٤. إعادة الكمية للمخزون — `quantity_before`/`quantity_after` NOT NULL،
      //    فالكمية تُلتقط **قبل** التحديث (INSERT كان يفشل دائمًا بدونها).
      const accQtyBefore = Number(
        (this.conn.prepare('SELECT quantity FROM accessories WHERE id = ?').get(sale.accessory_id) || {}).quantity || 0
      );
      this.conn.prepare("UPDATE accessories SET quantity = quantity + ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
        .run(quantity, sale.accessory_id);
      const accQtyAfter = accQtyBefore + quantity;

      // ٥. حركة مرتجع جديدة
      this.conn.prepare(`
        INSERT INTO accessory_movements (
          accessory_id, type, quantity, quantity_before, quantity_after,
          unit_price, total_price, client_id, payment_method, paid_amount, notes, created_at
        ) VALUES (?, 'return', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
      `).run(
        sale.accessory_id, quantity, accQtyBefore, accQtyAfter,
        sale.unit_price, refundAmount, sale.client_id, method, refundAmount,
        `مرتجع من بيع #${saleId}: ${reason}`
      );

      // ٦. خارج من درج الكاش
      this.conn.prepare(`
        INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, created_at)
        VALUES ('out', ?, 'accessory_return', ?, ?, ?, ?, ?, datetime('now', 'localtime'))
      `).run(refundAmount, `مرتجع إكسسوار #${saleId}: ${sale.accessory_name}`,
        refundWalletType, walletId, userId, username);

      // ٧. خارج من الخزنة — `withdrawal` لا `refund` (الأخيرة خارج `CHECK type`)
      this.conn.prepare(`
        INSERT INTO safe_transactions (type, amount, category, description, payment_method, wallet_type, reference_type, reference_id, created_by)
        VALUES ('withdrawal', ?, 'مرتجعات إكسسوارات', ?, ?, ?, 'sales_return', ?, 'system')
      `).run(refundAmount, `مرتجع: ${sale.accessory_name} (${quantity} قطعة)`, method, refundWalletType, saleId);

      this._audit('ACCESSORY_RETURNED', {
        sale_id: saleId,
        accessory_id: sale.accessory_id,
        accessory_name: sale.accessory_name,
        quantity,
        refund_amount: refundAmount,
        reason,
      }, actor.userId);
    });

    return {
      ok: true,
      sale_id: saleId,
      accessory_name: sale.accessory_name,
      quantity,
      refund_amount: refundAmount,
    };
  }
}

module.exports = { AccessoryReturnBackend, REFUND_METHODS };
