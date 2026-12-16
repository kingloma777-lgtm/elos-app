'use strict';

/**
 * بيع الجهاز المفرد + بيع الإكسسوار المفرد — نقل حرفي من الأصل:
 *   POST sell            db.js:7309-7590
 *   POST accessory-sale  db.js:27072-27331
 *
 * لماذا ملف مستقل: المساران يتشاركان نفس المساعدات (البائع، العمولة،
 * الولاء، دفتر المورد، ملاحظة الفاتورة، توزيع المحافظ) ونفس ترتيب
 * الحرّاس. `devices.sellDevice` و`slice.createSale` يبقيان كما هما
 * لقناة IPC الداخلية (شريحة كاش كاملة برقم فاتورة مُولَّد)؛ هذان
 * المساران هما عقد الريندرر: رقم الفاتورة من المنادي أو NULL،
 * `amount_paid` الغائب في sell = صفر (حارس البيع الشبح)، و
 * `paid_amount` الغائب في accessory-sale = الإجمالي كاملًا.
 *
 * الأخطاء: BackendError برسالة الأصل حرفيًا؛ الحالة تُشتق من الكود في
 * `asResponse` (NOT_FOUND→404، CONFLICT→409، غيرهما→400) — نفس نمط
 * pos-checkout/expenses. أخطاء معاملة accessory-sale تُغلَّف كما في
 * الأصل: 400 `فشل بيع الإكسسوار: <msg>` (حتى خطأ الحجز المعلّق).
 */

