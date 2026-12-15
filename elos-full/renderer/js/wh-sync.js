/**
 * ELOS — مزامنة المخزون مع نقطة البيع + حفظ الفلاتر + شارة عمر المخزون
 * ───────────────────────────────────────────────────────────────
 *
 * (1) إشعار تغيّر المخزون
 * نقطة البيع هي الصفحة **الوحيدة** اللي بتفضل عايشة في iframe طول تشغيل
 * البرنامج (keepAlive) — باقي الصفحات بتتعاد تحميلها كل فتحة فبتقرا أرقام
 * طازة لوحدها. فأي عملية بتغيّر المخزون (بيع من صفحة مخزن، تحويل، ترحيل
 * جرد، صرف قطعة في الصيانة، توريد...) لازم تبلّغ نقطة البيع وإلا تفضل
 * عارضة الكميات القديمة لحد ما البرنامج يتقفل. نفس آلية wallets_updated:
 * localStorage + حدث storage (بيوصل لكل الفريمات ما عدا اللي بعته).
 *
 *   notifyStockChanged('sale')   ← بعد أي عملية بتغيّر المخزون
 *
 * المستمع في pos.js (دور على stock_updated) — مفيش صفحة تانية محتاجة
 * تستمع لأنها مش بتفضل حيّة أصلاً.
 *
 * (2) حفظ الفلاتر
 * المستخدم بيفلتر، يفتح جهاز، يرجع — ويلاقي الفلاتر اتصفّرت. بنحفظ آخر
 * حالة لكل صفحة/مخزن ونرجّعها. الحفظ في sessionStorage عن قصد: يعيش
 * طول الجلسة بس مايفضلش محفوظ بعد قفل البرنامج (وإلا المستخدم يفتح
 * البرنامج بكرة ويلاقي جدول فاضي وهو مش فاكر إنه فلتر).
 *
 * ⚠️ المخزن بيتبعت **صراحة** من الصفحة (نفس قاعدة wh-stocktake.js):
 * قراية currentWarehouseId من localStorage هنا كانت بتخلّي فلاتر صفحة
 * تتحفظ تحت مفتاح آخر مخزن اتفتح في صفحة تانية.
 */
(function () {
  'use strict';

  var STOCK_KEY = 'stock_updated';
  var WALLETS_KEY = 'wallets_updated';

  // ── (1) إشعار تغيّر المخزون ───────────────────────────────────
  window.notifyStockChanged = function (reason) {
    try {
      localStorage.setItem(STOCK_KEY, JSON.stringify({ at: Date.now(), reason: reason || '' }));
    } catch (e) { /* التخزين ممتلئ أو محجوب — الإشعار مش سبب لكسر العملية */ }
  };

  /**
   * إشعار تغيّر أرصدة/قوائم المحافظ.
   * نفس آلية المخزون بالظبط، بس المفتاح ده ليه مستمعين من زمان:
   * pos.js (بيعيد تحميل قوائم المحافظ) و safe.js (بيعيد تحميل الأرصدة).
   * صفحات المشتريات بتحرّك محافظ في كل فلو (دفع مورد، مرتجع، حذف حركة)
   * وماكانتش بتبعت الإشعار — فالخزينة ونقطة البيع يفضلوا عارضين أرصدة قديمة.
   * ⚠️ القيمة string بسيطة عن قصد: ده الشكل اللي safe.js بيكتب بيه من زمان.
   */
  window.notifyWalletsChanged = function () {
    try {
      localStorage.setItem(WALLETS_KEY, String(Date.now()));
    } catch (e) { /* زي فوق — الإشعار مش سبب لكسر العملية */ }
  };

  // ── (2) حفظ الفلاتر ──────────────────────────────────────────
  // المفتاح بيتضمّن المخزن عشان مخزنين من نفس النوع مايتشاركوش الفلاتر
  function filterKey(scope, warehouseId) {
    return 'wh_filters:' + scope + ':' + (warehouseId || 'main');
  }

  /**
   * بيربط مجموعة عناصر بالتخزين: بيرجّع القيم المحفوظة وبيحفظ أي تغيير.
   * @param {string} scope اسم الصفحة (devices/accessories/parts)
   * @param {string[]} ids الـIDs بالترتيب
   * @param {Function} onRestore بتتنادى بعد الاسترجاع لو في قيمة فعلاً
   * @param {number} warehouseId مخزن الصفحة (window.__whPageWarehouseId) — null = الرئيسي
   */
  window.bindFilterMemory = function (scope, ids, onRestore, warehouseId) {
    var key = filterKey(scope, warehouseId);
    var restored = false;

    try {
      var saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (saved) {
        ids.forEach(function (id) {
          var el = document.getElementById(id);
          if (!el || saved[id] == null) return;
          // القيمة المحفوظة لازم تكون لسه اختيار موجود (الفئات بتتولّد من الداتا)
          if (el.tagName === 'SELECT' && !Array.prototype.some.call(el.options, function (o) { return o.value === saved[id]; })) return;
          if (el.value !== saved[id]) { el.value = saved[id]; restored = true; }
        });
      }
    } catch (e) { /* بيانات تالفة — نتجاهلها ونبدأ نضيف */ }

    var save = function () {
      var out = {};
      ids.forEach(function (id) {
        var el = document.getElementById(id);
        if (el) out[id] = el.value;
      });
      try { sessionStorage.setItem(key, JSON.stringify(out)); } catch (e) {}
    };

    ids.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('change', save);
      if (el.tagName === 'INPUT') el.addEventListener('input', save);
    });

    if (restored && typeof onRestore === 'function') onRestore();
    return restored;
  };

  window.clearFilterMemory = function (scope, warehouseId) {
    try { sessionStorage.removeItem(filterKey(scope, warehouseId)); } catch (e) {}
  };
})();

