'use strict';

/**
 * الشحنات بين الفروع — منقول من `D:\elos-full\db.js`:
 *   15743 GET    branch-transfers/items          (أصناف مخزن للشحن)
 *   15775 GET    branch-transfers/my-warehouses  (مخازن فرعي)
 *   15841 POST   branch-transfers/send           (إرسال شحنة — صنف واحد)
 *   15790 POST   branch-transfers/send-sku       (إرسال N جهاز بالصنف)
 *   16166 GET    branch-transfers/incoming       (وارد لم يُستلم)
 *   16181 GET    branch-transfers/in-transit     (صادر في الطريق)
 *   16195 POST   branch-transfers/:id/receive    (استلام شحنة)
 *
 * 🔑 القواعد المنقولة كما هي:
 *   · **البضاعة تخرج من مخزن الراسل فورًا** وتبقى مسؤوليته لحد ما المستلم
 *     يستلم: الجهاز `reserved` بلا مخزن، والإكسسوار/القطعة تُخصم كمًّا.
 *     مخزن المستقبل لا يُلمس عند الإرسال إطلاقًا.
 *   · **المستلم يعمل صفّه هو** — لا يُعدَّل صف الراسل (حارس الملكية M141
 *     يرفض الكتابة على فرع آخر أصلًا). صف الراسل يفضل `reserved` بلا مخزن
 *     فمش بيتعدّ في مخزون حد.
 *   · **الجهاز الراجع لفرعه يُصحّى لا يُنسخ**: لو نفس الكود ونفس الـIMEI
 *     موجود عندي `reserved` بلا مخزن — ده جهازي أنا راجع، فيرجع بكوده
 *     الأصلي وتاريخه بدل ملصق جديد وتحذير.
 *   · **الباركود يفضل زي ما هو** عشان الملصق يتقري في الفرع التاني؛
 *     والتفرّد لكل فرع، فالتصادم بيتحل بتوليد كود جديد عند الحاجة.
 *   · **الطلب يُغلق بشحنة واحدة**: `branch_item_request_replies` صف يملكه
 *     الفرع المطلوب منه، و`warehouse_transfers.request_id` يربط الشحنة.
 */

const { BackendError, ValidationError, CODES } = require('./errors');
const { posInt, reqStr } = require('./text');
const { decrementBlockResponse } = require('./held-guard');
const { withTransaction } = require('./tx');

/** أنواع الأصناف المقبولة في الشحن — نفس قائمة الأصل. */
const ITEM_TYPES = ['device', 'accessory', 'repair_part'];

class BranchTransferBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشحنات الفروع');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  /** فرع الجهاز — `currentBranchId()` عندهم. */
  _me(actor = {}) {
    const bound = Number(actor && actor.branchId) || 0;
    if (bound > 0) return bound;
    const row = this.conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return Number(row && row.branch_id) || 1;
  }
  _notes(p) {
    if (p.notes == null) return null;
    if (typeof p.notes === 'object' || String(p.notes).length > 1000) {
      throw new ValidationError('branch-transfers', 'notes', 'الملاحظات طويلة جدًا');
    }
    return String(p.notes).trim() || null;
  }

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

  // ══════════════════════════════════════════════════════════════════
  // GET /branch-transfers/items — db.js:15743
  // أصناف مخزن واحد للشحن، بحد ٣٠٠ صف ونوع افتراضي «إكسسوار».
  // ══════════════════════════════════════════════════════════════════
  items(query = {}, actor = {}) {
    const me = this._me(actor);
    const whId = posInt(query.warehouse_id, 'المخزن مطلوب', 'warehouse_id');
    const type = String(query.type || 'accessory');

    const wh = this.conn.prepare('SELECT branch_id FROM warehouses WHERE id = ?').get(whId);
    if (!wh) throw new BackendError(CODES.NOT_FOUND, 'المخزن غير موجود', { warehouse_id: whId });
    if (Number(wh.branch_id) !== me) {
      throw new BackendError(CODES.FORBIDDEN, 'المخزن ده مش تبع فرعك', { warehouse_id: whId });
    }

    if (type === 'device') {
      return this.conn.prepare(`
        SELECT id, (COALESCE(type,'') || ' ' || COALESCE(model,'')) AS name, 1 AS available, purchase_cost AS cost
        FROM devices WHERE warehouse_id = ? AND branch_id = ? AND status = 'in_stock'
        ORDER BY id DESC LIMIT 300
      `).all(whId, me);
    }
    if (type === 'accessory') {
      return this.conn.prepare(`
        SELECT id, name, quantity AS available, purchase_price AS cost
        FROM accessories WHERE warehouse_id = ? AND branch_id = ? AND COALESCE(quantity,0) > 0
        ORDER BY name LIMIT 300
      `).all(whId, me);
    }
    if (type === 'repair_part') {
      return this.conn.prepare(`
        SELECT id, name, qty AS available, unit_cost AS cost
        FROM repair_parts WHERE warehouse_id = ? AND branch_id = ? AND COALESCE(qty,0) > 0
        ORDER BY name LIMIT 300
      `).all(whId, me);
    }
    return [];
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /branch-transfers/my-warehouses — db.js:15775
  // ══════════════════════════════════════════════════════════════════
  myWarehouses(actor = {}) {
    return this.conn.prepare(
      'SELECT id, name, type FROM warehouses WHERE branch_id = ? AND is_active = 1 ORDER BY name'
    ).all(this._me(actor));
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /branch-transfers/incoming — db.js:16166
  // الشحنات الموجّهة لفرعي واللي لسه ما استلمتهاش.
  // ══════════════════════════════════════════════════════════════════
  incoming(actor = {}) {
    return this.conn.prepare(`
      SELECT wt.*, fw.name AS from_warehouse_name, b.name AS from_branch_name
      FROM warehouse_transfers wt
      LEFT JOIN warehouses fw ON fw.id = wt.from_warehouse_id
      LEFT JOIN branches b ON b.id = wt.branch_id
      WHERE wt.to_branch_id = ?
        AND NOT EXISTS (SELECT 1 FROM warehouse_transfer_receipts r WHERE r.transfer_id = wt.id)
      ORDER BY wt.created_at DESC
    `).all(this._me(actor));
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /branch-transfers/in-transit — db.js:16181
  // اللي بعتها ولسه محدش استلمها = مسؤوليتي. المجموع في SQL لا في JS:
  // مبلغ مالي يُجمع بـ`reduce` على أرقام عشرية يفقد الدقة على دفعات كبيرة.
  // ══════════════════════════════════════════════════════════════════
  inTransit(actor = {}) {
    const me = this._me(actor);
    const rows = this.conn.prepare(`
      SELECT wt.*, b.name AS to_branch_name
      FROM warehouse_transfers wt
      LEFT JOIN branches b ON b.id = wt.to_branch_id
      WHERE wt.branch_id = ? AND wt.to_branch_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM warehouse_transfer_receipts r WHERE r.transfer_id = wt.id)
      ORDER BY wt.created_at DESC
    `).all(me);

    const agg = this.conn.prepare(`
      SELECT COUNT(*) AS n, COALESCE(SUM(wt.total_value), 0) AS value
      FROM warehouse_transfers wt
      WHERE wt.branch_id = ? AND wt.to_branch_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM warehouse_transfer_receipts r WHERE r.transfer_id = wt.id)
    `).get(me);

    return { count: Number(agg.n) || 0, value: Number(agg.value) || 0, rows };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branch-transfers/send — db.js:15841
  // ══════════════════════════════════════════════════════════════════
  send(payload = {}, actor = {}) {
    const p = payload;
    const me = this._me(actor);
    const notes = this._notes(p);

    const fromWarehouseId = posInt(p.from_warehouse_id, 'مخزن المصدر مطلوب', 'from_warehouse_id');

    // 🔎 شحنة بتلبّي طلب فرع: الوجهة والصنف من الطلب نفسه (مش من الواجهة).
    let fulfillReq = null;
    if (p.request_id) {
      const rq = this.conn.prepare('SELECT * FROM branch_item_requests WHERE id = ?')
        .get(posInt(p.request_id, 'رقم الطلب غير صحيح', 'request_id'));
      if (!rq) throw new BackendError(CODES.NOT_FOUND, 'الطلب غير موجود', { request_id: p.request_id });
      if (Number(rq.to_branch_id) !== me) {
        throw new BackendError(CODES.FORBIDDEN, 'الطلب ده مش موجّه لفرعك', { request_id: rq.id });
      }
      if (rq.status !== 'open') throw new BackendError(CODES.CONFLICT, 'الطلب ملغي', { request_id: rq.id });
      const replied = this.conn.prepare('SELECT id FROM branch_item_request_replies WHERE request_id = ?').get(rq.id);
      if (replied) throw new BackendError(CODES.CONFLICT, 'الطلب ده اتردّ عليه بالفعل', { request_id: rq.id });
      fulfillReq = rq;
    }

    const toBranchId = fulfillReq
      ? Number(fulfillReq.from_branch_id)
      : posInt(p.to_branch_id, 'الفرع المستلم مطلوب', 'to_branch_id');
    const itemType = fulfillReq ? fulfillReq.item_type : String(p.item_type || '');
    const itemId = fulfillReq
      ? Number(fulfillReq.item_id)
      : posInt(p.item_id, 'الصنف مطلوب', 'item_id');
    const rawQty = fulfillReq ? (p.quantity ?? fulfillReq.quantity) : (p.quantity ?? 1);
    const qty = Number(rawQty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100000) {
      throw new ValidationError('branch-transfers', 'quantity', 'الكمية لازم تكون عددًا صحيحًا موجبًا');
    }
    if (itemType === 'device' && qty !== 1) {
      throw new ValidationError('branch-transfers', 'quantity', 'الجهاز يُشحن قطعة واحدة؛ استخدم send-sku لعدة أجهزة');
    }

    if (toBranchId === me) {
      throw new ValidationError('branch-transfers', 'to_branch_id',
        'الفرع المستلم هو نفس فرعك — استخدم التحويل بين المخازن');
    }
    const toBranch = this.conn.prepare('SELECT * FROM branches WHERE id = ?').get(toBranchId);
    if (!toBranch) throw new BackendError(CODES.NOT_FOUND, 'الفرع المستلم غير موجود', { to_branch_id: toBranchId });
    if (!toBranch.is_active) throw new ValidationError('branch-transfers', 'to_branch_id', 'الفرع المستلم موقوف');

    const fw = this.conn.prepare('SELECT * FROM warehouses WHERE id = ?').get(fromWarehouseId);
    if (!fw) throw new BackendError(CODES.NOT_FOUND, 'مخزن المصدر غير موجود', { from_warehouse_id: fromWarehouseId });
    if (Number(fw.branch_id) !== me) {
      throw new ValidationError('branch-transfers', 'from_warehouse_id', 'لازم ترسل من مخزن تابع لفرعك');
    }

    const actorName = actor && actor.username ? actor.username : null;

    const result = this._tx(() => {
      let itemName = '';
      let unitPrice = 0;

      if (itemType === 'device') {
        const d = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(itemId);
        if (!d) throw new ValidationError('branch-transfers', 'item_id', 'الجهاز غير موجود');
        if (Number(d.branch_id) !== me) throw new ValidationError('branch-transfers', 'item_id', 'الجهاز ده مش تبع فرعك');
        if (Number(d.warehouse_id) !== fromWarehouseId) throw new ValidationError('branch-transfers', 'item_id', 'الجهاز مش في مخزن المصدر');
        if (d.status !== 'in_stock') throw new ValidationError('branch-transfers', 'item_id', 'الجهاز مش متاح في المخزن');
        itemName = `${d.type || ''} ${d.model || ''}`.trim();
        unitPrice = Number(d.purchase_cost) || 0;
        // الجهاز بيخرج من المخزن — `reserved` عشان مايتباعش وهو في الطريق
        this.conn.prepare("UPDATE devices SET status = 'reserved', warehouse_id = NULL WHERE id = ?").run(itemId);
      } else if (itemType === 'accessory') {
        const a = this.conn.prepare('SELECT * FROM accessories WHERE id = ?').get(itemId);
        if (!a) throw new ValidationError('branch-transfers', 'item_id', 'الصنف غير موجود');
        if (Number(a.branch_id) !== me) throw new ValidationError('branch-transfers', 'item_id', 'الصنف ده مش تبع فرعك');
        if (Number(a.warehouse_id) !== fromWarehouseId) throw new ValidationError('branch-transfers', 'item_id', 'الصنف مش في مخزن المصدر');
        if ((Number(a.quantity) || 0) < qty) {
          throw new ValidationError('branch-transfers', 'quantity', `الكمية المتاحة ${Number(a.quantity) || 0} فقط`);
        }
        const blocked = decrementBlockResponse(this.conn, [{ kind: 'accessory', itemId, qty }]);
        if (blocked) throw new BackendError(CODES.CONFLICT, blocked.body.error, blocked.body);
        itemName = a.name;
        unitPrice = Number(a.purchase_price) || 0;
        this.conn.prepare('UPDATE accessories SET quantity = quantity - ? WHERE id = ?').run(qty, itemId);
      } else if (itemType === 'repair_part') {
        const rp = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(itemId);
        if (!rp) throw new ValidationError('branch-transfers', 'item_id', 'القطعة غير موجودة');
        if (Number(rp.branch_id) !== me) throw new ValidationError('branch-transfers', 'item_id', 'القطعة دي مش تبع فرعك');
        if (Number(rp.warehouse_id) !== fromWarehouseId) throw new ValidationError('branch-transfers', 'item_id', 'القطعة مش في مخزن المصدر');
        if ((Number(rp.qty) || 0) < qty) {
          throw new ValidationError('branch-transfers', 'quantity', `الكمية المتاحة ${Number(rp.qty) || 0} فقط`);
        }
        const blocked = decrementBlockResponse(this.conn, [{ kind: 'repair_part', itemId, qty }]);
        if (blocked) throw new BackendError(CODES.CONFLICT, blocked.body.error, blocked.body);
        itemName = rp.name;
        unitPrice = Number(rp.unit_cost) || 0;
        this.conn.prepare('UPDATE repair_parts SET qty = qty - ? WHERE id = ?').run(qty, itemId);
      } else {
        throw new ValidationError('branch-transfers', 'item_type', 'نوع الصنف غير مدعوم');
      }

      const newId = this.conn.prepare(`
        INSERT INTO warehouse_transfers
          (from_warehouse_id, to_warehouse_id, to_branch_id, item_type, item_id, item_name,
           quantity, unit_price, total_value, status, notes, created_by, request_id)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
      `).run(fromWarehouseId, toBranchId, itemType, itemId, itemName,
        qty, unitPrice, unitPrice * qty, notes, actorName,
        fulfillReq ? fulfillReq.id : null).lastInsertRowid;

      // 🔎 الرد على الطلب صف **بتاعي** (الطلب نفسه بتاع الفرع الطالب — مش بلمسه)
      if (fulfillReq) {
        this.conn.prepare(`
          INSERT INTO branch_item_request_replies (request_id, reply, transfer_id, replied_by, branch_id)
          VALUES (?, 'sent', ?, ?, ?)
        `).run(fulfillReq.id, newId, actorName, me);
      }

      return { newId, itemName };
    });

    this._audit('BRANCH_TRANSFER_SENT', {
      toBranchId, itemType, itemId, qty, requestId: fulfillReq ? fulfillReq.id : null,
    }, actor && actor.userId);

    return {
      success: true,
      id: result.newId,
      itemName: result.itemName,
      request_id: fulfillReq ? fulfillReq.id : null,
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branch-transfers/send-sku — db.js:15790
  // أجهزة بالصنف: أقدم N جهاز (FIFO) وشحنة لكل جهاز — الكل أو لا شيء.
  // ══════════════════════════════════════════════════════════════════
  sendSku(payload = {}, actor = {}) {
    const p = payload;
    const me = this._me(actor);
    const notes = this._notes(p);

    const fromWarehouseId = posInt(p.from_warehouse_id, 'مخزن المصدر مطلوب', 'from_warehouse_id');
    const toBranchId = posInt(p.to_branch_id, 'الفرع المستلم مطلوب', 'to_branch_id');
    const skuKey = String(p.sku_key || '').trim();
    if (!skuKey) throw new ValidationError('branch-transfers', 'sku_key', 'الصنف مطلوب');
    const qty = p.quantity === undefined ? 1 : Number(p.quantity);
    if (!Number.isInteger(qty) || qty < 1) throw new ValidationError('branch-transfers', 'quantity', 'الكمية لازم تكون عددًا صحيحًا موجبًا');
    if (qty > 500) throw new ValidationError('branch-transfers', 'quantity', 'أقصى 500 جهاز في المرة');

    if (toBranchId === me) {
      throw new ValidationError('branch-transfers', 'to_branch_id',
        'الفرع المستلم هو نفس فرعك — استخدم التحويل بين المخازن');
    }
    const toBranch = this.conn.prepare('SELECT * FROM branches WHERE id = ?').get(toBranchId);
    if (!toBranch) throw new BackendError(CODES.NOT_FOUND, 'الفرع المستلم غير موجود', { to_branch_id: toBranchId });
    if (!toBranch.is_active) throw new ValidationError('branch-transfers', 'to_branch_id', 'الفرع المستلم موقوف');

    const fw = this.conn.prepare('SELECT * FROM warehouses WHERE id = ?').get(fromWarehouseId);
    if (!fw) throw new BackendError(CODES.NOT_FOUND, 'مخزن المصدر غير موجود', { from_warehouse_id: fromWarehouseId });
    if (Number(fw.branch_id) !== me) {
      throw new ValidationError('branch-transfers', 'from_warehouse_id', 'لازم ترسل من مخزن تابع لفرعك');
    }

    const units = this.conn.prepare(`
      SELECT * FROM devices d
      WHERE d.branch_id = ? AND d.status = 'in_stock' AND d.warehouse_id = ?
        AND elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition) = ?
      ORDER BY d.created_at ASC, d.id ASC
    `).all(me, fromWarehouseId, skuKey);

    if (units.length < qty) {
      throw new ValidationError('branch-transfers', 'quantity', `المتاح من الصنف ده في المخزن ${units.length} بس`);
    }
    const chosen = units.slice(0, qty);
    const itemName = `${chosen[0].type || ''} ${chosen[0].model || ''}`.trim();
    const actorName = actor && actor.username ? actor.username : null;

    const ids = this._tx(() => {
      const reserve = this.conn.prepare("UPDATE devices SET status = 'reserved', warehouse_id = NULL WHERE id = ?");
      const ins = this.conn.prepare(`
        INSERT INTO warehouse_transfers
          (from_warehouse_id, to_warehouse_id, to_branch_id, item_type, item_id, item_name,
           quantity, unit_price, total_value, status, notes, created_by, request_id)
        VALUES (?, NULL, ?, 'device', ?, ?, 1, ?, ?, 'pending', ?, ?, NULL)
      `);
      const out = [];
      for (const d of chosen) {
        reserve.run(d.id);
        const cost = Number(d.purchase_cost) || 0;
        out.push(ins.run(fromWarehouseId, toBranchId, d.id, itemName, cost, cost, notes, actorName)
          .lastInsertRowid);
      }
      return out;
    });

    this._audit('BRANCH_TRANSFER_SENT_SKU', { toBranchId, skuKey, qty, transferIds: ids }, actor && actor.userId);
    return { success: true, count: ids.length, ids, itemName };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branch-transfers/:id/receive — db.js:16195
  // الاستلام: البضاعة تدخل مخزني + إيصال أملكه أنا.
  // ══════════════════════════════════════════════════════════════════
  receive(transferId, payload = {}, actor = {}) {
    const p = payload;
    const me = this._me(actor);
    const notes = this._notes(p);
    const id = posInt(transferId, 'رقم الشحنة غير صحيح', 'id');

    const t = this.conn.prepare('SELECT * FROM warehouse_transfers WHERE id = ?').get(id);
    if (!t) throw new BackendError(CODES.NOT_FOUND, 'الشحنة غير موجودة', { id });
    if (Number(t.to_branch_id) !== me) {
      throw new BackendError(CODES.FORBIDDEN, 'الشحنة دي مش لفرعك', { id });
    }
    const already = this.conn.prepare('SELECT id FROM warehouse_transfer_receipts WHERE transfer_id = ?').get(id);
    if (already) throw new BackendError(CODES.CONFLICT, 'الشحنة مستلمة بالفعل', { id });

    // مخزن الاستلام لازم يكون بتاع فرعي — وإلا الحارس هيرفض الكتابة أصلًا
    const toWarehouseId = posInt(p.to_warehouse_id, 'مخزن الاستلام مطلوب', 'to_warehouse_id');
    const wh = this.conn.prepare('SELECT * FROM warehouses WHERE id = ?').get(toWarehouseId);
    if (!wh) throw new BackendError(CODES.NOT_FOUND, 'المخزن غير موجود', { to_warehouse_id: toWarehouseId });
    if (Number(wh.branch_id) !== me) {
      throw new ValidationError('branch-transfers', 'to_warehouse_id', 'لازم تستلم في مخزن تابع لفرعك');
    }

    let codeInfo = null;
    try {
      codeInfo = this._tx(() => {
        const qty = Math.max(1, Number(t.quantity) || 1);
        let info = null;

        if (t.item_type === 'device') {
          info = this._receiveDevice(t, me, toWarehouseId);
        } else if (t.item_type === 'accessory') {
          info = this._receiveAccessory(t, me, toWarehouseId, qty);
        } else if (t.item_type === 'repair_part') {
          info = this._receiveRepairPart(t, me, toWarehouseId, qty);
        } else {
          throw new Error('نوع الصنف غير مدعوم في التحويل بين الفروع');
        }

        // الإيصال — أملكه أنا، والمرسل بيشوفه لما يتزامن.
        // `UNIQUE(transfer_id)` بيمنع الاستلام المزدوج حتى لو ضغطتين ورا بعض.
        this.conn.prepare(`
          INSERT INTO warehouse_transfer_receipts
            (transfer_id, received_branch_id, to_warehouse_id, quantity, received_by, notes)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, me, toWarehouseId, qty, actor && actor.username ? actor.username : null, notes);

        return info;
      });
    } catch (e) {
      // 🔴 500 لا 400: فشل الاستلام ليس خطأ إدخال — البضاعة في الطريق
      //    والصفوف نصف المكتوبة تُرجَع بالمعاملة. خطأ عادي (لا
      //    `BackendError`) لأن `asResponse` يحوّل غير المصنَّف إلى 500،
      //    وهو نفس ما يفعله `err(e.message, 500)` عندهم.
      throw new Error('فشل الاستلام: ' + e.message);
    }

    this._audit('BRANCH_TRANSFER_RECEIVED', { transferId: id, toWarehouseId, code: codeInfo }, actor && actor.userId);
    // code_changed: الملصق اللي على البضاعة مش هيتقري — الواجهة بتقول اطبع ملصق جديد
    return { success: true, transferId: id, code: codeInfo, code_changed: !!(codeInfo && !codeInfo.kept) };
  }

  /** استلام جهاز — db.js:16218. يُرجع `{old_code,new_code,kept,returned_home?}`. */
  _receiveDevice(t, me, toWarehouseId) {
    const src = this.conn.prepare('SELECT * FROM devices WHERE id = ?').get(t.item_id);
    if (!src) throw new Error('الجهاز الأصلي غير موجود');
    const srcCode = String(src.short_code || '').trim();

    // 🏠 الجهاز راجع لفرعه: صفه القديم لسه عندنا «في الطريق» (reserved بلا
    //    مخزن) وشايل الكود — بنصحّيه هو بدل صف جديد، فيرجع بكوده الأصلي
    //    وتاريخه من غير ملصق جديد ولا تحذير. لازم يكون خرج فعلًا بشحنة
    //    اتستلمت (مش حجز عادي)، ونفس الكود ونفس الـIMEI.
    const home = srcCode && this.conn.prepare(`
      SELECT d.id FROM devices d
      WHERE d.branch_id = ? AND d.short_code = ? AND d.status = 'reserved' AND d.warehouse_id IS NULL
        AND COALESCE(d.imei1, '') = COALESCE(?, '')
        AND EXISTS (SELECT 1 FROM warehouse_transfers wt
                    JOIN warehouse_transfer_receipts r ON r.transfer_id = wt.id
                    WHERE wt.item_type = 'device' AND wt.item_id = d.id)
      ORDER BY d.id DESC LIMIT 1
    `).get(me, srcCode, src.imei1 || null);

    if (home) {
      // الخانات اللي ممكن تكون اتعدّلت في الفرع التاني بتمشي معاه
      this.conn.prepare(`
        UPDATE devices SET status = 'in_stock', warehouse_id = ?, location = NULL,
          expected_price = ?, wholesale_price = ?, battery_health = ?, battery_cycles = ?, notes = ?, color = ?
        WHERE id = ?
      `).run(toWarehouseId, src.expected_price || 0, src.wholesale_price || 0,
        src.battery_health, src.battery_cycles ?? null, src.notes, src.color, home.id);
      return { old_code: srcCode, new_code: srcCode, kept: true, returned_home: true };
    }

    // 🏷️ نفس كود المرسل لو فاضي في فرعي، وإلا كود جديد (الجهاز مايوصلش من
    //    غير كود فمايتمسحش). الصنف مش محتاج حاجة — بيتحسب من خانات الجهاز.
    const taken = srcCode && this.conn.prepare(
      'SELECT 1 FROM devices WHERE branch_id = ? AND short_code = ?'
    ).get(me, srcCode);
    let newCode = srcCode;
    if (!srcCode || taken) {
      const mx = this.conn.prepare(`
        SELECT MAX(CAST(short_code AS INTEGER)) AS m FROM devices
        WHERE short_code IS NOT NULL AND short_code != '' AND short_code NOT LIKE 'DV%'
          AND CAST(short_code AS INTEGER) >= 1 AND CAST(short_code AS INTEGER) < 500000
      `).get();
      newCode = String(Math.min(499999, ((mx && mx.m) || 0) + 1)).padStart(6, '0');
    }

    this.conn.prepare(`
      INSERT INTO devices (type, model, storage, condition, color, imei1, imei2,
                           purchase_cost, expected_price, status, battery_health, battery_cycles,
                           has_box, warehouse_id, notes, branch_id,
                           ram, wholesale_price, ntra_tax,
                           machine_category, thread_count, power_type, needle_type, motor_condition,
                           short_code)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(src.type, src.model, src.storage, src.condition || 'used', src.color,
      src.imei1, src.imei2, src.purchase_cost || 0, src.expected_price || 0,
      // 🔁 دورات الشحن (M187) بتمشي مع الجهاز زي البطارية
      src.battery_health, src.battery_cycles ?? null, src.has_box || 0, toWarehouseId,
      src.notes, me,
      // 🔧 كانوا بيضيعوا مع التحويل: رام وسعر جملة وضريبة NTRA وخانات الماكينة
      src.ram ?? null, src.wholesale_price || 0, src.ntra_tax || 0,
      src.machine_category ?? null, src.thread_count ?? null, src.power_type ?? null,
      src.needle_type ?? null, src.motor_condition ?? null,
      newCode);

    return { old_code: srcCode || null, new_code: newCode, kept: !!srcCode && newCode === srcCode };
  }

  /** استلام إكسسوار — db.js:16308. */
  _receiveAccessory(t, me, toWarehouseId, qty) {
    const src = this.conn.prepare('SELECT * FROM accessories WHERE id = ?').get(t.item_id);
    if (!src) throw new Error('الصنف الأصلي غير موجود');

    // بندوّر على نفس الصنف في مخزني: بالاسم، أو بالكود **والباركود** مع بعض
    // (الصنف اتغيّر اسمه عند المرسل). الكود لوحده مايكفيش: الأكواد بتتعدّ
    // لكل فرع فنفس الرقم عندي ممكن يبقى صنف تاني خالص.
    const sc = String(src.short_code || '').trim();
    const bc = String(src.barcode || '').trim();
    const q = (where) => `SELECT id, short_code, barcode FROM accessories WHERE ${where}
      AND warehouse_id = ? AND branch_id = ? AND COALESCE(is_active, 1) = 1`;
    const exists = this.conn.prepare(q('name = ?')).get(src.name, toWarehouseId, me)
      || (sc && bc ? this.conn.prepare(q('short_code = ? AND barcode = ?')).get(sc, bc, toWarehouseId, me) : null);

    // short_code فريد لكل فرع (الصفوف الشغالة) — لو مستخدم عندي بيتساب ويتولّد
    // وقت الطباعة زي أي صنف جديد. الباركود مش فريد فبيتنسخ دايمًا.
    const scFree = !!sc && !this.conn.prepare(
      'SELECT 1 FROM accessories WHERE branch_id = ? AND short_code = ? AND COALESCE(is_active, 1) = 1'
    ).get(me, sc);

    if (exists) {
      this.conn.prepare('UPDATE accessories SET quantity = quantity + ? WHERE id = ?').run(qty, exists.id);
      // صنفي مالوش كود/باركود؟ ياخد بتوع المرسل عشان الملصق يتقري
      if (!exists.short_code && scFree) {
        this.conn.prepare('UPDATE accessories SET short_code = ? WHERE id = ?').run(sc, exists.id);
      }
      if (!exists.barcode && bc) {
        this.conn.prepare('UPDATE accessories SET barcode = ? WHERE id = ?').run(bc, exists.id);
      }
      const mySc = String(exists.short_code || (scFree ? sc : '') || '').trim();
      const myBc = String(exists.barcode || bc || '').trim();
      return {
        old_code: sc || bc || null,
        new_code: mySc || myBc || null,
        kept: sc ? mySc === sc : (!bc || myBc === bc),
      };
    }

    const keepSc = scFree ? sc : null;
    this.conn.prepare(`
      INSERT INTO accessories (warehouse_id, name, category, brand,
                               purchase_price, sale_price, sell_price, wholesale_price, quantity,
                               short_code, barcode, sku, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(toWarehouseId, src.name, src.category, src.brand,
      src.purchase_price || 0, src.sale_price || 0, src.sell_price || 0,
      src.wholesale_price || 0, qty,
      keepSc, bc || null, src.sku || null, me);
    return { old_code: sc || bc || null, new_code: keepSc || bc || null, kept: !sc || !!keepSc };
  }

  /** استلام قطعة غيار — db.js:16350. */
  _receiveRepairPart(t, me, toWarehouseId, qty) {
    const src = this.conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(t.item_id);
    if (!src) throw new Error('القطعة الأصلية غير موجودة');
    const bc = String(src.barcode || '').trim();

    const exists = this.conn.prepare(
      'SELECT id, barcode FROM repair_parts WHERE name = ? AND warehouse_id = ? AND branch_id = ?'
    ).get(src.name, toWarehouseId, me);

    // الباركود فريد لكل فرع (M155) — لو مستخدم عندي على قطعة تانية مابيتنسخش
    const bcFree = !!bc && !this.conn.prepare(
      'SELECT 1 FROM repair_parts WHERE branch_id = ? AND barcode = ?'
    ).get(me, bc);

    if (exists) {
      this.conn.prepare('UPDATE repair_parts SET qty = qty + ? WHERE id = ?').run(qty, exists.id);
      if (!exists.barcode && bcFree) {
        this.conn.prepare('UPDATE repair_parts SET barcode = ? WHERE id = ?').run(bc, exists.id);
      }
      const mine = String(exists.barcode || (bcFree ? bc : '') || '').trim();
      return { old_code: bc || null, new_code: mine || null, kept: !bc || mine === bc };
    }

    const keepBc = bcFree ? bc : null;
    this.conn.prepare(`
      INSERT INTO repair_parts (warehouse_id, name, category, sku, unit_cost, qty, barcode, branch_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(toWarehouseId, src.name, src.category, src.sku, src.unit_cost || 0, qty, keepBc, me);
    return { old_code: bc || null, new_code: keepBc, kept: !bc || !!keepBc };
  }
}

module.exports = { BranchTransferBackend, ITEM_TYPES };
