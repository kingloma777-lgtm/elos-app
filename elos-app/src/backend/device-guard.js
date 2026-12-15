'use strict';

/**
 * الأجهزة المسروقة/المفقودة وفحص IMEI — منقولة من:
 *
 *   GET    /check-imei/:imei   db.js:23655
 *   GET    /blacklist          db.js:23725
 *   POST   /blacklist          db.js:23754
 *   PUT    /blacklist/:id      db.js:23792
 *   DELETE /blacklist/:id      db.js:23821
 *
 * القواعد المنقولة:
 *   · فحص IMEI لا يكتفي بـ«موجود/غير موجود»: يفرّق بين جهاز **ما زال في
 *     المحل** (`in_stock`/`reserved`) وجهاز **خرج منه** (`sold`/`returned`/
 *     `scrapped`). الأول تحذير يمنع الشراء، والثاني معلومة لا تمنعه — وإلا
 *     رُفض شراء جهاز سليم مرّ على المحل قبل سنة.
 *   · عند تكرار نفس الـIMEI يُرجَّح الموجود فعلًا (`in_stock`) على الأحدث:
 *     `ORDER BY (status = 'in_stock') DESC, id DESC`.
 *   · البلاك ليست: الإضافة ترفض `409` إن كان الـIMEI نشطًا فيها بالفعل،
 *     والحذف حقيقي (لا ناعم) لأن السجل بيان عن جهاز لا صنف مخزون.
 */

const { BackendError, ValidationError, NotFoundError, CODES } = require('./errors');
const { withTransaction } = require('./tx');
const { num } = require('./text');
const { currentBranchId } = require('./settings');

/** تسميات الحالات كما تعرضها الشاشة — db.js:23670 */
const STATUS_LABEL = {
  sold: 'مباع',
  in_stock: 'متاح',
  returned: 'مرتجع للمورد',
  scrapped: 'تالف',
  reserved: 'محجوز',
  archived: 'مؤرشف',
};

/** الحالات التي تعني أن الجهاز خرج من المحل — db.js:23672 */
const OUT_OF_SHOP = ['sold', 'returned', 'scrapped'];

const BLACKLIST_REASONS = ['مفقود', 'مسروق', 'مشبوه'];

class DeviceGuardBackend {
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة فحص الأجهزة');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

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

  /**
   * GET /check-imei/:imei — db.js:23655.
   *
   * الشكل: `{imei, exists_in_inventory, in_blacklist, inventory_device,
   * blacklist_info, warnings[]}` — الشاشة تقرأ `warnings` لتعرض الشريط
   * الأحمر/الأصفر، وتقرأ `exists_in_inventory` لتقرر هل تسمح بالشراء.
   */
  checkImei(imei) {
    const value = String(imei === null || imei === undefined ? '' : imei).trim();
    if (!value || value.length < 10) throw new ValidationError('check-imei', 'imei', 'رقم IMEI غير صالح');

    const result = {
      imei: value,
      exists_in_inventory: false,
      in_blacklist: false,
      inventory_device: null,
      blacklist_info: null,
      warnings: [],
    };

    // Security: original checks every branch (db.js:23694); on a non-HQ
    // device that reveals another branch's device — scope to own branch.
    // HQ oversight unchanged. Blacklist stays global (lost/stolen registry).
    let scopeSql = '';
    try {
      const me = Number(currentBranchId(this.conn)) || 1;
      const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(me);
      if (!(row && row.is_hq)) scopeSql = ` AND branch_id = ${me}`;
    } catch (_e) {}
    const device = this.conn.prepare(`
      SELECT id, type, model, storage, color, status, imei1, imei2, created_at
        FROM devices
       WHERE (imei1 = ? OR imei2 = ?) AND status != 'archived'${scopeSql}
       ORDER BY (status = 'in_stock') DESC, id DESC
    `).get(value, value);

    if (device) {
      const stillInShop = !OUT_OF_SHOP.includes(device.status);
      result.exists_in_inventory = stillInShop;
      result.inventory_device = device;
      result.warnings.push({
        type: 'duplicate',
        severity: stillInShop ? 'warning' : 'info',
        message: stillInShop
          ? '⚠️ هذا الـ IMEI موجود بالفعل في المخزون'
          : 'ℹ️ الـ IMEI ده اتسجّل قبل كده وخرج من المخزون — تقدر تكمّل الشراء',
        device: `${device.type} ${device.model} - ${STATUS_LABEL[device.status] || device.status}`,
      });
    }

    const blocked = this.conn.prepare(
      "SELECT * FROM device_blacklist WHERE imei = ? AND status = 'active'"
    ).get(value);

    if (blocked) {
      result.in_blacklist = true;
      result.blacklist_info = blocked;
      result.warnings.push({
        type: 'blacklist',
        severity: 'danger',
        message: '🚫 تحذير! هذا الجهاز في قائمة الأجهزة المفقودة/المسروقة',
        reason: blocked.reason,
        owner: blocked.owner_name,
        phone: blocked.owner_phone,
      });
    }

    return result;
  }

