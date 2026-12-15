'use strict';

/**
 * قطع الصيانة — إضافة، تعديل، حذف، تعديل كمية، وحركات المخزون.
 *
 * المرجع: `D:\elos-full\db.js`
 *   POST   /repair-parts                    39559
 *   PUT    /repair-parts/:id                40300
 *   DELETE /repair-parts/:id                40382
 *   POST   /repair-parts/:id/adjust         40440
 *   POST   /repair-parts-bulk-import        39646
 *   POST   /repair-parts/average-prices     39775
 *   GET    /repair-parts-movements          39843
 *   POST   /repair-parts-movements          39941
 *   DELETE /repair-parts-movements/:id      40204
 *   POST   /repair-parts/:id/damage          5515
 *   GET    /repair-parts-sales-feed          6102
 *
 * القواعد المنقولة:
 *   · **الباركود**: نطاق قطع الصيانة 90000–99999 (مختلف عن الإكسسوار
 *     500000–899999 — نفس البرنامج، نطاقان). التكرار يُفحص **داخل فرع
 *     المستخدم وحده** (`ownBranchOnly` — M155): الباركود متفرّع، ونسخة فرع
 *     آخر بنفس الرقم لا تمنع هذا الفرع.
 *   · **الكمية الافتتاحية**: حركة `initial` للإضافة اليدوية و`import`
 *     للاستيراد — والتمييز من `is_import` في الطلب.
 *   · **الحذف**: للمديرين فقط، وممنوع إن كانت القطعة مستخدمة في تذكرة أو
 *     بيع POS (409) — الحذف يمسح الحركات وروابط التذاكر فيكسر فواتير قائمة.
 *     والحذف يمرّ من `deleteWithTombstones` فلا تبقى القطعة معدودة على
 *     الموبايل.
 *   · **التعديل اليدوي للكمية** (`adjust`): `newQty = max(0, qty + delta)` —
 *     لا كمية سالبة، وحركة `adjust` بقيمة `delta` لا بالكمية الجديدة.
 *   · **التوريد السريع** (`POST repair-parts-movements`): حركة واحدة تحمل
 *     المخزون والخزنة ودين المورد معًا. الآجل بلا مورد مرفوض (وإلا تبخّر
 *     الدين)، وحارس الخزنة السالبة يعمل **قبل** أي كتابة فلا حركة يتيمة.
 *     والمتوسط المرجّح لا يُسجَّل كإعادة تقييم (التكلفة لم تتغيّر بضربة واحدة)
 *     بخلاف «آخر سعر» الذي يُسجَّل في «تغيير أسعار المخزون».
 *   · **حذف التوريد** (مدير فقط): يرفض إن لم تعد الكمية المورَّدة كلها في
 *     المخزون (بِيع/استُهلك جزء منها)، ويعكس الخزنة والمورد معًا في معاملة
 *     واحدة، ويحذف الحركة — بلا أثر مالي متبقٍّ.
 *   · **الهالك** (`damage`): حركة `damaged` **و** صفّ في `damaged_items` —
 *     الثاني هو ما يقرأه تقرير الهالك، فبلا أحدهما يضيع الخسارة من الموقف.
 */

