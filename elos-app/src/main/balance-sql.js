'use strict';

/**
 * تعريفات SQL المشتركة لرصيد العميل وعدد فواتيره — منقولة **حرفًا** من الأصل.
 *
 * لماذا ملف مستقل بلا أي تبعية:
 *   `clientBalanceSQL` معرّفة في `db.js:967-1002` وتستخدمها **كل** شاشات
 *   العميل (القائمة، الكشف، التنبيهات، لوحة التحكم، تقرير المديونيات). نسخة
 *   ثانية منها في أي مكان تعني رقمين لنفس العميل — وهذا ما كان يحدث:
 *   `src/backend/clients.js:_balance` كان يجمع بندين فقط (مبيعات + إكسسوارات)
 *   بينما `db-views.js` يستخدم المعادلة الكاملة (١١ بندًا). الملف هذا هو
 *   الموضع الوحيد للتعريف، والطرفان يستوردان منه.
 *
 * لماذا لا تُحقن عبر `views`: ستة ملفات اختبار تنشئ `new ClientBackend({db})`
 * بلا `views`، فكانت ستسقط على نسخة بديلة — أي أن الاختبارات تختبر نسخة أخرى
 * غير التي تعمل في الإنتاج. دالة تُرجع نصًّا لا تبعية لها ولا حالة، فالاستيراد
 * المباشر أبسط وأصدق.
 *
 * قاعدة: لا تُعدّل هذه النصوص إلا بنقل جديد من `D:\elos-full\db.js`.
 */

/**
 * `unreturnedShareSQL` — db.js:963-965.
 * حصة الصف غير المرتجعة: (١ − المرتجع ÷ الكمية). الأصل يشرح أن
 * `return-invoice` يزوّد `returned_quantity` فقط، فآجل القطع المرتجعة كان
 * يفضل على العميل في القائمة والكشف.
 */
function unreturnedShareSQL(alias) {
  return `(1.0 - MIN(1.0, MAX(0, COALESCE(${alias}.returned_quantity, 0)) * 1.0 / MAX(1, ABS(COALESCE(${alias}.quantity, 1)))))`;
}

/**
 * `clientBalanceSQL` — db.js:967-1002، حرفًا بحرف.
 *
 * البنود الأحد عشر بالترتيب:
 *   ١  رصيد افتتاحي
 *   ٢  مبيعات مكتملة (بعد الخصم + الرسوم الإضافية − المدفوع)
 *   ٣  إكسسوارات آجلة × حصة غير المرتجع
 *   ٤  قطع صيانة من نقطة البيع الآجلة × حصة غير المرتجع
 *   ٥  تحويلات مالية (مبلغ + عمولة)
 *   ٦  تذاكر صيانة (بعد خصم نسبي/ثابت − المدفوعات، مع استثناء الملغى/المردود)
 *   ٧  − تحصيلات من `safe_transactions`
 *   ٨  − تحصيلات من `cash_ledger` القديم
 *   ٩  + مدفوعات للعميل من `safe_transactions`
 *   ١٠ + تسويات العميل
 *
 * المجموع الحسابي للبنود أعلاه عشرة لأن البند ٦ يجمع تذكرة ومدفوعاتها في
 * تعبير واحد؛ عدد الاستعلامات الفرعية أحد عشر.
 */
