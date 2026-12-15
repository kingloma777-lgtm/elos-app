// ═══════════════════════════════════════════════════════════════
// 📐 تخطيط نقطة البيع — طلبات الموظفين (2026-11-03)
//
//   1) خط سحب بين لوحة المنتجات والسلة: الكاشير يكبّر السلة على حساب
//      الكروت أو العكس. النسبة بتتحفظ على الجهاز ده بس (localStorage)،
//      ودبل كليك يرجّع الافتراضي (1.6 : 1).
//   2) صف الماركات: سطر واحد + زرار «المزيد» بدل ما 20 ماركة مخصصة
//      تاكل نص الشاشة. الماركة المختارة بتفضل ظاهرة دايماً.
//
// واجهة بس — مفيش أي حاجة بتتبعت للسيرفر.
// ═══════════════════════════════════════════════════════════════
(function () {
  'use strict';

  const SPLIT_KEY = 'elos.pos.productsRatio';
  const BRANDS_KEY = 'elos.pos.brandsExpanded';
  const DEFAULT_RATIO = 1.6 / 2.6;
  const MIN_CART = 340;      // أقل من كده زرار «إتمام البيع» والإجماليات بتتزنق
  const MIN_PRODUCTS = 360;  // كارت واحد على الأقل + البحث
  const STACK_WIDTH = 1200;  // تحته الصفحة عمود واحد (نفس الـmedia query في pos.html)

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };

  // ───────────── 1) خط السحب ─────────────
  let wrap, productsPanel, cartPanel, handle;
  let ratio = parseFloat(store.get(SPLIT_KEY));
  if (!(ratio > 0 && ratio < 1)) ratio = null;

  function stacked() { return window.innerWidth <= STACK_WIDTH; }

  function clampRatio(r) {
    const total = productsPanel.getBoundingClientRect().width + cartPanel.getBoundingClientRect().width;
    if (!total) return r;
    const min = MIN_PRODUCTS / total;
    const max = 1 - MIN_CART / total;
    return min >= max ? DEFAULT_RATIO : Math.min(max, Math.max(min, r));
  }

  function applyRatio() {
    if (stacked() || ratio == null) {
      wrap.style.gridTemplateColumns = '';
    } else {
      const r = clampRatio(ratio);
      wrap.style.gridTemplateColumns = r + 'fr ' + (1 - r) + 'fr';
    }
    placeHandle();
    fitBrands(); // عرض صف الماركات اتغير مع السحب
  }

  function placeHandle() {
    if (stacked()) { handle.style.display = 'none'; return; }
    handle.style.display = '';
    const w = wrap.getBoundingClientRect();
    const p = productsPanel.getBoundingClientRect();
    const c = cartPanel.getBoundingClientRect();
    // الفجوة بين اللوحتين (RTL: المنتجات يمين والسلة شمال — والعكس لو LTR)
    const gapStart = Math.min(p.right, c.right);
    const gapEnd = Math.max(p.left, c.left);
    const mid = (gapStart + gapEnd) / 2 - w.left;
    handle.style.left = (mid - handle.offsetWidth / 2) + 'px';
    handle.style.top = (Math.min(p.top, c.top) - w.top) + 'px';
    handle.style.height = Math.max(p.height, c.height) + 'px';
  }

  function startDrag(e) {
    if (e.button !== 0 || stacked()) return;
    e.preventDefault();
    const p = productsPanel.getBoundingClientRect();
    const c = cartPanel.getBoundingClientRect();
    const total = p.width + c.width;
    const productsOnRight = p.left > c.left;
    const outerEdge = productsOnRight ? p.right : p.left;
    const gap = Math.abs((productsOnRight ? p.left : c.left) - (productsOnRight ? c.right : p.right));
    document.body.classList.add('pos-split-dragging');
    handle.classList.add('dragging');

    function move(ev) {
      const products = (productsOnRight ? outerEdge - ev.clientX : ev.clientX - outerEdge) - gap / 2;
      ratio = clampRatio(products / total);
      applyRatio();
    }
    function up() {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('pos-split-dragging');
      handle.classList.remove('dragging');
      if (ratio != null) store.set(SPLIT_KEY, String(ratio));
      window.dispatchEvent(new Event('resize')); // أي حاجة بتحسب على المقاس (صف الماركات مثلاً)
    }
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  function resetSplit() {
    ratio = null;
    store.del(SPLIT_KEY);
    applyRatio();
    window.dispatchEvent(new Event('resize'));
  }

  function initSplit() {
    wrap = document.querySelector('main.wrap');
    cartPanel = document.getElementById('mainCartPanel');
    productsPanel = wrap && Array.from(wrap.children).find(el => el.classList.contains('panel') && el !== cartPanel);
    if (!wrap || !cartPanel || !productsPanel) return;

    handle = document.createElement('div');
    handle.className = 'pos-split-handle';
    handle.title = 'اسحب لتكبير/تصغير السلة — دبل كليك يرجّع المقاس الأصلي';
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    wrap.appendChild(handle); // position:absolute → مش بياخد عمود في الـgrid
    handle.addEventListener('mousedown', startDrag);
    handle.addEventListener('dblclick', resetSplit);

    // applyRatio مش placeHandle بس: الستايل الـinline بيغلب الـmedia query،
    // فلما الشباك يصغر تحت 1200 لازم نشيله عشان الصفحة ترجع عمود واحد
    window.addEventListener('resize', applyRatio);
    if (window.ResizeObserver) new ResizeObserver(placeHandle).observe(wrap);
    applyRatio();
  }

  // ───────────── 2) صف الماركات ─────────────
  let filters, toggle, observer;
  let expanded = store.get(BRANDS_KEY) === '1';
  let fitting = false;

  function visibleButtons() {
    return Array.from(filters.querySelectorAll('.filter-btn')).filter(b => b !== toggle);
  }

  function fitBrands() {
    if (!filters || fitting) return;
    fitting = true;
    try {
      const btns = visibleButtons();
      btns.forEach(b => b.classList.remove('qf-collapsed'));
      toggle.style.display = 'none';
      const shown = btns.filter(b => b.offsetParent !== null); // النشاط بيخفي ماركات الموبايل
      if (shown.length < 2) return;
      const firstTop = shown[0].offsetTop;
      const overflows = () => shown.some(b => b.offsetParent !== null && b.offsetTop > firstTop + 2)
        || toggle.offsetTop > firstTop + 2;
      if (!shown.some(b => b.offsetTop > firstTop + 2)) return; // كله في سطر واحد

      toggle.style.display = '';
      if (expanded) {
        toggle.textContent = 'أقل ▴';
        return;
      }
      // اخفي من الآخر لحد ما الكل (+ زرار المزيد) يقعد في سطر واحد —
      // «الكل» والماركة المختارة مايتخفوش
      const hideable = shown.filter(b => b.dataset.filter !== 'all' && !b.classList.contains('active')).reverse();
      let hidden = 0;
      toggle.textContent = '+' + hidden + ' المزيد ▾';
      for (const b of hideable) {
        if (!overflows()) break;
        b.classList.add('qf-collapsed');
        hidden++;
        toggle.textContent = '+' + hidden + ' المزيد ▾';
      }
      // الإخفاء بيتم والزرار بعرض أكبر رقم — رجّع اللي يلحق بالترتيب
      const collapsed = shown.filter(b => b.classList.contains('qf-collapsed'));
      for (const b of collapsed) {
        b.classList.remove('qf-collapsed');
        toggle.textContent = '+' + (hidden - 1) + ' المزيد ▾';
        if (overflows()) {
          b.classList.add('qf-collapsed');
          toggle.textContent = '+' + hidden + ' المزيد ▾';
          break;
        }
        hidden--;
      }
    } finally {
      // التغييرات اللي عملناها هنا (الكلاسات والنص) مش لازم ترجّع الـobserver
      // تاني — وإلا بيفضل يعيد نفسه للأبد والصفحة بتعلّق
      if (observer) observer.takeRecords();
      fitting = false;
    }
  }

  function initBrands() {
    filters = document.querySelector('.quick-filters');
    if (!filters) return;
    toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'qf-more-toggle';
    toggle.style.display = 'none';
    filters.appendChild(toggle);

    toggle.addEventListener('click', (e) => {
      e.stopPropagation(); // مايتحسبش فلتر (الـdelegation في pos.html بيدوّر على .filter-btn بس، بس احتياط)
      expanded = !expanded;
      store.set(BRANDS_KEY, expanded ? '1' : '0');
      fitBrands();
    });

    // زرار «أخرى» والماركات المخصصة بتتحقن بعد التحميل، والـactive بيتغير بالضغط —
    // وزرار المزيد لازم يفضل آخر واحد
    observer = new MutationObserver(() => {
      if (fitting) return;
      if (filters.lastElementChild !== toggle) filters.appendChild(toggle);
      fitBrands();
    });
    observer.observe(filters, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });

    // عرض الصف بيتغير مع الشاشة ومع سحب خط السلة — نعيد التظبيط على العرض بس
    // (الارتفاع بيتغير بسببنا لما نفتح/نقفل، ومش لازم يرجّعنا)
    let lastWidth = 0;
    if (window.ResizeObserver) {
      new ResizeObserver(() => {
        const w = filters.clientWidth;
        if (w !== lastWidth) { lastWidth = w; fitBrands(); }
      }).observe(filters);
    }
    window.addEventListener('resize', fitBrands);
    fitBrands();
  }

  function init() {
    initSplit();
    initBrands();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.ElosPosLayout = { fitBrands, resetSplit };
})();

