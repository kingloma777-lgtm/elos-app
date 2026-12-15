/**
 * stock-excel.js — تصدير المخزن لـExcel (.xlsx) من مكان واحد.
 *
 * مصدر واحد للأعمدة والتنسيق بين:
 *   • «Excel» بتاع المخزن كله في warehouses.html (exportWarehouseToExcel)
 *   • «تصدير Excel» للمحدد في صفحات المخزن الثلاثة (الأجهزة/الإكسسوارات/قطع الغيار)
 * عشان التصديرين مايبعدوش عن بعض.
 *
 * الجزء النضيف (buildSheet/buildAoa) مالوش دعوة بالـDOM ولا بـXLSX — متغطّي
 * بـtests/stock-excel.test.js. الكتابة نفسها (writeWorkbook) محتاجة SheetJS
 * (libs/xlsx.full.min.js → global XLSX) محمّلة في الصفحة.
 */
(function (root) {
  'use strict';

  const COND_LABELS = { new: 'جديد', like_new: 'كالجديد', used: 'مستعمل', faulty: 'عاطل' };
  const DEVICE_STATUS = { in_stock: 'متاح', reserved: 'محجوز', returned: 'مرتجع', damaged: 'هالك', in_repair: 'في الصيانة', sold: 'مباع', archived: 'مؤرشف' };
  // مصدر الجهاز — نسخة من LABELS في js/device-source.js (deviceSourceLabel) بنفس الكلام بالظبط،
  // لأن صفحة المخازن مابتحمّلش device-source.js. tests/stock-excel.test.js بيقارن النسختين
  // عشان ماتبعدش عن بعض: أي كود جديد هناك لازم يتضاف هنا.
  const SOURCE_LABELS = {
    purchase: 'فاتورة مشتريات', bulk_fast: 'فاتورة مشتريات سريعة', customer_purchase: 'شراء من زبون',
    customer: 'شراء من زبون', trade_in: 'استبدال', supplier: 'مورد', vendor: 'مورد',
    transfer: 'تحويل مخزن', manual: 'إضافة يدوية', import: 'استيراد ملف',
  };
  // نفس deviceSourceLabel(source, { name: source_name }) من غير الأيقونة (زي كارت الجهاز):
  // كود معروف → «مورد · محل النور»؛ نص حر → زي ما هو؛ مفيش مصدر → اسم المورد/الزبون لو موجود.
  function deviceSource(d) {
    const s = txt(d.source).trim();
    const name = txt(d.source_name).trim();
    if (!s || s === '—') return name;
    const label = SOURCE_LABELS[s.toLowerCase()];
    if (!label) return s;
    return name && name.toLowerCase() !== label.toLowerCase() ? label + ' · ' + name : label;
  }

  const num = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
  const txt = (v) => (v == null ? '' : String(v));
  const sum = (list, fn) => num(list.reduce((s, x) => s + fn(x), 0));
  const qtyCost = (q, c) => (Number(q) || 0) * (Number(c) || 0);

  // كل عمود: h = العنوان، v = القيمة من الصف، money/text = التنسيق،
  // cost = عمود تكلفة (بيتشال كله لو المستخدم مش شايف التكلفة)،
  // total = إجمالي العمود في سطر الإجماليات (من غيره الخانة فاضية).
  // العمود الأول دايماً «م» والتاني بيشيل عنوان الإجمالي.
  const KINDS = {
    devices: {
      sheet: 'الأجهزة', unit: 'جهاز',
      cols: [
        { h: 'النوع', v: d => txt(d.type) },
        { h: 'الموديل', v: d => txt(d.model) },
        { h: 'السعة', v: d => txt(d.storage) },
        { h: 'الرام', v: d => txt(d.ram) },
        { h: 'اللون', v: d => txt(d.color) },
        { h: 'الحالة', v: d => COND_LABELS[d.condition] || txt(d.condition) },
        { h: 'IMEI 1', v: d => txt(d.imei1), text: true },
        { h: 'IMEI 2', v: d => txt(d.imei2), text: true },
        { h: 'الباركود', v: d => txt(d.short_code), text: true },
        { h: 'البطارية', v: d => (d.battery_health ? d.battery_health + '%' : '') },
        { h: 'دورات الشحن', v: d => (Number(d.battery_cycles) ? Number(d.battery_cycles) : '') },
        { h: 'كرتونة', v: d => (d.has_box === 1 || d.has_box === 'with_box' ? 'نعم' : (d.has_box === 0 || d.has_box === 'without_box' ? 'لا' : txt(d.has_box))) },
        { h: 'التكلفة', v: d => num(d.purchase_cost), money: true, cost: true, total: l => sum(l, d => Number(d.purchase_cost) || 0) },
        { h: 'سعر البيع', v: d => num(d.expected_price), money: true, total: l => sum(l, d => Number(d.expected_price) || 0) },
        { h: 'سعر الجملة', v: d => num(d.wholesale_price), money: true },
        { h: 'الوضع', v: d => DEVICE_STATUS[d.status] || txt(d.status) },
        { h: 'المصدر', v: d => deviceSource(d) },
        { h: 'تاريخ الدخول', v: d => txt(d.created_at).slice(0, 10) },
        { h: 'ملاحظات', v: d => txt(d.notes) },
      ],
    },
    accessories: {
      sheet: 'الإكسسوارات', unit: 'صنف',
      cols: [
        { h: 'اسم الصنف', v: a => txt(a.name) },
        { h: 'الفئة', v: a => txt(a.category) },
        { h: 'الماركة', v: a => txt(a.brand) },
        { h: 'الباركود', v: a => txt(a.short_code || a.code), text: true },
        { h: 'كود المصنع', v: a => txt(a.barcode), text: true },
        { h: 'الكمية', v: a => num(a.quantity), total: l => sum(l, a => Number(a.quantity) || 0) },
        { h: 'الحد الأدنى', v: a => num(a.min_stock) },
        { h: 'التكلفة', v: a => num(a.purchase_price), money: true, cost: true },
        { h: 'سعر البيع', v: a => num(Number(a.sell_price) || Number(a.sale_price) || 0), money: true },
        { h: 'سعر الجملة', v: a => num(a.wholesale_price), money: true },
        { h: 'إجمالي التكلفة', v: a => num(qtyCost(a.quantity, a.purchase_price)), money: true, cost: true, total: l => sum(l, a => qtyCost(a.quantity, a.purchase_price)) },
        { h: 'ملاحظات', v: a => txt(a.notes) },
      ],
    },
    fixed_assets: {
      sheet: 'الأصول الثابتة', unit: 'أصل',
      cols: [
        { h: 'اسم الأصل', v: a => txt(a.name) },
        { h: 'الفئة', v: a => txt(a.category) },
        { h: 'الكمية', v: a => num(a.quantity), total: l => sum(l, a => Number(a.quantity) || 0) },
        { h: 'القيمة', v: a => num(a.purchase_price), money: true, cost: true },
        { h: 'إجمالي القيمة', v: a => num(qtyCost(a.quantity, a.purchase_price)), money: true, cost: true, total: l => sum(l, a => qtyCost(a.quantity, a.purchase_price)) },
        { h: 'ملاحظات', v: a => txt(a.notes) },
      ],
    },
    repair_parts: {
      sheet: 'قطع الغيار', unit: 'قطعة',
      cols: [
        { h: 'اسم القطعة', v: p => txt(p.name) },
        { h: 'الفئة', v: p => txt(p.category) },
        { h: 'الماركة', v: p => txt(p.brand) },
        { h: 'اللون', v: p => txt(p.color) },
        { h: 'الباركود', v: p => txt(p.barcode), text: true },
        { h: 'SKU', v: p => txt(p.sku), text: true },
        { h: 'الكمية', v: p => num(p.qty), total: l => sum(l, p => Number(p.qty) || 0) },
        { h: 'محجوز', v: p => num(p.reserved_qty) },
        { h: 'الحد الأدنى', v: p => num(p.min_qty) },
        { h: 'التكلفة', v: p => num(p.unit_cost), money: true, cost: true },
        { h: 'سعر البيع', v: p => num(p.sell_price), money: true },
        { h: 'سعر الجملة', v: p => num(p.wholesale_price), money: true },
        { h: 'إجمالي التكلفة', v: p => num(qtyCost(p.qty, p.unit_cost)), money: true, cost: true, total: l => sum(l, p => qtyCost(p.qty, p.unit_cost)) },
        { h: 'ملاحظات', v: p => txt(p.notes) },
      ],
    },
  };
  KINDS.spare_parts = KINDS.repair_parts;

  /**
   * الأعمدة والصفوف والإجماليات — من غير DOM ولا XLSX.
   * opts.hideCost = true → أعمدة التكلفة بتتشال خالص (مش بتتفضّى).
   */
  function buildSheet(kind, list, opts) {
    const def = KINDS[kind];
    if (!def) throw new Error('نوع المخزن غير مدعوم للتصدير');
    const o = opts || {};
    const items = Array.isArray(list) ? list : [];
    const cols = def.cols.filter(c => !(o.hideCost && c.cost));
    const headers = ['م'].concat(cols.map(c => c.h));
    const rows = items.map((it, i) => [i + 1].concat(cols.map(c => c.v(it))));
    const totalsRow = [''].concat(cols.map((c, i) =>
      i === 0 ? `الإجمالي (${items.length} ${def.unit})` : (c.total ? c.total(items) : '')));
    const moneyCols = [], textCols = [];
    cols.forEach((c, i) => { if (c.money) moneyCols.push(i + 1); if (c.text) textCols.push(i + 1); });
    return { headers, rows, totalsRow, moneyCols, textCols, sheet: def.sheet, unit: def.unit };
  }

  /** مصفوفة الشيت كاملة: سطر العنوان + الرؤوس + الصفوف + الإجمالي (لو فيه) */
  function buildAoa(built, title) {
    return [[title], built.headers].concat(built.rows, built.totalsRow ? [built.totalsRow] : []);
  }

  /** عرض الأعمدة — نفس معادلة تصدير المخزن القديم بالحرف */
  function colWidths(built) {
    return built.headers.map((h, c) => ({ wch: c === 0 ? 5 : Math.min(32, Math.max(h.length + 2,
      ...built.rows.slice(0, 200).map(r => String(r[c] == null ? '' : r[c]).length + 2))) }));
  }

  const todayStr = () => (root && root.localDateStr ? root.localDateStr() : new Date().toISOString().slice(0, 10));
  const safeFileName = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_');

  /**
   * بيكتب الملف: `<fileBase>_<التاريخ>.xlsx` والعنوان `<title> — <التاريخ>`.
   * محتاج XLSX (SheetJS) في الصفحة.
   */
  const requireXlsx = () => {
    const X = root && root.XLSX;
    if (!X) throw new Error('مكتبة Excel مش متحمّلة');
    return X;
  };

  /** شيت واحد بالتنسيق الموحّد: عنوان مدموج، عرض الأعمدة، النص والفلوس */
  function toWorksheet(X, built, titleText) {
    const aoa = buildAoa(built, titleText);
    const ws = X.utils.aoa_to_sheet(aoa);
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: built.headers.length - 1 } }];
    ws['!cols'] = colWidths(built);
    for (let r = 2; r < aoa.length; r++) {
      // IMEI والباركود نص صريح: الأرقام الطويلة كانت هتبقى 3.56E+14 والصفر اللي على الشمال يضيع
      built.textCols.forEach(c => { const cell = ws[X.utils.encode_cell({ r, c })]; if (cell && cell.v !== '') { cell.t = 's'; cell.v = String(cell.v); } });
      built.moneyCols.forEach(c => { const cell = ws[X.utils.encode_cell({ r, c })]; if (cell && cell.t === 'n') cell.z = '#,##0.00'; });
    }
    return ws;
  }

  function writeWorkbook(built, title, fileBase) {
    const X = requireXlsx();
    const today = todayStr();
    const ws = toWorksheet(X, built, `${title} — ${today}`);
    const wb = X.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] }; // الشيت يفتح من اليمين
    X.utils.book_append_sheet(wb, ws, built.sheet);
    X.writeFile(wb, `${safeFileName(fileBase || built.sheet)}_${today}.xlsx`);
  }

  /**
   * ملف بأكتر من شيت بنفس التنسيق. sheets: [{ sheet, title, headers, rows, totalsRow?, textCols, moneyCols }]
   * (نفس شكل buildSheet + `title` = سطر العنوان كامل). fileName = الاسم كامل بالامتداد.
   * أول استعمال: تصدير التقرير اليومي (js/daily-report-excel.js).
   */
  function writeSheets(sheets, fileName) {
    const X = requireXlsx();
    const wb = X.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] }; // SheetJS بيطبّق Views[0].RTL على كل الشيتات
    (sheets || []).forEach(s => X.utils.book_append_sheet(wb, toWorksheet(X, s, s.title || s.sheet), s.sheet));
    X.writeFile(wb, safeFileName(fileName));
    return wb;
  }

  const SELECTION_TITLES = { devices: 'الأجهزة المحددة', accessories: 'الإكسسوارات المحددة', repair_parts: 'قطع الغيار المحددة' };

  /**
   * تصدير المحدد في صفحات المخزن. الصفحة بتجمع صفوفها المحددة بترتيب الجدول.
   * opts: { warehouseName, hideCost, expectedCount }
   * expectedCount = عدّاد «N محدد» — لو الصفوف أقل منه بنرفض بدل ملف ناقص في صمت.
   * بيرجّع { count, unit } أو بيرمي Error برسالة عربي للتوست.
   */
  function exportSelection(kind, rows, opts) {
    const o = opts || {};
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) throw new Error('مفيش حاجة محددة للتصدير');
    if (o.expectedCount != null && list.length !== o.expectedCount) {
      throw new Error(`محدد ${o.expectedCount} ولقينا ${list.length} بس — ماتصدّرش حاجة؛ حدّث الصفحة وحدد تاني`);
    }
    const built = buildSheet(kind, list, { hideCost: !!o.hideCost });
    const base = SELECTION_TITLES[kind] || built.sheet;
    const title = o.warehouseName ? `${base} — ${o.warehouseName}` : base;
    writeWorkbook(built, title, title);
    return { count: list.length, unit: built.unit };
  }

  const api = { buildSheet, buildAoa, colWidths, writeWorkbook, writeSheets, exportSelection, COND_LABELS, DEVICE_STATUS, SOURCE_LABELS, deviceSource };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ElosStockExcel = api;
})(typeof window !== 'undefined' ? window : null);

