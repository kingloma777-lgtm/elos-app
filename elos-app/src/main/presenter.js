'use strict';

/**
 * العارض — كل ما يُعرض على الشاشة يُصاغ هنا، في العملية الرئيسية.
 *
 * السبب: الواجهة لا تحسب ولا تقرّب. لو صاغت `toFixed(2)` لكانت هي من يقرّر
 * عدد المنازل العشرية، ولكانت أول من يخطئ عندما تتغير العملة إلى الدينار
 * الكويتي بثلاثة منازل. الصياغة هنا تقرأ نفس `dp` الذي يقرأه الـbackend.
 *
 * لا منطق أعمال في هذا الملف: لا جمع، لا خصم، لا تحقق. مدخلاته نتائج
 * الـbackend كما هي، ومخرجاته نصوص وأعداد جاهزة للعرض فقط.
 */

const { roundMoney } = require('../backend/money');
const { DEVICE_STATUS_LABELS } = require('../backend/inventory');

/** مبلغ كنص بمنازل العملة. القيمة الغائبة تُعرض «—» لا صفرًا كاذبًا. */
function money(x, dp) {
  if (x === null || x === undefined || x === '') return '—';
  const n = Number(x);
  if (!Number.isFinite(n)) return '—';
  return roundMoney(n, dp).toFixed(dp);
}

/** حالة الشاشات الثلاث المشتركة: الأصناف، الدرج، التقرير. */
function appState(state, dp) {
  return {
    dp,
    items: state.items.map((it) => ({
      id: Number(it.id),
      name: it.name,
      stock: Number(it.quantity),
      salePrice: Number(it.salePrice),
      salePriceText: money(it.salePrice, dp),
      // التسمية تُبنى هنا لا في الواجهة: الواجهة لا تجمع نصوصًا ولا أرقامًا
      label: `${it.name} — المتاح ${it.quantity}`,
    })),
    drawer: {
      balance: state.cashBalance,
      text: money(state.cashBalance, dp),
    },
    report: {
      count: state.report.count,
      total: state.report.total,
      totalText: money(state.report.total, dp),
      summary: `الإجمالي ${money(state.report.total, dp)} · ${state.report.count} فاتورة`,
      invoices: state.report.invoices.map((r) => ({
        invoiceNumber: r.invoiceNumber,
        itemName: r.itemName,
        quantity: r.quantity,
        unitPriceText: money(r.unitPrice, dp),
        totalText: money(r.total, dp),
        createdAt: r.createdAt,
      })),
    },
    counter: state.counter,
  };
}

/** نتيجة البيع — كل حقل رقمي هنا جاء من `createSale`. */
function sale(r, dp) {
  return {
    duplicate: r.duplicate === true,
    invoiceNumber: r.invoiceNumber,
    saleId: r.saleId,
    itemId: r.itemId,
    itemName: r.itemName,
    clientId: r.clientId || null,
    clientName: r.clientName || null,
    quantity: r.quantity,
    unitPrice: r.unitPrice,
    unitPriceText: money(r.unitPrice, dp),
    total: r.total,
    totalText: money(r.total, dp),
    stockBefore: r.quantityBefore,
    stockAfter: r.quantityAfter,
    drawerBefore: r.drawerBefore,
    drawerBeforeText: money(r.drawerBefore, dp),
    drawerAfter: r.drawerAfter,
    drawerAfterText: money(r.drawerAfter, dp),
    walletId: r.walletId,
    cashEntryId: r.cashEntryId,
  };
}

