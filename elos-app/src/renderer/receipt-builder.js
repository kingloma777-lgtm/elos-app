// ═══════════════════════════════════════════════════════════════
// 🧾 receipt-builder.js - دالة مشتركة لبناء فاتورة الطابعة الحرارية
// يتم تحميلها في كل الصفحات اللي محتاجة طباعة فواتير
// ═══════════════════════════════════════════════════════════════

// 🏷️ صفحة مابتحمّلش js/white-label.js (زي الإعداد الأولي) → الاسم يظهر عادي بدل ما الطباعة تقع
if (!window.ElosBrand) {
  window.ElosBrand = { _shim: true, hidden: function () { return false; }, fallback: function () { return 'ELOS'; }, html: function (s) { return s; } };
}
// 💰 نفس الفكرة لخانات الفلوس (js/country.js): من غيره الطباعة تقع بـReferenceError —
//    خانتين زي القديم. كل الصفحات الحالية بتحمّل country.js، ده حارس بس.
if (!window.elosDp) window.elosDp = function () { return 2; };

// 🧵 نص حسب نشاط المحل (js/industry.js): الموبايل = النص الأصلي حرفياً (اللقطات
//    الذهبية في tests/print-golden.test.js بتحرسه)، وأي نشاط تاني = البديل بتاعه.
//    rbT('IMEI', { sewing: 'مسلسل' })
window.rbT = function (phonesText, others) {
  try {
    var I = window.ELOS_INDUSTRY;
    if (!I || typeof I.current !== 'function') return phonesText;
    var c = I.current();
    return (others && others[c] != null) ? others[c] : phonesText;
  } catch (e) { return phonesText; }
};

// ═══════════════════════════════════════════════════════════════
// 📍 أرقام وعناوين إضافية للمحل (فروع/واتساب) — الإعداد companyExtraContacts
//    (نص JSON: { phones:[{label,value}], addresses:[{label,value}] }) من
//    الإعدادات ← الطباعة ← «بيانات تظهر على كل الفواتير». الأساسيين
//    (companyPhone/companyAddress) زي ما هما في مكانهم — دي **إضافات بس**:
//    من غير إضافات كل دالة هنا بترجّع '' والفواتير بايت ببايت زي زمان.
// ═══════════════════════════════════════════════════════════════
window.ElosShopContacts = {
  read: function (s) {
    var raw = s && s.companyExtraContacts, o = raw;
    if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch (e) { o = null; } }
    o = o || {};
    var clean = function (a) {
      return (Array.isArray(a) ? a : []).map(function (x) {
        return { label: String((x && x.label) || '').trim(), value: String((x && x.value) || '').trim() };
      }).filter(function (x) { return x.value; });
    };
    return { phones: clean(o.phones), addresses: clean(o.addresses) };
  },
  _e: function (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
  has: function (s) { var x = this.read(s); return x.phones.length + x.addresses.length > 0; },

  // حراري: بلوك في آخر الفاتورة (فوق سطر ELOS) — طلب أسامة: الإضافات في الفوتر مش الهيدر
  thermal: function (s) {
    var x = this.read(s), e = this._e, h = '';
    if (!x.phones.length && !x.addresses.length) return '';
    if (x.phones.length) {
      h += '<div style="font-size:9px;font-weight:700;margin-top:1px">' + x.phones.map(function (p) {
        return (p.label ? e(p.label) + ': ' : '') + '<bdo dir="ltr">' + e(p.value) + '</bdo>';
      }).join(' • ') + '</div>';
    }
    x.addresses.forEach(function (a) {
      h += '<div style="font-size:8.5px;font-weight:600;margin-top:1px;line-height:1.35">'
        + (a.label ? '<b>' + e(a.label) + ':</b> ' : '') + e(a.value) + '</div>';
    });
    var title = x.addresses.length ? '<div style="font-size:9px;font-weight:800;margin-bottom:1px">فروعنا</div>' : '';
    return '<div style="text-align:center;margin:4px 0 2px;padding-top:3px;border-top:1px dashed #999">' + title + h + '</div>';
  },

  // A4: شريط كروت قبل الفوتر — كارت لكل عنوان + كارت للأرقام
  a4: function (s, accent) {
    var x = this.read(s), e = this._e;
    if (!x.phones.length && !x.addresses.length) return '';
    var c = /^#[0-9a-fA-F]{6}$/.test(accent || '') ? accent : '#1d4ed8';
    var mono = c === '#000000';
    var card = function (title, body) {
      return '<div style="flex:1 1 30%;min-width:0;border:1px solid ' + (mono ? '#999' : '#e5e7eb') + ';border-radius:9px;padding:6px 11px;background:' + (mono ? '#fff' : '#f8fafc') + '">'
        + '<div style="font-size:9.5px;font-weight:800;color:' + c + '">' + title + '</div>'
        + '<div style="font-size:11px;font-weight:700;color:#0f172a;line-height:1.5;margin-top:1px">' + body + '</div></div>';
    };
    var cards = x.addresses.map(function (a) { return card('📍 ' + (a.label ? e(a.label) : 'عنوان'), e(a.value)); });
    if (x.phones.length) {
      cards.push(card('📞 أرقام التواصل', x.phones.map(function (p) {
        return (p.label ? e(p.label) + ': ' : '') + '<bdo dir="ltr">' + e(p.value) + '</bdo>';
      }).join('<br>')));
    }
    return '<div style="display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 2px">' + cards.join('') + '</div>';
  }
};

// ═══════════════════════════════════════════════════════════════
// 📄 A4Invoice — طبقة فاتورة الورق الكبير (A4)
// هوية بصرية مشتركة بين فاتورة البيع وفاتورة الصيانة. بتتفعّل من الإعدادات
// (posInvoicePaper / repairInvoicePaper = 'a4'). الحراري ما بيتغيّرش نهائياً.
// كل HTML بيتبني هنا بيتعلّم بـ data-elos-paper="a4" عشان printReceiptHTML
// تعرف تبعته على مسار A4 (بدون حقن مقاس الورق الحراري ولا تعويض الإزاحة).
// ═══════════════════════════════════════════════════════════════
window.A4Invoice = {
  // 🖨️ أبيض وأسود هو الافتراضي (قرار أسامة 2026-09-30: ~99% من المحلات طابعتها
  //    ليزر أبيض وأسود — الأزرق بيطلع رمادي باهت والخلفيات الملونة مش مقروءة).
  //    «ملون» بس لو المحل اختار a4ColorMode = 'color'، وساعتها لون الهوية زي زمان.
  isMono: function (s) { return !(s && s.a4ColorMode === 'color'); },

  // لون الهوية — وبيسجّل الوضع لـopen() اللي بتتنادى بعده في كل قالب
  accent: function (s) {
    this._mono = this.isMono(s);
    if (this._mono) return '#000000';
    var c = (s && s.a4AccentColor || '').trim();
    return /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#1d4ed8';
  },

  // تعديلات الأبيض والأسود: رمادي فاتح بدل الخلفيات الملونة، حدود سودا بدل
  // البلوكات المصمتة، ونصوص الرمادي الفاتح بقت أغمق عشان تطلع على الليزر.
  monoCss: function () {
    return 'body{color:#000}'
      + '.brand-sub,.card .k,.pay .k,.it-sub,.foot .contact,.foot .code .txt,.sign>div{color:#333}'
      + '.doc .en{color:#555}'
      + '.doc .no{background:#fff;color:#000;border:1.5px solid #000}'
      + '.card{background:#fff;border-color:#999}'
      + 'table.items thead th{background:#e5e5e5;color:#000;border-top:1.5px solid #000;border-bottom:1.5px solid #000}'
      + 'table.items tbody td{border-bottom:1px solid #bbb}'
      + 'table.items tbody tr:nth-child(even){background:#f5f5f5}'
      + '.tbox{border:1.5px solid #000}'
      + '.trow{border-bottom:1px solid #ccc;color:#000}'
      + '.tgrand{background:#e5e5e5;color:#000;border-top:1.5px solid #000}'
      + '.tgrand .lbl{opacity:1}'
      + '.pay{border:1px dashed #666;background:#fff}'
      + '.pill-ok{background:#fff;color:#000;border:1px solid #000}'
      + '.pill-due{background:#000;color:#fff}'
      + '.note{background:#fff;border-color:#999;color:#000}'
      + '.sign .line{border-top-color:#000}'
      + '.foot{border-top-color:#999}'
      + '.wa{color:#000}'
      + '.sys{color:#666}';
  },

  rgba: function (hex, a) {
    try {
      var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
      return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
    } catch (e) { return 'rgba(29,78,216,' + a + ')'; }
  },

  initials: function (name) {
    var n = (name || '').trim();
    if (!n) return ElosBrand.hidden() ? '' : 'E';
    // الحروف العربية بتتوصّل ببعض فبتطلع شكل غريب — حرف واحد أنضف
    if (!/[A-Za-z]/.test(n)) return (n.replace(/^(ال|أل)/, '')[0] || n[0] || 'E');
    var w = n.split(/\s+/).filter(Boolean);
    return ((w.length >= 2 ? w.slice(0, 2).map(function (x) { return x[0]; }).join('') : (w[0] || 'E').slice(0, 2)) || 'E').toUpperCase();
  },

  css: function (accent, dir) {
    var soft = this.rgba(accent, 0.08), border = this.rgba(accent, 0.25);
    return '*{margin:0;padding:0;box-sizing:border-box}'
      + '@page{size:A4;margin:0}'
      + 'html,body{background:#fff}'
      + "body{font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#111827;font-size:12px;line-height:1.55;-webkit-print-color-adjust:exact;print-color-adjust:exact}"
      + '.a4{width:210mm;min-height:288mm;padding:11mm 12mm 8mm;margin:0 auto;display:flex;flex-direction:column}'
      + '.a4-top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding-bottom:11px;border-bottom:3px solid ' + accent + '}'
      + '.brand{display:flex;align-items:center;gap:12px}'
      + '.brand-logo{max-width:82px;max-height:74px;object-fit:contain}'
      + '.brand-badge{width:64px;height:64px;border-radius:16px;background:' + accent + ';color:#fff;display:flex;align-items:center;justify-content:center;font-size:23px;font-weight:800;letter-spacing:1px;flex-shrink:0}'
      + '.brand-name{font-size:23px;font-weight:800;color:#0f172a;letter-spacing:.5px;line-height:1.2}'
      + '.brand-sub{font-size:10.5px;color:#64748b;margin-top:3px;font-weight:600}'
      + '.doc{text-align:end;flex-shrink:0}'
      + '.doc h1{font-size:25px;font-weight:800;color:' + accent + ';line-height:1.1}'
      + '.doc .en{font-size:10px;color:#94a3b8;letter-spacing:3px;font-weight:700;margin-top:1px}'
      + '.doc .no{display:inline-block;margin-top:7px;background:' + soft + ';color:' + accent + ';border:1px solid ' + border + ';border-radius:8px;padding:4px 13px;font-weight:800;font-size:13px;direction:ltr}'
      + '.cards{display:flex;gap:9px;margin:13px 0 4px}'
      + '.card{flex:1;border:1px solid #e5e7eb;border-radius:10px;padding:7px 12px;background:#f8fafc;min-width:0}'
      + '.card .k{font-size:9.5px;color:#64748b;font-weight:700;letter-spacing:.3px}'
      + '.card .v{font-size:12.5px;font-weight:800;color:#0f172a;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
      + '.card.wide .v{white-space:normal;overflow:visible;font-size:12px;line-height:1.45}'
      + '.sect{font-size:11px;font-weight:800;color:' + accent + ';margin:13px 0 5px;letter-spacing:.3px}'
      + 'table.items{width:100%;border-collapse:collapse;page-break-inside:auto}'
      + 'table.items thead{display:table-header-group}'
      + 'table.items tr{page-break-inside:avoid}'
      + 'table.items thead th{background:' + accent + ';color:#fff;font-size:10.5px;font-weight:700;padding:9px 8px}'
      + 'table.items tbody td{padding:8px;font-size:12px;border-bottom:1px solid #e9edf2;vertical-align:top}'
      + 'table.items tbody tr:nth-child(even){background:#f8fafc}'
      + '.it-name{font-weight:800;color:#0f172a}'
      + '.it-sub{font-size:9.5px;color:#6b7280;margin-top:2px;font-weight:600}'
      + '.num{direction:ltr;text-align:center;font-variant-numeric:tabular-nums;white-space:nowrap}'
      + '.bottom{display:flex;justify-content:space-between;gap:14px;margin-top:15px;align-items:flex-start}'
      + '.tbox{width:53%;border:1px solid #e5e7eb;border-radius:11px;overflow:hidden}'
      + '.trow{display:flex;justify-content:space-between;padding:7px 13px;font-size:12px;border-bottom:1px solid #f1f5f9;font-weight:600;color:#334155}'
      + '.trow b{direction:ltr;font-weight:800;color:#0f172a}'
      + '.tgrand{background:' + accent + ';color:#fff;padding:11px 13px;display:flex;justify-content:space-between;align-items:center}'
      + '.tgrand .lbl{font-size:12px;font-weight:700;opacity:.92}'
      + '.tgrand .val{font-size:19px;font-weight:800;direction:ltr}'
      + '.side{width:45%;display:flex;flex-direction:column;gap:9px}'
      + '.pay{border:1px dashed #cbd5e1;border-radius:11px;padding:9px 13px;background:#f8fafc}'
      + '.pay .k{font-size:9.5px;color:#64748b;font-weight:700}'
      + '.pay .v{font-size:13px;font-weight:800;color:#0f172a;margin-top:1px}'
      + '.pill{display:inline-block;border-radius:999px;padding:3px 11px;font-size:11px;font-weight:800;margin-top:4px}'
      + '.pill-ok{background:#dcfce7;color:#166534}'
      + '.pill-due{background:#fee2e2;color:#991b1b}'
      + '.note{border:1px solid #e5e7eb;border-' + (dir === 'ltr' ? 'left' : 'right') + ':3px solid ' + accent + ';padding:9px 13px;font-size:10.5px;color:#475569;background:#f8fafc;line-height:1.7;font-weight:600;margin-top:11px}'
      + '.sign{display:flex;gap:44px;margin-top:auto;padding-top:26px}'
      + '.sign>div{flex:1;text-align:center;font-size:10.5px;color:#475569;font-weight:700}'
      + '.sign .line{border-top:1px solid #94a3b8;margin-top:34px;padding-top:5px}'
      + '.foot{margin-top:15px;border-top:1px solid #e5e7eb;padding-top:11px;display:flex;justify-content:space-between;align-items:center;gap:14px}'
      + '.foot .thanks{font-size:13px;font-weight:800;color:' + accent + '}'
      + '.foot .contact{font-size:10px;color:#64748b;font-weight:600;margin-top:3px}'
      + '.foot .code{text-align:center}'
      + '.foot .code .txt{font-family:monospace;font-size:9.5px;font-weight:700;color:#475569;margin-top:1px;direction:ltr}'
      + '.wa{border:1px dashed ' + accent + ';border-radius:8px;padding:5px 10px;font-size:10.5px;font-weight:700;color:' + accent + ';margin-top:9px;text-align:center}'
      + '.sys{margin-top:9px;text-align:center;font-size:8.5px;color:#94a3b8;letter-spacing:1.5px;font-weight:700}';
  },

  // <head> + بداية الورقة
  open: function (o) {
    return '<!DOCTYPE html><html lang="' + o.lang + '" dir="' + o.dir + '" data-elos-paper="a4"><head><meta charset="UTF-8">'
      + '<title>' + (o.title || '') + '</title><style>' + this.css(o.accent, o.dir) + (this._mono ? this.monoCss() : '') + '</style></head><body><div class="a4">';
  },

  // هيدر: بيانات المحل + عنوان المستند ورقمه
  header: function (o) {
    var logo = o.logo
      ? '<img class="brand-logo" src="' + o.logo + '" />'
      : '<div class="brand-badge">' + this.initials(o.companyName) + '</div>';
    var sub = [o.address, o.phone].filter(Boolean).join(' • ');
    return '<div class="a4-top">'
      + '<div class="brand">' + logo + '<div><div class="brand-name">' + o.companyName + '</div>'
      + (sub ? '<div class="brand-sub">' + sub + '</div>' : '') + '</div></div>'
      + '<div class="doc"><h1>' + o.title + '</h1><div class="en">' + o.titleEn + '</div>'
      + '<div class="no">' + o.number + '</div></div>'
      + '</div>';
  },

  // كروت معلومات (تاريخ / عميل / …) — بتاخد مصفوفة {k,v,wide}
  cards: function (list) {
    var html = list.filter(function (c) { return c && c.v; }).map(function (c) {
      return '<div class="card' + (c.wide ? ' wide' : '') + '"><div class="k">' + c.k + '</div><div class="v">' + c.v + '</div></div>';
    }).join('');
    return html ? '<div class="cards">' + html + '</div>' : '';
  },

  signature: function (a, b) {
    return '<div class="sign"><div><div class="line">' + a + '</div></div><div><div class="line">' + b + '</div></div></div>';
  },

  footer: function (o) {
    return '<div class="foot">'
      + '<div><div class="thanks">' + o.thanks + '</div>'
      + (o.contact ? '<div class="contact">' + o.contact + '</div>' : '') + '</div>'
      + '<div class="code">' + (o.barcode || '') + '<div class="txt">' + o.number + '</div></div>'
      + '</div>'
      + (o.waNote ? '<div class="wa">💬 ' + o.waNote + '</div>' : '')
      + ElosBrand.html('<div class="sys">ELOS ACCOUNTING SYSTEM</div>');
  },

  close: function () { return '</div></body></html>'; }
};

/**
 * بناء HTML فاتورة حرارية احترافية
 * @param {Object} opts - بيانات الفاتورة
 * @returns {string} HTML جاهز للطباعة
 */
