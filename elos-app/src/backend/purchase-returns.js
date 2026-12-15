'use strict';

/**
 * مرتجع التوريد — إكسسوارات وقطع صيانة.
 *
 * المرجع: `D:\elos-full\db.js`
 *   12080 POST accessory-purchase-return       (شكلان: `movement_id` القديم و`type`+`items` الجديد)
 *   12446 POST repair-parts-purchase-return    (`reference_type` + `reference_id` + `items`)
 *
 * 🔑 القاعدة المشتركة بين المسارين (وهي سبب وجود `supplier-return.js`):
 *    المرتجع يخصم من **آجل نفس الفاتورة/التوريدة** أولًا، والجزء المدفوع فعلًا
 *    وحده هو ما يُسترد (كاش/محفظة/بنك) أو يُقيَّد رصيدًا دائنًا. الحساب على
 *    رصيد المورد الإجمالي كان يُنتج «قبضًا من المورد» وإيداعًا في الخزنة لفلوس
 *    لم تُدفع أصلًا.
 *
 * ⚠️ الشكل القديم (`movement_id`) يبقى على منطق الأصل حرفًا — بما فيه حسابه
 *    على رصيد المورد الإجمالي — لأنه مسار مختلف دلاليًا (حركة واحدة، لا فاتورة)
 *    ولا يجوز توحيده مع الجديد بلا قرار: التوحيد يغيّر أرقام دفتر المورد في
 *    البيانات القائمة. الشكل الجديد وحده يستخدم `supplier-return`.
 */

const { BackendError, CODES } = require('./errors');
const { num, posInt } = require('./text');
const { moneyDp } = require('./money');
const { withTransaction } = require('./tx');
const { decrementBlockResponse } = require('./held-guard');
const supplierReturn = require('./supplier-return');

/** خيارات التسوية القديمة → نوع المحفظة. نفس خريطة الأصل (db.js:12142). */
const LEGACY_REFUND_WALLET = {
  refund_cash: 'cash',
  refund_wallet: 'mobile_wallet',
  refund_bank: 'bank',
};

/** أسماء المحافظ في نصّ الأصل القديم (db.js:12148) — لا نستعمل أسماء الجديد. */
const LEGACY_WALLET_NAMES = { cash: 'كاش سائل', mobile_wallet: 'محفظة إلكترونية', bank: 'بنك' };

class PurchaseReturnBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لمرتجع التوريد');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  /** الحارس يُرجع `{status, body}`؛ نرميه كخطأ فيصل للجسر بنفس الرمز والحالة. */
  _guard(list) {
    const blocked = decrementBlockResponse(this.conn, list);
    if (blocked) throw new BackendError(CODES.CONFLICT, blocked.body.error, blocked.body);
  }

  /**
   * معرّف مستخدم صالح لعمود مفتاحه الخارجي إلى `users` — وإلا `null`.
   *
   * 🔴 `accessory_movements.user_id` و`audit_log.user_id` يشيران إلى جدول
   * `users`، وحساباتنا في `auth_users`. تمرير معرّف الجلسة كما هو يفشل
   * بـ`FOREIGN KEY constraint failed` فيسقط **المرتجع كله** — وهو خطأ حقيقي
   * لا نظري: أول تشغيل للمسار على قاعدة نظيفة رمى 500. الفاعل يبقى في
   * `audit_log.details` وفي `notes`، والمعرّف يُكتب فقط إن كان له صفّ.
   */
  _userIdOrNull(userId) {
    if (userId === null || userId === undefined || userId === '') return null;
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id);
    return row ? id : null;
  }

  _audit(action, details, userId) {
    try {
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), this._userIdOrNull(userId));
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /accessory-purchase-return — db.js:12080
  // ══════════════════════════════════════════════════════════════════
  accessoryPurchaseReturn(payload = {}, actor = {}) {
    const p = payload || {};
    // دعم النظام القديم (movement_id) والنظام الجديد (type + items) — الأصل يفصل بالحضور.
    if (p.movement_id) return this._accessoryLegacyReturn(p, actor);
    return this._accessoryMultiReturn(p, actor);
  }

  /** الشكل القديم: مرتجع حركة شراء واحدة — db.js:12085-12252. */
  _accessoryLegacyReturn(p, actor) {
    const dp = this._dp();
    const movementId = posInt(p.movement_id, 'رقم الحركة مطلوب', 'movement_id');
    const quantityToReturn = posInt(p.quantity, 'الكمية مطلوبة', 'quantity');
    const returnReason = String(p.reason || '').trim();
    const refundAmount = num(p.refund_amount, 0);
    const settlementOption = p.settlement_option || null;

    const movement = this.conn.prepare(
      "SELECT * FROM accessory_movements WHERE id = ? AND type = 'purchase'"
    ).get(movementId);
    if (!movement) throw new BackendError(CODES.NOT_FOUND, 'حركة الشراء غير موجودة', { movement_id: movementId });

    if (quantityToReturn > movement.quantity) {
      throw new BackendError(CODES.INVALID_INPUT,
        `الكمية المطلوب إرجاعها (${quantityToReturn}) أكبر من الكمية المشتراة (${movement.quantity})`,
        { movement_id: movementId, requested: quantityToReturn, purchased: movement.quantity });
    }

    const accessory = this.conn.prepare('SELECT * FROM accessories WHERE id = ?').get(movement.accessory_id);
    if (!accessory) throw new BackendError(CODES.NOT_FOUND, 'الإكسسوار غير موجود', { accessory_id: movement.accessory_id });

    this._guard([{ kind: 'accessory', itemId: movement.accessory_id, qty: quantityToReturn }]);

    let settlementRefund = 0;

    this._tx(() => {
      const returnValue = parseFloat(quantityToReturn * movement.unit_price) || 0;

      // ١. حركة المرتجع — `quantity_before`/`quantity_after` NOT NULL
      const qtyBefore = Number(accessory.quantity) || 0;
      const qtyAfter = qtyBefore - quantityToReturn;
      this.conn.prepare(`
        INSERT INTO accessory_movements(accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, supplier_id, notes, reference_type, reference_id)
        VALUES (?, 'return', ?, ?, ?, ?, ?, ?, ?, 'purchase_return', ?)
      `).run(movement.accessory_id, -quantityToReturn, qtyBefore, qtyAfter, movement.unit_price, returnValue,
        movement.supplier_id, `مرتجع شراء #${movementId} - ${returnReason || 'بدون سبب'}`, movementId);

      // ٢. حالة الحركة الأصلية: مرتجع كامل يقفلها، وجزئي يلحق ملاحظة
      if (quantityToReturn >= movement.quantity) {
        this.conn.prepare("UPDATE accessory_movements SET status = 'returned', return_reason = ?, refund_amount = ?, returned_at = datetime('now', 'localtime') WHERE id = ?")
          .run(returnReason, refundAmount, movementId);
      } else {
        this.conn.prepare("UPDATE accessory_movements SET notes = notes || ' | مرتجع جزئي: ' || ? || ' قطعة' WHERE id = ?")
          .run(quantityToReturn, movementId);
      }

      // ٣. كمية الإكسسوار
      this.conn.prepare('UPDATE accessories SET quantity = quantity - ? WHERE id = ?').run(quantityToReturn, movement.accessory_id);

      // ٤. رصيد المورد + التسوية الذكية — منطق الأصل حرفًا (db.js:12132-12231)
      if (movement.supplier_id) {
        const supplier = this.conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(movement.supplier_id);
        const balanceBefore = parseFloat(supplier && supplier.balance) || 0;

        if (returnValue > balanceBefore && balanceBefore >= 0) {
          settlementRefund = returnValue - balanceBefore;

          const refundWalletType = LEGACY_REFUND_WALLET[settlementOption] || 'cash';
          const safePaymentMethod = refundWalletType === 'cash' ? 'cash' : 'transfer';
          const walletNames = LEGACY_WALLET_NAMES;

          if (settlementOption === 'keep_credit' || !settlementOption) {
            const balanceAfter = balanceBefore - returnValue;
            this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, movement.supplier_id);
            this.conn.prepare(`
              INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
              VALUES (?, 'adjustment', ?, ?, ?, 'purchase_return', ?, ?, 'system')
            `).run(movement.supplier_id, -returnValue, balanceBefore, balanceAfter, movementId,
              `مرتجع توريد إكسسوار #${movementId} - ${accessory.name} (رصيد دائن: ${Math.abs(balanceAfter).toFixed(dp)} ج.م)`);
          } else {
            if (balanceBefore > 0) {
              this.conn.prepare('UPDATE suppliers SET balance = 0 WHERE id = ?').run(movement.supplier_id);
            }

            this.conn.prepare(`
              INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, reference_type, reference_id, created_by)
              VALUES ('deposit', ?, 'استرداد مرتجع مورد', ?, ?, ?, 'accessory_return_settlement', ?, 'system')
            `).run(settlementRefund,
              `مرتجع إكسسوار #${movementId} - ${accessory.name} - ${walletNames[refundWalletType]}`,
              safePaymentMethod, refundWalletType, movementId);

            const balanceAfter = balanceBefore > 0 ? 0 : balanceBefore;
            let noteText = `مرتجع توريد إكسسوار #${movementId} - ${accessory.name} (${quantityToReturn} قطعة × ${movement.unit_price} = ${returnValue.toFixed(dp)} ج.م)`;
            if (balanceBefore > 0) noteText += ` | خصم دين: ${balanceBefore.toFixed(dp)} ج.م`;
            noteText += ` | استرداد ${walletNames[refundWalletType]}: ${settlementRefund.toFixed(dp)} ج.م`;

            this.conn.prepare(`
              INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
              VALUES (?, 'adjustment', ?, ?, ?, 'purchase_return', ?, ?, 'system')
            `).run(movement.supplier_id, -returnValue, balanceBefore, balanceAfter, movementId, noteText);

            // 💵 الجزء اللي رجع كاش = «قبض» — المخزّن اتحرك −balanceBefore بس
            if (settlementRefund > 0) {
              this.conn.prepare(`
                INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
                VALUES (?, 'receipt', ?, ?, ?, 'purchase_return', ?, ?, 'system')
              `).run(movement.supplier_id, settlementRefund, balanceAfter - settlementRefund, balanceAfter, movementId,
                `استرداد ${walletNames[refundWalletType]} من المورد لمرتجع إكسسوار #${movementId}: ${settlementRefund.toFixed(dp)} ج.م`);
            }
          }
        } else {
          const balanceAfter = balanceBefore - returnValue;
          this.conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(balanceAfter, movement.supplier_id);
          this.conn.prepare(`
            INSERT INTO supplier_transactions(supplier_id, type, amount, balance_before, balance_after, reference_type, reference_id, notes, created_by)
            VALUES (?, 'adjustment', ?, ?, ?, 'purchase_return', ?, ?, 'system')
          `).run(movement.supplier_id, -returnValue, balanceBefore, balanceAfter, movementId,
            `مرتجع توريد إكسسوار #${movementId} - ${accessory.name} (${quantityToReturn} قطعة)`);
        }
      }
    });

    this._audit('ACCESSORY_PURCHASE_RETURNED', {
      movementId,
      accessoryId: movement.accessory_id,
      quantity: quantityToReturn,
      supplierId: movement.supplier_id,
      refundAmount,
      settlementOption,
      settlementRefund,
      reason: returnReason,
    }, actor.userId);

    return { success: true, message: 'تم إرجاع الإكسسوار بنجاح', settlementRefund, settlementOption };
  }

  /** الشكل الجديد: مرتجع متعدد الأصناف (فاتورة أو توريد سريع) — db.js:12254-12442. */
  _accessoryMultiReturn(p, actor) {
    const purchaseType = p.type; // 'invoice' أو 'quick'
    const purchaseId = posInt(p.purchase_id, 'رقم التوريد مطلوب', 'purchase_id');
    const supplierId = p.supplier_id ? Number(p.supplier_id) : null;
    const items = Array.isArray(p.items) ? p.items : [];
    const refundToWallet = p.refund_to_wallet !== false; // الأصل: الافتراضي استرداد
    const returnReason = String(p.reason || '').trim();
    const notes = String(p.notes || '').trim();
    const settlementOption = p.settlement_option || null;
    const selectedWalletType = p.wallet_type || 'cash';
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    const settlementWalletId = p.settlement_wallet_id ? parseInt(p.settlement_wallet_id, 10) : null;

    if (!items.length) {
      throw new BackendError(CODES.INVALID_INPUT, 'يجب اختيار صنف واحد على الأقل للإرجاع', { items: 0 });
    }
    this._guard(items.map((it) => ({ kind: 'accessory', itemId: it && it.accessory_id, qty: it && it.quantity })));

    let walletRefund = 0;
    let supplierBalanceUpdate = false;
    let settlementRefund = 0;
    let cashRefundToSafe = 0;
    let supplierDebtOffset = 0;
    let resolvedWalletType = selectedWalletType;
    let returnSource = null;

    this._tx(() => {
      // المصدر يُقرأ **قبل** كتابة حركات المرتجع الحالي، وإلا شملها الحساب.
      if (supplierId) {
        returnSource = (purchaseType === 'invoice'
          ? supplierReturn.invoiceSource(this.conn, purchaseId, supplierReturn.accessoryInvoicePriorReturned(this.conn, purchaseId))
          : supplierReturn.accessoryQuickSource(this.conn, purchaseId))
          || { total: Number.MAX_SAFE_INTEGER, paid: 0, priorReturned: 0 };
      }

      for (const item of items) {
        const accessoryId = posInt(item.accessory_id, 'رقم الإكسسوار مطلوب', 'accessory_id');
        const quantity = posInt(item.quantity, 'الكمية مطلوبة', 'quantity');
        const unitPrice = num(item.unit_price, 0);
        const refundAmount = num(item.refund_amount, 0);

        const accessory = this.conn.prepare('SELECT * FROM accessories WHERE id = ?').get(accessoryId);
        if (!accessory) continue;

        // 🛡️ حارس المتبقي غير المرتجع — نفس حارس قطع الغيار
        if (purchaseType === 'quick' && purchaseId) {
          const originalMovement = this.conn.prepare('SELECT quantity, accessory_id FROM accessory_movements WHERE id = ?').get(purchaseId);
          if (originalMovement && originalMovement.accessory_id === accessoryId) {
            const returnedSoFar = this.conn.prepare(`
              SELECT COALESCE(SUM(-quantity), 0) AS t FROM accessory_movements
              WHERE type = 'return' AND reference_type IN ('quick_return', 'purchase_return')
                AND reference_id = ? AND accessory_id = ?
            `).get(purchaseId, accessoryId).t || 0;
            const remainingQty = Math.abs(originalMovement.quantity) - returnedSoFar;
            if (quantity > remainingQty + 0.0001) {
              throw new BackendError(CODES.INVALID_INPUT,
                `الكمية المطلوب إرجاعها (${quantity}) أكبر من المتبقي غير المرتجع من التوريدة (${remainingQty})`,
                { accessory_id: accessoryId, requested: quantity, remaining: remainingQty });
            }
          }
        }

        const refType = purchaseType === 'invoice' ? 'invoice_return' : 'quick_return';
        this.conn.prepare(`
          INSERT INTO accessory_movements(accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, supplier_id, notes, reference_type, reference_id, reason, user_id)
          VALUES (?, 'return', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(accessoryId, -quantity, accessory.quantity, accessory.quantity - quantity, unitPrice, refundAmount,
          supplierId, `مرتجع توريد: ${returnReason}${notes ? ' - ' + notes : ''}`, refType, purchaseId, returnReason,
          this._userIdOrNull(actor.userId));

        this.conn.prepare("UPDATE accessories SET quantity = quantity - ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
          .run(quantity, accessoryId);

        walletRefund += refundAmount;
      }

      // ٣. تسوية المورد — db/supplier-return.js
      const refTypeS = purchaseType === 'invoice' ? 'invoice_return' : 'quick_return';
      if (supplierId && returnSource) {
        const split = supplierReturn.splitReturn({ ...returnSource, refund: walletRefund });
        const res = supplierReturn.applySupplierReturn(this.conn, {
          supplierId,
          refType: refTypeS,
          refId: purchaseId,
          debtPart: split.debtPart,
          cashPart: split.cashPart,
          settlementOption,
          refundToWallet,
          walletType: selectedWalletType,
          walletId: settlementOption ? settlementWalletId : walletId,
          label: 'توريد إكسسوارات',
          itemsCount: items.length,
          reason: returnReason,
          safeCategory: 'مرتجع مشتريات إكسسوارات',
          safeDescription: `مرتجع ${purchaseType === 'invoice' ? 'فاتورة' : 'توريد سريع'} إكسسوارات - ${items.length} صنف`,
        });
        if (res) {
          supplierBalanceUpdate = true;
          supplierDebtOffset = res.creditPart;
          cashRefundToSafe = res.cashRefund;
          settlementRefund = res.cashRefund;
          resolvedWalletType = res.walletType;
        }
      } else if (refundToWallet && walletRefund > 0) {
        // ٤. شراء نقدي بلا مورد: المبلغ كله يعود للخزنة مباشرةً (لا درج الكاش)
        this.conn.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'مرتجع مشتريات إكسسوارات', ?, ?, ?, ?, ?, ?, 'system')
        `).run(walletRefund,
          `مرتجع ${purchaseType === 'invoice' ? 'فاتورة' : 'توريد سريع'} - ${items.length} صنف - ${supplierReturn.WALLET_NAMES[selectedWalletType] || 'كاش'}`,
          supplierReturn.SAFE_METHOD[selectedWalletType] || 'cash', selectedWalletType, walletId, refTypeS, purchaseId);
        cashRefundToSafe = walletRefund;
      }

      // ٥. حالة الفاتورة أو الحركة الأصلية
      if (purchaseType === 'invoice') {
        const invoiceItems = this.conn.prepare('SELECT COUNT(*) as total FROM purchase_invoice_items WHERE invoice_id = ?').get(purchaseId);
        if (invoiceItems && items.length >= invoiceItems.total) {
          this.conn.prepare("UPDATE purchase_invoices SET status = 'returned', updated_at = datetime('now', 'localtime') WHERE id = ?").run(purchaseId);
        } else {
          this.conn.prepare("UPDATE purchase_invoices SET notes = COALESCE(notes, '') || ' | مرتجع جزئي: ' || ? || ' صنف', updated_at = datetime('now', 'localtime') WHERE id = ?")
            .run(items.length, purchaseId);
        }
      } else {
        // ✅ الحركة الأصلية تُعلَّم 'returned' **بس لما كل الكمية ترجع** — وبشكل
        //    تراكمي، وإلا مرتجع جزئي واحد يقفل التوريدة ويستحيل إرجاع الباقي.
        const original = this.conn.prepare('SELECT quantity FROM accessory_movements WHERE id = ?').get(purchaseId);
        if (original) {
          const totalReturned = this.conn.prepare(`
            SELECT COALESCE(SUM(-quantity), 0) AS t FROM accessory_movements
            WHERE type = 'return' AND reference_type IN ('quick_return', 'purchase_return') AND reference_id = ?
          `).get(purchaseId).t || 0;
          if (totalReturned >= Math.abs(original.quantity) - 0.0001) {
            this.conn.prepare("UPDATE accessory_movements SET status = 'returned', return_reason = ?, returned_at = datetime('now', 'localtime') WHERE id = ?")
              .run(returnReason, purchaseId);
          }
        }
      }
    });

    this._audit('ACCESSORY_PURCHASE_RETURN_MULTI', {
      type: purchaseType,
      purchaseId,
      itemsCount: items.length,
      totalRefund: walletRefund,
      settlementOption,
      settlementRefund,
      supplierId,
      reason: returnReason,
    }, actor.userId);

    return {
      success: true,
      message: `تم إرجاع ${items.length} صنف بنجاح`,
      walletRefund: cashRefundToSafe,
      walletType: resolvedWalletType,
      settlementRefund: 0,
      supplierDebtOffset,
      supplierBalanceUpdate,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /repair-parts-purchase-return — db.js:12446
  // ══════════════════════════════════════════════════════════════════
  repairPartsPurchaseReturn(payload = {}, actor = {}) {
    const p = payload || {};
    const referenceType = p.reference_type || 'quick'; // 'invoice' أو 'quick'
    const referenceId = posInt(p.reference_id, 'معرف التوريد مطلوب', 'reference_id');
    const supplierId = p.supplier_id ? parseInt(p.supplier_id, 10) : null;
    const items = Array.isArray(p.items) ? p.items : [];
    const refundToWallet = p.refund_to_wallet === true;
    const walletType = p.wallet_type || 'cash';
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    const settlementOption = p.settlement_option || null;
    const settlementWalletId = p.settlement_wallet_id ? parseInt(p.settlement_wallet_id, 10) : null;
    const returnReason = String(p.reason || '').trim() || 'بدون سبب';
    const notes = String(p.notes || '').trim();

    if (items.length === 0) {
      throw new BackendError(CODES.INVALID_INPUT, 'يجب تحديد صنف واحد على الأقل للإرجاع', { items: 0 });
    }
    this._guard(items.map((it) => ({ kind: 'repair_part', itemId: it && it.part_id, qty: it && it.quantity })));

    let walletRefund = 0;
    let settlementRefund = 0;
    let supplierBalanceUpdate = false;
    let cashRefundToSafe = 0;
    let supplierDebtOffset = 0;
    let resolvedWalletType = walletType;
    let returnSource = null;

    this._tx(() => {
      if (supplierId) {
        returnSource = (referenceType === 'invoice'
          ? supplierReturn.invoiceSource(this.conn, referenceId, supplierReturn.partsPriorReturned(this.conn, 'invoice_return', referenceId))
          : supplierReturn.partsQuickSource(this.conn, referenceId))
          || { total: Number.MAX_SAFE_INTEGER, paid: 0, priorReturned: 0 };
      }

      for (const item of items) {
        const partId = posInt(item.part_id, 'معرف قطعة الصيانة مطلوب', 'part_id');
        const quantity = posInt(item.quantity, 'الكمية مطلوبة', 'quantity');
        const unitCost = num(item.unit_cost, 0);
        const refundAmount = num(item.refund_amount, quantity * unitCost);

        const part = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(partId);
        if (!part) continue;

        const refType = referenceType === 'invoice' ? 'invoice_return' : 'quick_return';
        const movementNote = `مرتجع توريد: ${returnReason}${notes ? ' - ' + notes : ''}`;

        // 🛡️ حارس المتبقي غير المرتجع من حركة الشراء
        if (referenceType === 'quick' && referenceId) {
          const originalMovement = this.conn.prepare('SELECT qty, part_id FROM repair_parts_movements WHERE id = ?').get(referenceId);
          if (originalMovement && originalMovement.part_id === partId) {
            const returnedSoFar = this.conn.prepare(`
              SELECT COALESCE(SUM(-qty), 0) AS t FROM repair_parts_movements
              WHERE reference_type = 'quick_return' AND reference_id = ? AND part_id = ?
            `).get(referenceId, partId).t || 0;
            const remainingQty = originalMovement.qty - returnedSoFar;
            if (quantity > remainingQty + 0.0001) {
              // الأصل يرمي Error عاديًا داخل المعاملة (db.js:12548) فيردّ
              // المعالج العام 500 بنصّه — لا 400. نحفظ الحالة والنص حرفيًا.
              throw new Error(
                `الكمية المطلوب إرجاعها (${quantity}) أكبر من المتبقي غير المرتجع من التوريدة (${remainingQty})`);
            }
          }
        }

        this.conn.prepare(`
          INSERT INTO repair_parts_movements(part_id, type, qty, unit_cost, note, reference_type, reference_id, supplier_id)
          VALUES (?, 'out', ?, ?, ?, ?, ?, ?)
        `).run(partId, -quantity, unitCost, movementNote, refType, referenceId, supplierId);

        this.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ?').run(quantity, partId);

        // الحالة تُحسب تراكميًا **بعد** كتابة الحركة (المجموع يشملها)
        if (referenceType === 'quick' && referenceId) {
          const originalMovement = this.conn.prepare('SELECT qty FROM repair_parts_movements WHERE id = ?').get(referenceId);
          if (originalMovement) {
            const totalReturned = this.conn.prepare(`
              SELECT COALESCE(SUM(-qty), 0) AS t FROM repair_parts_movements
              WHERE reference_type = 'quick_return' AND reference_id = ?
            `).get(referenceId).t || 0;
            if (totalReturned >= originalMovement.qty - 0.0001) {
              this.conn.prepare("UPDATE repair_parts_movements SET status = 'returned' WHERE id = ?").run(referenceId);
            }
          }
        }

        walletRefund += refundAmount;
      }

      const refTypeS = referenceType === 'invoice' ? 'invoice_return' : 'quick_return';
      if (supplierId && returnSource) {
        const split = supplierReturn.splitReturn({ ...returnSource, refund: walletRefund });
        const res = supplierReturn.applySupplierReturn(this.conn, {
          supplierId,
          refType: refTypeS,
          refId: referenceId,
          debtPart: split.debtPart,
          cashPart: split.cashPart,
          settlementOption,
          refundToWallet,
          walletType,
          walletId: settlementOption ? settlementWalletId : walletId,
          label: 'توريد قطع صيانة',
          itemsCount: items.length,
          reason: returnReason,
          safeCategory: 'مرتجع مشتريات قطع صيانة',
          safeDescription: `مرتجع ${referenceType === 'invoice' ? 'فاتورة' : 'توريد سريع'} قطع صيانة - ${items.length} صنف`,
        });
        if (res) {
          supplierBalanceUpdate = true;
          supplierDebtOffset = res.creditPart;
          cashRefundToSafe = res.cashRefund;
          settlementRefund = res.cashRefund;
          resolvedWalletType = res.walletType;
        }
      } else if (refundToWallet && walletRefund > 0) {
        this.conn.prepare(`
          INSERT INTO safe_transactions(type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, created_by)
          VALUES ('deposit', ?, 'مرتجع مشتريات قطع صيانة', ?, ?, ?, ?, ?, ?, 'system')
        `).run(walletRefund,
          `مرتجع ${referenceType === 'invoice' ? 'فاتورة' : 'توريد سريع'} - ${items.length} صنف - ${supplierReturn.WALLET_NAMES[walletType] || 'كاش'}`,
          supplierReturn.SAFE_METHOD[walletType] || 'cash', walletType, walletId, refTypeS, referenceId);
        cashRefundToSafe = walletRefund;
      }

      if (referenceType === 'invoice') {
        const invoiceItems = this.conn.prepare('SELECT COUNT(*) as total FROM purchase_invoice_items WHERE invoice_id = ?').get(referenceId);
        if (invoiceItems && items.length >= invoiceItems.total) {
          this.conn.prepare("UPDATE purchase_invoices SET status = 'returned', updated_at = datetime('now', 'localtime') WHERE id = ?").run(referenceId);
        } else {
          this.conn.prepare("UPDATE purchase_invoices SET notes = COALESCE(notes, '') || ' | مرتجع جزئي: ' || ? || ' صنف', updated_at = datetime('now', 'localtime') WHERE id = ?")
            .run(items.length, referenceId);
        }
      }
    });

    this._audit('REPAIR_PARTS_PURCHASE_RETURN', {
      type: referenceType,
      referenceId,
      itemsCount: items.length,
      totalRefund: walletRefund,
      settlementOption,
      settlementRefund,
      supplierId,
      reason: returnReason,
    }, actor.userId);

    return {
      success: true,
      message: `تم إرجاع ${items.length} صنف بنجاح`,
      walletRefund: cashRefundToSafe,
      walletType: resolvedWalletType,
      settlementRefund: 0,
      supplierDebtOffset,
      supplierBalanceUpdate,
    };
  }
}

module.exports = { PurchaseReturnBackend };
