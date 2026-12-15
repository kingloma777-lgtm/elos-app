'use strict';

/**
 * عدّاد الفواتير — `invoice_counters`، صفٌّ لكل (فرع، نوع).
 *
 * كان الرقم يُقرأ ويُكتب في مكانين: `slice._nextInvoiceNumber` (accessory_sale)
 * و`returns._nextReturnInvoiceNumber` (return). الجهاز يصير الثالث، والنسخة
 * الثالثة هي التي تنحرف. هنا التعريف واحد، والاختلاف الوحيد بين الأنواع هو
 * ما يُعلنه كل مستدعٍ صراحةً.
 *
 * الأصل: db/schema.js:797-803 يزرع الصفوف
 *   ('sale','SAL-',0,6) · ('accessory_sale','ACC-',0,6) · ('return','RET-',0,6)
 * وقراءة الرقم في db.js:23582-23600 (راوت invoice-number/:type).
 *
 * قاعدتان ثابتتان هنا، لا عند المستدعي:
 *   1) التخصيص **داخل** المعاملة. رقم يُحجز ثم تفشل المعاملة = رقم محروق
 *      وفجوة في الترقيم (المرحلة 4.1، t27).
 *   2) الصياغة prefix + آخر رقم بـ padding. لا شيء غير ذلك.
 */

const { CODES, BackendError } = require('./errors');

/**
 * @param {{prepare: Function}} conn اتصال مفتوح (داخل معاملة عند الكتابة)
 * @param {object} o
 * @param {string} o.type            نوع العدّاد: 'sale' · 'accessory_sale' · 'return'
 * @param {number} [o.branchId]      الفرع؛ افتراضيًا 1
 * @param {string} [o.prefix]        البادئة عند إنشاء الصف لأول مرة
 * @param {number} [o.padding]       عدد الخانات عند الإنشاء لأول مرة
 * @param {boolean} [o.createIfMissing] true ⇒ يُنشأ الصف إن غاب (كما في return)
 * @returns {string} الرقم جاهزًا للكتابة، مثل 'SAL-000001'
 */
function nextInvoiceNumber(conn, {
  type,
  branchId = 1,
  prefix = '',
  padding = 6,
  createIfMissing = false,
} = {}) {
  if (!type) throw new BackendError(CODES.INTERNAL, 'nextInvoiceNumber: النوع مطلوب');

  let row = conn.prepare(
    'SELECT prefix, padding, last_number FROM invoice_counters WHERE branch_id = ? AND type = ?'
  ).get(branchId, type);

  if (!row) {
    if (!createIfMissing) {
      throw new BackendError(
        CODES.INTERNAL,
        `عدّاد الفواتير «${type}» غير مهيّأ — شغّل provision() أولًا`,
        { hint: `invoice_counters: branch_id=${branchId}, type=${type}` }
      );
    }
    conn.prepare(
      `INSERT INTO invoice_counters (branch_id, type, prefix, last_number, padding)
       VALUES (?, ?, ?, 0, ?)`
    ).run(branchId, type, prefix, padding);
    row = { prefix, padding, last_number: 0 };
  }

  const n = Number(row.last_number) + 1;
  conn.prepare(
    "UPDATE invoice_counters SET last_number = ?, updated_at = datetime('now','localtime') WHERE branch_id = ? AND type = ?"
  ).run(n, branchId, type);

  return String(row.prefix) + String(n).padStart(Number(row.padding) || 6, '0');
}

module.exports = { nextInvoiceNumber };
