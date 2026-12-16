'use strict';

/**
 * 🧾 نقطة البيع — `POST pos-checkout` (db.js:7666-7945) منقولًا حرفًا.
 *
 * الفاتورة كلها (أجهزة + إكسسوارات + قطع غيار) في معاملة واحدة:
 *   • الفاتورة المعلّقة: `heldInvoices.prepareCheckout` قبل المعاملة (ملكية
 *     السحب + مطابقة السلة لسطور الفاتورة + فرض بائعها)، و`completeHeld`
 *     جوّه المعاملة (completed + فك الحجز + حدث + تدقيق).
 *   • لكل سطر: تحقق السعر/الكمية/المخزون (+ المحجوز للمعلّقات وتذاكر الصيانة)،
 *     سياسة البيع بالخسارة `lossSalePolicy`، الحد الائتماني للعميل، ثم:
 *     صف البيع (`sales`/`accessory_movements`/`repair_parts_pos_sales`)
 *     + خصم المخزون + دفتر الدرج (`cash_ledger` موزَّعًا على المحافظ)
 *     + بائع الفاتورة (Migration 178) + عمولة البائع + نقاط الولاء + الضريبة.
 *   • البيع للمورد (Migration 159): `buyer_supplier_id` + قيد آجل واحد
 *     للفاتورة كلها على `supplier_transactions` عبر `supplierSaleLedger`.
 *   • `invoice_note` → `invoice_notes` (Migration 186) + تحديث زيارة العميل.
 *   • idempotency: رقم الفاتورة المكرر يرجع النتيجة الموجودة بلا خصم مزدوج.
 *
 * الأخطاء: `PosCheckoutError` بشكل `{error}` بحالته (JSON)، و`PosCheckoutRaw`
 * نصّي كما يرميه الأصل (`posInt`/`posNum`/`supplierBuyerOr400`).
 */

const { withTransaction } = require('./tx');
const { readSetting } = require('./settings');
const { roundMoney, moneyDp, isValidMoney, isValidQty, MAX_MONEY, strictNum, strictId } = require('./money');
const {
  sanitizeText, sanitizeName, sanitizePhone, sanitizeNotes, sanitizeEnum, num,
  posInt: _posInt, posNum: _posNum,
} = require('./text');
const { ensureWalletId } = require('./wallet-guard');
const { resolveVat: vatOf } = require('./vat');
const { supplierBuyerOr400, supplierSaleLedger, SupplierNotFoundError } = require('./supplier-ledger');
const { resolvePosSeller, recordSalesCommission } = require('./sales-ops');
const loyalty = require('./loyalty');
const { HeldError, errorResponse } = require('./held-invoices');

class PosCheckoutError extends Error {
  constructor(message, status = 400, body = null) {
    super(message);
    this.name = 'PosCheckoutError';
    this.status = status;
    this.body = body;
  }
}
class PosCheckoutRaw extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PosCheckoutRaw';
    this.status = status;
  }
}

class PosCheckoutBackend {
  constructor({ db, held } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة نقطة البيع');
    this.app = db;
    this.held = held || null;
  }

  get conn() { return this.app.db; }

  /**
   * POST /pos-checkout — db.js:7666
   * @param {object} p جسم الطلب كما ترسله شاشة نقطة البيع
   * @param {{userId?:number, username?:string}} session جلسة المستخدم
   */
  checkout(p = {}, session = null) {
    const db = this.conn;
    const heldBackend = this.held;
    const dp = moneyDp(db);
    const posInt = (v, msg) => { try { return _posInt(v, msg); } catch (e) { throw new PosCheckoutRaw(e.message, 400); } };
    const posNum = (v, msg) => { try { return _posNum(v, msg); } catch (e) { throw new PosCheckoutRaw(e.message, 400); } };
    const resolveVat = (sent, gross) => vatOf(db, sent, gross);

    const sellerId = session && session.userId ? session.userId : null;
    const sellerUsername = (session && session.username) || 'unknown';
    p = p || {};

    // 🧾 P4: دفع فاتورة معلّقة — claimed بالكاشير ده + السلة = سطورها + البائع = بائعها
    let held = null;
    if (p.held_invoice_id != null && p.held_invoice_id !== '') {
      const _hp = heldBackend.prepareCheckout(p, session, { resolveVat }); // الضريبة بنفس حساب الدفع
      if (_hp.response) {
        if (_hp.response.status === 200) return _hp.response.body;
        throw new PosCheckoutError(
          (_hp.response.body && _hp.response.body.error) || 'error',
          _hp.response.status,
          _hp.response.body
        );
      }
      held = _hp.held;
    }
    const _posSeller = resolvePosSeller(db, p);
    if (_posSeller.error) throw new PosCheckoutError(_posSeller.error, 400);
    const posSeller = _posSeller.seller;

    // Violent-audit: رقم فاتورة >50 كان يُقصّ صامتًا فيتصادم مع فاتورة
    // أخرى فيُقرأ تكرارًا ولا يُباع. غير النصّ/الأطول يُرفض صراحةً.
    if (p.invoice_number !== undefined && p.invoice_number !== null && p.invoice_number !== ''
        && (typeof p.invoice_number !== 'string' || p.invoice_number.trim().length > 50)) {
      throw new PosCheckoutError('رقم الفاتورة غير صحيح', 400);
    }
    const invoiceNumber = p.invoice_number ? sanitizeText(p.invoice_number, 50) : null;
    const clientId = p.client_id ? posInt(p.client_id, 'invalid_client_id') : null;
    const custName = p.customer_name ? sanitizeName(p.customer_name, 100) : null;
    const custPhone = p.customer_phone ? sanitizePhone(p.customer_phone) : null;
    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) throw new PosCheckoutError('السلة فارغة', 400);

