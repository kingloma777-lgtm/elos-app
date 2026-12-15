'use strict';

/**
 * المخزون — جدول واحد للأجهزة والإكسسوارات، بالبحث والفلترة.
 *
 * ما يفعله الأصل، وما نقلناه بالحرف:
 *
 *   الأجهزة      صف لكل **وحدة**، والحالة على الصف: in_stock | sold |
 *                reserved | returned | scrapped | archived     schema:35
 *                والقائمة تفلتر بالحالة لا بالكمية      db.js:4806-4812
 *                والبحث بالإيمي أو الموديل أو النوع      db.js:4790-4801
 *   الإكسسوارات  صف لكل **صنف**، والكمية عمود يتناقص  schema:317
 *   الناقص       إكسسوار: quantity <= 0 نافد،
 *                0 < quantity <= COALESCE(min_stock, 5) منخفض  db.js:1938-1939
 *   الأجهزة      لا عمود min_stock لها؛ عتبتها إعداد شركة لكل SKU
 *                (deviceMinStock) و0/غائب = بلا حد          db.js:1977-1982
 *
 * لذلك لا نعطي الجهاز حدًّا أدنى: الجهاز وحدة واحدة، وحالته تقول كل شيء.
 * ولا نعطي الإكسسوار حالة «مباع»: صنفه يبقى على الرف بكمية أقل.
 *
 * الحالتان تصلان نصًّا جاهزًا إلى الشاشة (`stockLabel`)، والقرار هنا.
 */

const { BackendError } = require('./errors');
const { moneyDp } = require('./money');

/** الحالات التي تقبلها شاشتهم — قائمة مغلقة، وما ليس فيها يُرفض */
const DEVICE_STATUSES = ['in_stock', 'sold', 'reserved', 'returned', 'scrapped', 'archived'];
const KINDS = ['all', 'device', 'accessory'];

const DEVICE_STATUS_LABELS = {
  in_stock: 'في المخزون',
  sold: 'مباع',
  reserved: 'محجوز',
  returned: 'مرتجع',
  scrapped: 'تالف',
  archived: 'مؤرشف',
};

const CONDITION_LABELS = {
  new: 'جديد',
  like_new: 'كالجديد',
  used: 'مستعمل',
  faulty: 'معيب',
};

class InventoryBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new BackendError('E_NO_DATABASE', 'قاعدة البيانات مطلوبة لشريحة المخزون');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _moneyDp() { return moneyDp(this.conn); }

  /**
   * حالة المخزون لصنف إكسسوار — بنفس قاعدة الأصل:
   * `quantity <= 0` نافد، وإلا `quantity <= COALESCE(min_stock, 5)` منخفض.
   * الافتراضي 5 ليس اختيارنا: هو عمود المخطط (schema:318) وشرطهم (db.js:1939).
   */
  _accessoryStock(row) {
    const qty = Number(row.quantity) || 0;
    const min = row.min_stock === null || row.min_stock === undefined ? 5 : Number(row.min_stock);
    if (qty <= 0) return 'out';
    if (qty <= min) return 'low';
    return 'in';
  }

  /**
   * الجدول الموحّد.
   *
   * @param {object} p
   * @param {'all'|'device'|'accessory'} [p.kind]  الفلتر
   * @param {string} [p.q]  بحث: اسم/موديل/إيمي/نوع للجهاز، اسم/باركود للصنف
   * @param {boolean} [p.inStockOnly]  للبيع: المتاح فقط
   */
  list({ kind = 'all', q = '', inStockOnly = false } = {}) {
    const k = String(kind || 'all');
    if (!KINDS.includes(k)) {
      throw new BackendError('E_INVENTORY_BAD_KIND', `«kind» يجب أن يكون أحد: ${KINDS.join(' · ')}`, { kind: k });
    }

    const needle = String(q === null || q === undefined ? '' : q).trim().toLowerCase();
    const dp = this._moneyDp();
    const rows = [];

    if (k === 'all' || k === 'device') {
      const devices = this.conn.prepare(
        `SELECT id, type, model, storage, color, condition, imei1, imei2,
                purchase_cost, expected_price, sale_price, status, created_at
           FROM devices ORDER BY id DESC`
      ).all();

      for (const d of devices) {
        if (inStockOnly && d.status !== 'in_stock') continue;
        const label = [d.type, d.model, d.storage, d.color].filter(Boolean).join(' - ');
        const haystack = [d.type, d.model, d.storage, d.color, d.imei1, d.imei2]
          .filter(Boolean).join(' ').toLowerCase();
        if (needle && !haystack.includes(needle)) continue;

        rows.push({
          kind: 'device',
          id: Number(d.id),
          label,
          detail: CONDITION_LABELS[d.condition] || d.condition,
          imei1: d.imei1 || null,
          price: Number(d.sale_price) > 0 ? Number(d.sale_price) : Number(d.expected_price),
          quantity: d.status === 'in_stock' ? 1 : 0,
          deviceStatus: d.status,
          stock: d.status === 'in_stock' ? 'in' : 'out',
          stockLabel: DEVICE_STATUS_LABELS[d.status] || d.status,
          createdAt: d.created_at,
        });
      }
    }

    if (k === 'all' || k === 'accessory') {
      const items = this.conn.prepare(
        `SELECT id, name, category, barcode, quantity, min_stock, sale_price, sell_price, created_at
           FROM accessories ORDER BY id DESC`
      ).all();

      for (const a of items) {
        const qty = Number(a.quantity) || 0;
        if (inStockOnly && qty <= 0) continue;
        const haystack = [a.name, a.category, a.barcode].filter(Boolean).join(' ').toLowerCase();
        if (needle && !haystack.includes(needle)) continue;

        const stock = this._accessoryStock(a);
        rows.push({
          kind: 'accessory',
          id: Number(a.id),
          label: a.name,
          detail: a.category || '—',
          imei1: a.barcode || null,
          price: Number(a.sale_price) > 0 ? Number(a.sale_price) : Number(a.sell_price),
          quantity: qty,
          deviceStatus: null,
          stock,
          stockLabel: stock === 'out' ? 'نافد' : stock === 'low' ? 'تحت الحد' : 'متاح',
          createdAt: a.created_at,
        });
      }
    }

    return { kind: k, q: String(q || ''), rows, dp };
  }
}

module.exports = { InventoryBackend, DEVICE_STATUSES, DEVICE_STATUS_LABELS, KINDS };