  /**
   * GET /blacklist — db.js:23725.
   * `?status=active` افتراضًا، `?status=all` للكل، و`?search=` على أربعة أعمدة.
   */
  list(url) {
    const status = (url && url.searchParams.get('status')) || 'active';
    const search = url && url.searchParams.get('search');

    let sql = 'SELECT * FROM device_blacklist WHERE 1=1';
    const params = [];
    if (status && status !== 'all') { sql += ' AND status = ?'; params.push(status); }
    if (search) {
      sql += ' AND (imei LIKE ? OR device_name LIKE ? OR owner_name LIKE ? OR owner_phone LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like, like, like);
    }
    sql += ' ORDER BY created_at DESC';

    const blacklist = this.conn.prepare(sql).all(...params);
    return { blacklist, count: blacklist.length };
  }

  /**
   * POST /blacklist — db.js:23754.
   * IMEI أقل من 10 أرقام ← 400. ونشط بنفس الـIMEI ← 409 (لا تكرار صامت).
   */
  add(payload = {}, actor = {}) {
    const p = payload || {};
    const imei = String(p.imei === null || p.imei === undefined ? '' : p.imei).trim();
    if (!imei || imei.length < 10) {
      throw new ValidationError('blacklist', 'imei', 'رقم IMEI مطلوب ويجب أن يكون صحيحاً');
    }

    return this._tx(() => {
      const existing = this.conn.prepare(
        "SELECT id FROM device_blacklist WHERE imei = ? AND status = 'active'"
      ).get(imei);
      if (existing) {
        throw new BackendError(CODES.CONFLICT, 'هذا الـ IMEI موجود بالفعل في البلاك ليست', { imei });
      }

      const info = this.conn.prepare(`
        INSERT INTO device_blacklist (imei, device_name, owner_name, owner_phone, reason, notes, reported_date, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        imei,
        p.device_name || null,
        p.owner_name || null,
        p.owner_phone || null,
        p.reason || BLACKLIST_REASONS[0],
        p.notes || null,
        p.reported_date || new Date().toISOString().split('T')[0],
        actor.username || 'system'
      );

      const id = Number(info.lastInsertRowid);
      this._audit('BLACKLIST_ADDED', { imei, device_name: p.device_name, owner_name: p.owner_name }, actor.userId);
      return { success: true, id };
    });
  }

  /** PUT /blacklist/:id — db.js:23792 · تحديث جزئي، والسجل غير الموجود 404. */
  update(id, payload = {}, actor = {}) {
    const rowId = Number(id);
    if (!Number.isInteger(rowId) || rowId <= 0) throw new ValidationError('blacklist', 'id', 'رقم السجل غير صحيح');
    const p = payload || {};

    return this._tx(() => {
      const row = this.conn.prepare('SELECT id FROM device_blacklist WHERE id = ?').get(rowId);
      if (!row) throw new NotFoundError('blacklist', `السجل #${rowId}`);

      const fields = ['device_name', 'owner_name', 'owner_phone', 'reason', 'notes', 'status'];
      const updates = [];
      const args = [];
      for (const key of fields) {
        if (p[key] === undefined) continue;
        updates.push(`${key} = ?`);
        args.push(p[key]);
      }

      if (updates.length > 0) {
        updates.push("updated_at = datetime('now', 'localtime')");
        args.push(rowId);
        this.conn.prepare(`UPDATE device_blacklist SET ${updates.join(', ')} WHERE id = ?`).run(...args);
        this._audit('BLACKLIST_UPDATED', { id: rowId, updates: p }, actor.userId);
      }

      return { success: true };
    });
  }

  /** DELETE /blacklist/:id — db.js:23821 · حذف حقيقي، وغير الموجود 404. */
  remove(id, actor = {}) {
    const rowId = Number(id);
    if (!Number.isInteger(rowId) || rowId <= 0) throw new ValidationError('blacklist', 'id', 'رقم السجل غير صحيح');

    return this._tx(() => {
      const entry = this.conn.prepare('SELECT imei, device_name FROM device_blacklist WHERE id = ?').get(rowId);
      if (!entry) throw new NotFoundError('blacklist', `السجل #${rowId}`);

      this.conn.prepare('DELETE FROM device_blacklist WHERE id = ?').run(rowId);
      this._audit('BLACKLIST_DELETED', { id: rowId, imei: entry.imei, device_name: entry.device_name }, actor.userId);
      return { success: true };
    });
  }

  // ══════════════════════════════════════════════════════════════
  // إعداد الباركود — db.js:35213 · 35223
  // ══════════════════════════════════════════════════════════════

  /**
   * GET /barcode-config — db.js:35213.
   * مصفوفة إعدادات الفرع الحالي مرتّبة بالنوع، و`[]` إن لم يوجد الجدول بعد
   * (سلوك الأصل: `catch → json([])` لا خطأ).
   */
  barcodeConfig(branchId = 1) {
    try {
      return this.conn.prepare(
        'SELECT * FROM barcode_config WHERE branch_id = ? ORDER BY type'
      ).all(Number(branchId) || 1);
    } catch (_e) {
      return [];
    }
  }

  /**
   * PUT /barcode-config/:type — db.js:35223.
   *
   * بوابتان: النوع من ثلاثة (`device` · `accessory` · `repair`)، ثم **مدير** —
   * `requireAdmin` عندهم (`middleware.js:835`) شرطٌ زائد على خريطة الصلاحيات،
   * لا بديل عنها. فمدير بلا `settings.write` يُرفض عند البوابة الأولى،
   * وغير المدير يُرفض هنا بـ403 «مخصصة للمديرين فقط».
   */
  updateBarcodeConfig(type, payload = {}, actor = {}) {
    const kind = String(type || '');
    if (!['device', 'accessory', 'repair'].includes(kind)) {
      throw new ValidationError('barcode-config', 'type', 'نوع غير صحيح');
    }
    if (String(actor.role || '') !== 'admin') {
      throw new BackendError(CODES.FORBIDDEN, 'هذه العملية مخصصة للمديرين فقط', { type: kind });
    }

    const p = payload || {};
    const branch = Number(actor.branchId) || 1;
    const nullable = (v) => (v === undefined ? null : v);

    return this._tx(() => {
      this.conn.prepare(`
        UPDATE barcode_config SET
          prefix = COALESCE(?, prefix),
          start_from = COALESCE(?, start_from),
          length = COALESCE(?, length),
          numeric_length = COALESCE(?, numeric_length),
          encoding = COALESCE(?, encoding),
          auto_generate = COALESCE(?, auto_generate),
          is_active = COALESCE(?, is_active),
          updated_at = datetime('now', 'localtime')
        WHERE branch_id = ? AND type = ?
      `).run(
        nullable(p.prefix),
        nullable(p.start_from),
        nullable(p.length),
        nullable(p.numeric_length),
        nullable(p.encoding),
        nullable(p.auto_generate),
        nullable(p.is_active),
        branch,
        kind
      );

      return { ok: true };
    });
  }
}

module.exports = { DeviceGuardBackend, STATUS_LABEL, OUT_OF_SHOP, BLACKLIST_REASONS };