/** البيعة كما تُعرض قبل المرتجع — من `findSaleByInvoice` أو شقيقتها للجهاز. */
function lookup(r, dp) {
  // الجهاز له نفس الحقول بوسم واحد: «الصنف» يحمل تسمية الجهاز، والسقفان
  // يصيران رقمًا واحدًا (المتبقي من المدفوع) لأن الوحدة واحدة. الشاشة لا
  // تعرف الفرق إلا من `kind`، ولا تحسب شيئًا في الحالتين.
  if (r.kind === 'device') {
    return {
      kind: 'device',
      saleId: r.saleId,
      invoiceNumber: r.invoiceNumber,
      accessoryName: r.label,
      imei1: r.imei1,
      stock: null,
      totalQty: r.totalQty,
      returnedQty: r.alreadyRefunded > 0 ? 1 : 0,
      openQty: r.openQty,
      unitPrice: r.sellPrice,
      unitPriceText: money(r.sellPrice, dp),
      paidTotal: r.paidTotal,
      paidText: money(r.paidTotal, dp),
      alreadyRefunded: r.alreadyRefunded,
      refundedText: money(r.alreadyRefunded, dp),
      unitCap: r.refundable,
      unitCapText: money(r.refundable, dp),
      unitCapLabel: 'المتبقي من المدفوع',
      invoiceCap: r.refundable,
      invoiceCapText: money(r.refundable, dp),
      invoiceCapLabel: 'سقف الفاتورة',
      capNote: null,
      drawerBalance: r.drawerBalance,
      drawerText: money(r.drawerBalance, dp),
      status: r.status,
      deviceStatus: r.deviceStatus,
      canReturn: r.canReturn,
    };
  }

  return {
    kind: 'accessory',
    saleId: r.saleId,
    invoiceNumber: r.invoiceNumber,
    accessoryName: r.accessoryName,
    stock: r.stock,
    totalQty: r.totalQty,
    returnedQty: r.returnedQty,
    openQty: r.openQty,
    unitPrice: r.unitPrice,
    unitPriceText: money(r.unitPrice, dp),
    paidTotal: r.paidTotal,
    paidText: money(r.paidTotal, dp),
    alreadyRefunded: r.alreadyRefunded,
    refundedText: money(r.alreadyRefunded, dp),
    // سقفان بوسمين، لأن الكاشير يحتاج أن يعرف أيّهما يحكم طلبه:
    // الوحدة الواحدة، وكل ما تبقّى في الفاتورة. الـbackend يقصّ على
    // الكمية المطلوبة، وهو ما يقع بينهما — ولا تحسبه الشاشة.
    unitCap: r.unitCap,
    unitCapText: money(r.unitCap, dp),
    unitCapLabel: 'سقف الوحدة',
    invoiceCap: r.invoiceCap,
    invoiceCapText: money(r.invoiceCap, dp),
    invoiceCapLabel: 'سقف الفاتورة (كل المتاح)',
    // سبب نقص سقف الوحدة عن سعرها — جملة كاملة من هنا، والشاشة تضعها كما هي.
    // تظهر فقط عند وجود سبب؛ وإلا فهي null والخلية تبقى مخفية.
    // وبعد تصحيح النموذج: لا تظهر إلا مع openQty > 0، لأن السبب نفسه يعني
    // أن شيئًا لم يُسترد كاملًا — أي أن هناك ما يمكن إرجاعه.
    capNote: r.unitCapBelowPrice
      ? `أُعيد من هذه الفاتورة ${money(r.alreadyRefunded, dp)} سابقًا — سقف هذه الوحدة ${money(r.unitCap, dp)} لا ${money(r.unitPrice, dp)}`
      : null,
    drawerBalance: r.drawerBalance,
    drawerText: money(r.drawerBalance, dp),
    status: r.status,
    canReturn: r.canReturn,
  };
}

/** نتيجة المرتجع — كل حقل رقمي هنا جاء من `createReturn` أو شقيقتها للجهاز. */
function ret(r, dp) {
  const isDevice = r.kind === 'device';
  return {
    kind: r.kind,
    returnInvoiceNumber: r.returnInvoiceNumber,
    invoiceNumber: r.invoiceNumber,
    itemName: isDevice ? r.label : r.accessoryName,
    quantity: isDevice ? 1 : r.quantity,
    totalQuantity: isDevice ? 1 : r.totalQuantity,
    returnedQuantity: isDevice ? 1 : r.returnedQuantity,
    availableAfter: r.availableAfter,
    refundAmount: r.refundAmount,
    refundText: money(r.refundAmount, dp),
    // المال الذي لم يُسترد بعد. صفر = الفاتورة أُغلقت. لا «رسوم» في هذا
    // النموذج: الفرق ليس غرامة، بل مال ما زال مستحقًا (resolveRefund).
    refundableAfter: r.refundableAfter,
    refundableAfterText: money(r.refundableAfter, dp),
    stockBefore: isDevice ? null : r.quantityBefore,
    stockAfter: isDevice ? null : r.quantityAfter,
    stockBeforeText: isDevice ? '—' : String(r.quantityBefore),
    stockAfterText: isDevice ? '—' : String(r.quantityAfter),
    deviceStatus: isDevice ? r.deviceStatus : null,
    deviceStatusText: isDevice ? 'عاد إلى المخزون' : null,
    drawerBefore: r.drawerBalanceBefore,
    drawerBeforeText: money(r.drawerBalanceBefore, dp),
    drawerAfter: r.drawerBalanceAfter,
    drawerAfterText: money(r.drawerBalanceAfter, dp),
    status: r.status,
    walletId: r.walletId,
  };
}

