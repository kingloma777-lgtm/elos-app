'use strict';

/**
 * 📊 تقارير التشغيل — منقول من `D:\elos-full\db.js`:
 *   · `GET reports-pricing-margin`  db.js:7242 (+ `db/stats.js` EXPR/statsSelect/finalize)
 *   · `GET item-purchases-stats`    db.js:6726
 *
 * ═══ لماذا شظايا `stats.js` هنا ═══
 * التقريران (وباقي الصفحات) بيقروا نفس تعريف «البيعة الصافية»:
 *   status='returned' ⇒ صفر · وإلا 1 − returned_quantity/quantity.
 *   الإيراد: أجهزة = sell_price − discount + extra_fees − vat_amount؛
 *            إكسسوار/قطعة = total_price − vat_amount (الرسوم داخلة في total_price).
 *   التكلفة: لقطة وقت البيع أولًا ثم التكلفة الحالية.
 * لو حسبت كل شاشة بنفسها اختلفت الأرقام — فالشظية واحدة هنا حرفيًا.
 */

const { BackendError, CODES } = require('./errors');
const { moneyDp, roundMoney } = require('./money');
const { currentBranchId } = require('./settings');
const { dateRangeSargable } = require('./date-range');
const { isoDate } = require('./purchases');

/** `partialNet` — db/stats.js:39. */
function partialNet(alias, qtyCol, returnedCol) {
  return `CASE WHEN ${alias}.status = 'returned' THEN 0.0
               ELSE 1.0 - MIN(1.0, COALESCE(${alias}.${returnedCol}, 0) * 1.0
                          / MAX(ABS(COALESCE(${alias}.${qtyCol}, 0)), 1)) END`;
}

/** `EXPR` — db/stats.js:45 (الأنواع الثلاثة التي يحتاجها تقرير الهامش). */
const EXPR = {
  devices: {
    net: "CASE WHEN s.status = 'returned' THEN 0.0 ELSE 1.0 END",
    revenue: '(COALESCE(s.sell_price, 0) - COALESCE(s.discount, 0) + COALESCE(s.extra_fees, 0) - COALESCE(s.vat_amount, 0))',
    cost: 'COALESCE(s.cost_at_sale, d.purchase_cost, 0)',
    qty: '1.0',
    fee: 'COALESCE(s.return_fee, 0)',
  },
  accessories: {
    net: partialNet('am', 'quantity', 'returned_quantity'),
    revenue: '(ABS(COALESCE(am.total_price, 0)) - COALESCE(am.vat_amount, 0))',
    cost: '(COALESCE(am.cost_at_sale, a.purchase_price, 0) * ABS(COALESCE(am.quantity, 0)))',
    qty: 'ABS(COALESCE(am.quantity, 0))',
    fee: 'COALESCE(am.return_fee, 0)',
  },
  repair_parts_pos: {
    net: partialNet('rps', 'quantity', 'returned_quantity'),
    revenue: '(COALESCE(rps.total_price, 0) - COALESCE(rps.vat_amount, 0))',
    cost: '(COALESCE(rps.cost_price, rp.unit_cost, 0) * ABS(COALESCE(rps.quantity, 0)))',
    qty: 'ABS(COALESCE(rps.quantity, 0))',
    fee: 'COALESCE(rps.return_fee, 0)',
  },
};

/** `statsSelect(kind)` — db/stats.js:117. */
function statsSelect(kind) {
  const e = EXPR[kind];
  if (!e) throw new Error('[STATS] نوع غير معروف: ' + kind);
  return `
    COUNT(CASE WHEN ${e.net} > 0 THEN 1 END)                  AS count,
    COALESCE(SUM((${e.net}) * (${e.qty})), 0)                 AS qty,
    COALESCE(SUM((${e.net}) * (${e.revenue}) + (${e.fee || '0'})), 0) AS revenue,
    COALESCE(SUM(${e.fee || '0'}), 0)                         AS return_fees,
    COALESCE(SUM((${e.net}) * (${e.cost})), 0)                AS cost,
    COUNT(CASE WHEN (${e.net}) < 1 THEN 1 END)                AS returned_count,
    COALESCE(SUM((1.0 - (${e.net})) * (${e.revenue})), 0)     AS returned_value`;
}

class ReportsOpsBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشريحة التقارير');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
  }

  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    return this._own(alias);
  }

  _fail(message, status = 400) {
    const code = status === 404 ? CODES.NOT_FOUND
      : status === 409 ? CODES.CONFLICT
        : status === 403 ? CODES.FORBIDDEN
          : status === 401 ? CODES.UNAUTHORIZED
            : CODES.INVALID_INPUT;
    return new BackendError(code, String(message));
  }

  /** `finalize(row)` — db/stats.js:142 (بمنازل عملة القاعدة). */
  _finalize(row, dp) {
    const r2 = (v) => roundMoney(Number(v) || 0, dp);
    const revenue = r2(row && row.revenue);
    const cost = r2(row && row.cost);
    const count = Number((row && row.count) || 0);
    return {
      count,
      qty: r2(row && row.qty),
      revenue,
      cost,
      profit: r2(revenue - cost),
      avg: count ? r2(revenue / count) : 0,
      returned_count: Number((row && row.returned_count) || 0),
      returned_value: r2(row && row.returned_value),
      return_fees: r2(row && row.return_fees),
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /reports-pricing-margin — db.js:7242
  // ══════════════════════════════════════════════════════════════════
  _validDate(v) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) return false;
    const [y, m, d] = String(v).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  pricingMargin(url) {
    const db = this.conn;
    const dp = this._dp();
    const q = Object.fromEntries(url.searchParams.entries());
    // Original behaviour (parity contract): malformed/missing dates fall
    // back to all-time defaults, echoed in from/to; a well-formed but
    // impossible calendar date (2026-02-30) is a hard 400 (Audit-D).
    for (const v of [q.from, q.to]) {
      if (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !this._validDate(v)) {
        throw this._fail('نطاق التاريخ غير صحيح', 400);
      }
    }
    const from = this._validDate(q.from) ? q.from : '1970-01-01';
    const to = this._validDate(q.to) ? q.to : '2999-12-31';
    const params = { from, to };

    const empty = () => ({ revenue: 0, cost: 0, profit: 0, count: 0 });
    const shape = () => ({ retail: empty(), wholesale: empty() });
    const out = { from, to, byType: { devices: shape(), accessories: shape(), repair_parts: shape() } };

    const fill = (target, rows) => {
      for (const r of rows) {
        const bucket = (r.is_wholesale === 1) ? target.wholesale : target.retail;
        const f = this._finalize(r, dp);
        bucket.revenue = f.revenue;
        bucket.cost = f.cost;
        bucket.profit = f.profit;
        bucket.count = f.count;
      }
    };

    try {
      fill(out.byType.devices, db.prepare(`
        SELECT COALESCE(s.is_wholesale,0) is_wholesale, ${statsSelect('devices')}
        FROM sales s LEFT JOIN devices d ON d.id = s.device_id
        WHERE ${this._scope('s', url)} AND ${dateRangeSargable('s.created_at', '@from', '@to')}
        GROUP BY COALESCE(s.is_wholesale,0)
      `).all(params));

      fill(out.byType.accessories, db.prepare(`
        SELECT COALESCE(am.is_wholesale,0) is_wholesale, ${statsSelect('accessories')}
        FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id
        WHERE ${this._scope('am', url)} AND am.type='sale' AND ${dateRangeSargable('am.created_at', '@from', '@to')}
        GROUP BY COALESCE(am.is_wholesale,0)
      `).all(params));

      fill(out.byType.repair_parts, db.prepare(`
        SELECT COALESCE(rps.is_wholesale,0) is_wholesale, ${statsSelect('repair_parts_pos')}
        FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id
        WHERE ${this._scope('rps', url)} AND ${dateRangeSargable('rps.created_at', '@from', '@to')}
        GROUP BY COALESCE(rps.is_wholesale,0)
      `).all(params));
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new Error('تعذّر حساب تقرير الهامش: ' + e.message);
    }

    // الإجماليات
    const sum = (mode) => {
      const t = empty();
      for (const k of ['devices', 'accessories', 'repair_parts']) {
        t.revenue += out.byType[k][mode].revenue;
        t.cost += out.byType[k][mode].cost;
        t.count += out.byType[k][mode].count;
      }
      t.profit = t.revenue - t.cost;
      return t;
    };
    out.totals = { retail: sum('retail'), wholesale: sum('wholesale') };
    return out;
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /item-purchases-stats — db.js:6726
  // ══════════════════════════════════════════════════════════════════
  itemPurchasesStats(url) {
    const db = this.conn;
    const dp = this._dp();
    try {
      const q = Object.fromEntries(url.searchParams.entries());
      // Original: a known-but-unsupported type (devices) falls back to
      // accessories; a bogus type and impossible calendar dates 400.
      if (q.type && !['accessories', 'repair_parts', 'devices'].includes(q.type)) {
        throw this._fail('نوع التقرير غير صحيح', 400);
      }
      for (const v of [q.from, q.to]) {
        if (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !this._validDate(v)) {
          throw this._fail('نطاق التاريخ غير صحيح', 400);
        }
      }
      const kind = q.type === 'repair_parts' ? 'repair_parts' : 'accessories';
      const from = isoDate(q.from, '1970-01-01');
      const to = isoDate(q.to, '2999-12-31');
      const supplierId = q.supplier_id ? Number(q.supplier_id) : null;
      if (supplierId !== null && (!Number.isInteger(supplierId) || supplierId <= 0)) {
        throw this._fail('معرّف المورد غير صحيح', 400);
      }
      const monthPrefix = new Date().toISOString().slice(0, 7);
      // ⚠️ node:sqlite يرفض المعاملات المسمّاة الزائدة عن مكانات الاستعلام — لكل
      //    استعلام كائن معاملاته: `month` للاستعلامات التي تذكره فقط، و`sup` عند وجود مورد.
      const pBase = supplierId ? { from, to, sup: supplierId } : { from, to };
      const pMonth = Object.assign({}, pBase, { month: monthPrefix + '%' });

      const supFilter = supplierId ? ' AND m.supplier_id = @sup' : '';
      const invSupFilter = supplierId ? ' AND i.supplier_id = @sup' : '';

      // ── التوريد السريع ──
      const quickSql = kind === 'accessories'
        ? `SELECT COUNT(*) cnt,
                  COALESCE(SUM(COALESCE(m.total_price, m.unit_price * ABS(m.quantity), 0)), 0) cost,
                  COALESCE(SUM(CASE WHEN m.created_at LIKE @month
                               THEN COALESCE(m.total_price, m.unit_price * ABS(m.quantity), 0) ELSE 0 END), 0) month_cost
             FROM accessory_movements m
            WHERE ${this._scope('m', url)} AND m.type = 'purchase' AND COALESCE(m.reference_type,'') != 'invoice'
              AND ${dateRangeSargable('m.created_at', '@from', '@to')}${supFilter}`
        : `SELECT COUNT(*) cnt,
                  COALESCE(SUM(ABS(COALESCE(m.qty,0)) * COALESCE(m.unit_cost,0)), 0) cost,
                  COALESCE(SUM(CASE WHEN m.created_at LIKE @month
                               THEN ABS(COALESCE(m.qty,0)) * COALESCE(m.unit_cost,0) ELSE 0 END), 0) month_cost
             FROM repair_parts_movements m
            WHERE ${this._scope('m', url)} AND m.type = 'in' AND COALESCE(m.reference_type,'') != 'invoice'
              AND COALESCE(m.note,'') NOT LIKE 'فاتورة توريد%'
              AND date(m.created_at) BETWEEN @from AND @to${supFilter}`;
      const quick = db.prepare(quickSql).get(pMonth);

      // ── الفواتير — النوع من أصنافها لا من عمود عليها ──
      const invKindFilter = kind === 'accessories'
        ? ` AND EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.invoice_id = i.id AND pii.accessory_id IS NOT NULL)
            AND NOT EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.invoice_id = i.id AND pii.part_id IS NOT NULL)`
        : ' AND EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.invoice_id = i.id AND pii.part_id IS NOT NULL)';

      const inv = db.prepare(`
        SELECT COUNT(*) cnt,
               COALESCE(SUM(COALESCE(i.total_amount,0)), 0) cost,
               COALESCE(SUM(CASE WHEN COALESCE(i.invoice_date, i.created_at) LIKE @month
                            THEN COALESCE(i.total_amount,0) ELSE 0 END), 0) month_cost
          FROM purchase_invoices i
         WHERE ${this._scope('i', url)} AND COALESCE(i.status,'') NOT IN ('cancelled','returned')${invKindFilter}
           AND date(COALESCE(i.invoice_date, i.created_at)) BETWEEN @from AND @to${invSupFilter}
      `).get(pMonth);

      // ── المرتجعات (قيمة المرتجع للمورد) ──
      const retSql = kind === 'accessories'
        ? `SELECT COUNT(*) cnt, COALESCE(SUM(ABS(COALESCE(m.total_price, m.unit_price * ABS(m.quantity), 0))), 0) val
             FROM accessory_movements m
            WHERE ${this._scope('m', url)} AND m.type = 'return'
              AND COALESCE(m.reference_type,'') IN ('purchase_return','invoice_return','quick_return')
              AND ${dateRangeSargable('m.created_at', '@from', '@to')}`
        : `SELECT COUNT(*) cnt, COALESCE(SUM(ABS(COALESCE(m.qty,0) * COALESCE(m.unit_cost,0))), 0) val
             FROM repair_parts_movements m
            WHERE ${this._scope('m', url)} AND m.type = 'out' AND m.qty < 0
              AND COALESCE(m.reference_type,'') IN ('invoice_return','quick_return')
              AND date(m.created_at) BETWEEN @from AND @to`;
      const ret = db.prepare(retSql).get({ from, to }); // الاستعلام لا يذكر @sup

      // ── التفكيك بالمورد ──
      const bySupplier = {};
      const bump = (name, isInvoice, cost) => {
        const key = (name && String(name).trim()) || 'بدون مورد';
        bySupplier[key] = bySupplier[key] || { count: 0, invoices: 0, cost: 0 };
        bySupplier[key].count++;
        if (isInvoice) bySupplier[key].invoices++;
        bySupplier[key].cost += Number(cost) || 0;
      };

      const quickBySupSql = kind === 'accessories'
        ? `SELECT s.name AS sup_name, COALESCE(m.total_price, m.unit_price * ABS(m.quantity), 0) AS c
             FROM accessory_movements m LEFT JOIN suppliers s ON s.id = m.supplier_id
            WHERE ${this._scope('m', url)} AND m.type = 'purchase' AND COALESCE(m.reference_type,'') != 'invoice'
              AND ${dateRangeSargable('m.created_at', '@from', '@to')}${supFilter}`
        : `SELECT s.name AS sup_name, ABS(COALESCE(m.qty,0)) * COALESCE(m.unit_cost,0) AS c
             FROM repair_parts_movements m LEFT JOIN suppliers s ON s.id = m.supplier_id
            WHERE ${this._scope('m', url)} AND m.type = 'in' AND COALESCE(m.reference_type,'') != 'invoice'
              AND COALESCE(m.note,'') NOT LIKE 'فاتورة توريد%'
              AND date(m.created_at) BETWEEN @from AND @to${supFilter}`;
      db.prepare(quickBySupSql).all(pBase).forEach((r) => bump(r.sup_name, false, r.c));

      db.prepare(`
        SELECT s.name AS sup_name, COALESCE(i.total_amount,0) AS c
          FROM purchase_invoices i LEFT JOIN suppliers s ON s.id = i.supplier_id
         WHERE ${this._scope('i', url)} AND COALESCE(i.status,'') NOT IN ('cancelled','returned')${invKindFilter}
           AND date(COALESCE(i.invoice_date, i.created_at)) BETWEEN @from AND @to${invSupFilter}
      `).all(pBase).forEach((r) => bump(r.sup_name, true, r.c));

      const r2 = (v) => roundMoney((Number(v) || 0), dp);
      return {
        type: kind,
        from, to,
        count: (quick.cnt || 0) + (inv.cnt || 0),
        quick_count: quick.cnt || 0,
        invoices_count: inv.cnt || 0,
        cost: r2((quick.cost || 0) + (inv.cost || 0)),
        month_cost: r2((quick.month_cost || 0) + (inv.month_cost || 0)),
        returns_count: ret.cnt || 0,
        returns_value: r2(ret.val || 0),
        by_supplier: Object.entries(bySupplier)
          .map(([name, v]) => ({ name, count: v.count, invoices: v.invoices, cost: r2(v.cost) }))
          .sort((a, b) => b.cost - a.cost),
      };
    } catch (e) {
      if (e instanceof BackendError) throw e;
      console.error('[ITEM-PURCHASES-STATS]', e);
      throw new Error('تعذّر حساب تلخيص التوريدات: ' + e.message);
    }
  }
}

module.exports = { ReportsOpsBackend, statsSelect, EXPR, partialNet };
