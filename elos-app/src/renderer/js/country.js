// ═══════════════════════════════════════════════════════════════════
// 🌍 country.js — ملف الدولة (مصدر واحد لكل اللي بيختلف من بلد لبلد)
// ═══════════════════════════════════════════════════════════════════
// الإعداد `country` (EG · KW · SA · AE) مجاني وبيتختار من الإعداد الأولي أو
// الإعدادات. لو مش متسجّل بنستنتجه من العملة — فالعميل المصري والسعودي
// القديم بيفضل على نفس السلوك بالظبط من غير ما يلمس حاجة.
//
// نفس الملف بيشتغل في مكانين:
//   • الواجهة  → window.ElosCountry  (بيقرا appSettings من localStorage)
//   • الباك إند → require('./renderer/js/country.js')  (بتدّيله الإعدادات)
//
// 💰 moneyDecimals (مصر 2 · الكويت 3): elosDp/elosRound/elosEps في الواجهة و db/money.js
//    في الباك إند. الفورماترين fmt/fmtMoney متعرّفين هنا (بيغلبوا النسخ القديمة).
// ═══════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ElosCountry = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var PROFILES = {
    EG: {
      code: 'EG', name: 'مصر', flag: '🇪🇬',
      currency: 'ج.م', currencyIso: 'EGP',
      dial: '20', trunk: '0', mobile: /^1[0125]\d{8}$/, phonePlaceholder: '01xxxxxxxxx',
      moneyDecimals: 2, vatRate: 14, ntra: true,
      idLen: 14, idLabel: 'الرقم القومي',
      pmLabels: null
    },
    KW: {
      code: 'KW', name: 'الكويت', flag: '🇰🇼',
      currency: 'د.ك', currencyIso: 'KWD',
      dial: '965', trunk: '', mobile: /^[4569]\d{7}$/, phonePlaceholder: '9xxxxxxx',
      moneyDecimals: 3, vatRate: 0, ntra: false,
      idLen: 12, idLabel: 'الرقم المدني',
      // KNET بيتسجّل كمحفظة من النوع البنكي — فالنوع ده في الفاتورة اسمه كي نت
      pmLabels: { ar: { bank: 'كي نت / تحويل بنكي' }, en: { bank: 'K-NET / Bank' } },
      // المحافظ اللي بتتعمل أول ما الدولة تتختار (من النوع البنكي)
      bankWallets: ['K-NET', 'تحويل بنكي']
    },
    SA: {
      code: 'SA', name: 'السعودية', flag: '🇸🇦',
      currency: 'ر.س', currencyIso: 'SAR',
      dial: '966', trunk: '0', mobile: /^5\d{8}$/, phonePlaceholder: '05xxxxxxxx',
      moneyDecimals: 2, vatRate: 15, ntra: false,
      idLen: 10, idLabel: 'رقم الهوية',
      pmLabels: null
    },
    AE: {
      code: 'AE', name: 'الإمارات', flag: '🇦🇪',
      currency: 'د.إ', currencyIso: 'AED',
      dial: '971', trunk: '0', mobile: /^5\d{8}$/, phonePlaceholder: '05xxxxxxxx',
      moneyDecimals: 2, vatRate: 5, ntra: false,
      idLen: 15, idLabel: 'رقم الهوية الإماراتية',
      pmLabels: null
    }
  };
  var DEFAULT = 'EG';

  // عملة → دولة (للعملاء اللي مسجّلين عملة ومفيش عندهم country)
  var BY_CURRENCY = { 'ج.م': 'EG', EGP: 'EG', 'ر.س': 'SA', SAR: 'SA', 'د.ك': 'KW', KWD: 'KW', 'د.إ': 'AE', AED: 'AE' };

  function codeFrom(settings) {
    var s = settings || {};
    var c = String(s.country || '').trim().toUpperCase();
    if (PROFILES[c]) return c;
    var cur = String(s.currency || '').trim();
    if (BY_CURRENCY[cur]) return BY_CURRENCY[cur];
    if (BY_CURRENCY[cur.toUpperCase()]) return BY_CURRENCY[cur.toUpperCase()];
    if (cur.indexOf('ريال') !== -1) return 'SA';
    return DEFAULT;
  }

  function get(settingsOrCode) {
    if (typeof settingsOrCode === 'string') return PROFILES[settingsOrCode.toUpperCase()] || PROFILES[DEFAULT];
    return PROFILES[codeFrom(settingsOrCode)];
  }

  // بادئات دولية تانية معروفة — رقم عميل من بلد تاني بيتقبل زي ما هو
  var OTHER_INTL = ['971', '965', '973', '968', '974', '962', '964', '218', '216', '212', '213', '249', '966', '20'];

  function fullOk(d) {
    for (var k in PROFILES) {
      var p = PROFILES[k];
      if (d.indexOf(p.dial) === 0 && p.mobile.test(d.slice(p.dial.length))) return true;
    }
    return false;
  }

  /**
   * تطبيع رقم موبايل لصيغة دولية من غير + (للواتساب و wa.me).
   * @returns {{ok:boolean, e164:string|null, digits:string}}
   *   ok=false → الرقم مش مفهوم؛ digits = الأرقام الخام بعد التنضيف.
   */
  function normalizePhone(raw, profile) {
    var p = profile || PROFILES[DEFAULT];
    if (!raw) return { ok: false, e164: null, digits: '' };
    var d = String(raw).replace(/\D+/g, '');
    if (!d) return { ok: false, e164: null, digits: '' };
    if (d.indexOf('00') === 0) d = d.slice(2);
    var startedPlus = String(raw).trim().charAt(0) === '+';

    if (fullOk(d)) return { ok: true, e164: d, digits: d };            // دولي صحيح لأي دولة معروفة
    if (p.trunk && d.charAt(0) === p.trunk) {                          // محلي بصفر البداية
      var m = p.dial + d.slice(p.trunk.length);
      if (p.mobile.test(d.slice(p.trunk.length))) return { ok: true, e164: m, digits: d };
    }
    if (p.mobile.test(d)) return { ok: true, e164: p.dial + d, digits: d }; // محلي من غير صفر
    for (var i = 0; i < OTHER_INTL.length; i++) {
      var x = OTHER_INTL[i];
      if (d.indexOf(x) === 0 && d.length >= x.length + 7) return { ok: true, e164: d, digits: d };
    }
    if (startedPlus && d.length >= 10 && d.length <= 15) return { ok: true, e164: d, digits: d };
    return { ok: false, e164: null, digits: d };
  }

  /**
   * نفس سلوك waFormatPhone القديم: بيرجّع صيغة دولية لو فهم الرقم،
   * ولو مافهمهوش بيرجّع الأرقام زي ما هي (أو بصفر البداية متبدّل بكود الدولة).
   */
  function formatPhone(raw, profile) {
    var p = profile || PROFILES[DEFAULT];
    var r = normalizePhone(raw, p);
    if (r.ok) return r.e164;
    if (!r.digits) return '';
    if (p.trunk && r.digits.charAt(0) === p.trunk) return p.dial + r.digits.slice(p.trunk.length);
    return r.digits;
  }

  // 📞 التحقق من رقم عميل (مصدر واحد: pos.js و utils.js بينادوا هنا).
  // الرقم الدولي (+ أو 00) لازم يطابق طول موبايل دولته:
  //   مصر 20 (1[0125]+8) · السعودية 966 / الإمارات 971 (5+8) ·
  //   الكويت 965 / البحرين 973 / قطر 974 / عُمان 968 (8 أرقام)
  // الرقم من غير بادئة دولية: المصري 01[0125]xxxxxxxx دايماً مقبول (زي الأول)،
  // وموبايل دولة المحل المحلي كمان (الكويت 8 أرقام، السعودية/الإمارات 05xxxxxxxx).
  var INTL_RULES = {
    '20': /^1[0125]\d{8}$/,
    '966': /^5\d{8}$/,
    '971': /^5\d{8}$/,
    '965': /^\d{8}$/,
    '973': /^\d{8}$/,
    '974': /^\d{8}$/,
    '968': /^\d{8}$/
  };

  function toLatinDigits(s) {
    return String(s).replace(/[\u0660-\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x660); })
      .replace(/[\u06F0-\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x6F0); });
  }

  function matchIntl(d) {
    for (var dial in INTL_RULES) {
      if (d.indexOf(dial) === 0 && INTL_RULES[dial].test(d.slice(dial.length))) return d;
    }
    return null;
  }

  /**
   * @param {string} raw     الرقم زي ما اتكتب (مسافات/شرط/أقواس/أرقام عربي مقبولة)
   * @param {object} profile ملف الدولة (الافتراضي مصر)
   * @returns {{valid:boolean, e164:string|null, value:string}} value = الأرقام المنضّفة
   */
  function validatePhone(raw, profile) {
    var p = profile || PROFILES[DEFAULT];
    if (raw === null || raw === undefined || String(raw).trim() === '') return { valid: false, e164: null, value: '' };
    var s = toLatinDigits(raw).replace(/[\s\-().\u200e\u200f]/g, '');
    var plus = s.charAt(0) === '+';
    if (plus) s = s.slice(1);
    if (!/^\d+$/.test(s)) return { valid: false, e164: null, value: s.replace(/\D/g, '') };
    var intl = plus;
    if (!intl && s.indexOf('00') === 0) { s = s.slice(2); intl = true; }
    var e = null;
    if (intl) {
      e = matchIntl(s);
    } else {
      if (/^01[0125]\d{8}$/.test(s)) e = '20' + s.slice(1);               // مصري محلي (دايماً)
      else if (p.trunk && s.charAt(0) === p.trunk && p.mobile.test(s.slice(p.trunk.length))) e = p.dial + s.slice(p.trunk.length);
      else if (p.code !== 'EG' && p.mobile.test(s)) e = p.dial + s;                           // محلي من غير صفر
      else e = matchIntl(s);                                               // دولي من غير + (96599887766)
    }
    return { valid: !!e, e164: e, value: s };
  }

  /** مفتاح مقارنة الأرقام في البحث: آخر N رقم حسب طول الموبايل في الدولة */
  function phoneMatchLen(profile) {
    var p = profile || PROFILES[DEFAULT];
    // طول الرقم المحلي من غير صفر البداية (مصر 10 · السعودية/الإمارات 9 · الكويت 8)
    var probe = { EG: 10, SA: 9, AE: 9, KW: 8 }[p.code];
    return probe || 10;
  }

  function pmLabel(profile, method, lang) {
    var p = profile || PROFILES[DEFAULT];
    var t = p.pmLabels && p.pmLabels[lang === 'en' ? 'en' : 'ar'];
    return (t && t[method]) || null;
  }

  // رمز العملة من الإعداد (بيقبل كود ISO أو رمز) — نفس currency-relabel.js
  var ISO_SYMBOLS = { EGP: 'ج.م', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', USD: '$', EUR: '€' };
  function currencySymbol(settings) {
    var c = String((settings && settings.currency) || '').trim();
    if (!c) return 'ج.م';
    return ISO_SYMBOLS[c.toUpperCase()] || c;
  }
  /** «ج.م» المكتوبة ثابت في نص رايح برّه الشاشة (واتساب/إشعار) → رمز عملة المحل */
  function relabelCurrency(text, settings) {
    var sym = currencySymbol(settings);
    if (!text || sym === 'ج.م') return text;
    return String(text).replace(/ج\.م/g, sym);
  }

  var api = {
    PROFILES: PROFILES,
    currencySymbol: currencySymbol,
    relabelCurrency: relabelCurrency,
    DEFAULT: DEFAULT,
    list: function () { return Object.keys(PROFILES).map(function (k) { return PROFILES[k]; }); },
    codeFrom: codeFrom,
    get: get,
    normalizePhone: normalizePhone,
    validatePhone: validatePhone,
    isValidPhone: function (raw, profile) { return validatePhone(raw, profile).valid; },
    formatPhone: formatPhone,
    phoneMatchLen: phoneMatchLen,
    pmLabel: pmLabel
  };

  // ── الواجهة: دوال مختصرة على الدولة الحالية + تظبيط عناصر الصفحة ──
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var readSettings = function () {
      try { return JSON.parse(localStorage.getItem('appSettings') || '{}') || {}; } catch (e) { return {}; }
    };
    api.current = function () { return get(readSettings()); };
    api.format = function (raw) { return formatPhone(raw, api.current()); };
    api.validate = function (raw) { return validatePhone(raw, api.current()); };
    api.relabel = function (text) { return relabelCurrency(text, readSettings()); };

    // ── 💰 الفلس (المرحلة 2): عدد خانات الفلوس — مصر 2 · الكويت 3 ──
    // بتتقري مرة لكل صفحة (تغيير الدولة بيطلب إعادة تشغيل أصلاً).
    var _dp = null;
    window.elosDp = function () {
      if (_dp === null) _dp = api.current().moneyDecimals === 3 ? 3 : 2;
      return _dp;
    };
    // بديل حرفي لـ Math.round(v * 100) / 100 — مصر نفس النتيجة بالظبط
    window.elosScale = function () { return window.elosDp() === 3 ? 1000 : 100; };
    // سماحية «متساويين»: وحدة فلوس واحدة (0.01 مصر زي القديم · 0.001 الكويت)
    window.elosEps = function () { return 1 / window.elosScale(); };
    window.elosRound = function (v) {
      var m = window.elosScale();
      return Math.round(v * m) / m;
    };
    // «2» في الكود القديم معناها «خانات الفلوس» → 3 في الكويت؛ أي رقم تاني زي ما هو
    window.elosMoneyDigits = function (d) { return d === 2 ? window.elosDp() : d; };

    // الفورماترين المركزيين (fmt ~836 نداء · fmtMoney ~534) — نفس تعريف utils.js
    // و shared.js حرفياً بس بخانات الدولة. الـ17 نسخة التانية من fmt كلها محروسة
    // بـ`if (!window.fmt)` فبتتخطّى لأن الملف ده بيتحمّل الأول.
    window.fmt = function (n, decimals) {
      var d = window.elosMoneyDigits(decimals === undefined ? 2 : decimals);
      return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    };
    window.fmtMoney = function (amount, opts) {
      opts = opts || {};
      var n = Number(amount) || 0;
      var sign = n < 0 ? '-' : '';
      var abs = Math.abs(n);
      var s;
      if (opts.abbrev !== false && abs >= 100000) {
        s = abs >= 1000000
          ? (abs / 1e6).toFixed(abs >= 10e6 ? 0 : 1).replace(/\.0$/, '') + 'M'
          : (abs / 1e3).toFixed(0) + 'K';
      } else {
        s = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: window.elosDp() });
      }
      return sign + s + (opts.currency === false ? '' : ' ج.م');
    };
    // النسخ القديمة من waFormatPhone (shared/pos/clients/…) كلها محروسة بـ
    // `if (!window.waFormatPhone)` — تعريفها هنا الأول بيخلّي الكل يمشي على الدولة.
    window.waFormatPhone = api.format;

    // تظبيط الصفحة حسب الدولة:
    //   [data-country-only="EG"]      → يظهر في مصر بس (زي ضريبة NTRA)
    //   [data-national-id]            → maxlength + placeholder + التسمية
    //   placeholder «01xxxxxxxxx»     → رقم الدولة
    var applyDom = function (doc) {
      try {
        var p = api.current();
        doc.documentElement.setAttribute('data-country', p.code);
        if (p.code === 'EG') return; // الصفحات مكتوبة لمصر أصلاً
        // CSS مش لفّة على العناصر — عشان اللي بيتبني بالـJS بعدين (مودالات،
        // صفوف الإضافة المتعددة) يستخبى هو كمان من غير ما حد يفتكر ينادي حاجة.
        if (!doc.getElementById('elos-country-css')) {
          var st = doc.createElement('style');
          st.id = 'elos-country-css';
          st.textContent = '[data-country-only="EG"]{display:none!important}';
          (doc.head || doc.documentElement).appendChild(st);
        }
        var ids = doc.querySelectorAll('[data-national-id]');
        for (var j = 0; j < ids.length; j++) {
          ids[j].setAttribute('maxlength', String(p.idLen));
          ids[j].setAttribute('placeholder', p.idLen + ' رقم');
        }
        var lbls = doc.querySelectorAll('[data-national-id-label]');
        for (var k = 0; k < lbls.length; k++) lbls[k].textContent = p.idLabel;
        var ph = doc.querySelectorAll('input[placeholder*="01xxxxxxxxx"], input[placeholder*="01XXXXXXXXX"]');
        for (var m = 0; m < ph.length; m++) ph[m].placeholder = ph[m].placeholder.replace(/01x{9}/i, p.phonePlaceholder);

        // 💰 الفلس: ~170 خانة فلوس مكتوبة step="0.01" — المتصفح بيعتبر 12.125
        //    قيمة غلط. بنفكّها للخانات الموجودة، وللي بتتبني بعدين أول ما تاخد
        //    فوكس (قبل أي كتابة) — من غير ما نلف على الـ170 مكان.
        if (p.moneyDecimals === 3 && !doc.__elosFilsSteps) {
          doc.__elosFilsSteps = true;
          var fixStep = function (el) {
            if (el && el.tagName === 'INPUT' && el.type === 'number' && el.getAttribute('step') === '0.01') el.setAttribute('step', '0.001');
          };
          var nums = doc.querySelectorAll('input[type="number"][step="0.01"]');
          for (var q = 0; q < nums.length; q++) fixStep(nums[q]);
          doc.addEventListener('focusin', function (e) { fixStep(e.target); }, true);
        }
      } catch (e) {}
    };
    api.applyDom = applyDom;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { applyDom(document); });
    else applyDom(document);
  }

  return api;
});

