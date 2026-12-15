// ═══════════════════════════════════════════════════════════════════
// 🏷️ auto-price.js — تسعير تلقائي بنسبة ربح (مصدر واحد للمعادلة)
// ═══════════════════════════════════════════════════════════════════
// الإعداد `autoPricing` (إعداد شركة في جدول settings، branch_id = 0):
//   { enabled, devices, accessories, repair_parts, round }
//   • النسبة على تكلفة الشراء: تكلفة 100 + 25% = 125
//   • نسبة فاضية = النوع ده مش بيتسعّر تلقائي
//   • round: 0 (بدون تقريب) · 1 · 5 · 10 — التقريب دايماً لفوق
//
// نفس الملف بيشتغل في مكانين (زي js/country.js):
//   • الباك إند → require('./renderer/js/auto-price.js') — الراوتات بتملا السعر
//     لو جه صفر (الاستيراد من إكسل وأي مسار ماعرفناش نربطه في الواجهة)
//   • الواجهة  → window.ElosAutoPrice — اقتراح في خانة سعر البيع وقت الإدخال
//     (bind / delegate). الاقتراح عمره ما بيغيّر سعر كتبه المستخدم.
//
// ⚠️ ممنوع يغيّر أسعار مخزون موجود — بيملا السعر الفاضي وقت الإدخال بس.
//    سعر الجملة يدوي دايماً.
// ═══════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ElosAutoPrice = api;
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var KINDS = ['devices', 'accessories', 'repair_parts'];
  var STEPS = [0, 1, 5, 10];
  var KEY = 'autoPricing';

  /** التقريب الافتراضي: مصر لأقرب 5 · باقي الدول من غير تقريب */
  function defaultRound(countryCode) {
    return String(countryCode || 'EG').toUpperCase() === 'EG' ? 5 : 0;
  }

  /** نسبة صالحة 0–1000 أو null (فاضي/مش رقم/سالب/أكبر من الحد) */
  function parsePct(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' && v.trim() === '') return null;
    var n = Number(v);
    if (!isFinite(n) || n < 0 || n > 1000) return null;
    return n;
  }

  function parseRound(v, countryCode) {
    if (v === 'none' || v === '0' || v === 0) return 0;
    var n = Number(v);
    if (v !== null && v !== undefined && v !== '' && STEPS.indexOf(n) !== -1) return n;
    return defaultRound(countryCode);
  }

  /**
   * الإعداد زي ما هو متخزّن (نص JSON أو object) → شكل ثابت.
   * أي حاجة مش مفهومة = مقفول.
   */
  function normalize(raw, countryCode) {
    var o = raw;
    if (typeof o === 'string') {
      try { o = JSON.parse(o); } catch (e) { o = null; }
    }
    if (!o || typeof o !== 'object') o = {};
    return {
      enabled: o.enabled === true || o.enabled === 'true',
      devices: parsePct(o.devices),
      accessories: parsePct(o.accessories),
      repair_parts: parsePct(o.repair_parts),
      round: parseRound(o.round, countryCode)
    };
  }

  function roundMoney(v, dp) {
    var m = dp === 3 ? 1000 : 100;
    return Math.round(v * m) / m;
  }

  /**
   * السعر = التكلفة × (1 + النسبة/100) مقرّب لفوق لأقرب step.
   * step = 0 → مقرّب لخانات العملة (مصر 2 · الكويت 3) زي أي فلوس في البرنامج.
   * @returns {number|null} null لو التكلفة ≤ 0 أو النسبة مش صالحة
   */
  function compute(cost, pct, step, dp) {
    var c = Number(cost);
    var p = parsePct(pct);
    if (!isFinite(c) || !(c > 0) || p === null) return null;
    // التقريب للقرش الأول عشان 120 × 1.1 = 132.00000000000003 مايطلعش 133
    var v = roundMoney(c * (1 + p / 100), dp);
    var s = Number(step) || 0;
    if (s > 0) v = Math.ceil(v / s - 1e-9) * s;
    return roundMoney(v, dp);
  }

  /** سعر النوع ده من الإعداد — null لو مقفول أو النوع من غير نسبة */
  function priceFor(cfg, kind, cost, dp) {
    if (!cfg || !cfg.enabled || KINDS.indexOf(kind) === -1) return null;
    var pct = cfg[kind];
    if (pct === null || pct === undefined) return null;
    return compute(cost, pct, cfg.round, dp);
  }

  /**
   * للسيرفر: السعر اللي يتخزّن في صف **جديد**.
   * سعر مبعوت > 0 → زي ما هو دايماً. غير كده → المحسوب لو فيه، وإلا المبعوت.
   */
  function fillPrice(cfg, kind, cost, sentPrice, dp) {
    var sent = Number(sentPrice);
    if (isFinite(sent) && sent > 0) return sent;
    var auto = priceFor(cfg, kind, cost, dp);
    if (auto !== null) return auto;
    return isFinite(sent) ? sent : 0;
  }

  var api = {
    KEY: KEY,
    KINDS: KINDS,
    STEPS: STEPS,
    defaultRound: defaultRound,
    normalize: normalize,
    compute: compute,
    priceFor: priceFor,
    fillPrice: fillPrice
  };

  // ── الواجهة: الإعداد + ربط خانة التكلفة بخانة سعر البيع ──
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var LABELS = { devices: 'الأجهزة', accessories: 'الإكسسوارات', repair_parts: 'قطع الغيار' };
    var _cfg = null;

    var readLocal = function () {
      try { return JSON.parse(localStorage.getItem('appSettings') || '{}') || {}; } catch (e) { return {}; }
    };
    var countryCode = function () {
      try {
        if (window.ElosCountry && window.ElosCountry.current) return window.ElosCountry.current().code;
      } catch (e) {}
      return 'EG';
    };
    var dp = function () {
      try { return typeof window.elosDp === 'function' ? window.elosDp() : 2; } catch (e) { return 2; }
    };

    // كاش الجهاز الأول (فوري)، وبعدين الداتابيز هي المرجع — الإعداد إعداد شركة
    // وممكن يكون اتغيّر من جهاز تاني أو من الإدارة واتزامن للفرع.
    _cfg = normalize(readLocal()[KEY], countryCode());
    api.ready = (function () {
      try {
        if (typeof fetch !== 'function') return Promise.resolve(_cfg);
        return fetch('elos-db://settings?key=' + KEY)
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            if (!d || !(KEY in d)) return _cfg;
            _cfg = normalize(d[KEY], countryCode());
            try {
              var s = readLocal();
              if (d[KEY] !== null && s[KEY] !== d[KEY]) { s[KEY] = d[KEY]; localStorage.setItem('appSettings', JSON.stringify(s)); }
            } catch (e) {}
            return _cfg;
          })
          .catch(function () { return _cfg; });
      } catch (e) { return Promise.resolve(_cfg); }
    })();

    // الإعداد اتحفظ من صفحة الإعدادات والصفحة دي مفتوحة في تاب تاني → خد الجديد
    try {
      window.addEventListener('storage', function (e) {
        if (e.key === 'appSettings') _cfg = normalize(readLocal()[KEY], countryCode());
      });
    } catch (e) {}

    api.config = function () { return _cfg; };
    api.setConfig = function (raw) { _cfg = normalize(raw, countryCode()); return _cfg; };
    /** اقتراح السعر لتكلفة — null لو مفيش */
    api.suggest = function (kind, cost) { return priceFor(_cfg, kind, cost, dp()); };
    api.label = function (kind) {
      var p = _cfg && _cfg[kind];
      return (p === null || p === undefined) ? '' : 'تلقائي +' + p + '%';
    };

    var ensureCss = function () {
      if (document.getElementById('elos-auto-price-css')) return;
      var st = document.createElement('style');
      st.id = 'elos-auto-price-css';
      st.textContent = '.elos-auto-price-hint{display:block;margin-top:2px;font-size:11px;line-height:1.3;font-weight:500;'
        + 'color:var(--text-muted,var(--text-secondary,#8a8f98));opacity:.85;white-space:nowrap}'
        + '.elos-auto-price-hint[hidden]{display:none!important}';
      (document.head || document.documentElement).appendChild(st);
    };

    var isEmptyPrice = function (v) {
      var s = String(v === null || v === undefined ? '' : v).trim();
      return s === '' || Number(s) === 0;
    };
    var resolveKind = function (kind, el) {
      return typeof kind === 'function' ? kind(el) : kind;
    };

    /**
     * يربط خانة تكلفة بخانة سعر بيع.
     *   • لما التكلفة تتكتب: السعر الفاضي (أو اللي إحنا حاطينه آخر مرة) بيتملا.
     *   • أول ما المستخدم يكتب في السعر بإيده → بقى بتاعه ومابنلمسوش.
     *   • يفضّيه تاني → الاقتراح يرجع يشتغل.
     * @param kind 'devices' | 'accessories' | 'repair_parts' أو function(costInput) → واحد منهم
     *             (أو null = مايتسعّرش، لصف صنف موجود مثلاً)
     * @param opts.hint false = من غير سطر «تلقائي +25%» · opts.hintEl عنصر جاهز للسطر
     */
    api.bind = function (costInput, priceInput, kind, opts) {
      if (!costInput || !priceInput) return null;
      opts = opts || {};
      if (priceInput.__elosAutoPrice) return priceInput.__elosAutoPrice;
      var selfSet = false;
      var hintEl = null;

      var showHint = function (text) {
        if (opts.hint === false) return;
        if (!hintEl) {
          hintEl = opts.hintEl || null;
          if (!hintEl) {
            ensureCss();
            hintEl = document.createElement('small');
            hintEl.className = 'elos-auto-price-hint';
            priceInput.insertAdjacentElement('afterend', hintEl);
          }
        }
        hintEl.textContent = text || '';
        hintEl.hidden = !text;
        if (opts.hintEl) hintEl.style.display = text ? '' : 'none';
      };

      var isOurs = function () {
        return priceInput.dataset.autoPrice !== undefined && priceInput.dataset.autoPrice === String(priceInput.value);
      };
      var clear = function () {
        delete priceInput.dataset.autoPrice;
        showHint('');
      };
      var apply = function () {
        // خانة مقفولة (صف لسه مااتختارش صنفه / سعر للعرض بس) مابنلمسهاش
        if (priceInput.disabled || priceInput.readOnly) return;
        var k = resolveKind(kind, costInput);
        var ours = isOurs();
        if (!ours && !isEmptyPrice(priceInput.value)) { if (priceInput.dataset.autoPrice !== undefined) clear(); return; }
        var price = k ? api.suggest(k, costInput.value) : null;
        if (price === null) {
          // التكلفة اتمسحت أو النوع مالوش نسبة: نشيل اللي إحنا حاطينه بس
          if (ours) { setValue(''); clear(); }
          return;
        }
        if (String(priceInput.value) !== String(price)) setValue(String(price));
        priceInput.dataset.autoPrice = String(priceInput.value);
        showHint(api.label(k));
      };
      var setValue = function (v) {
        selfSet = true;
        try {
          priceInput.value = v;
          // الصفحات بتحسب هامش الربح/الإجمالي على input — نفس اللي بيحصل لو اتكتب بإيد
          priceInput.dispatchEvent(new Event('input', { bubbles: true }));
          priceInput.dispatchEvent(new Event('change', { bubbles: true }));
        } finally { selfSet = false; }
      };

      costInput.addEventListener('input', apply);
      costInput.addEventListener('change', apply);
      var onPrice = function () {
        if (selfSet) return;
        // كتبه بإيده → بتاعه · فضّاه → الاقتراح يرجع يشتغل (فاضي = مسموح نملاه)
        if (!isOurs()) clear();
      };
      priceInput.addEventListener('input', onPrice);
      priceInput.addEventListener('change', onPrice);

      var ctl = { apply: apply, clear: clear, costInput: costInput, priceInput: priceInput };
      priceInput.__elosAutoPrice = ctl;
      return ctl;
    };

    /**
     * للصفوف اللي بتتبني بالـJS (الإضافة المتعددة، صفوف الفاتورة): مستمع واحد
     * على الحاوية. أول ما خانة تكلفة تتكتب بنلاقي خانة السعر في نفس الصف ونربطهم.
     * @param opts.row سيلكتور الصف (الافتراضي tr)
     */
    api.delegate = function (container, costSelector, priceSelector, kind, opts) {
      if (!container) return;
      opts = opts || {};
      var rowSel = opts.row || 'tr';
      var handler = function (e) {
        var t = e.target;
        if (!t || !t.closest) return;
        var cost = t.closest(costSelector);
        if (!cost || !container.contains(cost)) return;
        var row = cost.closest(rowSel);
        var price = row && row.querySelector(priceSelector);
        if (!price) return;
        if (!price.__elosAutoPrice) api.bind(cost, price, kind, opts).apply();
      };
      container.addEventListener('input', handler, true);
      container.addEventListener('change', handler, true);
    };

    /** فضّى/ملا الفورم بالكود (فتح مودال، تحميل صنف للتعديل) → انسى الاقتراح القديم */
    api.clear = function (priceInput) {
      if (!priceInput) return;
      if (priceInput.__elosAutoPrice) priceInput.__elosAutoPrice.clear();
      else delete priceInput.dataset.autoPrice;
    };
    api.LABELS = LABELS;
  }

  return api;
});

