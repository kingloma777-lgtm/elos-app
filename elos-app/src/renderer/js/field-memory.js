// ═══════════════════════════════════════════════════════════════
// 🧠 ذاكرة الخانات المتكررة
// ───────────────────────────────────────────────────────────────
// اللي بيورّد أجهزة بيعيد كتابة نفس الحاجات كل مرة: نفس الشركة، نفس
// المساحة، نفس الحالة، ونفس أسماء الموديلات اللي بيشتغل عليها. الموديول
// ده بيحفظ اللي اتكتب قبل كده في localStorage ويرجّعه بطريقتين:
//
//   sticky(el, key)   → آخر قيمة اتختارت بترجع لوحدها لما الفورم يفتح.
//                       للقوايم (select) اللي إجابتها بتتكرر.
//   suggest(el, key)  → قايمة اقتراحات (datalist) تحت الخانة النصية.
//                       للموديل واللون: القيمة بتختلف بس بتتكرر من مجموعة.
//
// ⚠️ قاعدة مقصودة: **مفيش أي خانة فلوس هنا** — تكلفة، سعر بيع، مدفوع،
//    ضريبة، رسوم. رقم فلوس بيرجع لوحده في فاتورة جديدة = قيد غلط
//    المستخدم مش هياخد باله منه. ونفس الكلام على IMEI (بيتغيّر كل جهاز)
//    وعلى اختيار المورد (بيغيّر على مين الدين).
// ═══════════════════════════════════════════════════════════════
(function () {
  'use strict';
  if (window.ElosFieldMemory) return;

  var STORE_KEY = 'elos_field_memory';
  var MAX_HISTORY = 40;

  function readAll() {
    try {
      var o = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      return (o && typeof o === 'object') ? o : {};
    } catch (e) { return {}; }
  }

  function writeAll(all) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch (e) {}
  }

  function entryOf(key) {
    var e = readAll()[key];
    if (!e || typeof e !== 'object') return { last: '', list: [] };
    return { last: e.last || '', list: Array.isArray(e.list) ? e.list : [] };
  }

  // القيمة الفاضية أو الافتراضية («-- اختر --») مش إجابة تستاهل الحفظ
  function meaningful(v) {
    var s = String(v == null ? '' : v).trim();
    return s !== '' ? s : null;
  }

  var FM = {
    last: function (key) { return entryOf(key).last; },
    list: function (key) { return entryOf(key).list; },

    remember: function (key, value) {
      var v = meaningful(value);
      if (!v) return;
      var all = readAll();
      var e = entryOf(key);
      e.last = v;
      e.list = [v].concat(e.list.filter(function (x) { return x !== v; })).slice(0, MAX_HISTORY);
      all[key] = e;
      writeAll(all);
    },

    forget: function (key) {
      var all = readAll();
      delete all[key];
      writeAll(all);
    },

    clearAll: function () { writeAll({}); },

    // ── قايمة اقتراحات لخانة نصية ──
    // datalist أصلية: بتفلتر وأنت بتكتب، وما بتمنعش قيمة جديدة.
    suggest: function (input, key) {
      if (!input || !key) return;
      var id = 'fm-dl-' + key.replace(/[^a-zA-Z0-9]/g, '-');
      var dl = document.getElementById(id);
      if (!dl) {
        dl = document.createElement('datalist');
        dl.id = id;
        document.body.appendChild(dl);
      }
      var items = FM.list(key);
      dl.innerHTML = items.map(function (v) {
        return '<option value="' + String(v).replace(/"/g, '&quot;') + '"></option>';
      }).join('');
      input.setAttribute('list', id);

      if (!input.dataset.fmBound) {
        input.dataset.fmBound = '1';
        input.addEventListener('change', function () { FM.remember(key, input.value); });
      }
    },

    // ── آخر قيمة ترجع لوحدها ──
    // opts.fire: يبعت حدث change بعد الاسترجاع (للقوايم اللي بيتعلّق عليها
    //            إظهار/إخفاء خانات تانية — زي البطارية مع Apple).
    // بيرجّع القيمة اللي اترجعت أو ''.
    sticky: function (el, key, opts) {
      if (!el || !key) return '';
      opts = opts || {};

      if (!el.dataset.fmBound) {
        el.dataset.fmBound = '1';
        el.addEventListener('change', function () { FM.remember(key, el.value); });
      }

      var v = FM.last(key);
      if (!v) return '';

      // القايمة لازم تكون فيها الاختيار ده فعلاً (المخازن/الشركات بتتحمّل
      // من السيرفر، وممكن الاختيار القديم يكون اتشال)
      if (el.tagName === 'SELECT') {
        var found = Array.prototype.some.call(el.options, function (o) { return o.value === v; });
        if (!found) return '';
      }

      el.value = v;
      if (opts.fire) el.dispatchEvent(new Event('change', { bubbles: true }));
      return v;
    },

    // بيحفظ مجموعة خانات مرة واحدة — { key: element|value }
    rememberMany: function (map) {
      Object.keys(map || {}).forEach(function (key) {
        var t = map[key];
        var v = (t && t.tagName) ? t.value : t;
        FM.remember(key, v);
      });
    }
  };

  window.ElosFieldMemory = FM;
})();

