/**
 * 🏷️ ترجمة مصدر الجهاز — مصدر واحد لكل الصفحات
 * ═══════════════════════════════════════════════════════════════
 * كانت فيه خريطتين مختلفتين (نقطة البيع وصفحة المخزن) بتترجموا نفس
 * القيمة بشكل متناقض: `purchase` معناها «فاتورة مشتريات من مورد» لكن
 * نقطة البيع كانت بتسميها «شراء من زبون» — فكل الأجهزة كانت بتبان
 * كإنها متشتراة من زباين. أي صفحة جديدة تعرض المصدر لازم تستخدم الدالة
 * دي بدل ما تعمل خريطة جديدة.
 *
 * ⚠️ devices.source حقل مختلط عن قصد:
 *   • أكواد من مسارات النظام (purchase / customer_purchase / trade_in …)
 *   • أو نص حر بيكتبه المستخدم في «إضافة جهاز» (اسم المورد أو الزبون)
 * فاللي مش كود بيترجع زي ما هو — لأنه غالباً اسم مفيد.
 */
(function () {
  // الأكواد اللي النظام بيكتبها في devices.source
  var LABELS = {
    purchase: 'فاتورة مشتريات',        // renderer/purchases.js — فاتورة مورد
    bulk_fast: 'فاتورة مشتريات سريعة',  // مودال الشراء السريع
    customer_purchase: 'شراء من زبون',  // db.js buy-device-from-customer
    customer: 'شراء من زبون',           // قيمة قديمة
    trade_in: 'استبدال',                // db.js trade-in-device
    supplier: 'مورد',
    vendor: 'مورد',
    transfer: 'تحويل مخزن',
    manual: 'إضافة يدوية',
    import: 'استيراد ملف'
  };

  var ICONS = {
    purchase: '🛒', bulk_fast: '🛒', customer_purchase: '👤', customer: '👤',
    trade_in: '🔄', supplier: '🏪', vendor: '🏪', transfer: '📦',
    manual: '✍️', import: '📥'
  };

  /**
   * @param {String} src القيمة المخزّنة في devices.source
   * @param {Object} [opts] { icon: true, name: 'اسم المورد/الزبون' }
   * @returns {String} نص مفهوم، أو النص الحر زي ما هو، أو '' لو فاضي
   */
  window.deviceSourceLabel = function (src, opts) {
    opts = opts || {};
    var s = String(src == null ? '' : src).trim();
    var name = String(opts.name == null ? '' : opts.name).trim();
    if (!s || s === '—') return name; // مصدر مش متسجّل بس فيه اسم
    var key = s.toLowerCase();
    var label = LABELS[key];
    if (!label) return s; // نص حر قديم (قبل Migration 130) — يتعرض زي ما هو
    var out = (opts.icon && ICONS[key]) ? ICONS[key] + ' ' + label : label;
    // الاسم بيتضاف جنب النوع: «مورد · محل النور»
    if (name && name.toLowerCase() !== label.toLowerCase()) out += ' · ' + name;
    return out;
  };

  /** للفلاتر/الإحصائيات: كل الأكواد المعروفة */
  window.DEVICE_SOURCE_CODES = Object.keys(LABELS);
})();

