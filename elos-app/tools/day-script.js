'use strict';

/**
 * يوم العمل — سيناريو واحد يستعمله الاختبار والبذر معًا.
 *
 * **لماذا ملف مشترك.** لو كتب الاختبار خطواته بنفسه وكتب البذر خطواته بنفسه،
 * لكانت اللقطة على شاشةٍ تختلف عن الشاشة التي يفحصها الاختبار. هنا دالة
 * واحدة: `t161` يشغّلها على قاعدة مؤقتة، و`tools/seed-phase14.js` يشغّلها
 * على قاعدة القرص قبل التقاط الصور. نفس الخطوات، نفس الأرقام.
 *
 * الخطوات السبع، بهذا الترتيب:
 *   ١ فتح شفت (رصيد افتتاحي ١٠٠٠)
 *   ٢ بيع جهاز (١١٥٠٠، مدفوع كاملًا)
 *   ٣ بيع إكسسوار (٢ × ٤٠ = ٨٠)
 *   ٤ مرتجع الجهاز (١١٥٠٠ كاملًا، يعود للمخزون)
 *   ٥ توريد مخزون (١٠ × ١٨ = ١٨٠)
 *   ٦ مصروف تشغيلي (٢٥٠)
 *   ٧ تقفيل الشفت
 *
 * `opts.skip` مجموعة أسماء خطوات تُتخطّى، و`opts.delta` إزاحة بوحدة على
 * مبلغ خطوة. الاثنان موجودان لجدول الطفرات في t161: السيناريو نفسه يُشغَّل
 * ناقصًا خطوة أو بمبلغ مُزاح، ويجب أن **يفشل** الفحص. بلا هذه الوسائط كان
 * «الفحص يكشف الخطأ» ادّعاءً لا قياسًا.
 */

const OPENING_CASH = 1000;
const DEVICE_PRICE = 11500;
const ACCESSORY_QTY = 2;
const ACCESSORY_PRICE = 40;
const PURCHASE_QTY = 10;
const PURCHASE_COST = 18;
const EXPENSE = 250;

/**
 * @param {{day: object, slice: object, devices: object, returns: object}} ctx
 * @param {{skip?: Set<string>, delta?: object}} [opts]
 */
function runDay(ctx, opts = {}) {
  const { day, slice, devices, returns } = ctx;
  const skip = opts.skip || new Set();
  const delta = opts.delta || {};
  const d = (k) => Number(delta[k] || 0);
  const out = {};

  // ١ — فتح الشفت
  if (!skip.has('open')) {
    out.shift = day.openShift({
      openingCash: OPENING_CASH + d('open'),
      username: 'owner',
      userId: 1,
    });
  }

  // ٢ — بيع جهاز
  if (!skip.has('sellDevice')) {
    out.deviceSale = devices.sellDevice({
      deviceId: ctx.deviceId,
      sellPrice: DEVICE_PRICE + d('sellDevice'),
      paidNow: DEVICE_PRICE + d('sellDevice'),
      paymentMethod: 'cash',
      clientId: ctx.clientId,
    });
  }

  // ٣ — بيع إكسسوار
  if (!skip.has('sellAccessory')) {
    out.accessorySale = slice.createSale({
      itemId: ctx.accessoryId,
      quantity: ACCESSORY_QTY,
      unitPrice: ACCESSORY_PRICE + d('sellAccessory'),
      paymentMethod: 'cash',
      clientId: ctx.clientId,
    });
  }

  // ٤ — مرتجع الجهاز (كامل، ويعود للمخزون)
  if (!skip.has('returnDevice')) {
    const invoice = out.deviceSale ? out.deviceSale.invoiceNumber : ctx.deviceInvoice;
    const found = returns.lookupInvoice(invoice);
    out.deviceReturn = returns.createDeviceReturn({
      saleId: out.deviceSale ? out.deviceSale.saleId : ctx.deviceSaleId,
      refundAmount: DEVICE_PRICE + d('returnDevice'),
      reason: 'عيب مصنع',
      openQtySeen: found.openQty,
    });
  }

  // ٥ — توريد مخزون
  if (!skip.has('purchase')) {
    out.purchase = day.purchaseStock({
      shiftId: out.shift ? out.shift.shiftId : null,
      itemId: ctx.accessoryId,
      quantity: PURCHASE_QTY,
      unitCost: PURCHASE_COST + d('purchase'),
      paymentMethod: 'cash',
      // النوع من الطلب، لا افتراض: الإكسسوار `purchase` وقطع الغيار `in`
      // (`js/item-purchases-adapter.js:100`). بلا هذا يقع التوريد في فرع
      // «حركة كمية فقط» فلا خزنة ولا مورد ولا تحديث تكلفة — أي توريد بلا
      // أثر مالي، وهو نصف العملية.
      type: 'purchase',
    });
  }

  // ٦ — مصروف تشغيلي
  if (!skip.has('expense')) {
    out.expense = day.recordExpense({
      shiftId: out.shift ? out.shift.shiftId : null,
      amount: EXPENSE + d('expense'),
      category: 'operating_expense',
      note: 'كهرباء',
      userId: 1,
      username: 'owner',
    });
  }

  // ٧ — تقفيل الشفت. النقد الفعلي = المتوقع (لا عجز ولا زيادة).
  //    `expectedCash` هي التعريف الوحيد — لا نسخة ثانية هنا.
  if (!skip.has('close')) {
    if (!out.shift) throw new Error('لا شفت مفتوح لتقفيله');
    const expected = day.expectedCash(out.shift.shiftId);
    out.close = day.closeShift({
      shiftId: out.shift.shiftId,
      actualCash: expected + d('close'),
      notes: 'تقفيل اليوم',
    });
  }

  return out;
}

module.exports = {
  runDay,
  OPENING_CASH, DEVICE_PRICE, ACCESSORY_QTY, ACCESSORY_PRICE,
  PURCHASE_QTY, PURCHASE_COST, EXPENSE,
};
