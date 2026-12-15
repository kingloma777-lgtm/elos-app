/**
 * ELOS — اختيار المورد وتسجيله (مشترك بين صفحات المشتريات)
 * ───────────────────────────────────────────────────────────────
 * منطق المورد كان متكرر **تلات مرات** بنفس الشكل تقريبًا في
 * purchases.js و accessory-purchases.js و repair-parts-purchases.js،
 * وكل نسخة اتعدّلت لوحدها فبقى فيها فروق صامتة:
 *
 *  - نسخة الأجهزة بتحدّث القوايم بعد التسجيل، ونسخة الإكسسوارات لأ
 *    (بتحدّث الكاش بس) — فالمورد الجديد ماكانش بيظهر في قايمة تانية
 *    مفتوحة في نفس الصفحة.
 *  - رسالة «المورد موجود بالفعل» موجودة في نسختين وناقصة في التالتة،
 *    فالمستخدم في صفحة الأجهزة ماكانش يعرف إن اللي اتسجّل هو مورد قديم.
 *  - عرض الرصيد جنب اسم المورد كان في صفحة واحدة بس.
 *
 * القاعدة المعمارية الملزمة (القسم 2 بند 2): الأداة المشتركة تاخد
 * السياق **كباراميتر صريح** — مفيش حالة عامة بتتقرا من الصفحة.
 *
 * الاستخدام:
 *   await SupplierPicker.load();                       // بيحمّل ويكاش
 *   SupplierPicker.fill(['quickSupplierId', ...]);     // بيملّي القوايم بالرصيد
 *   const id = await SupplierPicker.resolve({ selectId, nameId, phoneId });
 */
(function () {
  'use strict';

  if (window.SupplierPicker) return;

  var cache = [];
  var loaded = false;

  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }

  function money(n) {
    return window.fmtMoney ? window.fmtMoney(n, { abbrev: false, currency: false })
                           : String(Number(n) || 0);
  }

  /**
   * نص الرصيد جنب اسم المورد.
   * ⚠️ الإشارة: balance > 0 = فلوس **مستحقة له** علينا،
   *            balance < 0 = فلوس **لينا عنده**. عكسها بيقلب المعنى المالي.
   */
  function balanceLabel(balance) {
    var b = Number(balance) || 0;
    if (b > 0) return ' (مستحق له: ' + money(b) + ')';
    if (b < 0) return ' (له عندنا: ' + money(Math.abs(b)) + ')';
    return '';
  }

  var SupplierPicker = {
    /** قايمة الموردين المحمّلة (للقراءة — استخدم load/refresh للتحديث) */
    get all() { return cache; },

    /** بيحمّل الموردين مرة واحدة ويكاشهم */
    async load(force) {
      if (loaded && !force) return cache;
      try {
        var res = await fetch('elos-db://suppliers');
        if (!res.ok) throw new Error(await res.text());
        var data = await res.json();
        cache = Array.isArray(data) ? data : (data && data.suppliers) || [];
        loaded = true;
      } catch (e) {
        if (window.Logger) window.Logger.error('[SUPPLIER-PICKER] load failed:', e);
        cache = cache || [];
      }
      return cache;
    },

    refresh() { return this.load(true); },

    /**
     * بيملّي قوايم `<select>` بالموردين + رصيد كل واحد.
     * @param {string[]} selectIds
     * @param {object} opts { newOptionValue: '' | '__new__', newOptionLabel }
     */
    fill(selectIds, opts) {
      opts = opts || {};
      var newVal = opts.newOptionValue != null ? opts.newOptionValue : '';
      var newLabel = opts.newOptionLabel || '-- مورد جديد --';

      (selectIds || []).forEach(function (id) {
        var select = document.getElementById(id);
        if (!select) return;

        var keep = select.value;
        select.innerHTML = '';

        var first = document.createElement('option');
        first.value = newVal;
        first.textContent = newLabel;
        select.appendChild(first);

        cache.forEach(function (s) {
          var opt = document.createElement('option');
          opt.value = s.id;
          opt.textContent = (s.name || ('مورد #' + s.id)) + balanceLabel(s.balance);
          opt.dataset.phone = s.phone || '';
          opt.dataset.balance = Number(s.balance) || 0;
          opt.dataset.name = s.name || '';
          select.appendChild(opt);
        });

        // القيمة المختارة بتفضل لو المورد لسه موجود
        if (keep && Array.prototype.some.call(select.options, function (o) { return o.value === keep; })) {
          select.value = keep;
        }
      });
    },

    /** رصيد مورد من الكاش (0 لو مش موجود) */
    balanceOf(supplierId) {
      var s = cache.find(function (x) { return String(x.id) === String(supplierId); });
      return s ? (Number(s.balance) || 0) : 0;
    },

    /**
     * بيسجّل مورد بالاسم لو مش موجود، وبيرجّع الـid.
     * بيدوّر الأول على اسم مطابق (تجاهل حالة الأحرف) عشان مايكررش.
     * @returns {Promise<number|null>} null لو مفيش اسم
     */
    async ensure(name, phone, opts) {
      opts = opts || {};
      var clean = (name || '').trim();
      if (!clean) return null;

      await this.load();

      var existing = cache.find(function (s) {
        return (s.name || '').trim().toLowerCase() === clean.toLowerCase();
      });
      if (existing) {
        // الرسالة دي كانت ناقصة في صفحة الأجهزة — المستخدم ماكانش يعرف
        // إن اللي اتربط بالفاتورة مورد قديم مش جديد
        toast('المورد "' + clean + '" موجود بالفعل — تم اختياره', 'info');
        return existing.id;
      }

      var res = await fetch('elos-db://suppliers-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: clean,
          phone: (phone || '').trim(),
          notes: opts.notes || 'تم تسجيله من فاتورة توريد'
        })
      });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok || !data.ok) throw new Error(data.error || 'فشل تسجيل المورد الجديد');

      toast('✅ تم تسجيل المورد "' + clean + '" في قائمة الموردين', 'success');

      // ⚠️ بنحدّث الكاش **والقوايم** — نسخة الإكسسوارات كانت بتحدّث الكاش
      // بس، فالمورد الجديد مايظهرش في قايمة تانية مفتوحة في نفس الصفحة
      await this.refresh();
      if (opts.refillSelects) this.fill(opts.refillSelects, opts.fillOpts);

      return data.id;
    },

    /**
     * بيرجّع supplier_id النهائي من مودال: لو المستخدم اختار «مورد جديد»
     * بيسجّله من خانتي الاسم/التليفون الأول.
     * @param {object} ctx { selectId, nameId, phoneId, newValue, refillSelects }
     */
    async resolve(ctx) {
      ctx = ctx || {};
      var select = document.getElementById(ctx.selectId);
      var val = select ? select.value : '';
      var newValue = ctx.newValue != null ? ctx.newValue : '';

      if (val && val !== newValue) return val;

      var name = (document.getElementById(ctx.nameId) || {}).value || '';
      var phone = (document.getElementById(ctx.phoneId) || {}).value || '';
      return await this.ensure(name, phone, {
        refillSelects: ctx.refillSelects,
        fillOpts: ctx.fillOpts
      });
    }
  };

  window.SupplierPicker = SupplierPicker;
})();

