/*
 * workspace-scope.js — إخفاء أقسام البرنامج حسب طريقة شغل المحل.
 *
 * الخلفية: معالج الإعداد الأول بيسأل «المحل ده بيشتغل إزاي؟» و«فرع واحد
 * ولا أكتر؟». الإجابات دي **بتخفي أقسام** فعلاً مش بس بتغيّر افتراضيات —
 * محل بيع بس مالوش لازمة بقايمة صيانة في وشّه كل يوم.
 *
 * 🔴 قاعدتين مهمين:
 *   1. **الإخفاء مش صلاحية.** ده تبسيط واجهة، مش حاجز أمان. الصلاحيات
 *      الحقيقية في الباك-إند، والراوت لسه شغّال لو حد وصله بأي طريقة.
 *   2. **لازم يكون رجّاع.** الإعداد موجود في الإعدادات ← عام، فالعميل
 *      اللي بدأ «بيع بس» وفتح ورشة بعدين بيرجّع الأقسام في ثانية.
 *      من غير ده، إجابة في المعالج بتبقى سجن.
 */
(function () {
  'use strict';

  // الراوتس اللي بتخص كل نشاط
  //
  // 🔴 القايمة التانية كانت **ناقصة**: «صيانة بس» كانت بتخفي تلات راوتس
  //    بس (الأجهزة والمبيعات والمشتريات) وبتسيب مبيعات ومشتريات
  //    الإكسسوار والمخزن والصفحات العامة ظاهرة. النتيجة إن الاختيار كان
  //    مبيّن كأنه مش شغّال.

  // محل «بيع بس» بيخفي الصيانة نفسها بس. قطع الغيار (المخزن + المشتريات
  // + المبيعات) بتفضل ظاهرة: محلات بيع كتير بتشتري وتبيع قطع غيار من غير
  // ورشة (طلب الموظفين 2026-11-01). كانت بتتخفي مع الصيانة.
  var NOT_IN_SALES_SHOP = ['repairs'];

  // `pos` بقت هنا (2026-09-29). كانت مستثناة لإن فيها درج الكاش وتقفيل
  // الشفت — بس فلوس الصيانة مابتعدّيش على درج نقطة البيع أصلاً: ليها
  // يوميتها وتقفيلها (repairs/close-day) ومصروف/تمويل الشفت من صفحة
  // الصيانة نفسها. فمحل الصيانة بس مابيخسرش حاجة لما تختفي.
  // التحويلات (فودافون كاش وغيره) والأقساط كمان برا شغل الورشة (2026-09-29).
  var NOT_IN_REPAIR_SHOP = [
    'pos',
    'inventory', 'accessories',
    'sales', 'sales-general', 'accessory-sales',
    'purchases', 'purchases-general', 'accessory-purchases',
    'transfers', 'installments',
  ];

  var MULTI_BRANCH_ONLY = ['branches', 'branch-transfers'];

  function settings() {
    try { return JSON.parse(localStorage.getItem('appSettings') || '{}'); }
    catch (e) { return {}; }
  }

  /** الراوتس اللي المفروض تتخفي دلوقتي */
  function hiddenRoutes() {
    var s = settings();
    var out = [];

    // مفيش إعداد = مفيش إخفاء. العميل القديم مايتفاجئش بقايمة ناقصة.
    var type = String(s.businessType || 'both').trim();
    if (type === 'sales') out = out.concat(NOT_IN_SALES_SHOP);
    else if (type === 'repairs') out = out.concat(NOT_IN_REPAIR_SHOP);

    if (String(s.branchMode || 'multi').trim() === 'single') {
      out = out.concat(MULTI_BRANCH_ONLY);
    }

    // 🧵 نشاط المحل (js/industry.js) — الخياطة مالهاش بلاك ليست ولا تحويلات
    if (window.ELOS_INDUSTRY) {
      out = out.concat(window.ELOS_INDUSTRY.profile().hiddenRoutes || []);
    }

    return out;
  }

  function apply(root) {
    var doc = root || document;
    var hide = hiddenRoutes();

    // نرجّع كل حاجة الأول عشان التغيير من الإعدادات يبان من غير إعادة تشغيل
    doc.querySelectorAll('[data-route][data-scope-hidden]').forEach(function (el) {
      el.removeAttribute('data-scope-hidden');
      el.style.display = '';
    });

    hide.forEach(function (route) {
      doc.querySelectorAll('[data-route="' + route + '"]').forEach(function (el) {
        el.setAttribute('data-scope-hidden', '1');
        el.style.display = 'none';
      });
    });

    // مجموعة قايمتها كلها اتخفت → المجموعة نفسها تتخفي
    doc.querySelectorAll('.nav-dropdown').forEach(function (group) {
      var items = group.querySelectorAll('.nav-item[data-route]');
      if (!items.length) return;
      var visible = 0;
      items.forEach(function (it) { if (!it.hasAttribute('data-scope-hidden')) visible++; });
      group.style.display = visible ? '' : 'none';
    });
  }

  // 🔴 الإعداد مصدره الحقيقي قاعدة البيانات، و`appSettings` في localStorage
  //    مجرد كاش. على جهاز اتعمل عليه استعادة — أو أي بروفايل الكاش فيه
  //    فاضي — كان الإخفاء بيسكت تماماً والأقسام بتفضل ظاهرة رغم إن
  //    الإعداد متسجّل. فبنسحب من قاعدة البيانات ونعيد التطبيق.
  function hydrateFromDb() {
    try {
      fetch('elos-db://settings')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) {
          if (!d) return;
          var srv = d.settings || d;
          if (!srv || typeof srv !== 'object') return;

          var local = settings();
          var changed = false;
          // posGroupDevices مش بيخفي أقسام — بس بيتسحب هنا لنفس السبب:
          // نقطة البيع بتقراه من كاش localStorage، وعلى جهاز اتعمل عليه
          // استعادة (أو جهاز تاني) الكاش بيبقى فاضي فالإعداد يبان مقفول
          // وهو متسجّل. الكتابة هنا بتوصل لـPOS عن طريق حدث `storage`.
          ['businessType', 'branchMode', 'wholesaleEnabled', 'posGroupDevices', 'country'].forEach(function (k) {
            if (srv[k] === undefined || srv[k] === null || srv[k] === '') return;
            if (String(local[k]) !== String(srv[k])) { local[k] = srv[k]; changed = true; }
          });
          // 🌍 العملة بتتسحب بس لو الكاش فاضي (جهاز شبكة/استعادة) — الداتابيز ممكن
          //    تكون شايلة كود ISO (EGP) والكاش شايل الرمز (ج.م) لنفس العملة.
          //    الدولة والعملة بيتطبّقوا كاملين (الواتساب/الرمز) من التحميل الجاي.
          if (!local.currency && srv.currency) { local.currency = srv.currency; changed = true; }
          if (!changed) return;
          try { localStorage.setItem('appSettings', JSON.stringify(local)); } catch (e) {}
          if (window.ELOS_INDUSTRY) window.ELOS_INDUSTRY.applyDom(document);
          apply(document);
        })
        .catch(function () {});
    } catch (e) {}
  }

  window.ELOS_SCOPE = {
    hiddenRoutes: hiddenRoutes,
    isHidden: function (route) { return hiddenRoutes().indexOf(route) !== -1; },
    /** الصفحة اللي البرنامج يفتح عليها لما نقطة البيع مخفية */
    fallbackRoute: function () {
      return String(settings().businessType || 'both').trim() === 'repairs' ? 'repairs' : null;
    },
    apply: apply,
    /** بيتنادى من صفحة الإعدادات بعد الحفظ — من أي إطار */
    refresh: function () {
      if (window.ELOS_INDUSTRY) window.ELOS_INDUSTRY.applyDom(document);
      apply(document);
    }
  };

  function boot() {
    apply(document);      // فوري من الكاش عشان مافيش رفرفة
    hydrateFromDb();      // وبعدين نتأكد من المصدر الحقيقي
    // إعادة تطبيق واحدة متأخرة: أجزاء من القايمة ممكن تترسم بعد
    // DOMContentLoaded (صلاحيات · دوك سفلي). مرة واحدة مش مراقب دائم —
    // المراقب الدائم هو اللي جمّد الرندرر في currency-relabel قبل كده.
    setTimeout(function () { apply(document); }, 1500);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // أي إطار تاني (صفحة الإعدادات) يقدر يطلب إعادة التطبيق
  window.addEventListener('elos:scope-changed', function () { apply(document); });
})();