/** الدفتر — صفوف `cash_ledger` كما هي، بمحفظتها ومرجعها. */
function ledger(result, dp) {
  return {
    date: result.date,
    today: result.today,
    fallback: result.fallback === true,
    // التاريخ يُكتب على الشاشة صراحةً، ومعه سبب كونه ليس اليوم
    dateLabel: result.fallback === true ? `${result.date} — آخر يوم فيه حركة` : result.date,
    rows: result.rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      kindLabel: r.kind === 'in' ? 'دخل' : 'خروج',
      amount: r.amount,
      amountText: money(r.amount, dp),
      ref: r.ref,
      note: r.note,
      walletId: r.walletId,
      walletName: r.walletName,
      walletType: r.walletType,
      at: r.at,
    })),
    totals: {
      count: result.totals.count,
      in: result.totals.in,
      inText: money(result.totals.in, dp),
      out: result.totals.out,
      outText: money(result.totals.out, dp),
      net: result.totals.net,
      netText: money(result.totals.net, dp),
      summary: `داخل ${money(result.totals.in, dp)} · خارج ${money(result.totals.out, dp)} · الصافي ${money(result.totals.net, dp)} · ${result.totals.count} قيد`,
    },
  };
}

/**
 * نتيجة بيع الجهاز — كل رقم من `sellDevice`، والتنسيق هنا وحده.
 * `profit` هو ربح الأصل (db.js:6268): الصافي − الضريبة − لقطة التكلفة.
 */
function deviceSale(r, dp) {
  return {
    saleId: r.saleId,
    invoiceNumber: r.invoiceNumber,
    deviceId: r.deviceId,
    label: r.label,
    // العميل لقطة من `clients` وقت البيع، وقد يكون لا شيء
    clientId: r.clientId || null,
    clientName: r.clientName || null,
    sellPrice: r.sellPrice,
    sellPriceText: money(r.sellPrice, dp),
    discount: r.discount,
    discountText: money(r.discount, dp),
    net: r.net,
    netText: money(r.net, dp),
    paid: r.paid,
    paidText: money(r.paid, dp),
    due: r.due,
    dueText: money(r.due, dp),
    vatAmount: r.vatAmount,
    vatText: money(r.vatAmount, dp),
    costAtSale: r.costAtSale,
    costAtSaleText: money(r.costAtSale, dp),
    profit: r.profit,
    profitText: money(r.profit, dp),
    paymentMethod: r.paymentMethod,
    walletId: r.walletId,
    walletType: r.walletType,
    cashEntryId: r.cashEntryId,
    deviceStatus: r.deviceStatus,
    // الشاشة تعرض نصًّا: الحالة الخام تبقى للاختبارات، والوسم للعين
    deviceStatusLabel: DEVICE_STATUS_LABELS[r.deviceStatus] || r.deviceStatus,
  };
}

/** قائمة الأجهزة المتاحة — التسمية والسعر نصًّا، والشاشة لا تصوغ شيئًا */
function deviceList(rows, dp) {
  return {
    devices: rows.map((r) => ({
      id: r.deviceId,
      // label هو ما يُعرض في القائمة: الجهاز وسعره، كلاهما جاهز
      label: `${r.label} — ${money(r.salePrice, dp)}`,
      name: r.label,
      condition: r.condition,
      imei1: r.imei1,
      price: r.salePrice,
      priceText: money(r.salePrice, dp),
    })),
  };
}