/**
 * ───────────────────────────────────────────────────────────────
 * (3) شارة عمر المخزون
 * الأجهزة كان عندها المنطق ده لوحدها (deviceAgingBadge في inventory.js).
 * الإكسسوارات وقطع الغيار ماكانش فيها أي مؤشر — صنف واقف من 8 شهور
 * شكله زي اللي دخل امبارح، والفلوس واقفة فيه من غير ما حد ياخد باله.
 * بنوحّد الحساب هنا عشان التلاتة يقولوا نفس الكلام بنفس العتبات.
 *
 * المصدر بيفرق في المعنى، والتولتيب لازم يقول الحقيقة:
 *  - الأجهزة بتبعت purchase_date → «بالمخزن من X يوم» (عمر حقيقي).
 *  - الإكسسوارات وقطع الغيار بيبعتوا last_movement_at (من دفتر الحركات —
 *    الـAPI بيرجّعه) → «آخر حركة من X يوم». الـfallback على created_at
 *    للصنف اللي معملش أي حركة من ساعة ما اتسجل.
 */
(function () {
  'use strict';

  // العتبات بالأيام: أقل من 30 = طازة، 30-60 = متوسط، أكتر = راكد
  var MID_DAYS = 30;
  var OLD_DAYS = 60;

  window.stockAgeDays = function (raw) {
    if (!raw) return null;
    var t = new Date(String(raw).replace(' ', 'T')).getTime();
    if (!Number.isFinite(t)) return null;
    var days = Math.floor((Date.now() - t) / 86400000);
    return days < 0 ? null : days;
  };

  /**
   * @param {string} raw التاريخ المرجعي
   * @param {object} opts { skip: true لو الصنف مش في المخزن أصلاً،
   *                        source: 'purchase' (عمر بالمخزن) | 'movement' (آخر حركة — الافتراضي) }
   */
  window.stockAgeBadge = function (raw, opts) {
    opts = opts || {};
    if (opts.skip) return '';
    var days = window.stockAgeDays(raw);
    if (days == null) return '';

    var cls = 'aging-fresh';
    if (days > OLD_DAYS) cls = 'aging-old';
    else if (days >= MID_DAYS) cls = 'aging-mid';

    var byAge = opts.source === 'purchase';
    var label = days === 0 ? 'اليوم' : days + ' يوم';
    var title;
    if (days > OLD_DAYS) {
      title = byAge ? 'راكد — بالمخزن من ' + days + ' يوم'
                    : 'راكد — مفيش حركة من ' + days + ' يوم';
    } else {
      title = byAge ? 'بالمخزن من ' + days + ' يوم'
                    : 'آخر حركة من ' + days + ' يوم';
    }
    return '<span class="aging-badge ' + cls + '" title="' + title + '">🕒 ' + label + '</span>';
  };
})();

