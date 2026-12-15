'use strict';

/**
 * قراءات أصناف الأجهزة — منقول من `elos-full/db.js`:
 *   4917 GET  inventory-groups        (صنف لكل سطر: العدد والـIMEI وأحدث سعر)
 *   4963 GET  inventory-min-stock     (العتبات + حالة كل صنف)
 *   4966 POST inventory-min-stock     (`{ sku_key, min_qty }` — 0 يشيل الحد)
 *   4979 GET  inventory-group-units   (أجهزة الصنف بالأقدم دخولًا — FIFO)
 *   5001 GET  inventory-skus-of       (أصناف أجهزة محددة — طباعة ملصق)
 *   5007 GET  inventory-sku-by-code   (مسح ملصق الصنف)
 *
 * وكلها تعتمد على دالة `elos_sku_key` المسجّلة في SQLite (`device-sku.js`)،
 * فالمفتاح يُحسب في القاعدة نفسها — لا نسخة ثانية في JavaScript تختلف عنها.
 */

const { ValidationError, BackendError, CODES } = require('./errors');
const { roundMoney, moneyDp } = require('./money');
const { readSetting, writeSetting } = require('./settings');
const { registerSqlFunctions, ensureSku, materializeSkus, isSkuCode } = require('./device-sku');

const SKU_EXPR = 'elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition)';
const DEVICE_STATUSES = ['in_stock', 'sold', 'reserved', 'returned', 'scrapped', 'archived'];

class InventorySkuBackend {
  constructor({ db, views } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة أصناف المخزون');
    this.app = db;
    this.views = views || null;
    // التسجيل مرة واحدة لكل اتصال — وكل استعلام في هذا الملف يستدعيها.
    registerSqlFunctions(this.conn);
  }

  get conn() { return this.app.db; }

