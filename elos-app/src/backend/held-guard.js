'use strict';

/**
 * حارس الفواتير المعلّقة — منقول من `elos-full/db/held-invoices.js:196-313`.
 *
 * المبدأ: فاتورة معلّقة (open/claimed) **تحجز كميات** من المخزون. فأي خصم من
 * المخزون خارج البيع — تالف، مرتجع مورد، تحويل، حذف توريد — لا يصحّ أن ينزل
 * بالكمية تحت المحجوز، وإلا صار الحجز على الهواء: الفاتورة تُدفع لاحقًا
 * والبضاعة ليست موجودة.
 *
 * وُجد هنا **ثلاث دوال فقط** (لا 1383 سطرًا): الحارس الذي تحتاجه العمليات
 * الأربع. وما عدا ذلك (إنشاء الفواتير وتعديلها ودفعها) ليس من عمل هذه الدفعة.
 *
 * الفرق الوحيد عن الأصل: الأصل يُرجع `Response` جاهزًا لأن معالجه داخل خادم
 * HTTP؛ هنا نُرجع `{ status, body }` والجسر هو من يبني الردّ. **الشكل نفسه**:
 * `{ error, error_code, details }` — لأن الشاشة تقرأ `error_code`
 * (`device_held` · `qty_reserved_by_hold`) لا نصّ الرسالة.
 */

const HELD_STATUSES = "('open','claimed')";

/** الكمية المحجوزة لفواتير معلّقة مفتوحة لصنف كمّي. */
function heldReservedQty(db, kind, itemId, opts) {
  const excl = opts && opts.excludeHeldId ? Number(opts.excludeHeldId) : 0;
  try {
    const r = db.prepare(`
      SELECT COALESCE(SUM(hii.qty), 0) AS t
      FROM held_invoice_items hii JOIN held_invoices h ON h.id = hii.held_invoice_id
      WHERE hii.kind = ? AND hii.item_id = ? AND hii.reserved = 1
        AND h.status IN ${HELD_STATUSES} AND h.id <> ?
    `).get(kind, itemId, excl);
    return Number(r && r.t) || 0;
  } catch (e) {
    // قاعدة قبل ترحيل الفواتير المعلّقة: لا حجز، فلا منع
    if (/no such table/i.test(String(e && e.message))) return 0;
    throw e;
  }
}

/** الفواتير المعلّقة التي تحجز هذا الصنف — بأرقامها للرسالة. */
function holdsFor(db, kind, itemId) {
  try {
    return db.prepare(`
      SELECT h.number, SUM(hii.qty) AS qty
      FROM held_invoice_items hii JOIN held_invoices h ON h.id = hii.held_invoice_id
      WHERE hii.kind = ? AND hii.item_id = ? AND hii.reserved = 1 AND h.status IN ${HELD_STATUSES}
      GROUP BY h.id ORDER BY h.id`).all(kind, itemId);
  } catch (e) {
    if (/no such table/i.test(String(e && e.message))) return [];
    throw e;
  }
}

/**
 * هل ينزل الخصم بالكمية تحت المحجوز؟ يعيد كائن الردّ أو null.
 * `decrement` هو المقدار الذي سيُخصم الآن (لا الكمية بعد الخصم).
 */
function decrementError(db, kind, itemId, decrement) {
  const dec = Number(decrement) || 0;
  const id = Number(itemId);
  if (!(dec > 0) || !Number.isInteger(id) || id <= 0) return null;

  const held = heldReservedQty(db, kind, id);
  if (!(held > 0)) return null;

  const row = kind === 'accessory'
    ? db.prepare('SELECT name, quantity AS q FROM accessories WHERE id = ?').get(id)
    : db.prepare('SELECT name, qty AS q FROM repair_parts WHERE id = ?').get(id);
  if (!row) return null;

  const stock = Number(row.q) || 0;
  // 1e-9: مقارنة كسور بلا انزلاق عشري
  if (stock - dec + 1e-9 >= held) return null;

  const numbers = holdsFor(db, kind, id).map((h) => h.number);
  return {
    status: 409,
    body: {
      error: `مينفعش — ${held} من "${row.name}" محجوزين لفواتير معلّقة (${numbers.join('، ')}). ` +
             `الغي أو ادفع الفاتورة المعلّقة الأول (المتاح ${Math.max(0, stock - held)})`,
      error_code: 'qty_reserved_by_hold',
      details: { kind, item_id: id, stock, held_reserved: held, requested: dec, holds: numbers },
    },
  };
}

/**
 * نفس الحارس لقائمة أصناف: `[{kind, itemId, qty}]`.
 * تُجمع الكميات لنفس الصنف أولًا (خصمان متتاليان على نفس القطعة قد يمرّان
 * منفردين ويفشلان مجتمعين)، ثم يُفحص كل صنف مرة واحدة.
 */
function decrementBlockResponse(db, list) {
  const sum = new Map();
  for (const x of list || []) {
    if (!x || (x.kind !== 'accessory' && x.kind !== 'repair_part')) continue;
    const k = `${x.kind}:${Number(x.itemId)}`;
    sum.set(k, (sum.get(k) || 0) + (Number(x.qty) || 0));
  }
  for (const [k, q] of sum) {
    const [kind, id] = k.split(':');
    const blocked = decrementError(db, kind, Number(id), q);
    if (blocked) return blocked;
  }
  return null;
}

/** جهاز محجوز لفاتورة معلّقة → كائن الردّ، وإلا null. */
function deviceHeldResponse(db, device) {
  if (!device || device.held_invoice_id == null) return null;
  let number = null;
  try {
    const h = db.prepare('SELECT number, status FROM held_invoices WHERE id = ?').get(device.held_invoice_id);
    number = h ? h.number : null;
  } catch (_e) { /* قبل ترحيل الفواتير المعلّقة */ }
  return {
    status: 409,
    body: {
      error: `الجهاز محجوز في الفاتورة المعلّقة ${number || `#${device.held_invoice_id}`} — الغيها أو حوّلها لسلة الأول`,
      error_code: 'device_held',
      details: { device_id: device.id, held_invoice_id: device.held_invoice_id, number },
    },
  };
}

module.exports = {
  heldReservedQty, holdsFor, decrementError, decrementBlockResponse, deviceHeldResponse,
};