const { BackendError, ValidationError, NotFoundError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const { sanitizeText, sanitizeNotes, reqStr, num, posInt } = require('./text');
const { autoSellPrice } = require('./auto-price');
const { trackCostChange } = require('./inventory-revaluation');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { brokenImportError } = require('./import-text');
const { roundMoney, moneyDp } = require('./money');
const { ensureWalletId } = require('./wallets');
const { walletAvailable, safeNegativeBlocked, insufficientMessage, WALLET_NAMES } = require('./safe-balance');

/** نطاق باركود قطع الصيانة — db.js:39617 */
const CODE_MIN = 90000;
const CODE_MAX = 99999;

class RepairPartBackend {
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة قطع الصيانة');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  /** منازل العملة من الإعداد — تُقرأ عند كل نداء فتتبع تغييرها فورًا. */
  moneyDp() { return moneyDp(this.conn); }

  _audit(action, details, userId) {
    try {
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), this._userIdOrNull(userId));
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  _userIdOrNull(userId) {
    if (userId === null || userId === undefined || userId === '') return null;
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id);
    return row ? id : null;
  }

  /** مخزن قطع الصيانة في فرع المستخدم — `ownWarehouseId(_, 'repair_parts')`. */
  _warehouseId(requested, branchId) {
    const branch = Number(branchId) || 1;
    const fallback = () => {
      try {
        const row = this.conn.prepare(
          `SELECT id FROM warehouses
            WHERE branch_id = ? AND type = 'repair_parts'
              AND COALESCE(is_storage_only, 0) = 0 AND COALESCE(is_active, 1) = 1
            ORDER BY id ASC LIMIT 1`
        ).get(branch);
        return row ? Number(row.id) : 1;
      } catch (_e) { return 1; }
    };

    const id = Number(requested);
    if (!Number.isInteger(id) || id <= 0) return fallback();
    try {
      const w = this.conn.prepare('SELECT id, branch_id FROM warehouses WHERE id = ?').get(id);
      if (!w || Number(w.branch_id) !== branch) return fallback();
      return id;
    } catch (_e) { return fallback(); }
  }

  /** أول باركود حر في النطاق — db.js:39608، وبعده اختيار عشوائي عند النفاد. */
  _nextBarcode() {
    const used = new Set(
      this.conn.prepare("SELECT barcode FROM repair_parts WHERE barcode IS NOT NULL")
        .all().map((r) => r.barcode)
    );
    for (let code = CODE_MIN; code <= CODE_MAX; code += 1) {
      const candidate = String(code);
      if (!used.has(candidate)) return candidate;
    }
    return String(CODE_MIN + Math.floor(Math.random() * (CODE_MAX - CODE_MIN + 1)));
  }

  /** POST /repair-parts — db.js:39559. */
  create(payload = {}, actor = {}) {
    const p = payload || {};
    const name = reqStr(p.name, 'اسم القطعة مطلوب', 'name');
    const branch = Number(actor.branchId) || 1;
    const manualBarcode = String(p.barcode || '').trim();

    // التكرار داخل الفرع وحده (M155) — لا يمنع فرعًا آخر نفس الرقم.
    if (manualBarcode) {
      const dup = this.conn.prepare(
        'SELECT id FROM repair_parts WHERE barcode = ? AND branch_id = ?'
      ).get(manualBarcode, branch);
      if (dup) throw new ValidationError('repair-parts', 'barcode', `الباركود ${manualBarcode} موجود مسبقاً`);
    }

    const unitCost = num(p.unit_cost, 0);
    // التسعير التلقائي يملأ الصفر — وإلا دخلت القطعة بسعر بيع صفر.
    const sellPrice = autoSellPrice(this.conn, 'repair_parts', unitCost, num(p.sell_price, 0));
    const qty = num(p.qty, 0);
    const isImport = p.is_import === true;

    return this._tx(() => {
      const barcode = manualBarcode || this._nextBarcode();

      const info = this.conn.prepare(`
        INSERT INTO repair_parts
          (name, category, sku, color, brand, unit_cost, sell_price, wholesale_price,
           qty, min_qty, notes, warehouse_id, barcode, supplier_id, location, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        name,
        p.category ? sanitizeText(p.category, 100) : null,
        p.sku ? sanitizeText(p.sku, 50) : null,
        p.color ? sanitizeText(p.color, 50) : null,
        p.brand ? sanitizeText(p.brand, 50) : null,
        unitCost,
        sellPrice,
        num(p.wholesale_price, 0),
        qty,
        num(p.min_qty, 0),
        p.notes ? sanitizeNotes(p.notes) : null,
        this._warehouseId(p.warehouse_id, branch),
        barcode,
        p.supplier_id ? (parseInt(p.supplier_id, 10) || null) : null,
        String(p.location || '').trim() || null,
        branch
      );
      const partId = Number(info.lastInsertRowid);

      if (qty > 0) {
        this.conn.prepare(`
          INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note, branch_id)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          partId,
          isImport ? 'import' : 'initial',
          qty,
          unitCost,
          isImport ? 'استيراد من Excel' : 'إضافة أولية',
          branch
        );
      }

      this._audit('REPAIR_PART_CREATED', { part_id: partId, name, barcode }, actor.userId);
      return { ok: true, id: partId, barcode };
    });
  }

  /** PUT /repair-parts/:id — db.js:40300 · جزئي، والاسم إن أُرسل لا يكون فارغًا. */
  update(id, payload = {}, actor = {}) {
    const partId = posInt(id, 'معرف القطعة غير صحيح', 'id');
    const p = payload || {};

    return this._tx(() => {
      const row = this.conn.prepare('SELECT id FROM repair_parts WHERE id = ?').get(partId);
      if (!row) throw new NotFoundError('repair-parts', `القطعة #${partId}`);

      const updates = [];
      const values = [];
      const push = (col, val) => { updates.push(`${col} = ?`); values.push(val); };

      if (p.name !== undefined) push('name', reqStr(p.name, 'اسم القطعة مطلوب', 'name'));
      if (p.category !== undefined) push('category', p.category ? sanitizeText(p.category, 100) : null);
      if (p.sku !== undefined) push('sku', p.sku ? sanitizeText(p.sku, 50) : null);
      if (p.color !== undefined) push('color', p.color ? sanitizeText(p.color, 50) : null);
      if (p.brand !== undefined) push('brand', p.brand ? sanitizeText(p.brand, 50) : null);
      if (p.unit_cost !== undefined) push('unit_cost', num(p.unit_cost, 0));
      if (p.sell_price !== undefined) push('sell_price', num(p.sell_price, 0));
      if (p.wholesale_price !== undefined) push('wholesale_price', num(p.wholesale_price, 0));
      if (p.supplier_id !== undefined) {
        push('supplier_id', p.supplier_id ? (parseInt(p.supplier_id, 10) || null) : null);
      }
      if (p.min_qty !== undefined) push('min_qty', num(p.min_qty, 0));
      if (p.notes !== undefined) push('notes', p.notes ? sanitizeNotes(p.notes) : null);
      if (p.location !== undefined) push('location', String(p.location || '').trim() || null);

      if (updates.length > 0) {
        values.push(partId);
        trackCostChange(this.conn, {
          type: 'repair_part', ids: [partId], source: 'edit', user: actor.username || 'system',
        }, () => this.conn.prepare(
          `UPDATE repair_parts SET ${updates.join(', ')} WHERE id = ?`
        ).run(...values));
        this._audit('REPAIR_PART_UPDATED', { part_id: partId }, actor.userId);
      }

      return { ok: true };
    });
  }

  /**
   * DELETE /repair-parts/:id — db.js:40382.
   *
   * ثلاث بوابات قبل الحذف: صلاحية الحذف (في البوابة العامة)، ثم **مدير**،
   * ثم فحص الاستخدام. الحذف يمسح `repair_parts_movements` و
   * `repair_ticket_parts` — فلو القطعة في تذكرة سارية أو بيع POS، الحذف
   * يكسر فاتورة قائمة، والبديل تعديل الكمية لا الحذف.
   */
  remove(id, actor = {}) {
    const partId = posInt(id, 'معرف القطعة غير صحيح', 'id');

    return this._tx(() => {
      const part = this.conn.prepare('SELECT id, name, qty FROM repair_parts WHERE id = ?').get(partId);
      if (!part) throw new NotFoundError('repair-parts', `القطعة #${partId}`);

      if (String(actor.role || '') !== 'admin') {
        throw new BackendError(CODES.FORBIDDEN, 'هذه العملية مخصصة للمديرين فقط', { partId });
      }

      const inUse = Number(this.conn.prepare(
        "SELECT COUNT(*) AS c FROM repair_ticket_parts WHERE part_id = ? AND status NOT IN ('cancelled','released')"
      ).get(partId).c) || 0;

      let soldPos = 0;
      try {
        soldPos = Number(this.conn.prepare(
          'SELECT COUNT(*) AS c FROM repair_parts_pos_sales WHERE part_id = ?'
        ).get(partId).c) || 0;
      } catch (_e) { soldPos = 0; }

      if (inUse > 0 || soldPos > 0) {
        throw new BackendError(
          CODES.CONFLICT,
          `لا يمكن حذف القطعة "${part.name}" — مستخدمة في تذاكر صيانة أو مبيعات (${inUse} تذكرة، ${soldPos} بيع). عدّل كميتها بدل الحذف.`,
          { partId, tickets: inUse, posSales: soldPos }
        );
      }

      this.conn.prepare('DELETE FROM repair_parts_movements WHERE part_id = ?').run(partId);
      this.conn.prepare('DELETE FROM repair_ticket_parts WHERE part_id = ?').run(partId);
      // حذف حقيقي + شاهد سحابي — وإلا بقيت القطعة معدودة على الموبايل.
      deleteWithTombstones(this.conn, 'repair_parts', 'id = ?', partId);

      this._audit('REPAIR_PART_DELETED', { part_id: partId, part_name: part.name, qty_deleted: part.qty }, actor.userId);
      return { ok: true, message: `تم حذف القطعة "${part.name}" بنجاح` };
    });
  }

  /**
   * POST /repair-parts/:id/adjust — db.js:40440.
   * `delta_qty` إشارته مقصودة: +5 زيادة، −3 نقص. والكمية لا تنزل تحت الصفر.
   */
  adjust(id, payload = {}, actor = {}) {
    const partId = posInt(id, 'معرف القطعة غير صحيح', 'id');
    const p = payload || {};
    const delta = num(p.delta_qty, 0);
    const note = p.note ? sanitizeNotes(p.note) : 'تعديل يدوي';
    const branch = Number(actor.branchId) || 1;

    return this._tx(() => {
      const part = this.conn.prepare('SELECT id, qty, unit_cost FROM repair_parts WHERE id = ?').get(partId);
      if (!part) throw new NotFoundError('repair-parts', `القطعة #${partId}`);

      const newQty = Math.max(0, Number(part.qty) + delta);
      this.conn.prepare('UPDATE repair_parts SET qty = ? WHERE id = ?').run(newQty, partId);

      // الحركة بقيمة `delta` لا بالكمية الجديدة — وإلا صار المجموع ضعف الحقيقة.
      this.conn.prepare(`
        INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note, branch_id)
        VALUES (?, 'adjust', ?, ?, ?, ?)
      `).run(partId, delta, Number(part.unit_cost) || 0, note, branch);

      this._audit('REPAIR_PART_ADJUSTED', { part_id: partId, delta_qty: delta }, actor.userId);
      return { ok: true, new_qty: newQty };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // حركات المخزون — GET · POST · DELETE
  // ══════════════════════════════════════════════════════════════════

  /**
   * GET /repair-parts-movements — db.js:39843.
   *
   * `paid_amount` هنا **ليس** عمودًا في الجدول: هو المدفون على التوريدة،
   * ويُشتق من دفتر المورد — وتوريد بلا مورد يُعدّ نقديًا كاملًا. الرقم يغذّي
   * مودال المرتجع، فاشتقاقه خطأ يعني مبلغًا قابلًا للإرجاع خطأ.
   */
  listMovements(branchId) {
    const branch = Number(branchId) || 1;
    const rows = this.conn.prepare(`
      SELECT
        rpm.*,
        rpm.part_id,
        rp.name AS part_name,
        rp.category AS part_category,
        rp.sku AS part_sku,
        COALESCE(rpm.supplier_id, st.supplier_id) AS supplier_id,
        s.name AS supplier_name,
        CASE WHEN st.id IS NULL THEN ABS(rpm.qty) * rpm.unit_cost
             ELSE COALESCE((SELECT SUM(ABS(sp.amount)) FROM supplier_transactions sp
                            WHERE sp.reference_type = 'repair_parts_purchase'
                              AND sp.reference_id = rpm.id AND sp.type = 'payment'), 0)
        END AS paid_amount,
        st.amount AS ledger_total
      FROM repair_parts_movements rpm
      JOIN repair_parts rp ON rpm.part_id = rp.id
      LEFT JOIN supplier_transactions st ON st.reference_type = 'repair_parts_purchase'
        AND st.reference_id = rpm.id
        AND st.type = 'purchase'
      LEFT JOIN suppliers s ON s.id = COALESCE(rpm.supplier_id, st.supplier_id)
      WHERE rpm.branch_id = ?
      ORDER BY rpm.created_at DESC
    `).all(branch);
    return rows;
  }

  /**
   * POST /repair-parts-movements — التوريد السريع (db.js:39941).
   *
   * حركة واحدة تكتب أربعة أشياء: كمية القطعة وتكلفتها، حركة المخزون، قيد
   * الخزنة للمدفوع، ودين المورد للمتبقي. الأربعة في معاملة واحدة: نقص أحدها
   * يعني مخزونًا بلا دين أو دينًا بلا مخزون.
   */
  createMovement(payload = {}, actor = {}) {
    const p = payload || {};
    const partId = posInt(p.part_id, 'معرف القطعة مطلوب', 'part_id');
    const type = reqStr(p.type, 'نوع الحركة مطلوب', 'type');
    const qty = num(p.qty, 0);
    const unitCost = num(p.unit_cost, 0);
    const totalPrice = num(p.total_price, 0);
    const paidAmount = num(p.paid_amount, 0);
    const paymentMethod = String(p.payment_method || 'cash');
    const walletId = p.wallet_id ? parseInt(p.wallet_id, 10) : null;
    const supplierId = p.supplier_id && p.supplier_id !== '' ? parseInt(p.supplier_id, 10) : null;
    const note = p.note ? sanitizeNotes(p.note) : null;
    const ticketId = p.ticket_id ? parseInt(p.ticket_id, 10) : null;
    const branch = Number(actor.branchId) || 1;

    if (qty <= 0) throw new ValidationError('repair-parts', 'qty', 'الكمية يجب أن تكون أكبر من صفر');

    // 🔗 `ticket_id` كان يُهمَل هنا رغم وجود العمود — فلم تكن هناك طريقة
    //    موثوقة لمعرفة أن القطعة اشتُريت مخصوص للتذكرة (db.js:39961).
    const WALLET_BY_METHOD = { cash: 'cash', mobile_wallet: 'mobile_wallet', bank: 'bank', deferred: null };
    const SAFE_METHOD = { cash: 'cash', mobile_wallet: 'transfer', bank: 'transfer', deferred: 'cash' };
    if (!Object.prototype.hasOwnProperty.call(WALLET_BY_METHOD, paymentMethod)) {
      throw new ValidationError('repair-parts', 'payment_method', `طريقة الدفع «${paymentMethod}» غير معروفة`);
    }
    const walletType = WALLET_BY_METHOD[paymentMethod];
    const safeMethod = SAFE_METHOD[paymentMethod];

    // 🛡️ الآجل دين على مورد **بالتعريف** — بلا مورد يتبخّر الدين: البضاعة
    //    تدخل والمخزن يزيد، ولا أحد يُسجَّل عليه شيء (db.js:39978).
    if (type === 'in' && paymentMethod === 'deferred' && !supplierId) {
      throw new ValidationError('repair-parts', 'supplier_id',
        'التوريد الآجل لازم يتسجل على مورد — اختر المورد الأول، أو غيّر طريقة الدفع.');
    }

    return this._tx(() => {
      const part = this.conn.prepare('SELECT id, name, qty, unit_cost FROM repair_parts WHERE id = ?').get(partId);
      if (!part) throw new NotFoundError('repair-parts', `القطعة #${partId}`);

      const warehouseId = p.warehouse_id ? this._warehouseId(p.warehouse_id, branch) : null;
      const dp = this.moneyDp();

      // 🛡️ حارس الخزنة السالبة — قبل أي كتابة، فلا حركة يتيمة.
      if (type === 'in' && paidAmount > 0 && paymentMethod !== 'deferred') {
        const avail = walletAvailable(this.conn, walletType, walletId, branch, dp);
        if (safeNegativeBlocked(this.conn) && avail < paidAmount) {
          throw new ValidationError('repair-parts', 'paid_amount',
            insufficientMessage(walletType, avail, paidAmount, dp));
        }
      }

      const sellPriceFromBody = p.sell_price !== null && p.sell_price !== undefined && p.sell_price !== ''
        ? num(p.sell_price, 0)
        : null;
      const useWeightedAvg = p.use_weighted_avg === true;

      const before = Number(part.qty) || 0;
      const oldCost = Number(part.unit_cost) || 0;
      const newQty = before + qty;
      let newUnitCost = unitCost > 0 ? unitCost : oldCost;
      const isAvg = useWeightedAvg && unitCost > 0 && before > 0 && oldCost > 0;
      if (isAvg) {
        newUnitCost = roundMoney(((before * oldCost) + (qty * unitCost)) / newQty, dp);
      }

      const runUpd = () => {
        const withSell = sellPriceFromBody !== null && sellPriceFromBody > 0;
        const sets = ['qty = ?', 'unit_cost = ?'];
        const vals = [newQty, newUnitCost];
        if (withSell) { sets.push('sell_price = ?'); vals.push(sellPriceFromBody); }
        if (warehouseId) { sets.push('warehouse_id = ?'); vals.push(warehouseId); }
        vals.push(partId);
        this.conn.prepare(`UPDATE repair_parts SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
      };

      // المتوسط المرجّح لا يُسجَّل كإعادة تقييم: التكلفة لم تتغيّر بضربة واحدة
      // بل امتزجت. «آخر سعر» وحده يعيد تقييم القديم (db.js:40040).
      if (isAvg) runUpd();
      else trackCostChange(this.conn, {
        type: 'repair_part', ids: [partId], source: 'receive_last_price',
        user: actor.username || 'system',
      }, runUpd);

      // 📍 مكان القطعة وقت التوريد (M196) — يُحدَّث للتوريد وحده.
      if (type === 'in' && p.location) {
        const loc = String(p.location).trim();
        if (loc) this.conn.prepare('UPDATE repair_parts SET location = ? WHERE id = ?').run(loc, partId);
      }

      const movementNote = note || 'توريد';
      const finalNote = warehouseId ? `${movementNote} (مخزن: ${warehouseId})` : movementNote;
      const info = this.conn.prepare(`
        INSERT INTO repair_parts_movements
          (part_id, type, qty, unit_cost, note, reference_type, reference_id, supplier_id, ticket_id, branch_id)
        VALUES (?, ?, ?, ?, ?, 'quick', NULL, ?, ?, ?)
      `).run(partId, type, qty, unitCost, finalNote, supplierId, ticketId, branch);
      const movementId = Number(info.lastInsertRowid);

      let supplierDebt = 0;
      let balanceWarning = null;

      if (type === 'in') {
        const effectiveTotal = totalPrice > 0 ? totalPrice : roundMoney(qty * unitCost, dp);

        if (paidAmount > 0 && paymentMethod !== 'deferred') {
          const avail = walletAvailable(this.conn, walletType, walletId, branch, dp);
          if (avail < paidAmount) {
            balanceWarning = `تحذير: رصيد ${WALLET_NAMES[walletType] || 'المحفظة'} غير كافٍ! `
              + `الرصيد الحالي: ${avail.toFixed(dp)} ج.م، المطلوب: ${paidAmount.toFixed(dp)} ج.م.`;
          }
          const wid = walletType ? ensureWalletId(this.conn, walletType, walletId) : null;
          this.conn.prepare(`
            INSERT INTO safe_transactions
              (type, amount, category, description, payment_method, wallet_type, wallet_id,
               reference_type, reference_id, created_by, branch_id)
            VALUES ('purchase', ?, 'مشتريات قطع صيانة', ?, ?, ?, ?, 'repair_parts_movement', ?, 'system', ?)
          `).run(
            paidAmount, `توريد ${part.name} - ${qty} قطعة`, safeMethod, walletType, wid,
            movementId, branch
          );
        }

        if (supplierId) {
          const supplier = this.conn.prepare('SELECT id, name, balance FROM suppliers WHERE id = ?').get(supplierId);
          if (!supplier) throw new NotFoundError('repair-parts', `المورد #${supplierId}`);

          const balanceBefore = Number(supplier.balance) || 0;
          const remaining = roundMoney(effectiveTotal - paidAmount, dp);
          if (remaining > 0) {
            this.conn.prepare('UPDATE suppliers SET balance = balance + ? WHERE id = ?').run(remaining, supplierId);
            supplierDebt = remaining;
          }
          const balanceAfter = roundMoney(balanceBefore + remaining, dp);

          const stx = this.conn.prepare(`
            INSERT INTO supplier_transactions
              (supplier_id, type, amount, balance_before, balance_after, payment_method,
               reference_type, reference_id, notes, created_by, branch_id)
            VALUES (?, ?, ?, ?, ?, ?, 'repair_parts_purchase', ?, ?, 'system', ?)
          `);
          stx.run(supplierId, 'purchase', effectiveTotal, balanceBefore, balanceAfter, paymentMethod,
            movementId, `توريد سريع: ${part.name} (${qty} قطعة)`, branch);
          if (paidAmount > 0) {
            // ↩️ بالموجب لا بالسالب — الأصل كان يكتبها سالبة وحده، فالمشتق
            //    كان يزيد الدين بدل أن يخصمه (db.js:40179).
            stx.run(supplierId, 'payment', paidAmount, balanceAfter, balanceAfter, paymentMethod,
              movementId, `سداد توريد: ${part.name}`, branch);
          }
        }
      }

      this._audit('REPAIR_PART_MOVEMENT_CREATED', { part_id: partId, type, qty }, actor.userId);
      return { ok: true, id: movementId, new_qty: newQty, balanceWarning, supplierDebt };
    });
  }

  /**
   * DELETE /repair-parts-movements/:id — عكس توريد سريع (db.js:40204).
   *
   * أربع خطوات في معاملة واحدة: تقليل الكمية (بحارس)، مسح قيد الخزنة، إرجاع
   * دين المورد، ثم حذف الحركة. الحارس مقصود: لو بِيع جزء من الكمية المورَّدة،
   * إرجاعها كاملة يجعل المخزون سالبًا — والرفض أهون من مخزون مكسور.
   */
  deleteMovement(id, actor = {}) {
    const movementId = posInt(id, 'رقم الحركة غير صحيح', 'id');

    return this._tx(() => {
      if (String(actor.role || '') !== 'admin') {
        throw new BackendError(CODES.FORBIDDEN, 'هذه العملية مخصصة للمديرين فقط', { movementId });
      }

      const movement = this.conn.prepare(
        "SELECT * FROM repair_parts_movements WHERE id = ? AND type = 'in'"
      ).get(movementId);
      if (!movement) throw new NotFoundError('repair-parts', `حركة التوريد #${movementId}`);

      const part = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(movement.part_id);
      if (!part) throw new NotFoundError('repair-parts', `القطعة #${movement.part_id}`);

      const supplierTx = this.conn.prepare(`
        SELECT * FROM supplier_transactions
        WHERE reference_type = 'repair_parts_purchase' AND reference_id = ? AND type = 'purchase'
      `).get(movementId);

      const dp = this.moneyDp();

      const dec = this.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ? AND qty >= ?')
        .run(movement.qty, movement.part_id, movement.qty);
      if (dec.changes === 0) {
        const now = this.conn.prepare('SELECT qty FROM repair_parts WHERE id = ?').get(movement.part_id);
        const availNow = now ? Number(now.qty) : 0;
        throw new BackendError(CODES.CONFLICT,
          `لا يمكن حذف التوريد: الكمية المورّدة (${movement.qty}) لم تعد كلها متاحة في المخزون `
          + `(المتاح: ${availNow.toFixed(dp)}) — تم بيع/استهلاك جزء منها.`,
          { movementId, partId: movement.part_id });
      }

      deleteWithTombstones(this.conn, 'safe_transactions',
        "reference_type = 'repair_parts_movement' AND reference_id = ?", movementId);

      if (supplierTx) {
        const debtAdded = Number(supplierTx.balance_after || 0) - Number(supplierTx.balance_before || 0);
        if (debtAdded > 0) {
          this.conn.prepare('UPDATE suppliers SET balance = balance - ? WHERE id = ?')
            .run(debtAdded, supplierTx.supplier_id);
        }
        deleteWithTombstones(this.conn, 'supplier_transactions',
          "reference_type = 'repair_parts_purchase' AND reference_id = ?", movementId);
      }

      this.conn.prepare('DELETE FROM repair_parts_movements WHERE id = ?').run(movementId);

      this._audit('REPAIR_PARTS_QUICK_PURCHASE_DELETED', {
        id: movementId, part_id: movement.part_id, part_name: part.name,
        qty: movement.qty, unit_cost: movement.unit_cost, supplier_id: supplierTx ? supplierTx.supplier_id : null,
      }, actor.userId);

      return {
        success: true,
        message: `تم حذف التوريد السريع للـ ${part.name} وعكس جميع العمليات المحاسبية`,
        reversed: { quantity: movement.qty, total: movement.qty * movement.unit_cost },
      };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // الاستيراد الجماعي · توحيد الأسعار · الهالك
  // ══════════════════════════════════════════════════════════════════

  /**
   * POST /repair-parts-bulk-import — db.js:39646.
   *
   * صفّ فاشل لا يُسقط الدفعة: يُجمع في `errors` ويُكمَل الباقي (هذا سلوك
   * الأصل، والاستيراد من Excel يُصحَّح صفًّا صفًّا). لكن **ملفًا بترميز خطأ**
   * يُرفض كله قبل أي كتابة — استيراد نصف ملف تالف أسوأ من رفضه.
   */
  bulkImport(payload = {}, actor = {}) {
    const p = payload || {};
    const items = Array.isArray(p.items) ? p.items : [];
    if (!items.length) throw new ValidationError('repair-parts', 'items', 'يجب إضافة صنف واحد على الأقل');

    const badText = brokenImportError(items);
    if (badText) throw new ValidationError('repair-parts', 'items', badText);

    const branch = Number(actor.branchId) || 1;

    return this._tx(() => {
      const db = this.conn;
      const warehouseId = this._warehouseId(p.warehouse_id, branch);

      const used = new Set(
        db.prepare('SELECT barcode FROM repair_parts WHERE barcode IS NOT NULL').all().map((r) => r.barcode)
      );
      let nextBarcode = CODE_MIN;
      while (used.has(String(nextBarcode)) && nextBarcode <= CODE_MAX) nextBarcode += 1;

      const insPart = db.prepare(`
        INSERT INTO repair_parts
          (name, category, sku, color, brand, unit_cost, sell_price, wholesale_price,
           qty, min_qty, notes, warehouse_id, barcode, supplier_id, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const insMv = db.prepare(`
        INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note, branch_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `);

      const mvType = p.movement_type === 'initial' ? 'initial' : 'import';
      const mvNote = p.movement_note || (mvType === 'initial' ? 'إضافة أولية' : 'استيراد من Excel');
      const results = [];
      const errors = [];

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i] || {};
        try {
          const name = String(item.name || '').trim();
          if (!name) { errors.push({ index: i, error: 'اسم القطعة مطلوب' }); continue; }

          const unitCost = num(item.unit_cost, 0);
          // 🏷️ صف بلا سعر بيع والتسعير التلقائي شغّال → من التكلفة بالنسبة.
          const sellPrice = autoSellPrice(db, 'repair_parts', unitCost, num(item.sell_price, 0));
          const qty = num(item.qty, 0);
          const manualBarcode = String(item.barcode || '').trim();

          let barcode;
          if (manualBarcode) {
            if (used.has(manualBarcode)) {
              errors.push({ index: i, name, error: `الباركود ${manualBarcode} موجود مسبقاً` });
              continue;
            }
            barcode = manualBarcode;
          } else if (nextBarcode > CODE_MAX) {
            barcode = String(CODE_MIN + Math.floor(Math.random() * (CODE_MAX - CODE_MIN + 1)));
          } else {
            barcode = String(nextBarcode);
            nextBarcode += 1;
            while (used.has(String(nextBarcode)) && nextBarcode <= CODE_MAX) nextBarcode += 1;
          }
          // داخل الدفعة نفسها كذلك — وإلا خرج صفّان بنفس الباركود.
          used.add(barcode);

          const info = insPart.run(
            name,
            item.category ? sanitizeText(item.category, 100) : null,
            item.sku ? sanitizeText(item.sku, 50) : null,
            item.color ? sanitizeText(item.color, 50) : null,
            item.brand ? sanitizeText(item.brand, 50) : null,
            unitCost,
            sellPrice,
            num(item.wholesale_price, 0),
            qty,
            num(item.min_qty, 0),
            item.notes ? sanitizeNotes(item.notes) : null,
            warehouseId,
            barcode,
            item.supplier_id ? (parseInt(item.supplier_id, 10) || null) : null,
            branch
          );
          const partId = Number(info.lastInsertRowid);

          // رصيد افتتاحي بلا أي حركة فلوس — كالإضافة المفردة تمامًا.
          if (qty > 0) insMv.run(partId, mvType, qty, unitCost, mvNote, branch);

          results.push({ id: partId, name, barcode });
        } catch (e) {
          errors.push({ index: i, name: item.name || '', error: e.message });
        }
      }

      this._audit('REPAIR_PARTS_BULK_IMPORTED', {
        total: items.length, added: results.length, failed: errors.length, warehouse_id: warehouseId,
      }, actor.userId);

      return {
        success: true,
        added: results.length,
        failed: errors.length,
        errors: errors.length > 0 ? errors : undefined,
      };
    });
  }

  /**
   * POST /repair-parts/average-prices — db.js:39775.
   *
   * توحيد سعر مجموعة قطع على رقم واحد. `unit_cost` هو اسم العمود (لا
   * `purchase_price`) — والجدول بلا `updated_at` أصلًا، فلا يُكتب.
   */
  averagePrices(payload = {}, actor = {}) {
    const p = payload || {};
    const itemIds = p.item_ids;
    if (!Array.isArray(itemIds) || itemIds.length < 2) {
      throw new ValidationError('repair-parts', 'item_ids', 'يجب تحديد قطعتين على الأقل');
    }

    const avgPurchase = p.avg_purchase_price !== null && p.avg_purchase_price !== undefined
      ? Number(p.avg_purchase_price) : null;
    const avgSale = p.avg_sale_price !== null && p.avg_sale_price !== undefined
      ? Number(p.avg_sale_price) : null;

    if (avgPurchase === null && avgSale === null) {
      throw new ValidationError('repair-parts', 'avg_purchase_price', 'يجب تحديد قيمة واحدة على الأقل للتوحيد');
    }
    if ((avgPurchase !== null && !Number.isFinite(avgPurchase)) || (avgSale !== null && !Number.isFinite(avgSale))) {
      throw new ValidationError('repair-parts', 'avg_purchase_price', 'قيمة التوحيد غير صحيحة');
    }

    const ids = itemIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length < 2) throw new ValidationError('repair-parts', 'item_ids', 'يجب تحديد قطعتين على الأقل');

    const branch = Number(actor.branchId) || 1;
    const updates = [];
    const values = [];
    if (avgPurchase !== null) { updates.push('unit_cost = ?'); values.push(avgPurchase); }
    if (avgSale !== null) { updates.push('sell_price = ?'); values.push(avgSale); }

    return this._tx(() => {
      const placeholders = ids.map(() => '?').join(',');
      const stmt = this.conn.prepare(
        `UPDATE repair_parts SET ${updates.join(', ')} WHERE id IN (${placeholders}) AND branch_id = ?`
      );
      const result = trackCostChange(this.conn, {
        type: 'repair_part', ids, source: 'average', user: actor.username || 'system',
      }, () => stmt.run(...values, ...ids, branch));

      this._audit('REPAIR_PARTS_PRICES_AVERAGED', {
        item_ids: ids, avg_unit_cost: avgPurchase, avg_sale_price: avgSale, updated: result.changes,
      }, actor.userId);

      return {
        success: true,
        updated: result.changes,
        avg_purchase_price: avgPurchase,
        avg_sale_price: avgSale,
      };
    });
  }

  /**
   * POST /repair-parts/:id/damage — db.js:5515.
   * حركة `damaged` + صفّ `damaged_items`: الثاني هو ما يقرأه تقرير الهالك.
   */
  damage(id, payload = {}, actor = {}) {
    const partId = posInt(id, 'رقم القطعة غير صحيح', 'id');
    const p = payload || {};
    const qty = Number(p.qty);
    const branch = Number(actor.branchId) || 1;

    return this._tx(() => {
      const part = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(partId);
      if (!part) throw new NotFoundError('repair-parts', `القطعة #${partId}`);
      if (!(qty > 0)) throw new ValidationError('repair-parts', 'qty', 'الكمية غير صحيحة');

      const available = Number(part.qty || 0);
      if (qty > available) {
        throw new ValidationError('repair-parts', 'qty',
          `الكمية المطلوبة (${qty}) أكبر من المتاح (${available})`);
      }

      const reason = p.reason ? sanitizeText(p.reason, 200) : null;
      const cost = Number(part.unit_cost || 0);

      this.conn.prepare('UPDATE repair_parts SET qty = MAX(0, qty - ?) WHERE id = ?').run(qty, partId);
      this.conn.prepare(`
        INSERT INTO repair_parts_movements (part_id, ticket_id, type, qty, unit_cost, note, branch_id)
        VALUES (?, NULL, 'damaged', ?, ?, ?, ?)
      `).run(partId, qty, cost, `تالف/هالك من المخزون${reason ? ' - ' + reason : ''}`, branch);
      this.conn.prepare(`
        INSERT INTO damaged_items
          (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by, branch_id)
        VALUES ('repair_part', ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `).run(partId, part.name, qty, cost, cost * qty, reason, actor.username || 'system', branch);

      this._audit('REPAIR_PART_DAMAGED_STOCK',
        { part_id: partId, qty, loss: cost * qty, reason }, actor.userId);

      return { ok: true, loss: cost * qty, remaining: Math.max(0, available - qty) };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // سجل مبيعات قطع الغيار
  // ══════════════════════════════════════════════════════════════════

  /**
   * GET /repair-parts-sales-feed — db.js:6102.
   *
   * الصفحة تخلط مصدرين (نقطة بيع + تذكرة صيانة)؛ الاتحاد هنا يطبّعهما **لنفس
   * أسماء الحقول** التي يرسم بها الرندرر، فالترقيم server-side بلا تغيير شكل
   * الصف.
   *
   * ⚠️ تسمية تاريخية مضلّلة تُحفظ عن قصد: `unit_cost` في الصف المطبَّع =
   *    **سعر البيع**، والتكلفة الحقيقية في `cost_total`. تغييرها يكسر الترتيب
   *    والرسم في الصفحة.
   */
  salesFeed(query = {}, branchId) {
    const q = query || {};
    const branch = Number(branchId) || 1;
    const isoDate = (v, fallback) => {
      const s = String(v === undefined || v === null ? '' : v).trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback;
    };
    const from = isoDate(q.from, '1970-01-01');
    const to = isoDate(q.to, '2999-12-31');

    const args = { from, to, branch };

    const unionSql = `
      SELECT 'pos-' || rps.id           AS id,
             rps.id                      AS rawId,
             'pos'                       AS source,
             COALESCE(rp.name, '-')      AS part_name,
             COALESCE(rp.category, '-')  AS part_category,
             COALESCE(rp.sku, '')        AS part_sku,
             rps.part_id                 AS part_id,
             ABS(COALESCE(rps.quantity, 1)) AS qty,
             COALESCE(rps.unit_price, rps.total_price, 0) AS unit_cost,
             COALESCE(rps.client_name, '') AS customer_name,
             COALESCE(rps.client_phone, '') AS customer_phone,
             COALESCE(rps.invoice_number, CAST(rps.id AS TEXT)) AS ticket_no,
             rps.invoice_number          AS invoice_number,
             rps.id                      AS ticket_id,
             rps.created_at              AS delivered_at,
             rps.created_at              AS created_at,
             rps.created_at              AS updated_at,
             rps.payment_method          AS payment_method,
             rps.notes                   AS notes,
             COALESCE(rps.discount, 0)   AS discount,
             COALESCE(rps.total_price, 0) AS total_price,
             (COALESCE(rps.cost_price, rp.unit_cost, 0) * ABS(COALESCE(rps.quantity, 1))) AS cost_total,
             rps.status                  AS status,
             COALESCE(rps.returned_quantity, 0) AS returned_quantity,
             COALESCE(rps.refund_amount, 0) AS refund_amount,
             (COALESCE(rps.total_price, 0) - COALESCE(rps.refund_amount, 0)) AS net_total,
             ABS(COALESCE(rps.quantity, 1)) AS quantity,
             (SELECT n.note FROM invoice_notes n WHERE n.invoice_number = rps.invoice_number) AS invoice_note
        FROM repair_parts_pos_sales rps
        LEFT JOIN repair_parts rp ON rp.id = rps.part_id
       WHERE rps.branch_id = @branch
         AND rps.created_at >= @from || ' 00:00:00'
         AND rps.created_at <= @to || ' 23:59:59'

      UNION ALL

      SELECT 'ticket-' || rii.id, rii.id, 'repair_ticket',
             COALESCE(rii.name, '-'),
             COALESCE(rp.category, '-'),
             COALESCE(rp.sku, ''),
             rii.ref_id,
             ABS(COALESCE(rii.qty, 1)),
             COALESCE(rii.unit_price, 0),
             COALESCE(rt.customer_name, '-'),
             COALESCE(rt.customer_phone, ''),
             COALESCE(rt.ticket_no, '-'),
             NULL,
             ri.ticket_id,
             COALESCE(rt.delivered_at, ri.created_at),
             ri.created_at,
             ri.created_at,
             NULL,
             NULL,
             0,
             COALESCE(rii.line_total, 0),
             (COALESCE(rpm.unit_cost, rp.unit_cost, 0) * ABS(COALESCE(rii.qty, 1))),
             NULL,
             0,
             0,
             COALESCE(rii.line_total, 0),
             ABS(COALESCE(rii.qty, 1)),
             NULL
        FROM repair_invoice_items rii
        JOIN repair_invoices ri ON rii.invoice_id = ri.id
        JOIN repair_tickets rt ON ri.ticket_id = rt.id
        LEFT JOIN repair_parts rp ON rp.id = rii.ref_id
        LEFT JOIN repair_parts_movements rpm ON rpm.part_id = rii.ref_id
          AND rpm.type = 'consume'
          AND rpm.note LIKE '%تذكرة #' || rt.ticket_no || '%'
       WHERE rii.branch_id = @branch AND rii.type = 'part'
         AND date(COALESCE(rt.delivered_at, ri.created_at)) BETWEEN @from AND @to
    `;

    let where = ' WHERE 1=1';
    if (q.source) { where += ' AND f.source = @source'; args.source = q.source; }
    if (q.category) { where += ' AND f.part_category = @category'; args.category = q.category; }
    if (q.search) {
      where += ` AND (f.part_name LIKE @search OR f.part_category LIKE @search OR f.part_sku LIKE @search
                   OR f.customer_name LIKE @search OR f.customer_phone LIKE @search
                   OR f.ticket_no LIKE @search OR COALESCE(f.invoice_number,'') LIKE @search)`;
      args.search = `%${String(q.search).trim()}%`;
    }
    const base = `FROM (${unionSql}) f${where}`;

    if (q.facets === 'true') {
      // الوسوم تُحسب **قبل** فلتر الفئة: الغرض أن ترى كل الفئات المتاحة
      // لتبديل الفلتر. فنُخرج شرط الفئة من الاستعلام ونحذف وسيطه معه —
      // `node:sqlite` يرفض وسيطًا مسمّى لا يظهر في الاستعلام (better-sqlite3
      // عندهم كان يتساهل، ولهذا كان الأصل يمرّر `category: null`).
      const facetBase = base.replace(' AND f.part_category = @category', '');
      const facetArgs = Object.assign({}, args);
      delete facetArgs.category;
      const cats = this.conn.prepare(
        `SELECT DISTINCT f.part_category AS c ${facetBase} ORDER BY c`
      ).all(facetArgs)
        .map((r) => r.c).filter((c) => c && c !== '-');
      return { categories: cats };
    }

    const total = this.conn.prepare(`SELECT COUNT(*) AS c ${base}`).get(args).c || 0;
    const pageSize = Math.min(Math.max(parseInt(q.pageSize || '50', 10) || 50, 1), 500);
    const page = Math.max(parseInt(q.page || '1', 10) || 1, 1);
    args.limit = pageSize;
    args.offset = (page - 1) * pageSize;

    const rows = this.conn.prepare(`
      SELECT f.* ${base}
      ORDER BY f.delivered_at DESC, f.rawId DESC
      LIMIT @limit OFFSET @offset
    `).all(args);

    return {
      data: rows,
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
}

module.exports = { RepairPartBackend, CODE_MIN, CODE_MAX };
