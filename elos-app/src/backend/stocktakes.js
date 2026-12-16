'use strict';

/**
 * 📋 الجرد — الجلسات والأصناف والعدّ والترحيل والفروقات.
 *
 * المرجع: `D:\elos-full\db.js` — 41777 (GET stocktakes) · 41834 (GET :id) ·
 * 41862 (POST stocktakes) · 42010 (GET :id/items) · 42078 (PUT :id/items/:itemId)
 * · 42152 (POST :id/count) · 42204 (POST :id/count-batch) · 42221 (PUT :id/status)
 * · 42306 (POST :id/zero-uncounted) · 42348 (POST :id/commit-counted) ·
 * 42494 (POST :id/complete) · 42655 (DELETE :id) · 42691 (GET :id/variance-report).
 * والمنطق المشترك في `db/stocktake-live.js` (منقول إلى `stocktake-live.js`) و
 * `db/stocktake-mobile.js` (دفعات الموبايل).
 *
 * ═══ القواعد التي يقوم عليها الملف ═══
 *   • **الجرد على الكمية الحية لا على لقطة الفتح** — انظر رأس `stocktake-live.js`.
 *   • **العجز هالك موثّق** لكل الأنواع الثلاثة: الإكسسوار والقطعة كانا يخصمان
 *     الكمية بلا صفّ في `damaged_items`، فكان عجزهما يختفي من تقرير الهالك.
 *   • **الأجهزة وحدة واحدة**: العجز يُعلَّم `scrapped`، والفائض لا معنى له فلا
 *     يُلمس جدول `devices`.
 *   • **الترحيل الجزئي ثم الإكمال**: `committed_at` يمنع ترحيل الصف مرتين،
 *     والإكمال يتجاهل المرحّل مسبقًا.
 *   • **الإلغاء قابل للرجوع** (إلى `in_progress` بصلاحية مدير): الإلغاء لا
 *     يعيد شيئًا، فالعدّ والترحيل الجزئي باقيان — وإعادة الفتح آمنة.
 *   • **رقم الجرد يحمل مقطع الفرع** (`ST-B02-202608-0001`): العدّاد متفرّع لكن
 *     الرقم النصّي كان موحّدًا، ففرعان يخرجان بنفس الرقم ويُرفض جرد الفرع
 *     بصمت عند الرئيسي بقيد `UNIQUE(stocktake_no)`.
 */

const {
  BackendError, ValidationError, NotFoundError, ConflictError, ForbiddenError,
} = require('./errors');
const { withTransaction } = require('./tx');
const { deleteWithTombstones } = require('./cloud-tombstones');
const { posInt, reqStr, sanitizeNotes, sanitizeText } = require('./text');
const { currentBranchId } = require('./settings');
const live = require('./stocktake-live');
const { isValidQty, strictNum } = require('./money');

/** مقطع الفرع في الأرقام النصّية — الفرع 1 بلا مقطع (db.js:233). */
function branchSegment(branchId) {
  const id = Number(branchId) || 1;
  return id === 1 ? '' : `B${String(id).padStart(2, '0')}-`;
}

