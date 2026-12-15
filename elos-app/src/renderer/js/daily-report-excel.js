/**
 * daily-report-excel.js — صفوف التقرير اليومي في مكان واحد + شيتات الـExcel.
 *
 * طلب عميل: «آخر اليوم عايز أطلع بيانات الأجهزة والفلوس من التقرير: أسماء
 * العملاء والموردين، السيريال، المساحة، البطارية — مفيش حاجة منهم في التقارير».
 *
 * الملف ده بيعمل حاجتين، الاتنين من غير DOM ولا XLSX (متغطّيين بـ
 * tests/daily-report-excel.test.js):
 *   • buildModel(src, opts): بياخد الصفوف اللي التقرير جابها وفلترها
 *     ويطلّع صفوف موحّدة (مبيعات/مشتريات/صيانة/خزينة/مصروفات) + الـKPIs.
 *     الشاشة والطباعة والـPDF والـExcel كلهم بيقروا من النموذج ده — فالرقم
 *     في الملف هو هو اللي على الشاشة.
 *   • buildSheets(model): شيتات الـExcel بنفس شكل تصدير المخزن
 *     (renderer/js/stock-excel.js → writeSheets بيكتبها).
 */
(function (root) {
  'use strict';

  const SE = (typeof module !== 'undefined' && module.exports)
    ? require('./stock-excel.js')
    : (root && root.ElosStockExcel);

  const COND = Object.assign({ refurbished: 'مجدد' }, SE ? SE.COND_LABELS : {});
  const KIND_LABEL = { device: 'جهاز', accessory: 'إكسسوار', part: 'قطعة غيار' };
  const PAY_LABEL = {
    cash: 'كاش', mobile_wallet: 'محفظة', wallet: 'محفظة', transfer: 'تحويل', bank: 'بنك', card: 'فيزا',
    visa: 'فيزا', deferred: 'آجل', credit: 'آجل', installment: 'تقسيط', mixed: 'متعدد', split: 'متعدد',
  };
  const WALLET_LABEL = { cash: 'كاش', mobile_wallet: 'محفظة', bank: 'بنك' };
  // نفس تسميات جدول «حركات الصندوق» في reports-daily.js
  const TX_LABEL = {
    expense: 'مصروف', sale: 'بيع', purchase: 'شراء', deposit: 'إيداع', withdrawal: 'سحب',
    internal_transfer: 'تحويل داخلي', transfer: 'تحويل', repair_payment: 'دفعة صيانة',
  };
  // أنواع سجل الهالك (راوت damaged-items → item_type)
  const DAMAGED_KIND = { device: 'جهاز', accessory: 'إكسسوار', repair_part: 'قطعة غيار' };
  const RESULT_LABEL = { repaired: 'تم التصليح', not_repaired: 'لم يتم التصليح', refused: 'العميل رفض الإصلاح' };

  const num = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
  const f = (v) => parseFloat(v) || 0;
  const txt = (v) => (v == null ? '' : String(v).trim());
  const first = (...vals) => { for (const v of vals) { const s = txt(v); if (s) return s; } return ''; };
  const defaultTime = (s) => { const m = /[T ](\d{2}:\d{2})/.exec(txt(s)); return m ? m[1] : ''; };
  const payLabel = (v) => { const s = txt(v); return PAY_LABEL[s.toLowerCase()] || s; };
  const condLabel = (v) => { const s = txt(v); return COND[s.toLowerCase()] || s; };

  /** خانات المواصفات المشتركة بين صف البيع وصف الشراء (من صف الجهاز نفسه) */
  function deviceFields(d, o) {
    const batt = Number(d.battery_health);
    const cyc = (d.battery_cycles === null || d.battery_cycles === undefined || d.battery_cycles === '') ? NaN : Number(d.battery_cycles);
    return {
      name: first(d.model, d.device_model, d.name) || '-',
      spec: o.specLine ? txt(o.specLine(d)) : '',
      imei1: txt(d.imei1), imei2: txt(d.imei2),
      storage: txt(d.storage), ram: txt(d.ram), color: txt(d.color), condition: condLabel(d.condition),
      battery: Number.isFinite(batt) && batt > 0 ? batt : '',
      cycles: Number.isFinite(cyc) && cyc > 0 ? Math.round(cyc) : '',
      code: txt(d.short_code), category: txt(d.type),
    };
  }

  /**
   * صفوف راوت damaged-items → الصف الموحّد اللي النموذج بياخده في src.damaged.
   * (هالك قطع التذاكر لسه مش في الراوت ده — لما database يعمل راوته يتحوّل لنفس الشكل
   *  ويتضاف لنفس المصفوفة من reports-daily.js.)
   */
  function damagedRowsFromItems(items) {
    return (Array.isArray(items) ? items : []).map(x => ({
      created_at: x.created_at, kind_label: DAMAGED_KIND[x.item_type] || txt(x.item_type),
      name: first(x.item_name), qty: f(x.qty), unit_cost: f(x.unit_cost),
      loss: f(x.total_loss != null ? x.total_loss : f(x.qty) * f(x.unit_cost)),
      reason: txt(x.reason), where: txt(x.warehouse_name), by: txt(x.created_by),
    }));
  }

  /**
   * src: { date, soldDevices, accSales, rpPosSales, purchasedDevices, accPurchases, rpPurchases,
   *        devicePurchases (صفوف راوت purchases لليوم — للمورد/الزبون بتاع الجهاز),
   *        dayRepairs, cashflow, expenses, kpis,
   *        damaged (صفوف هالك موحّدة: created_at, kind_label, name, qty, unit_cost, loss, reason, where, by),
   *        kind ('day' الافتراضي | 'month')، label (اسم الشهر)، from/to (مدى الشهر) }
   * opts: { specLine(d), timeOf(dateStr), statusLabel(status), repairNet(ticket) }
   * الحسابات هنا **نفس** اللي كانت في جداول reports-daily.js بالحرف (السعر/التكلفة/الربح لكل صف).
   */
  function buildModel(src, opts) {
    const s = src || {};
    const o = opts || {};
    const timeOf = o.timeOf || defaultTime;
    const arr = (x) => (Array.isArray(x) ? x : []);

    // ═══ المبيعات ═══
    const sales = [];
    arr(s.soldDevices).forEach(d => {
      const price = f(d.sell_price), cost = f(d.purchase_cost);
      // 🧾 الضريبة داخلة في sell_price ومش ربح (مراجعة Codex #5)
      const profit = price - f(d.vat_amount) - cost;
      sales.push(Object.assign({ kind: 'device', kindLabel: KIND_LABEL.device }, deviceFields(d, o), {
        qty: 1, price: num(price), cost: num(cost), profit: num(profit),
        // الراوت بيرجّع اسم المشتري في customer_name/customer_phone (مش client_name/buyer_name)
        party: first(d.customer_name, d.client_name, d.buyer_name),
        phone: first(d.customer_phone, d.client_phone),
        invoice: txt(d.invoice_number), payment: payLabel(d.payment_method),
        seller: first(d.seller_name, d.username), at: d.sale_date, time: timeOf(d.sale_date),
      }));
    });
    arr(s.accSales).forEach(a => {
      const qty = Math.abs(f(a.quantity));
      const revenue = f(a.total_price) || (qty * f(a.unit_price));
      const cost = qty * f(a.purchase_price);
      sales.push({
        kind: 'accessory', kindLabel: KIND_LABEL.accessory, name: first(a.accessory_name, a.name) || '-',
        spec: [txt(a.category), txt(a.barcode) ? 'باركود ' + txt(a.barcode) : ''].filter(Boolean).join(' · '),
        imei1: '', imei2: '', storage: '', ram: '', color: '', condition: '', battery: '', cycles: '',
        code: txt(a.barcode), category: txt(a.category),
        qty, price: num(revenue), cost: num(cost), profit: num(revenue - cost),
        party: txt(a.client_name), phone: txt(a.client_phone),
        invoice: txt(a.invoice_number), payment: payLabel(a.payment_method),
        seller: first(a.seller_name, a.username), at: a.created_at, time: timeOf(a.created_at),
      });
    });
    arr(s.rpPosSales).forEach(r => {
      const revenue = f(r.total_price);
      const qty = f(r.quantity) || 1;
      const cost = f(r.cost_price) * qty;
      sales.push({
        kind: 'part', kindLabel: KIND_LABEL.part, name: first(r.part_name, r.name) || '-',
        spec: [txt(r.part_category), txt(r.part_sku) ? 'SKU ' + txt(r.part_sku) : ''].filter(Boolean).join(' · '),
        imei1: '', imei2: '', storage: '', ram: '', color: '', condition: '', battery: '', cycles: '',
        code: txt(r.part_sku), category: txt(r.part_category),
        qty, price: num(revenue), cost: num(cost), profit: num(revenue - cost),
        party: txt(r.client_name), phone: txt(r.client_phone),
        invoice: txt(r.invoice_number), payment: payLabel(r.payment_method),
        seller: first(r.seller_name, r.username), at: r.created_at, time: timeOf(r.created_at),
      });
    });

    // ═══ المشتريات ═══
    // المورد بتاع الجهاز من راوت inventory نفسه (supplier_name/phone من المورد المربوط، و
    // source_name المكتوب). الشراء من زبون مابيكتبش source_name ولا التليفون على الجهاز —
    // دول في سجل الشراء بس (راوت purchases)، فلسه بنكمّل منه.
    const purchByDevice = new Map();
    arr(s.devicePurchases).forEach(p => { if (p && p.device_id != null && !purchByDevice.has(Number(p.device_id))) purchByDevice.set(Number(p.device_id), p); });
    const purchases = [];
    arr(s.purchasedDevices).forEach(d => {
      const pr = purchByDevice.get(Number(d.id)) || {};
      const partyName = first(d.supplier_name, pr.supplier_name, pr.party_name, d.source_name, d.vendor_name);
      const source = first(d.source, pr.source_type);
      const sourceLabel = SE && SE.deviceSource ? SE.deviceSource({ source, source_name: partyName }) : (partyName || source);
      purchases.push(Object.assign({ kind: 'device', kindLabel: KIND_LABEL.device }, deviceFields(d, o), {
        qty: 1, cost: num(d.purchase_cost),
        party: partyName, phone: first(d.supplier_phone, pr.party_phone), source: sourceLabel,
        // ⚠️ invoice_number على صف الجهاز = فاتورة **البيع** لو اتباع، مش فاتورة الشراء
        //    (والشراء مالوش رقم فاتورة في الراوتات دي) — فالخانة فاضية للأجهزة
        invoice: '',
        at: d.purchase_date || d.created_at, time: timeOf(d.purchase_date || d.created_at),
      }));
    });
    arr(s.accPurchases).forEach(a => {
      const qty = Math.abs(f(a.quantity));
      const total = f(a.total_price) || (qty * f(a.unit_price));
      purchases.push({
        kind: 'accessory', kindLabel: KIND_LABEL.accessory, name: first(a.accessory_name, a.name) || '-',
        spec: [txt(a.category), txt(a.barcode) ? 'باركود ' + txt(a.barcode) : ''].filter(Boolean).join(' · '),
        imei1: '', imei2: '', storage: '', ram: '', color: '', condition: '', battery: '', cycles: '',
        code: txt(a.barcode), category: txt(a.category),
        qty, cost: num(total), party: txt(a.supplier_name), phone: '', source: txt(a.supplier_name),
        invoice: txt(a.invoice_number), at: a.created_at, time: timeOf(a.created_at),
      });
    });
    arr(s.rpPurchases).forEach(r => {
      // الراوت بيرجّع الكمية في `qty` — الجدول القديم كان بيقرا `quantity` فبيعرض 1 دايماً
      const qty = f(r.qty != null ? r.qty : r.quantity) || 1;
      purchases.push({
        kind: 'part', kindLabel: KIND_LABEL.part, name: first(r.part_name, r.name) || '-',
        spec: [txt(r.part_category), txt(r.part_sku) ? 'SKU ' + txt(r.part_sku) : '', txt(r.part_barcode) ? 'باركود ' + txt(r.part_barcode) : ''].filter(Boolean).join(' · '),
        imei1: '', imei2: '', storage: '', ram: '', color: '', condition: '', battery: '', cycles: '',
        code: first(r.part_barcode, r.part_sku), category: txt(r.part_category),
        qty, cost: num(f(r.total_cost) || f(r.total_price) || 0), party: txt(r.supplier_name), phone: '', source: txt(r.supplier_name),
        invoice: '', at: r.created_at, time: timeOf(r.created_at),
      });
    });

    // ═══ الصيانة (المُسلَّمة في اليوم) ═══
    const repairNet = o.repairNet || ((t) => f(t.total_cost != null ? t.total_cost : t.package_price));
    const repairs = arr(s.dayRepairs).map(r => {
      const total = num(repairNet(r));
      const paid = num(r.total_paid);
      const result = txt(r.repair_result);
      return {
        ticket: first(r.ticket_no, r.id), customer: txt(r.customer_name), phone: txt(r.customer_phone),
        device: first(r.device_model, r.device_brand, r.device_category) || '-',
        deviceFull: [txt(r.device_brand), txt(r.device_model)].filter(Boolean).join(' ') || first(r.device_category),
        imei: txt(r.imei_or_serial), issue: txt(r.issue_description),
        status: o.statusLabel ? txt(o.statusLabel(r.status)) : txt(r.status),
        result: RESULT_LABEL[result] || result, tech: txt(r.assigned_tech_name),
        total, paid, remaining: num(Math.max(0, total - paid)),
      };
    });

    // ═══ الخزينة ═══
    const walletOf = (t) => first(t.wallet_name, WALLET_LABEL[txt(t.wallet_type)] || t.wallet_type, t.payment_method);
    const cashflow = arr(s.cashflow).map(t => {
      const amount = num(f(t.amount));
      const isIn = (t.type === 'deposit' || t.type === 'sale' || t.type === 'repair_payment');
      const typeLabel = TX_LABEL[t.type] || txt(t.type) || '-';
      return {
        isIn, typeLabel, category: txt(t.category), description: first(t.description, t.note, t.notes) || typeLabel,
        wallet: walletOf(t), amount, in: isIn ? amount : 0, out: isIn ? 0 : amount,
        at: t.created_at, time: timeOf(t.created_at),
      };
    });
    const expenses = arr(s.expenses).map(t => ({
      description: first(t.description, t.note, t.notes) || '-', amount: num(Math.abs(f(t.amount))),
      wallet: walletOf(t), category: txt(t.category), at: t.created_at, time: timeOf(t.created_at),
    }));

    // ═══ الهالك (بند معروض لوحده — مش داخل في صافي الربح) ═══
    const damaged = arr(s.damaged).map(x => ({
      kindLabel: first(x.kind_label, x.kindLabel), name: first(x.name, x.item_name) || '-',
      qty: f(x.qty), unitCost: num(x.unit_cost), loss: num(x.loss != null ? x.loss : f(x.qty) * f(x.unit_cost)),
      reason: txt(x.reason), where: txt(x.where), by: txt(x.by),
      at: first(x.created_at, x.at), time: timeOf(first(x.created_at, x.at)),
    }));

    return { date: s.date || '', kind: s.kind === 'month' ? 'month' : 'day', label: s.label || '', from: s.from || '', to: s.to || '',
      damaged, sales, purchases, repairs, cashflow, expenses, kpis: Object.assign({}, s.kpis || {}) };
  }

  // ═══════════════════ الشيتات ═══════════════════
  // نفس اتفاقية buildSheet في stock-excel.js: عمود «م» أول، والتاني بيشيل عنوان الإجمالي،
  // c.total = إجمالي العمود في سطر الإجماليات.
  const sumOf = (list, key) => num(list.reduce((s, x) => s + (Number(x[key]) || 0), 0));
  const SALES_COLS = [
    { h: 'النوع', v: r => r.kindLabel }, { h: 'الصنف', v: r => r.name },
    { h: 'IMEI 1', v: r => r.imei1, text: true }, { h: 'IMEI 2', v: r => r.imei2, text: true },
    { h: 'الباركود', v: r => r.code, text: true },
    { h: 'السعة', v: r => r.storage }, { h: 'الرام', v: r => r.ram }, { h: 'اللون', v: r => r.color },
    { h: 'الحالة', v: r => r.condition }, { h: 'البطارية %', v: r => r.battery }, { h: 'دورات الشحن', v: r => r.cycles },
    { h: 'الكمية', v: r => r.qty, total: l => sumOf(l, 'qty') },
    { h: 'سعر البيع', v: r => r.price, money: true, total: l => sumOf(l, 'price') },
    { h: 'التكلفة', v: r => r.cost, money: true, total: l => sumOf(l, 'cost') },
    { h: 'الربح', v: r => r.profit, money: true, total: l => sumOf(l, 'profit') },
    { h: 'العميل', v: r => r.party }, { h: 'تليفون العميل', v: r => r.phone, text: true },
    { h: 'رقم الفاتورة', v: r => r.invoice, text: true }, { h: 'طريقة الدفع', v: r => r.payment },
    { h: 'البائع', v: r => r.seller }, { h: 'الوقت', v: r => r.time },
  ];
  const PURCH_COLS = [
    { h: 'النوع', v: r => r.kindLabel }, { h: 'الصنف', v: r => r.name },
    { h: 'IMEI 1', v: r => r.imei1, text: true }, { h: 'IMEI 2', v: r => r.imei2, text: true },
    { h: 'الباركود', v: r => r.code, text: true },
    { h: 'السعة', v: r => r.storage }, { h: 'الرام', v: r => r.ram }, { h: 'اللون', v: r => r.color },
    { h: 'الحالة', v: r => r.condition }, { h: 'البطارية %', v: r => r.battery }, { h: 'دورات الشحن', v: r => r.cycles },
    { h: 'الكمية', v: r => r.qty, total: l => sumOf(l, 'qty') },
    { h: 'التكلفة', v: r => r.cost, money: true, total: l => sumOf(l, 'cost') },
    { h: 'المورد / المصدر', v: r => r.source || r.party }, { h: 'التليفون', v: r => r.phone, text: true },
    { h: 'رقم الفاتورة', v: r => r.invoice, text: true }, { h: 'الوقت', v: r => r.time },
  ];
  const REPAIR_COLS = [
    { h: 'رقم التذكرة', v: r => r.ticket, text: true }, { h: 'العميل', v: r => r.customer },
    { h: 'التليفون', v: r => r.phone, text: true }, { h: 'الجهاز', v: r => r.deviceFull || r.device },
    { h: 'IMEI / السيريال', v: r => r.imei, text: true }, { h: 'المشكلة', v: r => r.issue },
    { h: 'الحالة', v: r => r.status }, { h: 'النتيجة', v: r => r.result }, { h: 'الفني', v: r => r.tech },
    { h: 'الإجمالي', v: r => r.total, money: true, total: l => sumOf(l, 'total') },
    { h: 'المدفوع', v: r => r.paid, money: true, total: l => sumOf(l, 'paid') },
    { h: 'الباقي', v: r => r.remaining, money: true, total: l => sumOf(l, 'remaining') },
  ];
  const CASH_COLS = [
    { h: 'الوقت', v: r => r.time }, { h: 'النوع', v: r => r.typeLabel }, { h: 'الاتجاه', v: r => (r.isIn ? 'داخل' : 'خارج') },
    { h: 'التصنيف', v: r => r.category }, { h: 'البيان', v: r => r.description }, { h: 'المحفظة', v: r => r.wallet },
    { h: 'داخل', v: r => r.in, money: true, total: l => sumOf(l, 'in') },
    { h: 'خارج', v: r => r.out, money: true, total: l => sumOf(l, 'out') },
  ];

  function tableSheet(sheet, unit, cols, list, title) {
    const headers = ['م'].concat(cols.map(c => c.h));
    const rows = list.map((r, i) => [i + 1].concat(cols.map(c => c.v(r))));
    const totalsRow = [''].concat(cols.map((c, i) =>
      i === 0 ? `الإجمالي (${list.length} ${unit})` : (c.total ? c.total(list) : '')));
    const moneyCols = [], textCols = [];
    cols.forEach((c, i) => { if (c.money) moneyCols.push(i + 1); if (c.text) textCols.push(i + 1); });
    return { sheet, title, headers, rows, totalsRow, moneyCols, textCols };
  }

  /** «ملخص»: البند | المبلغ | العدد/ملاحظة — نفس كروت التقرير بالظبط */
  function summarySheet(k, title) {
    const rows = [
      ['إجمالي المبيعات', num(k.salesRevenue), `${k.salesCount || 0} عملية بيع`],
      ['تكلفة المبيعات', num(k.salesCost), ''],
      ['ربح المبيعات', num(k.salesProfit), ''],
      ['إيراد الصيانة (المُسلَّمة)', num(k.repairsRevenue), `${k.repairsDelivered || 0} تذكرة مُسلَّمة`
        + (k.repairsOpened ? ` · ${k.repairsOpened} استلام جديد` : '')],
      ['ربح الصيانة', num(k.repairsProfit), ''],
      ['صافي الربح', num(k.dayProfit), `هامش ${k.profitMargin != null ? k.profitMargin : 0}%`],
      ['إجمالي المشتريات', num(k.purchasesCost), `${k.purchasesCount || 0} عملية شراء`],
      ['المصروفات', num(k.expenses), `${k.expensesCount || 0} مصروف`],
      ['داخل الخزينة', num(k.cashIn), ''],
      ['خارج الخزينة', num(k.cashOut), ''],
      ['صافي التدفق النقدي', num(k.netCashflow), ''],
      ['الهالك (إجمالي الخسارة)', num(k.damagedLoss), `${k.damagedCount || 0} بند`],
    ];
    return { sheet: 'ملخص', title, headers: ['البند', 'المبلغ', 'ملاحظة'], rows, totalsRow: null, moneyCols: [1], textCols: [] };
  }

  const DAMAGED_COLS = [
    { h: 'الوقت', v: r => r.time }, { h: 'النوع', v: r => r.kindLabel }, { h: 'الصنف', v: r => r.name },
    { h: 'الكمية', v: r => r.qty, total: l => sumOf(l, 'qty') },
    { h: 'تكلفة الوحدة', v: r => r.unitCost, money: true },
    { h: 'الخسارة', v: r => r.loss, money: true, total: l => sumOf(l, 'loss') },
    { h: 'السبب', v: r => r.reason }, { h: 'المخزن', v: r => r.where }, { h: 'سجّله', v: r => r.by },
  ];

  /** شيتات الملف بالترتيب: ملخص، المبيعات، المشتريات، الصيانة، حركة الخزينة، الهالك */
  function buildSheets(model) {
    const m = model || {};
    const isMonth = m.kind === 'month';
    const t = (name) => isMonth ? `التقرير الشهري — ${name} — ${m.label || m.date || ''}` : `التقرير اليومي — ${name} — ${m.date || ''}`;
    const sheets = [
      summarySheet(m.kpis || {}, t('ملخص')),
      tableSheet('المبيعات', 'عملية', SALES_COLS, m.sales || [], t('المبيعات')),
      tableSheet('المشتريات', 'عملية', PURCH_COLS, m.purchases || [], t('المشتريات')),
      tableSheet('الصيانة', 'تذكرة', REPAIR_COLS, m.repairs || [], t('الصيانة')),
      tableSheet('حركة الخزينة', 'حركة', CASH_COLS, m.cashflow || [], t('حركة الخزينة')),
      tableSheet('الهالك', 'بند', DAMAGED_COLS, m.damaged || [], t('الهالك')),
    ];
    // الشهري: عمود «الوقت» بيشيل التاريخ كمان (reports-daily.js بيدّي timeOf بالتاريخ)
    if (isMonth) sheets.forEach(sh => { sh.headers = sh.headers.map(h => (h === 'الوقت' ? 'التاريخ والوقت' : h)); });
    return sheets;
  }

  const fileName = (date, kind) => (kind === 'month' ? `التقرير_الشهري_${date}.xlsx` : `التقرير_اليومي_${date}.xlsx`);

  const api = { buildModel, buildSheets, fileName, damagedRowsFromItems, KIND_LABEL, PAY_LABEL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ElosDailyReport = api;
})(typeof window !== 'undefined' ? window : null);