// ── المخزون ────────────────────────────────────────────────────────

/**
 * جدول المخزون الموحّد — الجهاز والإكسسوار في شكل واحد.
 * `optionLabel` هو ما يقرأه الكاشير في قائمة الاختيار داخل شاشة البيع:
 * الاسم والسعر والمتاح، كلها نصوص جاهزة.
 */
function inventoryList(res, dp) {
  return {
    kind: res.kind,
    count: res.rows.length,
    rows: res.rows.map((r) => ({
      kind: r.kind,
      kindLabel: r.kind === 'device' ? 'جهاز' : 'إكسسوار',
      id: r.id,
      label: r.label,
      detail: r.detail,
      imei: r.imei1 || '—',
      price: r.price,
      priceText: money(r.price, dp),
      quantity: r.quantity,
      stock: r.stock,
      stockLabel: r.stockLabel,
      // سطر الاختيار: الجهاز وحدة واحدة فلا «المتاح 1»، والإيمي هو ما
      // يفرّق وحدتين متطابقتين على الرف. الإكسسوار يذكر المتاح لأنه كمية.
      optionLabel: r.kind === 'device'
        ? `${r.label} — ${money(r.price, dp)}${r.imei1 ? ` — ${r.imei1}` : ''}`
        : `${r.label} — ${money(r.price, dp)} — المتاح ${r.quantity}`,
    })),
  };
}

// ── العملاء ────────────────────────────────────────────────────────
// وسوم الفئة والنوع نصوص، ومكانها هنا لا في الشاشة: الشاشة تضع ما يصل.

const CLIENT_CATEGORY_LABELS = { regular: 'عادي', vip: 'VIP', new: 'جديد' };
const CLIENT_TYPE_LABELS = { sales: 'مبيعات', repair: 'صيانة', both: 'الاثنان' };

/** صف قائمة — نفس أعمدة قائمتهم: الاسم والهاتف والعنوان والرصيد والفواتير */
function clientRow(c, dp) {
  return {
    id: c.clientId,
    name: c.name,
    phone: c.phone || '—',
    address: c.address || '—',
    category: c.category,
    categoryLabel: CLIENT_CATEGORY_LABELS[c.category] || c.category,
    clientType: c.clientType,
    clientTypeLabel: CLIENT_TYPE_LABELS[c.clientType] || c.clientType,
    balance: c.balance,
    balanceText: money(c.balance, dp),
    invoiceCount: c.invoiceCount,
    visitCount: c.visitCount,
    createdAt: c.createdAt,
    lastActivity: c.lastActivity,
    // سطر بحث جاهز: الشاشة لا تجمع نصوصًا لتبحث
    searchText: `${c.name} ${c.phone || ''} ${c.address || ''}`,
  };
}

function clientList(rows, dp) {
  return {
    clients: rows.map((c) => clientRow(c, dp)),
    count: rows.length,
  };
}

/** عميل واحد — وفواتيره بنوعها ومبالغها مصوغة */
function clientOne(c, dp) {
  return {
    ...clientRow(c, dp),
    notes: c.notes || '—',
    openingBalance: c.openingBalance,
    openingBalanceText: money(c.openingBalance, dp),
    creditLimit: c.creditLimit,
    creditLimitText: money(c.creditLimit, dp),
    invoices: (c.invoices || []).map((inv) => ({
      invoiceNumber: inv.invoiceNumber,
      kind: inv.kind,
      kindLabel: inv.kind === 'device' ? 'جهاز' : 'إكسسوار',
      createdAt: inv.createdAt,
      total: inv.total,
      totalText: money(inv.total, dp),
      paid: inv.paid,
      paidText: money(inv.paid, dp),
      status: inv.status,
      statusLabel: inv.status === 'returned' ? 'مُرتجعة' : inv.status === 'completed' ? 'مكتملة' : inv.status,
    })),
    invoiceCount: c.invoiceCount,
  };
}

module.exports = {
  money, appState, sale, lookup, ret, ledger, deviceSale, deviceList,
  clientRow, clientList, clientOne, inventoryList,
};
