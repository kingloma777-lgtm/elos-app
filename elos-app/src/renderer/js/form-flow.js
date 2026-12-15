/**
 * ELOS — تدفّق الإدخال في مودالات المخازن
 * ───────────────────────────────────────────────────────────────
 * المشكلة: العملاء بيستخدموا سكانر باركود/IMEI. السكانر بيكتب الرقم
 * وبعدين بيبعت Enter. ومودالات الإضافة في الإكسسوارات وقطع الغيار
 * عبارة عن <form>، فالـEnter كان **بيحفظ الصنف فورًا** بعد أول
 * مسح — قبل ما المستخدم يكمّل باقي الخانات.
 *
 * الحل: Enter جوه أي خانة في المودال بينقل للخانة اللي بعدها بدل ما
 * يحفظ. وفي آخر خانة بينقل لزرار الحفظ (مش بيدوس عليه) — فالمستخدم
 * يقدر يدوس Enter تانية يحفظ لو خلص، أو يرجع يعدّل.
 *
 * كده السكانر بيشتغل كأنه Tab: امسح IMEI1 → ينزل لIMEI2 → امسح → يكمّل.
 *
 * ملاحظات:
 *  - textarea مستثنى (Enter فيه سطر جديد).
 *  - Ctrl+Enter بيحفظ على طول من أي مكان (اختصار للسريعين).
 *  - بيشتغل على .modal و.wh-modal و.elos-acc-modal-overlay.
 */
(function () {
  'use strict';

  var MODAL_SELECTOR = '.modal, .wh-modal, .elos-acc-modal-overlay, [data-form-flow]';

  // الخانات اللي التركيز بينتقل بينها بالترتيب
  var FIELD_SELECTOR = [
    'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([disabled]):not([readonly])',
    'select:not([disabled])',
    'textarea:not([disabled])'
  ].join(',');

  // زرار الحفظ في المودال — بيختلف اسمه من صفحة للتانية.
  // querySelectorAll بيرجّع بترتيب الـDOM مش ترتيب السيليكتور، فمودال فيه
  // أكتر من زرار primary (زرار رفع ملف قبل الحفظ مثلاً) ممكن يرجّع الغلط —
  // عشان كده [data-save] بيتفحص لوحده الأول كتحديد صريح من الصفحة.
  var SAVE_SELECTOR = [
    'button[type=submit]',
    '.btn-success',
    '.btn-primary',
    '.elos-acc-btn-primary'
  ].join(',');

  function isVisible(el) {
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  function fieldsOf(modal) {
    return Array.prototype.filter.call(modal.querySelectorAll(FIELD_SELECTOR), isVisible);
  }

  function saveButtonOf(modal) {
    var usable = function (b) { return isVisible(b) && !b.disabled; };
    var explicit = Array.prototype.filter.call(modal.querySelectorAll('[data-save]'), usable);
    if (explicit.length) return explicit[0];
    var btns = Array.prototype.filter.call(modal.querySelectorAll(SAVE_SELECTOR), usable);
    return btns[0] || null;
  }

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;

    var field = e.target;
    if (!field || !field.matches || !field.matches(FIELD_SELECTOR)) return;

    var modal = field.closest(MODAL_SELECTOR);
    if (!modal) return;

    // Ctrl/Cmd + Enter = حفظ فوري من أي خانة
    if (e.ctrlKey || e.metaKey) {
      var save = saveButtonOf(modal);
      if (save) { e.preventDefault(); save.click(); }
      return;
    }

    // textarea: Enter سطر جديد زي ما هو
    if (field.tagName === 'TEXTAREA') return;

    // ⚠️ preventDefault هنا هو اللي بيمنع الـ<form> إنه يـsubmit
    e.preventDefault();

    var fields = fieldsOf(modal);
    var i = fields.indexOf(field);
    var next = i > -1 ? fields[i + 1] : null;

    if (next) {
      next.focus();
      // تحديد النص الموجود عشان المسح الجديد يستبدله بدل ما يتلزق وراه
      if (next.select && next.tagName === 'INPUT') {
        try { next.select(); } catch (err) { /* أنواع input مش كلها بتدعم select */ }
      }
      return;
    }

    // آخر خانة: ننقل التركيز لزرار الحفظ من غير ما ندوس عليه
    var saveBtn = saveButtonOf(modal);
    if (saveBtn) saveBtn.focus();
  }, true);  // capture: عشان نسبق أي هاندلر بيـsubmit على الفورم
})();

