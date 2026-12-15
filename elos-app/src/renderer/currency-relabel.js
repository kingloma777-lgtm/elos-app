/*
 * currency-relabel.js — إعادة تسمية رمز العملة في كل الواجهة وقت التشغيل.
 *
 * الخلفية: رمز العملة كان مكتوب "ج.م" ثابت في ~1100 موضع (JS + HTML). تغيير
 * العملة في البرنامج هو تغيير رمز فقط (مش تحويل أسعار) — نفس الأرقام بترجع،
 * الرمز بس بيتبدّل. بدل ما نعدّل كل موضع، السكربت ده بيبدّل "ج.م" بالرمز
 * المختار في كل نصوص الـ DOM (بما فيها المحقونة ديناميكياً) عبر MutationObserver،
 * ويغطّي الـ shell وكل الـ iframes.
 *
 * ⚠️ لو العملة هي الافتراضية (ج.م) السكربت مبيعملش أي حاجة — صفر تأثير على
 *    العملاء المصريين.
 */
(function () {
  'use strict';

  // ═══════════════════════════════════════════════════════════════════
  // 💱 مصدر واحد لرموز العملة
  // ───────────────────────────────────────────────────────────────────
  // 🔴 المشكلة اللي ده بيحلّها: الإعداد `appSettings.currency` كان بيتخزّن
  //    **كود ISO** (`EGP` · `SAR`) من شاشة الإعدادات ومعالج الإعداد، بينما
  //    كل الكود اللي بيقراه (49 موضع في 14 ملف) بيعتبره **رمز** ويحطّه في
  //    الفواتير والرسايل زي ما هو. فالعميل يختار «ريال سعودي» ويلاقي
  //    البرنامج كاتب **SAR** بدل **ر.س**.
  //
  //    وأسوأ: `EGP !== 'ج.م'`، فالحارس تحت مكانش بيرجع بدري، والمراقب كان
  //    بيشتغل على كل الصفحات عشان يبدّل «ج.م» بـ«EGP» — تبديل مالوش معنى
  //    وبتكلفة كاملة، على **كل** عميل لمس شاشة الإعدادات مرة.
  //
  //    الحل: التخزين بقى **بالرمز**، وde-facto كل الـ49 موضع بقوا صح من
  //    غير ما نلمسهم. والتحويل تحت بيقبل الشكلين عشان العملاء القدام
  //    اللي عندهم كود ISO متخزّن.
  // ═══════════════════════════════════════════════════════════════════
  var DEFAULT = 'ج.م';

  var SYMBOLS = {
    EGP: 'ج.م',
    SAR: 'ر.س',
    AED: 'د.إ',
    KWD: 'د.ك',
    USD: '$',
    EUR: '€'
  };

  var NAMES = {
    'ج.م': 'جنيه مصري',
    'ر.س': 'ريال سعودي',
    'د.إ': 'درهم إماراتي',
    'د.ك': 'دينار كويتي',
    '$': 'دولار أمريكي',
    '€': 'يورو'
  };

  // بيقبل كود ISO أو رمز، وبيرجّع الرمز دايماً
  function symbolOf(v) {
    if (v === undefined || v === null) return DEFAULT;
    var k = String(v).trim();
    if (!k) return DEFAULT;
    var iso = SYMBOLS[k.toUpperCase()];
    return iso || k;
  }

  function readRaw() {
    try {
      var raw = localStorage.getItem('appSettings');
      return raw ? (JSON.parse(raw).currency || '') : '';
    } catch (e) { return ''; }
  }

  // ترحيل صامت لمرة واحدة: أي كود ISO متخزّن بيتحوّل لرمزه.
  // بيتنفّذ بدري (السكربت ده في الـhead) فباقي الصفحة بتقرا القيمة المظبوطة.
  function normalizeStored() {
    try {
      var raw = localStorage.getItem('appSettings');
      if (!raw) return;
      var o = JSON.parse(raw);
      if (!o || !o.currency) return;
      var sym = symbolOf(o.currency);
      if (sym !== o.currency) {
        o.currency = sym;
        localStorage.setItem('appSettings', JSON.stringify(o));
      }
    } catch (e) {}
  }

  normalizeStored();

  var SYMBOL = symbolOf(readRaw());

  window.ELOS_CURRENCY = {
    DEFAULT: DEFAULT,
    SYMBOLS: SYMBOLS,
    NAMES: NAMES,
    symbolOf: symbolOf,
    current: function () { return symbolOf(readRaw()); }
  };

  if (SYMBOL === DEFAULT) return; // العملة المصرية = مفيش داعي لأي إعادة تسمية

  // بنستبدل "ج.م" (العربي) و"EGP" (الإنجليزي — مستخدم في صفحة المخازن وغيرها).
  // \bEGP\b عشان مانلمسش كلمات فيها الحروف دي بالصدفة.
  var TOKEN = /ج\.م|\bEGP\b/g;
  // بيتأكد إن النص فيه رمز عملة قبل ما نلمسه
  function hasCur(v) { return !!v && (v.indexOf(DEFAULT) !== -1 || v.indexOf('EGP') !== -1); }
  // عناصر مايتلمسش نصّها الداخلي
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1, OPTION: 1 };

  function fixTextNode(n) {
    if (n && hasCur(n.nodeValue)) {
      var p = n.parentNode;
      if (p && SKIP[p.nodeName]) return;
      n.nodeValue = n.nodeValue.replace(TOKEN, SYMBOL);
    }
  }

  function fixPlaceholders(root) {
    try {
      if (!root.querySelectorAll) return;
      var els = root.querySelectorAll('input[placeholder*="ج.م"], input[placeholder*="EGP"]');
      for (var i = 0; i < els.length; i++) {
        els[i].placeholder = els[i].placeholder.replace(TOKEN, SYMBOL);
      }
    } catch (e) {}
  }

  // مسح شامل لعنصر/شجرة (نصوص + placeholders)
  function walk(root) {
    if (!root) return;
    try {
      var doc = root.ownerDocument || root;
      var scope = (root.nodeType === 1) ? root : (doc.body || doc.documentElement);
      if (!scope) return;
      var tw = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
        acceptNode: function (n) {
          if (n.parentNode && SKIP[n.parentNode.nodeName]) return NodeFilter.FILTER_REJECT;
          return hasCur(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
      });
      var n;
      while ((n = tw.nextNode())) { n.nodeValue = n.nodeValue.replace(TOKEN, SYMBOL); }
      fixPlaceholders(scope);
    } catch (e) {}
  }

  function observe(doc) {
    try {
      if (doc.__elosCurObserved) return; // مانراقبش نفس المستند مرتين (يمنع تكرار المراقبين)
      doc.__elosCurObserved = true;
      var target = doc.body || doc.documentElement;
      if (!target) return;

      // ⚠️ إصلاح تجميد الـ renderer (POS/المخزون والصفحات التقيلة):
      // المشكلة كانت مراقبة characterData=true + معالجة فورية: كل تحديث نص (أسعار/
      // إجماليات حيّة في POS) بيولّد سيل mutations ضخم يختنق فيه الـ main thread →
      // تجميد كامل ("جمد ومرجعش"). الحل هنا:
      //   (1) بلا characterData — نراقب childList فقط (أكبر مصدر للسيل اتشال).
      //   (2) ميزانية شغل لكل إطار: نعالج BUDGET نود بحد أقصى ونكمّل الباقي في
      //       الإطار الجاي عبر TreeWalker قابل للاستكمال → يستحيل يجمّد مهما كبرت الصفحة.
      //   (3) نفصل المراقب أثناء المعالجة (تعديلاتنا ما تولّدش mutations).
      var win = doc.defaultView || window;
      var obs;
      var rootQueue = [];   // نودات مضافة تنتظر المعالجة
      var curTW = null;     // TreeWalker قيد التنفيذ (يُستكمل عبر الإطارات)
      var scheduled = false;
      var BUDGET = 1500;    // أقصى عدد نودات في الإطار الواحد

      function makeTW(scope) {
        return doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
          acceptNode: function (n) {
            if (n.parentNode && SKIP[n.parentNode.nodeName]) return NodeFilter.FILTER_REJECT;
            return hasCur(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
          }
        });
      }

      function flush() {
        scheduled = false;
        try { obs.disconnect(); } catch (e) {}
        var budget = BUDGET;
        try {
          while (budget > 0) {
            if (!curTW) {
              if (!rootQueue.length) break;
              var root = rootQueue.shift();
              if (!root) continue;
              if (root.nodeType === 3) { fixTextNode(root); budget--; continue; }
              if (root.nodeType !== 1) continue;
              try { fixPlaceholders(root); } catch (e) {}
              curTW = makeTW(root);
              budget--; // معالجة الـ root نفسها (querySelectorAll + إنشاء TreeWalker) ليها تكلفة برضه
            }
            var n = curTW.nextNode();
            if (n === null) { curTW = null; continue; }
            n.nodeValue = n.nodeValue.replace(TOKEN, SYMBOL);
            budget--;
          }
        } catch (e) { curTW = null; }
        try { obs.observe(target, { childList: true, subtree: true }); } catch (e) {}
        if (curTW || rootQueue.length) schedule(); // فيه باقي → كمّل الإطار الجاي
      }

      function schedule() {
        if (scheduled) return;
        scheduled = true;
        if (win.requestAnimationFrame) win.requestAnimationFrame(flush);
        else win.setTimeout(flush, 16);
      }

      obs = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var an = muts[i].addedNodes;
          if (!an) continue;
          for (var j = 0; j < an.length; j++) {
            var node = an[j];
            if (node.nodeType === 1 || (node.nodeType === 3 && hasCur(node.nodeValue))) rootQueue.push(node);
          }
        }
        if (rootQueue.length) schedule();
      });
      obs.observe(target, { childList: true, subtree: true });

      // المشية الأولى (كل الصفحة الحالية) كمان بميزانية — مش دفعة واحدة متزامنة
      rootQueue.push(target);
      schedule();
    } catch (e) {}
  }

  function initDoc(doc) {
    if (!doc) return;
    try {
      if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', function () { observe(doc); });
      } else {
        observe(doc);
      }
    } catch (e) {}
  }

  // ── الـ iframes (نفس الأصل — الصفحات الكبيرة بتتحمّل كـ iframes) ──
  function hookIframe(ifr) {
    var run = function () { try { if (ifr.contentDocument) initDoc(ifr.contentDocument); } catch (e) {} };
    try { ifr.addEventListener('load', run); } catch (e) {}
    try { if (ifr.contentDocument && ifr.contentDocument.readyState !== 'loading') run(); } catch (e) {}
  }
  function scanIframes(root) {
    try {
      var ifs = root.querySelectorAll ? root.querySelectorAll('iframe') : [];
      for (var i = 0; i < ifs.length; i++) hookIframe(ifs[i]);
    } catch (e) {}
  }
  function watchIframes() {
    scanIframes(document);
    try {
      var mo = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          if (!muts[i].addedNodes) continue;
          for (var j = 0; j < muts[i].addedNodes.length; j++) {
            var an = muts[i].addedNodes[j];
            if (an.nodeType !== 1) continue;
            if (an.tagName === 'IFRAME') hookIframe(an);
            else scanIframes(an);
          }
        }
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  // 1) مستند الـ shell نفسه
  initDoc(document);
  // 2) كل iframe حالي/مستقبلي
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', watchIframes);
  } else {
    watchIframes();
  }
})();

