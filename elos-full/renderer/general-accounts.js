/**
 * General Accounts Page
 * صفحة الحسابات العامة
 */

// Logger fallback
if (!window.Logger) {
  window.Logger = {
    log: console.log,
    warn: console.warn,
    error: console.error,
    debug: () => {},
    info: console.info
  };
}

let accountsData = null;

// ═══════════════════════════════════════
// 🔗 التنقّل — عبر الشل لما نكون في SPA
// ═══════════════════════════════════════
// `window.location.href` جوه iframe بينقّل **الإطار** لوحده: الصفحة
// بتتحمّل من غير `?spa=1`، والسايدبار بيفضل مأشّر على «الحسابات
// العامة» فالمستخدم يتوه. لو إحنا في SPA بنغيّر hash الشل بدل كده.
function goToPage(route, fallbackHref) {
  if (window.isSpaMode && window.top && window.top !== window) {
    try { window.top.location.hash = '#' + route; return; } catch (e) { /* نكمّل بالبديل */ }
  }
  window.location.href = fallbackHref;
}


// ═══════════════════════════════════════
// 🔄 Load Accounts Summary
// ═══════════════════════════════════════
// ═══════════════════════════════════════
// 📊 الموقف المالي — لينا − علينا (السيرفر بيحسب، هنا عرض وطباعة بس)
// ═══════════════════════════════════════
const posMoney = (v) => Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const posEsc = (v) => (typeof escapeHtml === 'function' ? escapeHtml(String(v ?? '')) : String(v ?? ''));
function renderPosition(pos) {
  const sec = document.getElementById('positionSection');
  if (!sec) return;
  if (!pos) { sec.style.display = 'none'; return; }
  const rows = (arr) => arr.map(r => `
    <div class="pos-row${Number(r.amount) ? '' : ' zero'}">
      <div><div class="pos-label">${posEsc(r.label)}</div>${r.hint ? `<div class="pos-hint">${posEsc(r.hint)}</div>` : ''}</div>
      <div class="pos-amt">${posMoney(r.amount)}</div>
    </div>`).join('');
  document.getElementById('posAssets').innerHTML = rows(pos.assets || []);
  document.getElementById('posLiabs').innerHTML = rows(pos.liabilities || []);
  document.getElementById('posAssetsTotal').textContent = posMoney(pos.total_assets);
  document.getElementById('posLiabsTotal').textContent = posMoney(pos.total_liabilities);
  const net = Number(pos.net) || 0;
  document.getElementById('posNet').className = 'pos-net ' + (net >= 0 ? 'up' : 'down');
  document.getElementById('posNetValue').textContent = (net < 0 ? '−' : '') + posMoney(Math.abs(net));
  document.getElementById('posFormula').textContent =
    `لينا ${posMoney(pos.total_assets)} − علينا ${posMoney(pos.total_liabilities)}` + (net < 0 ? ' — الالتزامات أكبر من الأصول' : '');
  document.getElementById('posChips').innerHTML =
    `<span>📦 المخزون بالتكلفة: <b>${posMoney(pos.inventory_total)}</b></span>` +
    `<span>💵 السيولة (درج + خزنة + محافظ + بنك): <b>${posMoney(pos.liquid_total)}</b></span>`;
  const at = pos.at ? new Date(pos.at) : new Date();
  document.getElementById('positionAt').textContent = '· حتى ' + at.toLocaleString('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
  sec.style.display = '';
  if (window.LucideInit) window.LucideInit.refresh(sec);
}

// ═══════════════════════════════════════
// 📈 الأرباح والخسائر لفترة — من قائمة الدخل الموحّدة (profit-statement =
//    computeProfitStatement في db.js): نفس الرقم في الرئيسية والتقارير بالظبط.
//    السحب الشخصي ومسحوبات الشركاء مش مصروف.
// ═══════════════════════════════════════
let pnlPeriod = 'month';
let lastPnl = null; // للطباعة
function pnlRange(p) {
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  const iso = (x) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
  const today = iso(d);
  if (p === 'last_month') {
    const a = new Date(d.getFullYear(), d.getMonth() - 1, 1), b = new Date(d.getFullYear(), d.getMonth(), 0);
    return { from: iso(a), to: iso(b), label: 'الشهر اللي فات' };
  }
  if (p === 'year') return { from: `${d.getFullYear()}-01-01`, to: today, label: 'السنة دي' };
  if (p === 'all') return { from: '2000-01-01', to: today, label: 'من أول ما بدأت' };
  return { from: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`, to: today, label: 'الشهر ده' };
}
// ═══════════════════════════════════════
// 📉 تغيير أسعار المخزون (db/inventory-revaluation.js) — المستخدم نزّل/زوّد تكلفة
//    أصناف في المخزن فرأس المال اتغيّر. معلوماتي: المخزون في الموقف اتقيّم
//    بالتكلفة الجديدة خلاص، فالبند ده بيشرح الفرق مش بيتجمع على الأصول.
//    بيمشي على نفس فترة «الأرباح والخسائر».
// ═══════════════════════════════════════
let lastReval = null; // للطباعة
const REVAL_TYPE = { device: 'جهاز', accessory: 'إكسسوار', repair_part: 'قطعة غيار' };
async function loadReval(r) {
  const box = document.getElementById('posReval');
  if (!box) return;
  try {
    const res = await fetch(`elos-db://inventory-cost-changes?from=${r.from}&to=${r.to}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    lastReval = { ...d, label: r.label };
    if (!d.n) { box.style.display = 'none'; return; }
    const net = Number(d.net) || 0;
    const sign = (v) => (v < 0 ? '−' : v > 0 ? '+' : '') + posMoney(Math.abs(v));
    const rows = (d.items || []).map(it => `
      <div class="pos-row">
        <div><div class="pos-label">${posEsc(it.item_name || REVAL_TYPE[it.item_type] || '')}</div>
          <div class="pos-hint">${REVAL_TYPE[it.item_type] || ''} · ${posMoney(it.old_cost)} ← ${posMoney(it.new_cost)} × ${posMoney(it.qty)} · ${posEsc(it.created_by || '')} · <bdi dir="ltr">${posEsc(String(it.created_at || '').slice(0, 16))}</bdi></div></div>
        <div class="pos-amt ${Number(it.delta) < 0 ? 'neg' : ''}" dir="ltr">${sign(Number(it.delta) || 0)}</div>
      </div>`).join('');
    box.innerHTML = `
      <details>
        <summary class="pos-row" style="cursor:pointer">
          <div><div class="pos-label">📉 تغيير أسعار المخزون — ${posEsc(r.label)}</div>
            <div class="pos-hint">${d.n} تعديل تكلفة · نقص ${posMoney(Math.abs(d.decrease))} · زيادة ${posMoney(d.increase)} — رأس المال ${net < 0 ? 'قلّ' : 'زاد'} بالفرق ده (مش داخل في «لينا» ولا في الأرباح)</div></div>
          <div class="pos-amt ${net < 0 ? 'neg' : ''}" dir="ltr">${sign(net)}</div>
        </summary>
        ${rows}
      </details>`;
    box.style.display = '';
  } catch (e) {
    lastReval = null;
    box.style.display = 'none';
  }
}

async function loadPnl(p) {
  if (p) pnlPeriod = p;
  document.querySelectorAll('#pnlPeriods button').forEach(b => b.classList.toggle('on', b.dataset.p === pnlPeriod));
  const lines = document.getElementById('pnlLines'), box = document.getElementById('pnlResult');
  if (!lines || !box) return;
  const r = pnlRange(pnlPeriod);
  loadReval(r);
  try {
    const res = await fetch(`elos-db://profit-statement?from=${r.from}&to=${r.to}`);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const ps = await res.json();
    const c = ps.categories || {};
    const p = (k) => Number(c[k] && c[k].profit) || 0;
    const t = { gross_profit: ps.gross_profit, operating_expenses: ps.operating_expenses, profit: ps.net_profit,
                revenue: ps.total_revenue, margin: ps.margin };
    const rows = [
      ['ربح الأجهزة', p('devices')],
      ['ربح الإكسسوار', p('accessories')],
      ['ربح قطع الغيار', p('repair_parts')],
      ['ربح الصيانة', p('repairs')],
      ['عمولات التحويلات', p('transfers')],
      ['إيرادات خارجية', p('other_revenue')],
      ['أرباح يدوية («ربح صافي»)', p('manual_profit')],
    ];
    const scrapped = Number(ps.damaged && ps.damaged.scrapped_devices) || 0;
    const stockLoss = Number(ps.damaged && ps.damaged.stock_items) || 0;
    const row = (label, v, cls) => `<div class="pos-row${Number(v) ? '' : ' zero'}"><div class="pos-label">${label}</div><div class="pos-amt ${cls || ''}">${posMoney(v)}</div></div>`;
    lines.innerHTML = rows.map(([l, v]) => row(l, v || 0)).join('')
      + `<div class="pos-row" style="border-top:1px solid var(--border)"><div class="pos-label">= مجمل الربح</div><div class="pos-amt">${posMoney(t.gross_profit)}</div></div>`
      + `<div class="pos-row"><div><div class="pos-label">− المصروفات التشغيلية</div><div class="pos-hint">إيجار، كهرباء، رواتب… (من غير السحب الشخصي ومسحوبات الشركاء)</div></div><div class="pos-amt neg">${posMoney(t.operating_expenses)}</div></div>`
      + (scrapped ? `<div class="pos-row"><div class="pos-label">− أجهزة تالفة</div><div class="pos-amt neg">${posMoney(scrapped)}</div></div>` : '')
      + (stockLoss ? `<div class="pos-row"><div class="pos-label">− إكسسوار وقطع غيار تالفة</div><div class="pos-amt neg">${posMoney(stockLoss)}</div></div>` : '');
    const net = Number(t.profit) || 0;
    lastPnl = { net, label: r.label, from: r.from, to: r.to, gross: Number(t.gross_profit) || 0, expenses: (Number(t.operating_expenses) || 0) + scrapped + stockLoss };
    box.className = 'pnl-result ' + (net >= 0 ? 'win' : 'loss');
    box.innerHTML = `<div class="verdict">${net >= 0 ? '✅ كسبت' : '🔻 خسرت'}</div>
      <div class="big">${posMoney(Math.abs(net))}</div>
      <div class="sub">${r.label} (${r.from === '2000-01-01' ? 'لحد' : 'من <bdi dir="ltr">' + r.from + '</bdi> لـ'} <bdi dir="ltr">${r.to}</bdi>)</div>
      ${Number(t.revenue) > 0 ? `<div class="sub">من مبيعات ${posMoney(t.revenue)} — هامش ${(Number(t.margin) || 0).toFixed(1)}%</div>` : ''}`;
  } catch (e) {
    lines.innerHTML = '<div class="pos-row"><div class="pos-label">تعذّر حساب الأرباح</div></div>';
    box.innerHTML = '';
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('#pnlPeriods button');
  if (b) loadPnl(b.dataset.p);
});

window.printPosition = function () {
  const pos = accountsData && accountsData.position;
  if (!pos) return;
  let shop = '';
  try { shop = (JSON.parse(localStorage.getItem('appSettings') || '{}').companyName) || ''; } catch (_) {}
  const tr = (r, color) => `<tr><td>${posEsc(r.label)}${r.hint ? `<div class="h">${posEsc(r.hint)}</div>` : ''}</td><td class="n" style="color:${color}">${posMoney(r.amount)}</td></tr>`;
  const net = Number(pos.net) || 0;
  const html = `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>الموقف المالي</title><style>
    body{font-family:Arial,sans-serif;margin:16mm;color:#111;font-size:13px}
    h1{font-size:20px;margin:0}.sub{color:#555;font-size:12px;margin:4px 0 14px}
    table{width:100%;border-collapse:collapse;margin-bottom:12px}
    th{background:#111;color:#fff;text-align:right;padding:7px 10px;font-size:13px}
    td{border-bottom:1px solid #ddd;padding:7px 10px;vertical-align:top}
    td.n{text-align:left;font-weight:700;white-space:nowrap;direction:ltr}
    .h{font-size:10.5px;color:#666;margin-top:2px}.tot td{font-weight:900;border-top:2px solid #111;border-bottom:0}
    .net{border:2px solid ${net >= 0 ? '#047857' : '#b91c1c'};padding:12px 14px;border-radius:8px;display:flex;justify-content:space-between;font-size:18px;font-weight:900}
    .net b{color:${net >= 0 ? '#047857' : '#b91c1c'}}
    </style></head><body>
    <h1>📊 الموقف المالي${shop ? ' — ' + posEsc(shop) : ''}</h1>
    <div class="sub">حتى ${new Date(pos.at || Date.now()).toLocaleString('ar-EG-u-nu-latn')}</div>
    <table><tr><th>لينا (الأصول)</th><th style="text-align:left">المبلغ</th></tr>
      ${(pos.assets || []).filter(r => Number(r.amount)).map(r => tr(r, '#047857')).join('')}
      <tr class="tot"><td>إجمالي لينا</td><td class="n">${posMoney(pos.total_assets)}</td></tr></table>
    <table><tr><th>علينا (الالتزامات)</th><th style="text-align:left">المبلغ</th></tr>
      ${(pos.liabilities || []).filter(r => Number(r.amount)).map(r => tr(r, '#b91c1c')).join('') || '<tr><td colspan="2" style="color:#666">مفيش التزامات</td></tr>'}
      <tr class="tot"><td>إجمالي علينا</td><td class="n">${posMoney(pos.total_liabilities)}</td></tr></table>
    <div class="net"><span>الموقف النهائي (لينا − علينا)</span><b>${net < 0 ? '−' : ''}${posMoney(Math.abs(net))}</b></div>
    ${lastReval && lastReval.n ? `<table style="margin-top:14px"><tr><th>تغيير أسعار المخزون — ${posEsc(lastReval.label)} (معلوماتي، مش داخل في لينا)</th><th style="text-align:left">المبلغ</th></tr>
      <tr><td>نقص من تنزيل التكلفة</td><td class="n" style="color:#b91c1c">${posMoney(Math.abs(lastReval.decrease))}</td></tr>
      <tr><td>زيادة من رفع التكلفة</td><td class="n">${posMoney(lastReval.increase)}</td></tr>
      <tr class="tot"><td>رأس المال ${lastReval.net < 0 ? 'قلّ' : 'زاد'}</td><td class="n" style="color:${lastReval.net < 0 ? '#b91c1c' : '#047857'}">${posMoney(Math.abs(lastReval.net))}</td></tr></table>` : ''}
    ${lastPnl ? `<table style="margin-top:14px"><tr><th>الأرباح والخسائر — ${posEsc(lastPnl.label)} (${lastPnl.from === '2000-01-01' ? '' : lastPnl.from + ' → '}${lastPnl.to})</th><th style="text-align:left">المبلغ</th></tr>
      <tr><td>مجمل الربح</td><td class="n">${posMoney(lastPnl.gross)}</td></tr>
      <tr><td>المصروفات التشغيلية</td><td class="n" style="color:#b91c1c">${posMoney(lastPnl.expenses)}</td></tr>
      <tr class="tot"><td>${lastPnl.net >= 0 ? 'كسبت' : 'خسرت'}</td><td class="n" style="color:${lastPnl.net >= 0 ? '#047857' : '#b91c1c'}">${posMoney(Math.abs(lastPnl.net))}</td></tr></table>` : ''}
    <script>setTimeout(function(){window.print();},300);<\/script></body></html>`;
  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) return;
  w.document.write(html);
  w.document.close();
};

