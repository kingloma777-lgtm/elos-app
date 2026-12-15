// The only script on the site. Kept in a file rather than inline so the
// Content-Security-Policy can stay `script-src 'self'`.
document.addEventListener('click', function (event) {
  var target = event.target.closest('[data-print]');
  if (!target) return;
  event.preventDefault();
  window.print();
});

// ---------------------------------------------------------------------------
// Motion. Two rules decide everything here:
//
//   1. The page is complete without this file. Nothing is hidden by CSS unless
//      this script has already added `js-anim`, so with JS off every section is
//      visible from the first paint.
//   2. Reduced motion wins. If the visitor asked for less movement we return
//      before touching the DOM at all.
//
// Only transform and opacity animate, so nothing triggers layout.
// ---------------------------------------------------------------------------
(function () {
  var root = document.documentElement;
  var targets = document.querySelectorAll('[data-reveal]');
  if (!targets.length) return;
  if (!('IntersectionObserver' in window)) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  root.classList.add('js-anim');

  var observer = new IntersectionObserver(
    function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        observer.unobserve(entry.target);
      });
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
  );

  targets.forEach(function (el) {
    observer.observe(el);
  });

  // Safety net: if the observer never fires for an element (an unusual browser,
  // a zero-height container), reveal everything rather than leave a blank page.
  window.setTimeout(function () {
    targets.forEach(function (el) {
      el.classList.add('in');
    });
  }, 2500);
})();
