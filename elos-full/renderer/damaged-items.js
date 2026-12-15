// ═══════════════════════════════════════════════════════════════
// 🗑️ تقرير الهالك / التالف
//   يقرأ من elos-db://damaged-items (سجل موحّد لكل الأنواع)
// ═══════════════════════════════════════════════════════════════

if (!window.fmt) window.fmt = (n, d = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });

const TYPE_LABELS = {
  device: { label: 'جهاز', cls: 'type-device' },
  accessory: { label: 'إكسسوار', cls: 'type-accessory' },
  repair_part: { label: 'قطعة غيار', cls: 'type-part' }
};

// fmtMoney بيكتب "ج.م" حرفيًا وcurrency-relabel بيستبدلها — نفس نمط باقي الصفحات
function money(n) { return window.fmtMoney(n, { abbrev: false }); }
// شرايح المؤشرات لاحقة العملة فيها منفصلة (.kpi-cur) — من غير ده بتتعرض مرتين
function kpiMoney(n) { return window.fmtMoney(n, { currency: false }); }

const esc = (s) => (window.escapeHtml || (v => String(v == null ? '' : v)))(s);

function fmtDate(raw) {
  if (!raw) return '—';
  return new Date(String(raw).replace(' ', 'T'))
    .toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
}

// آخر نتيجة محمّلة — التصدير والطباعة بيشتغلوا عليها بدل ما يضربوا الـAPI تاني
let lastRows = [];
let lastTotals = { loss: 0, qty: 0 };

async function loadDamaged() {
  const tbody = document.getElementById('tbody');
  const tfoot = document.getElementById('tfoot');
  const empty = document.getElementById('emptyState');
  const from = document.getElementById('fromDate').value;
  const to = document.getElementById('toDate').value;
  const type = document.getElementById('typeFilter').value;

  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (type && type !== 'all') params.set('type', type);

  tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;padding:30px;">جارٍ التحميل…</td></tr>';
  tfoot.style.display = 'none';
  empty.style.display = 'none';

  try {
    const res = await fetch('elos-db://damaged-items?' + params.toString());
    if (!res.ok) throw new Error('فشل التحميل');
    const data = await res.json();
    const items = data.items || [];
    const byType = data.by_type || {};

    lastRows = items;
    lastTotals = { loss: data.total_loss || 0, qty: data.total_qty || 0 };

    const setKpi = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = kpiMoney(v); };
    setKpi('cardTotal', data.total_loss || 0);
    setKpi('cardDevice', byType.device || 0);
    setKpi('cardAccessory', byType.accessory || 0);
    setKpi('cardPart', byType.repair_part || 0);

    const resEl = document.getElementById('resCount');
    if (resEl) resEl.textContent = items.length.toLocaleString('ar-EG-u-nu-latn');

    if (!items.length) {
      tbody.innerHTML = '';
      document.getElementById('damagedTable').style.display = 'none';
      empty.style.display = 'flex';
      return;
    }

    document.getElementById('damagedTable').style.display = '';
    tbody.innerHTML = items.map(rowHtml).join('');

    // صف الإجمالي — التقرير كان بيعرض صفوف من غير أي مجموع تحتها
    document.getElementById('footQty').textContent =
      Number(lastTotals.qty || 0).toLocaleString('en-US', { maximumFractionDigits: elosDp() });
    document.getElementById('footLoss').textContent = money(lastTotals.loss);
    tfoot.style.display = '';

    try { window.lucide?.createIcons?.(); } catch (e) { /* الأيقونة مش سبب لكسر التقرير */ }
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:30px;color:var(--danger);">تعذّر تحميل التقرير: ${esc(e.message || '')}</td></tr>`;
  }
}
window.loadDamaged = loadDamaged;

function rowHtml(it) {
  const t = TYPE_LABELS[it.item_type] || { label: it.item_type, cls: '' };
  const qty = it.item_type === 'device' ? '1' : Number(it.qty || 0).toLocaleString('en-US', { maximumFractionDigits: elosDp() });
  const dash = '<span style="color:var(--text-secondary)">—</span>';
  return `<tr>
    <td>${fmtDate(it.created_at)}</td>
    <td><span class="type-badge ${t.cls}">${t.label}</span></td>
    <td><strong>${esc(it.item_name)}</strong></td>
    <td>${it.warehouse_name ? esc(it.warehouse_name) : dash}</td>
    <td class="num">${qty}</td>
    <td class="num">${money(it.unit_cost)}</td>
    <td class="num loss">${money(it.total_loss)}</td>
    <td>${it.reason ? esc(it.reason) : dash}</td>
    <td>${esc(it.created_by || '—')}</td>
  </tr>`;
}

function resetFilters() {
  document.getElementById('fromDate').value = '';
  document.getElementById('toDate').value = '';
  document.getElementById('typeFilter').value = 'all';
  loadDamaged();
}
window.resetFilters = resetFilters;

