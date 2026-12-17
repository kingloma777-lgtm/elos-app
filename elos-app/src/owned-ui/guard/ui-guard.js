'use strict';
/* حارس واجهة مملوك — يُحقن من main.js في app.html وقت التقديم فقط؛
   ملفات البائع على القرص لا تُلمس. يعالج عيوب جولة الاختبار الشاملة:
   1) RangeError: Maximum call stack عند الضغط المتتالي (نقر متداخل
      متزامن يعيد إطلاق نفسه عبر معالجات البائع).
   2) مهلة/تعليق تحميل صفحة (accessories) عند تنقّل سريع متكرر:
      تجميع آخر هدف + مراقب يفك أعلام isNavigating/isLoading العالقة.
   3) An invalid form control is not focusable: حقل required مخفي
      يمنع الإرسال بصمت؛ نزيل required من المخفي فقط وقت invalid.
   4) إرسال مزدوج: نقرة ثانية على زر حفظ/تأكيد نفسه خلال ٩٠٠ms
      تُحبس (نقر مزدوج بالغلط لا ينشئ سجلين).
   5) معرّفات مكررة في الخزينة (totalBalance/predictedBalance):
      getElementById يحدّث الأول فقط والثاني يبقى 0 — نعكس القيمة.
   6) سباق closeModal: نقرة إغلاق قبل تنفيذ سكربت الصفحة كانت ترمي
      ReferenceError ويبقى المودال — بديل عام يُستبدل بتعريف البائع.
   يُحقن في كل صفحات HTML (الشل + صفحات iframe)، لا الشل وحده. */