const CLOSED = new Set(['completed', 'cancelled']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINES = 300;
const MAX_CODE = 64;
const MAX_QTY = 9999;

class StocktakeBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الجرد');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${currentBranchId(this.conn)}`;
  }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${currentBranchId(this.conn)}`;
  }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _actorName(actor) { return (actor && actor.username) ? String(actor.username) : 'system'; }

  _userIdOrNull(userId) {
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

  /** `requireAdmin` — الدور لا الصلاحية (db/middleware.js:835). */
  _requireAdmin(actor, message) {
    if (!actor || actor.role !== 'admin') throw new ForbiddenError('stocktakes', message);
  }

  _branch() { return currentBranchId(this.conn); }

  /** `isHqDevice()` عندهم: `branches.is_hq` لفرع الجهاز. */
  _isHq() {
    try {
      const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(this._branch());
      return Boolean(row && row.is_hq);
    } catch (_e) { return this._branch() === 1; }
  }

  /**
   * 🔒 عزل فرع غير رئيسي (إصلاح أمني مقصود — PARTIAL): الأصل لا يفحص فرع
   * الجرد في التفاصيل/الأصناف/العدّ/الحالة/التصفير/الترحيل/الإكمال، فيقرأ
   * جهاز فرعٍ جردَ فرعٍ آخر ويحاول تعديله (يوقفه حارس القاعدة بـ500).
   * الرئيسي يبقى كما الأصل (إشراف). غير الرئيسي: 404 كأنه غير موجود.
   */
  _guardBranch(row, route) {
    if (row && !this._isHq() && Number(row.branch_id) !== Number(this._branch())) {
      throw new NotFoundError(route, 'الجرد غير موجود', 'الجرد غير موجود');
    }
  }

  _notFound(route, message) { return new NotFoundError(route, message, message); }

  /** لفّ أخطاء القاعدة ببادئة الأصل (`فشل …: <msg>` 500)؛ أخطاء التحقق تمرّ. */
  _wrap(prefix, fn) {
    try { return fn(); } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error(prefix + (e && e.message ? e.message : String(e)));
    }
  }

  _warehouseJoin() {
    return this._isHq()
      ? 'LEFT JOIN warehouses w ON s.warehouse_id = w.id'
      : `LEFT JOIN warehouses w ON s.warehouse_id = w.id AND w.branch_id = ${Number(this._branch())}`;
  }

  /** أول مخزن إكسسوارات رئيسي في الفرع — db.js:1904. */
  _mainAccessoriesWarehouseId() {
    try {
      const row = this.conn.prepare(`
        SELECT id FROM warehouses
        WHERE ${this._own('')} AND type='accessories' AND COALESCE(is_storage_only,0)=0 AND COALESCE(is_active,1)=1
        ORDER BY id ASC LIMIT 1
      `).get();
      return row ? Number(row.id) : null;
    } catch (_e) { return null; }
  }

  // ══════════════════════════════════════════════════════════════════
  // القراءة
  // ══════════════════════════════════════════════════════════════════

  /** GET /stocktakes — db.js:41777. */
  list(url) { return this._wrap('فشل جلب قائمة الجرد: ', () => this._list(url)); }
  _list(url) {
    const warehouseId = url.searchParams.get('warehouse_id');
    const status = url.searchParams.get('status');
    const limit = parseInt(url.searchParams.get('limit'), 10) || 50;
    const offset = parseInt(url.searchParams.get('offset'), 10) || 0;

    let sql = `
      SELECT s.*, w.name as warehouse_name, w.type as warehouse_main_type
      FROM stocktakes s
      ${this._warehouseJoin()}
      WHERE ${this._scope('s', url)} AND 1=1
    `;
    const params = [];
    if (warehouseId) { sql += ' AND s.warehouse_id = ?'; params.push(parseInt(warehouseId, 10)); }
    if (status) { sql += ' AND s.status = ?'; params.push(status); }
    sql += ' ORDER BY s.created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    const stocktakes = this.conn.prepare(sql).all(...params);

    let countSql = `SELECT COUNT(*) as total FROM stocktakes WHERE ${this._scope('', url)} AND 1=1`;
    const countParams = [];
    if (warehouseId) { countSql += ' AND warehouse_id = ?'; countParams.push(parseInt(warehouseId, 10)); }
    if (status) { countSql += ' AND status = ?'; countParams.push(status); }
    const total = this.conn.prepare(countSql).get(...countParams).total;

    return { stocktakes, total };
  }

  /** GET /stocktakes/:id — db.js:41834 · يحدّث «كمية السيستم» للأصناف غير المعدودة. */
  detail(id) {
    posInt(id, 'معرف الجرد غير صحيح');
    return this._wrap('فشل جلب تفاصيل الجرد: ', () => {
      const existing = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
      this._guardBranch(existing, 'stocktakes');
      live.refreshUncounted(this.conn, id);
      const stocktake = this.conn.prepare(`
        SELECT s.*, w.name as warehouse_name, w.type as warehouse_main_type
        FROM stocktakes s
        ${this._warehouseJoin()}
        WHERE s.id = ?
      `).get(id);
      if (!stocktake) throw this._notFound('stocktakes', 'الجرد غير موجود');
      return stocktake;
    });
  }

  /** GET /stocktakes/:id/items — db.js:42010 · بحث وفلاتر وإحصاء. */
  items(id, url) {
    posInt(id, 'معرف الجرد غير صحيح');
    return this._wrap('فشل جلب أصناف الجرد: ', () => this._items(id, url));
  }
  _items(id, url) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-items', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-items');

    // 🔄 بيع/توريد حصل والجرد مفتوح لا بد أن يظهر في «كمية السيستم».
    live.refreshUncounted(this.conn, id);

    const search = url.searchParams.get('search') || '';
    const countedOnly = url.searchParams.get('counted_only') === 'true';
    const uncountedOnly = url.searchParams.get('uncounted_only') === 'true';
    const varianceOnly = url.searchParams.get('variance_only') === 'true';

    let sql = 'SELECT * FROM stocktake_items WHERE stocktake_id = ?';
    const params = [id];

    if (search) {
      sql += ` AND (item_name LIKE ? OR barcode LIKE ?
                OR (item_type = 'accessory' AND item_id IN (SELECT id FROM accessories WHERE short_code LIKE ? OR barcode LIKE ?)))`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (countedOnly) sql += ' AND counted_quantity IS NOT NULL';
    if (uncountedOnly) sql += ' AND counted_quantity IS NULL';
    if (varianceOnly) sql += ' AND counted_quantity IS NOT NULL AND counted_quantity != system_quantity';
    sql += ' ORDER BY item_name';

    const items = live.attachAltCodes(this.conn, this.conn.prepare(sql).all(...params));

    const stats = {
      total: items.length,
      counted: items.filter((i) => i.counted_quantity !== null).length,
      variance: items.filter((i) => i.counted_quantity !== null && i.counted_quantity !== i.system_quantity).length,
      totalVarianceValue: items.reduce((sum, i) => {
        if (i.counted_quantity !== null) {
          const variance = i.counted_quantity - i.system_quantity;
          return sum + (variance * (i.unit_cost || 0));
        }
        return sum;
      }, 0),
    };

    return { items, stats };
  }

  /** GET /stocktakes/:id/variance-report — db.js:42691. */
  varianceReport(id) {
    const stocktake = this.conn.prepare(`
      SELECT s.*, w.name as warehouse_name
      FROM stocktakes s
      LEFT JOIN warehouses w ON s.warehouse_id = w.id
      WHERE s.id = ?
    `).get(id);
    if (!stocktake) throw this._notFound('stocktake-variance', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-variance');

    const items = this.conn.prepare(`
      SELECT * FROM stocktake_items
      WHERE stocktake_id = ? AND counted_quantity IS NOT NULL AND counted_quantity != system_quantity
      ORDER BY ABS(counted_quantity - system_quantity) DESC
    `).all(id);

    const summary = {
      total_items: stocktake.total_items,
      counted_items: stocktake.counted_items,
      variance_items: items.length,
      increase_items: items.filter((i) => i.counted_quantity > i.system_quantity).length,
      decrease_items: items.filter((i) => i.counted_quantity < i.system_quantity).length,
      total_increase_value: items.filter((i) => i.counted_quantity > i.system_quantity)
        .reduce((sum, i) => sum + ((i.counted_quantity - i.system_quantity) * i.unit_cost), 0),
      total_decrease_value: items.filter((i) => i.counted_quantity < i.system_quantity)
        .reduce((sum, i) => sum + ((i.system_quantity - i.counted_quantity) * i.unit_cost), 0),
      net_variance_value: stocktake.total_variance_value,
    };

    return { stocktake, items, summary };
  }

  // ══════════════════════════════════════════════════════════════════
  // الإنشاء
  // ══════════════════════════════════════════════════════════════════

  /** POST /stocktakes — db.js:41862 · يملأ أصناف المخزن حسب نوعه. */
  create(p, actor, url) {
    this._requireAdmin(actor, 'صلاحية المدير مطلوبة لإنشاء جرد');
    const warehouseId = posInt(p.warehouse_id, 'معرف المخزن مطلوب');
    const notes = p.notes ? sanitizeNotes(p.notes) : null;
    return this._wrap('فشل إنشاء الجرد: ', () => this._create(warehouseId, notes, actor, url));
  }
  _create(warehouseId, notes, actor, url) {
    const warehouse = this.conn.prepare('SELECT * FROM warehouses WHERE id = ? AND is_active = 1').get(warehouseId);
    // 🔒 غير الرئيسي لا ينشئ جردًا على مخزن فرع آخر (الأصل يسمح — PARTIAL أمني).
    if (!warehouse || (!this._isHq() && Number(warehouse.branch_id) !== Number(this._branch()))) {
      throw this._notFound('stocktakes', 'المخزن غير موجود أو غير نشط');
    }

    // نوع المخزن: `type` أولًا، ثم `storage_type` كبديل، و`repair_parts` يُسمّى
    // `spare_parts` في الجرد (تسمية الأصل نفسها).
    let warehouseType = warehouse.type;
    if (!warehouseType || warehouseType === 'storage') warehouseType = warehouse.storage_type || 'accessories';
    if (warehouseType === 'repair_parts') warehouseType = 'spare_parts';

    const openStocktake = this.conn.prepare(`
      SELECT * FROM stocktakes
      WHERE ${this._scope('', url)} AND warehouse_id = ? AND status = 'in_progress'
    `).get(warehouseId);
    if (openStocktake) {
      throw new ValidationError(
        'stocktakes', 'warehouse_id',
        `يوجد جرد مفتوح لهذا المخزن بالفعل (${openStocktake.stocktake_no})`,
      );
    }

    const counter = this.conn.prepare("SELECT * FROM invoice_counters WHERE branch_id = ? AND type = 'stocktake'")
      .get(currentBranchId(this.conn));
    const newNumber = ((counter && counter.last_number) || 0) + 1;
    const now = new Date();
    const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
    const stocktakeNo = `ST-${branchSegment(currentBranchId(this.conn))}${yearMonth}-${String(newNumber).padStart(4, '0')}`;

    const result = this._tx(() => {
      this.conn.prepare(
        "UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now', 'localtime') WHERE branch_id = ? AND type = 'stocktake'",
      ).run(newNumber, currentBranchId(this.conn));

      const ins = this.conn.prepare(`
        INSERT INTO stocktakes (stocktake_no, warehouse_id, warehouse_type, status, created_by, notes, branch_id)
        VALUES (?, ?, ?, 'in_progress', ?, ?, ?)
      `).run(stocktakeNo, warehouseId, warehouseType, this._actorName(actor), notes, currentBranchId(this.conn));
      const stocktakeId = Number(ins.lastInsertRowid);

      let totalItems = 0;
      const insertItem = this.conn.prepare(`
        INSERT INTO stocktake_items (stocktake_id, item_type, item_id, item_name, barcode, system_quantity, unit_cost, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const branch = currentBranchId(this.conn);

      if (warehouseType === 'accessories' || warehouseType === 'mixed') {
        // الإكسسوارات اليتيمة (`warehouse_id IS NULL`) تنتمي للمخزن الرئيسي
        // وتظهر في قائمته، فلازم تُجرد معه أيضًا — وإلا ظهر عدد أقل من القائمة.
        const mainAccWhId = this._mainAccessoriesWarehouseId();
        const includeOrphans = mainAccWhId !== null && warehouseId === mainAccWhId;
        const accessories = this.conn.prepare(`
          SELECT id, name, barcode, short_code, quantity, purchase_price
          FROM accessories
          WHERE ${this._scope('', url)} AND is_active = 1 AND (warehouse_id = ?${includeOrphans ? ' OR warehouse_id IS NULL' : ''})
        `).all(warehouseId);
        for (const acc of accessories) {
          insertItem.run(stocktakeId, 'accessory', acc.id, acc.name, acc.barcode || acc.short_code,
            acc.quantity || 0, acc.purchase_price || 0, branch);
          totalItems += 1;
        }
      }

      if (warehouseType === 'devices') {
        // الأصل بلا نطاق فرع للأجهزة؛ الرئيسي كما هو، وغير الرئيسي فرعه فقط
        // (إصلاح أمني — PARTIAL) حتى لا يدخل جهاز فرع آخر جردَه.
        const deviceScope = this._isHq() ? '1=1' : `branch_id = ${Number(this._branch())}`;
        const devices = this.conn.prepare(`
          SELECT id, type, model, storage, color, imei1, short_code, purchase_cost
          FROM devices
          WHERE ${deviceScope} AND status IN ('in_stock', 'available', 'متاح')
          AND (warehouse_id = ? OR (warehouse_id IS NULL AND ? = 1))
        `).all(warehouseId, warehouseId);
        for (const dev of devices) {
          const deviceName = `${dev.type || ''} ${dev.model || ''} ${dev.storage || ''} ${dev.color || ''}`.trim();
          insertItem.run(stocktakeId, 'device', dev.id, deviceName, dev.imei1 || dev.short_code,
            1, dev.purchase_cost || 0, branch);
          totalItems += 1;
        }
      }

      if (warehouseType === 'spare_parts') {
        // M205 (4.3.1): القطع المؤرشفة خارج الجرد — `PART_ACTIVE()` عندهم.
        const parts = this.conn.prepare(`
          SELECT id, name, barcode, qty, unit_cost
          FROM repair_parts
          WHERE ${this._scope('', url)} AND COALESCE(is_active, 1) = 1 AND (warehouse_id = ? OR warehouse_id IS NULL)
        `).all(warehouseId);
        for (const part of parts) {
          insertItem.run(stocktakeId, 'spare_part', part.id, part.name, part.barcode,
            part.qty || 0, part.unit_cost || 0, branch);
          totalItems += 1;
        }
      }

      this.conn.prepare('UPDATE stocktakes SET total_items = ? WHERE id = ?').run(totalItems, stocktakeId);
      return { stocktakeId, stocktakeNo, totalItems };
    });

    this._audit('STOCKTAKE_CREATED', {
      stocktake_id: result.stocktakeId,
      stocktake_no: result.stocktakeNo,
      warehouse_id: warehouseId,
      total_items: result.totalItems,
    }, actor && actor.userId);

    return {
      ok: true,
      stocktake_id: result.stocktakeId,
      stocktake_no: result.stocktakeNo,
      total_items: result.totalItems,
      message: `تم إنشاء الجرد بنجاح (${result.totalItems} صنف)`,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // العدّ
  // ══════════════════════════════════════════════════════════════════

  /** PUT /stocktakes/:id/items/:itemId — db.js:42078. */
  updateItem(id, itemId, p, actor) {
    posInt(id, 'معرف الجرد غير صحيح');
    posInt(itemId, 'معرف الصنف غير صحيح');
    return this._wrap('فشل تحديث الصنف: ', () => this._updateItem(id, itemId, p, actor));
  }
  _updateItem(id, itemId, p, actor) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-item-update', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-item-update');
    if (CLOSED.has(stocktake.status)) {
      throw new ValidationError('stocktake-item-update', 'status', 'لا يمكن تعديل جرد مكتمل أو ملغي');
    }

    const item = this.conn.prepare('SELECT * FROM stocktake_items WHERE id = ? AND stocktake_id = ?').get(itemId, id);
    if (!item) throw this._notFound('stocktake-item-update', 'الصنف غير موجود في الجرد');
    if (item.committed_at) {
      throw new ValidationError('stocktake-item-update', 'itemId', 'هذا الصنف تم ترحيله بالفعل ولا يمكن تعديله');
    }

    // 📸 «كمية السيستم» = الحية لحظة العد، لا لحظة فتح الجرد.
    item.system_quantity = live.snapshotAtCount(this.conn, item);

    // Violent-audit: parseInt كان يقتطع 1.5→1 ويقبل السالب/الضخم،
    // وNaN يصل القاعدة. الحاضر لازم عدّ صحيح غير سالب؛ null/الغائب = غير معدود.
    if (p.counted_quantity !== undefined && p.counted_quantity !== null
        && !isValidQty(p.counted_quantity, { positive: false })) {
      throw new ValidationError('stocktake-item-update', 'counted_quantity', 'الكمية المعدودة غير صحيحة');
    }
    const countedQuantity = p.counted_quantity == null ? null : strictNum(p.counted_quantity);
    const varianceReason = p.variance_reason ? sanitizeText(p.variance_reason, 200) : null;
    const notes = p.notes ? sanitizeNotes(p.notes) : null;

    this.conn.prepare(`
      UPDATE stocktake_items
      SET counted_quantity = ?, variance_reason = ?, notes = ?,
          counted_at = datetime('now', 'localtime'), counted_by = ?
      WHERE id = ?
    `).run(countedQuantity, varianceReason, notes, this._actorName(actor), itemId);

    const stats = live.recomputeStats(this.conn, id);
    this.conn.prepare("UPDATE stocktakes SET updated_at = datetime('now', 'localtime') WHERE id = ?").run(id);
    return {
      ok: true,
      variance: countedQuantity !== null ? countedQuantity - item.system_quantity : null,
      stats,
    };
  }

  /** POST /stocktakes/:id/count — db.js:42152 · عدّ بالباركود (بلا سقف للأجهزة). */
  count(id, p, actor) {
    posInt(id, 'معرف الجرد غير صحيح');
    const barcode = reqStr(p.barcode, 'الباركود مطلوب');
    // Violent-audit: 0/''/null/true كانت تصير 1 والسالب ينقص العدّ.
    if (p.quantity !== undefined && !isValidQty(p.quantity)) {
      throw new ValidationError('stocktake-count', 'quantity', 'كمية العدّ غير صحيحة');
    }
    const quantity = p.quantity === undefined ? 1 : strictNum(p.quantity);
    return this._wrap('فشل عد الصنف: ', () => this._count(id, barcode, quantity, actor));
  }
  _count(id, barcode, quantity, actor) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-count', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-count');
    if (CLOSED.has(stocktake.status)) {
      throw new ValidationError('stocktake-count', 'status', 'لا يمكن العد في جرد مكتمل أو ملغي');
    }

    const c = live.countByCode(this.conn, id, barcode, quantity, {
      capDevices: false, countedBy: this._actorName(actor),
    });

    if (c.outcome === 'not_in_stocktake') {
      throw this._notFound('stocktake-count', 'الصنف غير موجود في الجرد');
    }
    if (c.outcome === 'already_committed') {
      throw new ValidationError('stocktake-count', 'barcode', 'هذا الصنف تم ترحيله بالفعل ولا يمكن تعديله');
    }

    // عيب أصل مُكرَّر ومُعلَّم: العدّ بالباركود لا يحدّث عدّادات الجرد
    // (counted_items/variance/total_variance_value تظل قديمة حتى تحديث آخر).

    return {
      ok: true,
      item_id: c.item.id,
      item_name: c.item.item_name,
      system_quantity: c.system_quantity,
      counted_quantity: c.counted_quantity,
      variance: c.counted_quantity - c.system_quantity,
    };
  }

  /**
   * POST /stocktakes/:id/count-batch — db.js:42204 · دفعة عدّ من الموبايل.
   *
   * للموبايل وحده: الجلسة لازم تحمل `mobileRequest` (طلب موبايل منتجَل). جلسة
   * الديسكتوب تُرفض 403 `mobile_only` — نفس سلوك الأصل بالحرف، لا تعطيلًا.
   * الدفعة كلها + صفّها في `stocktake_mobile_batches` في معاملة واحدة،
   * و`batch_id` يجعلها idempotent.
   */
  countBatch(id, p, session) {
    const meta = session && session.mobileRequest ? session.mobileRequest : null;
    if (!meta) {
      return { __status: 403, body: { error: 'العملية دي من الموبايل بس', error_code: 'mobile_only' } };
    }

    const fail = (code, error, status) => ({ __status: status, body: { error, error_code: code } });

    const batchId = typeof p.batch_id === 'string' ? p.batch_id.trim() : '';
    if (!UUID_RE.test(batchId)) return fail('validation', 'batch_id لازم يكون UUID', 400);
    if (!Array.isArray(p.counts) || p.counts.length < 1 || p.counts.length > MAX_LINES) {
      return fail('validation', `الدفعة لازم يكون فيها من 1 لـ ${MAX_LINES} سطر`, 400);
    }
    const counts = [];
    for (let i = 0; i < p.counts.length; i += 1) {
      const l = p.counts[i];
      if (!l || typeof l !== 'object' || Array.isArray(l)) {
        return fail('validation', `السطر ${i + 1}: بيانات غير صحيحة`, 400);
      }
      const code = typeof l.code === 'string' ? l.code.trim() : '';
      if (!code || code.length > MAX_CODE) {
        return fail('validation', `السطر ${i + 1}: الكود لازم يكون من 1 لـ ${MAX_CODE} حرف`, 400);
      }
      const q = l.quantity;
      if (typeof q !== 'number' || !Number.isInteger(q) || q < 1 || q > MAX_QTY) {
        return fail('validation', `السطر ${i + 1}: الكمية لازم تكون رقم صحيح من 1 لـ ${MAX_QTY}`, 400);
      }
      counts.push({ code, quantity: q });
    }

    const countedBy = String(meta.requested_by_name || '').trim()
      || (session && session.username) || 'system';
    const branchId = currentBranchId(this.conn);

    const run = this._tx(() => {
      const stored = this.conn.prepare('SELECT result_json FROM stocktake_mobile_batches WHERE batch_id = ?').get(batchId);
      if (stored) return { ok: true, duplicate: true, result: JSON.parse(stored.result_json) };

      const st = this.conn.prepare('SELECT id, status, branch_id FROM stocktakes WHERE id = ?').get(id);
      if (!st) return { ok: false, code: 'stocktake_not_found', error: 'الجرد غير موجود', status: 404 };
      if (Number(st.branch_id) !== Number(branchId)) {
        return { ok: false, code: 'wrong_branch', error: 'الجرد ده تبع فرع تاني', status: 409 };
      }
      if (CLOSED.has(st.status)) {
        return { ok: false, code: 'stocktake_closed', error: 'لا يمكن العد في جرد مكتمل أو ملغي', status: 409 };
      }

      const summary = {
        counted: 0, already_counted: 0, not_in_stocktake: 0, already_committed: 0,
      };
      const lines = [];
      for (const line of counts) {
        const c = live.countByCode(this.conn, st.id, line.code, line.quantity, {
          capDevices: true, countedBy,
        });
        summary[c.outcome] += 1;
        lines.push({
          code: line.code,
          status: c.outcome,
          item_type: c.item ? c.item.item_type : null,
          item_name: c.item ? c.item.item_name : null,
          counted_quantity: c.item && c.counted_quantity !== undefined ? c.counted_quantity : null,
        });
      }

      // عدّادات الجرد + `updated_at` — الموبايل يقرأهم من `sync_stocktakes`.
      live.recomputeStats(this.conn, st.id);
      this.conn.prepare("UPDATE stocktakes SET updated_at = datetime('now', 'localtime') WHERE id = ?").run(st.id);
      const stats = this.conn.prepare(`
        SELECT COUNT(*) AS total_items,
          COUNT(CASE WHEN counted_quantity IS NOT NULL THEN 1 END) AS counted_items
        FROM stocktake_items WHERE stocktake_id = ?
      `).get(st.id);

      const result = {
        stocktake_id: st.id,
        batch_id: batchId,
        summary,
        stats: { total_items: stats.total_items, counted_items: stats.counted_items },
        lines,
      };
      this.conn.prepare(`
        INSERT INTO stocktake_mobile_batches (batch_id, stocktake_id, request_id, counted_by, result_json)
        VALUES (?, ?, ?, ?, ?)
      `).run(batchId, st.id, meta.id || null, countedBy || null, JSON.stringify(result));

      return { ok: true, duplicate: false, result };
    });

    if (!run.ok) return { __status: run.status, body: { error: run.error, error_code: run.code } };
    return { __status: 200, body: { ok: true, duplicate: run.duplicate, result: run.result } };
  }

  // ══════════════════════════════════════════════════════════════════
  // الحالة والتصفير
  // ══════════════════════════════════════════════════════════════════

  /** PUT /stocktakes/:id/status — db.js:42221. */
  setStatus(id, newStatus, actor, url) {
    posInt(id, 'معرف الجرد غير صحيح');
    reqStr(newStatus, 'الحالة مطلوبة');
    return this._wrap('فشل تغيير الحالة: ', () => this._setStatus(id, newStatus, actor, url));
  }
  _setStatus(id, newStatus, actor, url) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-status', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-status');

    // الإلغاء قابل للرجوع: الإلغاء لا يعيد شيئًا، والعدّ والترحيل الجزئي باقيان.
    const validTransitions = {
      in_progress: ['completed', 'cancelled'],
      completed: [],
      cancelled: ['in_progress'],
    };
    const allowed = validTransitions[stocktake.status] || [];
    if (!allowed.includes(newStatus)) {
      throw new ValidationError(
        'stocktake-status', 'status',
        `لا يمكن تغيير الحالة من "${stocktake.status}" إلى "${newStatus}"`,
      );
    }

    if (stocktake.status === 'cancelled' && newStatus === 'in_progress') {
      this._requireAdmin(actor, 'صلاحية المدير مطلوبة لإعادة فتح الجرد');
      const other = this.conn.prepare(`
        SELECT stocktake_no FROM stocktakes
        WHERE ${this._scope('', url)} AND warehouse_id = ? AND status = 'in_progress' AND id != ?
      `).get(stocktake.warehouse_id, id);
      if (other) {
        throw new ValidationError(
          'stocktake-status', 'status',
          `يوجد جرد مفتوح لهذا المخزن بالفعل (${other.stocktake_no}) — اقفله الأول`,
        );
      }
    }

    if (newStatus === 'completed') this._requireAdmin(actor, 'صلاحية المدير مطلوبة لإكمال الجرد');

    let updateSql = "UPDATE stocktakes SET status = ?, updated_at = datetime('now', 'localtime')";
    const params = [newStatus];
    if (newStatus === 'in_progress' && !stocktake.started_at) {
      updateSql += ", started_at = datetime('now', 'localtime')";
    }
    if (newStatus === 'completed') {
      updateSql += ", completed_at = datetime('now', 'localtime'), approved_by = ?";
      params.push(this._actorName(actor));
    }
    updateSql += ' WHERE id = ?';
    params.push(id);
    this.conn.prepare(updateSql).run(...params);

    this._audit(stocktake.status === 'cancelled' ? 'STOCKTAKE_REOPENED' : 'STOCKTAKE_STATUS_CHANGED', {
      stocktake_id: id, old_status: stocktake.status, new_status: newStatus,
    }, actor && actor.userId);

    return { ok: true, status: newStatus };
  }

  /** POST /stocktakes/:id/zero-uncounted — db.js:42306. */
  zeroUncounted(id, actor) {
    posInt(id, 'معرف الجرد غير صحيح');
    return this._wrap('فشل تصفير الأصناف: ', () => this._zeroUncounted(id, actor));
  }
  _zeroUncounted(id, actor) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-zero', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-zero');
    if (stocktake.status !== 'in_progress') throw new ValidationError('stocktake-zero', 'status', 'الجرد غير نشط');

    live.refreshUncounted(this.conn, id);
    const result = this.conn.prepare(`
      UPDATE stocktake_items
      SET counted_quantity = 0, counted_at = datetime('now', 'localtime'), counted_by = ?
      WHERE stocktake_id = ? AND counted_quantity IS NULL
    `).run(this._actorName(actor), id);

    const stats = live.recomputeStats(this.conn, id);
    this.conn.prepare("UPDATE stocktakes SET updated_at = datetime('now', 'localtime') WHERE id = ?").run(id);
    return { ok: true, zeroed_count: result.changes, stats };
  }

  // ══════════════════════════════════════════════════════════════════
  // الترحيل
  // ══════════════════════════════════════════════════════════════════

  /**
   * ترحيل صنف واحد: التسوية + الحركة + الهالك.
   *
   * `reason` نصّ سبب التسوية، و`label` بادئة الوصف («جرد» أو «جرد جزئي»).
   * مستخرجة لأن `commit-counted` و`complete` يفعلان الشيء نفسه حرفًا بحرف.
   */
  _commitItem(stocktake, item, reason, label, actor, adjustmentReason) {
    const { variance, before: liveBefore, after: liveAfter } = live.commitTarget(this.conn, item);
    if (variance === 0) return 0;

    const adjustmentType = variance > 0 ? 'increase' : 'decrease';
    const username = this._actorName(actor);

    this.conn.prepare(`
      INSERT INTO stocktake_adjustments (stocktake_id, stocktake_item_id, item_type, item_id, adjustment_type, quantity, old_quantity, new_quantity, reason, created_by, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      stocktake.id, item.id, item.item_type, item.item_id,
      adjustmentType, Math.abs(variance), liveBefore, liveAfter,
      item.variance_reason || adjustmentReason || reason, username, currentBranchId(this.conn),
    );

    if (item.item_type === 'accessory') {
      this.conn.prepare('UPDATE accessories SET quantity = ? WHERE id = ?').run(liveAfter, item.item_id);
      this.conn.prepare(`
        INSERT INTO accessory_movements (accessory_id, type, quantity, quantity_before, quantity_after, reference_type, notes, user_id, branch_id)
        VALUES (?, ?, ?, ?, ?, 'stocktake', ?, ?, ?)
      `).run(
        item.item_id,
        variance > 0 ? 'adjustment_increase' : 'adjustment_decrease',
        Math.abs(variance), liveBefore, liveAfter,
        `${label} #${stocktake.stocktake_no} - ${item.variance_reason || reason}`,
        this._userIdOrNull(actor && actor.userId), currentBranchId(this.conn),
      );
      // 🗑️ العجز هالك موثّق — الصفحة تعِد بذلك وتقرير الهالك يبوّب للإكسسوارات،
      //    والكتابة كانت للأجهزة فقط فكان عجز الإكسسوار يختفي من التقرير.
      if (variance < 0) {
        const accCost = Number(item.unit_cost || 0);
        this.conn.prepare(`
          INSERT INTO damaged_items (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by, branch_id)
          VALUES ('accessory', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          item.item_id, item.item_name, Math.abs(variance), accCost, Math.abs(variance) * accCost,
          `عجز جرد #${stocktake.stocktake_no} - ${item.variance_reason || reason}`,
          stocktake.warehouse_id || null, username, currentBranchId(this.conn),
        );
      }
    } else if (item.item_type === 'device') {
      // الأجهزة وحدة واحدة (كل جهاز صفّ بـ`system_quantity=1`، والتوفّر بالحالة).
      // العجز = الجهاز مفقود → يُعلَّم هالكًا ويُخصم كخسارة. الفائض لا معنى له
      // لصنف وحدة واحدة، فنكتفي بتسجيل التعديل ولا نلمس `devices`.
      if (variance < 0) {
        const scrap = this.conn.prepare(`
          UPDATE devices SET status='scrapped', updated_at=datetime('now','localtime'),
                 notes = TRIM(COALESCE(notes,'') || ?)
          WHERE id = ? AND status IN ('in_stock', 'available', 'متاح')
        `).run(
          `\n🗑️ عجز جرد #${stocktake.stocktake_no}${item.variance_reason ? ` - ${item.variance_reason}` : ''}`,
          item.item_id,
        );
        if (scrap.changes > 0) {
          const cost = Number(item.unit_cost || 0);
          this.conn.prepare(`
            INSERT INTO damaged_items (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by, branch_id)
            VALUES ('device', ?, ?, 1, ?, ?, ?, ?, ?, ?)
          `).run(
            item.item_id, item.item_name, cost, cost,
            `عجز جرد #${stocktake.stocktake_no} - ${item.variance_reason || reason}`,
            stocktake.warehouse_id || null, username, currentBranchId(this.conn),
          );
        }
      }
    } else if (item.item_type === 'spare_part') {
      this.conn.prepare('UPDATE repair_parts SET qty = ? WHERE id = ?').run(liveAfter, item.item_id);
      this.conn.prepare(`
        INSERT INTO repair_parts_movements (part_id, type, qty, note, branch_id)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        item.item_id,
        variance > 0 ? 'adjustment_in' : 'adjustment_out',
        Math.abs(variance),
        `${label} #${stocktake.stocktake_no} - ${item.variance_reason || reason}`,
        currentBranchId(this.conn),
      );
      if (variance < 0) {
        const rpCost = Number(item.unit_cost || 0);
        this.conn.prepare(`
          INSERT INTO damaged_items (item_type, item_id, item_name, qty, unit_cost, total_loss, reason, warehouse_id, created_by, branch_id)
          VALUES ('repair_part', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          item.item_id, item.item_name, Math.abs(variance), rpCost, Math.abs(variance) * rpCost,
          `عجز جرد #${stocktake.stocktake_no} - ${item.variance_reason || reason}`,
          stocktake.warehouse_id || null, username, currentBranchId(this.conn),
        );
      }
    }

    return 1;
  }

  /** POST /stocktakes/:id/commit-counted — db.js:42348 · ترحيل المعدود فقط. */
  commitCounted(id, p, actor) {
    this._requireAdmin(actor, 'صلاحية المدير مطلوبة لترحيل الجرد');
    posInt(id, 'معرف الجرد غير صحيح');
    return this._wrap('فشل ترحيل الأصناف المعدوده: ', () => this._commitCounted(id, p, actor));
  }
  _commitCounted(id, p, actor) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-commit', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-commit');
    if (stocktake.status !== 'in_progress') {
      throw new ValidationError('stocktake-commit', 'status', 'لا يمكن ترحيل أصناف في جرد ليس قيد التنفيذ');
    }
    const reason = p.reason ? sanitizeText(p.reason, 200) : 'جرد جزئي';

    const result = this._tx(() => {
      const pending = this.conn.prepare(`
        SELECT * FROM stocktake_items
        WHERE stocktake_id = ? AND counted_quantity IS NOT NULL AND committed_at IS NULL
      `).all(id);
      if (pending.length === 0) return { committedCount: 0, adjustmentsCount: 0 };

      let adjustmentsCount = 0;
      for (const item of pending) {
        adjustmentsCount += this._commitItem(stocktake, item, reason, 'جرد جزئي', actor);
        // علّم الصنف مرحّلًا (حتى لو الفرق صفر) حتى لا يُعدّ ثانيًا.
        this.conn.prepare("UPDATE stocktake_items SET committed_at = datetime('now', 'localtime') WHERE id = ?").run(item.id);
      }
      this.conn.prepare("UPDATE stocktakes SET updated_at = datetime('now', 'localtime') WHERE id = ?").run(id);
      return { committedCount: pending.length, adjustmentsCount };
    });

    this._audit('STOCKTAKE_PARTIAL_COMMIT', {
      stocktake_id: id,
      stocktake_no: stocktake.stocktake_no,
      committed_count: result.committedCount,
      adjustments_count: result.adjustmentsCount,
    }, actor && actor.userId);

    return {
      ok: true,
      message: result.committedCount === 0
        ? 'لا توجد أصناف معدودة جديدة للترحيل'
        : `تم ترحيل ${result.committedCount} صنف (${result.adjustmentsCount} تعديل على المخزن)`,
      committed_count: result.committedCount,
      adjustments_count: result.adjustmentsCount,
    };
  }

  /** POST /stocktakes/:id/complete — db.js:42494 · يتطلب عدّ كل الأصناف. */
  complete(id, actor) {
    this._requireAdmin(actor, 'صلاحية المدير مطلوبة لترحيل الجرد');
    posInt(id, 'معرف الجرد غير صحيح');
    return this._wrap('فشل ترحيل الجرد: ', () => this._complete(id, actor));
  }
  _complete(id, actor) {
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-complete', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-complete');
    if (stocktake.status === 'completed') {
      throw new ValidationError('stocktake-complete', 'status', 'الجرد مكتمل بالفعل');
    }
    if (stocktake.status === 'cancelled') {
      throw new ValidationError('stocktake-complete', 'status', 'لا يمكن إكمال جرد ملغي');
    }

    const uncounted = this.conn.prepare(
      'SELECT COUNT(*) as count FROM stocktake_items WHERE stocktake_id = ? AND counted_quantity IS NULL',
    ).get(id).count;
    if (uncounted > 0) {
      throw new ValidationError('stocktake-complete', 'items', `لا يزال هناك ${uncounted} صنف لم يتم عده`);
    }

    const result = this._tx(() => {
      // المرحّل مسبقًا عبر `commit-counted` يُتجاهل هنا.
      const itemsWithVariance = this.conn.prepare(`
        SELECT * FROM stocktake_items
        WHERE stocktake_id = ? AND counted_quantity != system_quantity AND committed_at IS NULL
      `).all(id);

      let adjustmentsCount = 0;
      for (const item of itemsWithVariance) {
        // سبب التسوية «جرد» ووصف الحركة/الهالك «تسوية» — فرق الأصل نفسه.
        adjustmentsCount += this._commitItem(stocktake, item, 'تسوية', 'جرد', actor, 'جرد');
      }

      this.conn.prepare(`
        UPDATE stocktakes
        SET status = 'completed', completed_at = datetime('now', 'localtime'),
            approved_by = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ?
      `).run(this._actorName(actor), id);

      return { adjustmentsCount };
    });

    this._audit('STOCKTAKE_COMPLETED', {
      stocktake_id: id,
      stocktake_no: stocktake.stocktake_no,
      adjustments_count: result.adjustmentsCount,
    }, actor && actor.userId);

    return {
      ok: true,
      message: `تم ترحيل الجرد بنجاح (${result.adjustmentsCount} تعديل)`,
      adjustments_count: result.adjustmentsCount,
    };
  }

  /** DELETE /stocktakes/:id — db.js:42655 · المكتمل لا يُحذف. */
  remove(id, actor) {
    this._requireAdmin(actor, 'صلاحية المدير مطلوبة لحذف الجرد');
    const stocktake = this.conn.prepare('SELECT * FROM stocktakes WHERE id = ?').get(id);
    if (!stocktake) throw this._notFound('stocktake-delete', 'الجرد غير موجود');
    this._guardBranch(stocktake, 'stocktake-delete');
    if (stocktake.status === 'completed') {
      throw new ValidationError('stocktake-delete', 'id', 'لا يمكن حذف جرد مكتمل');
    }

    this.conn.prepare('DELETE FROM stocktake_items WHERE stocktake_id = ?').run(id);
    // ☁️ شاهد حذف لـ`sync_stocktakes` — بدونه يبقى الجرد «مفتوحًا» على الموبايل للأبد.
    deleteWithTombstones(this.conn, 'stocktakes', 'id = ?', id);

    this._audit('STOCKTAKE_DELETED', { stocktake_id: id, stocktake_no: stocktake.stocktake_no }, actor && actor.userId);
    return { ok: true, message: 'تم حذف الجرد بنجاح' };
  }
}

module.exports = { StocktakeBackend, branchSegment };
