'use strict';
/* ===========================================================================
   Temo — landing-only motion. Loaded (deferred, fingerprinted) only by
   views/landing.ejs, after app.js. No library, no inline script: the CSP
   stays `script-src 'self'`.

   Rules, same as landing.css:
     1. The page is complete without this file. Counters start from the
        server-rendered text and end on exactly that text; the sale ticker
        is a labelled illustration ("فاتورة مثال — توضيحي") that reads fine
        frozen on its first row.
     2. `prefers-reduced-motion: reduce` stops every animation here. The
        only things that still run are non-motion state (header shadow,
        one-open FAQ, submit-button busy state).
     3. Only transform/opacity animate, work is rAF-throttled, and loops
        pause when their section is off-screen or the tab is hidden — a
        slow phone does not pay for motion nobody can see.
   =========================================================================== */
(function () {
  var reduced =
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasObserver = 'IntersectionObserver' in window;

  /* ---------- header shadow + gold scroll progress ---------- */
  var head = document.querySelector('.site-head');
  var progress = document.querySelector('.scroll-progress i');
  var ticking = false;

  function onScrollFrame() {
    ticking = false;
    var y = window.scrollY || 0;
    if (head) head.classList.toggle('is-scrolled', y > 8);
    if (progress && !reduced) {
      var max =
        document.documentElement.scrollHeight - window.innerHeight;
      var ratio = max > 0 ? Math.min(1, Math.max(0, y / max)) : 0;
      progress.style.transform = 'scaleX(' + ratio + ')';
    }
  }
  window.addEventListener(
    'scroll',
    function () {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(onScrollFrame);
      }
    },
    { passive: true }
  );
  onScrollFrame();

  /* ---------- scroll reveals ----------
     app.js already observes [data-reveal], but its safety net force-reveals
     everything after 2.5s, so anything below the fold "animates" unseen.
     This observer is the one that matters: it tracks what was genuinely
     seen, and just after app.js's timer fires it re-arms the unseen
     elements (they are off-screen, so nothing visibly flickers) for a real
     reveal when the visitor reaches them. */
  if (!reduced && hasObserver) {
    var targets = document.querySelectorAll('[data-reveal]');
    var seen = new WeakSet();
    var revealObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          seen.add(entry.target);
          entry.target.classList.add('in');
          revealObserver.unobserve(entry.target);
        });
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
    );
    targets.forEach(function (el) {
      revealObserver.observe(el);
    });
    // Reveal animations fill forwards, which would otherwise override the
    // hover transforms on cards/plans forever. Once one finishes, retire
    // the animation and leave the element in its natural final state.
    document.addEventListener('animationend', function (event) {
      if (event.target.matches && event.target.matches('[data-reveal].in')) {
        event.target.classList.add('is-done');
      }
    });
    window.setTimeout(function () {
      targets.forEach(function (el) {
        if (seen.has(el)) return;
        var rect = el.getBoundingClientRect();
        var visible = rect.bottom > 0 && rect.top < window.innerHeight;
        if (visible) {
          seen.add(el);
          el.classList.add('in');
          revealObserver.unobserve(el);
        } else {
          el.classList.remove('in', 'is-done');
        }
      });
    }, 2650);
  }

  /* ---------- animated counters ----------
     The number is whatever the server printed (Arabic-Indic digits and
     suffix included); JS only counts up to it and restores the exact
     original text at the end. Non-numeric facts ("بدون نت") are untouched. */
  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  function toArabicDigits(text) {
    return text.replace(/[0-9]/g, function (d) {
      return AR_DIGITS[Number(d)];
    });
  }
  function countUp(el) {
    var original = el.textContent.trim();
    var match = original.match(
      /^([^\d٠-٩]*)([\d٠-٩]+(?:[.,٫][\d٠-٩]+)?)([\s\S]*)$/
    );
    if (!match) return;
    var arabic = /[٠-٩]/.test(match[2]);
    var numericText = match[2].replace(/[٠-٩]/g, function (d) {
      return String(AR_DIGITS.indexOf(d));
    });
    var target = parseFloat(numericText.replace(/[٫,]/g, '.'));
    if (!isFinite(target) || target === 0) return;
    var decimals = (numericText.split(/[.,٫]/)[1] || '').length;
    var prefix = match[1];
    var suffix = match[3];
    var duration = 1100;
    var start = null;
    function frame(now) {
      if (start === null) start = now;
      var t = Math.min(1, (now - start) / duration);
      var eased = 1 - Math.pow(1 - t, 3);
      if (t >= 1) {
        el.textContent = original;
        return;
      }
      var value = (target * eased).toFixed(decimals);
      el.textContent =
        prefix + (arabic ? toArabicDigits(value) : value) + suffix;
      window.requestAnimationFrame(frame);
    }
    window.requestAnimationFrame(frame);
  }
  if (!reduced && hasObserver) {
    var counters = document.querySelectorAll('[data-count]');
    var countObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          countObserver.unobserve(entry.target);
          countUp(entry.target);
        });
      },
      { threshold: 0.4 }
    );
    counters.forEach(function (el) {
      countObserver.observe(el);
    });
  }

  /* ---------- hero sale ticker (illustrative invoice) ----------
     Cycles the highlighted row + status line. Pauses off-screen and when
     the tab is hidden; reduced motion leaves the first row frozen. */
  var ticker = document.querySelector('[data-ticker]');
  if (ticker && !reduced) {
    var rows = ticker.querySelectorAll('li');
    var dots = ticker.querySelectorAll('.ticker-dots i');
    var status = ticker.querySelector('[data-ticker-status]');
    var statuses = ['اتضافت للفاتورة', 'اتخصمت من المخزون', 'جاهزة للطباعة'];
    var index = 0;
    var timer = null;
    function show(next) {
      index = next % rows.length;
      rows.forEach(function (row, i) {
        row.classList.toggle('is-active', i === index);
      });
      dots.forEach(function (dot, i) {
        dot.classList.toggle('is-active', i === index);
      });
      if (status) {
        status.textContent = statuses[index % statuses.length];
        status.classList.remove('is-swap');
        void status.offsetWidth; // restart the fade
        status.classList.add('is-swap');
      }
    }
    function play() {
      if (timer === null && rows.length > 1) {
        timer = window.setInterval(function () {
          show(index + 1);
        }, 1700);
      }
    }
    function pause() {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    }
    if (hasObserver) {
      new IntersectionObserver(
        function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting && !document.hidden) play();
            else pause();
          });
        },
        { threshold: 0.15 }
      ).observe(ticker);
    } else {
      play();
    }
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pause();
      else if (!hasObserver) play();
      // With an observer, it re-fires on visibility and restarts us.
    });
  }

  /* ---------- hero tilt (fine pointers only) ----------
     A few degrees toward the cursor; CSS transition does the smoothing and
     the float keyframes live on the inner wrapper, so the two transforms
     never fight. Touch devices never see this code path. */
  var tilt = document.querySelector('[data-tilt]');
  if (
    tilt &&
    !reduced &&
    window.matchMedia &&
    window.matchMedia('(hover: hover) and (pointer: fine)').matches
  ) {
    var frame = tilt.closest('.hero-frame') || tilt;
    var tiltTicking = false;
    var lastEvent = null;
    frame.addEventListener('pointermove', function (event) {
      lastEvent = event;
      if (tiltTicking) return;
      tiltTicking = true;
      window.requestAnimationFrame(function () {
        tiltTicking = false;
        var rect = frame.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        var x = (lastEvent.clientX - rect.left) / rect.width - 0.5;
        var y = (lastEvent.clientY - rect.top) / rect.height - 0.5;
        tilt.style.setProperty('--ry', (-x * 5).toFixed(2) + 'deg');
        tilt.style.setProperty('--rx', (y * 4).toFixed(2) + 'deg');
      });
    });
    frame.addEventListener('pointerleave', function () {
      tilt.style.setProperty('--rx', '0deg');
      tilt.style.setProperty('--ry', '0deg');
    });
  }

  /* ---------- micro-interactions (state, not motion) ---------- */
  // FAQ: one answer open at a time.
  var faqItems = document.querySelectorAll('.faq details');
  faqItems.forEach(function (item) {
    item.addEventListener('toggle', function () {
      if (!item.open) return;
      faqItems.forEach(function (other) {
        if (other !== item) other.open = false;
      });
    });
  });

  // Lead form: busy state after a valid submit, so a double-tap on a slow
  // connection cannot send the request twice. Native validation runs
  // before `submit`, so an invalid form never reaches this. `pageshow`
  // restores the button when returning via the back/forward cache.
  var lead = document.querySelector('form.lead');
  if (lead) {
    var submit = lead.querySelector('button[type="submit"]');
    if (submit) {
      var label = submit.textContent;
      lead.addEventListener('submit', function () {
        submit.disabled = true;
        submit.setAttribute('aria-busy', 'true');
        submit.textContent = 'بيتبعت…';
      });
      window.addEventListener('pageshow', function () {
        submit.disabled = false;
        submit.removeAttribute('aria-busy');
        submit.textContent = label;
      });
    }
  }
})();
