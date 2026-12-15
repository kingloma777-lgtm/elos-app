'use strict';

/**
 * 📦 النواقص وطلب التوريد — منقول من `elos-full/db.js:1937-2140` و
 * `elos-full/db/purchase-orders.js:64`.
 *
 * 🔴 **النطاق فرع الجهاز دائمًا**، لا نطاق الرؤية. عندهم `ownBranchUrl()` تبني
 *    `?branch_scope=<currentBranchId()>` ثم تمرّرها إلى `branchScope` — أي أن
 *    الإدارة وهي شايفة «كل الفروع» ترى نواقص **فرعها** وحده. السبب مكتوب عندهم:
 *    طلب التوريد يُرسَل لمورد الفرع، فقائمة تجمع فروعًا لا يمكن طلبها كلها.
 *
 * 🔴 **`supplier` و`last_cost` ليسا تزيينًا.** بند النواقص يُرسَل لمورّد بعينه
 *    بسعرٍ يُعرف من آخر شراء. إرجاعهما `null` يجعل الشاشة تُرسل طلبًا بلا مورد
 *    وبلا سعر — وهو نقص سلوك لا نقص شكل.
 *
 * القاعدة الثلاثية للحالة (كما عندهم حرفًا):
 *   `qty <= 0` ⇒ out · `qty <= min` ⇒ low · وإلا ok.
 * والاستثناء الوحيد: قطع الصيانة تحتاج `min_qty > 0` حتى تكون `low` (وإلا فكل
 * قطعة بلا حد أدنى تبقى «منخفضة» أبدًا).
 */

const { readSetting, currentBranchId } = require('./settings');

// ═══════════════════════════════════════════════════════════════════
// تعريفات النقص — `db.js:1937-1941` حرفًا بحرف
// ═══════════════════════════════════════════════════════════════════
const ACC_SHORT_BASE = (p = '') => `(${p}status IS NULL OR ${p}status != 'inactive') AND COALESCE(${p}is_active, 1) = 1`;
const ACC_OUT = (p = '') => `${p}quantity <= 0`;
const ACC_LOW = (p = '') => `${p}quantity > 0 AND ${p}quantity <= COALESCE(${p}min_stock, 5)`;
const PART_OUT = (p = '') => `${p}qty <= 0`;
const PART_LOW = (p = '') => `${p}qty > 0 AND ${p}min_qty > 0 AND ${p}qty <= ${p}min_qty`;

const SHORTAGE_KINDS = ['all', 'accessory', 'repair_part', 'device'];

/** تطبيع عربي — `db.js:1881` (`AR_FOLD` نفسه مرتّبًا). */
const AR_FOLD = [
  ['أ', 'ا'], ['إ', 'ا'], ['آ', 'ا'], ['ة', 'ه'], ['ى', 'ي'],
];

function arNorm(v) {
  let out = String(v == null ? '' : v).toLowerCase();
  for (const [from, to] of AR_FOLD) out = out.split(from).join(to);
  return out;
}

/** نفس التطبيع لكن في SQL — يجب أن يطابق `arNorm` حرفًا بحرف. */
const arNormSQL = (col) =>
  `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col},'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه'),'ى','ي')`;

// ═══════════════════════════════════════════════════════════════════
// آخر تكلفة ومورّد — `db/purchase-orders.js:64`
// ═══════════════════════════════════════════════════════════════════
/**
 * أعمدة «آخر شراء» لصنف إكسسوار أو قطعة صيانة.
 *
 * الترتيب مهم: آخر حركة شراء **بمورّد** أولًا، ثم مورّد الصنف نفسه، ثم null.
 * و`supplier_source` يقول للشاشة من أين جاء المورّد — لأن «مورّد البند» و
 * «مورّد آخر شراء» ليسا الشيء نفسه، والخلط بينهما يجعل الطلب يذهب لمن باعه
 * مرة واحدة قبل سنة.
 *
 * @param {'accessory'|'repair_part'} kind
 * @param {string} A اسم/كنية الجدول في الاستعلام
 */