(function () {
  var MAX_CLICK_DEPTH = 25;
  var NAV_WATCHDOG_MS = 8000;
  var SUBMIT_WINDOW_MS = 900;
  var MIRROR_IDS = ['totalBalance', 'predictedBalance'];

  // ── منطق نقي قابل للاختبار ──
  function createClickGuard(maxDepth) {
    var depth = 0;
    return {
      enter: function () { if (depth >= maxDepth) return false; depth += 1; return true; },
      leave: function () { if (depth > 0) depth -= 1; },
      depth: function () { return depth; },
    };
  }
  function isFocusableControl(el) {
    if (!el || el.disabled) return false;
    if (el.type === 'hidden') return false;
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
    return true;
  }
  function createNavQueue() {
    var busy = false; var pending = null; var since = 0;
    return {
      // يرجع true لو التنقّل يبدأ الآن، وfalse لو اتجمّع كهدف أخير
      request: function (args, now) {
        if (busy) { pending = args; return false; }
        busy = true; since = now; return true;
      },
      // عند انتهاء التنقّل: يرجع الهدف المجمّع أو null
      done: function (now) {
        var next = pending; pending = null;
        if (next) { since = now; return next; }
        busy = false; return null;
      },
      stuck: function (now, limit) { return busy && (now - since) > limit; },
      reset: function () { busy = false; pending = null; since = 0; },
      pending: function () { return pending; },
    };
  }

  function isSubmitText(text) {
    return /حفظ|تأكيد|تنفيذ|إتمام|تسجيل الدخول|^دخول$/.test(String(text || '').trim());
  }
  function createSubmitGuard(windowMs) {
    var last = new WeakMap();
    return {
      // true = اسمح، false = نقرة مزدوجة على نفس الزر داخل النافذة
      allow: function (el, now) {
        if (!el) return true;
        var prev = last.get(el);
        if (prev != null && (now - prev) < windowMs) return false;
        last.set(el, now);
        return true;
      },
    };
  }
  // يعكس نص أول عنصر على بقية العناصر بنفس المعرّف؛ يرجع عدد المعدّلة
  function mirrorValues(elements) {
    if (!elements || elements.length < 2) return 0;
    var value = elements[0].textContent;
    var changed = 0;
    for (var i = 1; i < elements.length; i += 1) {
      if (elements[i].textContent !== value) { elements[i].textContent = value; changed += 1; }
    }
    return changed;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createClickGuard, isFocusableControl, createNavQueue, isSubmitText, createSubmitGuard, mirrorValues, MAX_CLICK_DEPTH, NAV_WATCHDOG_MS, SUBMIT_WINDOW_MS, MIRROR_IDS };
    return;
  }

  // 6) بديل closeModal حتى يعرّفه سكربت الصفحة (تعريفه اللاحق يغلبه).
  if (typeof window.closeModal !== 'function') {
    window.closeModal = function (id) {
      var el = id ? document.getElementById(id) : null;
      if (!el) {
        var open = document.querySelectorAll('.modal.active, .modal-overlay.active');
        el = open.length ? open[open.length - 1] : null;
      }
      if (el) el.classList.remove('active');
    };
  }

  // 1) منع النقر المتداخل المتزامن من تجاوز عمق آمن.
  //    النقر الحقيقي المتكرر مهام منفصلة: العمق يرجع صفر بينها.
  var clickGuard = createClickGuard(MAX_CLICK_DEPTH);
  document.addEventListener('click', function (e) {
    if (!clickGuard.enter()) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    setTimeout(function () { clickGuard.leave(); }, 0);
  }, true);

  // 3) حقل required غير قابل للتركيز (مخفي في مودال مغلق مثلاً):
  //    إزالة required منه فقط حتى لا يُحبس الإرسال بصمت؛ التحقق
  //    البرمجي للبائع يبقى هو الحكم على القيم الظاهرة.
  document.addEventListener('invalid', function (e) {
    var el = e.target;
    if (el && !isFocusableControl(el)) {
      el.removeAttribute('required');
      el.dataset.ownedRequiredRemoved = '1';
      e.preventDefault();
    }
  }, true);

  // 4) حبس الإرسال المزدوج على أزرار الحفظ/التأكيد فقط — أزرار
  //    الفتح/التنقّل/الإضافة المتكررة (POS) لا تُمس.
  var submitGuard = createSubmitGuard(SUBMIT_WINDOW_MS);
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn || btn.disabled || !isSubmitText(btn.textContent)) return;
    if (!submitGuard.allow(btn, Date.now())) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);

  // 5) عكس قيم المعرّفات المكررة المعروفة (خزينة) حتى لا تبقى نسخة 0.
  function mirrorKnownIds() {
    MIRROR_IDS.forEach(function (id) {
      mirrorValues(document.querySelectorAll('[id="' + id + '"]'));
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mirrorKnownIds);
  } else { mirrorKnownIds(); }
  if (typeof MutationObserver !== 'undefined') {
    var mirrorTimer = null;
    new MutationObserver(function () {
      if (mirrorTimer) return;
      mirrorTimer = setTimeout(function () { mirrorTimer = null; mirrorKnownIds(); }, 150);
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  }

  // 2) تجميع التنقّل السريع + مراقب فك التعليق.
  var queue = createNavQueue();
  var wrapped = false;
  function wrapRouter() {
    if (wrapped || !window.router || typeof window.router.navigate !== 'function') return;
    wrapped = true;
    var original = window.router.navigate.bind(window.router);
    function run(args) {
      var result;
      try { result = original.apply(null, args); } catch (_e) { result = null; }
      Promise.resolve(result).catch(function () {}).then(function () {
        var next = queue.done(Date.now());
        if (next) run(next);
      });
      return result;
    }
    window.router.navigate = function () {
      var args = Array.prototype.slice.call(arguments);
      if (!queue.request(args, Date.now())) return Promise.resolve(false);
      return run(args);
    };
    setInterval(function () {
      if (!queue.stuck(Date.now(), NAV_WATCHDOG_MS)) return;
      // تحميل عالق (iframe لم يُكمل onload بعد إزالته بتنقّل أحدث):
      // فك أعلام البائع وإعادة محاولة آخر هدف بدل تجميد التنقّل ٣٠ث.
      try { window.router.isNavigating = false; } catch (_e) {}
      try { if (window.pageLoader) window.pageLoader.isLoading = false; } catch (_e) {}
      var next = queue.done(Date.now());
      if (next) run(next); else queue.reset();
    }, 1000);
  }
  wrapRouter();
  if (!wrapped) {
    var tries = 0;
    var timer = setInterval(function () {
      wrapRouter();
      if (wrapped || ++tries > 50) clearInterval(timer);
    }, 200);
  }
})();
