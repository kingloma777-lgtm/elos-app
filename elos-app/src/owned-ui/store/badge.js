'use strict';
/* تنقّل المتجر + شارة طلبات الحجز — يُحقن من main.js المملوك في app.html
   وقت التقديم فقط؛ ملف البائع على القرص لا يُلمس. */
(function () {
  // صلاحيات: المتجر للمخزون، الطلبات للمبيعات، وعنصر الطلبات يختفي لو
  // المستخدم عنده المتجر (قاعدة 4.3.1) والشارة تنتقل لعنصر المتجر.
  function navVisibility(permissions, role) {
    if (role === 'admin') return { store: true, requests: false, badgeOn: 'store' };
    const r = (permissions && permissions.resources) || {};
    const has = (res) => !!(r[res] && r[res].read);
    const store = has('inventory');
    const requests = has('sales') && !store;
    return { store, requests, badgeOn: store ? 'store' : (requests ? 'requests' : null) };
  }
  function shouldStopPolling(status) { return status === 401 || status === 403 || status === 404; }
  // الشل الحالي شريط سفلي (.bottom-dock > .dock-nav)؛ .sidebar-nav بقايا
  // CSS بلا عنصر — البحث عنها وحدها كان يجعل المتجر غير قابل للوصول.
  const NAV_SELECTORS = ['#app-dock .dock-nav', '.bottom-dock .dock-nav', '.sidebar-nav'];
  function findNav(doc) {
    for (const sel of NAV_SELECTORS) {
      const el = doc && doc.querySelector(sel);
      if (el) return el;
    }
    return null;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { navVisibility, shouldStopPolling, NAV_SELECTORS, findNav };
    return;
  }

  // بوابة الشبكة تمنع أي fetch خارج net/ — حتى elos-db:// الداخلي.
  // القناة المسموحة: IPC عبر storeBridge، وmain ينفذ نفس معالج elos-db.
  async function api(path) {
    if (!window.storeBridge || !window.storeBridge.api) throw new Error('storeBridge unavailable');
    const res = await window.storeBridge.api(path, { sessionId: localStorage.getItem('sessionId') });
    if (!res.ok) { const e = new Error(String(res.status)); e.status = res.status; throw e; }
    return res.data;
  }

  let badgeEl = null;
  let lastPending = null;
  function setBadge(n) {
    if (!badgeEl) return;
    badgeEl.textContent = n;
    badgeEl.style.display = n > 0 ? '' : 'none';
    if (lastPending != null && n > lastPending) notify(n);
    lastPending = n;
  }
  function notify(n) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.08;
      o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.18);
    } catch (_e) { /* صوت اختياري */ }
    const toast = document.createElement('div');
    toast.textContent = `🛍️ طلب حجز جديد في المتجر — المعلّق الآن ${n}`;
    toast.style.cssText = 'position:fixed;bottom:20px;inset-inline-start:20px;z-index:9999;background:#0a1215;color:#f6f2ea;padding:12px 18px;border-radius:12px;cursor:pointer;font-weight:700';
    toast.onclick = () => { openStore('requests'); toast.remove(); };
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 8000);
  }

  function openStore(mode) {
    const container = document.getElementById('page-container');
    if (!container) return;
    container.querySelectorAll('iframe').forEach((f) => { f.style.display = 'none'; });
    let frame = document.getElementById('owned-store-frame');
    if (!frame) {
      frame = document.createElement('iframe');
      frame.id = 'owned-store-frame';
      frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
      container.appendChild(frame);
    }
    frame.src = `app://elos/__owned/store.html${mode === 'requests' ? '?mode=requests' : ''}`;
    frame.style.display = 'block';
    document.querySelectorAll('.nav-item.active').forEach((a) => a.classList.remove('active'));
    const item = document.querySelector(`[data-owned-route="${mode === 'requests' ? 'store-requests' : 'store'}"]`)
      || document.querySelector('[data-owned-route="store"]');
    if (item) item.classList.add('active');
  }

  function addNavItem(route, label, withBadge) {
    const nav = findNav(document);
    if (!nav) return null;
    const a = document.createElement('a');
    a.className = 'nav-item';
    a.dataset.ownedRoute = route;
    a.title = label;
    a.innerHTML = `<span class="nav-icon">🛍️</span><span class="nav-text">${label}</span>`
      + (withBadge ? '<span class="nav-badge" style="display:none"></span>' : '');
    a.onclick = () => openStore(route === 'store-requests' ? 'requests' : 'store');
    nav.appendChild(a);
    return a;
  }

  let pollTimer = null;
  async function poll() {
    try {
      const data = await api('store-requests/count');
      setBadge(Number(data.pending) || 0);
    } catch (e) {
      if (shouldStopPolling(e.status) && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }
  }

  async function init() {
    let me;
    try { me = await api('current-user-role'); } catch (_e) { return; }
    const vis = navVisibility(me.permissions, me.role);
    if (!vis.store && !vis.requests) return;
    if (vis.store) addNavItem('store', 'متجر المحل', vis.badgeOn === 'store');
    if (vis.requests) addNavItem('store-requests', 'طلبات الحجز', vis.badgeOn === 'requests');
    badgeEl = document.querySelector('[data-owned-route] .nav-badge');
    // تنقّل البائع لأي صفحة أخرى يخفي إطار المتجر
    document.querySelectorAll('.nav-item:not([data-owned-route])').forEach((a) => {
      a.addEventListener('click', () => {
        const frame = document.getElementById('owned-store-frame');
        if (frame) frame.style.display = 'none';
      });
    });
    if (window.storeBridge && window.storeBridge.onRequestsChanged) {
      window.storeBridge.onRequestsChanged((payload) => {
        if (payload && payload.pending != null) setBadge(Number(payload.pending) || 0);
        else poll();
      });
    }
    poll();
    pollTimer = setInterval(poll, 60000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