window.buildReceiptHTML = function(opts) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');

  // ✅ القالب واللغة المختارين من الإعدادات
  const template = settings.posReceiptTemplate === 'template2' ? 'template2' : 'template1';
  const lang = settings.posReceiptLanguage === 'en' ? 'en' : 'ar';
  const dir = lang === 'en' ? 'ltr' : 'rtl';
  const startA = lang === 'en' ? 'left' : 'right';   // جهة بداية السطر
  const endA = lang === 'en' ? 'right' : 'left';     // جهة نهاية السطر (الأرقام)

  // قاموس الترجمة عربي/إنجليزي
  const LBL = {
    ar: { itemDefault:'صنف', item:'الصنف', qty:'ك', price:'السعر', unitPrice:'سعر الوحدة', subtotal:'المجموع', items:'صنف', discount:'خصم', extraDefault:'رسوم إضافية', tradein:'جهاز استبدال', tradeinValue:'قيمة الاستبدال', dueToCustomer:'مستحق للعميل', total:'الإجمالي', paid:'المدفوع', remaining:'المتبقي', paidToCustomer:'تم دفعه للعميل', thanks:'شكراً لتعاملكم معنا', invoiceNo:'فاتورة رقم', currency:'ج.م',
      refundTotal:'المبلغ المسترد', returnTitle:'فاتورة مرتجع', returnTitleEn:'RETURN INVOICE', returnReason:'سبب المرتجع', returnThanks:'تم استرداد المبلغ — نعتذر عن أي إزعاج',
      refundBadge:'إيصال استرداد', refundBadgeEn:'RETURN / REFUND RECEIPT', refundNo:'رقم الاسترداد',
      fromInvoice:'مرتجع من فاتورة', soldOn:'تاريخ البيع الأصلي', returnedItems:'الأصناف المرتجعة',
      sigCustomer:'توقيع المستلم (العميل)', sigStaff:'توقيع الموظف', keepReceipt:'يُرجى الاحتفاظ بهذا الإيصال كإثبات للاسترداد',
      taxInvoice:'فاتورة ضريبية مبسطة', taxInvoiceEn:'SIMPLIFIED TAX INVOICE', vatNo:'الرقم الضريبي', taxable:'الإجمالي الخاضع للضريبة', vat:'ضريبة القيمة المضافة',
      soldBy:'البائع', cashier:'الكاشير', invoiceNote:'ملاحظة',
      prevBalance:'رصيد سابق عليك', thisInvoice:'متبقي هذه الفاتورة', totalDue:'إجمالي المستحق عليك', clientAccount:'حساب العميل',
      pm:{ cash:'كاش سائل', mobile_wallet:'محفظة إلكترونية', bank:'حساب بنكي', mixed:'دفع مقسم', split:'دفع مقسم', deferred:'آجل', DEFERRED:'آجل', credit:'آجل', trade_in:'استبدال (جهاز الزبون)' } },
    en: { itemDefault:'Item', item:'Item', qty:'Qty', price:'Price', unitPrice:'Unit Price', subtotal:'Subtotal', items:'items', discount:'Discount', extraDefault:'Extra Fees', tradein:'Trade-in Device', tradeinValue:'Trade-in Value', dueToCustomer:'Due to Customer', total:'Total', paid:'Paid', remaining:'Remaining', paidToCustomer:'Paid to Customer', thanks:'Thank you for your business', invoiceNo:'Invoice', currency:'EGP',
      refundTotal:'Refund Total', returnTitle:'RETURN INVOICE', returnTitleEn:'فاتورة مرتجع', returnReason:'Return Reason', returnThanks:'Amount refunded — sorry for any inconvenience',
      refundBadge:'REFUND RECEIPT', refundBadgeEn:'إيصال استرداد', refundNo:'Refund No.',
      fromInvoice:'Return of invoice', soldOn:'Original sale date', returnedItems:'Returned Items',
      sigCustomer:'Customer Signature', sigStaff:'Staff Signature', keepReceipt:'Please keep this receipt as proof of refund',
      taxInvoice:'SIMPLIFIED TAX INVOICE', taxInvoiceEn:'فاتورة ضريبية مبسطة', vatNo:'VAT No.', taxable:'Total Taxable (Excl. VAT)', vat:'VAT',
      soldBy:'Seller', cashier:'Cashier', invoiceNote:'Note',
      prevBalance:'Previous Balance', thisInvoice:'This Invoice Due', totalDue:'Total Balance Due', clientAccount:'Customer Account',
      pm:{ cash:'Cash', mobile_wallet:'Mobile Wallet', bank:'Bank Transfer', mixed:'Split Payment', split:'Split Payment', deferred:'Deferred', DEFERRED:'Deferred', credit:'Deferred', trade_in:'Trade-in' } }
  };
  const L = LBL[lang];
  // 🌍 أسماء طرق الدفع حسب الدولة (الكويت: النوع البنكي = كي نت) — renderer/js/country.js
  try {
    const _pmx = window.ElosCountry && window.ElosCountry.current().pmLabels;
    if (_pmx && _pmx[lang]) L.pm = Object.assign({}, L.pm, _pmx[lang]);
  } catch (_) {}

  // تحويل الأرقام العربية والصباح/مساء للإنجليزي في وضع EN (التاريخ/الوقت يجوا جاهزين من المستدعي)
  const enize = (s) => String(s == null ? '' : s).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[‎‏‪-‮⁦-⁩؜]/g, '').replace(/\sص$/, ' AM').replace(/\sم$/, ' PM');
  // إزالة علامات الاتجاه المخفية (RLM/LRM…) عشان التاريخ ما يتبعثرش في خانة ltr
  const stripMarks = (s) => String(s == null ? '' : s).replace(/[‎‏‪-‮⁦-⁩؜]/g, '');

  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyLogo = settings.companyLogo || '';
  // ↩️ ورقة الاسترداد مالهاش «شكراً لتعاملكم معنا» — النص ده بتاع البيع.
  //    `returnThanks` كان موجود في القاموس ومستخدمش ولا مرة.
  //    (`printerReturnFooterMessage` للمحل اللي عايز يكتب نصه هو.)
  const footerMsg = (opts.docType === 'return')
    ? (settings.printerReturnFooterMessage || L.returnThanks)
    : (settings.printerFooterMessage || L.thanks);
  // 💬 وضع inbound-first لواتساب: سطر يقول للعميل يبعت كلمة "فاتورة" على رقم المحل
  const waInboundNote = opts.waInboundNote || '';
  const waNoteHtml = waInboundNote
    ? `<div style="font-size:9px;font-weight:800;border:1px dashed #000;border-radius:4px;padding:3px 5px;margin:3px auto 4px;max-width:95%">💬 ${waInboundNote}</div>`
    : '';

  // 🔄 سبب المرتجع (بيتعرض في فاتورة المرتجع بس) — بيركب جنب ملاحظة الواتساب
  const returnReasonHtml = (opts.docType === 'return' && opts.returnReason)
    ? `<div style="font-size:9px;font-weight:700;border:1px dashed #000;border-radius:4px;padding:3px 5px;margin:3px auto 4px;max-width:95%">📝 ${String(opts.returnReason)}</div>`
    : '';

  // 📝 ملاحظة الفاتورة (اللي الكاشير كتبها في «إتمام البيع» — جدول invoice_notes).
  //    فاتورة بيع بس، مش المرتجع. فاضية = الورقة زي ما هي بالحرف (print-golden).
  const invoiceNoteRaw = (opts.docType === 'return') ? '' : String(opts.invoiceNote == null ? '' : opts.invoiceNote).trim();
  const _escNote = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/\r\n?/g, '\n').replace(/\n/g, '<br>');
  const invoiceNoteHtml = invoiceNoteRaw
    ? `<div style="font-size:9px;font-weight:700;border:1px dashed #000;border-radius:4px;padding:3px 5px;margin:3px auto 4px;max-width:95%;text-align:${lang === 'en' ? 'left' : 'right'};word-break:break-word">📝 <b>${L.invoiceNote}:</b> ${_escNote(invoiceNoteRaw)}</div>`
    : '';

  const invoiceNumber = opts.invoiceNumber || '';
  const rawDate = opts.dateStr || new Date().toLocaleDateString(lang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn');
  const rawTime = opts.timeStr || new Date().toLocaleTimeString(lang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const dateStr = lang === 'en' ? enize(rawDate) : rawDate;
  const timeStr = lang === 'en' ? enize(rawTime) : rawTime;
  const customerName = opts.customerName || '';
  const customerPhone = opts.customerPhone || '';
  const items = opts.items || [];
  const subtotal = opts.subtotal || items.reduce((s, i) => s + (Number(i.price) || 0), 0);
  const totalDiscount = opts.totalDiscount || 0;
  const extraFeesAmount = opts.extraFeesAmount || 0;
  const extraFeesLabel = opts.extraFeesLabel || L.extraDefault;
  // 🧾 ضريبة القيمة المضافة — الأصناف بصافيها، والضريبة سطر لوحده فوقها.
  //    لما فيه ضريبة الورقة بتتحوّل «فاتورة ضريبية مبسطة» وبيظهر الرقم الضريبي.
  const vatAmount = Number(opts.vatAmount || 0);
  const vatRate = Number(opts.vatRate || settings.vatRate || 14);
  const vatNumber = String(settings.vatNumber || '').trim();
  const isTaxInvoice = vatAmount > 0 && opts.docType !== 'return';
  const taxableTotal = subtotal - totalDiscount;
  const vatLabel = `${L.vat} ${vatRate}%`;
  const total = opts.total || (subtotal - totalDiscount + extraFeesAmount + vatAmount);
  const paymentMethod = opts.paymentMethod || 'cash';
  const splitMethods = opts.splitMethods || null;
  const remaining = opts.remaining || 0;
  // ✅ != null عشان 0 قيمة صالحة (آجل كامل: لم يُدفع شيء) ولا نقع على total بالغلط
  const paidAmount = opts.paidAmount != null ? Number(opts.paidAmount) : total;
  const tradeinValue = opts.tradeinValue || 0;
  const tradeinInfo = opts.tradeinInfo || '';
  const tradeinImei = opts.tradeinImei || '';
  const customerDueAmount = opts.customerDueAmount || 0;
  // 🧑‍💼 اسم البائع (فاتورة بيع) / الكاشير (مرتجع) — إعداد printerShowSeller (افتراضي شغّال).
  //    الاسم بييجي من المستدعي: وقت البيع = المستخدم الحالي، وإعادة الطباعة = اللي
  //    متسجّل على البيعة نفسها (مهم مع أكتر من نقطة بيع وبائع).
  const sellerRaw = String(opts.sellerName || '').trim();
  const showSeller = !!sellerRaw && settings.printerShowSeller !== false && settings.printerShowSeller !== 'false';
  const sellerLabel = (opts.docType === 'return') ? L.cashier : L.soldBy;

  const payMethodText = L.pm[paymentMethod] || LBL.ar.pm[paymentMethod] || paymentMethod;

  // fmt helper (fallback)
  const _fmt = typeof fmt === 'function' ? fmt : (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });

  // barcode helper (fallback)
  const _barcode = typeof generateBarcodeSVG === 'function'
    ? (code) => generateBarcodeSVG(code)
    : (code) => `<div style="font-family:monospace;font-size:12px;font-weight:900;letter-spacing:2px">${code}</div>`;
  const safeBarcode = _barcode((invoiceNumber || '').replace(/[^A-Z0-9]/gi, '').slice(-12));

  // سطر طريقة الدفع
  let paymentLine = '';
  if (splitMethods && splitMethods.length > 1) {
    paymentLine = L.pm.split;
    splitMethods.forEach(pm => {
      paymentLine += `<br><span style="font-size:8px">${L.pm[pm.method] || pm.method}: ${_fmt(Number(pm.amount || 0))}</span>`;
    });
  } else {
    paymentLine = payMethodText;
  }

  // 🔄 وضع المرتجع: نفس القالب بالظبط بس العناوين والإجمالي بلغة الاسترداد
  const isReturn = opts.docType === 'return';

  // ═══════════════════════════════════════════════════════════════
  // ↩️ قطع إيصال الاسترداد — بتتبني مرة وبتتركّب في القوالب الأربعة
  // ───────────────────────────────────────────────────────────────
  // المرتجع كان بياخد نفس ورقة البيع بشارة صغيرة وبس. ورقة الاسترداد
  // مستند مالي بيثبت إن العميل **استلم فلوسه**، فمحتاجة تلاتة زيادة:
  //   • شارة تتشاف من بعيد (مقلوبة أبيض على أسود) — على ورق حراري
  //     الفرق بين بيع واسترداد مايصحّش يتقرا بالتدقيق.
  //   • مرجع الفاتورة الأصلية وتاريخ بيعها — من غيرهم الورقة مالهاش سياق.
  //   • خانة توقيع الاستلام — ده الغرض من المستند أصلاً.
  // كلها جوه `buildReceiptHTML` بقصد: كده بتورث A4/الحراري والترجمة
  // وقوالب العرض الأربعة. قالب منفصل كان هيرمي ده كله.
  // ═══════════════════════════════════════════════════════════════
  const _esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const returnBadgeHtml = isReturn
    ? `<div style="text-align:center;margin:4px 0">
         <div style="background:#000;color:#fff;padding:5px 0;font-size:13px;font-weight:900;letter-spacing:3px">${L.refundBadge}</div>
         <div style="font-size:8px;font-weight:700;margin-top:2px;letter-spacing:1px">${L.refundBadgeEn}</div>
       </div>`
    : '';

  const returnRefHtml = (isReturn && (opts.sourceInvoice || opts.soldDateStr))
    ? `<table style="width:100%;border-collapse:collapse;margin:2px 0 4px">
         ${opts.sourceInvoice ? `<tr>
           <td style="text-align:${startA};padding:2px 3px;font-size:9px;font-weight:600">${L.fromInvoice}</td>
           <td style="text-align:${endA};padding:2px 3px;font-size:10px;font-weight:800;font-family:monospace" dir="ltr">${_esc(opts.sourceInvoice)}</td>
         </tr>` : ''}
         ${opts.soldDateStr ? `<tr>
           <td style="text-align:${startA};padding:2px 3px;font-size:9px;font-weight:600">${L.soldOn}</td>
           <td style="text-align:${endA};padding:2px 3px;font-size:9px;font-weight:700">${_esc(opts.soldDateStr)}</td>
         </tr>` : ''}
       </table>`
    : '';

  const returnSignHtml = isReturn
    ? `<table style="width:90%;margin:8px auto 4px;border-collapse:collapse">
         <tr>
           <td style="text-align:center;font-size:9px;font-weight:700;width:50%;padding:2px">${L.sigCustomer}</td>
           <td style="text-align:center;font-size:9px;font-weight:700;width:50%;padding:2px">${L.sigStaff}</td>
         </tr>
         <tr><td style="border-bottom:1px solid #000;height:28px"></td><td style="border-bottom:1px solid #000;height:28px"></td></tr>
       </table>
       <div style="text-align:center;font-size:8px;font-weight:600;margin-top:2px">${L.keepReceipt}</div>`
    : '';

  const totalLabel = isReturn ? L.refundTotal : (customerDueAmount > 0 ? L.dueToCustomer : L.total);
  // 💸 مستند المرتجع بيستخدم سطر الخصم لـ«رسوم مرتجع (تعويض)»
  const discountLabel = opts.discountLabel || L.discount;
  const totalValue = customerDueAmount > 0 ? customerDueAmount : total;
  const showSummary = items.length > 1 || totalDiscount > 0 || extraFeesAmount > 0 || vatAmount > 0;
  const showRemaining = remaining > 0.005 && paidAmount < total - 0.005;
  // 💳 رصيد العميل السابق (عليه) — المستخدمين طلبوا إن العميل اللي عليه فلوس
  //    يتفكّر بيها في آخر كل فاتورة بيشتريها. بييجي من المستدعي (رصيد ما قبل
  //    البيعة دي) وبنجمع عليه متبقي الفاتورة. إعداد printerShowClientBalance (افتراضي شغّال).
  const clientPrevBalance = Math.max(0, Number(opts.clientPrevBalance) || 0);
  const showClientBalance = !isReturn && clientPrevBalance > 0.005
    && settings.printerShowClientBalance !== false && settings.printerShowClientBalance !== 'false';
  const clientTotalDue = clientPrevBalance + (showRemaining ? remaining : 0);

  // ═══════════════════════ القالب 1: كلاسيكي (جداول وحدود) ═══════════════════════
  const buildTpl1 = () => {
    // 🔢 عمود «السعر» لوحده كان فيه إجمالي السطر (2 × 100 = 200) والعميل بيفتكره
    //    سعر القطعة (2026-10-16). بقى دايماً: الصنف | ك | سعر الوحدة | الإجمالي
    //    (قرار أسامة — شكل ثابت لكل الفواتير حتى لو الكمية 1).
    const showUnit = true;
    const cols = showUnit ? 4 : 3;
    let itemTableRows = '';
    items.forEach(item => {
      const name = item.name || L.itemDefault;
      const qty = item.qty || 1;
      const itemTotal = Number(item.price || 0) - Number(item.discount || 0);
      const unit = qty > 0 ? itemTotal / qty : itemTotal;
      const details = item.details || '';
      const imei = item.imei || '';
      itemTableRows += `<tr>
        <td style="border:1px solid #000;padding:3px;font-size:10px;text-align:${startA};font-weight:800">${name}</td>
        <td style="border:1px solid #000;padding:3px;text-align:center;font-size:10px;font-weight:700">${qty}</td>
        ${showUnit ? `<td style="border:1px solid #000;padding:3px 2px;text-align:center;font-size:9px;font-weight:700" dir="ltr">${_fmt(unit)}</td>` : ''}
        <td style="border:1px solid #000;padding:3px;text-align:${endA};font-size:10px;font-weight:800">${_fmt(itemTotal)}</td>
      </tr>`;
      if (details || imei) {
        let subInfo = details;
        if (imei) subInfo += (subInfo ? '<br>' : '') + rbT('IMEI:', { sewing: lang === 'en' ? 'S/N:' : 'مسلسل:' }) + imei;
        itemTableRows += `<tr><td colspan="${cols}" style="border:1px solid #000;border-top:0;padding:2px 3px;font-size:8px;text-align:${startA};color:#000;font-weight:600">${subInfo}</td></tr>`;
      }
    });
    return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><head><meta charset="UTF-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
@page{margin:0}
body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;direction:${dir};-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>

<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">
  ${companyLogo ? `<img src="${companyLogo}" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>` : ''}
  <div style="font-size:15px;font-weight:900;letter-spacing:2px">${companyName}</div>
  ${companyPhone ? `<div style="font-size:10px;font-weight:700;margin-top:2px">${companyPhone}</div>` : ''}
  ${companyAddress ? `<div style="font-size:9px;font-weight:600;margin-top:1px">${companyAddress}</div>` : ''}
  ${isTaxInvoice && vatNumber ? `<div style="font-size:9px;font-weight:700;margin-top:2px">${L.vatNo}: <span dir="ltr">${_esc(vatNumber)}</span></div>` : ''}
</div>

${isTaxInvoice ? `<div style="text-align:center;margin:3px 0 1px;border-bottom:1px dashed #000;padding-bottom:2px">
  <div style="font-size:11px;font-weight:900;letter-spacing:1px">${L.taxInvoice}</div>
  <div style="font-size:8px;font-weight:700;letter-spacing:1px">${L.taxInvoiceEn}</div>
</div>` : ''}
${returnBadgeHtml}

<table style="width:100%;border-collapse:collapse;margin:4px 0 3px;border-bottom:1px solid #000">
  <tr>
    <td style="text-align:${startA};padding:2px 3px"><span style="font-weight:900;font-size:11px">#${invoiceNumber}</span></td>
    <td style="text-align:${endA};padding:2px 3px"><span style="font-size:10px;font-weight:600">${dateStr}</span><br><span style="font-size:9px;font-weight:600">${timeStr}</span></td>
  </tr>
  ${customerName ? `<tr><td style="text-align:${startA};font-size:10px;font-weight:700;padding:1px 3px">${customerName}</td><td style="text-align:${endA};font-size:9px;font-weight:600;padding:1px 3px;direction:ltr">${customerPhone}</td></tr>` : ''}
  ${showSeller ? `<tr><td colspan="2" style="text-align:${startA};font-size:9px;font-weight:600;padding:1px 3px">${sellerLabel}: <b>${_esc(sellerRaw)}</b></td></tr>` : ''}
</table>
${returnRefHtml}

<table style="width:90%;margin:3px auto;border-collapse:collapse">
  <tr style="background:#000;color:#fff">
    <th style="border:1px solid #000;padding:3px;font-size:9px;text-align:${startA};width:${showUnit ? 38 : 48}%">${L.item}</th>
    <th style="border:1px solid #000;padding:3px;font-size:9px;text-align:center;width:${showUnit ? 11 : 14}%">${L.qty}</th>
    ${showUnit ? `<th style="border:1px solid #000;padding:3px 2px;font-size:9px;text-align:center;width:24%">${L.unitPrice || L.price}</th>` : ''}
    <th style="border:1px solid #000;padding:3px;font-size:9px;text-align:${endA};width:${showUnit ? 27 : 38}%">${showUnit ? L.total : L.price}</th>
  </tr>
  ${itemTableRows}
</table>

${showSummary ? `
<table style="width:90%;margin:2px auto;border-collapse:collapse">
  ${items.length > 1 ? `<tr><td style="text-align:${startA};font-size:10px;padding:2px 3px;font-weight:600">${L.subtotal} (${items.length} ${L.items})</td><td style="text-align:${endA};font-size:10px;font-weight:800;padding:2px 3px">${_fmt(subtotal)}</td></tr>` : ''}
  ${totalDiscount > 0 ? `<tr><td style="text-align:${startA};font-size:10px;padding:2px 3px;font-weight:600">${discountLabel}</td><td style="text-align:${endA};font-size:10px;padding:2px 3px;font-weight:700">- ${_fmt(totalDiscount)}</td></tr>` : ''}
  ${vatAmount > 0 ? `<tr><td style="text-align:${startA};font-size:10px;padding:2px 3px;font-weight:600">${L.taxable}</td><td style="text-align:${endA};font-size:10px;padding:2px 3px;font-weight:700">${_fmt(taxableTotal)}</td></tr>
  <tr><td style="text-align:${startA};font-size:10px;padding:2px 3px;font-weight:600">${vatLabel}</td><td style="text-align:${endA};font-size:10px;padding:2px 3px;font-weight:700">+ ${_fmt(vatAmount)}</td></tr>` : ''}
  ${extraFeesAmount > 0 ? `<tr><td style="text-align:${startA};font-size:10px;padding:2px 3px;font-weight:600">${extraFeesLabel}</td><td style="text-align:${endA};font-size:10px;padding:2px 3px;font-weight:700">+ ${_fmt(extraFeesAmount)}</td></tr>` : ''}
</table>` : ''}

${tradeinValue > 0 ? `
<div style="border:1px solid #000;margin:3px auto;width:90%;padding:2px 3px;font-size:8px">
  <div style="text-align:center;font-weight:800;font-size:9px;border-bottom:1px dashed #000;padding-bottom:1px;margin-bottom:2px">${L.tradein}</div>
  <div style="text-align:${startA}">${tradeinInfo}</div>
  ${tradeinImei ? `<div style="font-family:monospace;text-align:${startA}">IMEI: ${tradeinImei}</div>` : ''}
  <div style="text-align:${startA};font-weight:800;border-top:1px solid #000;margin-top:2px;padding-top:1px">${L.tradeinValue}: - ${_fmt(tradeinValue)}</div>
</div>` : ''}

<div style="text-align:center;padding:4px 0;margin:4px 0;border-top:2px solid #000;border-bottom:2px solid #000">
  <span style="font-size:9px;font-weight:700">${totalLabel}</span><br>
  <span style="font-size:14px;font-weight:900">${_fmt(totalValue)} ${L.currency}</span>
</div>

<div style="text-align:center;font-size:10px;font-weight:700;padding:3px 0">${paymentLine}</div>

${showRemaining ? `
<table style="width:90%;margin:1px auto;border-collapse:collapse;font-size:9px">
  <tr><td style="text-align:${startA};padding:1px 3px">${L.paid}</td><td style="text-align:${endA};padding:1px 3px">${_fmt(paidAmount)}</td></tr>
  <tr><td style="text-align:${startA};padding:1px 3px;font-weight:800">${L.remaining}</td><td style="text-align:${endA};padding:1px 3px;font-weight:800">${_fmt(remaining)}</td></tr>
</table>` : ''}
${customerDueAmount > 0 ? `<div style="text-align:center;font-size:9px;font-weight:800;padding:2px 0">${L.paidToCustomer}: ${_fmt(customerDueAmount)}</div>` : ''}
${showClientBalance ? `
<table style="width:90%;margin:3px auto 1px;border-collapse:collapse;font-size:9px;border-top:1px dashed #000">
  <tr><td colspan="2" style="text-align:center;font-weight:800;padding:2px 3px 1px">${L.clientAccount}</td></tr>
  <tr><td style="text-align:${startA};padding:1px 3px">${L.prevBalance}</td><td style="text-align:${endA};padding:1px 3px">${_fmt(clientPrevBalance)}</td></tr>
  ${showRemaining ? `<tr><td style="text-align:${startA};padding:1px 3px">${L.thisInvoice}</td><td style="text-align:${endA};padding:1px 3px">${_fmt(remaining)}</td></tr>` : ''}
  <tr><td style="text-align:${startA};padding:1px 3px;font-weight:900">${L.totalDue}</td><td style="text-align:${endA};padding:1px 3px;font-weight:900;font-size:10px">${_fmt(clientTotalDue)}</td></tr>
</table>` : ''}

<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000">
  <div style="font-size:10px;font-weight:800;margin-bottom:5px">${footerMsg}</div>
  ${invoiceNoteHtml}${returnReasonHtml}
  ${returnSignHtml}
  ${waNoteHtml}
  ${safeBarcode}
  <div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px">${invoiceNumber}</div>
</div>
${ElosShopContacts.thermal(settings)}${ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>')}

</body></html>`;
  };

  // ═══════════════════════ القالب 2: عصري (مستوحى من تصميم الفاتورة الكامل، متظبّط للطابعة الحرارية) ═══════════════════════
  const buildTpl2 = () => {
    const sumRow = (lbl, val, bold) => `<div style="display:flex;justify-content:space-between;font-size:10px;padding:2px 4px;font-weight:${bold ? '800' : '600'}"><span>${lbl}</span><span dir="ltr">${val}</span></div>`;

    // صف بادچ غامق (أسود) — يطبع نضيف على الحرارية
    const DARK = '#111';

    // أحرف أولى من اسم المحل (بديل دائري عن الشعار لو مش مرفوع)
    const _nameWords = (companyName || '').trim().split(/\s+/).filter(Boolean);
    const initials = (_nameWords.length >= 2 ? _nameWords.slice(0, 2).map(w => w[0]).join('') : (_nameWords[0] || '').slice(0, 2)).toUpperCase() || (ElosBrand.hidden() ? '' : 'E');

    let itemRows = '';
    items.forEach((item, idx) => {
      const name = item.name || L.itemDefault;
      const qty = item.qty || 1;
      const itemTotal = Number(item.price || 0) - Number(item.discount || 0);
      const unit = qty > 0 ? itemTotal / qty : itemTotal;
      const details = item.details || '';
      const imei = item.imei || '';
      let subInfo = details;
      if (imei) subInfo += (subInfo ? ' • ' : '') + rbT('IMEI:', { sewing: lang === 'en' ? 'S/N:' : 'مسلسل:' }) + imei;
      const lastBorder = idx === items.length - 1 ? '' : 'border-bottom:1px dashed #999;';
      itemRows += `<tr style="${lastBorder}">
        <td style="padding:5px 4px;font-size:10px;font-weight:800;text-align:${startA};vertical-align:top">${name}${subInfo ? `<div style="font-size:7px;color:#555;font-weight:600;margin-top:1px">${subInfo}</div>` : ''}</td>
        <td style="padding:5px 2px;font-size:10px;font-weight:700;text-align:center;vertical-align:top">${qty}</td>
        <td style="padding:5px 2px;font-size:9px;font-weight:600;text-align:center;vertical-align:top" dir="ltr">${item.price != null ? _fmt(unit) : '—'}</td>
        <td style="padding:5px 4px;font-size:10px;font-weight:900;text-align:${endA};vertical-align:top" dir="ltr">${_fmt(itemTotal)}</td>
      </tr>`;
    });

    return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}"><head><meta charset="UTF-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
@page{margin:0}
body{font-family:Arial,sans-serif;margin:0;padding:8px 7%;color:#111;font-size:11px;line-height:1.3;direction:${dir};-webkit-print-color-adjust:exact;print-color-adjust:exact}
.elos-dark{background:${DARK};color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>

<!-- HEADER: شعار + اسم المحل + بيانات -->
<div style="text-align:center;padding-bottom:6px">
  ${companyLogo
    ? `<img src="${companyLogo}" style="width:42%;object-fit:contain;margin-bottom:3px" /><br>`
    : `<div class="elos-dark" style="width:58px;height:58px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:22px;font-weight:900;letter-spacing:1px;margin-bottom:4px">${initials}</div><br>`}
  <div style="font-size:19px;font-weight:900;letter-spacing:2px">${companyName}</div>
  ${companyAddress ? `<div style="font-size:9px;color:#333;font-weight:600;margin-top:1px">— ${companyAddress} —</div>` : ''}
  ${isTaxInvoice && vatNumber ? `<div style="font-size:9px;color:#333;font-weight:700;margin-top:2px">${L.vatNo}: <span dir="ltr">${_esc(vatNumber)}</span></div>` : ''}
</div>

<!-- عنوان الفاتورة + بادچ الرقم -->
<div style="display:flex;justify-content:space-between;align-items:center;border-top:2px solid ${DARK};border-bottom:2px solid ${DARK};padding:7px 2px;margin:7px 0">
  <div style="text-align:${startA};line-height:1.05">
    <div style="font-size:${isTaxInvoice ? '12px' : '16px'};font-weight:900;letter-spacing:1px">${isReturn ? 'RETURN' : (isTaxInvoice ? 'SIMPLIFIED TAX INVOICE' : 'INVOICE')}</div>
    <div style="font-size:12px;font-weight:700;color:#333">${isReturn ? 'فاتورة مرتجع' : (isTaxInvoice ? 'فاتورة ضريبية مبسطة' : 'فاتورة')}</div>
  </div>
  <div class="elos-dark" style="border-radius:6px;padding:6px 11px;font-size:13px;font-weight:800;letter-spacing:1px" dir="ltr">${invoiceNumber}</div>
</div>

<!-- التاريخ والوقت -->
<div style="display:flex;justify-content:space-between;font-size:9px;color:#333;font-weight:700;margin-bottom:7px;padding:0 4px">
  <span dir="ltr">${stripMarks(dateStr)}</span><span dir="ltr">${stripMarks(timeStr)}</span>
</div>
${showSeller ? `<div style="font-size:9px;color:#333;font-weight:700;margin:-4px 0 7px;padding:0 4px">${sellerLabel}: ${_esc(sellerRaw)}</div>` : ''}

<!-- العميل -->
${customerName ? `<div style="display:flex;justify-content:space-between;align-items:center;border:1.5px solid ${DARK};border-radius:6px;padding:6px 8px;margin-bottom:7px">
  <span style="font-size:9px;font-weight:700;color:#333">${lang === 'en' ? 'Customer' : 'العميل'}</span>
  <span style="font-weight:800;font-size:11px;text-align:${endA}">${customerName}${customerPhone ? `<span style="font-size:9px;font-weight:600;color:#444"> · <span dir="ltr">${customerPhone}</span></span>` : ''}</span>
</div>` : ''}

<!-- جدول الأصناف -->
<table style="width:100%;border-collapse:collapse;border-radius:6px;overflow:hidden">
  <tr class="elos-dark">
    <th style="padding:5px 4px;font-size:9px;text-align:${startA};width:46%;line-height:1.1">${L.item}<div style="font-size:7px;font-weight:600;opacity:.85">${lang === 'en' ? 'البيان' : 'Item'}</div></th>
    <th style="padding:5px 2px;font-size:9px;text-align:center;width:13%;line-height:1.1">${L.qty}<div style="font-size:7px;font-weight:600;opacity:.85">${lang === 'en' ? 'الكمية' : 'Qty'}</div></th>
    <th style="padding:5px 2px;font-size:9px;text-align:center;width:19%;line-height:1.1">${L.price}<div style="font-size:7px;font-weight:600;opacity:.85">${lang === 'en' ? 'السعر' : 'Price'}</div></th>
    <th style="padding:5px 4px;font-size:9px;text-align:${endA};width:22%;line-height:1.1">${L.total}<div style="font-size:7px;font-weight:600;opacity:.85">${lang === 'en' ? 'الإجمالي' : 'Total'}</div></th>
  </tr>
  ${itemRows}
</table>

${showSummary ? `<div style="border-top:1px dashed ${DARK};margin-top:7px;padding-top:4px">
  ${items.length > 1 ? sumRow(`${L.subtotal} (${items.length} ${L.items})`, _fmt(subtotal), true) : ''}
  ${totalDiscount > 0 ? sumRow(discountLabel, '- ' + _fmt(totalDiscount)) : ''}
  ${vatAmount > 0 ? sumRow(L.taxable, _fmt(taxableTotal)) + sumRow(vatLabel, '+ ' + _fmt(vatAmount)) : ''}
  ${extraFeesAmount > 0 ? sumRow(extraFeesLabel, '+ ' + _fmt(extraFeesAmount)) : ''}
</div>` : ''}

${tradeinValue > 0 ? `
<div style="font-size:9px;border:1px dashed ${DARK};border-radius:6px;padding:4px 6px;margin:5px 0">
  <div style="text-align:center;font-weight:800">${L.tradein}</div>
  <div style="text-align:${startA}">${tradeinInfo}</div>
  ${tradeinImei ? `<div style="font-family:monospace;text-align:${startA}">IMEI: ${tradeinImei}</div>` : ''}
  <div style="text-align:${startA};font-weight:800">${L.tradeinValue}: - ${_fmt(tradeinValue)}</div>
</div>` : ''}

<!-- صندوق الإجمالي -->
<div class="elos-dark" style="display:flex;justify-content:space-between;align-items:center;border-radius:8px;padding:10px 12px;margin:8px 0">
  <div style="font-size:22px;font-weight:900" dir="ltr">${_fmt(totalValue)} <span style="font-size:11px;font-weight:700">${L.currency}</span></div>
  <div style="text-align:${endA};font-size:11px;font-weight:800;line-height:1.1">${totalLabel}<div style="font-size:8px;font-weight:600;opacity:.85">TOTAL</div></div>
</div>

<div style="text-align:center;font-size:11px;font-weight:800;margin:4px 0 3px">${paymentLine}</div>

${showRemaining ? `<div style="margin-top:2px">${sumRow(L.paid, _fmt(paidAmount))}${sumRow(L.remaining, _fmt(remaining), true)}</div>` : ''}
${customerDueAmount > 0 ? `<div style="text-align:center;font-size:9px;font-weight:800;padding:2px 0">${L.paidToCustomer}: ${_fmt(customerDueAmount)}</div>` : ''}
${showClientBalance ? `
<div style="margin-top:5px;padding-top:3px;border-top:1px dashed #000">
  <div style="text-align:center;font-size:9px;font-weight:800;margin-bottom:1px">${L.clientAccount}</div>
  ${sumRow(L.prevBalance, _fmt(clientPrevBalance))}
  ${showRemaining ? sumRow(L.thisInvoice, _fmt(remaining)) : ''}
  ${sumRow(L.totalDue, _fmt(clientTotalDue), true)}
</div>` : ''}

<!-- شكر + باركود -->
<div style="text-align:center;margin-top:9px">
  <div style="font-size:10px;font-weight:800;letter-spacing:1px;margin-bottom:6px">— ${footerMsg} —</div>
  ${invoiceNoteHtml}${returnReasonHtml}
  ${returnSignHtml}
  ${waNoteHtml}
  ${safeBarcode}
  <div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px" dir="ltr">${invoiceNumber}</div>
</div>

${companyPhone || companyAddress ? `<div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;font-size:8px;font-weight:600;color:#333;margin-top:7px">${companyPhone ? `<span dir="ltr">${companyPhone}</span>` : ''}${companyAddress ? `<span>${companyAddress}</span>` : ''}</div>` : ''}${ElosShopContacts.has(settings) ? `<div style="text-align:center">${ElosShopContacts.thermal(settings)}</div>` : ''}

<div class="elos-dark" style="text-align:center;padding:6px;margin:9px 0 0;border-radius:6px;font-size:8px;font-weight:700;letter-spacing:1px">
  <span dir="ltr">${invoiceNumber}</span>${ElosBrand.html(' · ELOS ACCOUNTING SYSTEM')}
</div>

</body></html>`;
  };

  // ═══════════════════════ قالب A4: ورق كبير (اللي العميل النهائي بيشوفه) ═══════════════════════
  const buildA4 = () => {
    const A = window.A4Invoice;
    const accent = A.accent(settings);
    const _e = typeof escapeHtml === 'function' ? escapeHtml : (x) => String(x == null ? '' : x);
    const T = lang === 'en'
      ? { title: isReturn ? L.returnTitle : (isTaxInvoice ? L.taxInvoice : 'INVOICE'), titleEn: isReturn ? L.returnTitleEn : (isTaxInvoice ? L.taxInvoiceEn : 'فاتورة مبيعات'), date:'Date', time:'Time', customer:'Customer', phone:'Phone', seller:'Payment',
          no:'#', item:'Description', qty:'Qty', unit:'Unit Price', disc:'Discount', line:'Amount',
          subtotal:'Subtotal', total:'Total Due', paid:'Paid', remaining:'Balance Due', method:'Payment Method',
          settled:'PAID IN FULL', due:'Balance Due', custSign:'Customer Signature', shopSign:'Authorized Signature',
          items: items.length === 1 ? 'item' : 'items', tableTitle:'Invoice Details' }
      : { title: isReturn ? L.returnTitle : (isTaxInvoice ? L.taxInvoice : 'فاتورة مبيعات'), titleEn: isReturn ? L.returnTitleEn : (isTaxInvoice ? L.taxInvoiceEn : 'SALES INVOICE'), date:'التاريخ', time:'الوقت', customer:'العميل', phone:'الهاتف', seller:'الدفع',
          no:'م', item:'البيان', qty:'الكمية', unit:'سعر الوحدة', disc:'الخصم', line:'الإجمالي',
          subtotal:'المجموع الفرعي', total:'الإجمالي المستحق', paid:'المدفوع', remaining:'المتبقي', method:'طريقة الدفع',
          settled:'تم السداد بالكامل', due:'مبلغ متبقٍ', custSign:'توقيع العميل', shopSign:'توقيع البائع',
          items: items.length === 1 ? 'صنف' : (items.length <= 10 ? 'أصناف' : 'صنف'), tableTitle:'تفاصيل الفاتورة' };

    // 🧾 إخفاء الضريبة من أعلى الفاتورة (إعداد a4HideHeaderTax): العنوان بيرجع «فاتورة مبيعات» وكارت الرقم الضريبي بيختفي، والإجماليات ما بتتغيرش
    const hideTaxTitle = settings.a4HideHeaderTax === true && isTaxInvoice;
    const headTitle = hideTaxTitle ? (lang === 'en' ? 'INVOICE' : 'فاتورة مبيعات') : T.title;
    const headTitleEn = hideTaxTitle ? (lang === 'en' ? 'فاتورة مبيعات' : 'SALES INVOICE') : T.titleEn;

    const anyDisc = items.some(i => Number(i.discount || 0) > 0);
    let rows = '';
    items.forEach((item, idx) => {
      const qty = Number(item.qty || 1);
      const gross = Number(item.price || 0);
      const disc = Number(item.discount || 0);
      const net = gross - disc;
      const unit = qty > 0 ? gross / qty : gross;
      let sub = item.details || '';
      if (item.imei) sub += (sub ? ' • ' : '') + rbT('IMEI: ', { sewing: lang === 'en' ? 'S/N: ' : 'مسلسل: ' }) + item.imei;
      rows += '<tr>'
        + '<td class="num" style="width:7%;color:#94a3b8;font-weight:700">' + (idx + 1) + '</td>'
        + '<td style="width:' + (anyDisc ? '39%' : '49%') + '"><div class="it-name">' + _e(item.name || L.itemDefault) + '</div>'
        + (sub ? '<div class="it-sub">' + _e(sub) + '</div>' : '') + '</td>'
        + '<td class="num" style="width:10%">' + qty + '</td>'
        + '<td class="num" style="width:16%">' + _fmt(unit) + '</td>'
        + (anyDisc ? '<td class="num" style="width:12%;color:#b91c1c">' + (disc > 0 ? '- ' + _fmt(disc) : '—') + '</td>' : '')
        + '<td class="num" style="width:18%;font-weight:800">' + _fmt(net) + '</td>'
        + '</tr>';
    });

    let trows = '';
    trows += '<div class="trow"><span>' + T.subtotal + ' (' + items.length + ' ' + T.items + ')</span><b>' + _fmt(subtotal) + '</b></div>';
    if (totalDiscount > 0) trows += '<div class="trow"><span>' + discountLabel + '</span><b style="color:#b91c1c">- ' + _fmt(totalDiscount) + '</b></div>';
    if (vatAmount > 0) {
      trows += '<div class="trow"><span>' + L.taxable + '</span><b>' + _fmt(taxableTotal) + '</b></div>';
      trows += '<div class="trow"><span>' + vatLabel + '</span><b>+ ' + _fmt(vatAmount) + '</b></div>';
    }
    if (extraFeesAmount > 0) trows += '<div class="trow"><span>' + extraFeesLabel + '</span><b>+ ' + _fmt(extraFeesAmount) + '</b></div>';
    if (tradeinValue > 0) trows += '<div class="trow"><span>' + L.tradeinValue + (tradeinInfo ? ' (' + _e(tradeinInfo) + ')' : '') + '</span><b style="color:#b91c1c">- ' + _fmt(tradeinValue) + '</b></div>';
    if (showRemaining) {
      trows += '<div class="trow"><span>' + T.paid + '</span><b style="color:#166534">' + _fmt(paidAmount) + '</b></div>';
      trows += '<div class="trow"><span>' + T.remaining + '</span><b style="color:#b91c1c">' + _fmt(remaining) + '</b></div>';
    }
    // 💳 حساب العميل (رصيد سابق + متبقي الفاتورة = إجمالي المستحق) — تحت صندوق الإجمالي
    const clientBalanceHtml = showClientBalance
      ? '<div class="note" style="margin-top:8px"><b>' + L.clientAccount + ':</b> '
        + L.prevBalance + ' <b dir="ltr">' + _fmt(clientPrevBalance) + '</b> ' + L.currency
        + (showRemaining ? ' + ' + L.thisInvoice + ' <b dir="ltr">' + _fmt(remaining) + '</b> ' + L.currency : '')
        + ' — <b>' + L.totalDue + ': <span dir="ltr">' + _fmt(clientTotalDue) + '</span> ' + L.currency + '</b></div>'
      : '';

    let h = A.open({ lang: lang, dir: dir, accent: accent, title: companyName + ' — ' + headTitle });
    h += A.header({ logo: companyLogo, companyName: companyName, address: companyAddress, phone: companyPhone,
                    title: headTitle, titleEn: headTitleEn, number: invoiceNumber });
    h += A.cards([
      { k: T.customer, v: customerName ? _e(customerName) : '' },
      { k: T.phone, v: customerPhone ? '<span dir="ltr">' + _e(customerPhone) + '</span>' : '' },
      { k: T.date, v: '<span dir="ltr">' + stripMarks(dateStr) + '</span>' },
      { k: T.time, v: '<span dir="ltr">' + stripMarks(timeStr) + '</span>' },
      // 🧾 الرقم الضريبي — على الفاتورة الضريبية بس
      { k: L.vatNo, v: (isTaxInvoice && vatNumber && !hideTaxTitle) ? '<span dir="ltr">' + _e(vatNumber) + '</span>' : '' },
      // 🧑‍💼 البائع / الكاشير
      { k: sellerLabel, v: showSeller ? _e(sellerRaw) : '' }
    ]);

    h += '<div class="sect">' + T.tableTitle + '</div>';
    h += '<table class="items"><thead><tr>'
      + '<th>' + T.no + '</th><th style="text-align:' + startA + '">' + T.item + '</th><th>' + T.qty + '</th><th>' + T.unit + '</th>'
      + (anyDisc ? '<th>' + T.disc + '</th>' : '') + '<th>' + T.line + '</th>'
      + '</tr></thead><tbody>' + rows + '</tbody></table>';

    if (tradeinValue > 0 && (tradeinInfo || tradeinImei)) {
      h += '<div class="note"><b>' + L.tradein + ':</b> ' + _e(tradeinInfo) + (tradeinImei ? ' — IMEI: ' + _e(tradeinImei) : '') + '</div>';
    }

    h += '<div class="bottom">'
      + '<div class="side">'
      + '<div class="pay"><div class="k">' + T.method + '</div><div class="v">' + paymentLine + '</div>'
      + (showRemaining ? '<span class="pill pill-due">' + T.due + ': ' + _fmt(remaining) + ' ' + L.currency + '</span>'
                       : '<span class="pill pill-ok">' + T.settled + '</span>')
      + '</div></div>'
      + '<div class="tbox">' + trows
      + '<div class="tgrand"><span class="lbl">' + (customerDueAmount > 0 ? L.dueToCustomer : T.total) + '</span>'
      + '<span class="val">' + _fmt(totalValue) + ' ' + L.currency + '</span></div>'
      + '</div>'
      + '</div>';
    h += clientBalanceHtml;
    // 📝 ملاحظة الفاتورة — نفس صندوق .note بتاع الاستبدال/الشروط
    if (invoiceNoteRaw) h += '<div class="note"><b>' + L.invoiceNote + ':</b> ' + _escNote(invoiceNoteRaw) + '</div>';

    if (settings.a4InvoiceTerms) h += '<div class="note">' + String(settings.a4InvoiceTerms).replace(/\n/g, '<br>') + '</div>';
    if (settings.a4HideSignature !== true) h += A.signature(T.custSign, T.shopSign);

    h += ElosShopContacts.a4(settings, accent);
    h += A.footer({ thanks: footerMsg, contact: [companyPhone, companyAddress].filter(Boolean).join(' • '),
                    barcode: safeBarcode, number: invoiceNumber, waNote: waInboundNote });
    h += A.close();
    return h;
  };

  if (settings.posInvoicePaper === 'a4' && window.A4Invoice) return buildA4();
  return template === 'template2' ? buildTpl2() : buildTpl1();
};

/**
 * بناء HTML إيصال شراء جهاز من زبون
 * @param {Object} opts - بيانات الشراء
 * @returns {string} HTML جاهز للطباعة
 */
// ═══════════════════════════════════════════════════════════════════
// 📱 سطر مواصفات الجهاز — مصدر واحد لكل الطباعات والعرض
// ───────────────────────────────────────────────────────────────────
// كان معرّف في `pos.js` وبس، وصفحة التقارير عندها نسخة أفقر مكتوبة
// بالإيد: `[storage, color, condition]` — **بلا رام**، وبلا بطارية ولا
// كرتونة، وبتطبع `new` بدل «جديد». فالعميل اللي بيطبع فاتورته من نقطة
// البيع بيشوف الرام، واللي بيطبعها من التقارير لأ.
// هنا عشان `receipt-builder.js` بيتحمّل **قبل** `pos.js` و`reports-sales.js`
// في الصفحتين — فالاتنين بيشوفوها.
// ═══════════════════════════════════════════════════════════════════
window.deviceSpecLine = function(d) {
  if (!d) return '';
  // 🧵 ماكينة: نوعها · خيوطها · الموتور · اللون · الحالة (من غير سعة/رام/بطارية)
  if (window.ELOS_INDUSTRY && typeof ELOS_INDUSTRY.has === 'function' && ELOS_INDUSTRY.has('machineCategory')) {
    const COND = { new: 'جديد', used: 'مستعمل', like_new: 'كالجديد', refurbished: 'مجدد', faulty: 'به عيب' };
    const p = [];
    if (d.machine_category) p.push(String(d.machine_category));
    if (d.thread_count) p.push(d.thread_count + ' خيوط');
    if (d.power_type) p.push(String(d.power_type));
    if (d.color) p.push(String(d.color));
    const c = d.condition ? (COND[String(d.condition).toLowerCase()] || d.condition) : '';
    if (c) p.push(c);
    if (d.motor_condition) p.push('موتور ' + d.motor_condition);
    return p.join(' · ');
  }
  const CONDITIONS = { new: 'جديد', used: 'مستعمل', like_new: 'كالجديد', refurbished: 'مجدد', faulty: 'به عيب' };
  const parts = [];
  if (d.storage) parts.push(String(d.storage));
  if (d.ram) parts.push('رام ' + String(d.ram));
  if (d.color) parts.push(String(d.color));
  const cond = d.condition ? (CONDITIONS[String(d.condition).toLowerCase()] || d.condition) : '';
  if (cond) parts.push(cond);
  const batt = Number(d.battery_health);
  if (Number.isFinite(batt) && batt > 0) parts.push('بطارية ' + batt + '%');
  // 🔁 دورات الشحن (M187) — أبل المستعمل بس (السيرفر بيخزّن NULL لغير كده).
  //    '' و null لازم مايطلعوش: Number('') = 0 فبيقعوا في شرط > 0
  const cyc = (d.battery_cycles === null || d.battery_cycles === undefined || d.battery_cycles === '') ? NaN : Number(d.battery_cycles);
  if (Number.isFinite(cyc) && cyc > 0) parts.push('دورات شحن ' + Math.round(cyc));
  // الكرتونة: بنعرضها لو معروفة صراحةً (بدون/بكرتونة) — undefined يعني مش متسجّلة
  if (d.has_box === 1 || d.has_box === true || d.has_box === 'with_box') parts.push('بالكرتونة');
  else if (d.has_box === 0 || d.has_box === false || d.has_box === 'without_box') parts.push('بدون كرتونة');
  // 📶 ضريبة NTRA على الجهاز (devices.ntra_tax) — كانت بتبان على كارت نقطة البيع بس
  //    ومش في الفاتورة (ورقة الموظفين 2026-11-03). معلومة على الجهاز، مش بند بيتجمع.
  const ntra = Number(d.ntra_tax);
  if (Number.isFinite(ntra) && ntra > 0) {
    const n = typeof fmt === 'function' ? fmt(ntra) : ntra.toLocaleString('en-US');
    parts.push('ضريبة NTRA ' + n + ' ج.م');
  }
  return parts.join(' · ');
};

window.buildPurchaseReceiptHTML = function(opts) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const _fmt = typeof fmt === 'function' ? fmt : (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
  const _barcode = typeof generateBarcodeSVG === 'function' ? (code) => generateBarcodeSVG(code) : (code) => `<div style="font-family:monospace;font-size:12px;font-weight:900">${code}</div>`;

  const invoiceNumber = opts.invoiceNumber || '';
  const dateStr = opts.dateStr || new Date().toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = opts.timeStr || new Date().toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  const sellerName = opts.sellerName || '';
  const sellerPhone = opts.sellerPhone || '';
  const deviceName = opts.deviceName || rbT('جهاز', { sewing: 'ماكينة' });
  const deviceDetails = opts.deviceDetails || '';
  const deviceImei = opts.deviceImei || '';
  const cost = opts.cost || 0;
  const paymentMethod = opts.paymentMethod || 'كاش';

  return `<!DOCTYPE html>
<html lang="ar"><head><meta charset="UTF-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
@page{margin:0}
body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>

<!-- HEADER -->
<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">
  ${settings.companyLogo ? `<img src="${settings.companyLogo}" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>` : ''}
  <div style="font-size:15px;font-weight:900;letter-spacing:2px">${settings.companyName || ElosBrand.fallback()}</div>
  ${companyPhone ? `<div style="font-size:10px;font-weight:700;margin-top:2px">${companyPhone}</div>` : ''}
  ${companyAddress ? `<div style="font-size:9px;font-weight:600;margin-top:1px">${companyAddress}</div>` : ''}
</div>

<!-- BADGE -->
<div style="text-align:center;padding:4px 0;margin:3px 0;border-bottom:1px solid #000">
  <span style="background:#000;color:#fff;padding:2px 10px;font-size:10px;font-weight:800;letter-spacing:1px">${rbT('إيصال شراء جهاز', { sewing: 'إيصال شراء ماكينة' })}</span>
</div>

<!-- INFO -->
<table style="width:100%;border-collapse:collapse;margin:3px 0;border-bottom:1px solid #000">
  <tr>
    <td style="text-align:right;padding:2px 3px"><span style="font-weight:900;font-size:11px">#${invoiceNumber}</span></td>
    <td style="text-align:left;padding:2px 3px"><span style="font-size:10px;font-weight:600">${dateStr}</span><br><span style="font-size:9px;font-weight:600">${timeStr}</span></td>
  </tr>
</table>

<!-- SELLER INFO -->
<table style="width:90%;margin:3px auto;border-collapse:collapse;border:1px solid #000">
  <tr style="background:#000;color:#fff">
    <th colspan="2" style="padding:3px;font-size:9px;text-align:center">بيانات البائع</th>
  </tr>
  <tr>
    <td style="border:1px solid #000;padding:3px;font-size:10px;text-align:right;font-weight:600;width:35%">الاسم</td>
    <td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:800">${sellerName}</td>
  </tr>
  ${sellerPhone ? `<tr>
    <td style="border:1px solid #000;padding:3px;font-size:10px;text-align:right;font-weight:600">الهاتف</td>
    <td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:700;direction:ltr">${sellerPhone}</td>
  </tr>` : ''}
</table>

<!-- DEVICE INFO -->
<table style="width:90%;margin:4px auto;border-collapse:collapse;border:1px solid #000">
  <tr style="background:#000;color:#fff">
    <th colspan="2" style="padding:3px;font-size:9px;text-align:center">${rbT('بيانات الجهاز', { sewing: 'بيانات الماكينة' })}</th>
  </tr>
  <tr>
    <td colspan="2" style="border:1px solid #000;padding:4px;text-align:center;font-size:11px;font-weight:900">${deviceName}</td>
  </tr>
  ${deviceDetails ? `<tr>
    <td colspan="2" style="border:1px solid #000;padding:2px 3px;text-align:center;font-size:9px;font-weight:600">${deviceDetails}</td>
  </tr>` : ''}
  ${deviceImei ? `<tr>
    <td colspan="2" style="border:1px solid #000;padding:2px 3px;text-align:center;font-size:8px;font-weight:600;font-family:monospace">${rbT('IMEI', { sewing: 'مسلسل' })}: ${deviceImei}</td>
  </tr>` : ''}
</table>

<!-- TOTAL -->
<div style="text-align:center;padding:4px 0;margin:4px 0;border-top:2px solid #000;border-bottom:2px solid #000">
  <span style="font-size:9px;font-weight:700">المبلغ المدفوع للبائع</span><br>
  <span style="font-size:14px;font-weight:900">${_fmt(cost)} ج.م</span>
</div>

<!-- PAYMENT -->
<div style="text-align:center;font-size:10px;font-weight:700;padding:3px 0">${paymentMethod}</div>

<!-- SIGNATURES -->
<table style="width:90%;margin:6px auto;border-collapse:collapse">
  <tr>
    <td style="text-align:center;font-size:9px;font-weight:700;width:50%;padding:2px">توقيع البائع</td>
    <td style="text-align:center;font-size:9px;font-weight:700;width:50%;padding:2px">توقيع المشتري</td>
  </tr>
  <tr>
    <td style="border-bottom:1px solid #000;height:25px"></td>
    <td style="border-bottom:1px solid #000;height:25px"></td>
  </tr>
</table>

<!-- FOOTER -->
<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000">
  <div style="font-size:10px;font-weight:800;margin-bottom:5px">${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}</div>
  ${_barcode(invoiceNumber.replace(/[^A-Z0-9]/gi, '').slice(-12))}
  <div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px">${invoiceNumber}</div>
</div>
${ElosShopContacts.thermal(settings)}${ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>')}

</body></html>`;
};

// ═══════════════════════════════════════════════════════════════
// 🧾 فاتورة مشتريات (توريد) — حراري أو A4 حسب «مقاس ورق فاتورة البيع»
//    (posInvoicePaper): المحل اللي طابعته حرارية بياخدها حراري، وA4 بياخدها A4.
//    opts.paper ('a4'|'thermal') بيغلب الإعداد لو اتبعت.
//    الـA4 بتستخدم نفس هوية A4Invoice بتاعة فاتورة البيع:
//    هيدر المحل/اللوجو، أبيض وأسود افتراضي (a4ColorMode)، white_label بيخفي اسم ELOS،
//    والعملة وصيغة الأرقام بيتطبقوا من الغلاف في آخر الملف.
//    opts: { invoiceNumber, dateStr, timeStr, partyLabel ('المورد'|'البائع'), partyName, partyPhone,
//            items:[{name, details, qty, unitCost, total}], total, paid, paymentMethod, notes, userName }
// ═══════════════════════════════════════════════════════════════
// الباقي فلوس **لصاحب البضاعة** (إحنا اللي علينا) — مش «على المورد».
// partyLabel من purchases.js: 'المورد' أو 'البائع (عميل)' لما بنشتري جهاز من عميل.
// بيرجّع { remaining, due, sign } بالكلام الصح للطرف.
function purchasePayee(partyLabel) {
  const seller = /البائع|عميل/.test(String(partyLabel || ''));
  return seller
    ? { remaining: 'المتبقي للبائع', due: 'متبقٍ للبائع', sign: 'توقيع البائع' }
    : { remaining: 'المتبقي للمورد', due: 'متبقٍ للمورد', sign: 'توقيع المورد' };
}

window.buildPurchaseInvoiceHTML = function(opts) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const A = window.A4Invoice;
  const paper = opts.paper || (settings.posInvoicePaper === 'a4' ? 'a4' : 'thermal');
  if (paper !== 'a4' || !A) return buildPurchaseInvoiceThermal(opts, settings);
  const _fmt = typeof fmt === 'function' ? fmt : (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
  const _e = typeof escapeHtml === 'function' ? escapeHtml : (x) => String(x == null ? '' : x);
  const stripMarks = (s) => String(s == null ? '' : s).replace(/[‎‏‪-‮⁦-⁩؜]/g, '');
  const dir = 'rtl', startA = 'right';
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const accent = A.accent(settings);
  const items = opts.items || [];
  const total = Number(opts.total != null ? opts.total : items.reduce((s, i) => s + (Number(i.total) || 0), 0)) || 0;
  const paid = Number(opts.paid) || 0;
  const remaining = Math.max(0, Math.round((total - paid) * 100) / 100);
  const invoiceNumber = opts.invoiceNumber || '';
  const dateStr = opts.dateStr || new Date().toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = opts.timeStr || '';
  const partyLabel = opts.partyLabel || 'المورد';
  const payee = purchasePayee(partyLabel);
  const T = { title: 'فاتورة مشتريات', titleEn: 'PURCHASE INVOICE', date: 'التاريخ', time: 'الوقت', phone: 'الهاتف', no: 'م',
              item: 'البيان', qty: 'الكمية', unit: 'سعر الوحدة', line: 'الإجمالي', total: 'إجمالي الفاتورة', paid: 'المدفوع',
              remaining: payee.remaining, method: 'طريقة الدفع', settled: 'تم السداد بالكامل', due: payee.due,
              by: 'بواسطة', tableTitle: 'تفاصيل الفاتورة', recv: 'توقيع المستلم', sup: payee.sign };

  let rows = '';
  items.forEach((item, idx) => {
    const qty = Number(item.qty || 1);
    const unit = Number(item.unitCost || 0);
    const line = item.total != null ? Number(item.total) : qty * unit;
    rows += '<tr>'
      + '<td class="num" style="width:7%;color:#94a3b8;font-weight:700">' + (idx + 1) + '</td>'
      + '<td style="width:49%"><div class="it-name">' + _e(item.name || 'صنف') + '</div>'
      + (item.details ? '<div class="it-sub">' + _e(item.details) + '</div>' : '') + '</td>'
      + '<td class="num" style="width:10%">' + qty + '</td>'
      + '<td class="num" style="width:16%">' + _fmt(unit) + '</td>'
      + '<td class="num" style="width:18%;font-weight:800">' + _fmt(line) + '</td>'
      + '</tr>';
  });

  let trows = '';
  trows += '<div class="trow"><span>' + T.total + ' (' + items.length + ' ' + (items.length === 1 ? 'صنف' : (items.length <= 10 ? 'أصناف' : 'صنف')) + ')</span><b>' + _fmt(total) + '</b></div>';
  trows += '<div class="trow"><span>' + T.paid + '</span><b style="color:#166534">' + _fmt(paid) + '</b></div>';
  trows += '<div class="trow"><span>' + T.remaining + '</span><b style="color:#b91c1c">' + _fmt(remaining) + '</b></div>';

  let h = A.open({ lang: 'ar', dir: dir, accent: accent, title: companyName + ' — ' + T.title });
  h += A.header({ logo: settings.companyLogo || '', companyName: companyName, address: companyAddress, phone: companyPhone,
                  title: T.title, titleEn: T.titleEn, number: invoiceNumber });
  h += A.cards([
    { k: partyLabel, v: opts.partyName ? _e(opts.partyName) : '' },
    { k: T.phone, v: opts.partyPhone ? '<span dir="ltr">' + _e(opts.partyPhone) + '</span>' : '' },
    { k: T.date, v: '<span dir="ltr">' + stripMarks(dateStr) + '</span>' },
    { k: T.time, v: timeStr ? '<span dir="ltr">' + stripMarks(timeStr) + '</span>' : '' },
    { k: T.by, v: opts.userName ? _e(opts.userName) : '' }
  ]);
  h += '<div class="sect">' + T.tableTitle + '</div>';
  h += '<table class="items"><thead><tr>'
    + '<th>' + T.no + '</th><th style="text-align:' + startA + '">' + T.item + '</th><th>' + T.qty + '</th><th>' + T.unit + '</th><th>' + T.line + '</th>'
    + '</tr></thead><tbody>' + rows + '</tbody></table>';
  h += '<div class="bottom">'
    + '<div class="side"><div class="pay"><div class="k">' + T.method + '</div><div class="v">' + _e(opts.paymentMethod || 'كاش') + '</div>'
    + (remaining > 0 ? '<span class="pill pill-due">' + T.due + ': ' + _fmt(remaining) + ' ج.م</span>'
                     : '<span class="pill pill-ok">' + T.settled + '</span>')
    + '</div></div>'
    + '<div class="tbox">' + trows
    + '<div class="tgrand"><span class="lbl">' + T.total + '</span><span class="val">' + _fmt(total) + ' ج.م</span></div>'
    + '</div></div>';
  if (opts.notes) h += '<div class="note"><b>ملاحظات:</b> ' + _e(opts.notes) + '</div>';
  if (settings.a4HideSignature !== true) h += A.signature(T.recv, T.sup);
  h += ElosShopContacts.a4(settings, accent);
  h += A.footer({ thanks: settings.printerFooterMessage || 'شكراً لتعاملكم معنا',
                  contact: [companyPhone, companyAddress].filter(Boolean).join(' • '),
                  barcode: '', number: invoiceNumber });
  h += A.close();
  return h;
};

// 🧾 فاتورة مشتريات حراري (80مم) — نفس شكل «إيصال شراء جهاز» بس بأصناف متعددة
function buildPurchaseInvoiceThermal(opts, settings) {
  const _fmt = typeof fmt === 'function' ? fmt : (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
  const _e = typeof escapeHtml === 'function' ? escapeHtml : (x) => String(x == null ? '' : x);
  const _barcode = typeof generateBarcodeSVG === 'function' ? (code) => generateBarcodeSVG(code) : (code) => `<div style="font-family:monospace;font-size:12px;font-weight:900">${code}</div>`;
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const items = opts.items || [];
  const total = Number(opts.total != null ? opts.total : items.reduce((s, i) => s + (Number(i.total) || 0), 0)) || 0;
  const paid = Number(opts.paid) || 0;
  const remaining = Math.max(0, Math.round((total - paid) * 100) / 100);
  const invoiceNumber = String(opts.invoiceNumber || '');
  const dateStr = opts.dateStr || new Date().toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = opts.timeStr || '';
  const partyLabel = opts.partyLabel || 'المورد';
  const code = invoiceNumber.replace(/[^A-Z0-9]/gi, '').slice(-12);
  const td = 'border:1px solid #000;padding:2px 3px;font-size:9px';

  let rows = '';
  items.forEach((it) => {
    const qty = Number(it.qty || 1);
    const unit = Number(it.unitCost || 0);
    const line = it.total != null ? Number(it.total) : qty * unit;
    rows += `<tr>
      <td style="${td};text-align:right"><div style="font-weight:800;font-size:10px">${_e(it.name || 'صنف')}</div>${it.details ? `<div style="font-size:8px;font-weight:600">${_e(it.details)}</div>` : ''}</td>
      <td style="${td};text-align:center;font-weight:700">${qty}</td>
      <td style="${td};text-align:center;font-weight:700">${_fmt(unit)}</td>
      <td style="${td};text-align:center;font-weight:900">${_fmt(line)}</td>
    </tr>`;
  });

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8">
<style>
*{margin:0;padding:0;box-sizing:border-box}
@page{margin:0}
body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;-webkit-print-color-adjust:exact;print-color-adjust:exact}
</style></head><body>

<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">
  ${settings.companyLogo ? `<img src="${settings.companyLogo}" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>` : ''}
  <div style="font-size:15px;font-weight:900;letter-spacing:2px">${settings.companyName || ElosBrand.fallback()}</div>
  ${companyPhone ? `<div style="font-size:10px;font-weight:700;margin-top:2px">${companyPhone}</div>` : ''}
  ${companyAddress ? `<div style="font-size:9px;font-weight:600;margin-top:1px">${companyAddress}</div>` : ''}
</div>

<div style="text-align:center;padding:4px 0;margin:3px 0;border-bottom:1px solid #000">
  <span style="background:#000;color:#fff;padding:2px 10px;font-size:10px;font-weight:800;letter-spacing:1px">فاتورة مشتريات</span>
</div>

<table style="width:100%;border-collapse:collapse;margin:3px 0;border-bottom:1px solid #000">
  <tr>
    <td style="text-align:right;padding:2px 3px"><span style="font-weight:900;font-size:11px">${invoiceNumber ? '#' + _e(invoiceNumber) : ''}</span></td>
    <td style="text-align:left;padding:2px 3px"><span style="font-size:10px;font-weight:600">${dateStr}</span>${timeStr ? `<br><span style="font-size:9px;font-weight:600">${timeStr}</span>` : ''}</td>
  </tr>
</table>

${opts.partyName || opts.partyPhone ? `<table style="width:100%;margin:3px auto;border-collapse:collapse;border:1px solid #000">
  <tr><td style="${td};font-size:10px;font-weight:600;width:35%">${_e(partyLabel)}</td><td style="${td};font-size:10px;font-weight:800">${_e(opts.partyName || '')}</td></tr>
  ${opts.partyPhone ? `<tr><td style="${td};font-size:10px;font-weight:600">الهاتف</td><td style="${td};font-size:10px;font-weight:700;direction:ltr;text-align:right">${_e(opts.partyPhone)}</td></tr>` : ''}
</table>` : ''}

<table style="width:100%;margin:4px auto;border-collapse:collapse;border:1px solid #000">
  <tr style="background:#000;color:#fff">
    <th style="padding:3px;font-size:9px;text-align:right">الصنف</th>
    <th style="padding:3px;font-size:9px;width:12%">ك</th>
    <th style="padding:3px;font-size:9px;width:22%">السعر</th>
    <th style="padding:3px;font-size:9px;width:24%">الإجمالي</th>
  </tr>
  ${rows}
</table>

<table style="width:100%;border-collapse:collapse;margin:3px 0;border-top:2px solid #000;border-bottom:2px solid #000">
  <tr><td style="padding:2px 3px;font-size:10px;font-weight:700">الإجمالي (${items.length} ${items.length === 1 ? 'صنف' : 'أصناف'})</td><td style="padding:2px 3px;font-size:13px;font-weight:900;text-align:left">${_fmt(total)} ج.م</td></tr>
  <tr><td style="padding:2px 3px;font-size:10px;font-weight:700">المدفوع</td><td style="padding:2px 3px;font-size:11px;font-weight:800;text-align:left">${_fmt(paid)} ج.م</td></tr>
  <tr><td style="padding:2px 3px;font-size:10px;font-weight:700">${purchasePayee(partyLabel).remaining}</td><td style="padding:2px 3px;font-size:11px;font-weight:900;text-align:left">${_fmt(remaining)} ج.م</td></tr>
</table>

<div style="text-align:center;font-size:10px;font-weight:700;padding:3px 0">${_e(opts.paymentMethod || 'كاش')}${remaining > 0 ? '' : ' — تم السداد بالكامل'}</div>
${opts.notes ? `<div style="font-size:9px;font-weight:600;padding:2px 0;border-top:1px dashed #000">ملاحظات: ${_e(opts.notes)}</div>` : ''}
${opts.userName ? `<div style="font-size:9px;font-weight:600;padding:2px 0">بواسطة: ${_e(opts.userName)}</div>` : ''}

<table style="width:90%;margin:6px auto;border-collapse:collapse">
  <tr>
    <td style="text-align:center;font-size:9px;font-weight:700;width:50%;padding:2px">توقيع المستلم</td>
    <td style="text-align:center;font-size:9px;font-weight:700;width:50%;padding:2px">${purchasePayee(partyLabel).sign}</td>
  </tr>
  <tr>
    <td style="border-bottom:1px solid #000;height:25px"></td>
    <td style="border-bottom:1px solid #000;height:25px"></td>
  </tr>
</table>

<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000">
  <div style="font-size:10px;font-weight:800;margin-bottom:5px">${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}</div>
  ${code ? _barcode(code) : ''}
  ${invoiceNumber ? `<div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px">${_e(invoiceNumber)}</div>` : ''}
</div>
${ElosShopContacts.thermal(settings)}${ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>')}

</body></html>`;
}

// ═══════════════════════════════════════════════════════════════
// 📦 طلب توريد (لمورد) — حراري أو A4 (opts.paper يغلب إعداد posInvoicePaper)
//    opts: { orderNumber, dateStr, supplierName, supplierPhone,
//            items:[{name, details, qty, lastCost:number|null}], showPrices, estTotal:number|null,
//            notes, userName, paper? }
//    عمود «آخر سعر شراء» والإجمالي التقديري بيظهروا بس لو showPrices وفيه سعر؛
//    الصنف اللي مالوش سعر بيتعرض من غير.
// ═══════════════════════════════════════════════════════════════
window.buildPurchaseOrderHTML = function(opts) {
  opts = opts || {};
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const A = window.A4Invoice;
  const paper = opts.paper || (settings.posInvoicePaper === 'a4' ? 'a4' : 'thermal');
  const _fmt = typeof fmt === 'function' ? fmt : (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
  const _e = typeof escapeHtml === 'function' ? escapeHtml : (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const stripMarks = (s) => String(s == null ? '' : s).replace(/[‎‏‪-‮⁦-⁩؜]/g, '');
  const items = Array.isArray(opts.items) ? opts.items : [];
  const priceOf = (i) => (i && i.lastCost != null && isFinite(Number(i.lastCost)) && Number(i.lastCost) > 0) ? Number(i.lastCost) : null;
  const showPrices = !!opts.showPrices && items.some(i => priceOf(i) != null);
  const estTotal = showPrices
    ? (opts.estTotal != null && isFinite(Number(opts.estTotal)) ? Number(opts.estTotal)
      : items.reduce((s, i) => s + (priceOf(i) != null ? priceOf(i) * (Number(i.qty) || 0) : 0), 0))
    : null;
  const orderNumber = String(opts.orderNumber || '');
  const dateStr = opts.dateStr || new Date().toLocaleDateString('ar-EG-u-nu-latn');
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';
  const totalQty = items.reduce((s, i) => s + (Number(i.qty) || 0), 0);

  if (paper === 'a4' && A) {
    const accent = A.accent(settings);
    let rows = '';
    items.forEach((it, idx) => {
      const p = priceOf(it);
      rows += '<tr>'
        + '<td class="num" style="width:7%;color:#94a3b8;font-weight:700">' + (idx + 1) + '</td>'
        + '<td><div class="it-name">' + _e(it.name || 'صنف') + '</div>' + (it.details ? '<div class="it-sub">' + _e(it.details) + '</div>' : '') + '</td>'
        + '<td class="num" style="width:12%;font-weight:800">' + (Number(it.qty) || 0) + '</td>'
        + (showPrices ? '<td class="num" style="width:20%">' + (p != null ? _fmt(p) : '') + '</td>' : '')
        + '</tr>';
    });
    let h = A.open({ lang: 'ar', dir: 'rtl', accent: accent, title: companyName + ' — طلب توريد' });
    h += A.header({ logo: settings.companyLogo || '', companyName: companyName, address: companyAddress, phone: companyPhone,
                    title: 'طلب توريد', titleEn: 'PURCHASE ORDER', number: _e(orderNumber) });
    h += A.cards([
      { k: 'المورد', v: opts.supplierName ? _e(opts.supplierName) : '' },
      { k: 'الهاتف', v: opts.supplierPhone ? '<span dir="ltr">' + _e(opts.supplierPhone) + '</span>' : '' },
      { k: 'التاريخ', v: '<span dir="ltr">' + stripMarks(dateStr) + '</span>' },
      { k: 'بواسطة', v: opts.userName ? _e(opts.userName) : '' }
    ]);
    h += '<div class="sect">الأصناف المطلوبة</div>';
    h += '<table class="items"><thead><tr><th>م</th><th style="text-align:right">الصنف</th><th>الكمية</th>'
      + (showPrices ? '<th>آخر سعر شراء</th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table>';
    h += '<div class="bottom"><div class="side"></div><div class="tbox">'
      + '<div class="trow"><span>عدد الأصناف</span><b>' + items.length + '</b></div>'
      + '<div class="trow"><span>إجمالي الكميات</span><b>' + totalQty + '</b></div>'
      + (showPrices ? '<div class="tgrand"><span class="lbl">الإجمالي التقديري</span><span class="val">' + _fmt(estTotal) + ' ج.م</span></div>' : '')
      + '</div></div>';
    if (opts.notes) h += '<div class="note"><b>ملاحظات:</b> ' + _e(opts.notes) + '</div>';
    if (settings.a4HideSignature !== true) h += A.signature('توقيع المستلم', 'توقيع المورد');
    h += ElosShopContacts.a4(settings, accent);
    h += A.footer({ thanks: settings.printerFooterMessage || 'شكراً لتعاملكم معنا',
                    contact: [companyPhone, companyAddress].filter(Boolean).join(' • '), barcode: '', number: _e(orderNumber) });
    h += A.close();
    return h;
  }

  // حراري (80مم)
  const td = 'border:1px solid #000;padding:2px 3px;font-size:9px';
  let rows = '';
  items.forEach((it) => {
    const p = priceOf(it);
    rows += '<tr>'
      + '<td style="' + td + ';text-align:right"><div style="font-weight:800;font-size:10px">' + _e(it.name || 'صنف') + '</div>'
      + (it.details ? '<div style="font-size:8px;font-weight:600">' + _e(it.details) + '</div>' : '') + '</td>'
      + '<td style="' + td + ';text-align:center;font-weight:900">' + (Number(it.qty) || 0) + '</td>'
      + (showPrices ? '<td style="' + td + ';text-align:center;font-weight:700">' + (p != null ? _fmt(p) : '') + '</td>' : '')
      + '</tr>';
  });
  return '<!DOCTYPE html>\n<html lang="ar" dir="rtl"><head><meta charset="UTF-8">\n<style>\n'
    + '*{margin:0;padding:0;box-sizing:border-box}\n@page{margin:0}\n'
    + 'body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;-webkit-print-color-adjust:exact;print-color-adjust:exact}\n'
    + '</style></head><body>\n'
    + '<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">'
    + (settings.companyLogo ? '<img src="' + settings.companyLogo + '" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>' : '')
    + '<div style="font-size:15px;font-weight:900;letter-spacing:2px">' + _e(companyName) + '</div>'
    + (companyPhone ? '<div style="font-size:10px;font-weight:700;margin-top:2px">' + _e(companyPhone) + '</div>' : '')
    + (companyAddress ? '<div style="font-size:9px;font-weight:600;margin-top:1px">' + _e(companyAddress) + '</div>' : '')
    + '</div>'
    + '<div style="text-align:center;padding:4px 0;margin:3px 0;border-bottom:1px solid #000"><span style="background:#000;color:#fff;padding:2px 10px;font-size:10px;font-weight:800;letter-spacing:1px">طلب توريد</span></div>'
    + '<table style="width:100%;border-collapse:collapse;margin:3px 0;border-bottom:1px solid #000"><tr>'
    + '<td style="text-align:right;padding:2px 3px"><span style="font-weight:900;font-size:11px">' + (orderNumber ? '#' + _e(orderNumber) : '') + '</span></td>'
    + '<td style="text-align:left;padding:2px 3px"><span style="font-size:10px;font-weight:600">' + _e(stripMarks(dateStr)) + '</span></td></tr></table>'
    + (opts.supplierName || opts.supplierPhone
      ? '<table style="width:100%;margin:3px auto;border-collapse:collapse;border:1px solid #000">'
        + '<tr><td style="' + td + ';font-size:10px;font-weight:600;width:35%">المورد</td><td style="' + td + ';font-size:10px;font-weight:800">' + _e(opts.supplierName || '') + '</td></tr>'
        + (opts.supplierPhone ? '<tr><td style="' + td + ';font-size:10px;font-weight:600">الهاتف</td><td style="' + td + ';font-size:10px;font-weight:700;direction:ltr;text-align:right">' + _e(opts.supplierPhone) + '</td></tr>' : '')
        + '</table>' : '')
    + '<table style="width:100%;margin:4px auto;border-collapse:collapse;border:1px solid #000">'
    + '<tr style="background:#000;color:#fff"><th style="padding:3px;font-size:9px;text-align:right">الصنف</th><th style="padding:3px;font-size:9px;width:14%">الكمية</th>'
    + (showPrices ? '<th style="padding:3px;font-size:9px;width:28%">آخر سعر</th>' : '') + '</tr>' + rows + '</table>'
    + '<table style="width:100%;border-collapse:collapse;margin:3px 0;border-top:2px solid #000;border-bottom:2px solid #000">'
    + '<tr><td style="padding:2px 3px;font-size:10px;font-weight:700">عدد الأصناف</td><td style="padding:2px 3px;font-size:11px;font-weight:900;text-align:left">' + items.length + '</td></tr>'
    + (showPrices ? '<tr><td style="padding:2px 3px;font-size:10px;font-weight:700">الإجمالي التقديري</td><td style="padding:2px 3px;font-size:13px;font-weight:900;text-align:left">' + _fmt(estTotal) + ' ج.م</td></tr>' : '')
    + '</table>'
    + (opts.notes ? '<div style="font-size:9px;font-weight:600;padding:2px 0;border-top:1px dashed #000">ملاحظات: ' + _e(opts.notes) + '</div>' : '')
    + (opts.userName ? '<div style="font-size:9px;font-weight:600;padding:2px 0">بواسطة: ' + _e(opts.userName) + '</div>' : '')
    + '<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000"><div style="font-size:10px;font-weight:800">' + _e(settings.printerFooterMessage || 'شكراً لتعاملكم معنا') + '</div></div>'
    + ElosShopContacts.thermal(settings)
    + ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>')
    + '</body></html>';
};

window.buildIntakeReceiptHTML = function(opts) {
  var settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  var companyPhone = settings.companyPhone || '';
  var companyAddress = settings.companyAddress || '';
  var _fmt = typeof fmt === 'function' ? fmt : function(n) { return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() }); };
  var _barcode = typeof generateBarcodeSVG === 'function' ? function(code) { return generateBarcodeSVG(code); } : function(code) { return '<div style="font-family:monospace;font-size:12px;font-weight:900">' + code + '</div>'; };
  var _esc = typeof escapeHtml === 'function' ? escapeHtml : function(s) { return String(s || ''); };
  var t = opts.ticketNo||'', d = opts.dateStr||new Date().toLocaleDateString('ar-EG-u-nu-latn'), ti = opts.timeStr||new Date().toLocaleTimeString('ar-EG-u-nu-latn',{hour:'2-digit',minute:'2-digit'});
  // 🏷️ كود المسح = أرقام رقم التذكرة. مولّد الباركود بيشيل أي حرف قبل
  //    الرسم، فلو بعتنا R-202608-000012 هيتطبع 202608000012 — بنحسبه
  //    هنا صراحةً ونطبعه تحت الخطوط عشان المكتوب = المشفّر = اللي
  //    البحث بيدوّر بيه (repair_tickets.scan_code).
  var _scan = function(v) { return String(v == null ? '' : v).replace(/[^0-9]/g, ''); };
  var cn = opts.customerName||'', cp = opts.customerPhone||'', dc = opts.deviceCategory||'', di = opts.deviceInfo||'';
  var rb = opts.receivedBy||'';
  var im = opts.imei||'', tn = opts.techName||'', iss = opts.issueDescription||'', acc = opts.accessories||'';
  var notes = (opts.notes||'').toString().trim();
  var tc = opts.totalCost||0, dep = opts.deposit||0, ec = opts.expectedCost||0;
  // 🛡️ ضمان الإصلاح — بس لو التذكرة عليها مدة صريحة > 0 (المستدعي بيبعتها)؛
  //    قبل التسليم مفيش تاريخ انتهاء. من غير ضمان = الإيصال زي ما كان بالحرف
  var _wDays = function(v) { var n = parseInt(v, 10); return n > 0 ? n : 0; };
  var wd = _wDays(opts.warrantyDays);
  var _wText = function(n) { return n + ' يوم من تاريخ التسليم'; };
  var pol = settings.repairReceiptNote || rbT('يرجى الاحتفاظ بهذا الإيصال لاستلام الجهاز - المحل غير مسؤول عن الأجهزة التي لم تستلم خلال 30 يوم',
    { sewing: 'يرجى الاحتفاظ بهذا الإيصال لاستلام الماكينة - المحل غير مسؤول عن الماكينات التي لم تستلم خلال 30 يوم' });
  // 🔗 QR متابعة حالة الجهاز — الـSVG بييجي جاهز من المستدعي (راوت elos-db://qr)
  //    والرابط بيتكتب تحته صغير للي مش هيمسح. بيظهر بس لو الميزة مفعّلة والتوكن موجود.
  var _qrBlock = function(svg, url, compact) {
    if (!svg || !url) return '';
    var w = compact ? 74 : 104;
    return '<div style="text-align:center;margin:' + (compact ? '2px' : '5px') + ' auto 2px;padding:' + (compact ? '2px' : '4px') + ' 0;border-top:1px dashed #000">'
      + '<div style="font-size:' + (compact ? '8' : '9') + 'px;font-weight:800;margin-bottom:2px">' + rbT('📱 امسح الكود لمتابعة حالة جهازك', { sewing: '🧵 امسح الكود لمتابعة حالة ماكينتك' }) + '</div>'
      + '<div style="width:' + w + 'px;height:' + w + 'px;margin:0 auto;display:inline-block">' + svg.replace(/<svg /, '<svg style="width:100%;height:100%;display:block" ') + '</div>'
      + '<div style="font-family:monospace;font-size:7px;font-weight:700;margin-top:2px;direction:ltr;word-break:break-all">' + _esc(url) + '</div>'
      + '</div>';
  };

  // ═══════════════ 📄 إيصال استلام على ورق A4 ═══════════════
  // نفس إعداد «مقاس ورق فاتورة الصيانة» (repairInvoicePaper) — المحل اللي
  // شغال بطابعة A4 كان بياخد فاتورة الصيانة A4 وإيصال الاستلام حراري. نفس
  // هوية A4Invoice (هيدر/كروت/جدول/فوتر) وبيروح لمسار A4 في printReceiptHTML
  // لوحده (data-elos-paper="a4"). الحراري تحت ما اتغيّرش.
  function buildIntakeA4() {
    var A = window.A4Invoice;
    var accent = A.accent(settings);
    var W = { device: rbT('الجهاز', { sewing: 'الماكينة' }), serial: rbT('IMEI', { sewing: 'رقم المسلسل' }),
              title: rbT('إيصال استلام جهاز', { sewing: 'إيصال استلام ماكينة' }),
              devices: rbT('أجهزة', { sewing: 'ماكينات' }), data: rbT('بيانات الجهاز', { sewing: 'بيانات الماكينة' }),
              qr: rbT('امسح الكود لمتابعة حالة جهازك', { sewing: 'امسح الكود لمتابعة حالة ماكينتك' }) };
    var CUR = ' ج.م';
    var isGroup = Array.isArray(opts.devices) && opts.devices.length > 1;
    var devs = isGroup ? opts.devices : null;
    var groupNo = isGroup ? (opts.groupNo || (devs[0] && devs[0].ticketNo) || '') : '';
    // الرقم بس (خانته LTR) — «مجموعة» مكتوبة في العنوان نفسه
    var number = '#' + _esc(isGroup ? groupNo : t);
    var cName = settings.companyName || ElosBrand.fallback();
    var qrImg = function (svg, px) {
      return svg ? '<div style="width:' + px + 'px;height:' + px + 'px;display:inline-block">'
        + svg.replace(/<svg /, '<svg style="width:100%;height:100%;display:block" ') + '</div>' : '';
    };
    var box = function (title, body) {
      return '<div class="sect">' + title + '</div><div class="card wide" style="flex:none"><div class="v">' + body + '</div></div>';
    };

    var h = A.open({ lang: 'ar', dir: 'rtl', accent: accent, title: cName + ' — ' + W.title });
    h += A.header({ logo: settings.companyLogo, companyName: cName, address: companyAddress, phone: companyPhone,
                    title: isGroup ? ('إيصال استلام ' + devs.length + ' ' + W.devices) : W.title,
                    titleEn: 'REPAIR INTAKE RECEIPT', number: number });
    h += A.cards([
      { k: 'العميل', v: cn ? _esc(cn) : '' },
      { k: 'الهاتف', v: (cp && cp !== '-') ? '<span dir="ltr">' + _esc(cp) + '</span>' : '' },
      { k: 'التاريخ', v: '<span dir="ltr">' + String(d).replace(/[\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g, '') + '</span>' },
      { k: 'الوقت', v: '<bdi>' + _esc(ti) + '</bdi>' },
      { k: 'المستلم', v: rb ? _esc(rb) : '' }
    ]);

    var totalExpected = 0;
    if (isGroup) {
      var anyQr = devs.some(function (dv) { return dv.qrSvg && dv.trackUrl; });
      var rows = '';
      devs.forEach(function (dv, i) {
        var dvEc = Number(dv.expectedCost || 0);
        totalExpected += dvEc;
        var sub = [dv.deviceCategory ? _esc(dv.deviceCategory) : '',
                   (dv.imei && dv.imei !== '-') ? W.serial + ': <span dir="ltr">' + _esc(dv.imei) + '</span>' : '',
                   (dv.accessories && dv.accessories !== '-') ? 'الملحقات: ' + _esc(dv.accessories) : '',
                   _wDays(dv.warrantyDays) ? '🛡️ ضمان ' + _wText(_wDays(dv.warrantyDays)) : ''].filter(Boolean).join(' • ');
        rows += '<tr><td class="num" style="width:6%;color:#94a3b8;font-weight:700">' + (i + 1) + '</td>'
          + '<td style="width:32%"><div class="it-name">' + _esc(dv.deviceInfo || '') + '</div>'
          + '<div class="it-sub"><bdi dir="ltr">#' + _esc(dv.ticketNo || '') + '</bdi>' + (sub ? ' • ' + sub : '') + '</div></td>'
          + '<td style="width:' + (anyQr ? 26 : 34) + '%">' + _esc(dv.issueDescription || '') + '</td>'
          + '<td style="width:12%">' + _esc(dv.techName || '') + '</td>'
          + '<td class="num" style="width:12%;font-weight:800">' + (dvEc > 0 ? _fmt(dvEc) : '—') + '</td>'
          + (anyQr ? '<td style="width:12%;text-align:center">' + qrImg(dv.trackUrl ? dv.qrSvg : '', 62) + '</td>' : '')
          + '</tr>';
      });
      h += '<div class="sect">' + W.data + '</div>'
        + '<table class="items"><thead><tr><th>م</th><th style="text-align:right">' + W.device + '</th><th style="text-align:right">المشكلة</th>'
        + '<th style="text-align:right">الفني</th><th>تكلفة متوقعة</th>' + (anyQr ? '<th>متابعة</th>' : '') + '</tr></thead><tbody>' + rows + '</tbody></table>';
      if (anyQr) h += '<div class="it-sub" style="margin-top:4px;text-align:center">📱 ' + W.qr + ' — كود لكل تذكرة</div>';
    } else {
      h += '<div class="sect">' + W.data + '</div>';
      h += A.cards([
        { k: 'النوع', v: dc ? _esc(dc) : '' },
        { k: W.device, v: di ? _esc(di) : '' },
        { k: W.serial, v: (im && im !== '-') ? '<span dir="ltr">' + _esc(im) + '</span>' : '' },
        { k: 'الفني', v: tn ? _esc(tn) : '' }
      ]);
      if (iss) h += box('المشكلة', _esc(iss));
      if (acc && acc !== '-') h += box('الملحقات المستلمة', _esc(acc));
      if (notes && notes !== '-') h += box('ملاحظات', _esc(notes).replace(/\n/g, '<br>'));
      if (wd) h += box('🛡️ ضمان الإصلاح', _wText(wd));
      totalExpected = Number(ec || 0);
    }

    // الحساب + QR (الفردي) جنب بعض — زي «bottom» في فاتورة الصيانة
    var trows = '';
    if (totalExpected > 0) trows += '<div class="trow"><span>' + (isGroup ? 'إجمالي التكلفة المتوقعة' : 'التكلفة المتوقعة') + '</span><b>' + _fmt(totalExpected) + CUR + '</b></div>';
    if (!isGroup && tc > 0) trows += '<div class="trow"><span>التكلفة</span><b>' + _fmt(tc) + CUR + '</b></div>';
    var side = '';
    if (!isGroup && opts.qrSvg && opts.trackUrl) {
      side = '<div class="pay" style="text-align:center"><div class="k">📱 ' + W.qr + '</div>'
        + '<div style="margin-top:6px">' + qrImg(opts.qrSvg, 104) + '</div>'
        + '<div class="it-sub" style="direction:ltr;word-break:break-all">' + _esc(opts.trackUrl) + '</div></div>';
    }
    if (trows || dep > 0 || side) {
      h += '<div class="bottom"><div class="side">' + side + '</div><div class="tbox">' + trows
        + (dep > 0 ? '<div class="tgrand"><span class="lbl">العربون</span><span class="val">' + _fmt(dep) + CUR + '</span></div>' : '')
        + '</div></div>';
    }

    h += '<div class="note">' + pol.replace(/\n/g, '<br>') + '</div>';
    if (settings.a4HideSignature !== true) h += A.signature('توقيع العميل', 'توقيع المستلم');
    h += ElosShopContacts.a4(settings, accent);
    h += A.footer({ thanks: settings.printerFooterMessage || 'شكراً لتعاملكم معنا',
                    contact: [companyPhone, companyAddress].filter(Boolean).join(' • '),
                    barcode: _barcode(_scan(opts.scanCode || (isGroup ? groupNo : t)) || '000000'),
                    number: number });
    h += A.close();
    return h;
  }
  if (settings.repairInvoicePaper === 'a4' && window.A4Invoice) return buildIntakeA4();

  // 👨‍👩‍👧 إيصال مجموعة — أكتر من جهاز في استلام واحد: بلوك لكل جهاز برقم
  //    تذكرته، وفي الآخر إجمالي التكاليف المتوقعة والعربون مرة واحدة
  //    وباركود واحد (= أول تذكرة) — N باركود بياكلوا ورق حراري، وباركودات
  //    الأجهزة الفردية موجودة على الليبلات
  if (Array.isArray(opts.devices) && opts.devices.length > 1) {
    var devs = opts.devices;
    var groupNo = opts.groupNo || (devs[0] && devs[0].ticketNo) || '';
    var gh = '<!DOCTYPE html><html lang="ar"><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box}@page{margin:0}body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>';
    gh += '<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">';
    if (settings.companyLogo) gh += '<img src="'+settings.companyLogo+'" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>';
    gh += '<div style="font-size:15px;font-weight:900;letter-spacing:2px">'+(settings.companyName||ElosBrand.fallback())+'</div>';
    if (companyPhone) gh += '<div style="font-size:10px;font-weight:700;margin-top:2px">'+companyPhone+'</div>';
    if (companyAddress) gh += '<div style="font-size:9px;font-weight:600;margin-top:1px">'+companyAddress+'</div>';
    gh += '</div>';
    gh += '<div style="text-align:center;padding:4px 0;margin:3px 0;border-bottom:1px solid #000"><span style="background:#000;color:#fff;padding:2px 10px;font-size:10px;font-weight:800;letter-spacing:1px">إيصال استلام '+devs.length+' '+rbT('أجهزة', { sewing: 'ماكينات' })+'</span></div>';
    // 📋 نفس بلوك بيانات الإيصال الفردي — سطور شمال + عزل الأرقام بـbdo
    gh += '<div style="direction:rtl;text-align:left;margin:3px 0;padding:2px 3px 4px;border-bottom:1px solid #000">';
    gh += '<div style="font-weight:900;font-size:12px">مجموعة #'+_esc(groupNo)+'</div>';
    gh += '<div style="font-size:9px;font-weight:600;margin-top:2px">التاريخ: <bdo dir="ltr">'+d+'</bdo> — الساعة: <bdo dir="ltr">'+ti+'</bdo></div>';
    if (cn) gh += '<div style="font-size:10px;font-weight:700;margin-top:2px">العميل: '+_esc(cn)+'</div>';
    if (cp && cp !== '-') gh += '<div style="font-size:9px;font-weight:600;margin-top:1px">الهاتف: <bdo dir="ltr">'+_esc(cp)+'</bdo></div>';
    if (rb) gh += '<div style="font-size:9px;font-weight:600;margin-top:1px">المستلم: '+_esc(rb)+'</div>';
    gh += '</div>';

    var totalExpected = 0;
    devs.forEach(function(dv, idx) {
      var dvInfo = dv.deviceInfo || '';
      var dvEc = Number(dv.expectedCost || 0);
      totalExpected += dvEc;
      gh += '<table style="width:90%;margin:4px auto 2px;border-collapse:collapse;border:1px solid #000"><tr style="background:#000;color:#fff"><th colspan="2" style="padding:3px;font-size:9px;text-align:center">'+rbT('جهاز', { sewing: 'ماكينة' })+' '+(idx+1)+' — #'+_esc(dv.ticketNo||'')+'</th></tr>';
      if (dv.deviceCategory) gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;width:35%;font-weight:600">النوع</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:800">'+_esc(dv.deviceCategory)+'</td></tr>';
      if (dvInfo) gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">'+rbT('الجهاز', { sewing: 'الماكينة' })+'</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:800">'+_esc(dvInfo)+'</td></tr>';
      if (dv.imei && dv.imei!=='-') gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">'+rbT('IMEI', { sewing: 'مسلسل' })+'</td><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:left;font-family:monospace;font-weight:700">'+_esc(dv.imei)+'</td></tr>';
      if (dv.techName) gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">الفني</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:700">'+_esc(dv.techName)+'</td></tr>';
      if (dv.issueDescription) gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">المشكلة</td><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:left;font-weight:700">'+_esc(dv.issueDescription)+'</td></tr>';
      if (dv.accessories && dv.accessories!=='-') gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">الملحقات</td><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:left;font-weight:600">'+_esc(dv.accessories)+'</td></tr>';
      if (_wDays(dv.warrantyDays)) gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">🛡️ الضمان</td><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:left;font-weight:700">'+_wText(_wDays(dv.warrantyDays))+'</td></tr>';
      if (dvEc > 0) gh += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">تكلفة متوقعة</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:800">'+_fmt(dvEc)+' ج.م</td></tr>';
      gh += '</table>';
      gh += _qrBlock(dv.qrSvg, dv.trackUrl, true);
    });

    if (totalExpected > 0) gh += '<div style="text-align:center;padding:3px 0;margin:3px 0;border-top:2px solid #000;border-bottom:1px solid #000"><span style="font-size:9px;font-weight:700">إجمالي التكلفة المتوقعة</span><br><span style="font-size:13px;font-weight:900">'+_fmt(totalExpected)+' ج.م</span></div>';
    if (dep > 0) gh += '<div style="text-align:center;padding:3px 0;border-bottom:2px solid #000"><span style="font-size:9px;font-weight:700">العربون</span><br><span style="font-size:12px;font-weight:900">'+_fmt(dep)+' ج.م</span></div>';
    gh += '<div style="width:90%;margin:4px auto;padding:4px;border:1px solid #000;font-size:9px;font-weight:700;text-align:center;line-height:1.5">'+pol.replace(/\n/g,'<br>')+'</div>';
    gh += '<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000"><div style="font-size:10px;font-weight:800;margin-bottom:5px">'+(settings.printerFooterMessage||'شكراً لتعاملكم معنا')+'</div>';
    var gScan = _scan(opts.scanCode || groupNo) || '000000';
    gh += _barcode(gScan);
    gh += '<div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px">مجموعة #'+_esc(groupNo)+' ('+devs.length+' '+rbT('أجهزة', { sewing: 'ماكينات' })+')</div></div>';
    gh += ElosShopContacts.thermal(settings);
    gh += ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>');
    gh += '</body></html>';
    return gh;
  }
  var h = '<!DOCTYPE html><html lang="ar"><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box}@page{margin:0}body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>';
  h += '<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">';
  if (settings.companyLogo) h += '<img src="'+settings.companyLogo+'" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>';
  h += '<div style="font-size:15px;font-weight:900;letter-spacing:2px">'+(settings.companyName||ElosBrand.fallback())+'</div>';
  if (companyPhone) h += '<div style="font-size:10px;font-weight:700;margin-top:2px">'+companyPhone+'</div>';
  if (companyAddress) h += '<div style="font-size:9px;font-weight:600;margin-top:1px">'+companyAddress+'</div>';
  h += '</div>';
  h += '<div style="text-align:center;padding:4px 0;margin:3px 0;border-bottom:1px solid #000"><span style="background:#000;color:#fff;padding:2px 10px;font-size:10px;font-weight:800;letter-spacing:1px">' + rbT('إيصال استلام جهاز', { sewing: 'إيصال استلام ماكينة' }) + '</span></div>';
  // 📋 بلوك البيانات: سطور مرصوصة شمال — التاريخ/الوقت/التليفون جوه bdo dir=ltr
  //    عشان الـbidi مايعكسش ترتيب الأرقام (كان بيطلع «222026/8/» بدل 22/8/2026)
  h += '<div style="direction:rtl;text-align:left;margin:3px 0;padding:2px 3px 4px;border-bottom:1px solid #000">';
  h += '<div style="font-weight:900;font-size:12px">#'+_esc(t)+'</div>';
  h += '<div style="font-size:9px;font-weight:600;margin-top:2px">التاريخ: <bdo dir="ltr">'+d+'</bdo> — الساعة: <bdo dir="ltr">'+ti+'</bdo></div>';
  if (cn) h += '<div style="font-size:10px;font-weight:700;margin-top:2px">العميل: '+_esc(cn)+'</div>';
  if (cp && cp !== '-') h += '<div style="font-size:9px;font-weight:600;margin-top:1px">الهاتف: <bdo dir="ltr">'+_esc(cp)+'</bdo></div>';
  h += '</div>';
  h += '<table style="width:90%;margin:3px auto;border-collapse:collapse;border:1px solid #000"><tr style="background:#000;color:#fff"><th colspan="2" style="padding:3px;font-size:9px;text-align:center">' + rbT('بيانات الجهاز', { sewing: 'بيانات الماكينة' }) + '</th></tr>';
  if (dc) h += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;width:35%;font-weight:600">النوع</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:800">'+_esc(dc)+'</td></tr>';
  if (di) h += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">'+rbT('الجهاز', { sewing: 'الماكينة' })+'</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:800">'+_esc(di)+'</td></tr>';
  if (im && im!=='-') h += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">'+rbT('IMEI', { sewing: 'مسلسل' })+'</td><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:left;font-family:monospace;font-weight:700">'+_esc(im)+'</td></tr>';
  if (tn) h += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">الفني</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:700">'+_esc(tn)+'</td></tr>';
  if (rb) h += '<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:right;font-weight:600">المستلم</td><td style="border:1px solid #000;padding:3px;font-size:10px;text-align:left;font-weight:700">'+_esc(rb)+'</td></tr>';
  h += '</table>';
  if (iss) h += '<div style="width:90%;margin:4px auto;border:1px solid #000;padding:3px"><div style="font-size:9px;font-weight:800;text-align:center;border-bottom:1px dashed #000;padding-bottom:1px;margin-bottom:2px">المشكلة</div><div style="font-size:10px;font-weight:700;text-align:center">'+_esc(iss)+'</div></div>';
  if (acc && acc!=='-') h += '<div style="width:90%;margin:3px auto;border:1px solid #000;padding:3px"><div style="font-size:9px;font-weight:800;text-align:center;border-bottom:1px dashed #000;padding-bottom:1px;margin-bottom:2px">الملحقات المستلمة</div><div style="font-size:9px;font-weight:600;text-align:center">'+_esc(acc)+'</div></div>';
  // 📝 ملاحظات الاستلام (اللي اتكتبت في خانة «ملاحظات إضافية»)
  if (notes && notes!=='-') h += '<div style="width:90%;margin:3px auto;border:1px solid #000;padding:3px"><div style="font-size:9px;font-weight:800;text-align:center;border-bottom:1px dashed #000;padding-bottom:1px;margin-bottom:2px">ملاحظات</div><div style="font-size:9px;font-weight:600;text-align:center;line-height:1.6">'+_esc(notes).replace(/\n/g,'<br>')+'</div></div>';
  if (ec > 0) h += '<div style="text-align:center;padding:3px 0;margin:3px 0;border-top:2px solid #000;border-bottom:1px solid #000"><span style="font-size:9px;font-weight:700">التكلفة المتوقعة</span><br><span style="font-size:13px;font-weight:900">'+_fmt(ec)+' ج.م</span></div>';
  if (tc > 0) h += '<div style="text-align:center;padding:3px 0;margin:3px 0;border-top:2px solid #000;border-bottom:1px solid #000"><span style="font-size:9px;font-weight:700">التكلفة</span><br><span style="font-size:13px;font-weight:900">'+_fmt(tc)+' ج.م</span></div>';
  if (dep > 0) h += '<div style="text-align:center;padding:3px 0;border-bottom:2px solid #000"><span style="font-size:9px;font-weight:700">العربون</span><br><span style="font-size:12px;font-weight:900">'+_fmt(dep)+' ج.م</span></div>';
  if (wd) h += '<div style="text-align:center;padding:3px 0;margin:3px 0;border-bottom:1px dashed #000;font-size:10px;font-weight:800">🛡️ ضمان الإصلاح: '+_wText(wd)+'</div>';
  h += '<div style="width:90%;margin:4px auto;padding:4px;border:1px solid #000;font-size:9px;font-weight:700;text-align:center;line-height:1.5">'+pol.replace(/\n/g,'<br>')+'</div>';
  h += _qrBlock(opts.qrSvg, opts.trackUrl, false);
  h += '<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000"><div style="font-size:10px;font-weight:800;margin-bottom:5px">'+(settings.printerFooterMessage||'شكراً لتعاملكم معنا')+'</div>';
  // الرقم اللي تحت الخطوط بيرسمه JsBarcode نفسه = الكود المشفّر بالظبط،
  // وتحته رقم التذكرة للعميل.
  var tScan = _scan(opts.scanCode || t) || '000000';
  h += _barcode(tScan);
  h += '<div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px">#'+_esc(t)+'</div></div>';
  h += ElosShopContacts.thermal(settings);
  h += ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>');
  h += '</body></html>';
  return h;
};

// هل الـ HTML ده فاتورة A4؟ (العلامة بتتحط في وسم <html> من A4Invoice.open)
window.isA4InvoiceHTML = function(html) {
  return typeof html === 'string' && /data-elos-paper=["']a4["']/.test(html);
};

// 👁️ عرض معاينة فاتورة A4 داخل حاوية.
// بنستخدم zoom (مش transform:scale) لأن zoom بيصغّر صندوق الـ iframe نفسه فما بيبقاش
// في مساحة فاضية ولا إزاحة في صفحة RTL. وscrolling=no ضروري: سكرول بار الـ iframe
// كان بياخد ~15px من العرض فالورقة (794px) تفيض وتتقص من الجنب.
window.mountA4Preview = function(container, html, maxWidth) {
  var PW = 800; // عرض الإطار (الورقة 794px + هامش أمان)
  var maxW = maxWidth || 560;
  var availH = Math.max(340, Math.round((window.innerHeight || 800) * 0.70) - 30);
  var sc = Math.min(maxW / PW, availH / 1123);
  sc = Math.max(0.45, Math.min(0.85, sc));

  var iframe = document.createElement('iframe');
  iframe.setAttribute('scrolling', 'no');
  iframe.style.cssText = 'display:block;margin:10px auto;width:' + PW + 'px;height:1123px;border:none;'
    + 'background:#fff;box-shadow:0 2px 14px rgba(0,0,0,.18);zoom:' + sc + ';';

  container.style.background = '#e2e8f0';
  container.appendChild(iframe);

  var doc = iframe.contentDocument || iframe.contentWindow.document;
  doc.open(); doc.write(html); doc.close();

  // لو الفاتورة أطول من صفحة (أصناف كتير) نكبّر الإطار عشان يبان الباقي بالسكرول
  var fit = function () {
    try {
      var h = Math.max(1123, doc.documentElement.scrollHeight || 0, doc.body.scrollHeight || 0);
      iframe.style.height = h + 'px';
    } catch (e) {}
  };
  iframe.onload = fit;
  setTimeout(fit, 150);
  return iframe;
};

window.printReceiptHTML = function(html, toastMsg) {
  var settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  // إعادة تسمية رمز العملة في الإيصال/الفاتورة المطبوعة (نافذة/طابعة منفصلة — برّه
  // نطاق relabel الـ DOM). لو العملة مش ج.م نستبدلها في نص الإيصال قبل الطباعة.
  try {
    var _cur = (settings.currency || '').trim();
    if (_cur && _cur !== 'ج.م' && html) html = window.relabelReceiptCurrency(String(html), _cur);
  } catch (e) {}
  // 📄 مسار الفاتورة A4 (ورق كبير): مقاس الصفحة متظبّط جوه الـ HTML نفسه، فمنمنعش
  // حقن مقاس الحراري ولا تعويض إزاحة الدرايفر. الطباعة المباشرة بتشتغل بس لو
  // المستخدم اختار طابعة A4 مخصصة — غير كده بنفتح نافذة الطباعة عشان ما نبعتش
  // ورقة A4 للطابعة الحرارية بالغلط.
  if (window.isA4InvoiceHTML && window.isA4InvoiceHTML(html)) {
    var _a4dev = (settings.a4PrinterDeviceName || '').trim();
    var _pbA4 = window.printBridge || (window.parent && window.parent.printBridge) || null;
    if (_a4dev && _pbA4) {
      _pbA4.printSilent({ htmlContent: html, deviceName: _a4dev, pageSize: 'A4' });
      if (typeof showToast === 'function') showToast(toastMsg || '🖨️ تم الإرسال للطابعة', 'success');
    } else {
      var wa4 = window.open('', '_blank', 'width=880,height=1000');
      if (!wa4) { if (typeof showToast === 'function') showToast('فشل فتح نافذة الطباعة', 'error'); return; }
      wa4.document.write(html + '<scr' + 'ipt>setTimeout(function(){window.print();setTimeout(function(){window.close()},600)},400)</scr' + 'ipt>');
      wa4.document.close();
    }
    return;
  }

  // حقن مقاس الورق الحراري في @page للمسارين (مباشر + نافذة) عشان التخطيط يبقى
  // على عرض الورق الصح (80mm/58mm) بارتفاع auto — يمنع الطباعة على مقاس افتراضي (A4).
  try {
    var _pw = settings.printerPaperWidth === '58' ? '58mm' : '80mm';
    html = String(html).replace(/@page\s*\{\s*margin:\s*0\s*\}/g, '@page{size:' + _pw + ' auto;margin:0}');
  } catch (e) {}
  var _pb = window.printBridge || (window.parent && window.parent.printBridge) || null;
  if (settings.printerSilentMode && _pb) {
    // تعويض إزاحة الدرايفر في الطباعة المباشرة (معاير في applySilentOffsetCompensation).
    var _htmlSilent = (typeof window.applySilentOffsetCompensation === 'function')
      ? window.applySilentOffsetCompensation(html)
      : html;
    _pb.printSilent({ htmlContent: _htmlSilent, deviceName: settings.printerDeviceName || undefined, paperWidth: settings.printerPaperWidth || '80' });
    if (typeof showToast === 'function') showToast(toastMsg || '🖨️ تم الإرسال للطابعة', 'success');
  } else {
    // 🖨️ نافذة الويندوز كانت بتطلع مختلفة عن الطباعة المباشرة في حاجتين:
    //    (1) الخانات السودة (عناوين زي «بيانات الجهاز») بتختفي — كروم بيوقف
    //        طباعة الخلفيات افتراضياً فالنص الأبيض بيبقى على أبيض،
    //    (2) الخط بيطلع أخف لأن تعويض الطباعة المباشرة بيفرض 700.
    //    بنطبّق نفس قواعد الوضوح هنا (من غير تعويض العرض — ده للمباشر بس).
    var _htmlWin = (typeof window.applyThermalPrintRules === 'function')
      ? window.applyThermalPrintRules(html)
      : html;
    var w = window.open('', '_blank', 'width=400,height=600');
    if (!w) { if (typeof showToast === 'function') showToast('فشل فتح نافذة الطباعة', 'error'); return; }
    w.document.write(_htmlWin + '<scr' + 'ipt>setTimeout(function(){window.print();setTimeout(function(){window.close()},500)},300)</scr' + 'ipt>');
    w.document.close();
  }
};

// قواعد وضوح الطباعة الحرارية المشتركة بين المسارين (مباشر + نافذة):
//  • print-color-adjust: يفرض طباعة الخلفيات السودة — من غيره العناوين
//    البيضا على خلفية سودة بتختفي تماماً في نافذة الويندوز.
//  • font-weight 700: الطابعة الحرارية بترسم الخط الخفيف مكسّر.
//  • الرمادي → أسود: الحراري بيعمل halftone للرمادي فيطلع باهت.
window.applyThermalPrintRules = function(html) {
  try {
    var rule = '*{-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important}'
             + 'body,body *{font-weight:700 !important}';
    var css = '<style>' + rule + '@media print{' + rule + '}</style>';
    var out = String(html).replace(/color:\s*#(?:111|222|333|444|555|666|777|888)\b/gi, 'color:#000');
    return out.indexOf('</head>') >= 0 ? out.replace('</head>', css + '</head>') : (css + out);
  } catch (e) { return html; }
};

// تعويض إزاحة الدرايفر في الطباعة المباشرة (نفس منطق فاتورة الصيانة): بنعمل جسم
// المستند بعرض ثابت مدفوع للشمال عشان لما الدرايفر يزيحه ~10mm يمين يقع متوسّط على
// الورق. بيتنادى من تقارير التقفيل اللي بتطبع silent بمسارها الخاص (مش printReceiptHTML).
// القيمة نفسها المعايَرة (68mm/50mm). لو احتجنا نعدّلها نعدّلها في مكان واحد هنا.
window.applySilentOffsetCompensation = function(html) {
  try {
    var s = JSON.parse(localStorage.getItem('appSettings') || '{}');
    // العرض قابل للمعايرة من الإعدادات (printerSilentBodyWidth). لو فاضي نستخدم
    // الافتراضي حسب عرض الورق (68mm لـ 80mm، 50mm لـ 58mm).
    var _custom = parseInt(s.printerSilentBodyWidth, 10);
    // ✂️ وضع «قص على قد الفاتورة»: الصفحة بتتبعت بعرض 72mm/48mm (مش 80/58) —
    // فالجسم 58/44 متوسّط، ومعايرة printerSilentBodyWidth القديمة بتتجاهل عمداً:
    // هي معايرة لوضع صفحة الـ 80mm ولو اتطبقت هنا (68 مثلاً) بتقص من الجنبين
    // (مجرّب فعلياً على POS-80: 68 متوسّط قصّ الجنبين، و58 متوسّط طلع نضيف)
    var _autoCut = !!s.printerAutoCut;
    var w, _margin;
    if (_autoCut) {
      w = s.printerPaperWidth === '58' ? '44mm' : '58mm';
      _margin = '0 auto';
    } else {
      w = (_custom && _custom >= 30 && _custom <= 80)
        ? (_custom + 'mm')
        : (s.printerPaperWidth === '58' ? '50mm' : '68mm');
      _margin = '0 auto 0 0';
    }
    var rule = 'body{width:' + w + ' !important;max-width:' + w + ' !important;margin:' + _margin + ' !important;padding-left:1mm !important;padding-right:1mm !important}';
    // تحسين وضوح النص على الطابعة الحرارية: الطباعة المباشرة بترسم الخط الخفيف
    // (font-weight:600) مكسّر. بنفرض حد أدنى 700 لكل النصوص عشان تطلع واضحة زي
    // العناوين. (معزول للطباعة المباشرة — نافذة الويندوز واضحة أصلاً).
    // نفس حارس طباعة الخلفيات بتاع مسار النافذة — احتياطي لو الطباعة
    // المباشرة اتضبطت يوم من غير printBackground
    var boldRule = 'body,body *{font-weight:700 !important}'
      + '*{-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important}';
    // نحط القاعدة عادية + جوه @media print عشان تتغلّب على @media print{body{width:100%}} في التقارير
    var css = '<style>' + rule + boldRule + '@media print{' + rule + boldRule + '}</style>';
    // تحويل النصوص الرمادية لأسود صريح: الطابعة الحرارية بتعمل halftone للرمادي
    // (#111/#333/#444/#555/#666/#777) فيطلع باهت/مكسّر. بنستبدل لون النص الرمادي فقط
    // (مش الخلفيات، ومش الأبيض #fff اللي في الخانات السودة) للأسود. استبدال نصّي مقصود
    // عشان قاعدة CSS عامة كانت هتخلي الكتابة البيضا سودة وتختفي.
    var htmlBlack = String(html).replace(/color:\s*#(?:111|222|333|444|555|666|777|888)\b/gi, 'color:#000');
    return htmlBlack.replace('</head>', css + '</head>');
  } catch (e) { return html; }
};

// ═══════════════════════════════════════════════════════════════
// 🔧 فاتورة صيانة
// ═══════════════════════════════════════════════════════════════
window.buildRepairInvoiceHTML = function(o) {
  var s = JSON.parse(localStorage.getItem('appSettings') || '{}');
  var lang = s.repairReceiptLanguage === 'en' ? 'en' : 'ar';
  var template = s.repairReceiptTemplate === 'template2' ? 'template2' : 'template1';
  var dir = lang === 'en' ? 'ltr' : 'rtl';
  var startA = lang === 'en' ? 'left' : 'right';
  var endA = lang === 'en' ? 'right' : 'left';

  // قاموس ترجمة فاتورة الصيانة
  var TR = {
    ar: { title:'فاتورة صيانة', customer:'العميل', device:rbT('الجهاز', { sewing: 'الماكينة' }), ticket:'التذكرة', work:'الأعمال المنفذة',
      part:'القطعة', qty:'ك', price:'السعر', partsTotal:'إجمالي القطع', serviceFee:'تكلفة الصيانة',
      discount:'خصم', total:'الإجمالي', currency:'ج.م', payment:'الدفعة', amount:'المبلغ',
      paid:'المدفوع', remaining:'المتبقي', fullyPaid:'✅ تم الدفع بالكامل', warranty:'ضمان الصيانة', days:'يوم', until:'حتى', fromDelivery:'من تاريخ التسليم',
      thanks:'شكراً لتعاملكم معنا', cashier:'الكاشير',
      kinds:{deposit:'عربون',partial:'دفعة',final:'تسوية',refund:'استرداد'},
      methods:{cash:'كاش',mobile_wallet:'محفظة',bank:'بنك',card:'محفظة',transfer:'تحويل'} },
    en: { title:'Repair Invoice', customer:'Customer', device:rbT('Device', { sewing: 'Machine' }), ticket:'Ticket', work:'Work Done',
      part:'Part', qty:'Qty', price:'Price', partsTotal:'Parts Total', serviceFee:'Service Fee',
      discount:'Discount', total:'Total', currency:'EGP', payment:'Payment', amount:'Amount',
      paid:'Paid', remaining:'Remaining', fullyPaid:'✅ Fully Paid', warranty:'Repair Warranty', days:'days', until:'until', fromDelivery:'from delivery date',
      thanks:'Thank you for your business', cashier:'Cashier',
      kinds:{deposit:'Deposit',partial:'Payment',final:'Settlement',refund:'Refund'},
      methods:{cash:'Cash',mobile_wallet:'Wallet',bank:'Bank',card:'Wallet',transfer:'Transfer'} }
  };
  var T = TR[lang];
  // 🌍 أسماء طرق الدفع حسب الدولة (الكويت: النوع البنكي = كي نت)
  try {
    var _pmx = window.ElosCountry && window.ElosCountry.current().pmLabels;
    if (_pmx && _pmx[lang] && _pmx[lang].bank) T.methods = Object.assign({}, T.methods, { bank: _pmx[lang].bank });
  } catch (_) {}

  var ph = s.companyPhone||'', ad = s.companyAddress||'', cName = s.companyName||ElosBrand.fallback(), cLogo = s.companyLogo||'';
  var _f = typeof fmt==='function'?fmt:function(n){return Number(n||0).toLocaleString('en-US',{minimumFractionDigits:elosDp(),maximumFractionDigits:elosDp()})};
  var _b = typeof generateBarcodeSVG==='function'?function(c){return generateBarcodeSVG(c)}:function(c){return '<div style="font-family:monospace;font-size:12px;font-weight:900">'+c+'</div>'};
  var _e = typeof escapeHtml==='function'?escapeHtml:function(x){return String(x||'')};
  // تحويل أرقام/صباح-مساء عربية للإنجليزي في وضع EN
  var _stripMarks = function(x){return String(x==null?'':x).replace(/[‎‏‪-‮⁦-⁩؜]/g,'');};
  var _enize = function(x){return String(x==null?'':x).replace(/[٠-٩]/g,function(dg){return '٠١٢٣٤٥٦٧٨٩'.indexOf(dg);}).replace(/[‎‏‪-‮⁦-⁩؜]/g,'').replace(/\sص$/,' AM').replace(/\sم$/,' PM');};

  var inv=o.invoiceNo||'',tk=o.ticketNo||'',cn=o.customerName||'',cp=o.customerPhone||'',dm=o.deviceModel||'',iss=o.issueDescription||'';
  var d=o.dateStr||'',ti=o.timeStr||'';
  // 🧑‍💼 الكاشير اللي أنشأ الفاتورة — إعداد printerShowSeller
  var cashier=String(o.cashierName||'').trim(), showCashier=!!cashier && s.printerShowSeller!==false && s.printerShowSeller!=='false';
  if(lang==='en'){d=_enize(d);ti=_enize(ti);}
  var sf=o.serviceFee||0,da=o.discountAmount||0,di=o.discountInfo||'',ft=o.finalTotal||0,tp=o.totalPaid||0,rem=o.remaining||0,wd=o.warrantyDays||0,wu=o.warrantyUntil?' — '+T.until+' <span dir="ltr">'+String(o.warrantyUntil).replace(/[<>&"]/g,'')+'</span>':(o.warrantyFromDelivery?' '+T.fromDelivery:'');
  var parts=o.parts||[],payments=o.payments||[];
  var footerMsg = s.repairInvoiceFooter || s.printerFooterMessage || T.thanks;
  // 🏷️ باركود الفاتورة بيشفّر كود مسح التذكرة (أرقام رقم التذكرة) مش رقم
  //    الفاتورة — عشان مسح الفاتورة يفتح التذكرة على طول. رقم الفاتورة
  //    مكتوب تحت الخطوط زي ما هو، والرقم اللي بيرسمه JsBarcode = المشفّر.
  var safeCode = String(o.scanCode || tk || '').replace(/[^0-9]/g, '')
    || inv.replace(/[^A-Z0-9]/gi,'').slice(-12) || '000000';

  // إجمالي القطع
  var ptc=0; parts.forEach(function(p){ ptc += (p.qty||1)*(p.unitPrice||0); });

  // ═══════════════════ القالب 1: كلاسيكي (جداول وحدود) ═══════════════════
  function buildClassic() {
    var pr='';
    parts.forEach(function(p){var lt=(p.qty||1)*(p.unitPrice||0);pr+='<tr><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:'+startA+';font-weight:700">'+_e(p.name||T.part)+'</td><td style="border:1px solid #000;padding:3px;text-align:center;font-size:9px">'+(p.qty||1)+'</td><td style="border:1px solid #000;padding:3px;text-align:'+endA+';font-size:9px;font-weight:700">'+_f(lt)+'</td></tr>'});
    var pyr='';
    payments.forEach(function(p){pyr+='<tr><td style="border:1px solid #000;padding:2px 3px;font-size:9px;text-align:'+startA+'">'+(T.kinds[p.kind]||T.kinds.partial)+' - '+(T.methods[p.method||p.wallet_type]||T.methods.cash)+'</td><td style="border:1px solid #000;padding:2px 3px;font-size:9px;text-align:'+endA+';font-weight:700">'+_f(p.amount)+'</td></tr>'});
    var h='<!DOCTYPE html><html lang="'+lang+'" dir="'+dir+'"><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box}@page{margin:0}body{font-family:Arial,sans-serif;margin:0;padding:0 7%;margin-top:-15px;color:#000;font-size:10px;line-height:1.2;direction:'+dir+';-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>';
    h+='<div style="text-align:center;padding:0 0 4px;border-bottom:2px solid #000">';
    if(cLogo)h+='<img src="'+cLogo+'" style="width:55%;object-fit:contain;margin-bottom:1px" /><br>';
    h+='<div style="font-size:15px;font-weight:900;letter-spacing:2px">'+cName+'</div>';
    if(ph)h+='<div style="font-size:10px;font-weight:700;margin-top:2px">'+ph+'</div>';
    if(ad)h+='<div style="font-size:9px;font-weight:600;margin-top:1px">'+ad+'</div>';
    h+='</div>';
    h+='<div style="text-align:center;padding:4px 0;margin:3px 0;border-bottom:1px solid #000"><span style="background:#000;color:#fff;padding:2px 10px;font-size:10px;font-weight:800;letter-spacing:1px">'+T.title+'</span></div>';
    h+='<table style="width:100%;border-collapse:collapse;margin:3px 0;border-bottom:1px solid #000"><tr><td style="text-align:'+startA+';padding:2px 3px"><span style="font-weight:900;font-size:11px">#'+_e(inv)+'</span></td><td style="text-align:'+endA+';padding:2px 3px"><span style="font-size:10px;font-weight:600">'+d+'</span><br><span style="font-size:9px;font-weight:600">'+ti+'</span></td></tr>';
    if(cn)h+='<tr><td style="text-align:'+startA+';font-size:10px;font-weight:700;padding:1px 3px">'+_e(cn)+'</td><td style="text-align:'+endA+';font-size:9px;font-weight:600;padding:1px 3px;direction:ltr">'+_e(cp)+'</td></tr>';
    h+='<tr><td style="text-align:'+startA+';font-size:9px;font-weight:600;padding:1px 3px">'+T.device+'</td><td style="text-align:'+endA+';font-size:10px;font-weight:800;padding:1px 3px">'+_e(dm)+'</td></tr>';
    h+='<tr><td style="text-align:'+startA+';font-size:9px;font-weight:600;padding:1px 3px">'+T.ticket+'</td><td style="text-align:'+endA+';font-size:10px;font-weight:800;padding:1px 3px">#'+_e(tk)+'</td></tr>';
    if(showCashier)h+='<tr><td colspan="2" style="text-align:'+startA+';font-size:9px;font-weight:600;padding:1px 3px">'+T.cashier+': <b>'+_e(cashier)+'</b></td></tr>';
    h+='</table>';
    if(iss)h+='<div style="width:90%;margin:4px auto;border:1px solid #000;padding:3px"><div style="font-size:9px;font-weight:800;text-align:center;border-bottom:1px dashed #000;padding-bottom:1px;margin-bottom:2px">'+T.work+'</div><div style="font-size:10px;font-weight:700;text-align:center">'+_e(iss)+'</div></div>';
    if(pr){h+='<table style="width:90%;margin:3px auto;border-collapse:collapse"><tr style="background:#000;color:#fff"><th style="border:1px solid #000;padding:3px;font-size:8px;text-align:'+startA+';width:48%">'+T.part+'</th><th style="border:1px solid #000;padding:3px;font-size:8px;text-align:center;width:14%">'+T.qty+'</th><th style="border:1px solid #000;padding:3px;font-size:8px;text-align:'+endA+';width:38%">'+T.price+'</th></tr>'+pr+'<tr><td colspan="2" style="border:1px solid #000;padding:3px;font-size:9px;text-align:'+startA+';font-weight:800">'+T.partsTotal+'</td><td style="border:1px solid #000;padding:3px;font-size:9px;text-align:'+endA+';font-weight:900">'+_f(ptc)+'</td></tr></table>'}
    if(sf>0)h+='<table style="width:90%;margin:2px auto;border-collapse:collapse"><tr><td style="text-align:'+startA+';font-size:10px;padding:2px 3px;font-weight:600">'+T.serviceFee+'</td><td style="text-align:'+endA+';font-size:10px;font-weight:800;padding:2px 3px">'+_f(sf)+'</td></tr></table>';
    if(da>0)h+='<table style="width:90%;margin:1px auto;border-collapse:collapse"><tr><td style="text-align:'+startA+';font-size:10px;padding:2px 3px;font-weight:600">'+T.discount+' '+_e(di)+'</td><td style="text-align:'+endA+';font-size:10px;font-weight:700;padding:2px 3px">- '+_f(da)+'</td></tr></table>';
    h+='<div style="text-align:center;padding:4px 0;margin:4px 0;border-top:2px solid #000;border-bottom:2px solid #000"><span style="font-size:9px;font-weight:700">'+T.total+'</span><br><span style="font-size:14px;font-weight:900">'+_f(ft)+' '+T.currency+'</span></div>';
    if(pyr){h+='<table style="width:90%;margin:3px auto;border-collapse:collapse"><tr style="background:#000;color:#fff"><th style="border:1px solid #000;padding:2px 3px;font-size:8px;text-align:'+startA+'">'+T.payment+'</th><th style="border:1px solid #000;padding:2px 3px;font-size:8px;text-align:'+endA+'">'+T.amount+'</th></tr>'+pyr+'</table>'}
    if(rem>0){h+='<table style="width:90%;margin:2px auto;border-collapse:collapse"><tr><td style="text-align:'+startA+';font-size:10px;padding:2px 3px;font-weight:600">'+T.paid+'</td><td style="text-align:'+endA+';font-size:10px;font-weight:800;padding:2px 3px">'+_f(tp)+'</td></tr><tr><td style="text-align:'+startA+';font-size:10px;padding:2px 3px;font-weight:900">'+T.remaining+'</td><td style="text-align:'+endA+';font-size:11px;font-weight:900;padding:2px 3px">'+_f(rem)+'</td></tr></table>'}else{h+='<div style="text-align:center;font-size:10px;font-weight:800;padding:3px 0">'+T.fullyPaid+'</div>'}
    if(wd>0)h+='<div style="text-align:center;font-size:9px;font-weight:700;padding:2px 0;border-top:1px dashed #000;margin-top:2px">'+T.warranty+': '+wd+' '+T.days+wu+'</div>';
    if(s.repairWarrantyTerms)h+='<div style="width:90%;margin:3px auto;padding:3px;border:1px solid #000;font-size:9px;font-weight:700;text-align:center;line-height:1.5">'+s.repairWarrantyTerms.replace(/\n/g,'<br>')+'</div>';
    h+='<div style="text-align:center;padding:4px 0 2px;margin-top:3px;border-top:1px solid #000"><div style="font-size:10px;font-weight:800;margin-bottom:5px">'+footerMsg+'</div>';
    h+=_b(safeCode);
    h+='<div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px">'+_e(inv)+'</div></div>';
    h+=ElosShopContacts.thermal(s);
    h+=ElosBrand.html('<div style="background:#000;color:#fff;text-align:center;padding:3px;margin:4px -1px 0;font-size:8px;font-weight:600;letter-spacing:1px">ELOS ACCOUNTING SYSTEM</div>');
    h+='</body></html>';
    return h;
  }

  // ═══════════════════ القالب 2: عصري (نفس هوية فاتورة البيع، أسود للحرارية) ═══════════════════
  function buildModern() {
    var DARK='#111';
    var nameWords=(cName||'').trim().split(/\s+/).filter(Boolean);
    var initials=(nameWords.length>=2?nameWords.slice(0,2).map(function(w){return w[0];}).join(''):(nameWords[0]||'').slice(0,2)).toUpperCase()||(ElosBrand.hidden()?'':'E');
    var infoRow=function(lbl,val){return '<div style="display:flex;justify-content:space-between;font-size:10px;padding:2px 0"><span style="font-weight:600;color:#333">'+lbl+'</span><span style="font-weight:800;text-align:'+endA+'">'+val+'</span></div>';};
    var sumRow=function(lbl,val,bold){return '<div style="display:flex;justify-content:space-between;font-size:10px;padding:2px 4px;font-weight:'+(bold?'800':'600')+'"><span>'+lbl+'</span><span dir="ltr">'+val+'</span></div>';};

    // صفوف القطع
    var pr='';
    parts.forEach(function(p,idx){var lt=(p.qty||1)*(p.unitPrice||0);var lastB=idx===parts.length-1?'':'border-bottom:1px dashed #999;';pr+='<tr style="'+lastB+'"><td style="padding:5px 4px;font-size:10px;font-weight:800;text-align:'+startA+'">'+_e(p.name||T.part)+'</td><td style="padding:5px 2px;font-size:10px;font-weight:700;text-align:center">'+(p.qty||1)+'</td><td style="padding:5px 4px;font-size:10px;font-weight:900;text-align:'+endA+'" dir="ltr">'+_f(lt)+'</td></tr>';});
    // صفوف الدفعات
    var pyr='';
    payments.forEach(function(p,idx){var lastB=idx===payments.length-1?'':'border-bottom:1px dashed #999;';pyr+='<tr style="'+lastB+'"><td style="padding:4px;font-size:9px;font-weight:700;text-align:'+startA+'">'+(T.kinds[p.kind]||T.kinds.partial)+' · '+(T.methods[p.method||p.wallet_type]||T.methods.cash)+'</td><td style="padding:4px;font-size:10px;font-weight:800;text-align:'+endA+'" dir="ltr">'+_f(p.amount)+'</td></tr>';});

    var h='<!DOCTYPE html><html lang="'+lang+'" dir="'+dir+'"><head><meta charset="UTF-8"><style>*{margin:0;padding:0;box-sizing:border-box}@page{margin:0}body{font-family:Arial,sans-serif;margin:0;padding:8px 7%;color:#111;font-size:11px;line-height:1.3;direction:'+dir+';-webkit-print-color-adjust:exact;print-color-adjust:exact}.elos-dark{background:'+DARK+';color:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>';
    // هيدر
    h+='<div style="text-align:center;padding-bottom:7px">';
    h+=cLogo?'<img src="'+cLogo+'" style="width:42%;object-fit:contain;margin-bottom:3px" /><br>':'<div class="elos-dark" style="width:58px;height:58px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:22px;font-weight:900;letter-spacing:1px;margin-bottom:4px">'+initials+'</div><br>';
    h+='<div style="font-size:19px;font-weight:900;letter-spacing:2px">'+cName+'</div>';
    if(ad)h+='<div style="font-size:9px;color:#333;font-weight:600;margin-top:1px">— '+ad+' —</div>';
    h+='</div>';
    // عنوان + بادچ
    h+='<div style="display:flex;justify-content:space-between;align-items:center;border-top:2px solid '+DARK+';border-bottom:2px solid '+DARK+';padding:7px 2px;margin:7px 0"><div style="text-align:'+startA+';line-height:1.05"><div style="font-size:15px;font-weight:900;letter-spacing:1px">REPAIR INVOICE</div><div style="font-size:12px;font-weight:700;color:#333">'+(lang==='en'?'Repair Invoice':'فاتورة صيانة')+'</div></div><div class="elos-dark" style="border-radius:6px;padding:6px 11px;font-size:13px;font-weight:800;letter-spacing:1px" dir="ltr">'+_e(inv)+'</div></div>';
    // تاريخ ووقت
    h+='<div style="display:flex;justify-content:space-between;font-size:9px;color:#333;font-weight:700;margin-bottom:7px;padding:0 4px"><span dir="ltr">'+_stripMarks(d)+'</span><span dir="ltr">'+_stripMarks(ti)+'</span></div>';
    // العميل
    if(cn)h+='<div style="display:flex;justify-content:space-between;align-items:center;border:1.5px solid '+DARK+';border-radius:6px;padding:6px 8px;margin-bottom:7px"><span style="font-size:9px;font-weight:700;color:#333">'+T.customer+'</span><span style="font-weight:800;font-size:11px;text-align:'+endA+'">'+_e(cn)+(cp?'<span style="font-size:9px;font-weight:600;color:#444"> · <span dir="ltr">'+_e(cp)+'</span></span>':'')+'</span></div>';
    // الجهاز والتذكرة
    h+='<div style="border:1.5px solid '+DARK+';border-radius:6px;padding:5px 8px;margin-bottom:7px">'+infoRow(T.device,_e(dm))+infoRow(T.ticket,'#'+_e(tk))+(showCashier?infoRow(T.cashier,_e(cashier)):'')+'</div>';
    // الأعمال المنفذة
    if(iss)h+='<div style="border:1px dashed '+DARK+';border-radius:6px;padding:5px 8px;margin-bottom:7px"><div style="font-size:9px;font-weight:800;color:#333;margin-bottom:2px">'+T.work+'</div><div style="font-size:10px;font-weight:700">'+_e(iss)+'</div></div>';
    // جدول القطع
    if(pr)h+='<table style="width:100%;border-collapse:collapse;border-radius:6px;overflow:hidden"><tr class="elos-dark"><th style="padding:5px 4px;font-size:9px;text-align:'+startA+';width:56%">'+T.part+'</th><th style="padding:5px 2px;font-size:9px;text-align:center;width:14%">'+T.qty+'</th><th style="padding:5px 4px;font-size:9px;text-align:'+endA+';width:30%">'+T.price+'</th></tr>'+pr+'</table>';
    // ملخص
    h+='<div style="border-top:1px dashed '+DARK+';margin-top:7px;padding-top:4px">';
    if(ptc>0)h+=sumRow(T.partsTotal,_f(ptc));
    if(sf>0)h+=sumRow(T.serviceFee,_f(sf),true);
    if(da>0)h+=sumRow(T.discount+(di?' '+_e(di):''),'- '+_f(da));
    h+='</div>';
    // صندوق الإجمالي
    h+='<div class="elos-dark" style="display:flex;justify-content:space-between;align-items:center;border-radius:8px;padding:10px 12px;margin:8px 0"><div style="font-size:22px;font-weight:900" dir="ltr">'+_f(ft)+' <span style="font-size:11px;font-weight:700">'+T.currency+'</span></div><div style="text-align:'+endA+';font-size:11px;font-weight:800;line-height:1.1">'+T.total+'<div style="font-size:8px;font-weight:600;opacity:.85">TOTAL</div></div></div>';
    // الدفعات
    if(pyr)h+='<table style="width:100%;border-collapse:collapse;border-radius:6px;overflow:hidden;margin-bottom:3px"><tr class="elos-dark"><th style="padding:4px;font-size:8px;text-align:'+startA+'">'+T.payment+'</th><th style="padding:4px;font-size:8px;text-align:'+endA+'">'+T.amount+'</th></tr>'+pyr+'</table>';
    // مدفوع/متبقي
    if(rem>0){h+='<div style="margin-top:2px">'+sumRow(T.paid,_f(tp))+sumRow(T.remaining,_f(rem),true)+'</div>';}else{h+='<div style="text-align:center;font-size:11px;font-weight:800;margin:4px 0">'+T.fullyPaid+'</div>';}
    // ضمان
    if(wd>0)h+='<div style="text-align:center;font-size:9px;font-weight:700;border-top:1px dashed '+DARK+';margin-top:5px;padding-top:4px">'+T.warranty+': '+wd+' '+T.days+wu+'</div>';
    if(s.repairWarrantyTerms)h+='<div style="border:1px dashed '+DARK+';border-radius:6px;font-size:9px;font-weight:700;text-align:center;line-height:1.5;padding:5px 7px;margin-top:5px">'+s.repairWarrantyTerms.replace(/\n/g,'<br>')+'</div>';
    // شكر + باركود
    h+='<div style="text-align:center;margin-top:9px"><div style="font-size:10px;font-weight:800;letter-spacing:1px;margin-bottom:6px">— '+footerMsg+' —</div>'+_b(safeCode)+'<div style="font-family:monospace;font-size:9px;font-weight:700;margin-top:2px" dir="ltr">'+_e(inv)+'</div></div>';
    if(ph||ad)h+='<div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;font-size:8px;font-weight:600;color:#333;margin-top:7px">'+(ph?'<span dir="ltr">'+ph+'</span>':'')+(ad?'<span>'+ad+'</span>':'')+'</div>';
    if(ElosShopContacts.has(s))h+='<div style="text-align:center">'+ElosShopContacts.thermal(s)+'</div>';
    h+='<div class="elos-dark" style="text-align:center;padding:6px;margin:9px 0 0;border-radius:6px;font-size:8px;font-weight:700;letter-spacing:1px"><span dir="ltr">'+_e(inv)+'</span>'+ElosBrand.html(' · ELOS ACCOUNTING SYSTEM')+'</div>';
    h+='</body></html>';
    return h;
  }

  // ═══════════════════ قالب A4: فاتورة صيانة على ورق كبير ═══════════════════
  function buildRepairA4() {
    var A = window.A4Invoice;
    var accent = A.accent(s);
    var TA = lang === 'en'
      ? { title:'REPAIR INVOICE', titleEn:'فاتورة صيانة', date:'Date', time:'Time', phone:'Phone', no:'#',
          partsTitle:'Parts Used', payTitle:'Payments', method:'Method', settled:'PAID IN FULL', due:'Balance Due',
          unit:'Unit Price', line:'Amount', custSign:'Customer Signature', shopSign:'Authorized Signature',
          totalDue:'Total Due', warrantyTitle:'Warranty', qty:'Qty' }
      : { title:'فاتورة صيانة', titleEn:'REPAIR INVOICE', date:'التاريخ', time:'الوقت', phone:'الهاتف', no:'م',
          partsTitle:'قطع الغيار المستخدمة', payTitle:'الدفعات', method:'الطريقة', settled:'تم السداد بالكامل', due:'مبلغ متبقٍ',
          unit:'سعر الوحدة', line:'الإجمالي', custSign:'توقيع العميل', shopSign:'توقيع المسؤول',
          totalDue:'الإجمالي المستحق', warrantyTitle:'الضمان', qty:'الكمية' };

    var h = A.open({ lang: lang, dir: dir, accent: accent, title: cName + ' — ' + TA.title });
    h += A.header({ logo: cLogo, companyName: cName, address: ad, phone: ph,
                    title: TA.title, titleEn: TA.titleEn, number: inv });
    h += A.cards([
      { k: T.customer, v: cn ? _e(cn) : '' },
      { k: TA.phone, v: cp ? '<span dir="ltr">' + _e(cp) + '</span>' : '' },
      { k: T.ticket, v: tk ? '#' + _e(tk) : '' },
      { k: TA.date, v: '<span dir="ltr">' + _stripMarks(d) + '</span>' },
      { k: T.cashier, v: showCashier ? _e(cashier) : '' }
    ]);
    h += A.cards([
      { k: T.device, v: dm ? _e(dm) : '' },
      { k: T.work, v: iss ? _e(iss) : '', wide: true }
    ]);

    // جدول القطع
    if (parts.length) {
      h += '<div class="sect">' + TA.partsTitle + '</div>';
      var pr = '';
      parts.forEach(function (p, i) {
        var q = p.qty || 1, u = Number(p.unitPrice || 0), lt = q * u;
        pr += '<tr><td class="num" style="width:8%;color:#94a3b8;font-weight:700">' + (i + 1) + '</td>'
          + '<td style="width:48%"><div class="it-name">' + _e(p.name || T.part) + '</div></td>'
          + '<td class="num" style="width:12%">' + q + '</td>'
          + '<td class="num" style="width:16%">' + _f(u) + '</td>'
          + '<td class="num" style="width:16%;font-weight:800">' + _f(lt) + '</td></tr>';
      });
      h += '<table class="items"><thead><tr><th>' + TA.no + '</th><th style="text-align:' + startA + '">' + T.part + '</th>'
        + '<th>' + TA.qty + '</th><th>' + TA.unit + '</th><th>' + TA.line + '</th></tr></thead><tbody>' + pr + '</tbody></table>';
    }

    // جدول الدفعات
    var payHtml = '';
    if (payments.length) {
      var pyr = '';
      payments.forEach(function (p) {
        pyr += '<tr><td style="width:55%"><div class="it-name">' + (T.kinds[p.kind] || T.kinds.partial) + '</div></td>'
          + '<td style="width:25%;text-align:center;font-weight:700;color:#475569">' + (T.methods[p.method || p.wallet_type] || T.methods.cash) + '</td>'
          + '<td class="num" style="width:20%;font-weight:800">' + _f(p.amount) + '</td></tr>';
      });
      payHtml = '<div class="sect">' + TA.payTitle + '</div>'
        + '<table class="items"><thead><tr><th style="text-align:' + startA + '">' + T.payment + '</th>'
        + '<th>' + TA.method + '</th><th>' + T.amount + '</th></tr></thead><tbody>' + pyr + '</tbody></table>';
    }

    // ملخص الحساب
    var trows = '';
    if (ptc > 0) trows += '<div class="trow"><span>' + T.partsTotal + '</span><b>' + _f(ptc) + '</b></div>';
    if (sf > 0) trows += '<div class="trow"><span>' + T.serviceFee + '</span><b>' + _f(sf) + '</b></div>';
    if (da > 0) trows += '<div class="trow"><span>' + T.discount + (di ? ' ' + _e(di) : '') + '</span><b style="color:#b91c1c">- ' + _f(da) + '</b></div>';
    if (rem > 0) {
      trows += '<div class="trow"><span>' + T.paid + '</span><b style="color:#166534">' + _f(tp) + '</b></div>';
      trows += '<div class="trow"><span>' + T.remaining + '</span><b style="color:#b91c1c">' + _f(rem) + '</b></div>';
    }

    h += '<div class="bottom"><div class="side">'
      + (wd > 0 ? '<div class="pay"><div class="k">' + TA.warrantyTitle + '</div><div class="v">' + T.warranty + ': ' + wd + ' ' + T.days + wu + '</div></div>' : '')
      + '<div class="pay"><div class="k">' + T.payment + '</div>'
      + '<div class="v">' + (rem > 0 ? T.paid + ': ' + _f(tp) + ' ' + T.currency : T.fullyPaid) + '</div>'
      + (rem > 0 ? '<span class="pill pill-due">' + TA.due + ': ' + _f(rem) + ' ' + T.currency + '</span>'
                 : '<span class="pill pill-ok">' + TA.settled + '</span>')
      + '</div></div>'
      + '<div class="tbox">' + trows
      + '<div class="tgrand"><span class="lbl">' + TA.totalDue + '</span><span class="val">' + _f(ft) + ' ' + T.currency + '</span></div>'
      + '</div></div>';

    if (payHtml) h += payHtml;
    if (s.repairWarrantyTerms) h += '<div class="note"><b>' + TA.warrantyTitle + ':</b> ' + s.repairWarrantyTerms.replace(/\n/g, '<br>') + '</div>';
    if (s.a4HideSignature !== true) h += A.signature(TA.custSign, TA.shopSign);
    h += ElosShopContacts.a4(s, accent);
    h += A.footer({ thanks: footerMsg, contact: [ph, ad].filter(Boolean).join(' • '),
                    barcode: _b(safeCode), number: inv });
    h += A.close();
    return h;
  }

  if (s.repairInvoicePaper === 'a4' && window.A4Invoice) return buildRepairA4();
  return template === 'template2' ? buildModern() : buildClassic();
};

// ═══════════════════════════════════════════════════════════════
// 💱 إعادة تسمية رمز العملة في كل نصوص الإيصالات/الفواتير المبنية.
//    بنلفّ دوال البناء نفسها فأي مُخرَج (معاينة على الشاشة أو طباعة) يطلع
//    بالرمز الصح. no-op لو العملة ج.م → صفر تأثير على العملاء المصريين.
// ═══════════════════════════════════════════════════════════════
(function () {
  function _cur() {
    try { return (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); }
    catch (e) { return ''; }
  }
  // 💱 الفاتورة بالإنجليزي بتكتب الرمز الإنجليزي «EGP» (مش «ج.م») — وكان بيفضل
  //    EGP مهما كانت العملة المختارة، لأن التبديل كان بيدوّر على «ج.م» بس.
  //    (2026-09-21: العميل مختار ريال سعودي والبرنامج كله ر.س إلا فاتورة البيع).
  //    الرمز العربي بيتبدّل بالرمز، والكود الإنجليزي بكود ISO المقابل.
  var ISO = { 'ج.م': 'EGP', 'ر.س': 'SAR', 'د.إ': 'AED', 'د.ك': 'KWD', '$': 'USD', '€': 'EUR' };
  window.relabelReceiptCurrency = function (html, sym) {
    if (!html || !sym || sym === 'ج.م') return html;
    var iso = ISO[sym] || sym;
    return String(html).replace(/ج\.م/g, sym).replace(/\bEGP\b/g, iso);
  };
  // 🔠 سكيل حجم الخط من الإعدادات (صغير/متوسط/كبير/ضخم) على الإيصالات الحرارية.
  //    قبل كده الإعداد كان بيأثر على تقارير التقفيل والطباعة التجريبية بس —
  //    فواتير البيع/الصيانة/الاستلام/الشراء كانت مقاساتها ثابتة في الكود.
  //    العرض ثابت بعرض الورق فالنص الأكبر بيلف عادي. فاتورة A4 مستثناة.
  function _applyFontScale(out) {
    try {
      if (out.indexOf('data-elos-paper="a4"') !== -1) return out; // A4 ليها تصميمها الثابت
      var fs = (JSON.parse(localStorage.getItem('appSettings') || '{}').printerFontSize) || 'normal';
      var scale = ({ small: 0.9, normal: 1, large: 1.15, xlarge: 1.35 })[fs] || 1;
      if (scale === 1) return out;
      return out.replace(/font-size:\s*(\d+(?:\.\d+)?)px/gi, function (m, n) {
        return 'font-size:' + (Math.round(parseFloat(n) * scale * 10) / 10) + 'px';
      });
    } catch (e) { return out; }
  }

  // 🔢 صيغة الأرقام (إعداد invoiceDigits): «arabic» بيحوّل 0-9 → ٠-٩ في **نصوص**
  //    الفاتورة بس — الوسوم والـstyle/script والـSVG (الباركود) والكيانات (&#128100;)
  //    بتتساب زي ما هي عشان التخطيط والباركود مايتكسروش. دول زي الكويت بتغرّم
  //    لو الأرقام على الفاتورة لاتيني (طلب 2026-09-21).
  var AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
  function _digitsMode() {
    try { return (JSON.parse(localStorage.getItem('appSettings') || '{}').invoiceDigits === 'arabic') ? 'arabic' : 'latin'; }
    catch (e) { return 'latin'; }
  }
  // بنحوّل الأرقام «المستقلة» بس (مبالغ، تواريخ، تليفونات، IMEI، رقم الفاتورة بعد
  // الشرطة). رقم لازق في حرف لاتيني جزء من اسم موديل/سعة (Y100 · A34 · 128GB)
  // فبيفضل زي ما هو — «Vivo Y١٠٠» شكلها غلط على الفاتورة.
  function _toArabicDigits(text) {
    return text.replace(/[0-9]+(?:[.,][0-9]+)*/g, function (m, off) {
      var prev = off > 0 ? text.charAt(off - 1) : '';
      var next = text.charAt(off + m.length);
      if (/[A-Za-z]/.test(prev) || /[A-Za-z]/.test(next)) return m;
      return m.replace(/[0-9]/g, function (d) { return AR_DIGITS[d.charCodeAt(0) - 48]; });
    });
  }
  window.arabicizeDigitsInHTML = function (html) {
    if (typeof html !== 'string' || !html) return html;
    var PROTECT = /(<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>|<!--[\s\S]*?-->|<[^>]*>)/gi;
    var parts = html.split(PROTECT);
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i];
      if (!seg || i % 2 === 1) continue; // الأجزاء الفردية = وسوم/كتل محمية
      // كيانات HTML (&#128100; &#x1F4C5;) فيها أرقام — بنسيبها
      parts[i] = seg.split(/(&#?[a-zA-Z0-9]+;)/g).map(function (t, j) { return j % 2 === 1 ? t : _toArabicDigits(t); }).join('');
    }
    return parts.join('');
  };

  ['buildReceiptHTML', 'buildPurchaseReceiptHTML', 'buildPurchaseInvoiceHTML', 'buildIntakeReceiptHTML', 'buildRepairInvoiceHTML'].forEach(function (n) {
    var orig = window[n];
    if (typeof orig !== 'function') return;
    window[n] = function () {
      var out = orig.apply(this, arguments);
      if (typeof out !== 'string') return out;
      out = _applyFontScale(out);
      out = window.relabelReceiptCurrency(out, _cur());
      if (_digitsMode() === 'arabic') out = window.arabicizeDigitsInHTML(out);
      return out;
    };
  });
})();

