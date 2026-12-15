// ═══════════════════════════════════════════════════════════════
// قايمة «⋯» لإجراءات الصف — النسخة المشتركة من نمط sales.js
// ═══════════════════════════════════════════════════════════════
// القائمة بتتنقل لـ<body> وهي مفتوحة عشان تعدّي فخ الـcontaining block:
// غلاف الجدول عنده overflow، فقائمة absolute جوه الصف بتتقص عند حدوده.
// الصفحات اللي بتحمّل الملف ده بتستخدم toggleWhRowMenu/closeWhRowMenus
// بدل ما كل صفحة تنسخ الميكانيزم لنفسها (المبيعات لسه بنسختها المحلية).
(function () {
  let menuHome = null;

  window.closeWhRowMenus = function () {
    document.querySelectorAll('.wh-menu.is-open').forEach(w => w.classList.remove('is-open'));
    document.querySelectorAll('body > .wh-menu-list.wh-menu-floating').forEach(l => {
      l.classList.remove('wh-menu-floating');
      l.removeAttribute('style');
      if (menuHome) menuHome.appendChild(l);
    });
    menuHome = null;
  };

  window.toggleWhRowMenu = function (event) {
    event.stopPropagation();
    const wrap = event.currentTarget.closest('.wh-menu');
    if (!wrap) return;
    const wasOpen = wrap.classList.contains('is-open');
    window.closeWhRowMenus();
    if (wasOpen) return;

    const list = wrap.querySelector('.wh-menu-list');
    if (!list) return;

    const r = event.currentTarget.getBoundingClientRect();
    wrap.classList.add('is-open');

    menuHome = wrap;
    list.classList.add('wh-menu-floating');
    document.body.appendChild(list);

    list.style.position = 'fixed';
    list.style.display = 'block';
    list.style.insetInlineEnd = 'auto';
    list.style.top = '0px';
    list.style.left = '0px';

    // بنقلبها فوق الزرار لو مفيش مكان تحته — ده اللي بيخلّي آخر صف يشتغل
    const lw = list.offsetWidth, lh = list.offsetHeight;
    const top = (window.innerHeight - r.bottom > lh + 12) ? r.bottom + 6 : r.top - lh - 6;
    const left = Math.min(Math.max(8, r.right - lw), window.innerWidth - lw - 8);
    list.style.top = Math.max(8, top) + 'px';
    list.style.left = left + 'px';

    if (window.lucide?.createIcons) window.lucide.createIcons();
  };

  document.addEventListener('click', () => window.closeWhRowMenus());
  window.addEventListener('scroll', () => window.closeWhRowMenus(), true);
})();

