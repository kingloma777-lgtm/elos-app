'use strict';
/* توصيل القضبان — طبقة واجهة مملوكة تُحقن من main.js في app.html فقط.
   تنقّل محكوم: «اليوم» + 8 مجالات، كل شاشة حالية لها بيت واحد، وصفحات
   كيانات جامعة (عميل/جهاز/فاتورة/تذكرة/مورد) تقرأ من نفس مسارات
   elos-db الحالية عبر قناة storeBridge/IPC. لا حذف ميزة: كل عنصر تنقّل
   هنا يضغط عنصر الشِل الأصلي نفسه (data-route) فيعمل الراوتر والصلاحيات
   وحارس سلة الكاشير كما هي. ملفات البائع والباك إند لا تُلمس. */
(function () {
  /* خريطة المجالات: كل route حالي مرة واحدة بالضبط.
     owned: عناصر واجهتنا (متجر/طلبات) تُفتح من badge.js كما هي. */
  const DOMAINS = [
    { id: 'today', label: 'اليوم', items: [
      { route: 'home', label: 'اليوم' },
    ] },
    { id: 'sales', label: 'البيع', items: [
      { route: 'pos', label: 'الكاشير' },
      { route: 'sales', label: 'فواتير الأجهزة' },
      { route: 'accessory-sales', label: 'فواتير الإكسسوارات' },
      { route: 'repair-parts-sales', label: 'مبيعات قطع الغيار' },
      { route: 'sales-general', label: 'المبيعات العامة' },
      { owned: 'store-requests', label: 'طلبات المتجر' },
      { owned: 'store', label: 'متجر المحل' },
    ] },
    { id: 'inventory', label: 'المخزون', items: [
      { route: 'inventory', label: 'الأجهزة' },
      { route: 'accessories', label: 'الإكسسوارات' },
      { route: 'repair-parts', label: 'قطع الغيار' },
      { route: 'warehouses', label: 'المخازن' },
      { route: 'branch-transfers', label: 'تحويلات الفروع' },
      { route: 'stocktake', label: 'الجرد' },
      { route: 'damaged-items', label: 'الهالك' },
      { route: 'archive', label: 'الأرشيف' },
    ] },
    { id: 'clients', label: 'العملاء والتحصيل', items: [
      { route: 'clients', label: 'العملاء' },
      { route: 'installments', label: 'الأقساط والتحصيل' },
      { route: 'debts', label: 'المديونيات' },
      { route: 'reminders', label: 'التذكيرات' },
      { route: 'blacklist', label: 'الحظر' },
      { route: 'marketing', label: 'حملات واتساب' },
    ] },
    { id: 'purchases', label: 'الشراء والموردون', items: [
      { route: 'suppliers', label: 'الموردون' },
      { route: 'purchases', label: 'مشتريات الأجهزة' },
      { route: 'accessory-purchases', label: 'مشتريات الإكسسوارات' },
      { route: 'repair-parts-purchases', label: 'مشتريات قطع الغيار' },
      { route: 'purchases-general', label: 'المشتريات العامة' },
      { route: 'shortages', label: 'النواقص وطلبات التوريد' },
    ] },
    { id: 'repairs', label: 'الصيانة', items: [
      { route: 'repairs', label: 'تذاكر الصيانة' },
    ] },
    { id: 'money', label: 'المال', items: [
      { route: 'safe', label: 'الخزينة والورديات' },
      { route: 'expenses', label: 'المصروفات' },
      { route: 'transfers', label: 'التحويلات المالية' },
      { route: 'general-accounts', label: 'الحسابات العامة' },
      { route: 'partners', label: 'الشركاء' },
      { route: 'storage-assets', label: 'الأصول الثابتة' },
    ] },
    { id: 'reports', label: 'التقارير', items: [
      { route: 'reports', label: 'التقارير' },
    ] },
    { id: 'admin', label: 'الإدارة', items: [
      { route: 'employees', label: 'الموظفون والحضور' },
      { route: 'users', label: 'المستخدمون والصلاحيات' },
      { route: 'branches', label: 'الفروع والمزامنة' },
      { route: 'settings', label: 'الإعدادات والترخيص' },
      { route: 'help', label: 'دليل المستخدم' },
    ] },
  ];
  /* مسارات مسجّلة بلا عنصر شِل (تُفتح بمعاملات مخزن) — بيتها المخزون. */
  const EXTRA_ROUTES = { 'storage-devices': 'inventory', 'storage-accessories': 'inventory' };

  function routeDomain(route) {
    if (EXTRA_ROUTES[route]) return EXTRA_ROUTES[route];
    for (const d of DOMAINS) {
      if (d.items.some((i) => i.route === route)) return d.id;
    }
    return null;
  }
  function allMappedRoutes() {
    const out = [];
    for (const d of DOMAINS) for (const i of d.items) if (i.route) out.push(i.route);
    return out.concat(Object.keys(EXTRA_ROUTES));
  }

  /* تنقّل حسب الدور: الكاشير يومه بيع وتحصيل ووردية — لا مال شركاء ولا
     تقارير ربح ولا إدارة. هذا إخفاء عرضي فوق صلاحيات الراوتر القائمة،
     لا بديل عنها: الراوتر يظل الحارس الفعلي لكل مسار. */
  const ROLE_DOMAINS = {
    cashier: ['today', 'sales', 'inventory', 'clients', 'repairs'],
    sales: ['today', 'sales', 'inventory', 'clients', 'repairs'],
    inventory: ['today', 'inventory', 'purchases', 'repairs'],
    viewer: ['today', 'reports'],
  };
  const ROLE_HIDDEN_ROUTES = {
    cashier: ['partners', 'general-accounts', 'storage-assets', 'reports'],
    sales: ['partners', 'general-accounts', 'storage-assets', 'reports'],
  };
  function visibleDomains(role) {
    const allowed = ROLE_DOMAINS[role];
    if (!allowed) return DOMAINS.map((d) => d.id);
    return allowed.slice();
  }
  function routeVisibleForRole(route, role) {
    const hidden = ROLE_HIDDEN_ROUTES[role] || [];
    if (hidden.includes(route)) return false;
    const dom = routeDomain(route);
    return !dom || visibleDomains(role).includes(dom);
  }

  /* تطبيع قوائم المسارات: أشكال الرد تختلف (مصفوفة/rows/مفتاح باسم) */
  function asList(data, keys) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    for (const k of keys || ['rows', 'data', 'items', 'results']) {
      if (Array.isArray(data[k])) return data[k];
    }
    return [];
  }
  function pick(obj, names, fallback) {
    for (const n of names) {
      if (obj && obj[n] != null && obj[n] !== '') return obj[n];
    }
    return fallback == null ? '' : fallback;
  }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  function money(v) {
    return num(v).toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' ج.م';
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* بحث شامل: ترتيب بسيط — تطابق البداية قبل الاحتواء، والأقصر أولًا */
  function searchRank(query, text) {
    const q = String(query || '').trim().toLowerCase();
    const t = String(text || '').toLowerCase();
    if (!q || !t) return -1;
    if (t === q) return 0;
    if (t.startsWith(q)) return 1;
    if (t.includes(q)) return 2;
    return -1;
  }
  function searchEntities(query, pools) {
    const out = [];
    for (const pool of pools || []) {
      for (const row of pool.rows || []) {
        const hay = pool.hay(row);
        const rank = searchRank(query, hay);
        if (rank >= 0) out.push({ kind: pool.kind, row, rank, label: pool.label(row), sub: pool.sub ? pool.sub(row) : '' });
      }
    }
    return out.sort((a, b) => a.rank - b.rank || a.label.length - b.label.length).slice(0, 30);
  }

  /* ملخصات الكيانات — دوال نقية على صفوف المسارات الحالية */
  function clientHub(client, sales, plans, tickets) {
    const id = String(pick(client, ['id', 'client_id']));
    const mine = (rows, keys) => (rows || []).filter((r) => String(pick(r, keys)) === id);
    const mySales = mine(sales, ['client_id', 'customer_id']);
    const myPlans = mine(plans, ['client_id', 'customer_id']);
    const myTickets = mine(tickets, ['client_id', 'customer_id']);
    const due = myPlans.reduce((s, p) => s + num(pick(p, ['remaining', 'remaining_amount', 'balance'], 0)), 0);
    return {
      client, sales: mySales, plans: myPlans, tickets: myTickets,
      salesTotal: mySales.reduce((s, r) => s + num(pick(r, ['sell_price', 'total', 'total_amount', 'amount'], 0)), 0),
      installmentsDue: due,
      balance: num(pick(client, ['balance', 'current_balance', 'debt'], 0)),
      blocked: !!(client && (client.blacklisted || client.is_blacklisted || client.blocked)),
    };
  }
  function supplierHub(supplier, purchases) {
    const id = String(pick(supplier, ['id', 'supplier_id']));
    const mine = (purchases || []).filter((r) => String(pick(r, ['supplier_id'])) === id);
    return {
      supplier, purchases: mine,
      purchasesTotal: mine.reduce((s, r) => s + num(pick(r, ['sell_price', 'total', 'total_amount', 'amount'], 0)), 0),
      balance: num(pick(supplier, ['balance', 'current_balance', 'due'], 0)),
    };
  }
  function deviceJourney(device, history, tickets) {
    const imei = String(pick(device, ['imei1', 'imei', 'serial', 'serial_number']));
    const myTickets = (tickets || []).filter((t) =>
      String(pick(t, ['imei_or_serial', 'imei', 'device_imei', 'serial'])) === imei && imei);
    return { device, history: history || [], tickets: myTickets, imei };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      DOMAINS, EXTRA_ROUTES, routeDomain, allMappedRoutes,
      visibleDomains, routeVisibleForRole, asList, pick, num, money, esc,
      searchRank, searchEntities, clientHub, supplierHub, deviceJourney,
    };
    return;
  }

  /* ── الواجهة ─────────────────────────────────────────────────── */
  const CSS = `
#temo-rails{--tr-emerald:#0a2e2a;--tr-emerald2:#0e3d37;--tr-cream:#f6f2ea;
 --tr-champ:#d7a13c;--tr-ink:#17302b;--tr-muted:#5d6f66;--tr-line:#e4ddd0;
 font-family:'Tajawal','Segoe UI',system-ui,sans-serif;direction:rtl;box-sizing:border-box}
#temo-rails *{box-sizing:border-box}
html.temo-rails-on .bottom-dock{display:none!important}
html.temo-rails-on .main-content{margin-top:108px;height:calc(100vh - 152px)!important}
#temo-rails-bar{position:fixed;top:44px;right:0;left:0;z-index:90000;color:var(--tr-cream);
 background:linear-gradient(135deg,var(--tr-emerald),var(--tr-emerald2));
 border-bottom:2px solid var(--tr-champ);box-shadow:0 10px 30px rgba(10,46,42,.35)}
.tr-row1{display:flex;align-items:center;gap:14px;padding:8px 16px 4px}
.tr-logo{font-family:'Noto Kufi Arabic','Tajawal',sans-serif;font-weight:900;font-size:1.25rem}
.tr-logo b{color:var(--tr-champ)}
.tr-search{flex:1;max-width:520px;position:relative}
.tr-search input{width:100%;padding:9px 14px;border-radius:999px;border:1px solid rgba(246,242,234,.35);
 background:rgba(246,242,234,.1);color:var(--tr-cream);font:inherit}
.tr-search input::placeholder{color:rgba(246,242,234,.65)}
.tr-results{position:absolute;top:calc(100% + 6px);right:0;left:0;background:#fff;color:var(--tr-ink);
 border-radius:14px;box-shadow:0 24px 50px rgba(0,0,0,.3);overflow:hidden;max-height:60vh;overflow-y:auto}
.tr-results button{display:flex;justify-content:space-between;gap:10px;width:100%;text-align:right;
 padding:10px 14px;border:0;border-bottom:1px solid var(--tr-line);background:#fff;font:inherit;cursor:pointer}
.tr-results button:hover{background:var(--tr-cream)}
.tr-kind{color:var(--tr-champ);font-weight:800;font-size:.8rem;white-space:nowrap}
.tr-btn{border:1px solid rgba(246,242,234,.4);background:transparent;color:var(--tr-cream);
 padding:8px 16px;border-radius:999px;font:inherit;font-weight:800;cursor:pointer;white-space:nowrap}
.tr-btn:hover{border-color:var(--tr-champ)}
.tr-btn-primary{background:var(--tr-champ);color:var(--tr-emerald);border-color:var(--tr-champ)}
.tr-indicators{display:flex;gap:8px;font-size:.82rem;font-weight:700}
.tr-ind{border:1px solid rgba(246,242,234,.3);border-radius:999px;padding:5px 11px;white-space:nowrap}
.tr-ind b{color:var(--tr-champ)}
.tr-domains{display:flex;gap:4px;padding:2px 12px 0;overflow-x:auto}
.tr-domain{position:relative;border:0;background:transparent;color:rgba(246,242,234,.82);
 font:inherit;font-weight:800;padding:9px 14px;cursor:pointer;border-radius:12px 12px 0 0;white-space:nowrap}
.tr-domain:hover{color:#fff}
.tr-domain.active{background:var(--tr-cream)!important;color:var(--tr-emerald)!important}
.tr-subtabs{display:flex;gap:6px;padding:7px 16px;background:var(--tr-cream);overflow-x:auto;
 border-bottom:1px solid var(--tr-line)}
.tr-subtab{border:1px solid var(--tr-line);background:#fff!important;color:var(--tr-ink)!important;font:inherit;
 font-weight:700;padding:6px 14px;border-radius:999px;cursor:pointer;white-space:nowrap}
.tr-subtab:hover{border-color:var(--tr-champ)}
.tr-subtab.active{background:var(--tr-emerald)!important;color:var(--tr-cream)!important;border-color:var(--tr-emerald)}
.tr-menu{position:fixed;z-index:90001;background:#fff;color:var(--tr-ink);border-radius:14px;
 box-shadow:0 24px 50px rgba(0,0,0,.3);padding:6px;min-width:220px}
.tr-menu button{display:block;width:100%;text-align:right;padding:10px 14px;border:0;background:#fff;
 font:inherit;font-weight:700;cursor:pointer;border-radius:10px}
.tr-menu button:hover{background:var(--tr-cream)}
#temo-rails-hub{position:fixed;inset:44px 0 0;z-index:90002;background:rgba(7,21,18,.55);
 display:flex;align-items:flex-start;justify-content:center;padding:110px 18px 24px}
#temo-rails-hub[hidden]{display:none}
.tr-panel{background:var(--tr-cream);color:var(--tr-ink);width:min(980px,100%);
 max-height:calc(100vh - 140px);overflow-y:auto;border-radius:22px;padding:26px 30px;
 box-shadow:0 30px 70px rgba(0,0,0,.4)}
.tr-panel h2{margin:0 0 4px;font-family:'Noto Kufi Arabic','Tajawal',sans-serif;color:var(--tr-emerald)}
.tr-panel .tr-sub{color:var(--tr-muted);margin:0 0 16px}
.tr-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:0 0 18px}
.tr-card{background:#fff;border:1px solid var(--tr-line);border-radius:16px;padding:14px 16px}
.tr-card span{display:block;color:var(--tr-muted);font-size:.85rem;font-weight:700}
.tr-card b{font-size:1.25rem;color:var(--tr-emerald)}
.tr-sec{margin:18px 0 8px;font-weight:900;color:var(--tr-emerald)}
.tr-table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--tr-line);
 border-radius:14px;overflow:hidden}
.tr-table th,.tr-table td{padding:9px 12px;text-align:right;border-bottom:1px solid var(--tr-line);font-size:.93rem;background:#fff!important;color:var(--tr-ink)!important}
.tr-table th{background:rgba(215,161,60,.14);color:var(--tr-emerald)}
.tr-link{border:0;background:transparent!important;color:#0e6b4f!important;font:inherit;font-weight:800;cursor:pointer;padding:0}
.tr-link:hover{text-decoration:underline}
.tr-actions{display:flex;flex-wrap:wrap;gap:10px;margin:16px 0 4px}
.tr-act{border:0;cursor:pointer;padding:11px 22px;border-radius:13px;font:inherit;font-weight:900;
 background:var(--tr-emerald);color:var(--tr-cream)}
.tr-act-gold{background:var(--tr-champ);color:var(--tr-emerald)}
.tr-act-ghost{background:transparent;color:var(--tr-ink);border:1px solid var(--tr-line)}
.tr-empty{color:var(--tr-muted);padding:12px 4px}
.tr-toast{position:fixed;bottom:22px;inset-inline-start:22px;z-index:90003;background:var(--tr-emerald);
 color:var(--tr-cream);padding:13px 20px;border-radius:14px;font-weight:800;
 box-shadow:0 18px 40px rgba(0,0,0,.35)}
@media (prefers-reduced-motion:reduce){#temo-rails *{transition:none!important;animation:none!important}}
`;

  let role = '';
  let cache = null;
  let activeDomain = 'today';
  let activeRoute = 'home';

  async function api(path, opts) {
    if (!window.storeBridge || !window.storeBridge.api) throw new Error('storeBridge unavailable');
    const res = await window.storeBridge.api(path, {
      sessionId: localStorage.getItem('sessionId'), ...(opts || {}),
    });
    if (!res.ok) { const e = new Error(String(res.status)); e.status = res.status; throw e; }
    return res.data;
  }
  async function apiSafe(path) {
    try { return await api(path); } catch (_e) { return null; }
  }

  function currentUser() {
    try { return JSON.parse(localStorage.getItem('currentUser') || '{}'); } catch (_e) { return {}; }
  }
  function originalItem(item) {
    if (item.owned) return document.querySelector(`[data-owned-route="${item.owned}"]`);
    return document.querySelector(`.nav-item[data-route="${item.route}"]`);
  }
  function itemVisible(item) {
    if (item.route && !routeVisibleForRole(item.route, role)) return false;
    const el = originalItem(item);
    if (!el) return !!item.owned; /* عنصر المتجر يظهر بعد تهيئة badge */
    /* نحترم إخفاء الصلاحيات/النطاق القائم على العنصر الأصلي */
    return el.style.display !== 'none' && !el.hasAttribute('data-scope-hidden');
  }
  function go(item) {
    closeHub(); closeMenu();
    const el = originalItem(item);
    if (el) { el.click(); return; }
    if (item.route && window.router && window.router.navigate) window.router.navigate(item.route);
  }
  function goRoute(route) {
    const item = { route };
    go(item);
  }

  function toast(text) {
    const t = document.createElement('div');
    t.className = 'tr-toast'; t.textContent = text;
    document.getElementById('temo-rails').appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }

  /* ── تحميل بيانات الكيانات (قراءة فقط، نفس المسارات) ── */
  async function loadPools(force) {
    if (cache && !force) return cache;
    const [clients, sales, plans, tickets, suppliers, purchases, inventory, due, alerts, storeCount, safe] =
      await Promise.all([
        apiSafe('clients'), apiSafe('sales?pageSize=500'), apiSafe('installment-plans'),
        apiSafe('repairs'), apiSafe('suppliers'), apiSafe('purchases'),
        apiSafe('inventory'), apiSafe('installment-due?scope=all'),
        apiSafe('dashboard-alerts'), apiSafe('store-requests/count'),
        apiSafe('safe-balance'),
      ]);
    cache = {
      clients: asList(clients, ['clients', 'rows', 'data']),
      sales: asList(sales, ['sales', 'rows', 'data', 'invoices']),
      plans: asList(plans, ['plans', 'rows', 'data']),
      tickets: asList(tickets, ['repairs', 'tickets', 'rows', 'data']),
      suppliers: asList(suppliers, ['suppliers', 'rows', 'data']),
      purchases: asList(purchases, ['purchases', 'rows', 'data', 'invoices']),
      inventory: asList(inventory, ['inventory', 'devices', 'items', 'rows', 'data']),
      due: asList(due, ['rows', 'data']),
      alerts: asList(alerts, ['alerts', 'rows', 'data']),
      storePending: num(storeCount && storeCount.pending),
      safeBalance: safe == null ? null : num(pick(safe, ['balance', 'safe_balance', 'total'], NaN)),
    };
    return cache;
  }

  /* ── صفحات الكيانات ── */
  function hubShell(title, sub, bodyHtml) {
    const hub = document.getElementById('temo-rails-hub');
    hub.innerHTML = `<div class="tr-panel" role="dialog" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2><p class="tr-sub">${esc(sub)}</p>${bodyHtml}
      <div class="tr-actions"><button class="tr-act tr-act-ghost" data-tr-close>إغلاق</button></div></div>`;
    hub.hidden = false;
    hub.querySelector('[data-tr-close]').onclick = closeHub;
    hub.onclick = (e) => { if (e.target === hub) closeHub(); };
    return hub;
  }
  function closeHub() {
    const hub = document.getElementById('temo-rails-hub');
    if (hub) { hub.hidden = true; hub.innerHTML = ''; }
  }
  function cards(pairs) {
    return '<div class="tr-cards">' + pairs.map(([k, v]) =>
      `<div class="tr-card"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('') + '</div>';
  }
  function table(head, rowsHtml) {
    if (!rowsHtml) return '<p class="tr-empty">لا توجد سجلات بعد.</p>';
    return `<table class="tr-table"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }
  function dateOf(r) { return String(pick(r, ['created_at', 'date', 'sale_date', 'due_date'])).slice(0, 10); }

  async function openClient(client) {
    const p = await loadPools();
    const h = clientHub(client, p.sales, p.plans, p.tickets);
    const name = pick(client, ['name', 'client_name'], 'عميل');
    const dueRows = p.due.filter((r) =>
      String(pick(r, ['client_id', 'customer_id'])) === String(pick(client, ['id', 'client_id'])));
    const body = cards([
      ['الرصيد', money(h.balance)],
      ['إجمالي مشترياته', money(h.salesTotal)],
      ['أقساط متبقية', money(h.installmentsDue)],
      ['الحالة', h.blocked ? 'محظور' : 'نشط'],
    ])
      + '<div class="tr-sec">فواتيره</div>' + table(['فاتورة', 'التاريخ', 'الإجمالي'],
        h.sales.slice(0, 15).map((s) => `<tr><td><button class="tr-link" data-tr-invoice="${esc(pick(s, ['id', 'invoice_id']))}">${esc(pick(s, ['invoice_number', 'number', 'id']))}</button></td><td>${esc(dateOf(s))}</td><td>${esc(money(pick(s, ['sell_price', 'total', 'total_amount', 'amount'], 0)))}</td></tr>`).join(''))
      + '<div class="tr-sec">خطط الأقساط</div>' + table(['خطة', 'المتبقي', 'الحالة'],
        h.plans.map((pl) => `<tr><td>${esc(pick(pl, ['id']))}</td><td>${esc(money(pick(pl, ['remaining', 'remaining_amount', 'balance'], 0)))}</td><td>${esc(pick(pl, ['status'], '—'))}</td></tr>`).join(''))
      + '<div class="tr-sec">تذاكر صيانته</div>' + table(['تذكرة', 'الجهاز', 'الحالة'],
        h.tickets.map((t) => `<tr><td><button class="tr-link" data-tr-ticket="${esc(pick(t, ['id']))}">${esc(pick(t, ['ticket_no', 'ticket_number', 'number', 'id']))}</button></td><td>${esc(pick(t, ['device_model', 'device_name', 'device', 'model'], '—'))}</td><td>${esc(pick(t, ['status'], '—'))}</td></tr>`).join(''))
      + `<div class="tr-actions">
          ${dueRows.length ? `<button class="tr-act tr-act-gold" data-tr-collect="${esc(pick(dueRows[0], ['id', 'payment_id', 'installment_id']))}" data-tr-amount="${esc(pick(dueRows[0], ['amount', 'due_amount'], 0))}">تحصيل القسط المستحق (${esc(money(pick(dueRows[0], ['amount', 'due_amount'], 0)))})</button>` : ''}
          <button class="tr-act" data-tr-go="installments">الأقساط والتحصيل</button>
          <button class="tr-act" data-tr-go="pos">بيع جديد له</button>
          <button class="tr-act" data-tr-go="repairs">تذكرة صيانة</button>
        </div>`;
    const hub = hubShell(name, `عميل · ${pick(client, ['phone', 'mobile'], 'بدون هاتف')}`, body);
    wireHub(hub);
  }

  async function openDevice(device) {
    const p = await loadPools();
    const imei = pick(device, ['imei1', 'imei', 'serial', 'serial_number']);
    let history = [];
    if (imei) {
      const res = await apiSafe('device-history/' + encodeURIComponent(imei));
      history = asList(res, ['history', 'rows', 'data', 'events']);
    }
    const h = deviceJourney(device, history, p.tickets);
    const body = cards([
      ['الحالة الآن', pick(device, ['status'], '—')],
      ['المخزن', pick(device, ['warehouse_name', 'warehouse', 'location'], '—')],
      ['سعر البيع', money(pick(device, ['sell_price', 'expected_price', 'selling_price', 'price'], 0))],
      ['الضمان', pick(device, ['warranty', 'warranty_end', 'warranty_months'], '—')],
    ])
      + '<div class="tr-sec">رحلة الجهاز: شراء ← مخزن ← بيع ← ضمان ← صيانة</div>'
      + table(['الحدث', 'التاريخ', 'تفاصيل'],
        h.history.map((e) => `<tr><td>${esc(pick(e, ['event', 'type', 'action', 'status'], '—'))}</td><td>${esc(dateOf(e))}</td><td>${esc(pick(e, ['note', 'details', 'description', 'warehouse_name'], ''))}</td></tr>`).join(''))
      + '<div class="tr-sec">تذاكر صيانته</div>' + table(['تذكرة', 'الحالة', 'التكلفة'],
        h.tickets.map((t) => `<tr><td><button class="tr-link" data-tr-ticket="${esc(pick(t, ['id']))}">${esc(pick(t, ['ticket_no', 'ticket_number', 'number', 'id']))}</button></td><td>${esc(pick(t, ['status'], '—'))}</td><td>${esc(money(pick(t, ['total_cost', 'cost', 'total'], 0)))}</td></tr>`).join(''))
      + `<div class="tr-actions">
          <button class="tr-act" data-tr-go="inventory">المخزون</button>
          <button class="tr-act" data-tr-go="pos">بيع من الكاشير</button>
          <button class="tr-act" data-tr-go="repairs">الصيانة</button>
        </div>`;
    const hub = hubShell(pick(device, ['name', 'model', 'device_name'], 'جهاز'),
      `جهاز · IMEI ${imei || '—'}`, body);
    wireHub(hub);
  }

  async function openInvoice(sale) {
    const p = await loadPools();
    const client = p.clients.find((c) =>
      String(pick(c, ['id', 'client_id'])) === String(pick(sale, ['client_id', 'customer_id'])));
    const body = cards([
      ['الإجمالي', money(pick(sale, ['sell_price', 'total', 'total_amount', 'amount'], 0))],
      ['المدفوع', money(pick(sale, ['paid_now', 'paid', 'paid_amount'], 0))],
      ['المتبقي', money(pick(sale, ['remaining', 'remaining_amount'], 0))],
      ['الحالة', pick(sale, ['status'], '—')],
    ])
      + (client ? `<p>العميل: <button class="tr-link" data-tr-client="${esc(pick(client, ['id', 'client_id']))}">${esc(pick(client, ['name', 'client_name']))}</button></p>` : '')
      + `<div class="tr-actions">
          <button class="tr-act" data-tr-go="sales">كل فواتير الأجهزة</button>
          <button class="tr-act" data-tr-go="pos">الكاشير (مرتجع/استبدال)</button>
          <button class="tr-act" data-tr-go="safe">الخزينة</button>
        </div>`;
    const hub = hubShell('فاتورة ' + pick(sale, ['invoice_number', 'number', 'id']),
      'فاتورة بيع · ' + dateOf(sale), body);
    wireHub(hub);
  }

  async function openTicket(ticket) {
    const p = await loadPools();
    const client = p.clients.find((c) =>
      String(pick(c, ['id', 'client_id'])) === String(pick(ticket, ['client_id', 'customer_id'])));
    const body = cards([
      ['الحالة', pick(ticket, ['status'], '—')],
      ['التكلفة', money(pick(ticket, ['total_cost', 'cost', 'total'], 0))],
      ['المدفوع', money(pick(ticket, ['total_paid', 'paid', 'paid_amount', 'deposit'], 0))],
      ['الجهاز', pick(ticket, ['device_model', 'device_name', 'device', 'model'], '—')],
    ])
      + (client ? `<p>العميل: <button class="tr-link" data-tr-client="${esc(pick(client, ['id', 'client_id']))}">${esc(pick(client, ['name', 'client_name']))}</button></p>` : '')
      + `<p class="tr-sub">${esc(pick(ticket, ['issue_description', 'issue', 'problem', 'description', 'notes'], ''))}</p>`
      + `<div class="tr-actions">
          <button class="tr-act tr-act-gold" data-tr-go="repairs">فتح التذكرة في الصيانة</button>
          <button class="tr-act" data-tr-go="repair-parts">قطع الغيار</button>
          <button class="tr-act" data-tr-go="safe">التحصيل والخزينة</button>
        </div>`;
    const hub = hubShell('تذكرة ' + pick(ticket, ['ticket_no', 'ticket_number', 'number', 'id']),
      'صيانة · ' + dateOf(ticket), body);
    wireHub(hub);
  }

  async function openSupplier(supplier) {
    const p = await loadPools();
    const h = supplierHub(supplier, p.purchases);
    const body = cards([
      ['المستحق له', money(h.balance)],
      ['إجمالي مشترياتنا منه', money(h.purchasesTotal)],
      ['عدد فواتير الشراء', String(h.purchases.length)],
    ])
      + '<div class="tr-sec">مشترياته</div>' + table(['فاتورة شراء', 'التاريخ', 'الإجمالي'],
        h.purchases.slice(0, 15).map((r) => `<tr><td>${esc(pick(r, ['invoice_number', 'number', 'id']))}</td><td>${esc(dateOf(r))}</td><td>${esc(money(pick(r, ['sell_price', 'total', 'total_amount', 'amount'], 0)))}</td></tr>`).join(''))
      + `<div class="tr-actions">
          <button class="tr-act" data-tr-go="suppliers">كل الموردين</button>
          <button class="tr-act" data-tr-go="purchases">المشتريات</button>
          <button class="tr-act" data-tr-go="safe">سداد من الخزينة</button>
        </div>`;
    const hub = hubShell(pick(supplier, ['name', 'supplier_name'], 'مورد'),
      `مورد · ${pick(supplier, ['phone', 'mobile'], 'بدون هاتف')}`, body);
    wireHub(hub);
  }

  function wireHub(hub) {
    hub.querySelectorAll('[data-tr-go]').forEach((b) => {
      b.onclick = () => goRoute(b.getAttribute('data-tr-go'));
    });
    hub.querySelectorAll('[data-tr-client]').forEach((b) => {
      b.onclick = async () => {
        const p = await loadPools();
        const c = p.clients.find((x) => String(pick(x, ['id', 'client_id'])) === b.getAttribute('data-tr-client'));
        if (c) openClient(c);
      };
    });
    hub.querySelectorAll('[data-tr-invoice]').forEach((b) => {
      b.onclick = async () => {
        const p = await loadPools();
        const s = p.sales.find((x) => String(pick(x, ['id', 'invoice_id'])) === b.getAttribute('data-tr-invoice'));
        if (s) openInvoice(s);
      };
    });
    hub.querySelectorAll('[data-tr-ticket]').forEach((b) => {
      b.onclick = async () => {
        const p = await loadPools();
        const t = p.tickets.find((x) => String(pick(x, ['id'])) === b.getAttribute('data-tr-ticket'));
        if (t) openTicket(t);
      };
    });
    const collect = hub.querySelector('[data-tr-collect]');
    if (collect) {
      collect.onclick = async () => {
        const paymentId = collect.getAttribute('data-tr-collect');
        const amount = num(collect.getAttribute('data-tr-amount'));
        if (!window.confirm(`تحصيل ${money(amount)} الآن؟ سيُسجَّل في الخزينة.`)) return;
        collect.disabled = true;
        try {
          /* نفس مسار التحصيل الحالي — الخزنة تنعكس من الباك إند نفسه */
          const data = await api('installment-pay/' + encodeURIComponent(paymentId), {
            method: 'POST',
            body: JSON.stringify({ payment_method: 'cash', amount }),
          });
          if (data && data.ok === false) throw new Error(data.error || 'فشل التحصيل');
          cache = null;
          toast('تم التحصيل وسُجِّل في الخزينة');
          closeHub(); refreshIndicators();
        } catch (e) {
          collect.disabled = false;
          toast('تعذّر التحصيل: ' + (e.message || e));
        }
      };
    }
  }

  /* ── مهام اليوم ── */
  async function openTasks() {
    const p = await loadPools(true);
    const today = new Date().toISOString().slice(0, 10);
    const dueNow = p.due.filter((r) => String(pick(r, ['due_date'])).slice(0, 10) <= today);
    const openTickets = p.tickets.filter((t) =>
      !/done|delivered|closed|مكتمل|تم التسليم/i.test(String(pick(t, ['status'], ''))));
    const body = cards([
      ['أقساط مستحقة', String(dueNow.length)],
      ['طلبات متجر معلّقة', String(p.storePending)],
      ['تذاكر صيانة مفتوحة', String(openTickets.length)],
      ['تنبيهات', String(p.alerts.length)],
    ])
      + '<div class="tr-sec">تحصيل اليوم</div>' + table(['العميل', 'المبلغ', 'الاستحقاق'],
        dueNow.slice(0, 15).map((r) => `<tr><td>${esc(pick(r, ['client_name', 'customer_name', 'name'], '—'))}</td><td>${esc(money(pick(r, ['amount', 'due_amount'], 0)))}</td><td>${esc(String(pick(r, ['due_date'])).slice(0, 10))}</td></tr>`).join(''))
      + `<div class="tr-actions">
          <button class="tr-act tr-act-gold" data-tr-go="installments">بدء التحصيل</button>
          <button class="tr-act" data-tr-owned="store-requests">طلبات المتجر</button>
          <button class="tr-act" data-tr-go="repairs">تذاكر الصيانة</button>
          <button class="tr-act" data-tr-go="reminders">التذكيرات</button>
        </div>`;
    const hub = hubShell('مهام اليوم', 'كل ما يحتاجك الآن في مكان واحد', body);
    wireHub(hub);
    hub.querySelectorAll('[data-tr-owned]').forEach((b) => {
      b.onclick = () => go({ owned: b.getAttribute('data-tr-owned') });
    });
  }

  /* ── الشريط العلوي ── */
  function closeMenu() {
    const m = document.querySelector('#temo-rails .tr-menu');
    if (m) m.remove();
  }
  function openMenu(anchor, items) {
    closeMenu();
    const menu = document.createElement('div');
    menu.className = 'tr-menu';
    menu.innerHTML = items.map((i, ix) =>
      `<button data-ix="${ix}">${esc(i.label)}</button>`).join('');
    document.getElementById('temo-rails').appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    menu.querySelectorAll('button').forEach((b) => {
      b.onclick = () => items[Number(b.getAttribute('data-ix'))].run();
    });
    setTimeout(() => document.addEventListener('click', function off(e) {
      if (!menu.contains(e.target)) { closeMenu(); document.removeEventListener('click', off); }
    }), 0);
  }

  function renderDomains() {
    const wrap = document.querySelector('#temo-rails .tr-domains');
    const sub = document.querySelector('#temo-rails .tr-subtabs');
    const allowed = visibleDomains(role);
    wrap.innerHTML = DOMAINS.filter((d) => allowed.includes(d.id))
      .map((d) => `<button class="tr-domain${d.id === activeDomain ? ' active' : ''}" data-domain="${d.id}">${esc(d.label)}</button>`).join('');
    wrap.querySelectorAll('[data-domain]').forEach((b) => {
      b.onclick = () => {
        activeDomain = b.getAttribute('data-domain');
        const dom = DOMAINS.find((d) => d.id === activeDomain);
        const first = dom.items.find(itemVisible);
        renderDomains();
        if (first) go(first);
      };
    });
    const dom = DOMAINS.find((d) => d.id === activeDomain) || DOMAINS[0];
    const items = dom.items.filter(itemVisible);
    sub.innerHTML = items.map((i) => {
      const key = i.route || ('owned:' + i.owned);
      return `<button class="tr-subtab${key === activeRoute ? ' active' : ''}" data-key="${esc(key)}">${esc(i.label)}</button>`;
    }).join('');
    sub.querySelectorAll('[data-key]').forEach((b) => {
      b.onclick = () => {
        const item = items.find((i) => (i.route || ('owned:' + i.owned)) === b.getAttribute('data-key'));
        if (item) go(item);
      };
    });
  }

  async function refreshIndicators() {
    const box = document.querySelector('#temo-rails .tr-indicators');
    if (!box) return;
    const user = currentUser();
    const branch = pick(user, ['branch_name', 'branch'], '') ||
      localStorage.getItem('branchName') || '';
    const p = await loadPools(true).catch(() => null);
    const parts = [];
    if (branch) parts.push(`<span class="tr-ind">الفرع <b>${esc(branch)}</b></span>`);
    if (p && p.safeBalance != null && Number.isFinite(p.safeBalance) &&
        routeVisibleForRole('safe', role)) {
      parts.push(`<span class="tr-ind">الخزينة <b>${esc(money(p.safeBalance))}</b></span>`);
    }
    if (p && p.storePending > 0) {
      parts.push(`<span class="tr-ind">طلبات متجر <b>${p.storePending}</b></span>`);
    }
    parts.push(`<span class="tr-ind">${esc(pick(user, ['name', 'username'], ''))} · ${esc(role || '')}</span>`);
    box.innerHTML = parts.join('');
  }

  function wireSearch() {
    const input = document.querySelector('#temo-rails .tr-search input');
    const box = document.querySelector('#temo-rails .tr-results');
    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { box.hidden = true; box.innerHTML = ''; return; }
      timer = setTimeout(async () => {
        const p = await loadPools();
        const results = searchEntities(q, [
          { kind: 'عميل', rows: p.clients,
            hay: (r) => `${pick(r, ['name', 'client_name'])} ${pick(r, ['phone', 'mobile'])}`,
            label: (r) => pick(r, ['name', 'client_name']), sub: (r) => pick(r, ['phone', 'mobile']) },
          { kind: 'جهاز', rows: p.inventory,
            hay: (r) => `${pick(r, ['name', 'model'])} ${pick(r, ['imei1', 'imei', 'serial'])}`,
            label: (r) => pick(r, ['name', 'model', 'device_name']), sub: (r) => pick(r, ['imei1', 'imei', 'serial']) },
          { kind: 'فاتورة', rows: p.sales,
            hay: (r) => `${pick(r, ['invoice_number', 'number', 'id'])} ${pick(r, ['client_name', 'customer_name'])}`,
            label: (r) => 'فاتورة ' + pick(r, ['invoice_number', 'number', 'id']),
            sub: (r) => money(pick(r, ['sell_price', 'total', 'total_amount'], 0)) },
          { kind: 'تذكرة', rows: p.tickets,
            hay: (r) => `${pick(r, ['ticket_no', 'ticket_number', 'number', 'id'])} ${pick(r, ['client_name', 'customer_name'])} ${pick(r, ['imei'])}`,
            label: (r) => 'تذكرة ' + pick(r, ['ticket_no', 'ticket_number', 'number', 'id']),
            sub: (r) => pick(r, ['status']) },
          { kind: 'مورد', rows: p.suppliers,
            hay: (r) => `${pick(r, ['name', 'supplier_name'])} ${pick(r, ['phone'])}`,
            label: (r) => pick(r, ['name', 'supplier_name']), sub: (r) => pick(r, ['phone']) },
        ]);
        box.innerHTML = results.length
          ? results.map((r, ix) => `<button data-ix="${ix}"><span>${esc(r.label)} <small>${esc(r.sub)}</small></span><span class="tr-kind">${esc(r.kind)}</span></button>`).join('')
          : '<button disabled>لا نتائج</button>';
        box.hidden = false;
        box.querySelectorAll('button[data-ix]').forEach((b) => {
          b.onclick = () => {
            const r = results[Number(b.getAttribute('data-ix'))];
            box.hidden = true; input.value = '';
            if (r.kind === 'عميل') openClient(r.row);
            else if (r.kind === 'جهاز') openDevice(r.row);
            else if (r.kind === 'فاتورة') openInvoice(r.row);
            else if (r.kind === 'تذكرة') openTicket(r.row);
            else openSupplier(r.row);
          };
        });
      }, 220);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault(); input.focus(); input.select();
      }
      if (e.key === 'Escape') { box.hidden = true; closeHub(); closeMenu(); }
    });
  }

  function syncActive() {
    const current = window.router && window.router.getCurrentRoute
      ? window.router.getCurrentRoute() : null;
    const route = (current && current.path) ||
      String(location.hash || '').replace(/^#/, '').split('?')[0] || 'home';
    if (routeDomain(route)) {
      activeRoute = route;
      activeDomain = routeDomain(route);
      renderDomains();
    }
  }

  async function init() {
    if (document.getElementById('temo-rails')) return;
    role = pick(currentUser(), ['role'], '');
    const me = await apiSafe('current-user-role');
    if (me && me.role) role = me.role;

    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'temo-rails';
    root.innerHTML = `
      <div id="temo-rails-bar">
        <div class="tr-row1">
          <div class="tr-logo">تيمو<b>.</b></div>
          <div class="tr-search">
            <input type="search" placeholder="بحث شامل: عميل، IMEI، فاتورة، تذكرة، مورد… (Ctrl+K)" aria-label="بحث شامل">
            <div class="tr-results" hidden></div>
          </div>
          <button class="tr-btn tr-btn-primary" data-tr-create>+ إنشاء</button>
          <button class="tr-btn" data-tr-tasks>مهام اليوم</button>
          <div class="tr-indicators"></div>
        </div>
        <nav class="tr-domains" aria-label="مجالات النظام"></nav>
        <div class="tr-subtabs"></div>
      </div>
      <div id="temo-rails-hub" hidden></div>`;
    document.body.appendChild(root);
    document.documentElement.classList.add('temo-rails-on');

    root.querySelector('[data-tr-create]').onclick = (e) => {
      openMenu(e.currentTarget, [
        { label: 'بيع جديد (الكاشير)', run: () => goRoute('pos') },
        { label: 'عميل جديد', run: () => goRoute('clients') },
        { label: 'تذكرة صيانة', run: () => goRoute('repairs') },
        { label: 'مصروف', run: () => goRoute('expenses') },
        { label: 'فاتورة شراء', run: () => goRoute('purchases') },
      ].filter((i) => i.label));
    };
    root.querySelector('[data-tr-tasks]').onclick = openTasks;

    renderDomains();
    wireSearch();
    syncActive();
    refreshIndicators();
    /* صلاحيات الشِل تُطبَّق بعد التهيئة — أعد الرسم حتى تحترم الإخفاء */
    setTimeout(renderDomains, 1800);
    setInterval(refreshIndicators, 90000);
    if (window.router && window.router.on) {
      window.router.on('afterNavigate', () => { syncActive(); closeHub(); });
    }
    window.addEventListener('hashchange', syncActive);
    /* عناصر المتجر المملوكة تظهر متأخرة — راقب ظهورها مرة واحدة */
    const mo = new MutationObserver(() => {
      if (document.querySelector('[data-owned-route]')) { renderDomains(); mo.disconnect(); }
    });
    mo.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => mo.disconnect(), 15000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