async function loadAccountsSummary() {
  try {
    Logger.log('[GENERAL_ACCOUNTS] Loading summary...');
    
    const response = await fetch('elos-db://general-accounts-summary');
    
    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      throw new Error(errBody.error || `HTTP error! status: ${response.status}`);
    }
    
    const result = await response.json();
    
    if (!result.success) {
      throw new Error(result.error || 'فشل جلب البيانات');
    }
    
    accountsData = result;
    Logger.log('[GENERAL_ACCOUNTS] Data loaded:', result);
    
    // ⚠️ `safeWallets` بترجع **على مستوى الرد**، مش جوه `summary` —
    //    والكارت كان بيقرا `summary.safeWallets?.length` يعني `undefined`
    //    وبيعرض «0 محفظة» على طول. باج كامن اتكشف أثناء الهجرة.
    updateSummaryCards(result.summary, result.safeWallets || []);
    renderPosition(result.position);
    loadPnl();

    // Update tables
    updateClientsTable(result.clients || []);
    updateSuppliersTable(result.suppliers || []);
    updateWalletsGrid(result.safeWallets || []);
    updatePartnersTable(result.partners || []);

    // Update breakdown & aging charts
    if (result.clientsBreakdown) updateClientsBreakdown(result.clientsBreakdown);
    if (result.clientsAging) updateAgingAnalysis(result.clientsAging);
    
    if (window.showNotification) {
      showNotification('تم تحديث البيانات بنجاح', 'success');
    }
    
  } catch (error) {
    Logger.error('[GENERAL_ACCOUNTS] Error loading summary:', error);
    
    // Show error in containers
    document.getElementById('clientsTableContainer').innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">⚠️</div>
        <div class="empty-state-text">حدث خطأ في جلب البيانات</div>
        <div style="margin-top: 12px; font-size: 13px; color: var(--muted);">${error.message}</div>
      </div>
    `;
    
    if (window.showNotification) {
      showNotification('فشل تحميل البيانات: ' + error.message, 'error');
    }
  }
}

// ═══════════════════════════════════════
// 📊 Update Summary Cards
// ═══════════════════════════════════════
function updateSummaryCards(summary, safeWallets) {
  // كل رقم هنا بقى من مصدره الكانوني في السيرفر — والـtitle على كل
  // لابل بيقول المصدر. `fmtMoney` بدل `toLocaleString` المحلي عشان
  // العملة تتبع الإعدادات زي باقي التطبيق.
  const M = (v) => fmtMoney(v, { abbrev: false, currency: false });
  const set = (id, v, good) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = M(v);
    el.className = 'summary-card-value' + (good ? ' positive' : ' negative');
  };

  // العملاء — الكارت بقى **الذمم** (الموجب) عشان يطابق صفحة العملاء
  // بالمليم. الدائن مكانش بيتقال خالص وهو داخل في الجمع القديم، فبقى
  // سطر معلَن تحته.
  set('totalClientsBalance', summary.totalClientsBalance, true);
  const credit = Number(summary.clientsCreditBalance || 0);
  const ch = document.getElementById('clientsCreditHint');
  if (ch) ch.textContent = credit > 0
    ? `دائن ${M(credit)} · الصافي ${M(summary.clientsNetBalance)}`
    : '';
  document.getElementById('clientsCount').textContent =
    `${summary.debtorsCount || 0} مدين من ${summary.clientsCount || 0}`;

  // الموردين — التزام علينا، فالأحمر هنا هو الطبيعي
  set('totalSuppliersBalance', summary.totalSuppliersBalance, false);
  document.getElementById('suppliersCount').textContent = `${summary.suppliersCount || 0} مورد`;

  // الخزينة — المحافظ. الدرج و«الكاش في المحل» تحته عشان القارئ يوصل
  // للرقم التاني من غير ما يسيب الصفحة (نفس تفكيك هرم الخزينة).
  set('totalSafeBalance', summary.totalSafeBalance, Number(summary.totalSafeBalance || 0) >= 0);
  const sh = document.getElementById('safeCashHint');
  if (sh) sh.textContent = `+ درج ${M(summary.drawerBalance)} = الكاش في المحل ${M(summary.cashInShop)}`;

  document.getElementById('safeWalletsCount').textContent = `${(safeWallets || []).length} محفظة`;

  set('totalPartnersBalance', summary.totalPartnersBalance, Number(summary.totalPartnersBalance || 0) >= 0);
  document.getElementById('partnersCount').textContent = `${summary.partnersCount || 0} شريك`;

  const sub = document.getElementById('gaSubtitle');
  if (sub) sub.textContent =
    `${summary.clientsCount || 0} عميل · ${summary.suppliersCount || 0} مورد · ` +
    `${summary.partnersCount || 0} شريك · الكاش في المحل ${M(summary.cashInShop)}`;

  if (window.lucide) lucide.createIcons();
}

// ═══════════════════════════════════════
// 👥 Update Clients Table
// ═══════════════════════════════════════
function updateClientsTable(clients) {
  const container = document.getElementById('clientsTableContainer');
  
  if (!clients || clients.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">👥</div>
        <div class="empty-state-text">لا توجد أرصدة للعملاء</div>
      </div>
    `;
    return;
  }
  
  const tableHTML = `
    <table class="wh-table">
      <thead>
        <tr>
          <th>#</th>
          <th>الاسم</th>
          <th>الهاتف</th>
          <th>الرصيد</th>
        </tr>
      </thead>
      <tbody>
        ${clients.map((client, index) => {
          const balance = Number(client.balance || 0);
          const balanceClass = balance >= 0 ? 'positive' : 'negative';
          const balanceText = fmtMoney(Math.abs(balance), { abbrev: false, currency: false });
          
          return `
            <tr onclick="goToPage('clients', './clients.html?id=${client.id}')">
              <td>${index + 1}</td>
              <td>${escapeHtml(client.name || '-')}</td>
              <td>${escapeHtml(client.phone || '-')}</td>
              <td class="balance-cell ${balanceClass}">${balance >= 0 ? '+' : '-'} ${balanceText} ج.م</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
  
  container.innerHTML = tableHTML;
}