  /** نطاق الفرع: نفس دالة العرض عندهم (`branchScope`)، لا نسخة ثانية. */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const me = Number(this.conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get()?.branch_id) || 1;
    return `${alias ? `${alias}.` : ''}branch_id = ${me}`;
  }

  /**
   * شرط الأجهزة المشترك — db.js:4890.
   * الحالة الافتراضية `in_stock`، وغير المسموح يُستبدل بها لا يُمرَّر خامًا.
   */
  _where(query, args, url) {
    let w = ` AND ${this._scope('d', url)}`;
    const st = DEVICE_STATUSES.includes(String(query.status || '')) ? String(query.status) : 'in_stock';
    w += ' AND d.status = ?';
    args.push(st);
    const rawWh = query.warehouse_id;
    if (rawWh !== undefined && rawWh !== null && rawWh !== '') {
      const wid = parseInt(rawWh, 10);
      if (!Number.isNaN(wid)) {
        w += ' AND d.warehouse_id = ?';
        args.push(wid);
      } else if (rawWh === 'null' || rawWh === 'NULL') {
        // «المخزن الرئيسي» = مخازن النوع نفسه في الفرع + الصفوف بلا مخزن
        w += ` AND (d.warehouse_id IS NULL OR d.warehouse_id IN (
          SELECT id FROM warehouses
          WHERE type = 'devices' AND COALESCE(is_storage_only, 0) = 0
            AND COALESCE(is_active, 1) = 1 AND ${this._scope('', url)}
        ))`;
      }
    }
    return w;
  }

  _branch() {
    const row = this.conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return row && row.branch_id ? Number(row.branch_id) : 1;
  }

  _isHq() {
    try {
      const row = this.conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(this._branch());
      return Boolean(row && row.is_hq);
    } catch (_e) { return false; }
  }

  /** سجل الصنف بالكود، مع بناء السجلات عند أول مسح (الكود مشتق فيخرج نفسه). */
  _byCode(code) {
    const find = () => this.conn.prepare('SELECT * FROM device_skus WHERE code = ?').get(code);
    let rec = find();
    if (!rec) { materializeSkus(this.conn); rec = find(); }
    return rec;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /inventory-groups — db.js:4917
  // ══════════════════════════════════════════════════════════════════
  groups(query = {}, url = null) {
    const args = [];
    const where = this._where(query, args, url);
    const rows = this.conn.prepare(`
      SELECT ${SKU_EXPR} AS sku_key,
             COUNT(*) AS count,
             SUM(CASE WHEN TRIM(COALESCE(d.imei1, '')) <> '' THEN 1 ELSE 0 END) AS imei_count,
             MIN(d.purchase_cost) AS min_cost,
             MAX(d.purchase_cost) AS max_cost,
             SUM(COALESCE(d.purchase_cost, 0)) AS total_cost,
             MIN(d.created_at) AS oldest_at,
             MAX(d.id) AS latest_id
      FROM devices d
      WHERE 1=1 ${where}
      GROUP BY sku_key
    `).all(...args);

    // أحدث جهاز في كل صنف = السعر المعروض (قرار: أحدث سعر مسجّل) + عينة الاسم
    const latest = new Map();
    const ids = rows.map((r) => r.latest_id);
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      this.conn.prepare(
        `SELECT id, type, model, storage, ram, condition, expected_price, wholesale_price
           FROM devices WHERE id IN (${chunk.map(() => '?').join(',')})`
      ).all(...chunk).forEach((d) => latest.set(d.id, d));
    }

    // أصناف جديدة بلا سجل → تُبنى مرة بالكتابة الأكثر تكرارًا
    const hasRec = this.conn.prepare('SELECT 1 FROM device_skus WHERE sku_key = ?');
    if (rows.some((r) => !hasRec.get(r.sku_key))) materializeSkus(this.conn);

    const dp = moneyDp(this.conn);
    return rows.map((r) => {
      const d = latest.get(r.latest_id) || {};
      const rec = ensureSku(this.conn, r.sku_key, d);
      return {
        sku_key: r.sku_key,
        code: rec.code,
        type: rec.type,
        model: rec.model,
        storage: rec.storage,
        ram: rec.ram,
        condition: rec.condition,
        count: r.count,
        imei_count: r.imei_count || 0,
        price: Number(d.expected_price) || 0,
        wholesale_price: Number(d.wholesale_price) || 0,
        min_cost: r.min_cost,
        max_cost: r.max_cost,
        total_cost: roundMoney(r.total_cost || 0, dp),
        oldest_at: r.oldest_at,
      };
    }).sort((a, b) => b.count - a.count || String(a.model).localeCompare(String(b.model)));
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /inventory-group-units — db.js:4979
  // ══════════════════════════════════════════════════════════════════
  groupUnits(query = {}, url = null) {
    let key = String(query.sku_key || '');
    if (!key && query.code) {
      const rec = this._byCode(String(query.code).trim());
      if (!rec) throw new BackendError(CODES.NOT_FOUND, 'كود الصنف مش موجود', { route: 'inventory-group-units' });
      key = rec.sku_key;
      // أمنيًا (PARTIAL): غير الرئيسي لا يؤكَّد له وجود صنف فرع آخر بالكود.
      if (!this._isHq()) {
        const own = this.conn.prepare(
          `SELECT 1 FROM devices d WHERE ${SKU_EXPR} = ? AND d.branch_id = ? LIMIT 1`
        ).get(key, this._branch());
        if (!own) throw new BackendError(CODES.NOT_FOUND, 'كود الصنف مش موجود', { route: 'inventory-group-units' });
      }
    }
    if (!key) throw new ValidationError('inventory-group-units', 'sku_key', 'الصنف مطلوب');

    const args = [key];
    const where = this._where(query, args, url);
    const units = this.conn.prepare(`
      SELECT d.id, d.type, d.model, d.storage, d.ram, d.color, d.condition, d.imei1, d.imei2,
             d.short_code, d.purchase_cost, d.expected_price, d.wholesale_price,
             d.battery_health, d.battery_cycles, d.has_box, d.warehouse_id, d.branch_id, d.created_at
      FROM devices d
      WHERE ${SKU_EXPR} = ? ${where}
      ORDER BY d.created_at ASC, d.id ASC
    `).all(...args);
    return { sku_key: key, units };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /inventory-skus-of?ids=1,2,3 — db.js:5001
  // ══════════════════════════════════════════════════════════════════
  skusOf(rawIds) {
    const ids = String(rawIds || '').split(',')
      .map((x) => parseInt(x, 10)).filter((x) => x > 0).slice(0, 5000);
    const out = new Map();
    if (!ids.length) return [];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      // أمنيًا (PARTIAL): غير الرئيسي لا يرى أصناف/أسعار أجهزة فرع آخر
      // حتى لو عرف معرّفاتها؛ الرئيسي كما الأصل.
      const branchCond = this._isHq() ? '' : ` AND branch_id = ${this._branch()}`;
      this.conn.prepare(`
        SELECT id, type, model, storage, ram, condition, expected_price,
               elos_sku_key(type, model, storage, ram, condition) AS k
        FROM devices WHERE id IN (${chunk.map(() => '?').join(',')})${branchCond}
      `).all(...chunk).forEach((d) => {
        const g = out.get(d.k) || { sample: d, count: 0, price: 0, last: 0 };
        g.count++;
        if (d.id > g.last) { g.last = d.id; g.price = Number(d.expected_price) || 0; }
        out.set(d.k, g);
      });
    }
    const has = this.conn.prepare('SELECT 1 FROM device_skus WHERE sku_key = ?');
    if ([...out.keys()].some((k) => !has.get(k))) materializeSkus(this.conn);
    return [...out.entries()].map(([k, g]) => {
      const rec = ensureSku(this.conn, k, g.sample);
      return {
        sku_key: k,
        code: rec.code,
        type: rec.type,
        model: rec.model,
        storage: rec.storage,
        ram: rec.ram,
        condition: rec.condition,
        count: g.count,
        price: g.price,
      };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /inventory-sku-by-code?code= — db.js:5007
  // ══════════════════════════════════════════════════════════════════
  skuByCode(rawCode) {
    const code = String(rawCode || '').trim();
    if (!isSkuCode(code)) throw new ValidationError('inventory-sku-by-code', 'code', 'كود صنف غير صحيح');
    const rec = this._byCode(code);
    if (!rec) throw new BackendError(CODES.NOT_FOUND, 'كود الصنف مش موجود', { route: 'inventory-sku-by-code' });
    return rec;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET|POST /inventory-min-stock — db.js:4963 · 4966
  // ══════════════════════════════════════════════════════════════════
  minStockMap() {
    try {
      const m = JSON.parse(readSetting('deviceMinStock', this.conn) || '{}');
      if (!m || typeof m !== 'object' || Array.isArray(m)) return {};
      const out = {};
      for (const [k, v] of Object.entries(m)) {
        const n = parseInt(v, 10);
        if (k && n > 0) out[k] = n;
      }
      return out;
    } catch (_e) { return {}; }
  }

  minStockStatus(url = null) {
    const map = this.minStockMap();
    const keys = Object.keys(map);
    const res = { out_count: 0, low_count: 0, items: [] };
    if (!keys.length) return res;
    try {
      const counts = new Map(this.conn.prepare(`
        SELECT elos_sku_key(type, model, storage, ram, condition) AS k, COUNT(*) AS n
        FROM devices WHERE ${this._scope('', url)} AND status = 'in_stock'
        GROUP BY k
      `).all().map((r) => [r.k, r.n]));
      const meta = this.conn.prepare('SELECT code, type, model, storage, ram, condition FROM device_skus WHERE sku_key = ?');
      for (const k of keys) {
        const rec = meta.get(k) || {};
        const count = counts.get(k) || 0;
        const min = map[k];
        const name = [rec.type, rec.model, rec.storage, rec.ram].filter(Boolean).join(' ')
          || k.split('|').filter(Boolean).join(' ');
        res.items.push({
          sku_key: k,
          code: rec.code || null,
          name,
          count,
          min,
          state: count <= 0 ? 'out' : count <= min ? 'low' : 'ok',
        });
      }
      res.out_count = res.items.filter((i) => i.state === 'out').length;
      res.low_count = res.items.filter((i) => i.state === 'low').length;
      return res;
    } catch (_e) {
      // قاعدة قديمة بلا `device_skus` — الحدود محفوظة والحالة تُحسب لاحقًا
      return res;
    }
  }

  minStockGet(url = null) {
    return { map: this.minStockMap(), status: this.minStockStatus(url) };
  }

  minStockSet(payload = {}, url = null, actor = {}) {
    const p = payload || {};
    const key = String(p.sku_key || '').trim();
    if (!key || key.length > 300) throw new ValidationError('inventory-min-stock', 'sku_key', 'الصنف مطلوب');
    const n = parseInt(p.min_qty, 10);
    if (!Number.isFinite(n) || n < 0 || n > 100000) {
      throw new ValidationError('inventory-min-stock', 'min_qty', 'الحد الأدنى لازم يكون رقم من 0 لـ 100000');
    }
    const map = this.minStockMap();
    if (n > 0) map[key] = n; else delete map[key];
    writeSetting(this.conn, 'deviceMinStock', JSON.stringify(map), 'inventory', 'الحد الأدنى لأصناف الأجهزة');
    this._audit('DEVICE_MIN_STOCK_SET', { sku_key: key, min_qty: n }, actor.userId);
    return { success: true, map, status: this.minStockStatus(url) };
  }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }
}

module.exports = { InventorySkuBackend, SKU_EXPR, DEVICE_STATUSES };
