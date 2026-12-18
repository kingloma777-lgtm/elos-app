'use strict';

/**
 * 🧾 فواتير توريد الإكسسوارات وقطع الصيانة — إنشاء/تعديل/حذف.
 *
 *   POST   /purchase-invoices            db.js:31338 (منطق الإنشاء 30556)
 *   PUT    /purchase-invoices/:id        db.js:31357 (منطق التعديل 31156)
 *   PUT    /purchase-invoices/:id/cancel db.js:31380
 *   DELETE /purchase-invoices/:id        db.js:31466
 *
 * الشاشة: `item-purchases.js` — بنود إكسسوار (`accessory_id`) أو قطعة
 * (`part_id`)، رسوم إضافية (تتوزع على التكلفة أو لا)، دفع جزئي/آجل،
 * ومدفوع فوق الإجمالي = تسوية رصيد مورد سابق.
 *
 * ثوابت لا تُكسر هنا:
 *   · كل شيء في معاملة واحدة: رأس + بنود + مخزون + حركات + خزنة + دفتر
 *     مورد. لا كتابة جزئية عند أي رفض.
 *   · فرع الكتابة = فرع الجهاز؛ المربوط بفرع آخر لا يرى/لا يكتب (عزل
 *     فروع مقصود — الأصل كان يكتب عبر الفروع). الصنف/المورد/المخزن/
 *     المحفظة لازم يكونوا في نفس الفرع ونشطين.
 *   · باقي بلا مورد لا يتبخر، وتسوية فوق رصيد المورد مرفوضة، وحارس
 *     الخزنة السالبة قبل الكتابة.
 *   · التعديل/الحذف للمدير، وممنوعان على فاتورة عليها مرتجع مورد أو
 *     غير مكتملة، وخفض الكمية لا ينزل تحت المتصرف ولا تحت المحجوز
 *     لفاتورة معلّقة.
 *   · تعديل فاتورة مدفوعها المسجّل لا يطابق صافي حركات الخزنة
 *     الحي مرفوض 409 كما الأصل (db.js:31183) — ومنه فاتورة فيها
 *     تسوية: `paid_amount` مقصوص عند الإجمالي والخزنة تحمل النقد
 *     كله، فإعادة إرسال نموذج التعديل كانت تفكّ التسوية بصمت
 *     وترجعها لرصيد المورد (فرق 120 مقيس مقارنًا بـ4.3.1).
 *   · الإلغاء يعكس المخزون والحالة فقط كما الأصل، بلا عكس خزنة/
 *     مورد (الحذف هو العكس الكامل) — وبنود قطع الصيانة تُلغى
 *     فعلًا هنا؛ الأصل كان ينهار عليها بـ500 (NOT NULL accessory_id).
 */

const { BackendError, ValidationError, NotFoundError, CODES } = require('./errors');
const { moneyDp, roundMoney, moneyEpsilon, isValidMoney, isValidQty, strictNum } = require('./money');
const { withTransaction } = require('./tx');
const { sanitizeText, sanitizeNotes, posInt } = require('./text');
const { currentBranchId } = require('./settings');
const { autoSellPrice } = require('./auto-price');
const { normalizeLocation } = require('./item-location');
const { trackCostChange } = require('./inventory-revaluation');
const { walletAvailable, safeNegativeBlocked, insufficientMessage, WALLET_NAMES } = require('./safe-balance');
const { decrementBlockResponse } = require('./held-guard');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { nextInvoiceNumber } = require('./counters');
const purchaseEdit = require('./purchase-edit');

const METHODS = ['cash', 'mobile_wallet', 'bank', 'deferred'];
const SAFE_METHOD = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer' };

const ITEM = {
  accessory: {
    table: 'accessories', qtyCol: 'quantity', costCol: 'purchase_price',
    sellCol: 'sell_price', autoKind: 'accessories', heldKind: 'accessory',
    movementTable: 'accessory_movements', movementType: 'purchase',
    movementCostCol: 'unit_price', itemCol: 'accessory_id', label: 'الإكسسوار',
  },
  repair_part: {
    table: 'repair_parts', qtyCol: 'qty', costCol: 'unit_cost',
    sellCol: 'sell_price', autoKind: 'repair_parts', heldKind: 'repair_part',
    movementTable: 'repair_parts_movements', movementType: 'in',
    movementCostCol: 'unit_cost', itemCol: 'part_id', label: 'قطعة الصيانة',
  },
};

class PurchaseInvoicesBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لفواتير التوريد');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  _r(v) { return roundMoney(Number(v) || 0, this._dp()); }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const n = Number(userId);
      if (Number.isInteger(n) && n > 0
          && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(n)) uid = n;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* سجل التدقيق لا يمنع العملية */ }
  }

  _userIdOrNull(userId) {
    const n = Number(userId);
    if (!Number.isInteger(n) || n <= 0) return null;
    return this.conn.prepare('SELECT id FROM users WHERE id = ?').get(n) ? n : null;
  }

  /**
   * فرع الكتابة: فرع الجهاز (حارس الفروع في القاعدة يرفض غيره).
   * المربوط بفرع مختلف: للإنشاء 403، ولصف موجود 404 كأنه غير موجود.
   */
  _branch(actor, existing) {
    const branch = Number(currentBranchId(this.conn)) || 1;
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0 && bound !== branch) {
      if (existing) throw new NotFoundError('purchase-invoices', 'invoice', 'الفاتورة غير موجودة');
      throw new BackendError(CODES.FORBIDDEN,
        'حسابك مربوط بفرع تاني — فواتير التوريد تتسجل من جهاز الفرع نفسه');
    }
    return branch;
  }

  _adminOnly(actor) {
    if (!actor || actor.role !== 'admin') {
      throw new BackendError(CODES.FORBIDDEN, 'هذه العملية مخصصة للمديرين فقط');
    }
  }

  _itemRow(kind, id, branch) {
    const cfg = ITEM[kind];
    return this.conn.prepare(
      `SELECT * FROM ${cfg.table} WHERE id = ? AND branch_id = ? AND COALESCE(is_active, 1) = 1`
    ).get(id, branch) || null;
  }

  /**
   * تحقق وتطبيع جسم الفاتورة (إنشاء/تعديل) — بلا أي كتابة.
   * @returns normalized invoice (items with effective unit cost, totals…)
   */
  _validate(p, branch) {
    const db = this.conn;
    const dp = this._dp();
    const eps = moneyEpsilon(dp);
    const body = p || {};

    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new ValidationError('purchase-invoices', 'items', 'الفاتورة لازم يكون فيها صنف واحد على الأقل');
    }
    if (body.items.length > 1000) {
      throw new ValidationError('purchase-invoices', 'items', 'عدد بنود الفاتورة كبير زيادة عن الحد');
    }

    const feesRaw = body.additional_fees === undefined || body.additional_fees === null
      ? 0 : body.additional_fees;
    if (!isValidMoney(feesRaw)) {
      throw new ValidationError('purchase-invoices', 'additional_fees', 'الرسوم الإضافية غير صالحة');
    }
    const fees = this._r(strictNum(feesRaw));
    const distribute = body.distribute_fees === true || body.distribute_fees === 1;

    const items = body.items.map((raw, i) => {
      const it = raw || {};
      const hasAcc = it.accessory_id !== undefined && it.accessory_id !== null && it.accessory_id !== '';
      const hasPart = it.part_id !== undefined && it.part_id !== null && it.part_id !== '';
      if (hasAcc === hasPart) {
        throw new ValidationError('purchase-invoices', 'items',
          `البند ${i + 1}: لازم صنف واحد (إكسسوار أو قطعة صيانة)`);
      }
      const kind = hasAcc ? 'accessory' : 'repair_part';
      const id = posInt(hasAcc ? it.accessory_id : it.part_id, `البند ${i + 1}: الصنف غير صالح`, 'items');
      if (!isValidQty(it.quantity)) {
        throw new ValidationError('purchase-invoices', 'quantity',
          `البند ${i + 1}: الكمية لازم تكون عددًا صحيحًا أكبر من صفر`);
      }
      if (!isValidMoney(it.unit_price, { positive: true })) {
        throw new ValidationError('purchase-invoices', 'unit_price',
          `البند ${i + 1}: سعر الوحدة لازم يكون أكبر من صفر`);
      }
      const qty = strictNum(it.quantity);
      const unitPrice = this._r(strictNum(it.unit_price));
      const row = this._itemRow(kind, id, branch);
      if (!row) {
        throw new ValidationError('purchase-invoices', 'items',
          `البند ${i + 1}: ${ITEM[kind].label} غير موجود في هذا الفرع`);
      }
      const priceOrNull = (v, field) => {
        if (v === undefined || v === null || v === '') return null;
        if (!isValidMoney(v)) {
          throw new ValidationError('purchase-invoices', field, `البند ${i + 1}: السعر الجديد غير صالح`);
        }
        const n = this._r(strictNum(v));
        return n > 0 ? n : null;
      };
      let warehouseId = null;
      let warehouseName = null;
      if (it.warehouse_id !== undefined && it.warehouse_id !== null && it.warehouse_id !== '') {
        warehouseId = posInt(it.warehouse_id, `البند ${i + 1}: المخزن غير صالح`, 'warehouse_id');
        const w = db.prepare(
          'SELECT id, name FROM warehouses WHERE id = ? AND branch_id = ? AND COALESCE(is_active, 1) = 1'
        ).get(warehouseId, branch);
        if (!w) {
          throw new ValidationError('purchase-invoices', 'warehouse_id',
            `البند ${i + 1}: المخزن غير موجود في هذا الفرع`);
        }
        warehouseName = w.name;
      }
      return {
        kind, id, qty, unitPrice,
        lineTotal: this._r(qty * unitPrice),
        effUnit: unitPrice,
        newSell: priceOrNull(it.new_sell_price, 'new_sell_price'),
        newWholesale: priceOrNull(it.new_wholesale_price, 'new_wholesale_price'),
        warehouseId, warehouseName,
        location: normalizeLocation(it.location),
        name: row.name,
      };
    });

    const itemsTotal = this._r(items.reduce((s, l) => s + l.lineTotal, 0));
    const total = this._r(itemsTotal + fees);
    if (distribute && fees > eps && itemsTotal > eps) {
      for (const l of items) {
        l.effUnit = this._r(l.unitPrice + (fees * (l.lineTotal / itemsTotal)) / l.qty);
      }
    }

    const method = body.payment_method === undefined || body.payment_method === null || body.payment_method === ''
      ? 'cash' : String(body.payment_method);
    if (!METHODS.includes(method)) {
      throw new ValidationError('purchase-invoices', 'payment_method', 'طريقة الدفع غير صالحة');
    }
    const paidRaw = body.paid_amount === undefined || body.paid_amount === null ? 0 : body.paid_amount;
    if (!isValidMoney(paidRaw)) {
      throw new ValidationError('purchase-invoices', 'paid_amount', 'المبلغ المدفوع غير صالح');
    }
    // الآجل دين على مورد بالتعريف: أي «مدفوع» واصل معه بقايا خانة في
    // الشاشة، لا نقد خرج — يُصفَّر كما في تعديل الأصل.
    const paid = method === 'deferred' ? 0 : this._r(strictNum(paidRaw));

    let supplier = null;
    if (body.supplier_id !== undefined && body.supplier_id !== null && body.supplier_id !== '') {
      const sid = posInt(body.supplier_id, 'المورد غير صالح', 'supplier_id');
      supplier = db.prepare(
        `SELECT * FROM suppliers WHERE id = ? AND branch_id = ?
           AND COALESCE(is_active, 1) = 1 AND deleted_at IS NULL`
      ).get(sid, branch) || null;
      if (!supplier) {
        throw new ValidationError('purchase-invoices', 'supplier_id', 'المورد غير موجود في هذا الفرع');
      }
    }
    if (method === 'deferred' && !supplier) {
      throw new ValidationError('purchase-invoices', 'supplier_id',
        'الفاتورة الآجلة لازم تتسجل على مورد — اختر المورد الأول، أو غيّر طريقة الدفع.');
    }

    let walletType = null;
    let walletId = null;
    if (method !== 'deferred') {
      walletType = body.wallet_type === undefined || body.wallet_type === null || body.wallet_type === ''
        ? method : String(body.wallet_type);
      if (walletType !== method) {
        throw new ValidationError('purchase-invoices', 'wallet_type',
          'محفظة الدفع لا تطابق طريقة الدفع');
      }
      if (body.wallet_id !== undefined && body.wallet_id !== null && body.wallet_id !== '') {
        walletId = posInt(body.wallet_id, 'المحفظة غير صالحة', 'wallet_id');
        const w = db.prepare(
          `SELECT id FROM payment_wallets WHERE id = ? AND branch_id = ?
             AND type = ? AND COALESCE(is_active, 1) = 1`
        ).get(walletId, branch, walletType);
        if (!w) {
          throw new ValidationError('purchase-invoices', 'wallet_id',
            'المحفظة غير موجودة في هذا الفرع أو لا تطابق طريقة الدفع');
        }
      }
    }

    let date = null;
    if (body.invoice_date !== undefined && body.invoice_date !== null && body.invoice_date !== '') {
      const s = String(body.invoice_date).trim().slice(0, 10);
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
      if (!d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1
          || d.getUTCDate() !== +m[3]) {
        throw new ValidationError('purchase-invoices', 'invoice_date', 'تاريخ الفاتورة غير صالح');
      }
      date = s;
    }

    return {
      items, itemsTotal, fees, total, method, paid, supplier,
      walletType, walletId, date,
      notes: sanitizeNotes(body.notes, 2000) || null,
      useWeighted: body.use_weighted_avg === true || body.use_weighted_avg === 1,
      hasAccessory: items.some((l) => l.kind === 'accessory'),
    };
  }

  /** باقي بلا مورد / تسوية فوق الرصيد — قواعد الإنشاء. */
  _checkCreateMoney(norm) {
    const eps = moneyEpsilon(this._dp());
    const { total, paid, supplier } = norm;
    if (!supplier && total - paid > eps) {
      throw new ValidationError('purchase-invoices', 'paid_amount',
        `فيه ${this._r(total - paid)} باقيين على الفاتورة — اختار المورد عشان يتسجلوا عليه، أو ادفع المبلغ كله.`);
    }
    const settlement = Math.max(this._r(paid - total), 0);
    if (settlement > eps) {
      if (!supplier) {
        throw new ValidationError('purchase-invoices', 'paid_amount',
          'المبلغ المدفوع أكبر من إجمالي الفاتورة ومفيش تسوية من غير مورد.');
      }
      const balance = this._r(supplier.balance);
      if (balance <= eps) {
        throw new ValidationError('purchase-invoices', 'paid_amount',
          'المبلغ المدفوع أكبر من إجمالي الفاتورة والمورد مالوش رصيد سابق للتسوية.');
      }
      if (settlement - balance > eps) {
        throw new ValidationError('purchase-invoices', 'paid_amount',
          `مبلغ التسوية (${settlement}) أكبر من رصيد المورد (${balance}). الحد الأقصى للدفع: ${this._r(total + balance)}`);
      }
    }
    return settlement;
  }

  /**
   * تطبيق بنود على المخزون + بنود الفاتورة + الحركات (داخل معاملة).
   * `keepCost`: مفاتيح `kind:id` تكلفتها لا تُمسّ (توريد أحدث غطّاها).
   */
  _applyItems(invoiceId, invoiceNumber, norm, actor, branch, { isEdit = false, keepCost = new Set() } = {}) {
    const db = this.conn;
    const username = sanitizeText(actor && actor.username, 100) || null;
    for (const line of norm.items) {
      const cfg = ITEM[line.kind];
      const row = this._itemRow(line.kind, line.id, branch);
      if (!row) {
        throw new ValidationError('purchase-invoices', 'items',
          `${cfg.label} «${line.name}» غير موجود في هذا الفرع`);
      }
      const oldQty = Number(row[cfg.qtyCol]) || 0;
      const oldCost = this._r(row[cfg.costCol]);
      const weighted = norm.useWeighted && oldQty > 0 && oldCost > 0 && line.effUnit > 0;
      let newCost = oldCost;
      if (!keepCost.has(`${line.kind}:${line.id}`)) {
        if (weighted) {
          newCost = this._r((oldQty * oldCost + line.qty * line.effUnit) / (oldQty + line.qty));
        } else if (line.effUnit > 0) {
          newCost = line.effUnit;
        }
      }

      const sets = [`${cfg.qtyCol} = ?`, `${cfg.costCol} = ?`];
      const values = [oldQty + line.qty, newCost];
      if (line.newSell) {
        sets.push('sell_price = ?'); values.push(line.newSell);
        if (line.kind === 'accessory') { sets.push('sale_price = ?'); values.push(line.newSell); }
      } else if (!isEdit && !(Number(row[cfg.sellCol]) > 0)) {
        const auto = autoSellPrice(db, cfg.autoKind, line.effUnit, 0);
        if (auto > 0) {
          sets.push('sell_price = ?'); values.push(auto);
          if (line.kind === 'accessory') { sets.push('sale_price = ?'); values.push(auto); }
        }
      }
      if (line.newWholesale) { sets.push('wholesale_price = ?'); values.push(line.newWholesale); }
      if (line.warehouseId) { sets.push('warehouse_id = ?'); values.push(line.warehouseId); }
      if (line.location) { sets.push('location = ?'); values.push(line.location); }
      if (norm.supplier) { sets.push('supplier_id = ?'); values.push(norm.supplier.id); }
      values.push(line.id, branch);
      const doUpdate = () => db.prepare(
        `UPDATE ${cfg.table} SET ${sets.join(', ')}, updated_at = datetime('now', 'localtime')
          WHERE id = ? AND branch_id = ?`
      ).run(...values);
      // آخر سعر على إنشاء = إعادة تقييم للمخزون القديم تُسجَّل؛ المتوسط
      // المرجح والتعديل لا يُسجَّلان (كما في الأصل).
      if (!isEdit && !weighted && !keepCost.has(`${line.kind}:${line.id}`)) {
        trackCostChange(db, {
          type: line.kind, ids: [line.id], source: 'receive_last_price',
          user: username || 'system',
        }, doUpdate);
      } else {
        doUpdate();
      }

      db.prepare(`
        INSERT INTO purchase_invoice_items
          (invoice_id, accessory_id, part_id, quantity, unit_price, total_price, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(invoiceId,
        line.kind === 'accessory' ? line.id : null,
        line.kind === 'repair_part' ? line.id : null,
        line.qty, line.unitPrice, line.lineTotal, branch);

      const whNote = line.warehouseName ? ` — ${line.warehouseName}` : '';
      if (line.kind === 'accessory') {
        db.prepare(`
          INSERT INTO accessory_movements
            (accessory_id, type, quantity, quantity_before, quantity_after,
             unit_price, total_price, reference_type, reference_id, supplier_id,
             notes, reason, user_id, username, branch_id)
          VALUES (?, 'purchase', ?, ?, ?, ?, ?, 'invoice', ?, ?, ?, 'فاتورة توريد', ?, ?, ?)
        `).run(line.id, line.qty, oldQty, oldQty + line.qty, line.effUnit,
          this._r(line.qty * line.effUnit), invoiceId,
          norm.supplier ? norm.supplier.id : null,
          `فاتورة توريد ${invoiceNumber}${whNote}`,
          this._userIdOrNull(actor && actor.userId), username, branch);
      } else {
        db.prepare(`
          INSERT INTO repair_parts_movements
            (part_id, type, qty, unit_cost, note, reference_type, reference_id,
             supplier_id, status, branch_id)
          VALUES (?, 'in', ?, ?, ?, 'invoice', ?, ?, 'completed', ?)
        `).run(line.id, line.qty, newCost,
          `فاتورة توريد ${invoiceNumber}${whNote}`, invoiceId,
          norm.supplier ? norm.supplier.id : null, branch);
      }
    }
  }

  _category(norm) {
    return norm.hasAccessory ? 'مشتريات إكسسوارات' : 'مشتريات قطع صيانة';
  }

  _description(norm, invoiceNumber) {
    return `فاتورة توريد ${norm.hasAccessory ? 'إكسسوارات' : 'قطع صيانة'} ${invoiceNumber}`;
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /purchase-invoices
  // ══════════════════════════════════════════════════════════════════
  create(p = {}, actor = {}) {
    const db = this.conn;
    const dp = this._dp();
    const branch = this._branch(actor, false);
    const norm = this._validate(p, branch);
    const settlement = this._checkCreateMoney(norm);
    const invoicePayment = Math.min(norm.paid, norm.total);
    const remaining = this._r(norm.total - invoicePayment);

    let balanceWarning = null;
    let walletBalanceAfter = null;
    if (norm.paid > 0 && norm.method !== 'deferred') {
      const avail = walletAvailable(db, norm.walletType, norm.walletId, branch, dp);
      if (avail < norm.paid) {
        if (safeNegativeBlocked(db)) {
          throw new ValidationError('purchase-invoices', 'paid_amount',
            insufficientMessage(norm.walletType, avail, norm.paid, dp));
        }
        balanceWarning = `تحذير: رصيد ${WALLET_NAMES[norm.walletType] || 'المحفظة'} غير كافٍ! `
          + `الرصيد الحالي: ${avail.toFixed(dp)} ج.م، المطلوب: ${norm.paid.toFixed(dp)} ج.م. الرصيد سيصبح بالسالب.`;
      }
      if (norm.walletId) walletBalanceAfter = this._r(avail - norm.paid);
    }

    let suppliedNumber = null;
    if (p && p.invoice_number !== undefined && p.invoice_number !== null && p.invoice_number !== '') {
      suppliedNumber = sanitizeText(String(p.invoice_number), 50);
      if (!suppliedNumber) {
        throw new ValidationError('purchase-invoices', 'invoice_number', 'رقم الفاتورة فاضي');
      }
      if (db.prepare('SELECT id FROM purchase_invoices WHERE invoice_number = ?').get(suppliedNumber)) {
        throw new BackendError(CODES.CONFLICT, `رقم الفاتورة ${suppliedNumber} مستخدم قبل كده`);
      }
    }

    const username = sanitizeText(actor && actor.username, 100) || 'system';
    const result = withTransaction(db, () => {
      let invoiceNumber = suppliedNumber;
      if (!invoiceNumber) {
        // العدّاد لكل فرع والرقم فريد عالميًا: نتخطى المحجوز من فرع آخر.
        for (let i = 0; i < 10000 && !invoiceNumber; i += 1) {
          const candidate = nextInvoiceNumber(db, {
            type: 'purchase', branchId: branch, prefix: 'PUR-', padding: 6, createIfMissing: true,
          });
          if (!db.prepare('SELECT id FROM purchase_invoices WHERE invoice_number = ?').get(candidate)) {
            invoiceNumber = candidate;
          }
        }
        if (!invoiceNumber) throw new BackendError(CODES.CONFLICT, 'تعذّر توليد رقم فاتورة جديد');
      }

      const head = db.prepare(`
        INSERT INTO purchase_invoices
          (invoice_number, supplier_id, invoice_date, total_amount, paid_amount,
           payment_method, items_count, notes, status, user_id, branch_id)
        VALUES (?, ?, COALESCE(?, date('now', 'localtime')), ?, ?, ?, ?, ?, 'completed', ?, ?)
      `).run(invoiceNumber, norm.supplier ? norm.supplier.id : null, norm.date,
        norm.total, invoicePayment, norm.method, norm.items.length, norm.notes,
        this._userIdOrNull(actor && actor.userId), branch);
      const invoiceId = Number(head.lastInsertRowid);

      this._applyItems(invoiceId, invoiceNumber, norm, actor, branch);

      if (norm.paid > 0 && norm.method !== 'deferred') {
        db.prepare(`
          INSERT INTO safe_transactions
            (type, amount, category, description, payment_method, wallet_type,
             wallet_id, reference_type, reference_id, created_by, branch_id)
          VALUES ('purchase', ?, ?, ?, ?, ?, ?, 'purchase_invoice', ?, ?, ?)
        `).run(norm.paid, this._category(norm), this._description(norm, invoiceNumber),
          SAFE_METHOD[norm.walletType] || 'cash', norm.walletType, norm.walletId,
          invoiceId, username, branch);
      }

      if (norm.supplier) {
        const before = this._r(norm.supplier.balance);
        const afterPurchase = this._r(before + remaining);
        const ins = db.prepare(`
          INSERT INTO supplier_transactions
            (supplier_id, type, amount, balance_before, balance_after,
             payment_method, reference_type, reference_id, notes, created_by, branch_id)
          VALUES (?, ?, ?, ?, ?, ?, 'purchase_invoice', ?, ?, ?, ?)
        `);
        ins.run(norm.supplier.id, 'purchase', norm.total, before, afterPurchase,
          norm.method, invoiceId, `فاتورة توريد ${invoiceNumber}`, username, branch);
        if (invoicePayment > 0) {
          ins.run(norm.supplier.id, 'payment', invoicePayment, afterPurchase, afterPurchase,
            norm.method, invoiceId, `دفع فاتورة توريد ${invoiceNumber}`, username, branch);
        }
        if (settlement > 0) {
          ins.run(norm.supplier.id, 'payment', settlement, afterPurchase,
            this._r(afterPurchase - settlement), norm.method, invoiceId,
            `تسوية رصيد سابق — فاتورة ${invoiceNumber}`, username, branch);
        }
        db.prepare('UPDATE suppliers SET balance = ? WHERE id = ? AND branch_id = ?')
          .run(this._r(afterPurchase - settlement), norm.supplier.id, branch);
      }

      return { invoiceId, invoiceNumber };
    });

    this._audit('PURCHASE_INVOICE_CREATED', {
      invoice_id: result.invoiceId, invoice_number: result.invoiceNumber,
      total: norm.total, paid: norm.paid, settlement,
      supplier_id: norm.supplier ? norm.supplier.id : null,
      items: norm.items.length,
    }, actor && actor.userId);

    return {
      ok: true,
      invoice_id: result.invoiceId,
      id: result.invoiceId,
      invoice_number: result.invoiceNumber,
      balanceWarning,
      supplierDebt: norm.supplier ? remaining : 0,
      settlementAmount: settlement,
      walletBalanceAfter,
    };
  }

  _invoiceOr404(rawId, branch) {
    const id = posInt(rawId, 'رقم الفاتورة غير صحيح', 'id');
    const inv = this.conn.prepare(
      'SELECT * FROM purchase_invoices WHERE id = ? AND branch_id = ?'
    ).get(id, branch);
    if (!inv) throw new NotFoundError('purchase-invoices', 'invoice', 'الفاتورة غير موجودة');
    return inv;
  }

  _assertEditable(inv) {
    if (String(inv.status || 'completed') !== 'completed') {
      throw new BackendError(CODES.CONFLICT,
        'الفاتورة دي مش مكتملة (ملغاة/مرتجعة) — مينفعش تتعدّل أو تتحذف من هنا');
    }
    const ret = this.conn.prepare(`
      SELECT id FROM accessory_movements
       WHERE reference_type = 'invoice_return' AND reference_id = ?
      UNION ALL
      SELECT id FROM repair_parts_movements
       WHERE reference_type = 'invoice_return' AND reference_id = ?
      LIMIT 1
    `).get(inv.id, inv.id);
    if (ret) {
      throw new BackendError(CODES.CONFLICT,
        'الفاتورة دي عليها مرتجع مورد — عدّل من المرتجع، مش من الفاتورة');
    }
  }

  /** بنود الفاتورة مجمّعة لكل صنف: {key, kind, id, qty, name, current} */
  _oldLines(inv, branch) {
    const rows = this.conn.prepare(
      'SELECT * FROM purchase_invoice_items WHERE invoice_id = ? AND branch_id = ?'
    ).all(inv.id, branch);
    const map = new Map();
    for (const r of rows) {
      const kind = r.accessory_id ? 'accessory' : (r.part_id ? 'repair_part' : null);
      if (!kind) continue;
      const itemId = kind === 'accessory' ? r.accessory_id : r.part_id;
      const key = `${kind}:${itemId}`;
      if (!map.has(key)) map.set(key, { key, kind, id: itemId, qty: 0 });
      map.get(key).qty += Number(r.quantity) || 0;
    }
    for (const line of map.values()) {
      const cfg = ITEM[line.kind];
      const row = this.conn.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(line.id);
      line.name = row ? row.name : `${cfg.label} #${line.id}`;
      line.current = row ? (Number(row[cfg.qtyCol]) || 0) : 0;
      line.row = row || null;
    }
    return [...map.values()];
  }

  /**
   * ملكية التكلفة لكل صنف قديم: هل توريد أحدث غطّى تكلفة الفاتورة دي؟
   * وتكلفة ما قبلها لو هي الأحدث (لاستعادتها قبل إعادة التطبيق/الحذف).
   */
  _costOwnership(inv, oldLines) {
    const db = this.conn;
    const keepCost = new Set();
    const prevCost = new Map();
    for (const line of oldLines) {
      const cfg = ITEM[line.kind];
      const mine = db.prepare(`
        SELECT MAX(id) AS max_id FROM ${cfg.movementTable}
         WHERE reference_type = 'invoice' AND reference_id = ? AND ${cfg.itemCol} = ?
      `).get(inv.id, line.id);
      if (!mine || !mine.max_id) { keepCost.add(line.key); continue; }
      const later = db.prepare(`
        SELECT id FROM ${cfg.movementTable}
         WHERE ${cfg.itemCol} = ? AND type = ? AND id > ? LIMIT 1
      `).get(line.id, cfg.movementType, mine.max_id);
      if (later) { keepCost.add(line.key); continue; }
      const prev = db.prepare(`
        SELECT ${cfg.movementCostCol} AS cost FROM ${cfg.movementTable}
         WHERE ${cfg.itemCol} = ? AND type = ? AND id < ?
         ORDER BY id DESC LIMIT 1
      `).get(line.id, cfg.movementType, mine.max_id);
      if (prev) prevCost.set(line.key, this._r(prev.cost));
    }
    return { keepCost, prevCost };
  }

  // ══════════════════════════════════════════════════════════════════
  // PUT /purchase-invoices/:id — مدير فقط
  // ══════════════════════════════════════════════════════════════════
  edit(rawId, p = {}, actor = {}) {
    this._adminOnly(actor);
    const db = this.conn;
    const dp = this._dp();
    const eps = moneyEpsilon(dp);
    const branch = this._branch(actor, true);
    const inv = this._invoiceOr404(rawId, branch);
    this._assertEditable(inv);
    // حارس الأصل (db.js:31183) قبل أي كتابة: المدفوع المسجّل لازم
    // يطابق صافي حركات الخزنة الحيّة. فاتورة التسوية تختلف فيه
    // بالبناء (`paid_amount` مقصوص، والخزنة بالنقد كله) فتُرفض —
    // وإلا فكّ التعديلُ التسويةَ ورجّعها لرصيد المورد بصمت.
    if (p && Array.isArray(p.items) && p.items.length > 0) {
      const liveSafePaid = this._r(purchaseEdit
        .safeNetByWallet(db, 'purchase_invoice', inv.id, dp)
        .reduce((s, w) => s + w.net, 0));
      const recordedPaid = this._r(inv.paid_amount);
      if (Math.abs(liveSafePaid - recordedPaid) >= 10 ** -dp) {
        throw new BackendError(CODES.CONFLICT,
          `المدفوع المسجّل على الفاتورة (${recordedPaid}) مش مطابق لحركات الخزنة (${liveSafePaid}) — غالبًا حركة اتمسحت من الخزنة. راجعها قبل التعديل.`);
      }
    }
    const norm = this._validate(p, branch);

    if (!norm.supplier && norm.total - norm.paid > eps) {
      throw new ValidationError('purchase-invoices', 'paid_amount',
        `فيه ${this._r(norm.total - norm.paid)} باقيين على الفاتورة — اختار المورد عشان يتسجلوا عليه، أو ادفع المبلغ كله.`);
    }
    if (!norm.supplier && norm.paid - norm.total > eps) {
      throw new ValidationError('purchase-invoices', 'paid_amount',
        'المبلغ المدفوع أكبر من إجمالي الفاتورة ومفيش تسوية من غير مورد.');
    }
    const settlement = Math.max(this._r(norm.paid - norm.total), 0);

    const oldLines = this._oldLines(inv, branch);
    const newQtyByKey = new Map();
    for (const l of norm.items) {
      const key = `${l.kind}:${l.id}`;
      newQtyByKey.set(key, (newQtyByKey.get(key) || 0) + l.qty);
    }
    const guardMsgs = purchaseEdit.stockGuard(oldLines.map((l) => ({
      key: l.key, name: l.name, current: l.current, oldQty: l.qty,
      newQty: newQtyByKey.get(l.key) || 0,
    })));
    if (guardMsgs.length) {
      throw new BackendError(CODES.CONFLICT, guardMsgs.join('\n'));
    }
    const reductions = oldLines
      .filter((l) => l.qty > (newQtyByKey.get(l.key) || 0))
      .map((l) => ({
        kind: ITEM[l.kind].heldKind, itemId: l.id,
        qty: l.qty - (newQtyByKey.get(l.key) || 0),
      }));
    const heldBlock = decrementBlockResponse(db, reductions);
    if (heldBlock) throw new BackendError(CODES.CONFLICT, heldBlock.body.error, heldBlock.body);

    // بعد الحارس فوق: صافي الخزنة الحي = المدفوع المسجّل، وهو
    // أساس قيود الفرق للمورد والخزنة.
    const oldWallets = purchaseEdit.safeNetByWallet(db, 'purchase_invoice', inv.id, dp);
    const oldSafePaid = this._r(oldWallets.reduce((s, w) => s + w.net, 0));

    const supplierEntries = purchaseEdit.planSupplierEntries(
      { supplierId: inv.supplier_id, total: inv.total_amount, paid: oldSafePaid },
      { supplierId: norm.supplier ? norm.supplier.id : null, total: norm.total, paid: norm.paid },
      `فاتورة ${inv.invoice_number}`, dp);
    // لا رصيد مورد سالب بعد التعديل (تسوية فوق المستحق أو نقل فاتورة
    // اتسددت من موردها).
    for (const [sid, delta] of Object.entries(purchaseEdit.supplierDeltas(supplierEntries, dp))) {
      const sup = db.prepare('SELECT balance, name FROM suppliers WHERE id = ?').get(Number(sid));
      if (sup && this._r(sup.balance + delta) < -eps) {
        throw new ValidationError('purchase-invoices', 'paid_amount',
          `التعديل ده هيخلي رصيد المورد «${sup.name}» بالسالب — راجع المدفوع والتسوية`);
      }
    }

    const safeEntries = purchaseEdit.planSafeEntries(oldWallets, {
      wallet_type: norm.walletType || 'cash', wallet_id: norm.walletId, paid: norm.paid,
    }, dp);
    let balanceWarning = null;
    for (const w of Object.values(purchaseEdit.safeOutflowByWallet(safeEntries, dp))) {
      if (w.out <= eps) continue;
      const avail = walletAvailable(db, w.wallet_type, w.wallet_id, branch, dp);
      if (avail < w.out) {
        if (safeNegativeBlocked(db)) {
          throw new ValidationError('purchase-invoices', 'paid_amount',
            insufficientMessage(w.wallet_type, avail, w.out, dp));
        }
        balanceWarning = `تحذير: رصيد ${WALLET_NAMES[w.wallet_type] || 'المحفظة'} غير كافٍ! `
          + `الرصيد الحالي: ${avail.toFixed(dp)} ج.م، المطلوب: ${w.out.toFixed(dp)} ج.م. الرصيد سيصبح بالسالب.`;
      }
    }

    const { keepCost, prevCost } = this._costOwnership(inv, oldLines);
    const username = sanitizeText(actor && actor.username, 100) || 'system';

    withTransaction(db, () => {
      // عكس الكميات القديمة واستعادة تكلفة ما قبل الفاتورة لو هي أحدث
      // توريد — ثم إعادة تطبيق البنود الجديدة بنفس منطق الإنشاء.
      for (const line of oldLines) {
        const cfg = ITEM[line.kind];
        if (!line.row) continue;
        const sets = [`${cfg.qtyCol} = ${cfg.qtyCol} - ?`];
        const values = [line.qty];
        if (prevCost.has(line.key)) { sets.push(`${cfg.costCol} = ?`); values.push(prevCost.get(line.key)); }
        values.push(line.id, branch);
        db.prepare(`UPDATE ${cfg.table} SET ${sets.join(', ')} WHERE id = ? AND branch_id = ?`)
          .run(...values);
      }
      deleteWithTombstones(db, 'accessory_movements',
        "reference_type = 'invoice' AND reference_id = ?", inv.id);
      deleteWithTombstones(db, 'repair_parts_movements',
        "reference_type = 'invoice' AND reference_id = ?", inv.id);
      deleteWithTombstones(db, 'purchase_invoice_items', 'invoice_id = ?', inv.id);

      this._applyItems(inv.id, inv.invoice_number, norm, actor, branch,
        { isEdit: true, keepCost });

      db.prepare(`
        UPDATE purchase_invoices
           SET supplier_id = ?, invoice_date = COALESCE(?, invoice_date),
               total_amount = ?, paid_amount = ?, payment_method = ?,
               items_count = ?, notes = ?, updated_at = datetime('now', 'localtime')
         WHERE id = ? AND branch_id = ?
      `).run(norm.supplier ? norm.supplier.id : null, norm.date, norm.total,
        Math.min(norm.paid, norm.total), norm.method, norm.items.length,
        norm.notes, inv.id, branch);

      purchaseEdit.applySupplierEntries(db, supplierEntries, {
        refType: 'purchase_invoice', refId: inv.id,
        paymentMethod: norm.method, user: username, dp,
      });
      purchaseEdit.applySafeEntries(db, safeEntries, {
        refType: 'purchase_invoice', refId: inv.id,
        category: this._category(norm),
        description: this._description(norm, inv.invoice_number),
      });
    });

    this._audit('PURCHASE_INVOICE_EDITED', {
      invoice_id: inv.id, invoice_number: inv.invoice_number,
      old_total: inv.total_amount, new_total: norm.total,
      old_paid: oldSafePaid, new_paid: norm.paid, settlement,
    }, actor && actor.userId);

    return {
      ok: true,
      invoice_id: inv.id,
      id: inv.id,
      invoice_number: inv.invoice_number,
      balanceWarning,
      supplierDebt: norm.supplier ? this._r(norm.total - Math.min(norm.paid, norm.total)) : 0,
      settlementAmount: settlement,
      adjustments: { supplier: supplierEntries.length, safe: safeEntries.length },
      edited: true,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // PUT /purchase-invoices/:id/cancel — db.js:31380 · إلغاء فاتورة
  // عكس مخزون + حالة `cancelled` فقط كما الأصل: الخزنة ودفتر
  // المورد لا يُلمسان (الحذف هو العكس المحاسبي الكامل). صلاحية
  // accessories/write تُفحص في الموجّه كما المعالج الأصلي.
  // بنود قطع الصيانة: الأصل ينهار عليها (حركة إكسسوار بمعرّف
  // فارغ) — هنا تُلغى بحركة `out` على جدول حركاتها.
  // ══════════════════════════════════════════════════════════════════
  cancel(rawId, actor = {}) {
    const db = this.conn;
    const branch = this._branch(actor, true);
    const inv = this._invoiceOr404(rawId, branch);
    if (inv.status === 'cancelled') {
      throw new BackendError(CODES.INVALID_INPUT, 'الفاتورة ملغية بالفعل');
    }
    const items = db.prepare(
      'SELECT * FROM purchase_invoice_items WHERE invoice_id = ? AND branch_id = ?'
    ).all(inv.id, branch);
    const heldBlock = decrementBlockResponse(db, items.map((it) => (it.accessory_id
      ? { kind: 'accessory', itemId: it.accessory_id, qty: it.quantity }
      : { kind: 'repair_part', itemId: it.part_id, qty: it.part_id ? it.quantity : 0 })));
    if (heldBlock) throw new BackendError(CODES.CONFLICT, heldBlock.body.error, heldBlock.body);

    withTransaction(db, () => {
      for (const item of items) {
        if (item.accessory_id) {
          const acc = db.prepare('SELECT quantity FROM accessories WHERE id = ? AND branch_id = ?')
            .get(item.accessory_id, branch);
          const quantityBefore = acc ? acc.quantity : 0;
          db.prepare(`UPDATE accessories
                         SET quantity = quantity - ?, updated_at = datetime('now', 'localtime')
                       WHERE id = ? AND branch_id = ?`)
            .run(item.quantity, item.accessory_id, branch);
          db.prepare(`
            INSERT INTO accessory_movements (
              accessory_id, type, quantity, quantity_before, quantity_after,
              unit_price, total_price, reference_type, reference_id,
              notes, reason, user_id
            ) VALUES (?, 'cancel', ?, ?, ?, ?, ?, 'invoice_cancel', ?, ?, 'إلغاء فاتورة توريد', ?)
          `).run(item.accessory_id, -item.quantity, quantityBefore,
            quantityBefore - item.quantity, item.unit_price, item.total_price,
            inv.id, `إلغاء فاتورة ${inv.invoice_number}`,
            this._userIdOrNull(actor && actor.userId));
        } else if (item.part_id) {
          db.prepare(`UPDATE repair_parts
                         SET qty = qty - ?, updated_at = datetime('now', 'localtime')
                       WHERE id = ? AND branch_id = ?`)
            .run(item.quantity, item.part_id, branch);
          db.prepare(`
            INSERT INTO repair_parts_movements
              (part_id, type, qty, unit_cost, note, reference_type, reference_id,
               supplier_id, status, branch_id)
            VALUES (?, 'out', ?, ?, ?, 'invoice_cancel', ?, ?, 'completed', ?)
          `).run(item.part_id, -item.quantity, item.unit_price,
            `إلغاء فاتورة ${inv.invoice_number}`, inv.id,
            inv.supplier_id || null, branch);
        }
      }
      db.prepare(`UPDATE purchase_invoices
                     SET status = 'cancelled', updated_at = datetime('now', 'localtime')
                   WHERE id = ? AND branch_id = ?`).run(inv.id, branch);
    });

    this._audit('PURCHASE_INVOICE_CANCELLED', {
      id: inv.id, invoice_number: inv.invoice_number,
    }, actor && actor.userId);
    return { success: true, message: 'تم إلغاء الفاتورة بنجاح' };
  }

  // ══════════════════════════════════════════════════════════════════
  // DELETE /purchase-invoices/:id — مدير فقط، عكس كامل
  // ══════════════════════════════════════════════════════════════════
  remove(rawId, actor = {}) {
    this._adminOnly(actor);
    const db = this.conn;
    const dp = this._dp();
    const branch = this._branch(actor, true);
    const inv = this._invoiceOr404(rawId, branch);
    this._assertEditable(inv);

    const oldLines = this._oldLines(inv, branch);
    for (const line of oldLines) {
      if (line.current < line.qty) {
        throw new BackendError(CODES.CONFLICT,
          `«${line.name}»: المتاح ${line.current} أقل من كمية الفاتورة ${line.qty} — اتصرف منه، مينفعش تتحذف الفاتورة`);
      }
    }
    const heldBlock = decrementBlockResponse(db, oldLines.map((l) => ({
      kind: ITEM[l.kind].heldKind, itemId: l.id, qty: l.qty,
    })));
    if (heldBlock) throw new BackendError(CODES.CONFLICT, heldBlock.body.error, heldBlock.body);

    const { prevCost } = this._costOwnership(inv, oldLines);
    const itemsCount = oldLines.reduce((s, l) => s + l.qty, 0);

    withTransaction(db, () => {
      for (const line of oldLines) {
        const cfg = ITEM[line.kind];
        if (!line.row) continue;
        const sets = [`${cfg.qtyCol} = ${cfg.qtyCol} - ?`];
        const values = [line.qty];
        // استعادة تكلفة ما قبل الفاتورة لو هي أحدث توريد (كما في التعديل)
        // — الأصل كان يسيب التكلفة الملوثة بعد الحذف.
        if (prevCost.has(line.key)) { sets.push(`${cfg.costCol} = ?`); values.push(prevCost.get(line.key)); }
        values.push(line.id, branch);
        db.prepare(`UPDATE ${cfg.table} SET ${sets.join(', ')} WHERE id = ? AND branch_id = ?`)
          .run(...values);
      }
      deleteWithTombstones(db, 'accessory_movements',
        "reference_type = 'invoice' AND reference_id = ?", inv.id);
      deleteWithTombstones(db, 'repair_parts_movements',
        "reference_type = 'invoice' AND reference_id = ?", inv.id);
      deleteWithTombstones(db, 'safe_transactions',
        "reference_type = 'purchase_invoice' AND reference_id = ?", inv.id);

      const reversed = purchaseEdit.reverseRefLedger(db, 'purchase_invoice', inv.id, dp);
      if (!reversed && inv.supplier_id) {
        // فاتورة قديمة بلا قيود دفتر: الدين المضاف = الباقي غير المدفوع.
        const remaining = this._r((Number(inv.total_amount) || 0) - (Number(inv.paid_amount) || 0));
        if (remaining > 0) {
          db.prepare('UPDATE suppliers SET balance = ROUND(balance - ?, ?) WHERE id = ? AND branch_id = ?')
            .run(remaining, this._dp(), inv.supplier_id, branch);
        }
        deleteWithTombstones(db, 'supplier_transactions',
          "reference_type = 'purchase_invoice' AND reference_id = ?", inv.id);
      }

      deleteWithTombstones(db, 'purchase_invoice_items', 'invoice_id = ?', inv.id);
      deleteWithTombstones(db, 'purchase_invoices', 'id = ?', inv.id);
    });

    this._audit('PURCHASE_INVOICE_DELETED_WITH_REVERSAL', {
      invoice_id: inv.id, invoice_number: inv.invoice_number,
      total: inv.total_amount, items: itemsCount,
    }, actor && actor.userId);

    return {
      success: true,
      message: `تم حذف فاتورة التوريد ${inv.invoice_number} وعكس جميع العمليات المحاسبية`,
      reversed: { items: itemsCount, total: inv.total_amount },
    };
  }
}

module.exports = { PurchaseInvoicesBackend };