function lastCostSql(kind, A) {
  if (kind === 'accessory') {
    return {
      supplier: `COALESCE((SELECT m.supplier_id FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND m.supplier_id IS NOT NULL ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ${A}.supplier_id)`,
      supplierSource: `CASE WHEN EXISTS (SELECT 1 FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND m.supplier_id IS NOT NULL) THEN 'last_purchase' WHEN ${A}.supplier_id IS NOT NULL THEN 'item' END`,
      cost: `COALESCE((SELECT COALESCE(NULLIF(m.unit_price, 0), m.total_price / NULLIF(ABS(m.quantity), 0)) FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND (COALESCE(m.unit_price, 0) > 0 OR COALESCE(m.total_price, 0) > 0) ORDER BY m.created_at DESC, m.id DESC LIMIT 1), NULLIF(${A}.purchase_price, 0))`,
      costAt: `(SELECT m.created_at FROM accessory_movements m WHERE m.accessory_id = ${A}.id AND m.type = 'purchase' AND (COALESCE(m.unit_price, 0) > 0 OR COALESCE(m.total_price, 0) > 0) ORDER BY m.created_at DESC, m.id DESC LIMIT 1)`,
    };
  }
  if (kind === 'repair_part') {
    return {
      supplier: `COALESCE((SELECT m.supplier_id FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND m.supplier_id IS NOT NULL ORDER BY m.created_at DESC, m.id DESC LIMIT 1), ${A}.supplier_id)`,
      supplierSource: `CASE WHEN EXISTS (SELECT 1 FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND m.supplier_id IS NOT NULL) THEN 'last_purchase' WHEN ${A}.supplier_id IS NOT NULL THEN 'item' END`,
      cost: `COALESCE((SELECT m.unit_cost FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND COALESCE(m.unit_cost, 0) > 0 ORDER BY m.created_at DESC, m.id DESC LIMIT 1), NULLIF(${A}.unit_cost, 0))`,
      costAt: `(SELECT m.created_at FROM repair_parts_movements m WHERE m.part_id = ${A}.id AND m.type IN ('in','purchase') AND m.qty > 0 AND COALESCE(m.unit_cost, 0) > 0 ORDER BY m.created_at DESC, m.id DESC LIMIT 1)`,
    };
  }
  throw new Error('kind غير معروف: ' + kind);
}

/** آخر جهاز بنفس الصنف في الفرع — `{supplier_id, cost, cost_at}` أو null. */
function deviceLastCost(conn, skuKey, branchId) {
  const r = conn.prepare(`
    SELECT supplier_id, NULLIF(purchase_cost, 0) AS cost, created_at
    FROM devices WHERE branch_id = ? AND elos_sku_key(type, model, storage, ram, condition) = ?
    ORDER BY created_at DESC, id DESC LIMIT 1`).get(Number(branchId), String(skuKey));
  return r ? { supplier_id: r.supplier_id || null, cost: r.cost == null ? null : Number(r.cost), cost_at: r.created_at } : null;
}

/** الحد الأدنى المخزَّن للأجهزة — `{sku_key: n}` · `db.js:1980`. */
function deviceMinStockMap(conn) {
  try {
    const raw = JSON.parse(readSetting('deviceMinStock', conn) || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const n = parseInt(v, 10);
      if (k && n > 0) out[k] = n;
    }
    return out;
  } catch (_) { return {}; }
}

/** حالة مخزون الأجهزة لكل صنف له حد أدنى — `db.js:1990`. */
function deviceStockStatus(conn, branchId) {
  const map = deviceMinStockMap(conn);
  const keys = Object.keys(map);
  const res = { out_count: 0, low_count: 0, items: [] };
  if (!keys.length) return res;

  const counts = new Map(conn.prepare(`
    SELECT elos_sku_key(type, model, storage, ram, condition) AS k, COUNT(*) AS n
    FROM devices WHERE branch_id = ? AND status = 'in_stock'
    GROUP BY k
  `).all(Number(branchId)).map((r) => [r.k, r.n]));

  const meta = conn.prepare('SELECT code, type, model, storage, ram, condition FROM device_skus WHERE sku_key = ?');
  for (const k of keys) {
    const rec = meta.get(k) || {};
    const count = counts.get(k) || 0;
    const min = map[k];
    const name = [rec.type, rec.model, rec.storage, rec.ram].filter(Boolean).join(' ')
      || k.split('|').filter(Boolean).join(' ');
    res.items.push({ sku_key: k, code: rec.code || null, name, count, min, state: count <= 0 ? 'out' : count <= min ? 'low' : 'ok' });
  }
  res.out_count = res.items.filter((i) => i.state === 'out').length;
  res.low_count = res.items.filter((i) => i.state === 'low').length;
  return res;
}

