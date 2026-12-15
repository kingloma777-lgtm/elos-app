// ═══════════════════════════════════════════════════════════════════
// 🧵 industry.js — نشاط المحل (مصدر واحد لكل اللي بيختلف من نشاط لنشاط)
// ═══════════════════════════════════════════════════════════════════
// الإعداد `industry`: `phones` (محل موبايلات — الافتراضي) · `sewing` (ماكينات خياطة).
// الخطة كاملة: docs/industry-sewing-plan.md
//
// 🔴 قاعدتين:
//   1. **الغياب = موبايل.** مفيش إعداد → phones → البرنامج زي النهارده بالظبط
//      (tests/print-golden.test.js بيحرس الطباعة).
//   2. **ده غير `businessType`.** businessType بيحدد الأقسام (بيع/صيانة/الاتنين)؛
//      industry بيحدد نوع البضاعة والمسميات والخانات. محل خياطة ممكن يبقى
//      «صيانة بس» برضه.
//
// 🔑 **مكان واحد بيحسم النشاط: `resolve()` — والنشاط بييجي من الترخيص الموقّع بس**
//    (قرار 2026-09-29): إضافة `industry:<code>` في payload الترخيص (زي white_label)،
//    فالعميل مايقدرش يغيّره لنفسه. مفيش إضافة = phones. الإعداد الأول والإعدادات
//    مابقوش بيحددوه (كانوا كده في أول نسخة من الميزة ومحدش استخدمها).
//
// نفس الملف بيشتغل في مكانين (زي country.js):
//   • الواجهة  → window.ELOS_INDUSTRY  (بيقرا appSettings + elos_addons من localStorage)
//   • الباك إند → require('./renderer/js/industry.js')  (بتدّيله الإعداد والإضافات)
// ═══════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ELOS_INDUSTRY = api;
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var PROFILES = {
    phones: {
      code: 'phones', name: 'محل موبايلات', icon: '📱',
      terms: {
        device: 'جهاز', devices: 'أجهزة', theDevice: 'الجهاز', theDevices: 'الأجهزة',
        serial: 'IMEI', serial2: 'IMEI 2'
      },
      // الماركات اللي ليها أزرار ثابتة (نفس POS_BUILTIN_BRANDS في pos.js)
      brands: ['Apple', 'Samsung', 'Oppo', 'Xiaomi', 'Realme', 'Vivo', 'Huawei', 'Nokia'],
      // null = قاموس الموبايل اللي في db/context.js (BRAND_CANONICAL) زي ما هو
      brandCanonical: null,
      defaultBrand: 'Android',
      fields: {
        battery: true, ram: true, storage: true, ntra: true, passcode: true,
        machineCategory: false, threadCount: false, powerType: false,
        needleType: false, motorCondition: false
      },
      serialNumericOnly: true,
      hiddenRoutes: [],
      tradeIn: true,
      // فئات تذكرة الصيانة (repair_tickets.device_category) — نفس اللي في repairs.html
      repairCategories: [
        { value: 'mobile', label: 'موبايل', icon: '📱' },
        { value: 'tablet', label: 'تابلت', icon: '📟' },
        { value: 'laptop', label: 'لابتوب', icon: '💻' },
        { value: 'desktop', label: 'كمبيوتر', icon: '🖥️' },
        { value: 'printer', label: 'طابعة', icon: '🖨️' },
        { value: 'other', label: 'أخرى', icon: '📦' }
      ],
      defaultRepairCategory: 'mobile',
      // null = DEFAULT_QUICK_TEMPLATES في repairs.js زي ما هي
      repairQuickTemplates: null
    },
    sewing: {
      code: 'sewing', name: 'ماكينات خياطة', icon: '🧵',
      terms: {
        device: 'ماكينة', devices: 'ماكينات', theDevice: 'الماكينة', theDevices: 'الماكينات',
        serial: 'رقم المسلسل', serial2: 'رقم المسلسل 2'
      },
      brands: ['Juki', 'Brother', 'Jack', 'Singer', 'ZOJE', 'Siruba', 'Janome', 'Typical'],
      // قاموس توحيد الماركات للخياطة — من غير أي ماركة موبايل عشان
      // «Jack» مثلاً ماتتلزقش على ماركة موبايل بمسافة التحرير
      brandCanonical: [
        { name: 'Juki',    aliases: ['جوكي', 'جوكى'] },
        { name: 'Brother', aliases: ['براذر', 'بروذر'] },
        { name: 'Jack',    aliases: ['جاك'] },
        { name: 'Singer',  aliases: ['سنجر', 'سينجر'] },
        { name: 'ZOJE',    aliases: ['زوجي', 'زوجى'] },
        { name: 'Siruba',  aliases: ['سيروبا'] },
        { name: 'Janome',  aliases: ['جانومي', 'جانومى'] },
        { name: 'Typical', aliases: ['تيبيكال'] }
      ],
      defaultBrand: 'Other',
      fields: {
        battery: false, ram: false, storage: false, ntra: false, passcode: false,
        machineCategory: true, threadCount: true, powerType: true,
        needleType: true, motorCondition: true
      },
      // سيريالات الماكينات فيها حروف (جوكي/براذر) — ممنوع شيل غير الأرقام
      serialNumericOnly: false,
      // قرارات 2026-09-29: التحويلات تتشال، الأقساط تفضل، الاستبدال مخفي خالص
      hiddenRoutes: ['blacklist', 'transfers'],
      tradeIn: false,
      repairCategories: [
        { value: 'industrial', label: 'صناعي', icon: '🏭' },
        { value: 'overlock', label: 'أوفرلوك', icon: '🧶' },
        { value: 'coverstitch', label: 'ترابيز', icon: '🪡' },
        { value: 'household', label: 'منزلي', icon: '🏠' },
        { value: 'embroidery', label: 'تطريز', icon: '🌸' },
        { value: 'other', label: 'أخرى', icon: '📦' }
      ],
      defaultRepairCategory: 'industrial',
      repairQuickTemplates: [
        { label: 'الخيط بيتقطع', icon: 'scissors', description: 'الخيط بيتقطع أثناء الشغل - يرجى فحص الشد والإبرة ومسار الخيط' },
        { label: 'الغرزة بتفوّت', icon: 'circle-dot', description: 'الغرزة بتفوّت / مش منتظمة - يرجى فحص التوقيت والإبرة' },
        { label: 'ضبط التوقيت', icon: 'clock', description: 'الماكينة محتاجة ضبط توقيت (الخطاف مع الإبرة)' },
        { label: 'الموتور', icon: 'zap', description: 'مشكلة في الموتور - صوت / سخونية / مش بيدور' },
        { label: 'الإبرة بتتكسر', icon: 'alert-triangle', description: 'الإبرة بتتكسر باستمرار - يرجى فحص عمود الإبرة والدوّاسة' },
        { label: 'القماش مش بيمشي', icon: 'move', description: 'القماش مش بيتسحب - يرجى فحص أسنان التغذية والقدم الضاغطة' },
        { label: 'تنظيف وتزييت', icon: 'droplets', description: 'صيانة دورية - تنظيف وتزييت كامل' },
        { label: 'الدوّاسة / السرعة', icon: 'gauge', description: 'مشكلة في الدوّاسة أو التحكم في السرعة' }
      ]
    }
  };
  var DEFAULT = 'phones';

  // خانات الماكينة (Migration 172) — نفس أسماء أعمدة devices/purchases
  var MACHINE_FIELDS = [
    { key: 'machine_category', label: '🧵 نوع الماكينة', kind: 'select',
      options: ['صناعي', 'أوفرلوك', 'ترابيز (كفر ستيتش)', 'منزلي', 'تطريز', 'أخرى'] },
    { key: 'thread_count', label: '🧶 عدد الخيوط', kind: 'number', min: 1, max: 20 },
    { key: 'power_type', label: '⚡ الموتور / الكهربا', kind: 'select',
      options: ['سيرفو (موفّر)', 'كلتش', 'يدوي / رجل', 'كهرباء عادي'] },
    { key: 'needle_type', label: '🪡 الإبرة', kind: 'text', placeholder: 'مثال: DBx1 #14' },
    { key: 'motor_condition', label: '🔧 حالة الموتور', kind: 'select',
      options: ['ممتاز', 'جيد', 'محتاج صيانة', 'من غير موتور'] }
  ];

  /** الإضافة في الترخيص الموقّع اللي بتحدد النشاط (مش مفعّلة لحد دلوقتي) */
  var LICENSE_ADDON_PREFIX = 'industry:';

  /**
   * 🔑 حسم النشاط — المكان الوحيد. من الترخيص بس.
   * @param {Object} _settings  مش مستخدم (متساب عشان التوقيع مايتغيرش عند النادهين)
   * @param {Array}  addons     إضافات الترخيص الموقّع (زي ['white_label', 'industry:sewing'])
   * @returns {{code:string, source:'license'|'default'}}
   */
  function resolve(_settings, addons) {
    var list = Array.isArray(addons) ? addons : [];
    for (var i = 0; i < list.length; i++) {
      var a = String(list[i] || '');
      if (a.indexOf(LICENSE_ADDON_PREFIX) === 0) {
        var fromLicense = a.slice(LICENSE_ADDON_PREFIX.length);
        if (PROFILES[fromLicense]) return { code: fromLicense, source: 'license' };
      }
    }
    return { code: DEFAULT, source: 'default' };
  }

  function get(code) { return PROFILES[code] || PROFILES[DEFAULT]; }

  var api = {
    PROFILES: PROFILES,
    DEFAULT: DEFAULT,
    LICENSE_ADDON_PREFIX: LICENSE_ADDON_PREFIX,
    MACHINE_FIELDS: MACHINE_FIELDS,
    resolve: resolve,
    get: get,
    codes: function () { return Object.keys(PROFILES); }
  };

  // ── الواجهة: الدوال على النشاط الحالي + تظبيط عناصر الصفحة ──
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    var readJSON = function (k, fallback) {
      try { var v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? fallback : v; }
      catch (e) { return fallback; }
    };
    var resolved = function () { return resolve(readJSON('appSettings', {}), readJSON('elos_addons', [])); };

    api.current = function () { return resolved().code; };
    api.source = function () { return resolved().source; };
    /** النشاط مقفول بالترخيص؟ (الإعدادات بتقفل الاختيار) */
    api.lockedByLicense = function () { return resolved().source === 'license'; };
    api.profile = function () { return get(api.current()); };
    api.term = function (key) { var t = api.profile().terms; return t[key] != null ? t[key] : ''; };
    api.has = function (field) { return !!api.profile().fields[field]; };
    api.brands = function () { return api.profile().brands.slice(); };
    api.is = function (code) { return api.current() === code; };

    // تظبيط الصفحة:
    //   html[data-industry="sewing"]             → ختم للـCSS
    //   [data-industry-only="phones"|"sewing"]   → يظهر في النشاط ده بس
    // CSS متحقن (مش لفّة على العناصر) عشان اللي بيتبني بالـJS بعدين يستخبى
    // هو كمان — نفس آلية data-country-only في country.js.
    var applyDom = function (doc) {
      try {
        var code = api.current();
        doc.documentElement.setAttribute('data-industry', code);
        var css = api.codes().map(function (c) {
          return c === code ? '' : '[data-industry-only="' + c + '"]{display:none!important}';
        }).join('');
        var st = doc.getElementById('elos-industry-css');
        if (!st) {
          st = doc.createElement('style');
          st.id = 'elos-industry-css';
          (doc.head || doc.documentElement).appendChild(st);
        }
        if (st.textContent !== css) st.textContent = css;
        relabel(doc);
        api.renderMachineFields(doc);
        var optSelects = doc.querySelectorAll('select[data-industry-options]');
        for (var q = 0; q < optSelects.length; q++) {
          if (optSelects[q].getAttribute('data-options-for') === code) continue;
          api.fillOptionsSelect(optSelects[q], optSelects[q].getAttribute('data-industry-options'));
          optSelects[q].setAttribute('data-options-for', code);
        }
        var brandSelects = doc.querySelectorAll('select[data-industry-brands]');
        for (var b = 0; b < brandSelects.length; b++) {
          if (brandSelects[b].getAttribute('data-brands-for') === code) continue;
          api.fillBrandSelect(brandSelects[b]);
          brandSelects[b].setAttribute('data-brands-for', code);
        }
      } catch (e) {}
    };

    // مسميات بديلة جنب النص الأصلي — الموبايل بيتجاهلها خالص (النص الأصلي
    // هو نص الموبايل)، والنشاط التاني بيبدّل بيها:
    //   data-sewing-text · data-sewing-placeholder · data-sewing-title · data-sewing-inputmode · data-sewing-sort
    // بتتنادى تاني على أي عنصر اتبنى بالـJS: ELOS_INDUSTRY.relabel(el)
    var relabel = function (root) {
      var code = api.current();
      if (code === DEFAULT || !root || !root.querySelectorAll) return;
      var attrs = { text: null, placeholder: 'placeholder', title: 'title', inputmode: 'inputmode', sort: 'data-sort' };
      Object.keys(attrs).forEach(function (kind) {
        var a = 'data-' + code + '-' + kind;
        var list = root.querySelectorAll('[' + a + ']');
        if (root.hasAttribute && root.hasAttribute(a)) list = [root].concat(Array.prototype.slice.call(list));
        for (var i = 0; i < list.length; i++) {
          var v = list[i].getAttribute(a);
          if (kind === 'text') { if (list[i].textContent !== v) list[i].textContent = v; }
          else list[i].setAttribute(attrs[kind], v);
        }
      });
    };
    api.relabel = relabel;

    /**
     * قايمة ماركات select حسب النشاط — الموبايل: no-op (الـHTML فيه ماركاته).
     * التانية: بتشيل ماركات الموبايل الثابتة وتحط ماركات النشاط، وبتسيب الـplaceholder
     * (value فاضي) و«أخرى»/Other وأي option معلّم data-keep.
     */
    // ── خانات الماكينة في الفورمز ──
    // حط في الفورم: <div data-machine-fields="add"></div> (اختياري: data-group-class ·
    // data-label-class · data-input-class · data-select-class). لو النشاط مالوش
    // الخانات دي (الموبايل) العنصر بيفضل فاضي ومخفي. الـids: `${prefix}_${key}`.
    var esc = function (v) { return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); };
    api.renderMachineFields = function (root) {
      var scope = root || document;
      var slots = scope.querySelectorAll ? scope.querySelectorAll('[data-machine-fields]') : [];
      if (scope.hasAttribute && scope.hasAttribute('data-machine-fields')) slots = [scope];
      for (var i = 0; i < slots.length; i++) {
        var slot = slots[i];
        if (!api.has('machineCategory')) { slot.innerHTML = ''; slot.style.display = 'none'; continue; }
        if (slot.getAttribute('data-rendered') === api.current()) continue;
        var pre = slot.getAttribute('data-machine-fields');
        // خاصية موجودة بقيمة فاضية = من غير كلاس (مودالات بتستايل بالتاج)
        var cls = function (n, d) { var v = slot.getAttribute(n); return v === null ? d : v; };
        var gc = cls('data-group-class', 'form-group');
        var lc = cls('data-label-class', 'form-label');
        var ic = cls('data-input-class', 'input');
        var sc = cls('data-select-class', 'select');
        slot.innerHTML = MACHINE_FIELDS.map(function (f) {
          var id = pre + '_' + f.key;
          var ctl;
          if (f.kind === 'select') {
            ctl = '<select id="' + id + '" class="' + sc + '"><option value="">-- اختر --</option>' +
              f.options.map(function (o) { return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('') + '</select>';
          } else if (f.kind === 'number') {
            ctl = '<input id="' + id + '" class="' + ic + '" type="number" min="' + f.min + '" max="' + f.max + '" step="1" />';
          } else {
            ctl = '<input id="' + id + '" class="' + ic + '" autocomplete="off"' + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '') + ' />';
          }
          return '<div class="' + gc + '"><label class="' + lc + '" for="' + id + '">' + f.label + '</label>' + ctl + '</div>';
        }).join('');
        // جوه grid: data-slot-display="contents" عشان الخانات تبقى خلايا في الشبكة
        slot.style.display = slot.getAttribute('data-slot-display') || '';
        slot.setAttribute('data-rendered', api.current());
      }
    };
    /** قيم خانات الماكينة من الفورم — {} في الموبايل (البايلود زي النهارده بالظبط) */
    api.readMachineFields = function (prefix, doc) {
      var out = {};
      if (!api.has('machineCategory')) return out;
      var d = doc || document;
      MACHINE_FIELDS.forEach(function (f) {
        var el = d.getElementById(prefix + '_' + f.key);
        if (el) out[f.key] = String(el.value || '').trim();
      });
      return out;
    };
    /** ملء الخانات (فورم التعديل) — القيمة المش موجودة في الـselect بتتضاف */
    api.writeMachineFields = function (prefix, obj, doc) {
      if (!api.has('machineCategory')) return;
      var d = doc || document;
      MACHINE_FIELDS.forEach(function (f) {
        var el = d.getElementById(prefix + '_' + f.key);
        if (!el) return;
        var v = obj && obj[f.key] != null ? String(obj[f.key]) : '';
        if (el.tagName === 'SELECT' && v && !Array.prototype.some.call(el.options, function (o) { return o.value === v; })) {
          var o = d.createElement('option'); o.value = v; o.textContent = v; el.appendChild(o);
        }
        el.value = v;
      });
    };
    /** سطر عرض قصير للماكينة (كروت/جداول): «صناعي · 3 خيوط · سيرفو» */
    api.machineSummary = function (d) {
      if (!d) return '';
      var parts = [];
      if (d.machine_category) parts.push(d.machine_category);
      if (d.thread_count) parts.push(d.thread_count + ' خيوط');
      if (d.power_type) parts.push(d.power_type);
      if (d.motor_condition) parts.push('موتور ' + d.motor_condition);
      return parts.join(' · ');
    };

    /**
     * select من قايمة في البروفايل ({value,label,icon}) — الموبايل: no-op (الـHTML
     * فيه الاختيارات). مثال: <select data-industry-options="repairCategories">
     */
    api.fillOptionsSelect = function (select, listKey) {
      if (!select || api.current() === DEFAULT) return;
      var list = api.profile()[listKey];
      if (!Array.isArray(list)) return;
      var prev = select.value;
      var doc = select.ownerDocument || document;
      while (select.options.length) select.remove(0);
      list.forEach(function (it) {
        var o = doc.createElement('option');
        o.value = it.value;
        o.textContent = (select.hasAttribute('data-no-icons') || !it.icon ? '' : it.icon + ' ') + it.label;
        select.appendChild(o);
      });
      var still = list.some(function (it) { return it.value === prev; });
      select.value = still ? prev : (api.profile().defaultRepairCategory || (list[0] && list[0].value) || '');
    };

    api.fillBrandSelect = function (select) {
      if (!select || api.current() === DEFAULT) return;
      var prev = select.value;
      var keepTail = [];
      var opts = Array.prototype.slice.call(select.options);
      var head = null;
      opts.forEach(function (o) {
        if (o.value === '' && !head) head = o;
        else if (o.value === 'Other' || o.value === '__custom__' || o.hasAttribute('data-keep')) keepTail.push(o);
        select.removeChild(o);
      });
      var doc = select.ownerDocument || document;
      if (head) select.appendChild(head);
      api.brands().forEach(function (b) {
        var o = doc.createElement('option');
        o.value = b; o.textContent = b;
        select.appendChild(o);
      });
      keepTail.forEach(function (o) { select.appendChild(o); });
      // إعادة البناء بتسيب المتصفح واقف على آخر option — نرجّع الاختيار القديم
      // لو لسه موجود، وإلا الـplaceholder
      var still = Array.prototype.some.call(select.options, function (o) { return o.value === prev; });
      select.value = still ? prev : (head ? head.value : (select.options[0] ? select.options[0].value : ''));
    };
    api.applyDom = applyDom;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { applyDom(document); });
    else applyDom(document);

    // 🔄 النشاط من الترخيص → كاش elos_addons (نفس مفتاح white-label.js). الشل
    //    مابيحمّلش white-label.js، فأول تشغيل بعد تفعيل ترخيص بنشاط جديد كان هيفضل
    //    على القديم لحد التشغيل اللي بعده. بنسأل هنا، ولو النشاط اتغيّر في الشل
    //    (مش iframe) بنعيد التحميل مرة واحدة بس.
    try {
      var before = api.current();
      fetch('elos-db://license/addons')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d || !Array.isArray(d.addons)) return;
          try { localStorage.setItem('elos_addons', JSON.stringify(d.addons)); } catch (e) {}
          var after = api.current();
          if (after === before) return;
          applyDom(document);
          var isTop = false;
          try { isTop = window.top === window; } catch (e) {}
          var flag = 'elos_industry_reloaded_' + after;
          if (isTop && !sessionStorage.getItem(flag)) {
            sessionStorage.setItem(flag, '1');
            location.reload();
          }
        })
        .catch(function () { /* أوفلاين → آخر قيمة */ });
    } catch (e) {}
    // تغيير النشاط من الإعدادات (إطار تاني) → الإعدادات بتبعت الحدث ده للشل
    window.addEventListener('elos:scope-changed', function () { applyDom(document); });
  }

  return api;
});

