'use strict';

/**
 * المخازن والتحويلات بينها — منقول من `D:\elos-full\db.js`:
 *   25299 GET    warehouses/:id           (مخزن واحد)
 *   25325 POST   warehouses               (إضافة · أو إعادة تفعيل محذوف)
 *   25431 PUT    warehouses/:id           (تعديل)
 *   25473 DELETE warehouses/:id           (حذف ناعم + تأكيد عند وجود أصناف)
 *   25527 GET    warehouse-transfers      (آخر ٥٠٠ تحويل)
 *   25555 POST   warehouse-transfers      (تحويل صنف واحد)
 *   25819 POST   warehouse-transfers/bulk (تحويل مجموعة — أخطاء لكل صنف)
 *   26106 GET    warehouse-transfers/:id  (تحويل واحد)
 *   30337 GET    warehouse-items/:id      (أصناف مخزن مخصص)
 *
 * 🔑 القواعد المنقولة كما هي:
 *   · **الاسم فريد داخل الفرع** (`UNIQUE(branch_id, name)`)، فإضافة اسم
 *     لمخزن محذوف **تُعيد تفعيله** بدل إنشاء صفّ ثانٍ يفشل بالقيد.
 *   · **التحويل بين نوعين مختلفين مرفوض**: مخزن أجهزة ← مخزن إكسسوارات
 *     يخلط بضاعة لا تُجرد معًا. ونوع المخزن التخزيني هو `storage_type`
 *     لا `type`، و`spare_parts` توحَّد إلى `repair_parts`.
 *   · **التحويل ينقل الملكية لا ينسخها**: خصم من المصدر ثم إضافة/إنشاء في
 *     الوجهة داخل معاملة واحدة، مع حركة `transfer_out`/`transfer_in` على
 *     الجدول الصحيح لنوع الصنف.
 *   · **الرفّ يُمسح عند نقل الجهاز** (`location = NULL`): للمخزن الوجهة
 *     رفوفه، ورفّ المصدر صار يشير إلى مكان لا يوجد فيه الجهاز.
 *   · **الدفعة الواحدة لا تفشل كلها لصنف واحد**: كل صنف يُجرَّب وحده،
 *     والفاشل يدخل `errors` والناجح `transfers` — قرار الأصل الصريح.
 */

const { BackendError, ValidationError, CODES } = require('./errors');
const { posInt, reqStr } = require('./text');
const { decrementBlockResponse, decrementError } = require('./held-guard');
const { withTransaction } = require('./tx');

const WAREHOUSE_TYPES = ['devices', 'accessories', 'repair_parts', 'custom', 'storage'];

/** نوع محتوى المخزن — التخزيني بـ`storage_type`، والرئيسي بـ`type`. */
function contentTypeOf(w) {
  if (Number(w.is_storage_only) === 1 && w.storage_type) return w.storage_type;
  return w.type;
}

/** `spare_parts` = `repair_parts` — نفس توحيد الأصل. */
function normalizeType(type) {
  if (type === 'spare_parts' || type === 'repair_parts') return 'repair_parts';
  return type;
}

class WarehouseBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة للمخازن');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _branch(actor) { return Number(actor && actor.branchId) || 1; }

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

  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const me = Number(this.conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get().branch_id) || 1;
    return `${alias ? `${alias}.` : ''}branch_id = ${me}`;
  }

  _active(id) {
    return this.conn.prepare('SELECT * FROM warehouses WHERE id = ? AND is_active = 1').get(id);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /warehouses/:id — db.js:25299
  // ══════════════════════════════════════════════════════════════════
  get(id) {
    const wid = posInt(id, 'معرف المخزن غير صحيح', 'id');
    const warehouse = this._active(wid);
    if (!warehouse) throw new BackendError(CODES.NOT_FOUND, 'المخزن غير موجود', { id: wid });
    return { warehouse };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /warehouses — db.js:25325
  // ══════════════════════════════════════════════════════════════════
  create(payload = {}, actor = {}) {
    const p = payload || {};
    const name = reqStr(p.name, 'اسم المخزن مطلوب', 'name');
    const isStorageOnly = p.is_storage_only ? 1 : (p.type === 'storage' ? 1 : 0);
    const storageType = p.storage_type || null;
    const branch = this._branch(actor);

    const existing = this.conn.prepare(
      'SELECT id, name FROM warehouses WHERE branch_id = ? AND name = ? AND is_active = 1'
    ).get(branch, name);
    if (existing) {
      throw new BackendError(CODES.CONFLICT, `يوجد بالفعل مخزن نشط بنفس الاسم "${name}"`, { id: existing.id, name });
    }

    // الاسم محجوز في القيد الفريد حتى للمحذوف — فالإضافة تُعيد تفعيله.
    const deleted = this.conn.prepare(
      'SELECT id, name FROM warehouses WHERE branch_id = ? AND name = ? AND is_active = 0'
    ).get(branch, name);
    if (deleted) {
      this.conn.prepare(`
        UPDATE warehouses SET
          is_active = 1, type = ?, icon = ?, description = ?, color = ?, target_page = ?,
          allow_negative = ?, is_storage_only = ?, storage_type = ?,
          updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(
        p.type || 'custom', p.icon || '📦', p.description || '', p.color || '#3b82f6',
        p.target_page || 'warehouse-accessories.html', p.allow_negative ? 1 : 0,
        isStorageOnly, storageType, deleted.id
      );
      this._audit('WAREHOUSE_REACTIVATED',
        { id: deleted.id, name, type: p.type, storage_type: storageType }, actor.userId);
      return { success: true, id: deleted.id, message: `تم إعادة تفعيل المخزن "${name}" بنجاح` };
    }

    const result = this.conn.prepare(`
      INSERT INTO warehouses (name, type, icon, description, color, target_page, allow_negative, is_storage_only, storage_type, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name, p.type || 'custom', p.icon || '📦', p.description || '', p.color || '#3b82f6',
      p.target_page || 'warehouse-accessories.html', p.allow_negative ? 1 : 0,
      isStorageOnly, storageType, branch
    );

    this._audit('WAREHOUSE_CREATED',
      { id: result.lastInsertRowid, name, type: p.type, storage_type: storageType, is_storage_only: isStorageOnly },
      actor.userId);

    return { success: true, id: Number(result.lastInsertRowid), message: `تم إضافة المخزن "${name}" بنجاح` };
  }

  // ══════════════════════════════════════════════════════════════════
  // PUT /warehouses/:id — db.js:25431
  // ══════════════════════════════════════════════════════════════════
  update(id, payload = {}, actor = {}) {
    const wid = posInt(id, 'رقم المخزن غير صحيح', 'id');
    const p = payload || {};
    const exists = this.conn.prepare('SELECT id FROM warehouses WHERE id = ?').get(wid);
    if (!exists) throw new BackendError(CODES.NOT_FOUND, 'المخزن غير موجود', { id: wid });

    // فرق معلن: الأصل يمرّر `p.icon` كما هو، و`node:sqlite` يرفض ربط
    // `undefined` — فطلب تعديل ناقص الحقول كان يردّ 500 لا 400. هنا الاسم
    // مطلوب صراحةً والبقية `null` عند الغياب، والاسم القائم يُبلَّغ 409.
    const name = reqStr(p.name, 'اسم المخزن مطلوب', 'name');
    try {
      this.conn.prepare(`
        UPDATE warehouses SET name = ?, icon = ?, description = ?, color = ?, allow_negative = ?,
          updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(name, p.icon ?? null, p.description ?? null, p.color ?? null, p.allow_negative ? 1 : 0, wid);
    } catch (e) {
      if (/UNIQUE constraint failed/i.test(String(e && e.message))) {
        throw new BackendError(CODES.CONFLICT, 'يوجد بالفعل مخزن بنفس الاسم. يرجى اختيار اسم آخر', { id: wid });
      }
      throw e;
    }

    this._audit('WAREHOUSE_UPDATED', { id: wid, changes: p }, actor.userId);
    return { success: true, message: 'تم تحديث المخزن بنجاح' };
  }

  // ══════════════════════════════════════════════════════════════════
  // DELETE /warehouses/:id — db.js:25473 · حذف ناعم
  // ══════════════════════════════════════════════════════════════════
  remove(id, { force = false } = {}, actor = {}) {
    const wid = posInt(id, 'رقم المخزن غير صحيح', 'id');
    const warehouse = this.conn.prepare('SELECT id, name, type FROM warehouses WHERE id = ?').get(wid);
    if (!warehouse) throw new BackendError(CODES.NOT_FOUND, 'المخزن غير موجود', { id: wid });

    // المخازن الأساسية تُحذف بنوعها لا بزرّ — حذفها يقطع مسار كل صنف.
    if (warehouse.type === 'devices' || warehouse.type === 'accessories' || warehouse.type === 'repair_parts') {
      throw new BackendError(CODES.FORBIDDEN, 'لا يمكن حذف المخازن الأساسية', { id: wid, type: warehouse.type });
    }

    const itemCount = (this.conn.prepare('SELECT COUNT(*) as cnt FROM warehouse_items WHERE warehouse_id = ?').get(wid) || {}).cnt || 0;
    const partsCount = (this.conn.prepare('SELECT COUNT(*) as cnt FROM repair_parts WHERE warehouse_id = ?').get(wid) || {}).cnt || 0;
    const totalItems = Number(itemCount) + Number(partsCount);

    // ⚠️ ردّ 200 بنجاح كاذب؟ لا: `success:false` + `needs_confirmation` — الشاشة
    //    تعرض تأكيدًا ثانيًا ثم تنادي بـ`?force=1`. هذا قرار الأصل لا خطأ.
    if (totalItems > 0 && !force) {
      return {
        success: false,
        needs_confirmation: true,
        item_count: totalItems,
        warehouse_name: warehouse.name,
        message: `المخزن "${warehouse.name}" يحتوي على ${totalItems} صنف. هل أنت متأكد من الحذف؟`,
      };
    }

    this.conn.prepare('UPDATE warehouses SET is_active = 0 WHERE id = ?').run(wid);
    this._audit('WAREHOUSE_DELETED', { id: wid }, actor.userId);
    return { success: true, message: 'تم حذف المخزن بنجاح' };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /warehouse-transfers — db.js:25527
  // ══════════════════════════════════════════════════════════════════
  listTransfers(url) {
    const transfers = this.conn.prepare(`
      SELECT wt.*, fw.name as from_warehouse_name, fw.icon as from_warehouse_icon,
             tw.name as to_warehouse_name, tw.icon as to_warehouse_icon
      FROM warehouse_transfers wt
      LEFT JOIN warehouses fw ON wt.from_warehouse_id = fw.id
      LEFT JOIN warehouses tw ON wt.to_warehouse_id = tw.id
      WHERE ${this._scope('wt', url)}
      ORDER BY wt.created_at DESC
      LIMIT 500
    `).all();
    return { success: true, transfers };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /warehouse-transfers/:id — db.js:26106
  // ══════════════════════════════════════════════════════════════════
  getTransfer(id) {
    const tid = posInt(id, 'رقم التحويل غير صحيح', 'id');
    const transfer = this.conn.prepare(`
      SELECT wt.*, fw.name as from_warehouse_name, fw.icon as from_warehouse_icon,
             tw.name as to_warehouse_name, tw.icon as to_warehouse_icon
      FROM warehouse_transfers wt
      LEFT JOIN warehouses fw ON wt.from_warehouse_id = fw.id
      LEFT JOIN warehouses tw ON wt.to_warehouse_id = tw.id
      WHERE wt.id = ?
    `).get(tid);
    if (!transfer) throw new BackendError(CODES.NOT_FOUND, 'التحويل غير موجود', { id: tid });
    return { success: true, transfer };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /warehouse-items/:id — db.js:30337 · أصناف مخزن مخصص
  // ══════════════════════════════════════════════════════════════════
  warehouseItems(id, url) {
    const wid = posInt(id, 'رقم المخزن غير صحيح', 'id');
    // 🔒 الأصل (db.js:30385) بلا أي نطاق فرع: مخزن فرع آخر يعرض أصنافه
    // كاملة. هنا نطاق الرؤية نفسه (الرئيسي + scope=all يرى الكل كما
    // في القائمة)، واسم المورد مربوط بالنطاق نفسه.
    const items = this.conn.prepare(`
      SELECT wi.*, s.name as supplier_name,
        CASE WHEN wi.quantity <= 0 THEN 'نفذت الكمية'
             WHEN wi.quantity <= wi.min_stock THEN 'كمية قليلة'
             ELSE 'متوفر' END as stock_status,
        (wi.sell_price - wi.purchase_price) as profit_per_unit,
        (wi.quantity * wi.sell_price) as total_value
      FROM warehouse_items wi
      LEFT JOIN suppliers s ON wi.supplier_id = s.id AND ${this._scope('s', url)}
      WHERE wi.warehouse_id = ? AND wi.is_active = 1 AND ${this._scope('wi', url)}
      ORDER BY wi.created_at DESC
    `).all(wid);
    return { items };
  }

  /** فرع الجهاز — مرجع العزل في التحويل الجماعي (لا فرع الجلسة). */
  _ownBranch() {
    const row = this.conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return Number(row && row.branch_id) || 1;
  }

  /** بوّابة مشتركة للتحويل: المخزنان، اختلافهما، وتوافق نوع المحتوى. */
  _transferPair(fromId, toId, { ownOnly = false } = {}) {
    if (fromId === toId) {
      throw new ValidationError('warehouse-transfers', 'to_warehouse_id', 'لا يمكن التحويل لنفس المخزن');
    }
    const from = this._active(fromId);
    const to = this._active(toId);
    // 🔒 التحويل الجماعي داخل فرع الجهاز فقط: الأصل يقبل مخزن فرع آخر
    // وجهةً/مصدرًا فينقل بضاعتنا لمخزنه (التحويل بين الفروع له مساره).
    const own = ownOnly ? this._ownBranch() : null;
    if (!from || (ownOnly && Number(from.branch_id) !== own)) {
      throw new BackendError(CODES.NOT_FOUND, 'مخزن المصدر غير موجود', { id: fromId });
    }
    if (!to || (ownOnly && Number(to.branch_id) !== own)) {
      throw new BackendError(CODES.NOT_FOUND, 'مخزن الوجهة غير موجود', { id: toId });
    }

    const fromType = normalizeType(contentTypeOf(from));
    const toType = normalizeType(contentTypeOf(to));
    if (fromType !== toType) {
      throw new ValidationError('warehouse-transfers', 'to_warehouse_id',
        `لا يمكن التحويل بين مخازن من أنواع مختلفة (${fromType} ← ${toType})`);
    }
    return { from, to };
  }

  _insertTransfer({ fromId, toId, itemType, itemId, itemName, quantity, unitPrice, notes, createdBy, branch }) {
    return this.conn.prepare(`
      INSERT INTO warehouse_transfers (from_warehouse_id, to_warehouse_id, item_type, item_id, item_name, quantity, unit_price, total_value, notes, created_by, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(fromId, toId, itemType, itemId, itemName, quantity, unitPrice, unitPrice * quantity, notes, createdBy, branch);
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /warehouse-transfers — db.js:25555 · صنف واحد
  // ══════════════════════════════════════════════════════════════════
  transfer(payload = {}, actor = {}) {
    const p = payload || {};
    const branch = this._branch(actor);
    const fromId = posInt(p.from_warehouse_id, 'مخزن المصدر مطلوب', 'from_warehouse_id');
    const toId = posInt(p.to_warehouse_id, 'مخزن الوجهة مطلوب', 'to_warehouse_id');
    const itemType = reqStr(p.item_type, 'نوع الصنف مطلوب', 'item_type');
    const itemId = posInt(p.item_id, 'معرف الصنف مطلوب', 'item_id');
    const quantity = posInt(p.quantity, 'الكمية مطلوبة', 'quantity');
    const notes = p.notes || '';

    const { from, to } = this._transferPair(fromId, toId);

    // الحارس قبل أي كتابة: صنف محجوز لفاتورة معلّقة لا يُنقل من تحت الفاتورة.
    const blocked = decrementBlockResponse(this.conn, [{ kind: itemType, itemId, qty: quantity }]);
    if (blocked) throw new BackendError(CODES.CONFLICT, blocked.body.error, blocked.body);

    let itemName = '';
    let unitPrice = 0;

    const transferId = this._tx(() => {
      if (itemType === 'accessory') {
        const accessory = this.conn.prepare('SELECT * FROM accessories WHERE id = ?').get(itemId);
        if (!accessory) throw new BackendError(CODES.NOT_FOUND, 'الإكسسوار غير موجود', { item_id: itemId });
        if (Number(accessory.quantity) < quantity) {
          throw new ValidationError('warehouse-transfers', 'quantity',
            `الكمية المتاحة (${accessory.quantity}) أقل من المطلوبة (${quantity})`);
        }
        itemName = accessory.name;
        unitPrice = accessory.purchase_price || 0;

        this.conn.prepare('UPDATE accessories SET quantity = quantity - ? WHERE id = ?').run(quantity, itemId);
        this.conn.prepare(`
          INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, notes, reason)
          VALUES (?, 'transfer_out', ?, ?, ?, ?, ?)
        `).run(itemId, -quantity, accessory.quantity, accessory.quantity - quantity, notes, `تحويل إلى ${to.name}`);

        if (to.type === 'accessories' || Number(to.is_storage_only) === 1) {
          const target = this.conn.prepare('SELECT id, quantity FROM accessories WHERE name = ? AND warehouse_id = ?')
            .get(accessory.name, toId);
          if (target) {
            this.conn.prepare('UPDATE accessories SET quantity = quantity + ? WHERE id = ?').run(quantity, target.id);
            this.conn.prepare(`
              INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, notes, reason)
              VALUES (?, 'transfer_in', ?, ?, ?, ?, ?)
            `).run(target.id, quantity, target.quantity, target.quantity + quantity, notes, `تحويل من ${from.name}`);
          } else {
            const ins = this.conn.prepare(`
              INSERT INTO accessories (warehouse_id, name, category, brand, barcode, sku, purchase_price, sell_price, sale_price, quantity, min_stock, branch_id)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(toId, accessory.name, accessory.category, accessory.brand, accessory.barcode, accessory.sku,
              accessory.purchase_price, accessory.sell_price || accessory.sale_price, accessory.sale_price,
              quantity, accessory.min_stock, branch);
            this.conn.prepare(`
              INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, notes, reason)
              VALUES (?, 'transfer_in', ?, 0, ?, ?, ?)
            `).run(ins.lastInsertRowid, quantity, quantity, notes, `تحويل من ${from.name}`);
          }
        }
      } else if (itemType === 'device') {
        const device = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(itemId);
        if (!device) throw new BackendError(CODES.NOT_FOUND, 'الجهاز غير موجود', { item_id: itemId });
        itemName = `${device.type} ${device.model}`;
        unitPrice = device.purchase_cost || 0;
        // 📍 الرفّ يُمسح: للمخزن الوجهة رفوفه
        this.conn.prepare("UPDATE devices SET warehouse_id = ?, location = NULL, updated_at = datetime('now', 'localtime') WHERE id = ?")
          .run(toId, itemId);
      } else if (itemType === 'warehouse_item') {
        const item = this.conn.prepare('SELECT * FROM warehouse_items WHERE id = ?').get(itemId);
        if (!item) throw new BackendError(CODES.NOT_FOUND, 'الصنف غير موجود', { item_id: itemId });
        if (Number(item.quantity) < quantity) {
          throw new ValidationError('warehouse-transfers', 'quantity',
            `الكمية المتاحة (${item.quantity}) أقل من المطلوبة (${quantity})`);
        }
        itemName = item.name;
        unitPrice = item.purchase_price || 0;

        this.conn.prepare('UPDATE warehouse_items SET quantity = quantity - ? WHERE id = ?').run(quantity, itemId);
        this.conn.prepare(`
          INSERT INTO warehouse_movements (warehouse_id, item_id, type, quantity, quantity_before, quantity_after, notes, reason)
          VALUES (?, ?, 'transfer_out', ?, ?, ?, ?, ?)
        `).run(fromId, itemId, -quantity, item.quantity, item.quantity - quantity, notes, `تحويل إلى ${to.name}`);

        const target = this.conn.prepare('SELECT id, quantity FROM warehouse_items WHERE name = ? AND warehouse_id = ?')
          .get(item.name, toId);
        if (target) {
          this.conn.prepare('UPDATE warehouse_items SET quantity = quantity + ? WHERE id = ?').run(quantity, target.id);
          this.conn.prepare(`
            INSERT INTO warehouse_movements (warehouse_id, item_id, type, quantity, quantity_before, quantity_after, notes, reason)
            VALUES (?, ?, 'transfer_in', ?, ?, ?, ?, ?)
          `).run(toId, target.id, quantity, target.quantity, target.quantity + quantity, notes, `تحويل من ${from.name}`);
        } else {
          const ins = this.conn.prepare(`
            INSERT INTO warehouse_items (warehouse_id, name, category, brand, barcode, sku, purchase_price, sell_price, quantity, min_stock, branch_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(toId, item.name, item.category, item.brand, item.barcode, item.sku,
            item.purchase_price, item.sell_price, quantity, item.min_stock, branch);
          this.conn.prepare(`
            INSERT INTO warehouse_movements (warehouse_id, item_id, type, quantity, quantity_before, quantity_after, notes, reason)
            VALUES (?, ?, 'transfer_in', ?, 0, ?, ?, ?)
          `).run(toId, ins.lastInsertRowid, quantity, quantity, notes, `تحويل من ${from.name}`);
        }
      } else if (itemType === 'repair_part') {
        const part = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(itemId);
        if (!part) throw new BackendError(CODES.NOT_FOUND, 'قطعة الغيار غير موجودة', { item_id: itemId });
        if (Number(part.qty) < quantity) {
          throw new ValidationError('warehouse-transfers', 'quantity',
            `الكمية المتاحة (${part.qty}) أقل من المطلوبة (${quantity})`);
        }
        itemName = part.name;
        unitPrice = part.unit_cost || 0;

        this.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ?').run(quantity, itemId);
        this.conn.prepare(`
          INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
          VALUES (?, 'transfer_out', ?, ?, ?)
        `).run(itemId, -quantity, part.unit_cost || 0, `تحويل إلى ${to.name}: ${notes}`);

        // المخزن الرئيسي لقطع الصيانة يمثّله `warehouse_id = NULL` لا صفّه
        const targetWarehouseId = (to.type === 'repair_parts' && !Number(to.is_storage_only)) ? null : toId;
        const target = this.conn.prepare(
          'SELECT id, qty FROM repair_parts WHERE name = ? AND (warehouse_id = ? OR (warehouse_id IS NULL AND ? IS NULL))'
        ).get(part.name, targetWarehouseId, targetWarehouseId);

        if (target) {
          this.conn.prepare('UPDATE repair_parts SET qty = qty + ? WHERE id = ?').run(quantity, target.id);
          this.conn.prepare(`
            INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
            VALUES (?, 'transfer_in', ?, ?, ?)
          `).run(target.id, quantity, part.unit_cost || 0, `تحويل من ${from.name}: ${notes}`);
        } else {
          const ins = this.conn.prepare(`
            INSERT INTO repair_parts (warehouse_id, name, category, sku, unit_cost, qty, min_qty, notes, branch_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(targetWarehouseId, part.name, part.category || null, part.sku || null,
            part.unit_cost || 0, quantity, part.min_qty || 0, `تحويل من ${from.name}`, branch);
          this.conn.prepare(`
            INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
            VALUES (?, 'transfer_in', ?, ?, ?)
          `).run(ins.lastInsertRowid, quantity, part.unit_cost || 0, `تحويل من ${from.name}: ${notes}`);
        }
      } else {
        throw new ValidationError('warehouse-transfers', 'item_type', 'نوع الصنف غير مدعوم');
      }

      const res = this._insertTransfer({
        fromId, toId, itemType, itemId, itemName, quantity, unitPrice, notes,
        createdBy: actor.username || 'system', branch,
      });
      return Number(res.lastInsertRowid);
    });

    this._audit('WAREHOUSE_TRANSFER',
      { id: transferId, from: fromId, to: toId, item_type: itemType, item_id: itemId, quantity }, actor.userId);

    return {
      success: true,
      id: transferId,
      message: `تم تحويل ${quantity} من "${itemName}" من ${from.name} إلى ${to.name}`,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /warehouse-transfers/bulk — db.js:25819 · مجموعة أصناف
  // ══════════════════════════════════════════════════════════════════
  bulkTransfer(payload = {}, actor = {}) {
    const p = payload || {};
    const branch = this._ownBranch();
    const fromId = posInt(p.from_warehouse_id, 'مخزن المصدر مطلوب', 'from_warehouse_id');
    const toId = posInt(p.to_warehouse_id, 'مخزن الوجهة مطلوب', 'to_warehouse_id');
    const items = p.items;
    const notes = p.notes || '';

    if (!Array.isArray(items) || items.length === 0) {
      throw new ValidationError('warehouse-transfers/bulk', 'items', 'يجب تحديد صنف واحد على الأقل للتحويل');
    }

    const { from, to } = this._transferPair(fromId, toId, { ownOnly: true });

    const results = [];
    const errors = [];

    this._tx(() => {
      for (const item of items) {
        try {
          const itemType = item.item_type;
          const itemId = parseInt(item.item_id, 10);
          const quantity = parseInt(item.quantity, 10);

          if (!itemType || !itemId || !quantity || quantity <= 0) {
            errors.push({ item_id: itemId, error: 'بيانات غير صحيحة' });
            continue;
          }

          let itemName = '';
          let unitPrice = 0;

          if (itemType === 'accessory') {
            const accessory = this.conn.prepare('SELECT * FROM accessories WHERE id = ?').get(itemId);
            if (!accessory || Number(accessory.branch_id) !== branch) { errors.push({ item_id: itemId, name: 'غير معروف', error: 'الإكسسوار غير موجود' }); continue; }
            if (Number(accessory.quantity) < quantity) {
              errors.push({ item_id: itemId, name: accessory.name, error: `الكمية المتاحة (${accessory.quantity}) أقل من المطلوبة (${quantity})` });
              continue;
            }
            const held = decrementError(this.conn, 'accessory', itemId, quantity);
            if (held) {
              errors.push({ item_id: itemId, name: accessory.name, error: held.body.error, error_code: held.body.error_code, holds: held.body.details && held.body.details.holds });
              continue;
            }

            itemName = accessory.name;
            unitPrice = accessory.purchase_price || 0;
            this.conn.prepare('UPDATE accessories SET quantity = quantity - ? WHERE id = ?').run(quantity, itemId);
            this.conn.prepare(`
              INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, notes, reason)
              VALUES (?, 'transfer_out', ?, ?, ?, ?, ?)
            `).run(itemId, -quantity, accessory.quantity, accessory.quantity - quantity, notes, `تحويل إلى ${to.name}`);

            const target = this.conn.prepare('SELECT id, quantity FROM accessories WHERE name = ? AND warehouse_id = ? AND branch_id = ?')
              .get(accessory.name, toId, branch);
            if (target) {
              this.conn.prepare('UPDATE accessories SET quantity = quantity + ? WHERE id = ?').run(quantity, target.id);
              this.conn.prepare(`
                INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, notes, reason)
                VALUES (?, 'transfer_in', ?, ?, ?, ?, ?)
              `).run(target.id, quantity, target.quantity, target.quantity + quantity, notes, `تحويل من ${from.name}`);
            } else {
              // فرق مقصود عن مسار الصنف الواحد: هنا يُنسخ الشرط والحالة صراحةً
              const ins = this.conn.prepare(`
                INSERT INTO accessories (warehouse_id, name, category, brand, barcode, sku, purchase_price, sell_price, sale_price, quantity, min_stock, condition, status, branch_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(toId, accessory.name, accessory.category, accessory.brand, accessory.barcode, accessory.sku,
                accessory.purchase_price, accessory.sell_price || accessory.sale_price, accessory.sale_price,
                quantity, accessory.min_stock, accessory.condition || 'جديد', 'متاح', branch);
              this.conn.prepare(`
                INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, notes, reason)
                VALUES (?, 'transfer_in', ?, 0, ?, ?, ?)
              `).run(ins.lastInsertRowid, quantity, quantity, notes, `تحويل من ${from.name}`);
            }
          } else if (itemType === 'device') {
            const device = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(itemId);
            if (!device || Number(device.branch_id) !== branch) { errors.push({ item_id: itemId, name: 'غير معروف', error: 'الجهاز غير موجود' }); continue; }
            itemName = `${device.type || ''} ${device.brand || ''} ${device.model || ''}`.trim();
            unitPrice = device.purchase_cost || 0;
            this.conn.prepare("UPDATE devices SET warehouse_id = ?, location = NULL, updated_at = datetime('now', 'localtime') WHERE id = ?")
              .run(toId, itemId);
          } else if (itemType === 'warehouse_item') {
            const wi = this.conn.prepare('SELECT * FROM warehouse_items WHERE id = ?').get(itemId);
            if (!wi || Number(wi.branch_id) !== branch) { errors.push({ item_id: itemId, name: 'غير معروف', error: 'الصنف غير موجود' }); continue; }
            if (Number(wi.quantity) < quantity) {
              errors.push({ item_id: itemId, name: wi.name, error: `الكمية المتاحة (${wi.quantity}) أقل من المطلوبة (${quantity})` });
              continue;
            }
            itemName = wi.name;
            unitPrice = wi.purchase_price || 0;
            this.conn.prepare('UPDATE warehouse_items SET quantity = quantity - ? WHERE id = ?').run(quantity, itemId);
            this.conn.prepare(`
              INSERT INTO warehouse_movements (warehouse_id, item_id, type, quantity, quantity_before, quantity_after, notes, reason)
              VALUES (?, ?, 'transfer_out', ?, ?, ?, ?, ?)
            `).run(fromId, itemId, -quantity, wi.quantity, wi.quantity - quantity, notes, `تحويل إلى ${to.name}`);

            const target = this.conn.prepare('SELECT id, quantity FROM warehouse_items WHERE name = ? AND warehouse_id = ? AND branch_id = ?')
              .get(wi.name, toId, branch);
            if (target) {
              this.conn.prepare('UPDATE warehouse_items SET quantity = quantity + ? WHERE id = ?').run(quantity, target.id);
              this.conn.prepare(`
                INSERT INTO warehouse_movements (warehouse_id, item_id, type, quantity, quantity_before, quantity_after, notes, reason)
                VALUES (?, ?, 'transfer_in', ?, ?, ?, ?, ?)
              `).run(toId, target.id, quantity, target.quantity, target.quantity + quantity, notes, `تحويل من ${from.name}`);
            } else {
              const ins = this.conn.prepare(`
                INSERT INTO warehouse_items (warehouse_id, name, category, brand, barcode, sku, purchase_price, sell_price, quantity, min_stock, branch_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(toId, wi.name, wi.category, wi.brand, wi.barcode, wi.sku,
                wi.purchase_price, wi.sell_price, quantity, wi.min_stock, branch);
              this.conn.prepare(`
                INSERT INTO warehouse_movements (warehouse_id, item_id, type, quantity, quantity_before, quantity_after, notes, reason)
                VALUES (?, ?, 'transfer_in', ?, 0, ?, ?, ?)
              `).run(toId, ins.lastInsertRowid, quantity, quantity, notes, `تحويل من ${from.name}`);
            }
          } else if (itemType === 'repair_part') {
            const part = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(itemId);
            if (!part || Number(part.branch_id) !== branch) { errors.push({ item_id: itemId, name: 'غير معروف', error: 'قطعة الغيار غير موجودة' }); continue; }
            if (Number(part.qty) < quantity) {
              errors.push({ item_id: itemId, name: part.name, error: `الكمية المتاحة (${part.qty}) أقل من المطلوبة (${quantity})` });
              continue;
            }
            const held = decrementError(this.conn, 'repair_part', itemId, quantity);
            if (held) {
              errors.push({ item_id: itemId, name: part.name, error: held.body.error, error_code: held.body.error_code, holds: held.body.details && held.body.details.holds });
              continue;
            }
            itemName = part.name;
            unitPrice = part.unit_cost || 0;
            this.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ?').run(quantity, itemId);
            this.conn.prepare(`
              INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
              VALUES (?, 'transfer_out', ?, ?, ?)
            `).run(itemId, -quantity, part.unit_cost || 0, `تحويل إلى ${to.name}${notes ? ' - ' + notes : ''}`);

            // فرق مقصود عن مسار الصنف الواحد: هنا المخزن الوجهة هو `toId` دائمًا
            const target = this.conn.prepare('SELECT id, qty FROM repair_parts WHERE name = ? AND warehouse_id = ? AND branch_id = ?')
              .get(part.name, toId, branch);
            if (target) {
              this.conn.prepare('UPDATE repair_parts SET qty = qty + ? WHERE id = ?').run(quantity, target.id);
              this.conn.prepare(`
                INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
                VALUES (?, 'transfer_in', ?, ?, ?)
              `).run(target.id, quantity, part.unit_cost || 0, `تحويل من ${from.name}${notes ? ' - ' + notes : ''}`);
            } else {
              const ins = this.conn.prepare(`
                INSERT INTO repair_parts (warehouse_id, name, category, sku, unit_cost, sell_price, qty, min_qty, notes, branch_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).run(toId, part.name, part.category, part.sku, part.unit_cost, part.sell_price,
                quantity, part.min_qty, part.notes, branch);
              this.conn.prepare(`
                INSERT INTO repair_parts_movements (part_id, type, qty, unit_cost, note)
                VALUES (?, 'transfer_in', ?, ?, ?)
              `).run(ins.lastInsertRowid, quantity, part.unit_cost || 0, `تحويل من ${from.name}${notes ? ' - ' + notes : ''}`);
            }
          } else {
            errors.push({ item_id: itemId, error: 'نوع الصنف غير مدعوم' });
            continue;
          }

          const res = this._insertTransfer({
            fromId, toId, itemType, itemId, itemName, quantity, unitPrice, notes,
            createdBy: actor.username || 'system', branch,
          });
          results.push({
            transfer_id: Number(res.lastInsertRowid),
            item_id: itemId,
            item_name: itemName,
            quantity,
            success: true,
          });
        } catch (itemError) {
          errors.push({ item_id: item.item_id, error: itemError.message });
        }
      }
    });

    this._audit('BULK_WAREHOUSE_TRANSFER',
      { from: fromId, to: toId, items_count: results.length, errors_count: errors.length }, actor.userId);

    return {
      success: true,
      message: `تم تحويل ${results.length} صنف بنجاح${errors.length > 0 ? ` (${errors.length} أخطاء)` : ''}`,
      from_warehouse: from.name,
      to_warehouse: to.name,
      transfers: results,
      errors,
    };
  }
}

module.exports = { WarehouseBackend, contentTypeOf, normalizeType, WAREHOUSE_TYPES };