// ═══════════════════════════════════════
// 🔽 قائمة الأدوات
// ═══════════════════════════════════════
window.closeDmgTools = function () {
  document.getElementById('dmgToolsMenu')?.classList.remove('is-open');
};
window.toggleDmgTools = function (event) {
  event.stopPropagation();
  document.getElementById('dmgToolsMenu')?.classList.toggle('is-open');
};
document.addEventListener('click', () => window.closeDmgTools());
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.closeDmgTools(); });

// ═══════════════════════════════════════
// 📤 تصدير وطباعة — التقرير ماكانش فيه ولا واحدة منهم
// ═══════════════════════════════════════
function periodLabel() {
  const from = document.getElementById('fromDate').value;
  const to = document.getElementById('toDate').value;
  if (from && to) return `من ${from} إلى ${to}`;
  if (from) return `من ${from}`;
  if (to) return `حتى ${to}`;
  return 'كل الفترات';
}

window.exportDamagedToExcel = function () {
  if (!lastRows.length) {
    if (typeof showToast === 'function') showToast('مفيش بيانات للتصدير', 'warning');
    return;
  }
  const head = ['التاريخ', 'النوع', 'الصنف', 'المخزن', 'الكمية', 'تكلفة الوحدة', 'الخسارة', 'السبب', 'المستخدم'];
  const lines = lastRows.map(it => [
    fmtDate(it.created_at),
    (TYPE_LABELS[it.item_type] || {}).label || it.item_type,
    it.item_name || '',
    it.warehouse_name || '',
    it.item_type === 'device' ? 1 : Number(it.qty || 0),
    Number(it.unit_cost || 0),
    Number(it.total_loss || 0),
    it.reason || '',
    it.created_by || ''
  ]);
  lines.push(['الإجمالي', '', '', '', lastTotals.qty, '', lastTotals.loss, '', '']);

  const csv = [head, ...lines]
    .map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');

  // BOM عشان إكسل يقرا العربي صح
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `تقرير-الهالك-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  if (typeof showToast === 'function') showToast('تم التصدير', 'success');
};

window.printDamagedReport = function () {
  if (!lastRows.length) {
    if (typeof showToast === 'function') showToast('مفيش بيانات للطباعة', 'warning');
    return;
  }
  const settings = (() => {
    try { return JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch { return {}; }
  })();
  const company = settings.companyName || ElosBrand.fallback();

  const rows = lastRows.map(it => `
    <tr>
      <td>${fmtDate(it.created_at)}</td>
      <td>${(TYPE_LABELS[it.item_type] || {}).label || esc(it.item_type)}</td>
      <td>${esc(it.item_name)}</td>
      <td>${esc(it.warehouse_name || '—')}</td>
      <td>${it.item_type === 'device' ? 1 : Number(it.qty || 0)}</td>
      <td>${money(it.unit_cost)}</td>
      <td class="loss">${money(it.total_loss)}</td>
      <td>${esc(it.reason || '—')}</td>
    </tr>`).join('');

  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8">
    <title>تقرير الهالك</title>
    <style>
      body { font-family: 'Tajawal', Tahoma, sans-serif; padding: 24px; color: #111; }
      h1 { font-size: 20px; margin: 0 0 4px; }
      .meta { font-size: 12px; color: #555; margin-bottom: 16px; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { border: 1px solid #ddd; padding: 7px 8px; text-align: right; }
      th { background: #f4f4f5; font-weight: 700; }
      .loss { color: #b91c1c; font-weight: 700; }
      tfoot td { background: #f4f4f5; font-weight: 800; }
      .footer { margin-top: 18px; font-size: 11px; color: #777; text-align: center; }
    </style></head><body>
    <h1>${esc(company)} — تقرير الهالك / التالف</h1>
    <div class="meta">${periodLabel()} · عدد السجلات: ${lastRows.length} · طُبع في ${new Date().toLocaleString('ar-EG-u-nu-latn')}</div>
    <table>
      <thead><tr>
        <th>التاريخ</th><th>النوع</th><th>الصنف</th><th>المخزن</th>
        <th>الكمية</th><th>تكلفة الوحدة</th><th>الخسارة</th><th>السبب</th>
      </tr></thead>
      <tbody>${rows}</tbody>
      <tfoot><tr>
        <td colspan="4">الإجمالي</td>
        <td>${Number(lastTotals.qty || 0).toLocaleString('en-US', { maximumFractionDigits: elosDp() })}</td>
        <td></td>
        <td class="loss">${money(lastTotals.loss)}</td>
        <td></td>
      </tr></tfoot>
    </table>
    <div class="footer">ElOs Accounting System © ${new Date().getFullYear()}</div>
    </body></html>`;

  const w = window.open('', '_blank');
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
};

document.addEventListener('DOMContentLoaded', loadDamaged);
// لو الملف اتحمّل بعد DOMContentLoaded (SPA)
if (document.readyState !== 'loading') loadDamaged();

