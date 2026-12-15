/*
 * industry-relabel.js — شبكة أمان للمسميات حسب نشاط المحل (js/industry.js).
 *
 * المسميات المهمة (الفورمز، الطباعة، القايمة) اتعملت صريحة بـdata-sewing-* و
 * rbT(). الملف ده بيلقط اللي فات: ~900 «جهاز» و~800 «IMEI» متفرقين في رسايل
 * وتلميحات وجداول بتتبني بالـJS. بيبدّل **نصوص العرض بس** (text nodes +
 * placeholder/title) — مش قيم الخانات ولا الكود.
 *
 * 🔴 قواعد:
 *   1. **الموبايل = صفر تأثير.** بيرجع من أول سطر (ولا مراقب ولا مشي).
 *   2. **«جهاز» في الترخيص/الشبكة/الإعدادات/المستخدمين معناها الكمبيوتر** —
 *      الصفحات دي مستثناة بالاسم، وأي عنصر جوه [data-no-industry-relabel] كمان.
 *   3. **شبكة أمان مش بديل** — لو نص مهم بيتبدّل غلط (مذكر/مؤنث)، اعمله صريح.
 *
 * نفس بنية currency-relabel.js (MutationObserver بميزانية + iframes).
 */
(function () {
  'use strict';

  var I = window.ELOS_INDUSTRY;
  if (!I || typeof I.current !== 'function') return;
  var CODE = I.current();
  if (CODE === 'phones') return; // 🔴 قاعدة 1

  var MAPS = {
    sewing: {
      'الأجهزة': 'الماكينات', 'بالأجهزة': 'بالماكينات', 'للأجهزة': 'للماكينات', 'والأجهزة': 'والماكينات',
      'أجهزة': 'ماكينات', 'اجهزة': 'ماكينات', 'الاجهزة': 'الماكينات',
      'جهازك': 'ماكينتك', 'الجهاز': 'الماكينة', 'بالجهاز': 'بالماكينة', 'للجهاز': 'للماكينة',
      'والجهاز': 'والماكينة', 'لجهاز': 'لماكينة', 'جهاز': 'ماكينة',
      'الـIMEI': 'المسلسل', 'بالـIMEI': 'بالمسلسل', 'IMEIs': 'أرقام المسلسل',
      'IMEI 1': 'المسلسل', 'IMEI1': 'المسلسل', 'IMEI 2': 'مسلسل 2', 'IMEI2': 'مسلسل 2', 'IMEI': 'المسلسل'
    }
  };
  var MAP = MAPS[CODE];
  if (!MAP) return;

  // الأطول الأول عشان «الأجهزة» ماتتقسمش «ال» + «أجهزة». حدود الكلمة العربية
  // بـlookaround (\b مابيشتغلش مع الحروف العربية).
  var keys = Object.keys(MAP).sort(function (a, b) { return b.length - a.length; });
  var esc = function (k) { return k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
  var AR = '\\u0600-\\u06FF';
  var RE = new RegExp('(?<![' + AR + 'A-Za-z0-9])(' + keys.map(esc).join('|') + ')(?![' + AR + 'A-Za-z0-9])', 'g');
  var has = function (v) { if (!v) return false; RE.lastIndex = 0; return RE.test(v); };
  // «جهاز» بمعنى الكمبيوتر جوه صفحات عادية (شريط الشبكة، رسايل المزامنة):
  // «الجهاز الرئيسي» · «جهاز فرعي» · «هذا الجهاز» · «على الجهاز» → تفضل زي ما هي
  var KEEP_AFTER = /^\s*(?:الرئيسي|الفرعي|رئيسي|فرعي|المتصل|المتصلة|الشبكة)/;
  var KEEP_BEFORE = /(?:هذا|على|فرع هذا|معرّف هذا)\s*$/;
  var swap = function (v) {
    RE.lastIndex = 0;
    return v.replace(RE, function (m, _g, off, str) {
      if (/جهاز|أجهزة|اجهزة/.test(m)) {
        if (KEEP_AFTER.test(str.slice(off + m.length, off + m.length + 12))) return m;
        if (KEEP_BEFORE.test(str.slice(Math.max(0, off - 12), off))) return m;
      }
      return MAP[m] || m;
    });
  };

  // 🔴 قاعدة 2 — صفحات «جهاز» فيها = الكمبيوتر
  var EXCLUDED_PAGES = /(?:^|\/)(settings|users|license[\w-]*|network-setup|employees|scanner-settings|login|first-setup)\.html/i;
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1, SELECT: 1, CODE: 1, PRE: 1 };
  function excluded(node) {
    for (var p = node && node.parentNode; p && p.nodeType === 1; p = p.parentNode) {
      if (SKIP[p.nodeName]) return true;
      if (p.hasAttribute && p.hasAttribute('data-no-industry-relabel')) return true;
    }
    return false;
  }
  function fixText(n) { if (n && has(n.nodeValue) && !excluded(n)) n.nodeValue = swap(n.nodeValue); }
  function fixAttrs(root) {
    try {
      if (!root.querySelectorAll) return;
      var els = root.querySelectorAll('[placeholder],[title]');
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.closest && el.closest('[data-no-industry-relabel]')) continue;
        if (has(el.getAttribute('placeholder'))) el.setAttribute('placeholder', swap(el.getAttribute('placeholder')));
        if (has(el.getAttribute('title'))) el.setAttribute('title', swap(el.getAttribute('title')));
      }
    } catch (e) {}
  }

  function observe(doc) {
    try {
      if (doc.__elosIndRelabel) return;
      doc.__elosIndRelabel = true;
      var loc = '';
      try { loc = String(doc.location && doc.location.pathname || ''); } catch (e) {}
      if (EXCLUDED_PAGES.test(loc)) return;
      var target = doc.body || doc.documentElement;
      if (!target) return;
      var win = doc.defaultView || window;
      var queue = [], tw = null, scheduled = false, BUDGET = 1500, obs;
      var makeTW = function (scope) {
        return doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT, {
          acceptNode: function (n) { return has(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP; }
        });
      };
      var flush = function () {
        scheduled = false;
        try { obs.disconnect(); } catch (e) {}
        var budget = BUDGET;
        try {
          while (budget > 0) {
            if (!tw) {
              if (!queue.length) break;
              var root = queue.shift();
              if (!root) continue;
              if (root.nodeType === 3) { fixText(root); budget--; continue; }
              if (root.nodeType !== 1) continue;
              fixAttrs(root);
              tw = makeTW(root);
              budget--;
            }
            var n = tw.nextNode();
            if (n === null) { tw = null; continue; }
            fixText(n);
            budget--;
          }
        } catch (e) { tw = null; }
        try { obs.observe(target, { childList: true, subtree: true, characterData: true }); } catch (e) {}
        if (tw || queue.length) schedule();
      };
      var schedule = function () {
        if (scheduled) return;
        scheduled = true;
        // setTimeout مش requestAnimationFrame: الـrAF بيتوقف في الـiframe المخفي
        // (صفحات keepAlive في الخلفية) فالصفحة كانت بتظهر من غير ما تتظبط
        win.setTimeout(flush, 16);
      };
      obs = new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var m = muts[i];
          if (m.type === 'characterData') { if (has(m.target.nodeValue)) queue.push(m.target); continue; }
          var an = m.addedNodes;
          for (var j = 0; an && j < an.length; j++) {
            var node = an[j];
            if (node.nodeType === 1 || (node.nodeType === 3 && has(node.nodeValue))) queue.push(node);
          }
        }
        if (queue.length) schedule();
      });
      obs.observe(target, { childList: true, subtree: true, characterData: true });
      queue.push(target);
      schedule();
    } catch (e) {}
  }

  function initDoc(doc) {
    if (!doc) return;
    try {
      if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', function () { observe(doc); });
      else observe(doc);
    } catch (e) {}
  }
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
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var an = muts[i].addedNodes;
          for (var j = 0; an && j < an.length; j++) {
            var n = an[j];
            if (n.nodeType !== 1) continue;
            if (n.tagName === 'IFRAME') hookIframe(n); else scanIframes(n);
          }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  // للاختبار
  window.ELOS_INDUSTRY_RELABEL = { swap: swap, has: has, EXCLUDED_PAGES: EXCLUDED_PAGES };

  initDoc(document);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchIframes);
  else watchIframes();
})();

