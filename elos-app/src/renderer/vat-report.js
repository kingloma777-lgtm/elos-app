// ═══════════════════════════════════════════════════════════════════
// 🧾 تقرير ضريبة القيمة المضافة — «هدفع كام للضرائب الشهر ده؟»
// ───────────────────────────────────────────────────────────────────
// بيقرأ GET /vat-report?from&to (db.js) — الفواتير الضريبية المسجّلة
// (vat_amount > 0) في الفترة: عددها، الإجمالي الخاضع للضريبة، الضريبة
// المحصّلة، وضريبة المرتجعات اللي اتخصمت. المرتجع الكامل بيخرج من الحساب،
// والمرتجع الجزئي (إكسسوار/قطعة) بينقص بنسبة الكمية المرتجعة — نفس دلالة
// `stats.EXPR` بالظبط عشان الرقم هنا يطابق تقارير الإيراد.
// مكانه: تبويب «الضرائب والزكاة» فوق تقدير ضريبة الدخل.
// ═══════════════════════════════════════════════════════════════════
(function () {
  const $ = (id) => document.getElementById(id);
  const money = (n) => (typeof window.fmtMoney === 'function')
    ? window.fmtMoney(Number(n || 0), { abbrev: false })
    : Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const KIND_LABEL = { device: 'أجهزة', accessory: 'إكسسوارات', repair_part: 'قطع غيار' };

  function monthRange(ym) {
    // ym = 'YYYY-MM' → من أول يوم لآخر يوم في الشهر
    const [y, m] = String(ym || '').split('-').map(Number);
    if (!y || !m) return null;
    const last = new Date(y, m, 0).getDate();
    const mm = String(m).padStart(2, '0');
    return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
  }

  function currentMonth(offset = 0) {
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  window.setVatReportMonth = function (offset) {
    const el = $('vatReportMonth');
    if (el) el.value = currentMonth(offset);
    window.loadVatReport();
  };

  window.loadVatReport = async function () {
    const monthEl = $('vatReportMonth');
    if (!monthEl) return;
    if (!monthEl.value) monthEl.value = currentMonth(0);
    const range = monthRange(monthEl.value);
    if (!range) return;

    const status = $('vatReportStatus');
    const body = $('vatReportBody');
    if (status) { status.style.display = 'block'; status.textContent = 'جاري حساب الضريبة…'; }

    let data;
    try {
      const res = await fetch(`elos-db://vat-report?from=${range.from}&to=${range.to}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      data = await res.json();
    } catch (e) {
      if (status) { status.style.display = 'block'; status.textContent = '❌ ' + (e.message || 'فشل تحميل تقرير الضريبة'); }
      return;
    }
    if (status) status.style.display = 'none';

    const t = data.totals || {};
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    set('vatKpiInvoices', String(t.invoices || 0));
    set('vatKpiTaxable', money(t.taxable));
    set('vatKpiReturned', money(t.vat_returned));
    set('vatKpiDue', money(t.vat));
    set('vatKpiRate', data.rate ? `${data.rate}%` : '—');

    const note = $('vatReportNote');
    if (note) {
      if (!data.enabled && !(t.invoices > 0)) {
        note.style.display = 'block';
        note.innerHTML = 'ضريبة القيمة المضافة <b>مقفولة</b> في الإعدادات ← الفواتير. لما تتفعّل، كل فاتورة بضريبة هتظهر هنا.';
      } else if (!data.enabled) {
        note.style.display = 'block';
        note.innerHTML = 'الضريبة مقفولة حاليًا في الإعدادات — الأرقام دي للفواتير الضريبية اللي اتسجّلت قبل قفلها.';
      } else {
        note.style.display = 'none';
      }
    }

    if (!body) return;
    const kinds = data.by_kind || {};
    const kindRows = ['device', 'accessory', 'repair_part'].map(k => {
      const r = kinds[k] || {};
      return `<tr>
        <td>${KIND_LABEL[k]}</td>
        <td class="num">${Number(r.rows || 0)}</td>
        <td class="num">${money(r.taxable)}</td>
        <td class="num" style="font-weight:800">${money(r.vat)}</td>
        <td class="num" style="color:var(--danger)">${Number(r.vat_returned) > 0 ? '- ' + money(r.vat_returned) : '—'}</td>
      </tr>`;
    }).join('');

    const days = data.by_day || [];
    const dayRows = days.length ? days.map(d => `<tr>
        <td dir="ltr" style="text-align:${document.dir === 'rtl' ? 'right' : 'left'}">${esc(d.day)}</td>
        <td class="num">${Number(d.invoices || 0)}</td>
        <td class="num">${money(d.taxable)}</td>
        <td class="num" style="font-weight:800">${money(d.vat)}</td>
      </tr>`).join('') : '<tr><td colspan="4" style="text-align:center;color:var(--text-secondary);padding:14px">مفيش فواتير ضريبية في الفترة دي</td></tr>';

    const inv = data.invoices || [];
    const invRows = inv.length ? inv.map(r => `<tr class="${r.status === 'returned' ? 'led-row--returned' : ''}">
        <td><span class="led-ref">${esc(r.invoice_number || ('#' + r.id))}</span></td>
        <td dir="ltr">${esc(String(r.created_at || '').slice(0, 16))}</td>
        <td>${KIND_LABEL[r.kind] || esc(r.kind)}</td>
        <td>${esc(r.item || '')}</td>
        <td>${esc(r.customer || 'عميل نقدي')}</td>
        <td class="num">${money(r.taxable)}</td>
        <td class="num" style="font-weight:800">${money(r.vat)}</td>
        <td>${r.status === 'returned' ? '<span class="wh-badge wh-badge--muted">مرتجع</span>' : (Number(r.returned_ratio) > 0 ? '<span class="wh-badge wh-badge--muted">مرتجع جزئي</span>' : '')}</td>
      </tr>`).join('') : '<tr><td colspan="8" style="text-align:center;color:var(--text-secondary);padding:14px">مفيش فواتير ضريبية في الفترة دي</td></tr>';

    body.innerHTML = `
      <div class="summary-box" style="margin-bottom:16px; padding:0; overflow:hidden">
        <div style="padding:10px 16px; font-weight:800; border-bottom:1px solid var(--border)">حسب النوع</div>
        <div class="wh-table-wrap"><table class="wh-table" style="width:100%">
          <thead><tr><th>النوع</th><th class="num">الأصناف</th><th class="num">الخاضع للضريبة</th><th class="num">الضريبة</th><th class="num">ضريبة مرتجعة</th></tr></thead>
          <tbody>${kindRows}</tbody>
        </table></div>
      </div>
      <div class="summary-box" style="margin-bottom:16px; padding:0; overflow:hidden">
        <div style="padding:10px 16px; font-weight:800; border-bottom:1px solid var(--border)">حسب اليوم</div>
        <div class="wh-table-wrap" style="max-height:320px; overflow:auto"><table class="wh-table" style="width:100%">
          <thead><tr><th>اليوم</th><th class="num">فواتير</th><th class="num">الخاضع للضريبة</th><th class="num">الضريبة</th></tr></thead>
          <tbody>${dayRows}</tbody>
        </table></div>
      </div>
      <div class="summary-box" style="padding:0; overflow:hidden">
        <div style="padding:10px 16px; font-weight:800; border-bottom:1px solid var(--border)">الفواتير الضريبية (${inv.length}${inv.length >= 1000 ? '+' : ''})</div>
        <div class="wh-table-wrap" style="max-height:480px; overflow:auto"><table class="wh-table" style="width:100%">
          <thead><tr><th>الفاتورة</th><th>التاريخ</th><th>النوع</th><th>الصنف</th><th>العميل</th><th class="num">الخاضع للضريبة</th><th class="num">الضريبة</th><th></th></tr></thead>
          <tbody>${invRows}</tbody>
        </table></div>
      </div>`;
  };
})();

