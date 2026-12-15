// ═══════════════════════════════════════════════════════════════════
// 🍎 renderer/js/platform-ui.js — فروق الواجهة بين ويندوز والماك
// ───────────────────────────────────────────────────────────────────
// النظام بييجي من الـ preload (window.ELOS_PLATFORM)، وفي الصفحات اللي
// جوه iframe (الـ preload مش بيشتغل فيها) من localStorage.
//
// على ويندوز الملف ده مابيعملش أي حاجة.
// على الماك:
//   • class `platform-darwin` على <html> (الـ CSS بيخفي بيه أزرار ويندوز)
//   • نصوص الاختصارات: «Ctrl+K» بتتعرض «⌘K» — الأكواد بتقبل ⌘ أصلاً.
//     Ctrl+Tab بيفضل زي ما هو: ⌘+Tab بتاع النظام (التنقل بين البرامج).
// ═══════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  if (window.__elosPlatformUi) return;   // الصفحات اللي بتتحمل كـ fragment بتشغّل السكريبتات تاني
  window.__elosPlatformUi = true;

  let os = '';
  try { os = window.ELOS_PLATFORM || localStorage.getItem('ELOS_PLATFORM') || ''; } catch (_) {}
  if (os !== 'darwin') return;

  document.documentElement.classList.add('platform-darwin');

  const CTRL_RE = /\bCtrl\b(?!\s*\+\s*(?:Shift\s*\+\s*)?Tab)(\s*\+\s*)?/g;
  // \u200E (علامة اتجاه شمال-ليمين) قبل ⌘: من غيرها الصفحة العربية بتعرض «⌘K» كـ «K⌘»
  const toMac = (s) => s.replace(CTRL_RE, '\u200E⌘');
  const ATTRS = ['title', 'placeholder'];

  function fixText(node) {
    const v = node.nodeValue;
    if (v && v.indexOf('Ctrl') !== -1) {
      const nv = toMac(v);
      if (nv !== v) node.nodeValue = nv;
    }
  }

  function fixElement(el) {
    for (const a of ATTRS) {
      const v = el.getAttribute(a);
      if (v && v.indexOf('Ctrl') !== -1) el.setAttribute(a, toMac(v));
    }
  }

  function fixTree(root) {
    if (root.nodeType === Node.TEXT_NODE) return fixText(root);
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    if (root.tagName === 'SCRIPT' || root.tagName === 'STYLE') return;
    fixElement(root);
    if (root.textContent.indexOf('Ctrl') !== -1) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
          const p = n.parentNode && n.parentNode.nodeName;
          return p === 'SCRIPT' || p === 'STYLE' || p === 'TEXTAREA'
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        }
      });
      for (let n = walker.nextNode(); n; n = walker.nextNode()) fixText(n);
    }
    for (const a of ATTRS) {
      root.querySelectorAll('[' + a + '*="Ctrl"]').forEach(fixElement);
    }
  }

  function start() {
    fixTree(document.body);
    // المحتوى اللي بيتضاف بعدين (الصفحات، التوست، المودالز)
    new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'characterData') fixText(m.target);
        else if (m.type === 'attributes') fixElement(m.target);
        else m.addedNodes.forEach(fixTree);
      }
    }).observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS
    });
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();

