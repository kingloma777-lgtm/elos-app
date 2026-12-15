/**
 * ELOS — مودال «سجل الصنف»
 * ───────────────────────────────────────────────────────────────
 * من أي صف في أي صفحة مبيعات/مشتريات: افتح تفكيك كامل للصنف ده.
 * امتداد مباشر لنمط «الرقم جه منين» بس على مستوى الصنف الواحد.
 *
 * ⚠️ المكوّن **مابيحسبش أي رقم**. كله بييجي من `item-ledger` server-side،
 * عشان نفس الصنف يطلع بنفس الأرقام في المبيعات والمشتريات والتقارير —
 * ده بالظبط اللي Phase 0 اتعبت في إصلاحه لما كل صفحة كانت بتحسب لوحدها.
 *
 * الاستخدام:
 *   window.openItemLedger({
 *     kind: 'devices',            // devices | accessories | repair_parts
 *     side: 'sales',              // sales | purchases
 *     id: 'Apple|iPhone 13|128GB',// الأجهزة: نوع|موديل|سعة · غيرها: id الصنف
 *     label: 'iPhone 13',         // عنوان للعرض (اختياري)
 *     from: '2026-08-01',         // الافتراضي: فلتر الصفحة الحالي
 *     to:   '2026-08-12'
 *   });
 *
 * الماركب بيتحقن مرة واحدة في <body> — مش في كل صفحة، عشان الصفحات
 * التانية تاخده جاهز من غير ما تنسخ HTML.
 */
