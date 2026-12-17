'use strict';
/* بيانات تجريبية (نوفمبر) — طبقة واجهة مملوكة تُحقن من main.js وقت
   التقديم في first-setup.html وapp.html فقط؛ ملفات البائع لا تُلمس.
   العقد الخلفي: demo/status وdemo/seed وdemo/reset على معالج
   elos-db الداخلي. لا نداء شبكة مباشر هنا (بوابة الشبكة تمنعه خارج
   net/): القناة هي storeBridge/IPC القائمة، وmain يتحقق من قائمة
   المسارات المسموحة وينفّذ نفس المعالج، ويحوّل sessionId إلى رأس
   x-session-id. الجلسة من localStorage كما يستخدمها التطبيق:
   sessionId للجلسة وcurrentUser (JSON فيه role) للمستخدم الحالي. */
(function () {
  const ROUTES = { status: 'demo/status', seed: 'demo/seed', reset: 'demo/reset' };

  const COUNT_LABELS = {
    branches: 'فروع', users: 'مستخدمون', accounts: 'حسابات',
    products: 'منتجات', items: 'أصناف', devices: 'أجهزة',
    accessories: 'إكسسوارات', clients: 'عملاء', customers: 'عملاء',
    suppliers: 'موردون', sales: 'فواتير بيع', invoices: 'فواتير',
    purchases: 'فواتير شراء', installments: 'أقساط', repairs: 'صيانة',
    expenses: 'مصروفات', transfers: 'تحويلات', stocktakes: 'جرد',
    accessory_movements: 'حركات إكسسوارات', purchase_invoices: 'فواتير شراء إكسسوارات',
    repair_tickets: 'تذاكر صيانة', installment_plans: 'خطط أقساط',
    safe_transactions: 'حركات خزنة', employees: 'موظفون', store_requests: 'طلبات متجر',
  };

  function pageKind(pathname) {
    const p = String(pathname || '');
    if (/(^|\/)first-setup\.html$/.test(p)) return 'first-setup';
    if (/(^|\/)app\.html$/.test(p)) return 'app';
    return null;
  }
  function roleLabel(role) {
    return {
      admin: 'مدير النظام', manager: 'مدير', cashier: 'كاشير',
      sales: 'مبيعات', inventory: 'مخزون', viewer: 'مشاهدة',
    }[String(role || '')] || String(role || '—');
  }
  function isAdminUser(user) { return !!(user && user.role === 'admin'); }
  // زر التجربة يظهر فقط لو الزرع مسموح، أو البيانات مزروعة أصلًا
  // (إعادة عرض الحسابات) — لا يظهر فوق بيانات حقيقية قائمة.
  function shouldShowSeed(status) {
    return !!(status && status.ok !== false && (status.canSeed || status.seeded));
  }
  function shouldShowBanner(status) {
    return !!(status && status.ok !== false && status.demoMode);
  }
  function countEntries(counts) {
    if (!counts || typeof counts !== 'object') return [];
    return Object.keys(counts)
      .filter((k) => Number.isFinite(Number(counts[k])))
      .map((k) => ({ key: k, label: COUNT_LABELS[k] || k, value: Number(counts[k]) }));
  }

  /* هوية تيمو، وكل المحدّدات مسبوقة بـ temo-demo حتى لا تتسرب قاعدة
     لأي عنصر من عناصر البائع أو بقية الشاشات. */
  const CSS = `
.temo-demo-card,.temo-demo-banner,.temo-demo-overlay{
  --td-green:#0a2e2a;--td-green-2:#0e3d37;--td-cream:#f6f2ea;
  --td-gold:#d7a13c;--td-ink:#17302b;--td-muted:#5d6f66;
  --td-line:#e4ddd0;--td-danger:#9b2c24;--td-danger-bg:#fdf0ee;
  --td-ok:#176b4d;--td-ok-bg:#eaf5ef;
  font-family:'Tajawal','Segoe UI',system-ui,sans-serif;direction:rtl;
  box-sizing:border-box}
.temo-demo-card *,.temo-demo-banner *,.temo-demo-overlay *{box-sizing:border-box}
.temo-demo-card{
  margin:0 0 22px;padding:18px 20px;border-radius:18px;color:var(--td-cream);
  background:linear-gradient(135deg,var(--td-green),var(--td-green-2));
  border:1px solid rgba(215,161,60,.55);
  box-shadow:0 16px 36px rgba(10,46,42,.25);text-align:right}
.temo-demo-card-title{
  margin:0 0 6px;font-size:1.12rem;font-weight:800;line-height:1.6;
  font-family:'Noto Kufi Arabic','Tajawal','Segoe UI',sans-serif}
.temo-demo-card-text{margin:0 0 14px;font-size:.92rem;line-height:1.9;color:rgba(246,242,234,.86)}
.temo-demo-seed-btn{
  display:inline-flex;align-items:center;gap:10px;border:0;cursor:pointer;
  padding:13px 26px;border-radius:14px;background:var(--td-gold);
  color:var(--td-green);font:inherit;font-size:1.02rem;font-weight:900;
  font-family:'Noto Kufi Arabic','Tajawal','Segoe UI',sans-serif;
  box-shadow:0 10px 24px rgba(215,161,60,.35);transition:transform .14s,box-shadow .14s}
.temo-demo-seed-btn:hover{transform:translateY(-1px);box-shadow:0 14px 30px rgba(215,161,60,.45)}
.temo-demo-seed-btn:focus-visible,.temo-demo-btn:focus-visible,
.temo-demo-reset-btn:focus-visible{outline:3px solid var(--td-gold);outline-offset:2px}
.temo-demo-banner{
  position:fixed;bottom:16px;inset-inline-end:16px;z-index:90000;
  display:flex;align-items:center;gap:12px;max-width:min(92vw,560px);
  padding:10px 14px;border-radius:999px;color:var(--td-cream);
  background:linear-gradient(135deg,var(--td-green),var(--td-green-2));
  border:1px solid rgba(215,161,60,.65);
  box-shadow:0 16px 38px rgba(10,46,42,.35);font-size:.92rem;font-weight:800;
  font-family:'Noto Kufi Arabic','Tajawal','Segoe UI',sans-serif}
.temo-demo-banner-dot{flex:none;width:10px;height:10px;border-radius:50%;
  background:var(--td-gold);box-shadow:0 0 0 4px rgba(215,161,60,.25)}
.temo-demo-banner .temo-demo-reset-btn{
  flex:none;border:1px solid rgba(246,242,234,.45);cursor:pointer;
  padding:7px 14px;border-radius:999px;background:transparent;
  color:var(--td-cream) !important;font:inherit;font-size:.84rem;font-weight:800}
.temo-demo-banner .temo-demo-reset-btn:hover{background:rgba(246,242,234,.14);border-color:var(--td-gold)}
.temo-demo-overlay{
  position:fixed;inset:0;z-index:100000;display:flex;align-items:center;
  justify-content:center;padding:20px;background:rgba(7,21,18,.62);
  backdrop-filter:blur(3px)}
.temo-demo-overlay[hidden]{display:none}
.temo-demo-modal{
  width:min(560px,100%);max-height:calc(100vh - 40px);overflow-y:auto;
  padding:28px;border-radius:22px;background:var(--td-cream);color:var(--td-ink);
  border:1px solid var(--td-line);box-shadow:0 30px 70px rgba(0,0,0,.4);text-align:right}
html[data-theme="dark"] .temo-demo-modal{background:#10241f;color:#f1ead9;border-color:#29463e}
.temo-demo-modal-title{
  margin:0 0 10px;font-size:1.35rem;font-weight:900;line-height:1.6;
  font-family:'Noto Kufi Arabic','Tajawal','Segoe UI',sans-serif;color:var(--td-green)}
html[data-theme="dark"] .temo-demo-modal-title{color:var(--td-cream)}
.temo-demo-modal-text{margin:0 0 12px;font-size:.96rem;line-height:2;color:var(--td-muted)}
html[data-theme="dark"] .temo-demo-modal-text{color:#a7b8ae}
.temo-demo-note{
  margin:0 0 14px;padding:12px 14px;border-radius:14px;line-height:1.9;
  font-size:.9rem;background:rgba(215,161,60,.14);
  border:1px solid rgba(215,161,60,.5)}
.temo-demo-error{
  margin:0 0 14px;padding:12px 14px;border-radius:14px;line-height:1.9;
  font-size:.92rem;font-weight:700;color:var(--td-danger);
  background:var(--td-danger-bg);border:1px solid #ecc3bd}
.temo-demo-success{
  margin:0 0 14px;padding:12px 14px;border-radius:14px;line-height:1.9;
  font-size:.95rem;font-weight:800;color:var(--td-ok);
  background:var(--td-ok-bg);border:1px solid #bfe0cf}
.temo-demo-actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px}
.temo-demo-btn{
  border:0;cursor:pointer;padding:12px 24px;border-radius:13px;font:inherit;
  font-size:.98rem;font-weight:900;
  font-family:'Noto Kufi Arabic','Tajawal','Segoe UI',sans-serif}
.temo-demo-btn-primary{background:var(--td-gold);color:var(--td-green);
  box-shadow:0 10px 24px rgba(215,161,60,.32)}
.temo-demo-btn-danger{background:var(--td-danger);color:#fff}
.temo-demo-btn-ghost{background:transparent;color:inherit;
  border:1px solid var(--td-line)}
.temo-demo-btn[disabled]{opacity:.55;cursor:wait;box-shadow:none}
.temo-demo-progress{display:flex;align-items:center;gap:12px;margin:16px 0 4px;
  font-weight:800;line-height:1.8}
.temo-demo-spinner{flex:none;width:26px;height:26px;border-radius:50%;
  border:3px solid rgba(215,161,60,.3);border-top-color:var(--td-gold);
  animation:temo-demo-spin .8s linear infinite}
@keyframes temo-demo-spin{to{transform:rotate(360deg)}}
.temo-demo-bar{height:8px;margin-top:12px;border-radius:999px;overflow:hidden;
  background:rgba(215,161,60,.22)}
.temo-demo-bar-fill{height:100%;width:40%;border-radius:999px;
  background:var(--td-gold);animation:temo-demo-slide 1.1s ease-in-out infinite alternate}
@keyframes temo-demo-slide{from{margin-inline-start:0}to{margin-inline-start:60%}}
.temo-demo-accounts{width:100%;border-collapse:collapse;margin:6px 0 4px;font-size:.94rem}
.temo-demo-accounts th,.temo-demo-accounts td{
  padding:10px 12px;text-align:right;border-bottom:1px solid var(--td-line)}
.temo-demo-accounts th{font-family:'Noto Kufi Arabic','Tajawal',sans-serif;
  color:var(--td-green);font-size:.86rem}
html[data-theme="dark"] .temo-demo-accounts th{color:var(--td-gold)}
.temo-demo-cred{direction:ltr;text-align:left;font-weight:800;letter-spacing:.02em;
  unicode-bidi:isolate}
.temo-demo-counts{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 2px}
.temo-demo-count{padding:6px 12px;border-radius:999px;font-size:.85rem;font-weight:700;
  background:rgba(10,46,42,.07);border:1px solid var(--td-line)}
html[data-theme="dark"] .temo-demo-count{background:rgba(246,242,234,.08)}
@media (prefers-reduced-motion:reduce){
  .temo-demo-spinner,.temo-demo-bar-fill{animation:none}
  .temo-demo-seed-btn{transition:none}}
`;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      ROUTES, CSS, pageKind, roleLabel, isAdminUser,
      shouldShowSeed, shouldShowBanner, countEntries,
    };
    return;
  }

  // حقن مكرر (نفس الصفحة مرتين) لا يضاعف زرًا ولا بانرًا ولا مودالًا.
  if (window.__temoDemoSeedInjected) return;
  window.__temoDemoSeedInjected = true;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function ensureStyle() {
    if (document.getElementById('temo-demo-seed-style')) return;
    const style = el('style');
    style.id = 'temo-demo-seed-style';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  function sessionId() {
    try {
      return localStorage.getItem('sessionId')
        || sessionStorage.getItem('sessionId') || null;
    } catch (_e) { return null; }
  }
  function currentUser() {
    if (window.currentUser && typeof window.currentUser === 'object') {
      return window.currentUser;
    }
    try { return JSON.parse(localStorage.getItem('currentUser') || 'null'); }
    catch (_e) { return null; }
  }

  async function api(route, opts) {
    const o = opts || {};
    if (!window.storeBridge || !window.storeBridge.api) {
      throw new Error('قناة البيانات الداخلية غير متاحة في هذه الشاشة.');
    }
    const res = await window.storeBridge.api(route, {
      method: o.method || 'GET',
      body: o.body ? JSON.stringify(o.body) : null,
      sessionId: sessionId(),
    });
    const data = (res && res.data) || {};
    if (!res || !res.ok || data.ok === false) {
      const err = new Error(data.error || data.message
        || `تعذّر تنفيذ الطلب (رمز ${(res && res.status) || 'غير معروف'}).`);
      err.status = res && res.status;
      throw err;
    }
    return data;
  }

  /* ── مودال واحد يُعاد بناؤه لكل حالة: تأكيد، تقدّم، نجاح، خطأ ── */
  let overlay = null;
  let modalBusy = false;
  let modalLocked = false; // شاشة النجاح: لا إغلاق قبل قراءة الحسابات
  let lastFocus = null;

  function ensureOverlay() {
    if (overlay) return overlay;
    overlay = el('div', 'temo-demo-overlay');
    overlay.id = 'temo-demo-overlay';
    overlay.hidden = true;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay && !modalBusy && !modalLocked) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && overlay && !overlay.hidden
        && !modalBusy && !modalLocked) closeModal();
    });
    document.body.appendChild(overlay);
    return overlay;
  }
  function openModal(build, focusSelector) {
    ensureStyle();
    const root = ensureOverlay();
    lastFocus = document.activeElement;
    modalBusy = false;
    modalLocked = false;
    root.textContent = '';
    const card = el('div', 'temo-demo-modal');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    build(card);
    root.appendChild(card);
    root.hidden = false;
    const target = focusSelector && card.querySelector(focusSelector);
    if (target) target.focus();
    return card;
  }
  function closeModal() {
    if (overlay) overlay.hidden = true;
    modalBusy = false;
    modalLocked = false;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function modalShell(card, title, texts) {
    card.appendChild(el('h2', 'temo-demo-modal-title', title));
    for (const t of texts || []) card.appendChild(el('p', 'temo-demo-modal-text', t));
    const error = el('div', 'temo-demo-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    card.appendChild(error);
    return error;
  }
  function showError(errorEl, err) {
    errorEl.textContent = (err && err.message) || 'حصل خطأ غير متوقع، حاول مرة أخرى.';
    errorEl.hidden = false;
  }
  function progressBlock(text) {
    const wrap = el('div');
    wrap.hidden = true;
    wrap.setAttribute('aria-live', 'polite');
    const row = el('div', 'temo-demo-progress');
    row.appendChild(el('span', 'temo-demo-spinner'));
    row.appendChild(el('span', null, text));
    const bar = el('div', 'temo-demo-bar');
    bar.appendChild(el('div', 'temo-demo-bar-fill'));
    wrap.appendChild(row);
    wrap.appendChild(bar);
    return wrap;
  }
  function actionButton(label, kind, onClick) {
    const btn = el('button', `temo-demo-btn temo-demo-btn-${kind}`, label);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
  }

  /* ── الإعداد الأول: زر التجربة ثم تأكيد ثم حسابات ثم الدخول ── */
  function renderSeedConfirm(status) {
    openModal((card) => {
      const error = modalShell(card, 'جرّب السيستم ببيانات نوفمبر التجريبية', [
        'هنجهّز لك محلًا تجريبيًا كاملًا ببيانات شهر نوفمبر: منتجات ومخزون '
          + 'وعملاء ومبيعات وأقساط وصيانة وحركات خزنة، عشان تشوف كل شاشة '
          + 'وتقرير شغالين ببيانات حقيقية الشكل قبل ما تبدأ ببيانات محلك.',
        'وهيتعمل معاها حسابات تجريبية جاهزة بأدوارها. بعد التجهيز هنعرض لك '
          + 'اسم كل حساب وكلمة مروره ودوره، وبعدها تروح لشاشة تسجيل الدخول.',
      ]);
      card.appendChild(el('p', 'temo-demo-note', status && status.seeded
        ? 'البيانات التجريبية موجودة أصلًا على الجهاز ده — التأكيد هيعرض '
          + 'لك حساباتها من غير ما يغيّر أي بيانات.'
        : 'الزرع بيتم مرة واحدة والسيستم فاضي. البيانات التجريبية منفصلة '
          + 'عن شغلك الحقيقي، وتقدر تصفّرها بعدين من داخل السيستم بحساب '
          + 'مدير النظام وترجع لشاشة الإعداد من الأول.'));
      const progress = progressBlock('جاري تجهيز بيانات نوفمبر التجريبية… '
        + 'استنى لحظات وما تقفلش البرنامج.');
      card.appendChild(progress);
      const actions = el('div', 'temo-demo-actions');
      const cancel = actionButton('إلغاء', 'ghost', closeModal);
      const confirm = actionButton('أيوه، جهّز البيانات التجريبية', 'primary', async () => {
        if (modalBusy) return;
        modalBusy = true;
        error.hidden = true;
        confirm.disabled = true;
        cancel.disabled = true;
        confirm.textContent = 'جاري التجهيز…';
        progress.hidden = false;
        try {
          const data = await api(ROUTES.seed, {
            method: 'POST', body: { confirm: true },
          });
          renderSeedSuccess(data);
        } catch (err) {
          modalBusy = false;
          progress.hidden = true;
          confirm.disabled = false;
          cancel.disabled = false;
          confirm.textContent = 'حاول مرة أخرى';
          showError(error, err);
          confirm.focus();
        }
      });
      confirm.id = 'temo-demo-seed-confirm';
      actions.appendChild(confirm);
      actions.appendChild(cancel);
      card.appendChild(actions);
    }, '#temo-demo-seed-confirm');
  }

  function renderSeedSuccess(data) {
    const card = openModal((c) => {
      modalShell(c, 'البيانات التجريبية جاهزة', []);
      c.appendChild(el('div', 'temo-demo-success', data && data.alreadySeeded
        ? 'البيانات التجريبية كانت موجودة أصلًا، ودي حساباتها للدخول.'
        : 'تم تجهيز محل نوفمبر التجريبي بنجاح. احفظ الحسابات دي، '
          + 'وهي اللي هتدخل بيها من شاشة تسجيل الدخول.'));
      const accounts = Array.isArray(data && data.accounts) ? data.accounts : [];
      if (accounts.length) {
        const table = el('table', 'temo-demo-accounts');
        const head = el('tr');
        for (const h of ['اسم المستخدم', 'كلمة المرور', 'الدور']) {
          head.appendChild(el('th', null, h));
        }
        table.appendChild(head);
        for (const account of accounts) {
          const row = el('tr');
          row.appendChild(el('td', 'temo-demo-cred', String(account.username || '—')));
          row.appendChild(el('td', 'temo-demo-cred', String(account.password || '—')));
          row.appendChild(el('td', null, roleLabel(account.role)));
          table.appendChild(row);
        }
        c.appendChild(table);
      } else {
        c.appendChild(el('p', 'temo-demo-note',
          'السيستم ما رجّعش قائمة حسابات — جرّب الدخول بالحساب التجريبي '
          + 'المتفق عليه، ولو ما نفعش صفّر التجربة وازرعها من جديد.'));
      }
      const counts = countEntries(data && data.counts);
      if (counts.length) {
        const wrap = el('div', 'temo-demo-counts');
        for (const entry of counts) {
          wrap.appendChild(el('span', 'temo-demo-count',
            `${entry.label}: ${entry.value.toLocaleString('ar-EG')}`));
        }
        c.appendChild(wrap);
      }
      const actions = el('div', 'temo-demo-actions');
      const go = actionButton('الذهاب لتسجيل الدخول', 'primary', () => {
        if (window.authBridge && window.authBridge.navigateToLogin) window.authBridge.navigateToLogin();
        else window.location.href = 'login.html';
      });
      go.id = 'temo-demo-go-login';
      actions.appendChild(go);
      c.appendChild(actions);
    }, '#temo-demo-go-login');
    modalLocked = true;
    return card;
  }

  function injectSeedCard(status) {
    if (document.getElementById('temo-demo-seed-card')) return;
    ensureStyle();
    const card = el('section', 'temo-demo-card');
    card.id = 'temo-demo-seed-card';
    card.appendChild(el('h2', 'temo-demo-card-title',
      'عايز تشوف السيستم شغال الأول؟'));
    card.appendChild(el('p', 'temo-demo-card-text',
      'ادخل على محل تجريبي جاهز ببيانات شهر نوفمبر وحساباته، '
      + 'وجرّب البيع والمخزون والتقارير من غير ما تدخّل بيانات محلك.'));
    const btn = el('button', 'temo-demo-seed-btn', 'جرّب السيستم ببيانات تجريبية');
    btn.type = 'button';
    btn.id = 'temo-demo-seed-btn';
    btn.addEventListener('click', () => renderSeedConfirm(status));
    card.appendChild(btn);
    const header = document.querySelector('.wizard-header');
    if (header && header.parentNode) {
      header.parentNode.insertBefore(card, header.nextSibling);
      return;
    }
    const host = document.querySelector('.wizard-card')
      || document.querySelector('.setup-container') || document.body;
    host.insertBefore(card, host.firstChild);
  }

  /* ── داخل السيستم: بانر ثابت وتصفير للأدمن فقط ── */
  function renderResetConfirm() {
    openModal((card) => {
      const error = modalShell(card, 'تصفير الوضع التجريبي؟', [
        'هيتمسح محل نوفمبر التجريبي بكل بياناته وحساباته، وترجع لشاشة '
          + 'الإعداد الأول عشان تبدأ ببيانات محلك الحقيقية أو تزرع '
          + 'التجربة من جديد.',
        'الخطوة دي ما بتتراجعش، فاتأكد إنك خلصت تجربة ومش محتاج أي '
          + 'حاجة من البيانات التجريبية.',
      ]);
      const progress = progressBlock('جاري تصفير البيانات التجريبية…');
      card.appendChild(progress);
      const actions = el('div', 'temo-demo-actions');
      const cancel = actionButton('إلغاء', 'ghost', closeModal);
      cancel.id = 'temo-demo-reset-cancel';
      const confirm = actionButton('أيوه، صفّر الوضع التجريبي', 'danger', async () => {
        if (modalBusy) return;
        modalBusy = true;
        error.hidden = true;
        confirm.disabled = true;
        cancel.disabled = true;
        confirm.textContent = 'جاري التصفير…';
        progress.hidden = false;
        try {
          await api(ROUTES.reset, { method: 'POST', body: { confirm: true } });
          // الجلسة الحالية كانت لحساب تجريبي اتمسح — نمسحها قبل الرجوع
          // للإعداد حتى لا يقرأها أي مسار على أنها دخول صالح.
          try {
            localStorage.removeItem('sessionId');
            localStorage.removeItem('currentUser');
            sessionStorage.removeItem('sessionId');
            sessionStorage.removeItem('currentUser');
          } catch (_e) { /* التخزين غير متاح — التوجيه يكمل */ }
          if (window.authBridge && window.authBridge.navigateToFirstSetup) window.authBridge.navigateToFirstSetup();
          else window.location.href = 'first-setup.html';
        } catch (err) {
          modalBusy = false;
          progress.hidden = true;
          confirm.disabled = false;
          cancel.disabled = false;
          confirm.textContent = 'حاول مرة أخرى';
          showError(error, err);
          confirm.focus();
        }
      });
      actions.appendChild(confirm);
      actions.appendChild(cancel);
      card.appendChild(actions);
    }, '#temo-demo-reset-cancel');
  }

  function injectBanner() {
    if (document.getElementById('temo-demo-banner')) return;
    ensureStyle();
    const banner = el('div', 'temo-demo-banner');
    banner.id = 'temo-demo-banner';
    banner.setAttribute('role', 'status');
    banner.appendChild(el('span', 'temo-demo-banner-dot'));
    banner.appendChild(el('span', null, 'وضع تجريبي — بيانات نوفمبر'));
    if (isAdminUser(currentUser())) {
      const reset = el('button', 'temo-demo-reset-btn', 'تصفير الوضع التجريبي');
      reset.type = 'button';
      reset.id = 'temo-demo-reset-btn';
      reset.addEventListener('click', renderResetConfirm);
      banner.appendChild(reset);
    }
    document.body.appendChild(banner);
  }

  async function init() {
    const kind = pageKind(window.location.pathname);
    if (!kind) return;
    let status;
    try {
      status = await api(ROUTES.status);
    } catch (_e) {
      return; // حالة غير متاحة: الشاشة تكمل كما هي بلا أي كسر
    }
    if (kind === 'first-setup' && shouldShowSeed(status)) injectSeedCard(status);
    if (kind === 'app' && shouldShowBanner(status)) injectBanner();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
