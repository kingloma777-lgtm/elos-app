// ═══════════════════════════════════════════════════════════════════
// 🏷️ white-label.js — إخفاء اسم ELOS من كل حاجة بتتطبع
// ═══════════════════════════════════════════════════════════════════
// الإضافة `white_label` بتيجي من الترخيص الموقّع (مش من الإعدادات) —
// فالعميل مايقدرش يفعّلها لنفسه. جهاز الشبكة بيسأل الجهاز الرئيسي
// (elos-db:// بيتحوّل للسيرفر في وضع العميل) فبياخد نفس الإضافات.
//
// الطباعة متزامنة، فالنتيجة بتتحفظ في localStorage وبتتحدث مع كل تحميل
// صفحة. أول طباعة بعد تفعيل/شيل الإضافة ممكن تاخد القيمة القديمة لحد
// ما الطلب يرجع — وده مقبول.
//
// الاستخدام:
//   ElosBrand.hidden()          → true لو الاسم لازم يختفي
//   ElosBrand.fallback()        → 'ELOS' أو '' (بديل اسم المحل لو فاضي)
//   ElosBrand.html('<div>…')    → نفس النص أو '' لو مخفي
// ═══════════════════════════════════════════════════════════════════
(function () {
  if (window.ElosBrand && !window.ElosBrand._shim) return;

  var KEY = 'elos_addons';

  function readAddons() {
    try {
      var a = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }

  window.ElosBrand = {
    hidden: function () { return readAddons().indexOf('white_label') !== -1; },
    fallback: function () { return this.hidden() ? '' : 'ELOS'; },
    html: function (s) { return this.hidden() ? '' : s; }
  };

  try {
    fetch('elos-db://license/addons')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !Array.isArray(d.addons)) return;
        try { localStorage.setItem(KEY, JSON.stringify(d.addons)); } catch (e) {}
      })
      .catch(function () { /* أوفلاين/السيرفر مش جاهز → نفضل على آخر قيمة */ });
  } catch (e) {}
})();

