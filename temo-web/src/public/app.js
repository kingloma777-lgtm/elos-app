// The only script on the site. Kept in a file rather than inline so the
// Content-Security-Policy can stay `script-src 'self'`.
document.addEventListener('click', function (event) {
  var target = event.target.closest('[data-print]');
  if (target) {
    event.preventDefault();
    window.print();
    return;
  }
  var copyBtn = event.target.closest('[data-copy-target]');
  if (copyBtn) {
    event.preventDefault();
    var field = document.getElementById(copyBtn.getAttribute('data-copy-target'));
    if (!field) return;
    var done = function () {
      var card = copyBtn.closest('.licence-key-card');
      var status = card && card.querySelector('.copy-status');
      if (status) status.textContent = 'اتنسخ ✓';
      copyBtn.textContent = 'اتنسخ ✓';
    };
    var fallback = function () {
      field.focus();
      field.select();
      try { document.execCommand('copy'); done(); } catch (e) { /* field stays selected */ }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(field.value).then(done, fallback);
    } else {
      fallback();
    }
    return;
  }
  var toTop = event.target.closest('[data-to-top]');
  if (toTop) {
    event.preventDefault();
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  }
});

// ---------------------------------------------------------------------------
// Panel tables: client-side search / status filter / pagination.
//
// Works on the tables that already exist in both panels — no template has to
// opt in, though a table may tune itself with data attributes:
//   data-table-tools="off"    never enhance this table
//   data-page-size="25"       rows per page (default 10)
//   data-search-placeholder   placeholder for the search box
//
// Rules that keep this honest and safe:
//   * Only `.panel-main .table-wrap > table` is touched (never the landing).
//   * Search/filter/pagination act ONLY on rows already rendered on this
//     page; server-side search & pagination above the table still own the
//     full dataset, and the count line says so ("من الصفوف المعروضة").
//   * Rows are hidden, never removed or reordered, so forms/buttons inside
//     rows (confirm payment, WhatsApp, …) keep working exactly as before.
//   * The server-rendered empty-state row (one cell spanning the table) is
//     left alone; a separate "no match" row appears only while filtering.
//   * Small tables (< 6 data rows) are left untouched — tools would be noise.
//   * With JS off, every row is simply visible as before.
// ---------------------------------------------------------------------------
(function () {
  var tables = document.querySelectorAll('.panel-main .table-wrap > table');
  if (!tables.length) return;

  function normalize(text) {
    return String(text || '')
      .replace(/[ً-ٰٟ]/g, '') // Arabic diacritics
      .replace(/[إأآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[٠-٩]/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'.indexOf(d); })
      .toLowerCase()
      .trim();
  }

  function isEmptyStateRow(row) {
    var cells = row.querySelectorAll('td');
    return cells.length === 1 && cells[0].hasAttribute('colspan');
  }

  tables.forEach(function (table) {
    if (table.getAttribute('data-table-tools') === 'off') return;
    var tbody = table.querySelector('tbody');
    if (!tbody) return;
    var rows = Array.prototype.slice.call(tbody.querySelectorAll(':scope > tr'))
      .filter(function (row) { return !isEmptyStateRow(row); });
    if (rows.length < 6) return;

    var wrap = table.closest('.table-wrap');
    var pageSize = parseInt(table.getAttribute('data-page-size'), 10);
    if (!pageSize || pageSize < 5) pageSize = 10;

    // Status filter options come from the badges already in the table
    // (نشط / موقوف / قيد المراجعة …) — nothing is invented per page.
    var statuses = [];
    rows.forEach(function (row) {
      row.querySelectorAll('.badge').forEach(function (badge) {
        var label = badge.textContent.trim();
        if (label && statuses.indexOf(label) === -1) statuses.push(label);
      });
    });
    if (statuses.length < 2 || statuses.length > 8) statuses = [];

    // --- toolbar -----------------------------------------------------------
    var tools = document.createElement('div');
    tools.className = 'table-tools';

    var search = document.createElement('input');
    search.type = 'search';
    search.className = 'table-search';
    search.placeholder = table.getAttribute('data-search-placeholder') || 'ابحث في الصفوف المعروضة…';
    search.setAttribute('aria-label', 'بحث في الجدول');
    tools.appendChild(search);

    var filter = null;
    if (statuses.length) {
      filter = document.createElement('select');
      filter.className = 'table-filter';
      filter.setAttribute('aria-label', 'فلترة حسب الحالة');
      var all = document.createElement('option');
      all.value = '';
      all.textContent = 'كل الحالات';
      filter.appendChild(all);
      statuses.forEach(function (label) {
        var option = document.createElement('option');
        option.value = label;
        option.textContent = label;
        filter.appendChild(option);
      });
      tools.appendChild(filter);
    }

    var count = document.createElement('span');
    count.className = 'table-count';
    count.setAttribute('aria-live', 'polite');
    tools.appendChild(count);

    wrap.parentNode.insertBefore(tools, wrap);

    // --- pager -------------------------------------------------------------
    var pager = document.createElement('div');
    pager.className = 'table-pager';
    var prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'btn btn-sm btn-ghost';
    prev.textContent = 'السابق';
    var pageInfo = document.createElement('span');
    pageInfo.className = 'table-page-info';
    var next = document.createElement('button');
    next.type = 'button';
    next.className = 'btn btn-sm btn-ghost';
    next.textContent = 'التالي';
    pager.appendChild(prev);
    pager.appendChild(pageInfo);
    pager.appendChild(next);
    wrap.parentNode.insertBefore(pager, wrap.nextSibling);

    // --- "no match" row ------------------------------------------------------
    var colCount = table.querySelectorAll('thead th').length || 1;
    var noMatch = document.createElement('tr');
    noMatch.className = 'table-no-match';
    var noMatchCell = document.createElement('td');
    noMatchCell.colSpan = colCount;
    noMatchCell.innerHTML = '<span class="empty-state"><strong>مفيش صفوف مطابقة</strong>' +
      '<small>جرّب كلمة تانية، أو امسح البحث والفلتر لعرض كل الصفوف.</small></span>';
    noMatch.appendChild(noMatchCell);
    noMatch.hidden = true;
    tbody.appendChild(noMatch);

    var page = 1;

    function matchedRows() {
      var query = normalize(search.value);
      var status = filter ? filter.value : '';
      return rows.filter(function (row) {
        if (status) {
          var badges = Array.prototype.map.call(
            row.querySelectorAll('.badge'),
            function (badge) { return badge.textContent.trim(); }
          );
          if (badges.indexOf(status) === -1) return false;
        }
        if (query && normalize(row.textContent).indexOf(query) === -1) return false;
        return true;
      });
    }

    function render() {
      var matched = matchedRows();
      var pages = Math.max(1, Math.ceil(matched.length / pageSize));
      if (page > pages) page = pages;
      if (page < 1) page = 1;
      var start = (page - 1) * pageSize;
      var visible = matched.slice(start, start + pageSize);

      rows.forEach(function (row) { row.hidden = visible.indexOf(row) === -1; });
      noMatch.hidden = matched.length !== 0;

      count.textContent = 'عرض ' + visible.length + ' من ' + matched.length +
        ' صف مطابق (من ' + rows.length + ' صف معروض في الصفحة)';
      pageInfo.textContent = 'صفحة ' + page + ' من ' + pages;
      prev.disabled = page <= 1;
      next.disabled = page >= pages;
      pager.hidden = pages <= 1;
    }

    search.addEventListener('input', function () { page = 1; render(); });
    if (filter) filter.addEventListener('change', function () { page = 1; render(); });
    prev.addEventListener('click', function () { page -= 1; render(); });
    next.addEventListener('click', function () { page += 1; render(); });

    render();
  });

  // "/" focuses the first table search on the page (unless already typing).
  document.addEventListener('keydown', function (event) {
    if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    var tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    var first = document.querySelector('.table-search');
    if (first) {
      event.preventDefault();
      first.focus();
    }
  });
})();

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