/** هل رقم الهاتف صالح للواتساب؟ — نفس `waPhoneOk` عندهم بلا رمي. */
function phoneOk(conn, raw) {
  if (!raw) return false;
  try {
    const country = require('./country');
    const pick = (key) => readSetting(key, conn) || '';
    return !!country.normalizePhone(raw, country.get({ country: pick('country'), currency: pick('currency') })).ok;
  } catch (_) { return false; }
}

/**
 * بنود النواقص — أو نتائج البحث في الكتالوج لو `search`.
 *
 * الشكل النهائي لكل بند (نفس عقدهم):
 *   `{kind, ref, name, code, category, details, qty, min, state, suggested_qty,
 *     supplier, last_cost, last_cost_at}`
 * و`supplier` إما null أو `{id, name, phone, phone_ok, source}`.
 *
 * @param {{prepare:Function}} conn
 * @param {{kind?:string, q?:string, search?:boolean}} opts
 */
function shortageItems(conn, opts) {
  const o = opts || {};
  const kind = o.kind || 'all';
  const me = Number(currentBranchId(conn)) || 1;
  const q = String(o.q || '').trim();
  const items = [];

  // موردو **فرع الجهاز** النشطون — خريطة واحدة تُستخدم لكل بند.
  const sup = new Map(conn.prepare(
    `SELECT id, name, phone FROM suppliers
      WHERE branch_id = ? AND COALESCE(is_active, 1) = 1 AND deleted_at IS NULL`
  ).all(me).map((r) => [r.id, r]));

  const supplierOf = (id, source) => {
    const s = id ? sup.get(Number(id)) : null;
    return s
      ? { id: s.id, name: s.name, phone: s.phone || null, phone_ok: phoneOk(conn, s.phone), source: source || 'item' }
      : null;
  };

  // كل البارامترات **مسماة**: `node:sqlite` لا يخلط `?` مع `@name` في نداء واحد.
  const qArgs = q ? { me, q: `%${q}%`, qn: `%${arNorm(q)}%` } : { me };
  const lim = o.search ? ' LIMIT 30' : '';

  if (kind === 'all' || kind === 'accessory') {
    const lc = lastCostSql('accessory', 'a');
    const cond = o.search
      ? `${ACC_SHORT_BASE('a.')}`
      : `${ACC_SHORT_BASE('a.')} AND ((${ACC_OUT('a.')}) OR (${ACC_LOW('a.')}))`;
    const qc = q ? ` AND (${arNormSQL('a.name')} LIKE @qn OR a.barcode LIKE @q OR a.sku LIKE @q OR a.short_code LIKE @q)` : '';
    conn.prepare(`SELECT a.id, a.name, COALESCE(a.short_code, a.barcode, a.sku) AS code, a.category, a.brand,
        a.quantity AS qty, COALESCE(a.min_stock, 5) AS min_qty,
        ${lc.supplier} AS supplier_id, ${lc.supplierSource} AS supplier_source, ${lc.cost} AS last_cost, ${lc.costAt} AS last_cost_at
      FROM accessories a WHERE a.branch_id = @me AND ${cond}${qc}
      ORDER BY a.quantity ASC, a.id DESC${lim}`).all(qArgs).forEach((r) => {
      const qty = Number(r.qty) || 0;
      const min = Number(r.min_qty) || 0;
      items.push({
        kind: 'accessory', ref: String(r.id), name: r.name, code: r.code || null, category: r.category || null,
        details: [r.brand, r.category].filter(Boolean).join(' • ') || null,
        qty, min, state: qty <= 0 ? 'out' : (qty <= min ? 'low' : 'ok'),
        suggested_qty: Math.max(1, Math.ceil(min - qty)),
        supplier: supplierOf(r.supplier_id, r.supplier_source),
        last_cost: r.last_cost == null ? null : Number(r.last_cost),
        last_cost_at: r.last_cost_at || null,
      });
    });
  }

  if (kind === 'all' || kind === 'repair_part') {
    const lc = lastCostSql('repair_part', 'rp');
    const cond = o.search ? '1=1' : `((${PART_OUT('rp.')}) OR (${PART_LOW('rp.')}))`;
    const qc = q ? ` AND (${arNormSQL('rp.name')} LIKE @qn OR rp.sku LIKE @q OR rp.barcode LIKE @q)` : '';
    conn.prepare(`SELECT rp.id, rp.name, COALESCE(rp.barcode, rp.sku) AS code, rp.category, rp.brand, rp.qty, rp.min_qty,
        ${lc.supplier} AS supplier_id, ${lc.supplierSource} AS supplier_source, ${lc.cost} AS last_cost, ${lc.costAt} AS last_cost_at
      FROM repair_parts rp WHERE rp.branch_id = @me AND ${cond}${qc}
      ORDER BY rp.qty ASC, rp.id DESC${lim}`).all(qArgs).forEach((r) => {
      const qty = Number(r.qty) || 0;
      const min = Number(r.min_qty) || 0;
      items.push({
        kind: 'repair_part', ref: String(r.id), name: r.name, code: r.code || null, category: r.category || null,
        details: [r.brand, r.category].filter(Boolean).join(' • ') || null,
        qty, min, state: qty <= 0 ? 'out' : (min > 0 && qty <= min ? 'low' : 'ok'),
        suggested_qty: Math.max(1, Math.ceil(min - qty)),
        supplier: supplierOf(r.supplier_id, r.supplier_source),
        last_cost: r.last_cost == null ? null : Number(r.last_cost),
        last_cost_at: r.last_cost_at || null,
      });
    });
  }

  if (kind === 'all' || kind === 'device') {
    const pushDev = (key, name, code, qty, min, state) => {
      const lc = deviceLastCost(conn, key, me);
      items.push({
        kind: 'device', ref: key, name, code: code || null, category: 'أجهزة', details: null, qty, min, state,
        suggested_qty: Math.max(1, Math.ceil((min || 0) - qty)),
        supplier: lc ? supplierOf(lc.supplier_id, 'last_purchase') : null,
        last_cost: lc ? lc.cost : null,
        last_cost_at: lc && lc.cost != null ? lc.cost_at : null,
      });
    };

    if (o.search) {
      if (q) {
        // `device_skus` لا تُملأ لكل صنف، فالبحث على الأجهزة نفسها مجمَّعة
        // بنفس مفتاح مخزن الأجهزة — وإلا لاختفى صنف موجود من البحث.
        const minMap = deviceMinStockMap(conn);
        const code = conn.prepare('SELECT code FROM device_skus WHERE sku_key = ?');
        conn.prepare(`SELECT elos_sku_key(type, model, storage, ram, condition) AS k,
            MAX(type) AS type, MAX(model) AS model, MAX(storage) AS storage, MAX(ram) AS ram, MAX(condition) AS cond,
            SUM(CASE WHEN status = 'in_stock' THEN 1 ELSE 0 END) AS n
          FROM devices WHERE branch_id = @me
            AND ${arNormSQL("COALESCE(type,'') || ' ' || COALESCE(model,'') || ' ' || COALESCE(storage,'')")} LIKE @qn
          GROUP BY k ORDER BY MAX(created_at) DESC LIMIT 30`).all({ me, qn: qArgs.qn }).forEach((r) => {
          const n = Number(r.n) || 0;
          const min = minMap[r.k] || 0;
          const c = code.get(r.k);
          pushDev(r.k, [r.type, r.model, r.storage, r.ram, r.cond === 'used' ? 'مستعمل' : null].filter(Boolean).join(' '),
            c && c.code, n, min, min && n <= 0 ? 'out' : (min && n <= min ? 'low' : 'ok'));
        });
      }
    } else {
      deviceStockStatus(conn, me).items
        .filter((i) => i.state === 'out' || i.state === 'low')
        .forEach((i) => pushDev(i.sku_key, i.name, i.code, i.count, i.min, i.state));
    }
  }

  return items;
}

/**
 * حجب التكلفة عمّن لا يملك `purchases:read` — `purchaseOrders.stripCosts`.
 * يُحذف المفتاح ولا يُصفَّر: `last_cost: null` تعني «لا تكلفة معروفة»،
 * والصفر يعني «التكلفة صفر» — فرق يُبنى عليه قرار شراء.
 */
function stripCosts(value) {
  if (Array.isArray(value)) return value.map(stripCosts);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'last_cost' || k === 'last_cost_at' || k === 'est_total' || k === 'unit_cost'
      || k === 'purchase_price' || k === 'cost' || k === 'total_cost') continue;
    out[k] = v;
  }
  return out;
}

module.exports = {
  SHORTAGE_KINDS,
  ACC_SHORT_BASE, ACC_OUT, ACC_LOW, PART_OUT, PART_LOW,
  arNorm,
  arNormSQL,
  lastCostSql,
  deviceLastCost,
  deviceMinStockMap,
  deviceStockStatus,
  phoneOk,
  shortageItems,
  stripCosts,
};