function clientBalanceSQL(alias = 'c') {
  const A = alias;
  return `(
    COALESCE(${A}.opening_balance, 0)
    + COALESCE((SELECT SUM(CASE
        WHEN s.status = 'completed' THEN (s.sell_price - s.discount + COALESCE(s.extra_fees, 0) - s.paid_now)
        WHEN s.status = 'returned' THEN 0
        WHEN s.status = 'cancelled' THEN 0
        ELSE 0 END) FROM sales s WHERE s.client_id = ${A}.id), 0)
    + COALESCE((SELECT SUM((am.total_price - am.paid_amount) * ${unreturnedShareSQL('am')}) FROM accessory_movements am
        WHERE am.client_id = ${A}.id AND am.type = 'sale' AND (am.total_price - am.paid_amount) > 0
          AND (am.status IS NULL OR am.status != 'returned')), 0)
    + COALESCE((SELECT SUM(CASE
        WHEN rps.status = 'returned' THEN 0
        WHEN (rps.total_price - rps.paid_amount) > 0 THEN (rps.total_price - rps.paid_amount) * ${unreturnedShareSQL('rps')}
        ELSE 0 END) FROM repair_parts_pos_sales rps WHERE rps.client_id = ${A}.id), 0)
    + COALESCE((SELECT SUM(mt.transfer_amount + mt.commission) FROM money_transfers mt WHERE mt.client_id = ${A}.id), 0)
    + COALESCE((SELECT SUM(
        CASE
          WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
            THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
          WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
            THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
          ELSE COALESCE(rt.total_cost, rt.package_price, 0)
        END -
        COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END) FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0)
      ) FROM repair_tickets rt WHERE rt.client_id = ${A}.id AND rt.status NOT IN ('cancelled','refunded') AND COALESCE(rt.cancel_pending, 0) = 0 AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')), 0)
    - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
        WHERE st.reference_type = 'client_payment' AND st.reference_id = ${A}.id AND st.deleted_at IS NULL), 0)
    - COALESCE((SELECT SUM(cl.amount) FROM cash_ledger cl WHERE cl.kind = 'in' AND cl.ref = 'client_payment_' || ${A}.id), 0)
    + COALESCE((SELECT SUM(st2.amount) FROM safe_transactions st2
        WHERE st2.reference_type = 'client_payout' AND st2.reference_id = ${A}.id AND st2.deleted_at IS NULL), 0)
    + COALESCE((SELECT SUM(ca.amount) FROM client_adjustments ca WHERE ca.client_id = ${A}.id AND ca.deleted_at IS NULL), 0)
  )`;
}

/**
 * `invoice_count` لصف واحد — db.js:12784-12790، حرفًا.
 * أربعة بنود: مبيعات مكتملة · إكسسوارات بيع غير مرتجعة · قطع صيانة غير
 * مرتجعة · تذاكر صيانة سارية.
 */
function clientInvoiceCountSQL(alias = 'c') {
  const A = alias;
  return `(
    COALESCE((SELECT COUNT(*) FROM sales s WHERE s.client_id = ${A}.id AND s.status = 'completed'), 0)
    + COALESCE((SELECT COUNT(*) FROM accessory_movements am WHERE am.client_id = ${A}.id AND am.type = 'sale' AND (am.status IS NULL OR am.status != 'returned')), 0)
    + COALESCE((SELECT COUNT(*) FROM repair_parts_pos_sales rps WHERE rps.client_id = ${A}.id AND (rps.status IS NULL OR rps.status != 'returned')), 0)
    + COALESCE((SELECT COUNT(*) FROM repair_tickets rt WHERE rt.client_id = ${A}.id AND rt.status NOT IN ('cancelled','refunded') AND COALESCE(rt.cancel_pending, 0) = 0 AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')), 0)
  )`;
}

/**
 * `invoice_count` في قائمة العملاء — db.js:12819-12834، حرفًا.
 *
 * الفرق الوحيد عن نسخة الصف الواحد: بلا شرط `status != 'returned'` على
 * الإكسسوارات وقطع الصيانة. هذا فرق **في الأصل نفسه**، لا خطأ نقل — نقلناه
 * كما هو لأن التطابق مع الأصل هو المطلوب، والتصحيح قرار منفصل.
 */
function clientInvoiceCountListSQL(alias = 'c') {
  const A = alias;
  return `(
    COALESCE((SELECT COUNT(*) FROM sales s WHERE s.client_id = ${A}.id AND s.status = 'completed'), 0)
    + COALESCE((SELECT COUNT(*) FROM accessory_movements am WHERE am.client_id = ${A}.id AND am.type = 'sale'), 0)
    + COALESCE((SELECT COUNT(*) FROM repair_parts_pos_sales rps WHERE rps.client_id = ${A}.id), 0)
    + COALESCE((SELECT COUNT(*) FROM repair_tickets rt WHERE rt.client_id = ${A}.id AND rt.status NOT IN ('cancelled','refunded') AND COALESCE(rt.cancel_pending, 0) = 0 AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')), 0)
  )`;
}

module.exports = {
  unreturnedShareSQL,
  clientBalanceSQL,
  clientInvoiceCountSQL,
  clientInvoiceCountListSQL,
};
