// 🔄 مرتجع قطعة غيار من صفحة «مبيعات قطع الغيار»
//
// الصفحة بتفتح نفس مودال المرتجع الموحّد بتاع صفحة الإكسسوار (js/inline-return.js)
// وبيروح لنفس راوت نقطة البيع `return-invoice` — **مفيش راوت جديد**. الراوت ده
// بيدعم قطع الغيار بالكمية الجزئية والتالف والآجل والمحفظة وعكس العمولة ودفتر
// المورد (db.js «POST /return-invoice»).
//
// الملف ده دوال نقية (من غير DOM) عشان تتختبر بـjest، والصفحة بتستخدمها:
//   • مين يشوف الزرار (صلاحية «تعديل» على المبيعات — نفس اللي السيرفر بيطلبه)
//   • أنهي صف ينفع يترجع (نقطة بيع بس، ومش مرتجع بالكامل)
//   • الكمية المتاحة وسعر الوحدة وسقف المرتجع — **بنفس معادلة السيرفر**:
//       سعر الوحدة = (paid_amount || total_price) ÷ الكمية
//     فاللي يتكتب في المودال هو اللي هيتصرف فعلاً (السيرفر بيقصّ أي زيادة بصمت).
(function (root) {
  'use strict';

  const roundTo = (n, dp) => {
    const s = Math.pow(10, Number.isInteger(dp) ? dp : 2);
    return Math.round((Number(n) || 0) * s) / s;
  };

  /**
   * صلاحية المرتجع = «تعديل» على مورد sales — نفس hasPermission في
   * db/middleware.js (المرتجع POST على return-invoice → sales/write).
   * صفحة قطع الغيار نفسها بتتفتح بصلاحية «الصيانة»، فممكن مستخدم يشوفها
   * من غير ما يكون ليه مرتجع — الزرار مايظهرلوش بدل ما ياخد 403.
   */
  function canReturnSales(user) {
    if (!user || typeof user !== 'object' || !user.role) return false;
    if (user.role === 'admin') return true;
    const perms = user.permissions;
    if (perms && perms.resources) {
      if (perms.resources['*']) return perms.resources['*'].write === true;
      const p = perms.resources.sales;
      return !!(p && p.write === true);
    }
    // النظام القديم (PERMISSIONS في middleware): الكاشير بيكتب مبيعات، المشاهد لأ
    return user.role === 'cashier';
  }

  /**
   * صف الفيد (repair-parts-sales-feed) ينفع يترجع؟
   * قطع التذاكر (اتصرفت في تذكرة صيانة) مرتجعها من التذكرة — مش من هنا.
   */
  function isReturnableRow(row) {
    if (!row || row.source !== 'pos') return false;
    if (!row.invoice_number) return false;
    if (row.status === 'returned') return false;
    const qty = Math.abs(Number(row.quantity != null ? row.quantity : row.qty) || 0);
    const returned = Number(row.returned_quantity) || 0;
    return qty - returned > 0;
  }

  /**
   * من سطر الفاتورة (GET invoice/<رقم> — item_type='repair_part') لحسبة المرتجع.
   * أسماء الحقول هناك: sale_id=repair_parts_pos_sales.id · price=total_price ·
   * paid_now=paid_amount · quantity · returned_quantity · refund_amount.
   */
  function returnBasis(item, dp) {
    const totalQty = Math.abs(Number(item && item.quantity) || 1);
    const returnedQty = Number(item && item.returned_quantity) || 0;
    const remainingQty = Math.max(0, totalQty - returnedQty);
    // ⚠️ نفس `Number(item.paid_amount || item.total_price || 0)` في السيرفر بالحرف
    const base = Number((item && (item.paid_now || item.price)) || 0);
    const unitPrice = totalQty > 0 ? base / totalQty : 0;
    const alreadyRefunded = Number(item && item.refund_amount) || 0;
    // سقف المتبقي: قيمة الكمية المتبقية، ومايعديش اللي اتدفع ناقص اللي اترجع قبل كده
    const remainingRefund = roundTo(Math.max(0, Math.min(unitPrice * remainingQty, base - alreadyRefunded)), dp);
    return { totalQty, returnedQty, remainingQty, unitPrice, remainingRefund };
  }

  /** المبلغ الافتراضي لكمية معيّنة — سعر الوحدة × الكمية، بسقف المتبقي */
  function refundForQty(basis, qty, dp) {
    const q = Math.max(1, Math.min(Math.floor(Number(qty) || 1), basis.remainingQty || 1));
    return roundTo(Math.min(basis.unitPrice * q, basis.remainingRefund), dp);
  }

  /**
   * خيارات openInlineReturn لسطر قطعة الغيار. بيرجّع { error } لو السطر
   * مش قابل للإرجاع (اترجع من جهاز تاني بعد ما الصفحة اتحمّلت مثلاً).
   */
  function inlineReturnOptions(invoiceNumber, item, dp) {
    if (!invoiceNumber) return { error: 'رقم الفاتورة غير متوفر لهذه العملية' };
    if (!item) return { error: 'القطعة مش موجودة في الفاتورة' };
    if (item.status === 'returned') return { error: 'القطعة دي اترجعت بالكامل بالفعل' };
    const basis = returnBasis(item, dp);
    if (basis.remainingQty <= 0) return { error: 'تم إرجاع كل الكمية بالفعل' };
    return {
      invoice_number: invoiceNumber,
      // ⚠️ السيرفر بيدوّر بـ`r.id === sale_id` (مساواة صارمة) — لازم رقم مش نص
      sale_id: Number(item.sale_id),
      item_type: 'repair_part',
      item_name: item.item_name || 'قطعة غيار',
      max_qty: basis.remainingQty,
      unit_price: basis.unitPrice,
      default_refund: refundForQty(basis, basis.remainingQty, dp),
      max_refund: basis.remainingRefund,
      payment_method: item.payment_method,
    };
  }

  const api = { canReturnSales, isReturnableRow, returnBasis, refundForQty, inlineReturnOptions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ElosRepairPartReturn = api;
})(typeof window !== 'undefined' ? window : globalThis);