(function () {
  'use strict';

  if (window.openItemLedger) return;

  var MODAL_ID = 'itemLedgerModal';
  var ctx = null;

  function esc(v) {
    if (v === null || v === undefined) return '';
    var d = document.createElement('div');
    d.textContent = String(v);
    return d.innerHTML;
  }

  var money = function (n) {
    return window.fmtMoney ? window.fmtMoney(n, { abbrev: false, currency: false })
                           : (Number(n) || 0).toLocaleString('en-US');
  };
  var num = function (n) { return (Number(n) || 0).toLocaleString('en-US'); };

  function fmtDate(raw) {
    if (!raw) return '—';
    var d = new Date(String(raw).replace(' ', 'T'));
    if (!isFinite(d.getTime())) return '—';
    return d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  // ── الماركب (مرة واحدة) ─────────────────────────────────────
  function ensureModal() {
    var el = document.getElementById(MODAL_ID);
    if (el) return el;

    el = document.createElement('div');
    el.id = MODAL_ID;
    el.className = 'modal';
    el.innerHTML =
      '<div class="modal-content" style="max-width:640px;">' +
        '<div class="modal-header">' +
          '<h2 class="modal-title"><i data-lucide="history"></i><span id="ilTitle">سجل الصنف</span></h2>' +
          '<button class="close-btn" id="ilClose" title="إغلاق" aria-label="إغلاق">×</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="il-periods" id="ilPeriods"></div>' +
          '<div id="ilBody"></div>' +
        '</div>' +
        '<div class="modal-actions">' +
          '<button class="btn btn-secondary" id="ilOpenMoves">' +
            '<i data-lucide="external-link"></i><span>فتح في الحركات</span>' +
          '</button>' +
        '</div>' +
      '</div>';

    document.body.appendChild(el);

    el.addEventListener('click', function (e) { if (e.target === el) close(); });
    el.querySelector('#ilClose').addEventListener('click', close);
    el.querySelector('#ilOpenMoves').addEventListener('click', openMovements);

    return el;
  }

  function close() {
    document.getElementById(MODAL_ID)?.classList.remove('show');
  }
  window.closeItemLedger = close;

  // «فتح في الحركات» — الوجهة حسب **سياق السجل**:
  //   side='sales'     → صفحة مبيعات النوع (الصنف اتباع — حركاته هناك)
  //   side='purchases' → صفحة المخزن (الصنف مورّد — مكانه ورصيده هناك)
  // ⚠️ أسماء الـroutes من قايمة الراوتر نفسها — كان مكتوب 'storage-accessories'
  //    وده route مش موجود أصلاً، والشِل ماكانش بيسمع الرسالة من الأساس،
  //    فالزرار كان بيبعت في الفراغ ويقفل المودال وخلاص
  var LEDGER_DESTINATIONS = {
    sales: {
      devices:     { route: 'sales',              file: 'sales' },
      accessories: { route: 'accessory-sales',    file: 'accessory-sales' },
      other:       { route: 'repair-parts-sales', file: 'repair-parts-sales' }
    },
    purchases: {
      devices:     { route: 'inventory',    file: 'inventory' },
      accessories: { route: 'accessories',  file: 'warehouse-accessories' },
      other:       { route: 'repair-parts', file: 'repair-parts' }
    }
  };
  function ledgerDestination() {
    var sideMap = LEDGER_DESTINATIONS[ctx.side === 'sales' ? 'sales' : 'purchases'];
    return sideMap[ctx.kind === 'devices' ? 'devices' : (ctx.kind === 'accessories' ? 'accessories' : 'other')];
  }

  function openMovements() {
    if (!ctx) return;
    var dest = ledgerDestination();
    var q = encodeURIComponent(ctx.label || '');
    try {
      // جوّه الـSPA بنطلب منها التنقل؛ برّاها بنفتح الصفحة عادي
      if (window.parent !== window) {
        window.parent.postMessage({ type: 'elos:navigate', route: dest.route, search: ctx.label || '' }, '*');
      } else {
        window.location.href = './' + dest.file + '.html?search=' + q;
      }
    } catch (e) { /* التنقل مش سبب لكسر المودال */ }
    close();
  }

  // ── فترات سريعة جوه المودال ─────────────────────────────────
  var PERIODS = [
    { key: 'page',  label: 'فلتر الصفحة' },
    { key: 'm3',    label: 'آخر 3 شهور' },
    { key: 'y1',    label: 'آخر سنة' },
    { key: 'all',   label: 'من الأول' }
  ];

  function rangeFor(key) {
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var iso = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
    var today = new Date();
    if (key === 'page') return { from: ctx.pageFrom, to: ctx.pageTo };
    if (key === 'all')  return { from: '1970-01-01', to: iso(today) };
    var d = new Date();
    if (key === 'm3') d.setMonth(d.getMonth() - 3);
    if (key === 'y1') d.setFullYear(d.getFullYear() - 1);
    return { from: iso(d), to: iso(today) };
  }

  function renderPeriods(active) {
    var host = document.getElementById('ilPeriods');
    if (!host) return;
    host.innerHTML = PERIODS.map(function (p) {
      return '<button class="il-period' + (p.key === active ? ' is-active' : '') +
             '" data-period="' + p.key + '">' + esc(p.label) + '</button>';
    }).join('');
    host.querySelectorAll('.il-period').forEach(function (b) {
      b.addEventListener('click', function () { load(b.dataset.period); });
    });
  }

  // ── التحميل والعرض ──────────────────────────────────────────
  async function load(periodKey) {
    var body = document.getElementById('ilBody');
    if (!body) return;
    renderPeriods(periodKey);
    body.innerHTML = '<div class="led-bd-note">جاري التحميل…</div>';

    var r = rangeFor(periodKey);
    var p = new URLSearchParams({
      kind: ctx.kind, side: ctx.side, id: ctx.id, from: r.from || '', to: r.to || ''
    });

    try {
      var res = await fetch('elos-db://item-ledger?' + p.toString());
      var text = await res.text();
      if (!res.ok) {
        // الأخطاء بترجع JSON — نطلّع الرسالة نفسها بدل ما الـJSON الخام يبان للمستخدم
        var msg = text;
        try { msg = JSON.parse(text).error || text; } catch (e) {}
        body.innerHTML = '<div class="led-bd-note">' + esc(msg || 'تعذّر تحميل سجل الصنف') + '</div>';
        return;
      }
      render(JSON.parse(text));
    } catch (e) {
      body.innerHTML = '<div class="led-bd-note">تعذّر الاتصال بالخادم</div>';
    }
  }

  function render(d) {
    var body = document.getElementById('ilBody');
    var title = document.getElementById('ilTitle');
    if (title) title.textContent = 'سجل الصنف — ' + (d.label || ctx.label || '');

    var stat = function (label, value, tone) {
      return '<div class="il-stat' + (tone ? ' il-stat--' + tone : '') + '">' +
               '<span class="il-stat-label">' + esc(label) + '</span>' +
               '<strong class="il-stat-value">' + value + '</strong>' +
             '</div>';
    };

    var isSales = d.side === 'sales';

    var grid =
      '<div class="il-grid">' +
        stat(isSales ? 'قطع مباعة (صافي)' : 'قطع موردة', num(d.qty)) +
        stat(isSales ? 'عدد الفواتير' : 'عدد الفواتير', num(d.invoices)) +
        stat(isSales ? 'عملاء مميزين' : 'موردين مميزين', num(d.clients != null ? d.clients : d.suppliers)) +
        stat(isSales ? 'الإجمالي' : 'إجمالي التكلفة', money(d.revenue != null ? d.revenue : d.cost)) +
        (isSales ? stat('صافي الربح', money(d.profit), d.profit >= 0 ? 'good' : 'bad') : '') +
        stat(isSales ? 'متوسط سعر البيع' : 'متوسط التكلفة', money(d.avg_price != null ? d.avg_price : d.avg_cost)) +
      '</div>';

    var returns = (d.returned_qty > 0)
      ? '<div class="led-bd-note">↩️ مرتجع: <strong>' + num(d.returned_qty) + '</strong> قطعة بقيمة <strong>' +
        money(d.returned_amount) + '</strong> — مخصومة من الأرقام فوق.</div>'
      : '';

    // الآجل المتبقي — جهة المشتريات بس.
    // ⚠️ null ≠ 0: null معناها إن الآجل **مش متتبّع** للنوع ده على مستوى
    // الحركة (قطع الغيار)، و0 معناها متتبّع وفعلاً مفيش آجل. عرض الصفر في
    // الحالتين كان هيقول للمستخدم «مفيش مستحق» وهو مش عارف.
    var due = '';
    if (!isSales) {
      if (d.due_amount == null) {
        due = '<div class="led-bd-note">الآجل المتبقي مش متتبّع لنوع الصنف ده على مستوى الحركة.</div>';
      } else if (d.due_amount > 0) {
        due = '<div class="led-bd-note">💳 الآجل المتبقي للموردين: <strong>' + money(d.due_amount) + '</strong></div>';
      }
    }

    var last = '<div class="led-bd-note">' + (isSales ? 'آخر بيعة' : 'آخر توريد') + ': <strong>' +
               esc(fmtDate(d.last_at)) + '</strong></div>';

    var people = (d.top_clients && d.top_clients.length)
      ? '<table class="led-bd" style="margin-top:12px;">' +
          '<thead><tr><th>' + (isSales ? 'أعلى العملاء' : 'أعلى الموردين') + '</th><th>القيمة</th></tr></thead>' +
          '<tbody>' + d.top_clients.map(function (c) {
            return '<tr><td>' + esc(c.name) + '<span class="led-sub">' + num(c.qty) + ' قطعة</span></td>' +
                   '<td>' + money(c.total) + '</td></tr>';
          }).join('') + '</tbody></table>'
      : '';

    var months = (d.months && d.months.length > 1)
      ? '<table class="led-bd" style="margin-top:12px;">' +
          '<thead><tr><th>الشهر</th><th>' + (isSales ? 'مبيعات' : 'توريد') + '</th></tr></thead>' +
          '<tbody>' + d.months.map(function (m) {
            return '<tr><td>' + esc(m.ym) + '<span class="led-sub">' + num(m.qty) + ' قطعة</span></td>' +
                   '<td>' + money(m.total) + '</td></tr>';
          }).join('') + '</tbody></table>'
      : '';

    body.innerHTML = grid + returns + due + last + people + months;
    if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
  }

  // ── الواجهة العامة ──────────────────────────────────────────
  window.openItemLedger = function (opts) {
    opts = opts || {};
    if (!opts.id) return;

    ctx = {
      kind: opts.kind || 'devices',
      side: opts.side || 'sales',
      id: String(opts.id),
      label: opts.label || '',
      pageFrom: opts.from || '',
      pageTo: opts.to || ''
    };

    var el = ensureModal();
    // تسمية الزرار حسب الوجهة — «المبيعات» أوضح من «الحركات» في سياق البيع
    var openBtn = el.querySelector('#ilOpenMoves span');
    if (openBtn) openBtn.textContent = ctx.side === 'sales' ? 'فتح في المبيعات' : 'فتح في المخزن';
    el.classList.add('show');
    if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
    load(ctx.pageFrom ? 'page' : 'all');
  };

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });
})();

