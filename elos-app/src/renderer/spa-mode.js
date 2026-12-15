/**
 * SPA Mode Detection Script
 * يكتشف إذا الصفحة محملة داخل SPA ويخفي الـ header
 * يجب تضمينه في كل الصفحات القديمة
 */

// Logger fallback if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
var Logger = window.Logger;

(function() {
  'use strict';

  // تحقق إذا الصفحة داخل SPA
  const urlParams = new URLSearchParams(window.location.search);
  const isSpaMode = urlParams.get('spa') === '1';

  // تصدير حالة الـ SPA mode
  window.isSpaMode = isSpaMode;

  if (isSpaMode) {
    Logger.log('[SPA-MODE] Running in SPA mode');

    // إضافة CSS فوراً لإخفاء الـ header والـ footer قبل أي render
    const style = document.createElement('style');
    style.id = 'spa-mode-styles';
    style.textContent = `
      /* إخفاء الـ header بكل أشكاله - فوري */
      .hdr,
      .header,
      header,
      header.hdr,
      header.header,
      .top-bar,
      .nav-header,
      .main-header,
      .page-header-nav {
        display: none !important;
        visibility: hidden !important;
        height: 0 !important;
        overflow: hidden !important;
      }

      /* إخفاء الـ footer القديم */
      footer {
        display: none !important;
      }

      /* تعديل الـ body - منع الـ scroll الخارجي */
      body {
        padding-top: 0 !important;
        margin-top: 0 !important;
        overflow: hidden !important;
        height: 100% !important;
      }

      html {
        overflow: hidden !important;
        height: 100% !important;
      }

      /* الـ wrap يأخذ كل المساحة مع scroll داخلي */
      .wrap {
        height: 100% !important;
        max-height: 100% !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        padding: 12px !important;
        margin: 0 !important;
        box-sizing: border-box !important;
      }

      /* الـ panels داخل الـ wrap */
      .wrap > .panel {
        overflow: visible !important;
      }

      /* تعديل الـ main للصفحات ذات التصميم الجديد (مثل inventory) */
      .main,
      main {
        height: 100% !important;
        max-height: 100% !important;
        padding: 12px !important;
        margin: 0 !important;
        box-sizing: border-box !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
      }

      /* تعديل content-area لملء المساحة */
      .content-area {
        min-height: calc(100% - 24px) !important;
      }

      /* تعديل sidebar */
      .sidebar {
        max-height: calc(100% - 24px) !important;
        overflow-y: auto !important;
      }

      /* تعديل الـ table-container */
      .table-container {
        flex: 1 !important;
        overflow-y: auto !important;
        overflow-x: auto !important;
      }

      .table-wrapper {
        max-height: 100% !important;
        overflow-y: auto !important;
      }

      /* السماح بالـ scroll للـ container الرئيسي */
      .container,
      .page-container,
      .content {
        overflow-y: auto !important;
        max-height: 100% !important;
      }
    `;

    // إضافة الـ style للـ head فوراً
    if (document.head) {
      document.head.appendChild(style);
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        document.head.appendChild(style);
      });
    }

    // إضافة class للـ body
    function initSpaMode() {
      document.body.classList.add('spa-mode');

      // إخفاء عناصر إضافية إذا لزم الأمر
      const elementsToHide = document.querySelectorAll('.hdr, .header, header, .top-bar');
      elementsToHide.forEach(el => {
        el.style.display = 'none';
      });

      Logger.log('[SPA-MODE] ✅ SPA mode activated');
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initSpaMode);
    } else {
      initSpaMode();
    }
  }
})();

// ═══════════════════════════════════════════════════════════════════
// 🔎 مطبّق البحث الوارد — «فتح في الحركات» من سجل الصنف
// ───────────────────────────────────────────────────────────────────
// الشِل بيحط المصطلح في مفتاح مؤقت مع اسم الـroute ثم بينقّل. هنا بنقراه
// (عند التحميل، وعند رجوع صفحة مكاشة للظهور بـelos:page-reshow) ونحطه في
// خانة بحث الصفحة ونطلق حدث input فالفلاتر الموجودة بتشتغل لوحدها.
// بيدعم كمان ?search= للفتح المباشر برّه الـSPA.
// ═══════════════════════════════════════════════════════════════════
(function () {
  'use strict';

  var PAGE_SEARCH_INPUTS = {
    'inventory.html': { route: 'inventory', input: 'qText' },
    'warehouse-accessories.html': { route: 'accessories', input: 'qSearch' },
    'repair-parts.html': { route: 'repair-parts', input: 'searchInput' },
    // وجهات سياق المبيعات — «فتح في المبيعات» من سجل الصنف
    'sales.html': { route: 'sales', input: 'q' },
    'accessory-sales.html': { route: 'accessory-sales', input: 'q' },
    'repair-parts-sales.html': { route: 'repair-parts-sales', input: 'q' }
  };

  var file = (location.pathname.split('/').pop() || '').split('?')[0];
  var cfg = PAGE_SEARCH_INPUTS[file];
  if (!cfg) return;

  function pendingTerm() {
    // 1) مفتاح الشِل (تنقّل SPA)
    try {
      var raw = localStorage.getItem('elos_pending_search');
      if (raw) {
        var p = JSON.parse(raw);
        if (p && p.route === cfg.route && p.term && Date.now() - (p.ts || 0) < 30000) {
          localStorage.removeItem('elos_pending_search');
          return String(p.term);
        }
      }
    } catch (e) { /* مفتاح بايظ = نتجاهله */ }
    // 2) ?search= (فتح مباشر برّه الـSPA)
    try {
      var q = new URLSearchParams(location.search).get('search');
      if (q) return q;
    } catch (e) {}
    return null;
  }

  function applySearch(term, attempt) {
    var input = document.getElementById(cfg.input);
    if (!input) {
      // الصفحة لسه بتحمّل بياناتها — نستنى شوية (لحد ~6 ثواني)
      if ((attempt || 0) < 15) setTimeout(function () { applySearch(term, (attempt || 0) + 1); }, 400);
      return;
    }
    input.value = term;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    try { input.focus(); } catch (e) {}
  }

  function check() {
    var term = pendingTerm();
    if (term) setTimeout(function () { applySearch(term); }, 300);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check);
  else check();

  // صفحة مكاشة رجعت تتعرض — الشِل بيبعت الرسالة دي من page-loader
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'elos:page-reshow') check();
  });
})();