    // 🛒 البيع للمورد (Migration 159) — الطرف إما عميل إما مورد، مش الاتنين.
    const supplierId = p.supplier_id ? posInt(p.supplier_id, 'invalid_supplier_id') : null;
    if (supplierId && clientId) throw new PosCheckoutError('لا يمكن اختيار عميل ومورد لنفس الفاتورة', 400);
    let supplierBuyer = null;
    if (supplierId) {
      try { supplierBuyer = supplierBuyerOr400(db, supplierId); }
      catch (e) { if (e instanceof SupplierNotFoundError) throw new PosCheckoutRaw(e.message, e.status); throw e; }
    }

    const walletTypeMap = { cash: 'cash', mobile_wallet: 'mobile_wallet', instapay: 'mobile_wallet', bank: 'bank', transfer: 'bank', visa: 'mobile_wallet' };

    // helper: توزيع المبلغ المدفوع لصنف على المحافظ + كتابة cash_ledger (نفس منطق الـ routes)
    const writeCashLedger = (paid, payMethod, payMethods, note) => {
      if (!(paid > 0)) return;
      if (Array.isArray(payMethods) && payMethods.length > 0) {
        const totalPM = payMethods.reduce((s, pm) => s + Number(pm.amount || 0), 0);
        let dist = 0;
        payMethods.forEach((pm, idx) => {
          const orig = Number(pm.amount || 0);
          if (orig <= 0) return;
          let amt;
          if (idx === payMethods.length - 1) amt = roundMoney(paid - dist, dp);
          else amt = roundMoney(paid * (totalPM > 0 ? orig / totalPM : 0), dp);
          dist += amt;
          if (amt <= 0) return;
          const wt = walletTypeMap[pm.method] || 'cash';
          const wid = ensureWalletId(db, wt, pm.wallet_id);
          const suffix = payMethods.length > 1 ? ` (${idx + 1}/${payMethods.length})` : '';
          db.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username) VALUES ('in', ?, 'sale', ?, ?, ?, ?, ?)`)
            .run(amt, `${note} (${pm.method})${suffix}`, wt, wid, sellerId, sellerUsername);
        });
      } else {
        const wt = walletTypeMap[payMethod] || 'cash';
        const wid = ensureWalletId(db, wt, (payMethods && payMethods[0]) ? payMethods[0].wallet_id : null);
        db.prepare(`INSERT INTO cash_ledger(kind, amount, ref, note, wallet_type, wallet_id, user_id, username) VALUES ('in', ?, 'sale', ?, ?, ?, ?, ?)`)
          .run(paid, `${note} (${payMethod})`, wt, wid, sellerId, sellerUsername);
      }
    };

    // 🔁 Idempotency: لو نفس رقم الفاتورة اتسجّل قبل كده — نرجّع النتيجة الموجودة كنجاح.
    if (invoiceNumber) {
      const prevSales = db.prepare('SELECT id, device_id, sell_price, client_id FROM sales WHERE invoice_number=?').all(invoiceNumber);
      const prevAcc = db.prepare("SELECT id, accessory_id, quantity, unit_price, client_id FROM accessory_movements WHERE invoice_number=? AND type='sale'").all(invoiceNumber);
      const prevPart = db.prepare(`SELECT movement_id, part_id, quantity, unit_price, client_id FROM repair_parts_pos_sales WHERE branch_id = ? AND invoice_number=?`).all(branchIdOf(db), invoiceNumber);
      const prevIds = [...prevSales.map((r) => r.id),
        ...prevAcc.map((r) => 'acc_' + r.id), ...prevPart.map((r) => 'part_' + r.movement_id)];
      if (prevIds.length > 0) {
        // Idempotent only for the SAME sale. Reusing the number for a
        // different payload must conflict, not silently lose the sale.
        const prevLines = [
          ...prevSales.map((r) => `device:${r.device_id}:1:${Number(r.sell_price)}:${r.client_id ?? ''}`),
          ...prevAcc.map((r) => `accessory:${r.accessory_id}:${Math.abs(Number(r.quantity))}:${Number(r.unit_price)}:${r.client_id ?? ''}`),
          ...prevPart.map((r) => `repair_part:${r.part_id}:${Number(r.quantity)}:${Number(r.unit_price)}:${r.client_id ?? ''}`),
        ].sort();
        const reqLines = items.map((it) => {
          if (!it || typeof it !== 'object') return 'invalid';
          if (it.kind === 'device') return `device:${it.id}:1:${Number(it.price)}:${clientId ?? ''}`;
          if (it.kind === 'accessory') return `accessory:${it.accessory_id}:${Number(it.quantity ?? 1)}:${Number(it.unit_price ?? it.price ?? 0)}:${clientId ?? ''}`;
          if (it.kind === 'repair_part') return `repair_part:${it.part_id}:${Number(it.quantity ?? 1)}:${Number(it.unit_price ?? it.price ?? 0)}:${clientId ?? ''}`;
          return `other:${it.kind}`;
        }).sort();
        if (JSON.stringify(prevLines) !== JSON.stringify(reqLines)) {
          throw new PosCheckoutError('رقم الفاتورة مستخدم بالفعل لعملية مختلفة', 409);
        }
        console.warn('[POS-CHECKOUT] duplicate invoice ' + invoiceNumber + ' → idempotent success (no double charge)');
        return { ok: true, sale_ids: prevIds, count: prevIds.length, duplicate: true };
      }
    }

    // ⛔ سياسة البيع بالخسارة (من الإعدادات): block = رفض أي صنف سعره أقل من التكلفة
    const lossPolicy = readSetting('lossSalePolicy', db) || 'allow_warn';

    let supplierDeferred = 0; // 🛒 الجزء الآجل من البيعة للمورد

    // 🛡️ Audit-C: سلامة مالية — سطور الإكسسوار/القطع كانت تقبل كمية سالبة
    // (تُضخّم المخزون بدل خصمه) وسعرًا/مدفوعًا سالبًا وكمية غير رقمية
    // (تسقط إلى 1 صامتة). الفاتورة المعلّقة ترفض السالب أصلًا؛ هنا نفس
    // القاعدة قبل أي كتابة: كمية موجبة، وباقي المبالغ غير سالبة.
    const checkedNum = (value, fallback, message, optional = false) => {
      if (value === undefined) return fallback;
      if (value === null || value === '') {
        if (optional) return fallback;
        throw new PosCheckoutError(message, 400);
      }
      const n = strictNum(value);
      if (n === null) throw new PosCheckoutError(message, 400);
      return n;
    };
    for (const it of items) {
      if (!it || typeof it !== 'object') throw new PosCheckoutError('سطر فاتورة غير صالح', 400);
      const nonNeg = (field, message, optional = false) => {
        const n = checkedNum(it[field], 0, message, optional);
        if (n < 0 || n > MAX_MONEY) throw new PosCheckoutError(message, 400);
        return n;
      };
      // 🛡️ Audit-A: تقريب المبالغ لمنازل العملة عند الحد — 8000.005 كانت
      // تُخزَّن كما هي فتختلف التقارير عن الدفتر بكسور قرش متراكمة.
      const roundField = (field) => {
        if (it[field] !== undefined && it[field] !== null && it[field] !== '') {
          it[field] = roundMoney(Number(it[field]), dp);
        }
      };
      // دفع مقسوم: كل رجل غير سالبة وداخل السقف (السالب كان يحرّك
      // التوزيع على المحافظ بلا أثر في الإجمالي).
      if (Array.isArray(it.payment_methods)) {
        for (const pm of it.payment_methods) {
          if (!pm || typeof pm !== 'object' || !isValidMoney(pm.amount)) {
            throw new PosCheckoutError('مبلغ طريقة دفع غير صالح', 400);
          }
          if (pm.method !== undefined && pm.method !== null && pm.method !== ''
              && !['cash', 'visa', 'instapay', 'mixed', 'mobile_wallet', 'bank', 'transfer', 'deferred', 'installment', 'card'].includes(String(pm.method).trim().toLowerCase())) {
            throw new PosCheckoutError('طريقة دفع غير صحيحة', 400);
          }
          if (pm.wallet_id !== undefined && pm.wallet_id !== null && pm.wallet_id !== '') {
            if (strictId(pm.wallet_id) === null) {
              throw new PosCheckoutError('معرف المحفظة غير صحيح', 400);
            }
            // محفظة فرع آخر/مجهولة كانت تُحوَّل صامتًا لافتراضية الفرع.
            const w = db.prepare('SELECT id FROM payment_wallets WHERE id = ? AND is_active = 1 AND branch_id = ?')
              .get(strictId(pm.wallet_id), branchIdOf(db));
            if (!w) throw new PosCheckoutError('المحفظة غير موجودة أو معطلة', 400);
          }
        }
      }
      if (it.kind === 'device') {
        if (strictId(it.id) === null) throw new PosCheckoutError('invalid_id', 400);
        const price = checkedNum(it.price, 0, 'سعر غير صالح');
        if (!(price > 0)) throw new PosCheckoutError('سعر غير صالح', 400);
        if (price > MAX_MONEY) throw new PosCheckoutError('سعر غير صالح', 400);
        const paid = nonNeg('amount_paid', 'المبلغ المدفوع لا يمكن أن يكون سالبًا');
        const discount = nonNeg('discount', 'الخصم لا يمكن أن يكون سالبًا', true);
        const extraFees = nonNeg('extra_fees', 'الرسوم الإضافية لا يمكن أن تكون سالبة', true);
        nonNeg('vat_amount', 'الضريبة لا يمكن أن تكون سالبة', true);
        // خصم أكبر من السعر+الرسوم أو مدفوع أكبر من المستحق = مال من العدم
        if (discount > price + extraFees + 0.005) throw new PosCheckoutError('الخصم أكبر من سعر الجهاز', 400);
        if (paid > Math.max(0, price - discount + extraFees) + 0.005) {
          throw new PosCheckoutError('المبلغ المدفوع أكبر من المستحق', 400);
        }
        ['price', 'amount_paid', 'discount', 'extra_fees'].forEach(roundField);
      } else if (it.kind === 'accessory' || it.kind === 'repair_part') {
        if (strictId(it.kind === 'accessory' ? it.accessory_id : it.part_id) === null) {
          throw new PosCheckoutError(it.kind === 'accessory' ? 'invalid_accessory' : 'invalid_part', 400);
        }
        const quantity = checkedNum(it.quantity, 1, 'كمية غير صالحة');
        if (!isValidQty(quantity)) throw new PosCheckoutError('الكمية يجب أن تكون عددًا صحيحًا أكبر من صفر', 400);
        const unitPrice = nonNeg('unit_price', 'السعر لا يمكن أن يكون سالبًا');
        const discount = nonNeg('discount', 'الخصم لا يمكن أن يكون سالبًا', true);
        const extraFees = nonNeg('extra_fees', 'الرسوم الإضافية لا يمكن أن تكون سالبة', true);
        nonNeg('vat_amount', 'الضريبة لا يمكن أن تكون سالبة', true);
        const gross = unitPrice * quantity;
        if (gross > MAX_MONEY) throw new PosCheckoutError('إجمالي السطر غير صالح', 400);
        if (discount > gross + extraFees + 0.005) throw new PosCheckoutError('الخصم أكبر من إجمالي السطر', 400);
        // total_price عند الشاشة إما الإجمالي قبل الخصم أو بعده — غير
        // ذلك (250×1 بإجمالي 1) دفتر يكذب: مخزون يخرج وإيراد لا يطابقه.
        let totalPrice;
        if (it.total_price === undefined) {
          totalPrice = Math.max(0, gross - discount);
        } else {
          totalPrice = nonNeg('total_price', 'إجمالي السطر لا يمكن أن يكون سالبًا');
          const net = Math.max(0, gross - discount);
          if (Math.abs(totalPrice - gross) > 0.01 && Math.abs(totalPrice - net) > 0.01) {
            throw new PosCheckoutError('إجمالي السطر لا يطابق السعر × الكمية', 400);
          }
        }
        const paid = it.paid_amount === undefined
          ? totalPrice
          : nonNeg('paid_amount', 'المبلغ المدفوع لا يمكن أن يكون سالبًا');
        const due = Math.max(totalPrice, Math.max(0, gross - discount)) + extraFees;
        if (paid > due + 0.005) throw new PosCheckoutError('المبلغ المدفوع أكبر من المستحق', 400);
        ['unit_price', 'total_price', 'paid_amount', 'discount', 'extra_fees'].forEach(roundField);
      }
    }

    const stampPosSeller = (table, rowId, seller) => {
      if (!seller || !rowId) return;
      if (!['sales', 'accessory_movements', 'repair_parts_pos_sales'].includes(table)) return;
      db.prepare(`UPDATE ${table} SET seller_employee_id = ?, seller_employee_name = ? WHERE id = ?`).run(seller.id, seller.name, rowId);
    };

    const saveInvoiceNote = (inv, rawNote) => {
      if (!inv || rawNote === undefined || rawNote === null) return;
      try {
        const note = sanitizeNotes(String(rawNote).replace(/\r\n?/g, '\n'), 300).trim();
        if (!note) return;
        db.prepare(`
          INSERT INTO invoice_notes (invoice_number, note) VALUES (?, ?)
          ON CONFLICT(invoice_number) DO UPDATE SET note = excluded.note, updated_at = datetime('now', 'localtime')
        `).run(String(inv), note);
      } catch (e) {
        console.warn('[INVOICE-NOTE] save failed for ' + inv + ':', e.message);
      }
    };

    const tx = () => withTransaction(db, () => {
      const saleIds = [];
      supplierDeferred = 0;
      for (const it of items) {
        const kind = it.kind;
        const payMethod = sanitizeEnum(it.payment_method, ['cash', 'visa', 'instapay', 'mixed', 'mobile_wallet', 'bank', 'transfer', 'deferred', 'installment'], 'cash');
        const payMethods = Array.isArray(it.payment_methods) ? it.payment_methods : null;
        const payMethodsJson = payMethods ? JSON.stringify(payMethods) : null;

        if (kind === 'device') {
          const id = posInt(it.id, 'invalid_id');
          const price = posNum(it.price, 'invalid_price');
          const paid = num(it.amount_paid, 0);
          const discount = num(it.discount, 0);
          const extraFees = num(it.extra_fees, 0);
          // 🧾 الضريبة داخلة في price — مسجّلة لوحدها (الإيراد بيطرحها)
          const { vat, rate: vatRate } = resolveVat(it.vat_amount, price - discount);
          const dev = db.prepare('SELECT * FROM devices WHERE id=?').get(id);
          if (!dev) throw new Error('device_not_found');
          if (!heldBackend.checkoutDeviceOk(dev, held)) throw new Error('device_not_in_stock'); // P4: أو محجوز للفاتورة دي
          if (lossPolicy === 'block' && (dev.purchase_cost || 0) > 0 && (price - vat - discount) < dev.purchase_cost) {
            throw new Error(`loss_sale_blocked:${[dev.type, dev.model].filter(Boolean).join(' ') || 'جهاز'}`);
          }
          const due = Math.max(0, price - discount + extraFees - Math.max(0, paid));
          if (clientId && due > 0) {
            const client = db.prepare('SELECT credit_limit, name FROM clients WHERE id = ?').get(clientId);
            if (client && client.credit_limit > 0) {
              const cb = db.prepare(`SELECT COALESCE(SUM(CASE WHEN status='completed' THEN (sell_price - discount + extra_fees - paid_now) WHEN status='returned' THEN -(refund_amount + COALESCE(return_fee, 0) - paid_now) ELSE 0 END),0) cb FROM sales WHERE client_id = ?`).get(clientId);
              const newBal = (cb?.cb || 0) + due;
              if (newBal > client.credit_limit) throw new Error(`credit_limit_exceeded:${client.name}:${client.credit_limit}:${cb?.cb || 0}:${newBal}`);
            }
          }
          const saleInfo = db.prepare(`INSERT INTO sales(device_id,sell_price,discount,extra_fees,vat_amount,vat_rate,customer_name,customer_phone,client_id,buyer_supplier_id,paid_now,payment_method,payment_methods,invoice_number,user_id,username,cost_at_sale,is_wholesale) VALUES (@did,@price,@discount,@extraFees,@vat,@vatRate,@name,@phone,@cid,@bsid,@paid,@method,@methods,@invoice,@userId,@username,@costAtSale,@isWholesale)`)
            .run({ did: id, price, discount, extraFees, vat, vatRate, name: custName, phone: custPhone, cid: clientId, bsid: supplierId, paid, method: payMethod, methods: payMethodsJson, invoice: invoiceNumber, userId: sellerId, username: sellerUsername, costAtSale: (dev.purchase_cost != null ? dev.purchase_cost : null), isWholesale: (it.is_wholesale === 1 || it.is_wholesale === true) ? 1 : 0 });
          db.prepare("UPDATE devices SET status='sold', updated_at=datetime('now','localtime') WHERE id=?").run(id);
          if (supplierId) supplierDeferred += Math.max(0, price - discount + extraFees - Math.max(0, paid));
          const label = [dev.type, dev.model, dev.storage, dev.color].filter(Boolean).join(' - ');
          writeCashLedger(paid, payMethod, payMethods, `بيع ${label || 'جهاز'} - فاتورة#${saleInfo.lastInsertRowid}`);
          stampPosSeller('sales', saleInfo.lastInsertRowid, posSeller);
          // 💰 عمولة البائع على ربح الجهاز (بيع - ضريبة - خصم - تكلفة؛ بدون الرسوم الإضافية)
          recordSalesCommission(db, {
            userId: sellerId, sellerEmployeeId: posSeller && posSeller.id, invoiceNumber,
            saleType: 'device', saleId: saleInfo.lastInsertRowid,
            profit: price - vat - discount - (dev.purchase_cost || 0),
          });
          // ⭐ نقاط الولاء على المدفوع فعلاً (الأساس بدون الرسوم الإضافية ولا الضريبة)
          loyalty.accrueOnSale(db, {
            clientId, category: 'device',
            netTotal: price - vat - discount, paidNow: paid,
            refType: 'sale', refId: saleInfo.lastInsertRowid,
            isWholesale: (it.is_wholesale === 1 || it.is_wholesale === true),
            userId: sellerId, username: sellerUsername,
          });
          saleIds.push(saleInfo.lastInsertRowid);

        } else if (kind === 'accessory') {
          const accessoryId = posInt(it.accessory_id, 'invalid_accessory');
          const quantity = num(it.quantity, 1);
          const unitPrice = num(it.unit_price, 0);
          const discount = num(it.discount, 0);
          const extraFees = num(it.extra_fees, 0);
          const totalPrice = num(it.total_price, unitPrice * quantity - discount);
          const paidAmount = it.paid_amount !== undefined ? num(it.paid_amount, 0) : totalPrice;
          // 🧾 الضريبة داخلة في total_price (اللي فيه الرسوم كمان) — الوعاء من غير الرسوم
          const { vat, rate: vatRate } = resolveVat(it.vat_amount, totalPrice - extraFees);
          const acc = db.prepare('SELECT * FROM accessories WHERE id = ?').get(accessoryId);
          if (!acc) throw new Error('الإكسسوار غير موجود');
          heldBackend.assertQtyAvailable('accessory', accessoryId, quantity, { excludeHeldId: held && held.id }); // P4: المحجوز لفواتير معلّقة
          const dec = db.prepare('UPDATE accessories SET quantity = quantity - ? WHERE id = ? AND quantity >= ?').run(quantity, accessoryId, quantity);
          if (dec.changes === 0) throw new Error(`الكمية المتاحة من "${acc.name}" غير كافية`);
          const qAfter = db.prepare('SELECT quantity FROM accessories WHERE id = ?').get(accessoryId).quantity;
          const costPrice = acc.cost_price || acc.purchase_price || 0;
          if (lossPolicy === 'block' && costPrice > 0 && (totalPrice - vat) < costPrice * quantity) {
            throw new Error(`loss_sale_blocked:${acc.name}`);
          }
          // ✅ F4: cost_at_sale = تكلفة وحدة الإكسسوار وقت البيع (لقطة تاريخية)
          const result = db.prepare(`INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, discount, extra_fees, vat_amount, vat_rate, client_id, buyer_supplier_id, client_name, client_phone, payment_method, payment_methods, notes, invoice_number, user_id, username, cost_at_sale, is_wholesale, created_at) VALUES (?, 'sale', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`)
            .run(accessoryId, -quantity, qAfter + quantity, qAfter, unitPrice, totalPrice, paidAmount, discount, extraFees, vat, vatRate, clientId, supplierId, custName, custPhone, payMethod, payMethodsJson, it.notes || null, invoiceNumber, sellerId, sellerUsername, costPrice, (it.is_wholesale === 1 || it.is_wholesale === true) ? 1 : 0);
          if (supplierId) supplierDeferred += Math.max(0, totalPrice - Math.max(0, paidAmount));
          writeCashLedger(paidAmount, payMethod, payMethods, `بيع ${acc.name} - ${quantity} قطعة`);
          stampPosSeller('accessory_movements', result.lastInsertRowid, posSeller);
          // 💰 عمولة البائع على ربح الإكسسوار (الإجمالي بعد الخصم - الضريبة - التكلفة)
          recordSalesCommission(db, {
            userId: sellerId, sellerEmployeeId: posSeller && posSeller.id, invoiceNumber,
            saleType: 'accessory', saleId: result.lastInsertRowid,
            profit: totalPrice - vat - (costPrice * quantity),
          });
          // ⭐ نقاط الولاء على المدفوع فعلاً (الأساس بدون الرسوم الإضافية ولا الضريبة)
          loyalty.accrueOnSale(db, {
            clientId, category: 'accessory',
            netTotal: totalPrice - vat, paidNow: paidAmount,
            refType: 'accessory_sale', refId: result.lastInsertRowid,
            isWholesale: (it.is_wholesale === 1 || it.is_wholesale === true),
            userId: sellerId, username: sellerUsername,
          });
          saleIds.push('acc_' + result.lastInsertRowid);

        } else if (kind === 'repair_part') {
          const partId = posInt(it.part_id, 'invalid_part');
          const quantity = num(it.quantity, 1);
          const unitPrice = num(it.unit_price, 0);
          const discount = num(it.discount, 0);
          const extraFees = num(it.extra_fees, 0);
          const totalPrice = num(it.total_price, unitPrice * quantity - discount);
          const paidAmount = it.paid_amount !== undefined ? num(it.paid_amount, 0) : totalPrice;
          // 🧾 الضريبة داخلة في total_price — الوعاء من غير الرسوم الإضافية
          const { vat, rate: vatRate } = resolveVat(it.vat_amount, totalPrice - extraFees);
          const part = db.prepare('SELECT * FROM repair_parts WHERE id = ?').get(partId);
          if (!part) throw new Error('قطعة الغيار غير موجودة');
          // 🔒 المحجوز لتذاكر الصيانة مش معروض للبيع
          const rsvMix = db.prepare("SELECT COALESCE(SUM(qty), 0) t FROM repair_ticket_parts WHERE part_id = ? AND status = 'reserved'").get(partId).t || 0;
          if (part.qty - rsvMix < quantity) {
            throw new Error(`الكمية المتاحة من "${part.name}" غير كافية — المخزون ${part.qty} منه ${rsvMix} محجوز لتذاكر صيانة (المتاح للبيع ${Math.max(0, part.qty - rsvMix)})`);
          }
          heldBackend.assertQtyAvailable('repair_part', partId, quantity, { excludeHeldId: held && held.id }); // P4: + المحجوز لفواتير معلّقة
          const dec = db.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ? AND qty >= ?').run(quantity, partId, quantity);
          if (dec.changes === 0) throw new Error(`الكمية المتاحة من "${part.name}" غير كافية`);
          const qAfter = db.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(partId).qty;
          const costPrice = part.unit_cost || 0;
          if (lossPolicy === 'block' && costPrice > 0 && (totalPrice - vat) < costPrice * quantity) {
            throw new Error(`loss_sale_blocked:${part.name}`);
          }
          const profit = totalPrice - vat - (costPrice * quantity);
          const mv = db.prepare("INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note, created_at) VALUES (?, 'pos_sale', ?, ?, ?, datetime('now','localtime'))")
            .run(partId, -quantity, costPrice, `بيع POS - الفاتورة: ${invoiceNumber || 'بدون'}`);
          const rpsInfo = db.prepare(`INSERT INTO repair_parts_pos_sales (part_id, movement_id, quantity, quantity_before, quantity_after, unit_price, total_price, paid_amount, cost_price, profit, discount, extra_fees, vat_amount, vat_rate, client_id, buyer_supplier_id, client_name, client_phone, payment_method, payment_methods, notes, invoice_number, user_id, username, is_wholesale, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))`)
            .run(partId, mv.lastInsertRowid, quantity, qAfter + quantity, qAfter, unitPrice, totalPrice, paidAmount, costPrice, profit, discount, extraFees, vat, vatRate, clientId, supplierId, custName, custPhone, payMethod, payMethodsJson, it.notes || null, invoiceNumber, sellerId, sellerUsername, (it.is_wholesale === 1 || it.is_wholesale === true) ? 1 : 0);
          if (supplierId) supplierDeferred += Math.max(0, totalPrice - Math.max(0, paidAmount));
          writeCashLedger(paidAmount, payMethod, payMethods, `بيع قطعة ${part.name} - ${quantity}`);
          stampPosSeller('repair_parts_pos_sales', rpsInfo.lastInsertRowid, posSeller);
          // 💰 عمولة البائع على ربح قطعة الغيار (نفس profit المحسوب فوق)
          recordSalesCommission(db, {
            userId: sellerId, sellerEmployeeId: posSeller && posSeller.id, invoiceNumber,
            saleType: 'repair_part', saleId: mv.lastInsertRowid,
            profit,
          });
          // ⭐ نقاط الولاء — المرجع هو صف repair_parts_pos_sales (مش الحركة)
          loyalty.accrueOnSale(db, {
            clientId, category: 'repair_part',
            netTotal: totalPrice - vat, paidNow: paidAmount,
            refType: 'repair_part_sale', refId: rpsInfo.lastInsertRowid,
            isWholesale: (it.is_wholesale === 1 || it.is_wholesale === true),
            userId: sellerId, username: sellerUsername,
          });
          saleIds.push('part_' + mv.lastInsertRowid);

        } else {
          throw new Error('نوع صنف غير معروف: ' + kind);
        }
      }
      // تحديث زيارة العميل مرة واحدة
      if (clientId) {
        db.prepare("UPDATE clients SET last_visit = datetime('now','localtime'), visit_count = COALESCE(visit_count,0)+1 WHERE id = ?").run(clientId);
      }

      // 🛒 قيد واحد للفاتورة كلها على دفتر المورد — مش قيد لكل صنف.
      if (supplierId && supplierDeferred > 0) {
        supplierSaleLedger(db, {
          supplierId, amount: supplierDeferred, invoiceNumber,
          refType: 'pos_sale', refId: null, user: sellerUsername,
          note: ('بيع للمورد ' + (supplierBuyer ? supplierBuyer.name : '')
            + (invoiceNumber ? ' - فاتورة ' + invoiceNumber : '')).trim(),
        });
      }
      // 📝 ملاحظة الفاتورة (M186) — نفس المعاملة
      saveInvoiceNote(invoiceNumber, p.invoice_note);
      // 🧾 P4: الفاتورة المعلّقة completed + فك الحجز — نفس المعاملة
      if (held) heldBackend.completeHeld(held, { invoiceNumber, saleIds, session });
      return saleIds;
    });

    try {
      const saleIds = tx();
      return { ok: true, sale_ids: saleIds, count: saleIds.length };
    } catch (txError) {
      console.error('[POS-CHECKOUT] rollback:', txError.message);
      if (txError instanceof HeldError) {
        const r = errorResponse(txError);
        throw new PosCheckoutError(r.body.error, r.status, r.body);
      }
      // ⚠️ سلوك الأصل حرفيًا: `posInt`/`posNum` داخل المعاملة يرمون `Response`
      //    (بلا `.message`)، فالشرط `txError.message.startsWith` بيرمي TypeError
      //    ويطلع 500 بنفس رسالة المحرّك. `PosCheckoutRaw` هنا بديل الـResponse،
      //    فبنعامله كـ`undefined` في نفس المكان عشان النتيجة تفضل مطابقة.
      // Violent-audit: كان هذا يرمي TypeError فيردّ 500 على إدخال خاطئ
      // (معرّف/سعر) — الإدخال الخاطئ 400 برسالة واضحة، والتراجع كامل.
      if (txError instanceof PosCheckoutRaw) throw new PosCheckoutError(txError.message, 400);
      const txMsg = txError.message || '';
      if (txMsg === 'device_not_found') throw new PosCheckoutError('أحد الأجهزة غير موجود', 404);
      if (txMsg === 'device_not_in_stock') throw new PosCheckoutError('أحد الأجهزة تم بيعه بالفعل', 409);
      if (txMsg.startsWith('loss_sale_blocked:')) {
        const itemName = txMsg.split(':')[1] || '';
        throw new PosCheckoutError(`البيع بالخسارة غير مسموح — "${itemName}" سعره أقل من التكلفة (يمكن تغيير ذلك من الإعدادات)`, 400);
      }
      if (txMsg.startsWith('credit_limit_exceeded:')) {
        const parts = txMsg.split(':');
        throw new PosCheckoutError(`تجاوز الحد الائتماني للعميل ${parts[1]}. الحد: ${parts[2]}، الرصيد الحالي: ${parts[3]}، الجديد: ${parts[4]}`, 400);
      }
      throw new PosCheckoutError('فشل إتمام البيع (تم التراجع عن كل العملية): ' + txMsg, 400);
    }
  }
}

/** فرع الجهاز — نفس `ownBranchOnly('')` في الأصل. */
function branchIdOf(db) {
  try {
    const r = db.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return (r && r.branch_id) || 1;
  } catch (_e) { return 1; }
}

module.exports = { PosCheckoutBackend, PosCheckoutError, PosCheckoutRaw };
