'use strict';

/**
 * 📊 سجل الصنف والفواتير المجمّعة — منقول من `D:\elos-full\db.js`:
 *   · `GET item-ledger`  db.js:6861
 *   · `GET invoices`     db.js:7949
 *
 * ═══ ما تحرسه هذه الشريحة ═══
 *   • `item-ledger`: أربع تركيبات (أجهزة/إكسسوارات/قطع غيار × مبيعات/مشتريات):
 *       - الأجهزة تُجمَّع بمفتاح الموديل `نوع|موديل|سعة` (كل جهاز IMEI فريد).
 *       - الإكسسوارات والقطع تُجمَّع بمعرّف الصنف.
 *       - المبيعات: `status='returned'` صفر، وإلا × (1 − returned_quantity/الكمية)
 *         (نفس `NET` في الأصل)، والإيراد يضم رسوم المرتجع (`return_fees`).
 *       - المشتريات: الآجل المتبقي يُوزَّع من الفاتورة على السطر بنسبة قيمته
 *         (لا يُطرح `paid_amount` بتاع الحركة مباشرةً)، وقطع الغيار آجلها `null`
 *         لا صفر.
 *       - صلاحية القراءة تتبع **نوع الصنف** لا اسم المسار: أجهزة←devices،
 *         إكسسوارات←accessories، قطع←repairs (فحص إضافي فوق بوابة المسار).
 *       - التركيبة غير المبنية تردّ 501 صريحًا لا أصفارًا.
 *   • `invoices`: اتحاد ثلاثة مصادر (مبيعات أجهزة · حركات إكسسوار sale · مبيعات
 *     قطع الغيار) مجمّعة برقم الفاتورة، بفلاتر from/to/search، وحدّ 200 بلا
 *     بحث و500 معه — نفس ترتيب الأصل.
 */

const { BackendError, CODES } = require('./errors');
const { moneyDp, roundMoney } = require('./money');
const { sanitizeEnum } = require('./text');
const { dateRangeSargable } = require('./date-range');
const authz = require('../main/authz');

/** خطأ بحالة HTTP صريحة — يخرج كما هو من الموزِّع (400/501 كما `err()` في الأصل). */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.httpStatus = status;
  }
}

class SalesLedgerBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new BackendError(CODES.NO_DATABASE, 'قاعدة البيانات مطلوبة لشريحة سجل الصنف والفواتير');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _dp() { return moneyDp(this.conn); }

  /** نطاق الرؤية للقراءات — نفس `views.scope` (يسقط على فرع الجهاز). */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = 1`;
  }

  /** خطأ صريح `{error}` بحالة — كما `err(msg, status)` في الأصل. */
  _fail(message, status = 400) {
    return new HttpError(status, String(message));
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /item-ledger — db.js:6861
  // ══════════════════════════════════════════════════════════════════

  itemLedger(url, actor) {
    const conn = this.conn;
    const dp = this._dp();
    const r2 = (v) => roundMoney(Number(v) || 0, dp);

    const q = Object.fromEntries(url.searchParams.entries());
    const kind = sanitizeEnum(q.kind, ['devices', 'accessories', 'repair_parts'], 'devices');
    const side = sanitizeEnum(q.side, ['sales', 'purchases'], 'sales');
    const from = (q.from && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) ? q.from : '1970-01-01';
    const to = (q.to && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) ? q.to : '2999-12-31';

    // صلاحية القراءة بتتبع نوع الصنف مش الراوت — `requirePermission(session, resource, 'GET')`
    const resource = kind === 'devices' ? 'devices' : (kind === 'accessories' ? 'accessories' : 'repairs');
    if (!authz.hasPermission(actor && actor.permissions, resource, 'read')) {
      throw this._fail(`ليس لديك صلاحية القراءة لـ ${resource}`, 403);
    }

    const params = { from, to };

    try {
      // ── الأجهزة × المبيعات ──────────────────────────────────────────
      if (kind === 'devices' && side === 'sales') {
        const key = String(q.id || '').split('|');
        params.type = key[0] || '';
        params.model = key[1] || '';
        params.storage = key[2] || '';

        const WHERE = `
          FROM sales s
          JOIN devices d ON d.id = s.device_id
          WHERE ${dateRangeSargable('s.created_at', '@from', '@to')}
            AND COALESCE(d.type,'') = @type
            AND COALESCE(d.model,'') = @model
            AND COALESCE(d.storage,'') = @storage
        `;
        const ACTIVE = ` AND (s.status IS NULL OR s.status != 'returned')`;

        const sold = conn.prepare(`
          SELECT COUNT(*) qty,
                 COALESCE(SUM(s.sell_price - COALESCE(s.discount,0) - COALESCE(s.vat_amount,0)),0) revenue,
                 COALESCE(SUM(COALESCE(s.cost_at_sale, d.purchase_cost, 0)),0) cost,
                 COUNT(DISTINCT COALESCE(s.invoice_number, 'sale-' || s.id)) invoices,
                 COUNT(DISTINCT COALESCE(NULLIF(s.client_id,0), NULLIF(TRIM(COALESCE(s.customer_name,'')),''))) clients,
                 MAX(s.created_at) last_at
          ${WHERE} ${ACTIVE}
        `).get(params);

        const returned = conn.prepare(`
          SELECT COUNT(*) qty, COALESCE(SUM(COALESCE(s.refund_amount,0)),0) amount,
                 COALESCE(SUM(COALESCE(s.return_fee,0)),0) fee
          ${WHERE} AND s.status = 'returned'
        `).get(params);

        const topClients = conn.prepare(`
          SELECT COALESCE(c.name, NULLIF(TRIM(COALESCE(s.customer_name,'')),''), 'بدون اسم') client_label,
                 COUNT(*) qty,
                 COALESCE(SUM(s.sell_price - COALESCE(s.discount,0) - COALESCE(s.vat_amount,0)),0) total
          FROM sales s
          JOIN devices d ON d.id = s.device_id
          LEFT JOIN clients c ON c.id = s.client_id
          WHERE ${dateRangeSargable('s.created_at', '@from', '@to')}
            AND COALESCE(d.type,'') = @type
            AND COALESCE(d.model,'') = @model
            AND COALESCE(d.storage,'') = @storage
            AND (s.status IS NULL OR s.status != 'returned')
          GROUP BY COALESCE(c.name, NULLIF(TRIM(COALESCE(s.customer_name,'')),''), 'بدون اسم')
          ORDER BY total DESC LIMIT 3
        `).all(params);

        const months = conn.prepare(`
          SELECT strftime('%Y-%m', s.created_at) ym, COUNT(*) qty,
                 COALESCE(SUM(s.sell_price - COALESCE(s.discount,0) - COALESCE(s.vat_amount,0)),0) total
          ${WHERE} ${ACTIVE}
          GROUP BY ym ORDER BY ym DESC LIMIT 12
        `).all(params);

        const qty = Number(sold.qty) || 0;
        return {
          kind, side, id: q.id, from, to,
          label: [params.type, params.model, params.storage].filter(Boolean).join(' '),
          qty,
          invoices: Number(sold.invoices) || 0,
          clients: Number(sold.clients) || 0,
          revenue: r2((Number(sold.revenue) || 0) + (Number(returned.fee) || 0)),
          cost: r2(sold.cost),
          profit: r2((Number(sold.revenue) || 0) + (Number(returned.fee) || 0) - (Number(sold.cost) || 0)),
          return_fees: r2(returned.fee),
          avg_price: qty ? r2((Number(sold.revenue) || 0) / qty) : 0,
          returned_qty: Number(returned.qty) || 0,
          returned_amount: r2(returned.amount),
          last_at: sold.last_at || null,
          top_clients: topClients.map((c) => ({ name: c.client_label, qty: Number(c.qty) || 0, total: r2(c.total) })),
          months: months.map((m) => ({ ym: m.ym, qty: Number(m.qty) || 0, total: r2(m.total) })),
        };
      }

      // ── الإكسسوارات وقطع الغيار × المبيعات ──────────────────────────
      if ((kind === 'accessories' || kind === 'repair_parts') && side === 'sales') {
        const isAcc = kind === 'accessories';
        params.item_id = Number(q.id) || 0;
        if (!params.item_id) throw this._fail('معرّف الصنف مطلوب', 400);

        const NET = `
          CASE WHEN LOWER(COALESCE(m.status,'')) = 'returned' THEN 0.0
               ELSE 1.0 - MIN(1.0, COALESCE(m.returned_quantity,0) * 1.0 / MAX(ABS(m.quantity), 1))
          END`;

        const SRC = isAcc
          ? `FROM accessory_movements m
             LEFT JOIN accessories it ON it.id = m.accessory_id
             WHERE m.type = 'sale' AND m.accessory_id = @item_id
               AND ${dateRangeSargable('m.created_at', '@from', '@to')}`
          : `FROM repair_parts_pos_sales m
             LEFT JOIN repair_parts it ON it.id = m.part_id
             WHERE m.part_id = @item_id
               AND ${dateRangeSargable('m.created_at', '@from', '@to')}`;

        const UNIT_COST = isAcc
          ? `COALESCE(m.cost_at_sale, it.purchase_price, 0)`
          : `COALESCE(m.cost_price, it.unit_cost, 0)`;

        const sold = conn.prepare(`
          SELECT COALESCE(SUM(ABS(m.quantity) * ${NET}), 0) qty,
                 COALESCE(SUM(COALESCE(m.total_price,0) * ${NET}), 0) revenue,
                 COALESCE(SUM(${UNIT_COST} * ABS(m.quantity) * ${NET}), 0) cost,
                 COUNT(DISTINCT COALESCE(NULLIF(m.invoice_number,''), 'mv-' || m.id)) invoices,
                 COUNT(DISTINCT COALESCE(NULLIF(m.client_id,0), NULLIF(TRIM(COALESCE(m.client_name,'')),''))) clients,
                 MAX(m.created_at) last_at,
                 MAX(it.name) item_name
          ${SRC} AND ${NET} > 0
        `).get(params);

        const returned = conn.prepare(`
          SELECT COALESCE(SUM(
                   CASE WHEN LOWER(COALESCE(m.status,'')) = 'returned' THEN ABS(m.quantity)
                        ELSE MIN(COALESCE(m.returned_quantity,0), ABS(m.quantity)) END
                 ), 0) qty,
                 COALESCE(SUM(
                   CASE WHEN LOWER(COALESCE(m.status,'')) = 'returned' THEN COALESCE(m.total_price,0)
                        ELSE COALESCE(m.total_price,0)
                             * MIN(1.0, COALESCE(m.returned_quantity,0) * 1.0 / MAX(ABS(m.quantity),1))
                   END
                 ), 0) amount,
                 COALESCE(SUM(COALESCE(m.return_fee,0)), 0) fee
          ${SRC}
        `).get(params);

        const topClients = conn.prepare(`
          SELECT COALESCE(NULLIF(TRIM(COALESCE(m.client_name,'')),''), 'بدون اسم') client_label,
                 COALESCE(SUM(ABS(m.quantity) * ${NET}), 0) qty,
                 COALESCE(SUM(COALESCE(m.total_price,0) * ${NET}), 0) total
          ${SRC} AND ${NET} > 0
          GROUP BY COALESCE(NULLIF(TRIM(COALESCE(m.client_name,'')),''), 'بدون اسم')
          ORDER BY total DESC LIMIT 3
        `).all(params);

        const months = conn.prepare(`
          SELECT strftime('%Y-%m', m.created_at) ym,
                 COALESCE(SUM(ABS(m.quantity) * ${NET}), 0) qty,
                 COALESCE(SUM(COALESCE(m.total_price,0) * ${NET}), 0) total
          ${SRC} AND ${NET} > 0
          GROUP BY ym ORDER BY ym DESC LIMIT 12
        `).all(params);

        const qty = r2(sold.qty);
        return {
          kind, side, id: params.item_id, from, to,
          label: sold.item_name || (isAcc ? 'إكسسوار' : 'قطعة غيار'),
          qty,
          invoices: Number(sold.invoices) || 0,
          clients: Number(sold.clients) || 0,
          revenue: r2((Number(sold.revenue) || 0) + (Number(returned.fee) || 0)),
          cost: r2(sold.cost),
          profit: r2((Number(sold.revenue) || 0) + (Number(returned.fee) || 0) - (Number(sold.cost) || 0)),
          return_fees: r2(returned.fee),
          avg_price: qty ? r2((Number(sold.revenue) || 0) / qty) : 0,
          returned_qty: r2(returned.qty),
          returned_amount: r2(returned.amount),
          last_at: sold.last_at || null,
          top_clients: topClients.map((c) => ({ name: c.client_label, qty: r2(c.qty), total: r2(c.total) })),
          months: months.map((m) => ({ ym: m.ym, qty: r2(m.qty), total: r2(m.total) })),
        };
      }

      // ── جهة المشتريات ───────────────────────────────────────────────
      if (side === 'purchases') {
        if (kind === 'devices') {
          const key = String(q.id || '').split('|');
          params.type = key[0] || '';
          params.model = key[1] || '';
          params.storage = key[2] || '';

          const WHERE = `
            FROM purchases pu
            JOIN devices d ON d.id = pu.device_id
            WHERE ${dateRangeSargable('pu.created_at', '@from', '@to')}
              AND COALESCE(d.type,'') = @type
              AND COALESCE(d.model,'') = @model
              AND COALESCE(d.storage,'') = @storage
          `;

          const agg = conn.prepare(`
            SELECT COUNT(*) qty,
                   COALESCE(SUM(pu.total_cost),0) cost,
                   COALESCE(SUM(MAX(pu.total_cost - COALESCE(pu.paid_now,0), 0)),0) due,
                   COUNT(DISTINCT COALESCE(NULLIF(pu.supplier_id,0),
                         NULLIF(TRIM(COALESCE(pu.party_name,'')),''))) suppliers,
                   COUNT(DISTINCT date(pu.created_at) || '~' ||
                         COALESCE(NULLIF(pu.supplier_id,0), TRIM(COALESCE(pu.party_name,'')))) invoices,
                   MAX(pu.created_at) last_at
            ${WHERE}
          `).get(params);

          const topSuppliers = conn.prepare(`
            SELECT COALESCE(s.name, NULLIF(TRIM(COALESCE(pu.party_name,'')),''), 'بدون مورد') supplier_label,
                   COUNT(*) qty,
                   COALESCE(SUM(pu.total_cost),0) total
            FROM purchases pu
            JOIN devices d ON d.id = pu.device_id
            LEFT JOIN suppliers s ON s.id = pu.supplier_id
            WHERE ${dateRangeSargable('pu.created_at', '@from', '@to')}
              AND COALESCE(d.type,'') = @type
              AND COALESCE(d.model,'') = @model
              AND COALESCE(d.storage,'') = @storage
            GROUP BY COALESCE(s.name, NULLIF(TRIM(COALESCE(pu.party_name,'')),''), 'بدون مورد')
            ORDER BY total DESC LIMIT 3
          `).all(params);

          const months = conn.prepare(`
            SELECT strftime('%Y-%m', pu.created_at) ym, COUNT(*) qty,
                   COALESCE(SUM(pu.total_cost),0) total
            ${WHERE}
            GROUP BY ym ORDER BY ym DESC LIMIT 12
          `).all(params);

          const qty = Number(agg.qty) || 0;
          return {
            kind, side, id: q.id, from, to,
            label: [params.type, params.model, params.storage].filter(Boolean).join(' '),
            qty,
            invoices: Number(agg.invoices) || 0,
            suppliers: Number(agg.suppliers) || 0,
            cost: r2(agg.cost),
            avg_cost: qty ? r2((Number(agg.cost) || 0) / qty) : 0,
            due_amount: r2(agg.due),
            last_at: agg.last_at || null,
            top_clients: topSuppliers.map((s) => ({ name: s.supplier_label, qty: Number(s.qty) || 0, total: r2(s.total) })),
            months: months.map((m) => ({ ym: m.ym, qty: Number(m.qty) || 0, total: r2(m.total) })),
          };
        }

        // الإكسسوارات وقطع الغيار × المشتريات — بمعرّف الصنف
        const isAcc = kind === 'accessories';
        params.item_id = Number(q.id) || 0;
        if (!params.item_id) throw this._fail('معرّف الصنف مطلوب', 400);

        const SRC = isAcc
          ? `FROM accessory_movements m
             LEFT JOIN accessories it ON it.id = m.accessory_id
             LEFT JOIN suppliers s ON s.id = m.supplier_id
             LEFT JOIN purchase_invoices inv
               ON m.reference_type = 'invoice' AND inv.id = m.reference_id
             WHERE m.type = 'purchase' AND m.accessory_id = @item_id
               AND ${dateRangeSargable('m.created_at', '@from', '@to')}`
          : `FROM repair_parts_movements m
             LEFT JOIN repair_parts it ON it.id = m.part_id
             LEFT JOIN suppliers s ON s.id = m.supplier_id
             WHERE m.type = 'in' AND m.part_id = @item_id
               AND date(m.created_at) BETWEEN @from AND @to`;

        const QTY = isAcc ? 'ABS(m.quantity)' : 'ABS(m.qty)';
        const LINE_COST = isAcc
          ? 'COALESCE(m.total_price, m.unit_price * ABS(m.quantity), 0)'
          : 'COALESCE(m.unit_cost,0) * ABS(m.qty)';
        const DUE = isAcc
          ? `CASE
               WHEN m.reference_type = 'invoice' AND inv.id IS NOT NULL AND COALESCE(inv.total_amount,0) > 0
                 THEN MAX(COALESCE(inv.total_amount,0) - COALESCE(inv.paid_amount,0), 0)
                      * (COALESCE(m.total_price,0) / COALESCE(inv.total_amount,0))
               ELSE MAX(COALESCE(m.total_price,0) - COALESCE(m.paid_amount,0), 0)
             END`
          : 'NULL';

        const agg = conn.prepare(`
          SELECT COALESCE(SUM(${QTY}),0) qty,
                 COALESCE(SUM(${LINE_COST}),0) cost,
                 ${isAcc ? `COALESCE(SUM(${DUE}),0)` : 'NULL'} due,
                 COUNT(DISTINCT COALESCE(NULLIF(m.supplier_id,0), 'anon-' || m.id)) suppliers,
                 ${isAcc
                   ? `COUNT(DISTINCT CASE WHEN m.reference_type = 'invoice' AND m.reference_id IS NOT NULL
                                          THEN 'inv-' || m.reference_id ELSE 'mv-' || m.id END) invoices,`
                   : `COUNT(*) invoices,`}
                 MAX(m.created_at) last_at,
                 MAX(it.name) item_name
          ${SRC}
        `).get(params);

        const topSuppliers = conn.prepare(`
          SELECT COALESCE(s.name, 'بدون مورد') supplier_label,
                 COALESCE(SUM(${QTY}),0) qty,
                 COALESCE(SUM(${LINE_COST}),0) total
          ${SRC}
          GROUP BY COALESCE(s.name, 'بدون مورد')
          ORDER BY total DESC LIMIT 3
        `).all(params);

        const months = conn.prepare(`
          SELECT strftime('%Y-%m', m.created_at) ym,
                 COALESCE(SUM(${QTY}),0) qty,
                 COALESCE(SUM(${LINE_COST}),0) total
          ${SRC}
          GROUP BY ym ORDER BY ym DESC LIMIT 12
        `).all(params);

        const qty = r2(agg.qty);
        return {
          kind, side, id: params.item_id, from, to,
          label: agg.item_name || (isAcc ? 'إكسسوار' : 'قطعة غيار'),
          qty,
          invoices: Number(agg.invoices) || 0,
          suppliers: Number(agg.suppliers) || 0,
          cost: r2(agg.cost),
          avg_cost: qty ? r2((Number(agg.cost) || 0) / qty) : 0,
          due_amount: agg.due == null ? null : r2(agg.due),
          last_at: agg.last_at || null,
          top_clients: topSuppliers.map((s) => ({ name: s.supplier_label, qty: r2(s.qty), total: r2(s.total) })),
          months: months.map((m) => ({ ym: m.ym, qty: r2(m.qty), total: r2(m.total) })),
        };
      }

      // أي تركيبة تانية مش مبنية — الرد صريح بدل ما يرجّع أصفار كأنها حقيقة
      throw new HttpError(501, 'سجل الصنف لنوع «' + kind + '» جهة «' + side + '» لسه مش متاح');
    } catch (e) {
      if (e instanceof HttpError) throw e;
      console.error('[ITEM-LEDGER] Error:', e);
      throw new Error('تعذّر حساب سجل الصنف: ' + (e && e.message ? e.message : e));
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /invoices — db.js:7949 · الفواتير المجمّعة من ثلاثة مصادر
  // ══════════════════════════════════════════════════════════════════

  invoices(url) {
    const conn = this.conn;
    const q = Object.fromEntries(url.searchParams.entries());

    // فواتير الأجهزة
    let deviceSql = `
      SELECT
        s.invoice_number,
        s.buyer_supplier_id,
        s.id as sale_id,
        'device' as item_type,
        d.type || ' ' || d.model as item_name,
        d.storage,
        d.color,
        d.imei1,
        s.sell_price as price,
        s.discount,
        s.paid_now,
        s.status,
        s.customer_name,
        s.customer_phone,
        s.client_id,
        c.name as client_name,
        s.created_at,
        s.payment_method
      FROM sales s
      LEFT JOIN devices d ON s.device_id = d.id
      LEFT JOIN clients c ON s.client_id = c.id
      WHERE ${this._scope('s', url)} AND s.invoice_number IS NOT NULL
    `;

    // فواتير الإكسسوارات
    let accessorySql = `
      SELECT
        am.invoice_number,
        am.id as sale_id,
        'accessory' as item_type,
        a.name as item_name,
        NULL as storage,
        NULL as color,
        NULL as imei1,
        am.total_price as price,
        0 as discount,
        am.paid_amount as paid_now,
        COALESCE(am.status, 'completed') as status,
        NULL as customer_name,
        NULL as customer_phone,
        am.client_id,
        c.name as client_name,
        am.created_at,
        am.payment_method,
        ABS(am.quantity) as quantity
      FROM accessory_movements am
      LEFT JOIN accessories a ON am.accessory_id = a.id
      LEFT JOIN clients c ON am.client_id = c.id
      WHERE ${this._scope('am', url)} AND am.type = 'sale' AND am.invoice_number IS NOT NULL
    `;

    // فواتير قطع الغيار
    let repairPartSql = `
      SELECT
        rps.invoice_number,
        rps.id as sale_id,
        'repair_part' as item_type,
        rp.name as item_name,
        NULL as storage,
        NULL as color,
        NULL as imei1,
        rps.total_price as price,
        COALESCE(rps.discount, 0) as discount,
        rps.paid_amount as paid_now,
        COALESCE(rps.status, 'completed') as status,
        rps.client_name as customer_name,
        rps.client_phone as customer_phone,
        rps.client_id,
        c.name as client_name,
        rps.created_at,
        rps.payment_method,
        rps.quantity
      FROM repair_parts_pos_sales rps
      LEFT JOIN repair_parts rp ON rps.part_id = rp.id
      LEFT JOIN clients c ON rps.client_id = c.id
      WHERE ${this._scope('rps', url)} AND rps.invoice_number IS NOT NULL
    `;

    const args = {};

    if (q.from) {
      deviceSql += ` AND date(s.created_at) >= date(@from)`;
      accessorySql += ` AND date(am.created_at) >= date(@from)`;
      repairPartSql += ` AND date(rps.created_at) >= date(@from)`;
      args.from = q.from;
    }
    if (q.to) {
      deviceSql += ` AND date(s.created_at) <= date(@to)`;
      accessorySql += ` AND date(am.created_at) <= date(@to)`;
      repairPartSql += ` AND date(rps.created_at) <= date(@to)`;
      args.to = q.to;
    }
    if (q.search) {
      deviceSql += ` AND (
        d.model LIKE @search OR
        s.invoice_number LIKE @search OR
        s.customer_name LIKE @search OR
        c.name LIKE @search
      )`;
      accessorySql += ` AND (
        a.name LIKE @search OR
        am.invoice_number LIKE @search OR
        c.name LIKE @search
      )`;
      repairPartSql += ` AND (
        rp.name LIKE @search OR
        rps.invoice_number LIKE @search OR
        rps.client_name LIKE @search OR
        c.name LIKE @search
      )`;
      args.search = `%${q.search}%`;
    }

    deviceSql += ` ORDER BY s.created_at DESC`;
    accessorySql += ` ORDER BY am.created_at DESC`;
    repairPartSql += ` ORDER BY rps.created_at DESC`;

    const deviceItems = conn.prepare(deviceSql).all(args);
    const accessoryItems = conn.prepare(accessorySql).all(args);
    const repairPartItems = conn.prepare(repairPartSql).all(args);

    // تجميع العناصر حسب invoice_number
    const invoicesMap = new Map();

    [...deviceItems, ...accessoryItems, ...repairPartItems].forEach((item) => {
      const invNum = item.invoice_number;
      if (!invoicesMap.has(invNum)) {
        invoicesMap.set(invNum, {
          invoice_number: invNum,
          customer_name: item.customer_name || item.client_name || 'عميل نقدي',
          customer_phone: item.customer_phone || '',
          client_id: item.client_id,
          client_name: item.client_name,
          created_at: item.created_at,
          payment_method: item.payment_method,
          items: [],
          total_amount: 0,
          total_paid: 0,
          total_discount: 0,
          devices_count: 0,
          accessories_count: 0,
          repair_parts_count: 0,
          status: 'completed',
        });
      }

      const invoice = invoicesMap.get(invNum);
      invoice.items.push(item);
      invoice.total_amount += Number(item.price || 0);
      invoice.total_paid += Number(item.paid_now || 0);
      invoice.total_discount += Number(item.discount || 0);

      if (item.item_type === 'device') {
        invoice.devices_count++;
      } else if (item.item_type === 'repair_part') {
        invoice.repair_parts_count += Number(item.quantity || 1);
      } else {
        invoice.accessories_count += Number(item.quantity || 1);
      }

      // إذا أي عنصر مرتجع، نعتبر الفاتورة partially_returned
      if (item.status === 'returned') {
        invoice.status = invoice.items.every((i) => i.status === 'returned') ? 'returned' : 'partially_returned';
      }
    });

    // تحويل للمصفوفة وترتيب — بحث: 500 بلا حد، بلا بحث: أحدث 200
    return Array.from(invoicesMap.values())
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .slice(0, q.search ? 500 : 200);
  }
}

module.exports = { SalesLedgerBackend, HttpError };