// ═══════════════════════════════════════
// 🚚 Update Suppliers Table
// ═══════════════════════════════════════
function updateSuppliersTable(suppliers) {
  const container = document.getElementById('suppliersTableContainer');
  
  if (!suppliers || suppliers.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🚚</div>
        <div class="empty-state-text">لا توجد أرصدة للموردين</div>
      </div>
    `;
    return;
  }
  
  const tableHTML = `
    <table class="wh-table">
      <thead>
        <tr>
          <th>#</th>
          <th>الاسم</th>
          <th>الهاتف</th>
          <th>الرصيد</th>
        </tr>
      </thead>
      <tbody>
        ${suppliers.map((supplier, index) => {
          const balance = Number(supplier.balance || 0);
          // للموردين: الرصيد الإيجابي يعني أننا مدينون لهم (دين)
          const balanceClass = balance >= 0 ? 'negative' : 'positive';
          const balanceText = fmtMoney(Math.abs(balance), { abbrev: false, currency: false });
          
          return `
            <tr onclick="goToPage('suppliers', './suppliers.html?id=${supplier.id}')">
              <td>${index + 1}</td>
              <td>${escapeHtml(supplier.name || '-')}</td>
              <td>${escapeHtml(supplier.phone || '-')}</td>
              <td class="balance-cell ${balanceClass}">${balance >= 0 ? '-' : '+'} ${balanceText} ج.م</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
  
  container.innerHTML = tableHTML;
}

// ═══════════════════════════════════════
// 🏦 Update Wallets Grid
// ═══════════════════════════════════════
function updateWalletsGrid(wallets) {
  const container = document.getElementById('walletsGrid');
  
  if (!wallets || wallets.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🏦</div>
        <div class="empty-state-text">لا توجد محافظ</div>
      </div>
    `;
    return;
  }
  
  const walletTypeNames = {
    'cash': 'كاش',
    'mobile_wallet': 'محفظة إلكترونية',
    'bank': 'بنك'
  };
  
  const walletsHTML = wallets.map(wallet => {
    const balance = Number(wallet.balance || 0);
    const balanceClass = balance >= 0 ? 'positive' : 'negative';
    const balanceText = fmtMoney(Math.abs(balance), { abbrev: false, currency: false });
    
    return `
      <div class="wallet-card" onclick="window.location.href='./safe.html'">
        <div class="wallet-header">
          <div class="wallet-name">${escapeHtml(wallet.name || '-')}</div>
          <div class="wallet-type">${walletTypeNames[wallet.type] || wallet.type}</div>
        </div>
        <div class="wallet-balance ${balanceClass}">${balance >= 0 ? '+' : '-'} ${balanceText} ج.م</div>
        ${wallet.is_default ? '<div style="margin-top: 8px; font-size: 11px; color: var(--accent);">افتراضية</div>' : ''}
      </div>
    `;
  }).join('');
  
  container.innerHTML = walletsHTML;

  // ═══════════════════════════════════════
  // 📊 Wallets Distribution Chart
  // ═══════════════════════════════════════
  try {
    const positiveWallets = wallets.filter(w => Number(w.balance || 0) > 0);
    if (positiveWallets.length > 0 && typeof Chart !== 'undefined') {
      const walletColorMap = { cash: '#10b981', mobile_wallet: '#8b5cf6', bank: '#3b82f6' };
      const ctx = document.getElementById('walletsDistChart');
      if (ctx) {
        if (window._walletsDistChartInstance) {
          window._walletsDistChartInstance.destroy();
        }
        window._walletsDistChartInstance = new Chart(ctx, {
          type: 'doughnut',
          data: {
            labels: positiveWallets.map(w => w.name || '-'),
            datasets: [{
              data: positiveWallets.map(w => Number(w.balance || 0)),
              backgroundColor: positiveWallets.map(w => walletColorMap[w.type] || '#6b7280'),
              borderColor: '#151921',
              borderWidth: 2
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: true,
            plugins: {
              legend: {
                position: 'bottom',
                labels: { color: '#94a3b8', font: { size: 12 }, padding: 12 }
              },
              tooltip: {
                callbacks: {
                  label: function(context) {
                    const val = context.parsed;
                    return context.label + ': ' + fmtMoney(val, { abbrev: false });
                  }
                }
              }
            }
          }
        });
      }
    }
  } catch(e) { console.error('[GENERAL_ACCOUNTS] Wallets chart error:', e); }
}

// ═══════════════════════════════════════
// 🤝 Update Partners Table
// ═══════════════════════════════════════
function updatePartnersTable(partners) {
  const container = document.getElementById('partnersTableContainer');
  
  if (!partners || partners.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🤝</div>
        <div class="empty-state-text">لا يوجد شركاء نشطين</div>
      </div>
    `;
    return;
  }
  
  const tableHTML = `
    <table class="wh-table">
      <thead>
        <tr>
          <th>#</th>
          <th>الاسم</th>
          <th>الهاتف</th>
          <th>الاستثمار</th>
          <th>السحوبات</th>
          <th>توزيعات معلّقة</th>
          <th>الرصيد</th>
        </tr>
      </thead>
      <tbody>
        ${partners.map((partner, index) => {
          const investment = Number(partner.investment_amount || 0);
          const withdrawals = Number(partner.total_withdrawals || 0);
          // 🔴 كان العمود ده بيجمع `profit_share_devices + profit_share_accessories`
          //    ويعرضهم بـ«ج.م» — **وهما نسبتان مئويتان**، فشريك 30% و20% كان
          //    عموده بيقول «50 ج.م». بقى التوزيعات المعلّقة: رقم فلوس حقيقي
          //    وله معنى في صفحة أرصدة (التزام لسه ما اتدفعش).
          const pending = Number(partner.pending_distributions || 0);
          const balance = Number(partner.balance || 0);
          const balanceClass = balance >= 0 ? 'positive' : 'negative';

          // كان `window.location.href` جوه iframe → بينقّل الإطار لوحده للفورك
          // القديم والسايدبار يفضل مأشّر غلط. نفس باج الـiframe المقفول قبل كده.
          return `
            <tr onclick="goToPage('partners', './app.html#partners')" style="cursor:pointer">
              <td>${index + 1}</td>
              <td>${escapeHtml(partner.name || '-')}</td>
              <td>${escapeHtml(partner.phone || '-')}</td>
              <td>${fmtMoney(investment, { abbrev: false, currency: false })} ج.م</td>
              <td>${fmtMoney(withdrawals, { abbrev: false, currency: false })} ج.م</td>
              <td>${pending > 0 ? fmtMoney(pending, { abbrev: false, currency: false }) + ' ج.م' : '—'}</td>
              <td class="balance-cell ${balanceClass}">${balance >= 0 ? '+' : '-'} ${fmtMoney(Math.abs(balance), { abbrev: false, currency: false })} ج.م</td>
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
  
  container.innerHTML = tableHTML;
}

// ═══════════════════════════════════════
// 🔧 Utility Functions
// ═══════════════════════════════════════
function escapeHtml(text) {
  if (!text) return '-';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function formatDate(dateString) {
  if (!dateString) return '-';
  try {
    const date = new Date(dateString);
    return date.toLocaleDateString('ar-EG-u-nu-latn', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  } catch (e) {
    return dateString;
  }
}

// ═══════════════════════════════════════
// 📊 Update Clients Breakdown
// ═══════════════════════════════════════
function updateClientsBreakdown(breakdown) {
  const section = document.getElementById('breakdownSection');
  const grid = document.getElementById('clientsBreakdownGrid');
  if (!section || !grid) return;

  const sources = [
    { key: 'opening_balance', label: 'رصيد افتتاحي', color: '#8b5cf6' },
    { key: 'device_debts', label: 'أجهزة', color: '#3b82f6' },
    { key: 'accessory_debts', label: 'إكسسوارات', color: '#10b981' },
    { key: 'repair_parts_debts', label: 'قطع غيار', color: '#f59e0b' },
    { key: 'repair_service_debts', label: 'صيانة', color: '#ef4444' },
    { key: 'transfer_debts', label: 'تحويلات', color: '#06b6d4' }
  ];

  // إجمالي الديون **الإجمالية** بالمصدر — الأساس اللي النِسَب عليه
  const gross = sources.reduce((sum, s) => sum + Number(breakdown[s.key] || 0), 0);
  if (gross <= 0) return;

  section.style.display = 'block';

  // ⚠️ التفكيك كان بيعرض الديون بالمصدر بس، **من غير المدفوعات** —
  //    فمجموعه ما كانش بيساوي رصيد العملاء أبدًا (10,415 مقابل 8,915
  //    على داتا الفحص) والقارئ مالوش دليل على الفرق. دلوقتي سطر
  //    تصالُح صريح تحت الكروت: الإجمالي − المدفوعات + المدفوع لهم =
  //    الصافي، وأي فرق غير مفسّر بيتقال بصوت عالي بدل ما يتبلع.
  const payments = Number(breakdown.payments || 0);   // سالبة أصلًا
  const payouts  = Number(breakdown.payouts  || 0);
  const adjustments = Number(breakdown.adjustments || 0); // بإشارتها
  const net      = Number(breakdown._net || 0);
  const unexplained = Number(breakdown._unexplained || 0);
  const recon = document.getElementById('breakdownRecon');
  if (recon) {
    const M = (v) => fmtMoney(v, { abbrev: false, currency: false });
    recon.innerHTML =
      `<span>إجمالي الديون <strong>${M(gross)}</strong></span>` +
      `<span>−  مدفوعات <strong>${M(Math.abs(payments))}</strong></span>` +
      (payouts ? `<span>+  مدفوع للعملاء <strong>${M(payouts)}</strong></span>` : '') +
      // القيود اليدوية وسداد التحويلات الآجلة — بإشارتها (السالب بيقلل الدين)
      (Math.abs(adjustments) > 0.01
        ? `<span>${adjustments < 0 ? '−' : '+'}  قيود يدوية وسداد تحويلات <strong>${M(Math.abs(adjustments))}</strong></span>`
        : '') +
      `<span>=  الصافي <strong>${M(net)}</strong></span>` +
      (Math.abs(unexplained) > 0.01
        ? `<span style="color:var(--danger);font-weight:800;">⚠️ فرق غير مفسّر ${M(unexplained)}</span>`
        : `<span style="color:var(--success);">✓ متصالح</span>`);
  }

  const cardsHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;">
    ${sources.map(s => {
      const val = Number(breakdown[s.key] || 0);
      const pct = gross > 0 ? ((val / gross) * 100).toFixed(1) : 0;
      return `
        <div style="background:var(--bg-tertiary);border:1px solid var(--border);border-radius:10px;padding:10px 12px;border-right:3px solid ${s.color};">
          <div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px;font-weight:600;">${s.label}</div>
          <div style="font-size:17px;font-weight:900;color:var(--text-primary);direction:ltr;text-align:right;">${fmtMoney(val, { abbrev: false, currency: false })}</div>
          <div style="font-size:11px;color:${s.color};margin-top:4px;font-weight:700;">${pct}%</div>
        </div>
      `;
    }).join('')}
  </div>`;
  grid.innerHTML = cardsHTML;

  // Draw chart
  try {
    if (typeof Chart === 'undefined') return;
    const chartData = sources.filter(s => Number(breakdown[s.key] || 0) > 0);
    const ctx = document.getElementById('clientsBreakdownChart');
    if (!ctx) return;
    if (window._breakdownChartInstance) window._breakdownChartInstance.destroy();
    window._breakdownChartInstance = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: chartData.map(s => s.label),
        datasets: [{
          data: chartData.map(s => Number(breakdown[s.key] || 0)),
          backgroundColor: chartData.map(s => s.color),
          borderColor: '#151921',
          borderWidth: 2
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
          legend: {
            position: 'bottom',
            labels: { color: '#94a3b8', font: { size: 12 }, padding: 10 }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                const val = context.parsed;
                const pct = ((val / total) * 100).toFixed(1);
                return context.label + ': ' + fmtMoney(val, { abbrev: false }) + ' (' + pct + '%)';
              }
            }
          }
        }
      }
    });
  } catch(e) { console.error('[GENERAL_ACCOUNTS] Breakdown chart error:', e); }
}

// ═══════════════════════════════════════
// ⏰ Update Aging Analysis
// ═══════════════════════════════════════
function updateAgingAnalysis(aging) {
  const section = document.getElementById('agingSection');
  const grid = document.getElementById('agingGrid');
  if (!section || !grid) return;

  // ⚠️ الدالة دي كانت **ميتة من غير ما حد ياخد باله**: بتقرا المفاتيح
  //    `d30`/`d60`/`d90`/`d90plus` والسيرفر بيرجّع
  //    `current`/`days_30`/`days_60`/`days_90`/`over_90`. النتيجة
  //    `total = 0` دايمًا → `return` بدري → **قسم التقادم ما ظهرش ولا
  //    مرة**. اتكشف وأنا بفحص الهجرة: القسم موجود في الماركب و`display`
  //    فاضل `none` بعد ما الداتا وصلت.
  //
  //    الفترات دلوقتي بأسماء السيرفر وبلابل بتوصف حدودها الحقيقية —
  //    كانت أربعة والسيرفر بيقسّم خمسة، فآخر شريحة (>120) كانت
  //    هتتبلع حتى لو المفاتيح كانت مظبوطة.
  const periods = [
    { key: 'current', label: '≤ 30 يوم',   color: '#10b981' },
    { key: 'days_30', label: '30-60 يوم',  color: '#f59e0b' },
    { key: 'days_60', label: '60-90 يوم',  color: '#f97316' },
    { key: 'days_90', label: '90-120 يوم', color: '#ef4444' },
    { key: 'over_90', label: '> 120 يوم',  color: '#b91c1c' }
  ];

  const total = periods.reduce((sum, p) => sum + Number(aging[p.key] || 0), 0);
  if (total <= 0) return;

  section.style.display = 'block';

  const cardsHTML = `<div style="display:flex;flex-direction:column;gap:12px;">
    ${periods.map(p => {
      const val = Number(aging[p.key] || 0);
      const pct = total > 0 ? ((val / total) * 100) : 0;
      return `
        <div style="background:var(--bg-tertiary);border:1px solid var(--border);border-radius:10px;padding:14px 16px;display:flex;align-items:center;gap:16px;">
          <div style="min-width:90px;font-size:13px;font-weight:700;color:${p.color};">${p.label}</div>
          <div style="flex:1;">
            <div style="background:var(--bg-primary);border-radius:6px;height:8px;overflow:hidden;">
              <div style="background:${p.color};height:100%;width:${pct.toFixed(1)}%;border-radius:6px;transition:width 0.5s ease;"></div>
            </div>
          </div>
          <div style="min-width:120px;text-align:left;font-size:14px;font-weight:800;color:var(--text-primary);direction:ltr;">${fmtMoney(val, { abbrev: false, currency: false })}</div>
          <div style="min-width:50px;font-size:12px;color:var(--text-secondary);font-weight:600;">${pct.toFixed(1)}%</div>
        </div>
      `;
    }).join('')}
  </div>`;
  grid.innerHTML = cardsHTML;

  // Draw chart
  try {
    if (typeof Chart === 'undefined') return;
    const ctx = document.getElementById('agingChart');
    if (!ctx) return;
    if (window._agingChartInstance) window._agingChartInstance.destroy();
    window._agingChartInstance = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: periods.map(p => p.label),
        datasets: [{
          data: periods.map(p => Number(aging[p.key] || 0)),
          backgroundColor: periods.map(p => p.color),
          borderColor: periods.map(p => p.color),
          borderWidth: 1,
          borderRadius: 6
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function(context) {
                return fmtMoney(context.parsed.x, { abbrev: false });
              }
            }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255,255,255,0.05)' },
            ticks: { color: '#94a3b8', font: { size: 11 } }
          },
          y: {
            grid: { display: false },
            ticks: { color: '#94a3b8', font: { size: 12, weight: 'bold' } }
          }
        }
      }
    });
  } catch(e) { console.error('[GENERAL_ACCOUNTS] Aging chart error:', e); }
}

// ═══════════════════════════════════════
// 🚀 Initialize
// ═══════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  Logger.log('[GENERAL_ACCOUNTS] Page loaded, initializing...');
  loadAccountsSummary();
  
  // Auto refresh every 5 minutes
  setInterval(() => {
    Logger.log('[GENERAL_ACCOUNTS] Auto-refreshing...');
    loadAccountsSummary();
  }, 5 * 60 * 1000);
});