const { BackendError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const { roundMoney, moneyDp, isValidMoney, isValidQty, strictNum, strictId } = require('./money');
const { readSetting, currentBranchId } = require('./settings');
const {
  sanitizeText, sanitizeName, sanitizePhone, sanitizeNotes, sanitizeEnum,
  num, posInt, posNum,
} = require('./text');
const { ensureWalletId } = require('./wallet-guard');
const { resolveVat: vatOf } = require('./vat');
const { supplierBuyerOr400, supplierSaleLedger, SupplierNotFoundError } = require('./supplier-ledger');
const { resolvePosSeller, recordSalesCommission } = require('./sales-ops');
const { HeldInvoicesBackend } = require('./held-invoices');
const loyalty = require('./loyalty');

const WALLET_TYPE_MAP = {
  cash: 'cash',
  mobile_wallet: 'mobile_wallet',
  instapay: 'mobile_wallet',
  bank: 'bank',
  transfer: 'bank',
  visa: 'mobile_wallet',
};

/** خطأ بشكل الأصل: الرسالة حرفية، والحالة من الكود (asResponse). */
function fail(message, status = 400) {
  const code = status === 404 ? CODES.NOT_FOUND
    : status === 409 ? CODES.CONFLICT
      : status === 403 ? CODES.FORBIDDEN
        : CODES.INVALID_INPUT;
  return new BackendError(code, message, { status });
}

/** `stampPosSeller` — db.js:1027 */
function stampPosSeller(db, table, rowId, seller) {
  if (!seller || !rowId) return;
  if (!['sales', 'accessory_movements', 'repair_parts_pos_sales'].includes(table)) return;
  db.prepare(`UPDATE ${table} SET seller_employee_id = ?, seller_employee_name = ? WHERE id = ?`)
    .run(seller.id, seller.name, rowId);
}

/** `saveInvoiceNote` — db.js:1041 (فشلها لا يكسر البيعة) */
function saveInvoiceNote(db, invoiceNumber, rawNote) {
  if (!invoiceNumber || rawNote === undefined || rawNote === null) return;
  try {
    const note = sanitizeNotes(String(rawNote).replace(/\r\n?/g, '\n'), 300).trim();
    if (!note) return;
    db.prepare(`
      INSERT INTO invoice_notes (invoice_number, note) VALUES (?, ?)
      ON CONFLICT(invoice_number) DO UPDATE SET note = excluded.note, updated_at = datetime('now', 'localtime')
    `).run(String(invoiceNumber), note);
  } catch (e) {
    console.warn('[INVOICE-NOTE] save failed for ' + invoiceNumber + ':', e.message);
  }
}

/**
 * توزيع المدفوع على المحافظ تناسبيًا — db.js:7468-7552 (sell) و
 * db.js:27232-27310 (accessory-sale). آخر تقسيمة تأخذ باقي التقريب،
 * و`trade_in` تستهلك نصيبها بلا قيد درج. الفرق بين المسارين في
 * المرجع والملاحظة ووجود لاحقة (i/n) — تمرَّر من المنادي.
 */
function writeCashLedger(db, {
  paid, paymentMethod, paymentMethods, ref, noteOf, splitSuffix, sellerId, sellerUsername,
}) {
  if (!(paid > 0)) return;
  const dp = moneyDp(db);
  const insert = (amount, note, walletType, walletId) => db.prepare(`
    INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username)
    VALUES ('in', ?, ?, ?, ?, ?, ?, ?)
  `).run(amount, ref, note, walletType, walletId, sellerId, sellerUsername);

  if (paymentMethods && paymentMethods.length > 0) {
    const totalPaymentMethods = paymentMethods.reduce((sum, pm) => sum + Number(pm.amount || 0), 0);
    let distributedSoFar = 0;
    paymentMethods.forEach((pm, index) => {
      const pmOriginalAmount = Number(pm.amount || 0);
      if (pmOriginalAmount <= 0) return;
      let pmAmount;
      if (index === paymentMethods.length - 1) {
        pmAmount = roundMoney(paid - distributedSoFar, dp);
      } else {
        const ratio = totalPaymentMethods > 0 ? (pmOriginalAmount / totalPaymentMethods) : 0;
        pmAmount = roundMoney(paid * ratio, dp);
      }
      distributedSoFar += pmAmount;
      if (pmAmount <= 0) return;
      // تحصيل عيني: يدخل في توزيع «المدفوع» بلا حركة كاش
      if (pm.method === 'trade_in') return;
      const walletType = WALLET_TYPE_MAP[pm.method] || 'cash';
      const walletId = ensureWalletId(db, walletType, pm.wallet_id);
      const suffix = splitSuffix && paymentMethods.length > 1
        ? ` (${index + 1}/${paymentMethods.length})` : '';
      insert(pmAmount, noteOf(pm.method, suffix), walletType, walletId);
    });
  } else {
    const walletType = WALLET_TYPE_MAP[paymentMethod] || 'cash';
    const walletId = ensureWalletId(db, walletType,
      (paymentMethods && paymentMethods.length > 0) ? paymentMethods[0].wallet_id : null);
    insert(paid, noteOf(paymentMethod, ''), walletType, walletId);
  }
}

function supplierOrFail(db, supplierId) {
  try {
    return supplierBuyerOr400(db, supplierId);
  } catch (e) {
    // الأصل يرمي Response نصّيًا 404 — عندنا نفس الرسالة والحالة
    if (e instanceof SupplierNotFoundError) throw fail(e.message, e.status);
    throw e;
  }
}


/**
 * مرآة `users` لهوية الجلسة: مخطط الأصل يربط accessory_movements.user_id
 * بـusers(id) (FK)، بينما مصادقة التطبيق الجديد في auth_users ولا تُنشئ
 * صف users أبدًا — فبيع إكسسوار بأي مستخدم غير مزروع كان يسقط FK،
 * وعمولة/ولاء الكاشير تُبتلع بصمت. نضمن صف المرآة داخل معاملة البيع
 * (INSERT OR IGNORE)؛ الإصلاح الجذري (مرآة عند إنشاء/دخول المستخدم)
 * عند مالك المصادقة — موثّق في CHANGES.md.
 */
function ensureSellerUserRow(db, sellerId, sellerUsername, role) {
  if (!sellerId) return;
  const r = role === 'admin' ? 'admin' : role === 'viewer' ? 'viewer' : 'cashier';
  try {
    db.prepare("INSERT OR IGNORE INTO users (id, username, password_hash, role, is_active) VALUES (?, ?, 'x', ?, 1)")
      .run(sellerId, sellerUsername || 'unknown', r);
  } catch (_e) { /* المرآة لا تكسر البيعة إلا عبر FK نفسه كما في الأصل */ }
}

/**
 * POST sell — db.js:7309
 * @param {object} db اتصال better-sqlite3
 * @param {object} p جسم الطلب كما ترسله الشاشة
 * @param {{userId?:number, username?:string}} session
 * @returns {{ok:true, saleId:number}}
 */
function sellRoute(db, p = {}, session = null) {
  const sellerId = session && session.userId ? session.userId : null;
  const sellerUsername = (session && session.username) || 'unknown';
  p = p || {};

  const _posSeller = resolvePosSeller(db, p);
  if (_posSeller.error) throw fail(_posSeller.error, 400);
  const posSeller = _posSeller.seller;

  const id = posInt(p.id, 'invalid_id');
  const price = posNum(p.price, 'invalid_price');
  const paid = num(p.amount_paid, 0); // الغائب = صفر، لا «مدفوع كاملًا»
  const discount = num(p.discount, 0);
  const clientId = p.client_id ? posInt(p.client_id, 'invalid_client_id') : null;
  const name = p.name ? sanitizeName(p.name, 100) : null;
  const phone = p.phone ? sanitizePhone(p.phone) : null;
  const paymentMethod = sanitizeEnum(p.payment_method,
    ['cash', 'visa', 'instapay', 'mixed', 'mobile_wallet', 'bank', 'transfer', 'deferred', 'installment'], 'cash');
  const paymentMethods = Array.isArray(p.payment_methods) ? p.payment_methods : null;
  const paymentMethodsJson = paymentMethods ? JSON.stringify(paymentMethods) : null;
  const invoiceNumber = p.invoice_number ? sanitizeText(p.invoice_number, 50) : null;
  const extraFees = num(p.extra_fees, 0);
  const { vat, rate: vatRate } = vatOf(db, p.vat_amount, price - discount);

  const supplierId = p.supplier_id ? posInt(p.supplier_id, 'invalid_supplier_id') : null;
  if (supplierId && clientId) throw fail('لا يمكن اختيار عميل ومورد لنفس الفاتورة', 400);
  const supplierBuyer = supplierId ? supplierOrFail(db, supplierId) : null;

  // Violent-audit: مسار البيع المفرد كان بلا سقف/تحقق (سعر 1e15 يمرّ،
  // مدفوع/خصم سالب أو أكبر من المستحق يفسد الدرج والدين).
  if (!isValidMoney(price, { positive: true })) throw fail('سعر غير صالح', 400);
  for (const [f, v] of [['amount_paid', p.amount_paid], ['discount', p.discount], ['extra_fees', p.extra_fees]]) {
    if (v !== undefined && v !== null && v !== '' && !isValidMoney(v)) throw fail('مبلغ غير صالح', 400);
  }
  if (discount > price + extraFees + 0.005) throw fail('الخصم أكبر من سعر الجهاز', 400);
  if (paid > Math.max(0, price - discount + extraFees) + 0.005) throw fail('المبلغ المدفوع أكبر من المستحق', 400);
  if (Array.isArray(paymentMethods)) {
    for (const pm of paymentMethods) {
      if (!pm || typeof pm !== 'object' || !isValidMoney(pm.amount)) throw fail('مبلغ طريقة دفع غير صالح', 400);
    }
  }

  // حارس «البيع الشبح» — db.js:7354
  const netDue = Math.max(0, price - discount + extraFees - Math.max(0, paid));
  const isDeferredSale = paymentMethod === 'deferred' || paymentMethod === 'installment';
  if (netDue > 0 && !isDeferredSale && !clientId && !supplierId) {
    throw fail('البيع فيه مبلغ غير مدفوع. سجّل المبلغ المدفوع فعلياً، أو اختر طريقة الدفع "آجل" واربطه بعميل مسجّل قبل الحفظ.', 400);
  }

  const isWholesale = (p.is_wholesale === 1 || p.is_wholesale === true);

  try {
    const saleId = withTransaction(db, () => {
      ensureSellerUserRow(db, sellerId, sellerUsername, session && session.role);
      const dev = db.prepare('SELECT * FROM devices WHERE id=?').get(id);
      if (!dev) throw new Error('device_not_found');
      if (dev.status !== 'in_stock') throw new Error('device_not_in_stock');

      const lossPolicy = readSetting('lossSalePolicy', db) || 'allow_warn';
      if (lossPolicy === 'block' && (dev.purchase_cost || 0) > 0 && (price - vat - discount) < dev.purchase_cost) {
        throw new Error('loss_sale_blocked');
      }

      const due = Math.max(0, price - discount + extraFees - Math.max(0, paid));

      // الحد الائتماني — وجود العميل نفسه غير مُتحقق منه في الأصل
      if (clientId && due > 0) {
        const client = db.prepare('SELECT credit_limit, name FROM clients WHERE id = ?').get(clientId);
        if (client && client.credit_limit > 0) {
          const currentBalanceResult = db.prepare(`
            SELECT COALESCE(SUM(
              CASE
                WHEN status = 'completed' THEN (sell_price - discount + extra_fees - paid_now)
                WHEN status = 'returned' THEN -(refund_amount + COALESCE(return_fee, 0) - paid_now)
                ELSE 0
              END
            ), 0) as current_balance
            FROM sales WHERE branch_id = ${Number(currentBranchId(db))} AND client_id = ?
          `).get(clientId);
          const currentBalance = (currentBalanceResult && currentBalanceResult.current_balance) || 0;
          const newBalance = currentBalance + due;
          if (newBalance > client.credit_limit) {
            throw new Error(`credit_limit_exceeded:${client.name}:${client.credit_limit}:${currentBalance}:${newBalance}`);
          }
        }
      }

      const saleInfo = db.prepare(`
        INSERT INTO sales(device_id,sell_price,discount,extra_fees,vat_amount,vat_rate,customer_name,customer_phone,client_id,buyer_supplier_id,paid_now,payment_method,payment_methods,invoice_number,user_id,username,cost_at_sale,is_wholesale)
        VALUES (@did,@price,@discount,@extraFees,@vat,@vatRate,@name,@phone,@cid,@bsid,@paid,@method,@methods,@invoice,@userId,@username,@costAtSale,@isWholesale)
      `).run({
        did: id,
        price,
        discount,
        extraFees,
        vat, vatRate,
        name,
        phone,
        cid: clientId,
        bsid: supplierId,
        paid,
        method: paymentMethod,
        methods: paymentMethodsJson,
        invoice: invoiceNumber,
        userId: sellerId,
        username: sellerUsername,
        costAtSale: (dev.purchase_cost != null ? dev.purchase_cost : null),
        isWholesale: isWholesale ? 1 : 0,
      });
      const newSaleId = Number(saleInfo.lastInsertRowid);
      db.prepare("UPDATE devices SET status='sold', updated_at=datetime('now', 'localtime') WHERE id=?").run(id);

      stampPosSeller(db, 'sales', newSaleId, posSeller);
      saveInvoiceNote(db, invoiceNumber, p.invoice_note);
      recordSalesCommission(db, {
        userId: sellerId, sellerEmployeeId: posSeller && posSeller.id, invoiceNumber,
        saleType: 'device', saleId: newSaleId,
        profit: price - vat - discount - (dev.purchase_cost || 0),
      });
      loyalty.accrueOnSale(db, {
        clientId, category: 'device',
        netTotal: price - vat - discount, paidNow: paid,
        refType: 'sale', refId: newSaleId,
        isWholesale,
        userId: sellerId, username: sellerUsername,
      });
      if (supplierId && netDue > 0) {
        supplierSaleLedger(db, {
          supplierId, amount: netDue, invoiceNumber,
          refType: 'pos_sale', refId: newSaleId, user: sellerUsername,
          note: ('بيع للمورد ' + (supplierBuyer ? supplierBuyer.name : '')
            + (invoiceNumber ? ' - فاتورة ' + invoiceNumber : '')).trim(),
        });
      }

      const deviceLabel = [dev.type, dev.model, dev.storage, dev.color].filter(Boolean).join(' - ');
      writeCashLedger(db, {
        paid, paymentMethod, paymentMethods,
        ref: 'sale',
        noteOf: (method, suffix) => `بيع ${deviceLabel || 'جهاز'} (${method})${suffix} - فاتورة#${newSaleId}`,
        splitSuffix: true,
        sellerId, sellerUsername,
      });

      if (clientId) {
        db.prepare(`
          UPDATE clients
          SET last_visit = datetime('now', 'localtime'),
              visit_count = COALESCE(visit_count, 0) + 1
          WHERE id = ?
        `).run(clientId);
      }

      return newSaleId;
    });
    return { ok: true, saleId };
  } catch (txError) {
    if (txError.message === 'device_not_found') throw fail('device_not_found', 404);
    if (txError.message === 'device_not_in_stock') throw fail('device_not_in_stock', 409);
    if (txError.message === 'loss_sale_blocked') {
      throw fail('البيع بالخسارة غير مسموح — سعر البيع أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)', 400);
    }
    if (txError.message && txError.message.startsWith('credit_limit_exceeded:')) {
      const parts = txError.message.split(':');
      throw fail(`تجاوز الحد الائتماني للعميل ${parts[1]}. الحد: ${parts[2]} ج.م، الرصيد الحالي: ${parts[3]} ج.م، الرصيد الجديد: ${parts[4]} ج.م`, 400);
    }
    throw txError;
  }
}

/**
 * POST accessory-sale — db.js:27072
 * صلاحية accessories/write تُفحص في الموجّه قبل النداء (كما في
 * المعالج الأصلي بعد بوابة sales/write المركزية).
 * @param {object} app AppDatabase (للوصول إلى held backend عند الحاجة)
 */
function accessorySaleRoute(app, p = {}, session = null) {
  const db = app.db;
  const sellerId = session && session.userId ? session.userId : null;
  const sellerUsername = (session && session.username) || 'unknown';
  p = p || {};

  try {
    const _posSeller = resolvePosSeller(db, p);
    if (_posSeller.error) throw fail(_posSeller.error, 400);
    const posSeller = _posSeller.seller;

    // Violent-audit: كمية 0/''/null/true كانت تصير 1 و'0x10' تصير 16
    // بإجمالي وحدة واحدة — مخزون يخرج بلا مقابل.
    const accessoryId = strictId(p.accessory_id);
    if (accessoryId === null) throw fail('معرف الإكسسوار مطلوب', 400);
    if (p.quantity !== undefined && !isValidQty(p.quantity)) throw fail('الكمية يجب أن تكون عددًا صحيحًا أكبر من صفر', 400);
    const quantity = p.quantity === undefined ? 1 : strictNum(p.quantity);
    for (const f of ['unit_price', 'discount', 'total_price', 'paid_amount', 'extra_fees']) {
      if (p[f] !== undefined && !isValidMoney(p[f])) throw fail('مبلغ البيع غير صالح', 400);
    }
    const unitPrice = num(p.unit_price, 0);
    const discount = num(p.discount, 0);
    const totalPrice = p.total_price !== undefined ? strictNum(p.total_price) : (unitPrice * quantity - discount);
    if (discount > unitPrice * quantity + num(p.extra_fees, 0) + 0.005) throw fail('الخصم أكبر من إجمالي البيع', 400);
    if (p.total_price !== undefined
        && Math.abs(totalPrice - unitPrice * quantity) > 0.01
        && Math.abs(totalPrice - Math.max(0, unitPrice * quantity - discount)) > 0.01) {
      throw fail('إجمالي البيع لا يطابق السعر × الكمية', 400);
    }
    // الغائب = مدفوع كاملًا؛ الصفر الصريح = آجل (عكس sell تمامًا)
    const paidAmount = p.paid_amount !== undefined ? strictNum(p.paid_amount) : totalPrice;
    if (paidAmount > Math.max(totalPrice, unitPrice * quantity - discount) + num(p.extra_fees, 0) + 0.005) {
      throw fail('المبلغ المدفوع أكبر من المستحق', 400);
    }
    const clientId = p.client_id ? posInt(p.client_id, 'invalid_client_id') : null;
    const clientName = p.client_name || '';
    const clientPhone = p.client_phone || '';
    const paymentMethod = p.payment_method || 'cash';
    const paymentMethods = p.payment_methods || [];
    const notes = p.notes || '';
    const invoiceNumber = p.invoice_number || null;
    const extraFees = num(p.extra_fees, 0);
    const isWholesale = (p.is_wholesale === 1 || p.is_wholesale === true);

    const supplierId = p.supplier_id ? posInt(p.supplier_id, 'invalid_supplier_id') : null;
    if (supplierId && clientId) throw fail('لا يمكن اختيار عميل ومورد لنفس الفاتورة', 400);
    const supplierBuyer = supplierId ? supplierOrFail(db, supplierId) : null;

    const accessory = db.prepare('SELECT * FROM accessories WHERE id = ?').get(accessoryId);
    if (!accessory) throw fail('الإكسسوار غير موجود', 404);
    if (accessory.quantity < quantity) {
      throw fail(`الكمية المتاحة (${accessory.quantity}) أقل من المطلوبة (${quantity})`, 400);
    }

    const costPrice = accessory.cost_price || accessory.purchase_price || 0;
    const { vat, rate: vatRate } = vatOf(db, p.vat_amount, totalPrice - extraFees);
    const totalCost = costPrice * quantity;
    const profit = totalPrice - vat - totalCost;

    const lossPolicy = readSetting('lossSalePolicy', db) || 'allow_warn';
    if (lossPolicy === 'block' && costPrice > 0 && (totalPrice - vat) < totalCost) {
      throw fail(`البيع بالخسارة غير مسموح — "${accessory.name}" سعره أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)`, 400);
    }

    // منع التكرار بعد فحصي المخزون والخسارة — إعادة المحاولة بعد نفاد
    // المخزون ترجع 400 لا نجاحًا مكررًا (ترتيب الأصل حرفيًا)، والقيم
    // المرجعة قيم الطلب لا قيم الصف المخزّن.
    if (invoiceNumber) {
      const dup = db.prepare(`
        SELECT id FROM accessory_movements
        WHERE branch_id = ${Number(currentBranchId(db))}
          AND invoice_number = ? AND accessory_id = ? AND type = 'sale'
      `).get(invoiceNumber, accessoryId);
      if (dup) {
        return {
          ok: true, duplicate: true, sale_id: dup.id, accessory_name: accessory.name,
          quantity, total_price: totalPrice, paid_amount: paidAmount,
          remaining: totalPrice - paidAmount, profit,
          message: 'تم تسجيل هذا البيع مسبقاً',
        };
      }
    }

    const held = new HeldInvoicesBackend({ db: app });
    const txResult = withTransaction(db, () => {
      ensureSellerUserRow(db, sellerId, sellerUsername, session && session.role);
      const fresh = db.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accessoryId);
      if (!fresh) throw new Error('الإكسسوار غير موجود');
      held.assertQtyAvailable('accessory', accessoryId, quantity);
      const quantityBefore = fresh.quantity;
      const quantityAfter = fresh.quantity - quantity;
      const dec = db.prepare('UPDATE accessories SET quantity = quantity - ? WHERE id = ? AND quantity >= ?')
        .run(quantity, accessoryId, quantity);
      if (dec.changes === 0) {
        throw new Error(`الكمية المتاحة (${fresh.quantity}) أقل من المطلوبة (${quantity}) — قد تكون بيعت من جهاز آخر`);
      }

      const paymentMethodsJson = (paymentMethods && paymentMethods.length > 0)
        ? JSON.stringify(paymentMethods) : null;
      const result = db.prepare(`
        INSERT INTO accessory_movements (
          accessory_id, type, quantity, quantity_before, quantity_after,
          unit_price, total_price, paid_amount, discount, extra_fees, vat_amount, vat_rate, client_id, buyer_supplier_id, client_name, client_phone, payment_method, payment_methods, notes, invoice_number, user_id, username, is_wholesale, created_at
        ) VALUES (?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))
      `).run(
        accessoryId, -quantity, quantityBefore, quantityAfter,
        unitPrice, totalPrice, paidAmount, discount, extraFees, vat, vatRate,
        clientId, supplierId, clientName, clientPhone, paymentMethod,
        paymentMethodsJson, notes, invoiceNumber, sellerId, sellerUsername,
        isWholesale ? 1 : 0
      );
      const movementId = Number(result.lastInsertRowid);

      stampPosSeller(db, 'accessory_movements', movementId, posSeller);
      saveInvoiceNote(db, invoiceNumber, p.invoice_note);
      recordSalesCommission(db, {
        userId: sellerId, sellerEmployeeId: posSeller && posSeller.id, invoiceNumber,
        saleType: 'accessory', saleId: movementId,
        profit: totalPrice - vat - (costPrice * quantity),
      });
      loyalty.accrueOnSale(db, {
        clientId, category: 'accessory',
        netTotal: totalPrice - vat, paidNow: paidAmount,
        refType: 'accessory_sale', refId: movementId,
        isWholesale,
        userId: sellerId, username: sellerUsername,
      });
      if (supplierId) {
        const supDue = Math.max(0, totalPrice + extraFees - Math.max(0, paidAmount));
        if (supDue > 0) {
          supplierSaleLedger(db, {
            supplierId, amount: supDue, invoiceNumber,
            refType: 'pos_sale', refId: movementId, user: sellerUsername,
            note: ('بيع للمورد ' + (supplierBuyer ? supplierBuyer.name : '')
              + (invoiceNumber ? ' - فاتورة ' + invoiceNumber : '')).trim(),
          });
        }
      }

      writeCashLedger(db, {
        paid: paidAmount, paymentMethod, paymentMethods,
        ref: `accessory_sale_${movementId}`,
        noteOf: (method) => `بيع ${accessory.name} - ${quantity} قطعة (${method})`,
        splitSuffix: false,
        sellerId, sellerUsername,
      });

      return { sale_id: movementId, remaining: totalPrice - paidAmount };
    });

    return {
      ok: true,
      sale_id: txResult.sale_id,
      accessory_name: accessory.name,
      quantity,
      total_price: totalPrice,
      paid_amount: paidAmount,
      remaining: txResult.remaining,
      profit,
    };
  } catch (error) {
    // أخطاء ما قبل المعاملة في الأصل ترجع بشكلها؛ أخطاء المعاملة تُغلَّف.
    // BackendError هنا من حرّاس ما قبل المعاملة فقط (fail أعلاه).
    if (error instanceof BackendError) throw error;
    throw fail('فشل بيع الإكسسوار: ' + error.message, 400);
  }
}

module.exports = { sellRoute, accessorySaleRoute };
