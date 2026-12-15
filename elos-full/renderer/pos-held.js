// ═══════════════════════════════════════════════════════════════════════════
// renderer/pos-held.js — لوحة الكاشير للفواتير المعلّقة (P4 — T2)
// ───────────────────────────────────────────────────────────────────────────
// التصميم: docs/v5/P4-held-invoices-design.md §8/§9/§11/§12/§14 + «✅ القرارات».
// الراوتات (عقد §23) في db/held-invoices.js — بننادي عليها بـ fetch('elos-db://…')
// زي باقي pos.js (نفس المسار شغال على أجهزة الشبكة).
//
// بيتحمّل **بعد** pos.js وبيستخدم دوالها/متغيّراتها العامة (cart, renderCart,
// buildDeviceCartItem, setPriceMode, showToast, SoundFX …). الدوال النقية في
// pos-held-core.js (متختبرة في tests/pos-held-core.test.js).
//
// القرارات المطبّقة هنا:
//  9  زرار واحد «معلّقة» ببادج + تبويبات: بتاعتي / من البائعين / شراء
//  2  claim lease 20 د (الإعداد) — بنجدّده كل 5 د طول ما الفاتورة في السلة
//  6  السلة بتاخد سعر التعليق + تحذير «السعر اتغيّر» وزرار «حدّث للسعر الحالي»
//  3  آجل/تقسيط/استبدال/دفع جزئي → «حوّلها لسلة عادية» (convert ثم mark-paid-manually)
//  5  البائع مقفول في السلة — العمولة له حتى على السطر اللي الكاشير ضافه
//  10 البائع مابيعدّلش بعد الإرسال (الموبايل) — هنا كل تعديل من الكاشير بيعدّي على lines
// ═══════════════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  const C = window.PosHeldCore;
  if (!C) { console.error('[HELD] pos-held-core.js مش متحمّل'); return; }

  const S = {
    rows: [], counts: { open: 0, claimed: 0, purchase: 0 },
    tab: 'sellers', query: '', open: false,
    active: null,            // {id, number, held, lines, converted, lost, priceChanged[]}
    lastMobileId: null,      // آخر فاتورة موبايل اتشافت (للصوت)
    settings: { sound: '1', claim_minutes: 20 },
    ipc: false, pollTimer: null, leaseTimer: null, tickTimer: null,
    refreshing: null, unavailable: false, highlightId: null,
  };

  // ───────────────────────────── أدوات ─────────────────────────────
  const esc = (s) => (window.escapeHtml ? window.escapeHtml(s) : String(s == null ? '' : s));
  const money = (n) => (typeof window.fmt === 'function' ? window.fmt(n) : String(Math.round(Number(n) || 0)));
  const toast = (m, t, d) => { try { showToast(m, t || 'info', d); } catch (_) { console.log('[HELD]', m); } };
  function me() {
    try { return window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null') || {}; } catch (_) { return {}; }
  }
  const meId = () => (me().id != null ? Number(me().id) : null);
  const isSupervisor = () => ['admin', 'manager'].includes(me().role);

  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET' };
    if (opts.body !== undefined) { init.headers = { 'content-type': 'application/json' }; init.body = JSON.stringify(opts.body); }
    const res = await fetch('elos-db://' + path, init);
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    if (!res.ok || (data && data.ok === false)) {
      const e = new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
      e.code = data && data.error_code; e.status = res.status; e.details = data && data.details;
      throw e;
    }
    return data || {};
  }

  // ───────────────────────────── الصوت (SoundFX 'notify') ─────────────────────────────
  function playNotify() {
    if (S.settings.sound === '0') return;
    try {
      if (typeof SoundFX === 'undefined' || !SoundFX.enabled) return;
      const ctx = SoundFX.getContext();
      [[880, 0], [1320, 0.14]].forEach(([f, at]) => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
        const t0 = ctx.currentTime + at;
        g.gain.setValueAtTime(0.12, t0); g.gain.exponentialRampToValueAtTime(0.01, t0 + 0.22);
        o.start(t0); o.stop(t0 + 0.24);
      });
    } catch (_) { /* مفيش صوت */ }
  }

  // ───────────────────────────── البادج + التحديث ─────────────────────────────
  function renderBadge(pulse) {
    const b = document.getElementById('heldBadge');
    if (!b) return;
    const n = C.badgeCount(S.counts);
    b.textContent = n;
    b.style.display = n > 0 ? 'block' : 'none';
    if (pulse) { b.classList.remove('ph-badge-pulse'); void b.offsetWidth; b.classList.add('ph-badge-pulse'); }
    const btn = document.getElementById('btnLoadHeld');
    if (btn) btn.classList.toggle('ph-has-mobile', S.rows.some(r => r.source === 'mobile' && r.status === 'open'));
  }

  async function refresh() {
    if (S.refreshing) return S.refreshing;
    S.refreshing = (async () => {
      try {
        const d = await api('held-invoices?status=open,claimed');
        S.unavailable = false;
        S.rows = Array.isArray(d.rows) ? d.rows : [];
        S.counts = d.counts || { open: 0, claimed: 0, purchase: 0 };
        const det = C.detectNewMobile(S.rows, S.lastMobileId);
        const isFirst = S.lastMobileId == null;
        S.lastMobileId = det.maxId;
        if (det.fresh.length && !isFirst) {
          playNotify();
          const f = det.fresh[0];
          toast(`📲 فاتورة جديدة ${f.number} من ${f.seller_employee_name || 'البائع'}${det.fresh.length > 1 ? ` (+${det.fresh.length - 1})` : ''} — اضغط «معلّقة»`, 'info', 5000);
        }
        renderBadge(det.fresh.length > 0 && !isFirst);
        checkActiveStillMine();
        if (S.open) renderList();
      } catch (e) {
        if (e.status === 403 || e.status === 404) S.unavailable = true;
        console.warn('[HELD] refresh failed:', e.message);
      } finally {
        S.refreshing = null;
      }
    })();
    return S.refreshing;
  }

  function checkActiveStillMine() {
    const a = S.active;
    if (!a || a.converted) return;
    const row = S.rows.find(r => Number(r.id) === Number(a.id));
    const mine = row && row.status === 'claimed' && Number(row.claimed_by_user_id) === meId();
    const lost = !mine;
    if (lost !== !!a.lost) { a.lost = lost; renderBanner(); }
  }

  function schedulePoll() {
    clearInterval(S.pollTimer);
    const ms = S.open ? 10000 : (S.ipc ? 60000 : 15000);
    S.pollTimer = setInterval(() => { if (!document.hidden) refresh(); }, ms);
  }

  // قناة held:changed (T3) — لو مش موجودة بنفضل على الـ polling كل 15 ث
  function subscribeIpc() {
    let t = null;
    const cb = () => { clearTimeout(t); t = setTimeout(refresh, 300); };
    try {
      for (const b of [window.heldBridge, window.elosHeld]) {
        if (b && typeof b.onChanged === 'function') { b.onChanged(cb); return true; }
      }
      if (window.electronAPI && typeof window.electronAPI.on === 'function') { window.electronAPI.on('held:changed', cb); return true; }
      if (window.ipcRenderer && typeof window.ipcRenderer.on === 'function') { window.ipcRenderer.on('held:changed', cb); return true; }
    } catch (e) { console.warn('[HELD] IPC subscribe failed:', e.message); }
    return false;
  }

  // ───────────────────────────── مودال بسيط ─────────────────────────────
  function modal(o) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'ph-modal-overlay';
      wrap.innerHTML = `<div class="ph-modal ${o.wide ? 'ph-modal-wide' : ''}" role="dialog">
        <div class="ph-modal-head"><span>${o.title || ''}</span><button type="button" class="ph-x" data-act="__close">✕</button></div>
        <div class="ph-modal-body">${o.body || ''}</div>
        <div class="ph-modal-foot">${(o.buttons || []).map(b => `<button type="button" class="ph-btn ${b.cls || ''}" data-act="${b.id}">${b.label}</button>`).join('')}</div>
      </div>`;
      document.body.appendChild(wrap);
      const done = (v) => { document.removeEventListener('keydown', onKey, true); wrap.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); } };
      document.addEventListener('keydown', onKey, true);
      wrap.addEventListener('click', async (e) => {
        if (e.target === wrap) return done(null);
        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        const act = btn.dataset.act;
        if (act === '__close') return done(null);
        if (typeof o.onAction === 'function') {
          const r = await o.onAction(act, wrap);
          if (r === false) return; // خلي المودال مفتوح
          return done(r === undefined ? act : r);
        }
        done(act);
      });
      if (typeof o.onOpen === 'function') o.onOpen(wrap);
    });
  }

  async function askCancelReason(row, reasons) {
    const list = reasons || C.CANCEL_REASONS;
    const required = row.source === 'mobile' || row.kind === 'purchase';
    return modal({
      title: `إلغاء ${esc(row.number)}`,
      body: `<div class="ph-muted">${required ? 'السبب إجباري — البائع هيتبلّغ بيه.' : 'السبب اختياري.'}</div>
        <div class="ph-chips">${list.map((r, i) => `<label class="ph-chip"><input type="radio" name="phReason" value="${esc(r)}" ${i === 0 && required ? 'checked' : ''}> ${esc(r)}</label>`).join('')}</div>
        <input type="text" class="ph-input" id="phReasonText" maxlength="200" placeholder="تفاصيل (اختياري — إجباري لو «تاني»)">`,
      buttons: [{ id: 'ok', label: 'إلغاء الفاتورة', cls: 'ph-danger' }, { id: '__close', label: 'رجوع' }],
      onAction: (act, w) => {
        if (act !== 'ok') return null;
        const pick = w.querySelector('input[name=phReason]:checked');
        const text = (w.querySelector('#phReasonText').value || '').trim();
        let reason = pick ? pick.value : '';
        if (reason === 'تاني') { if (!text) { toast('اكتب السبب', 'warning'); return false; } reason = text; }
        else if (text) reason = reason ? `${reason} — ${text}` : text;
        if (required && !reason) { toast('اختار سبب الإلغاء', 'warning'); return false; }
        return { reason: reason || null };
      },
    });
  }

  // ───────────────────────────── الدرج (drawer) ─────────────────────────────
  function ensureDrawer() {
    let d = document.getElementById('phDrawer');
    if (d) return d;
    const ov = document.createElement('div');
    ov.id = 'phDrawerOverlay'; ov.className = 'ph-drawer-overlay';
    ov.addEventListener('click', closeDrawer);
    d = document.createElement('aside');
    d.id = 'phDrawer'; d.className = 'ph-drawer'; d.setAttribute('aria-label', 'الفواتير المعلّقة');
    d.innerHTML = `
      <div class="ph-drawer-head">
        <div class="ph-drawer-title">⏸️ الفواتير المعلّقة</div>
        <button type="button" class="ph-x" id="phClose" title="قفل (Esc)">✕</button>
      </div>
      <div class="ph-search-row">
        <input type="text" id="phSearch" class="ph-input" data-scan-own="1" autocomplete="off"
          placeholder="🔎 اسم البائع / H-رقم / تليفون العميل / امسح الـ QR">
      </div>
      <div class="ph-tabs" role="tablist">
        <button type="button" class="ph-tab" data-tab="mine">بتاعتي <span class="ph-tab-n" data-n="mine">0</span></button>
        <button type="button" class="ph-tab" data-tab="sellers">من البائعين <span class="ph-tab-n" data-n="sellers">0</span></button>
        <button type="button" class="ph-tab" data-tab="purchase">شراء <span class="ph-tab-n" data-n="purchase">0</span></button>
      </div>
      <div class="ph-list" id="phList"></div>
      <div class="ph-drawer-foot">F4 تعليق السلة · F5 اللوحة · Esc قفل</div>`;
    document.body.appendChild(ov);
    document.body.appendChild(d);
    d.querySelector('#phClose').addEventListener('click', closeDrawer);
    d.querySelectorAll('.ph-tab').forEach(t => t.addEventListener('click', () => { S.tab = t.dataset.tab; renderList(); }));
    const inp = d.querySelector('#phSearch');
    inp.addEventListener('input', () => { S.query = inp.value; renderList(); });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (inp.value) { inp.value = ''; S.query = ''; renderList(); } else closeDrawer(); return; }
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        if (C.parseHeldQr(inp.value)) { openByQr(inp.value); return; }
        const shown = C.filterHolds(S.rows, { tab: S.tab, query: S.query, meUserId: meId() });
        if (shown.length === 1) primaryAction(shown[0]);
      }
    });
    d.querySelector('#phList').addEventListener('click', onListClick);
    return d;
  }

  function openDrawer(tab) {
    const d = ensureDrawer();
    if (tab) S.tab = tab;
    else if (!S.open) {
      // التبويب الافتراضي: من البائعين لو فيه موبايل مفتوح، وإلا بتاعتي
      const c = C.tabCounts(S.rows, meId());
      S.tab = c.sellers > 0 ? 'sellers' : (c.mine > 0 ? 'mine' : (c.purchase > 0 ? 'purchase' : 'sellers'));
    }
    S.open = true;
    // اللوحة اتفتحت → طابور الموبايل يسخن (5 ث) عشان فواتير البائعين توصل بسرعة
    try { if (window.elosHeld && typeof window.elosHeld.panelOpen === 'function') window.elosHeld.panelOpen(); } catch (_) {}
    d.classList.add('open');
    document.getElementById('phDrawerOverlay').classList.add('open');
    renderList();
    refresh();
    schedulePoll();
    try { window.ModalSystem && ModalSystem.closeAll && ModalSystem.closeAll(); } catch (_) {}
    setTimeout(() => { const i = d.querySelector('#phSearch'); if (i) { i.focus(); i.select(); } }, 50);
  }

  function closeDrawer() {
    S.open = false;
    const d = document.getElementById('phDrawer');
    if (d) d.classList.remove('open');
    const ov = document.getElementById('phDrawerOverlay');
    if (ov) ov.classList.remove('open');
    schedulePoll();
    try { typeof focusSearch === 'function' && focusSearch(); } catch (_) {}
  }

  function statusChip(r) {
    if (r.kind === 'purchase') return `<span class="ph-chip-st ph-st-purchase">شراء</span>`;
    if (r.status === 'claimed') {
      const mine = Number(r.claimed_by_user_id) === meId();
      return `<span class="ph-chip-st ph-st-claimed">${mine ? 'معاك' : `مع ${esc(r.claimed_by_name || 'كاشير')}`}</span>`;
    }
    return `<span class="ph-chip-st ph-st-open">مفتوحة</span>`;
  }

  function cardHtml(r) {
    const now = Date.now();
    const src = r.source === 'mobile' ? `${esc(r.seller_employee_name || 'بائع')} (موبايل)` : (r.source === 'desktop_legacy' ? 'قديمة (محلّي)' : (r.seller_employee_name ? `${esc(r.seller_employee_name)} · محلّي` : 'محلّي'));
    const cust = [r.customer_name, r.customer_phone].filter(Boolean).map(esc).join(' ');
    const rem = C.fmtRemaining(r.expires_at, now);
    const mine = r.status === 'claimed' && Number(r.claimed_by_user_id) === meId();
    const otherClaim = r.status === 'claimed' && !mine;
    const activeHere = S.active && Number(S.active.id) === Number(r.id);
    const btns = [];
    if (r.kind === 'purchase') {
      btns.push(`<button type="button" class="ph-btn ph-primary" data-act="purchase" data-id="${r.id}">راجع ودفع</button>`);
    } else if (activeHere) {
      btns.push(`<span class="ph-in-cart">🛒 في السلة دلوقتي</span>`);
    } else if (otherClaim) {
      if (isSupervisor()) btns.push(`<button type="button" class="ph-btn ph-warn" data-act="takeover" data-id="${r.id}">اسحبها منه</button>`);
    } else {
      btns.push(`<button type="button" class="ph-btn ph-primary" data-act="claim" data-id="${r.id}">${mine ? 'كمّل في السلة' : 'سحب للسلة'}</button>`);
      if (mine) btns.push(`<button type="button" class="ph-btn" data-act="unclaim" data-id="${r.id}">رجّعها</button>`);
    }
    if (r.expires_at && !activeHere) btns.push(`<button type="button" class="ph-btn" data-act="extend" data-id="${r.id}" title="+60 دقيقة">مدّ ساعة</button>`);
    if (!activeHere && (!otherClaim || isSupervisor())) btns.push(`<button type="button" class="ph-btn ph-danger-ghost" data-act="cancel" data-id="${r.id}" title="إلغاء">إلغاء</button>`);
    return `<div class="ph-card ${r.kind === 'purchase' ? 'ph-card-purchase' : ''} ${r.status === 'claimed' ? 'ph-card-claimed' : ''} ${Number(S.highlightId) === Number(r.id) ? 'ph-card-hl' : ''}" data-id="${r.id}">
      <div class="ph-card-top">
        <span class="ph-num">${esc(r.number)}</span>
        <span class="ph-src">${src}</span>
        ${statusChip(r)}
        <span class="ph-total">${money(r.total)} ج</span>
      </div>
      <div class="ph-card-mid">
        ${cust ? `<span>👤 ${cust}</span>` : '<span class="ph-muted">بدون عميل</span>'}
        <span>${Number(r.items_count) || 0} ${r.kind === 'purchase' ? 'جهاز' : 'صنف'}</span>
        <span class="ph-muted">${C.fmtAge(r.created_at, now)}</span>
        ${rem ? `<span class="${rem === 'انتهت' ? 'ph-danger-t' : 'ph-muted'}">⏳ ${rem === 'انتهت' ? 'انتهت' : 'تنتهي بعد ' + rem}</span>` : ''}
      </div>
      ${r.price_changed ? `<div class="ph-warn-line">⚠ السعر اتغيّر على الكمبيوتر بعد التعليق — السلة هتاخد سعر التعليق</div>` : ''}
      <div class="ph-card-actions">${btns.join('')}</div>
    </div>`;
  }

  function renderList() {
    const d = document.getElementById('phDrawer');
    if (!d) return;
    const counts = C.tabCounts(S.rows, meId());
    d.querySelectorAll('.ph-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === S.tab));
    d.querySelectorAll('[data-n]').forEach(n => { n.textContent = counts[n.dataset.n] || 0; });
    const list = d.querySelector('#phList');
    if (S.unavailable) { list.innerHTML = `<div class="ph-empty">اللوحة مش متاحة لحسابك (محتاج صلاحية المبيعات).</div>`; return; }
    const shown = C.filterHolds(S.rows, { tab: S.tab, query: S.query, meUserId: meId() });
    if (!shown.length) {
      list.innerHTML = `<div class="ph-empty">${S.query ? 'مفيش نتيجة للبحث ده' : (S.tab === 'sellers' ? 'مفيش فواتير من البائعين دلوقتي' : S.tab === 'purchase' ? 'مفيش طلبات شراء' : 'مفيش فواتير معلّقة — F4 يعلّق السلة الحالية')}</div>`;
      return;
    }
    list.innerHTML = shown.map(cardHtml).join('');
    if (S.highlightId) {
      const el = list.querySelector(`.ph-card[data-id="${S.highlightId}"]`);
      if (el) el.scrollIntoView({ block: 'nearest' });
    }
  }

  async function onListClick(e) {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const row = S.rows.find(r => Number(r.id) === id) || { id };
    const act = btn.dataset.act;
    btn.disabled = true;
    try {
      if (act === 'claim') await claimIntoCart(id);
      else if (act === 'takeover') {
        const ok = await showConfirm(`الفاتورة ${row.number} مع ${row.claimed_by_name || 'كاشير تاني'} — تسحبها منه؟ (هيتسجّل)`, 'اسحبها', 'رجوع', 'warning');
        if (ok) await claimIntoCart(id, { takeover: true });
      } else if (act === 'unclaim') await unclaim(id);
      else if (act === 'extend') await extend(id);
      else if (act === 'cancel') await cancelHold(row);
      else if (act === 'purchase') await openPurchaseReview(id);
    } finally {
      btn.disabled = false;
    }
  }

  function primaryAction(row) {
    if (row.kind === 'purchase') return openPurchaseReview(row.id);
    if (row.status === 'open' || Number(row.claimed_by_user_id) === meId()) return claimIntoCart(row.id);
  }

  async function openByQr(text) {
    const qr = C.parseHeldQr(text);
    if (!qr) return false;
    try {
      const d = await api('held-invoices?status=open,claimed&qr_token=' + encodeURIComponent(String(text).trim()));
      if (d.other_branch) { toast(`الفاتورة دي في فرع تاني (فرع ${d.other_branch})`, 'warning', 4000); return true; }
      const row = (d.rows || [])[0];
      if (!row) { toast('الفاتورة دي مش موجودة أو اتقفلت', 'warning'); return true; }
      if (!S.rows.some(r => r.id === row.id)) S.rows.push(row);
      S.highlightId = row.id;
      S.query = qr.token;
      openDrawer(C.tabOf(row, meId()));
      const inp = document.getElementById('phSearch');
      if (inp) inp.value = qr.token;
      renderList();
      SoundFX.play('scan');
    } catch (e) {
      toast(C.errorText(e), 'error');
    }
    return true;
  }

  // ───────────────────────────── أفعال على الفاتورة ─────────────────────────────
  async function extend(id) {
    try {
      const r = await api(`held-invoices/${id}/extend`, { method: 'POST', body: {} });
      toast(r.expires_at ? `اتمدّت لحد ${String(r.expires_at).slice(11, 16)}` : 'الفاتورة دي مابتنتهيش', 'success');
      if (S.active && Number(S.active.id) === Number(id) && S.active.held) S.active.held.expires_at = r.expires_at;
      renderBanner();
      await refresh();
    } catch (e) { toast(C.errorText(e), 'error'); }
  }

  async function unclaim(id) {
    try {
      await api(`held-invoices/${id}/unclaim`, { method: 'POST', body: {} });
      await refresh();
      return true;
    } catch (e) { toast(C.errorText(e), 'error'); return false; }
  }

  async function cancelHold(row, opts) {
    opts = opts || {};
    let reason = opts.reason;
    if (reason === undefined) {
      const r = await askCancelReason(row, row.kind === 'purchase' ? C.PURCHASE_CANCEL_REASONS : C.CANCEL_REASONS);
      if (!r) return false;
      reason = r.reason;
    }
    try {
      if (row.kind === 'purchase') {
        try { await api(`held-purchases/${row.id}/cancel`, { method: 'POST', body: { reason } }); }
        catch (e) { if (e.status === 404 && !e.code) await api(`held-invoices/${row.id}/cancel`, { method: 'POST', body: { reason } }); else throw e; }
      } else {
        await api(`held-invoices/${row.id}/cancel`, { method: 'POST', body: { reason } });
      }
      if (!opts.silent) toast(`اتلغت ${row.number || ''}`, 'info');
      if (S.active && Number(S.active.id) === Number(row.id)) clearActive({ clearCart: true });
      await refresh();
      return true;
    } catch (e) {
      toast(C.errorText(e), 'error');
      return false;
    }
  }

  // ───────────────────────────── claim → السلة ─────────────────────────────
  async function claimIntoCart(id, opts) {
    opts = opts || {};
    if (S.active && Number(S.active.id) !== Number(id)) {
      toast(`فيه فاتورة ${S.active.number} في السلة — ادفعها أو رجّعها الأول`, 'warning', 3500);
      return false;
    }
    if (cart.length > 0 && !(S.active && Number(S.active.id) === Number(id))) {
      const ok = await showConfirm('السلة فيها أصناف — تعلّقها الأول (F4) وتسحب الفاتورة؟', 'علّق واسحب', 'رجوع', 'warning');
      if (!ok) return false;
      await holdInvoice();
      if (cart.length > 0) return false; // الكاشير لغى التعليق
    }
    try {
      await api(`held-invoices/${id}/${opts.takeover ? 'takeover' : 'claim'}`, { method: 'POST', body: {} });
    } catch (e) {
      toast(C.errorText(e), 'error', 4000);
      await refresh();
      return false;
    }
    let detail;
    try {
      detail = await api(`held-invoices/${id}`);
    } catch (e) {
      toast('اتسحبت بس ماقدرتش أجيب تفاصيلها: ' + C.errorText(e), 'error');
      await unclaim(id);
      return false;
    }
    loadDetailIntoCart(detail);
    closeDrawer();
    SoundFX.play('success');
    toast(`🛒 ${detail.held.number} في السلة${detail.held.seller_employee_name ? ' — البائع ' + detail.held.seller_employee_name : ''}`, 'success', 3000);
    startLeaseRenewal();
    refresh();
    return true;
  }

  function loadDetailIntoCart(detail) {
    const h = detail.held;
    const built = C.holdToCart(detail, { buildDevice: (d) => buildDeviceCartItem(d) });
    // وضع التسعير قبل ما نحط السلة (setPriceMode بيعيد تسعير اللي مش معدّل يدوياً)
    try { if (typeof setPriceMode === 'function' && built.priceMode !== posPriceMode) setPriceMode(built.priceMode); } catch (_) {}
    cart = built.items;
    S.active = { id: h.id, number: h.number, held: h, lines: detail.lines || [], converted: false, lost: false, priceChanged: built.priceChanged };
    _heldCustomerPending = { name: h.customer_name || '', phone: h.customer_phone || '' };
    let pm = null;
    try { pm = h.suggested_payment ? JSON.parse(h.suggested_payment) : null; } catch (_) { pm = null; }
    if (Array.isArray(pm) && pm.length && typeof restoreHeldPaymentRows === 'function') restoreHeldPaymentRows(pm);
    try { search(); } catch (_) {}
    renderCart();
    try { updateKPIs(); } catch (_) {}
    renderBanner();
    applySellerLock();
  }

  async function reloadActive() {
    if (!S.active) return;
    const detail = await api(`held-invoices/${S.active.id}`);
    const converted = S.active.converted;
    loadDetailIntoCart(detail);
    S.active.converted = converted;
    renderBanner();
  }

  function startLeaseRenewal() {
    clearInterval(S.leaseTimer);
    S.leaseTimer = setInterval(renewLease, 5 * 60000);
    clearInterval(S.tickTimer);
    S.tickTimer = setInterval(renderBanner, 30000);
  }
  async function renewLease() {
    const a = S.active;
    if (!a || a.converted || a.lost) return;
    try { await api(`held-invoices/${a.id}/claim`, { method: 'POST', body: {} }); }
    catch (e) { a.lost = true; renderBanner(); toast(`⚠ ${a.number}: ${C.errorText(e)}`, 'warning', 5000); }
  }

  function clearActive(o) {
    o = o || {};
    S.active = null;
    clearInterval(S.leaseTimer); clearInterval(S.tickTimer);
    if (o.clearCart) {
      cart = [];
      _heldCustomerPending = null;
      try { search(); } catch (_) {}
      renderCart();
      try { updateKPIs(); } catch (_) {}
    }
    renderBanner();
    applySellerLock();
  }

  // ───────────────────────────── الشريط فوق السلة ─────────────────────────────
  function ensureBanner() {
    let b = document.getElementById('phBanner');
    if (b) return b;
    const panel = document.getElementById('mainCartPanel');
    if (!panel) return null;
    b = document.createElement('div');
    b.id = 'phBanner'; b.className = 'ph-banner'; b.style.display = 'none';
    const head = panel.querySelector('.cart-header');
    if (head && head.nextSibling) panel.insertBefore(b, head.nextSibling); else panel.prepend(b);
    b.addEventListener('click', onBannerClick);
    return b;
  }

  function renderBanner() {
    const b = ensureBanner();
    if (!b) return;
    const a = S.active;
    if (!a) { b.style.display = 'none'; b.innerHTML = ''; return; }
    const h = a.held || {};
    const rem = C.fmtRemaining(h.expires_at);
    const seller = h.seller_employee_name ? ` — ${esc(h.seller_employee_name)}` : '';
    let html;
    if (a.converted) {
      html = `<div class="ph-banner-row"><span class="ph-banner-title">🔁 ${esc(a.number)}${seller} — اتحوّلت لسلة عادية</span></div>
        <div class="ph-muted">ادفعها بأي طريقة؛ بعد البيع بتتقفل تلقائياً. لو اتباعت من مكان تاني:</div>
        <div class="ph-banner-actions"><button type="button" class="ph-btn" data-bact="manual">اتدفعت يدوياً</button></div>`;
    } else {
      html = `<div class="ph-banner-row"><span class="ph-banner-title">🟡 فاتورة ${esc(a.number)}${seller}</span>
          ${rem ? `<span class="ph-muted">${rem === 'انتهت' ? 'انتهت' : 'تنتهي بعد ' + rem}</span>` : ''}</div>
        ${a.lost ? `<div class="ph-danger-t">⚠ الفاتورة اتسحبت منك أو اتقفلت — الدفع هيترفض. رجّعها أو اسحبها تاني.</div>` : ''}
        ${a.priceChanged && a.priceChanged.length ? `<div class="ph-warn-line">⚠ السعر اتغيّر: ${a.priceChanged.map(p => `${esc(p.label)} ${money(p.from)} ← ${money(p.to)}`).join('، ')}
            <button type="button" class="ph-btn ph-sm" data-bact="reprice">حدّث للسعر الحالي</button></div>` : ''}
        <div class="ph-banner-actions">
          ${h.expires_at ? `<button type="button" class="ph-btn ph-sm" data-bact="extend">مدّ ساعة</button>` : ''}
          <button type="button" class="ph-btn ph-sm" data-bact="return">رجّعها</button>
          <button type="button" class="ph-btn ph-sm" data-bact="convert" title="للآجل/التقسيط/الاستبدال">حوّلها لسلة عادية</button>
          <button type="button" class="ph-btn ph-sm ph-danger-ghost" data-bact="cancel">إلغاء</button>
        </div>`;
    }
    b.innerHTML = html;
    b.style.display = '';
    b.classList.toggle('ph-banner-converted', !!a.converted);
  }

  async function onBannerClick(e) {
    const btn = e.target.closest('[data-bact]');
    if (!btn || !S.active) return;
    const a = S.active;
    btn.disabled = true;
    try {
      switch (btn.dataset.bact) {
        case 'extend': await extend(a.id); break;
        case 'return': await returnActive(); break;
        case 'convert': await convertActive(); break;
        case 'cancel': await cancelHold(Object.assign({ id: a.id, number: a.number, source: a.held.source, kind: 'sale' })); break;
        case 'reprice':
          try {
            await syncActiveEdits({ globalShare: () => 0 });
            await api(`held-invoices/${a.id}/reprice`, { method: 'POST', body: {} });
            await reloadActive();
            toast('اتحدّثت للسعر الحالي', 'success');
          } catch (err) { toast(C.errorText(err), 'error'); }
          break;
        case 'manual': await markPaidManuallyPrompt(); break;
      }
    } finally { btn.disabled = false; }
  }

  // ───────────────────────────── مزامنة التعديلات (lines routes) ─────────────────────────────
  const cartLinesForSync = (items, globalShare) => C.cartLinesForSync(items || cart, globalShare, posPriceMode);

  /**
   * كل تعديل من الكاشير بيعدّي على الراوتات قبل الدفع (التصميم §9 «التعديل»):
   * سطر اتشال → PATCH {drop}، سعر/خصم → PATCH، صنف جديد → POST lines (بيحجز).
   * أي رفض (حد الخصم/صلاحية السعر/مخزون) = نوقف ونعرض السبب.
   */
  async function syncActiveEdits(o) {
    const a = S.active;
    if (!a || a.converted) return { changed: false };
    const items = (o && o.items) || cart;
    const lines = cartLinesForSync(items, o && o.globalShare);
    const plan = C.planHeldSync(lines, { global_discount: a.held.global_discount, lines: a.lines });
    if (plan.errors.length) {
      const e = new Error('الخصم العام للفاتورة المعلّقة اتقلّل — مينفعش يتسجّل كتعديل؛ رجّع الخصم أو «حوّلها لسلة عادية»');
      e.code = 'global_discount_reduced'; throw e;
    }
    if (!plan.patches.length && !plan.drops.length && !plan.adds.length) return { changed: false };
    try {
      await C.applyHeldSync(api, a.id, plan, items);
    } catch (e) {
      // جزء اتسجّل وجزء لأ → نحدّث السطور عشان المحاولة الجاية تبني على الحقيقة
      try { const d = await api(`held-invoices/${a.id}`); a.held = d.held; a.lines = d.lines || []; } catch (_) {}
      throw e;
    }
    // نحدّث السطور من السيرفر (المرجع الوحيد للمطابقة)
    const detail = await api(`held-invoices/${a.id}`);
    a.held = detail.held; a.lines = detail.lines || [];
    return { changed: true };
  }

  /**
   * بينادى من checkout() في pos.js لما فيه فاتورة محجوزة في السلة.
   * @returns {held_invoice_id} للـ body، أو بيرمي Error برسالة عربي
   */
  async function beforeAtomicCheckout(ctx) {
    const a = S.active;
    if (!a || a.converted) return null;
    if (a.lost) { await renewLease(); if (S.active && S.active.lost) throw new Error('الفاتورة المعلّقة مش معاك دلوقتي — اسحبها تاني من اللوحة'); }
    else await renewLease();
    await syncActiveEdits({ items: ctx.items, globalShare: ctx.globalShare });
    const lines = cartLinesForSync(ctx.items, ctx.globalShare);
    const diff = Math.abs(C.cartNet(lines) - C.holdNet({ global_discount: a.held.global_discount, lines: a.lines }));
    if (diff > 0.01 * Math.max(1, lines.length)) {
      console.warn('[HELD] net mismatch after sync', diff);
    }
    return { held_invoice_id: a.id };
  }

  /** بعد نجاح البيع (المسار الذرّي أو العادي بعد «حوّلها لسلة عادية») */
  async function afterCheckoutSuccess(invoiceNumber) {
    const a = S.active;
    if (!a) return;
    if (a.converted) {
      try {
        await api('held-invoices/mark-paid-manually', { method: 'POST', body: { id: a.id, invoice_number: invoiceNumber } });
        toast(`${a.number} اتقفلت — فاتورة ${invoiceNumber}`, 'success', 4000);
      } catch (e) {
        toast(`⚠ البيع تم بس ${a.number} ماتقفلتش: ${C.errorText(e)} — هتظهر في قفل الشفت`, 'warning', 6000);
      }
    } else {
      toast(`✅ ${a.number} اتدفعت — فاتورة ${invoiceNumber}`, 'success', 4000);
    }
    clearActive();
    refresh();
  }

  async function convertActive(reasonLabel) {
    const a = S.active;
    if (!a || a.converted) return false;
    const ok = await showConfirm(
      `${reasonLabel ? `«${reasonLabel}» مش متاح للفاتورة المحجوزة.\n\n` : ''}«حوّلها لسلة عادية»: الحجز بيتفك والسلة تفضل زي ما هي، وتدفعها بأي طريقة (آجل/تقسيط/استبدال).\nبعد البيع ${a.number} بتتقفل تلقائياً والعمولة تفضل للبائع.`,
      'حوّلها', 'رجوع', 'warning');
    if (!ok) return false;
    try {
      await syncActiveEdits({ globalShare: () => 0 }).catch(() => null); // نسجّل التعديلات لو أمكن (للسجل)
      await api(`held-invoices/${a.id}/convert`, { method: 'POST', body: {} });
      a.converted = true;
      renderBanner();
      applySellerLock();
      toast(`${a.number} اتحوّلت لسلة عادية — كمّل الدفع`, 'info', 3500);
      return true;
    } catch (e) { toast(C.errorText(e), 'error'); return false; }
  }

  async function markPaidManuallyPrompt() {
    const a = S.active;
    if (!a) return;
    const r = await modal({
      title: `${esc(a.number)} اتدفعت يدوياً`,
      body: `<div class="ph-muted">اكتب رقم فاتورة البيع اللي اتعملت (لازم تكون موجودة في المبيعات).</div>
        <input type="text" class="ph-input" id="phInvNo" placeholder="S-1234" data-scan-own="1">`,
      buttons: [{ id: 'ok', label: 'تمام', cls: 'ph-primary' }, { id: '__close', label: 'رجوع' }],
      onOpen: (w) => setTimeout(() => w.querySelector('#phInvNo').focus(), 30),
      onAction: (act, w) => (act === 'ok' ? { inv: w.querySelector('#phInvNo').value.trim() } : null),
    });
    if (!r || !r.inv) return;
    try {
      await api('held-invoices/mark-paid-manually', { method: 'POST', body: { id: a.id, invoice_number: r.inv } });
      toast(`${a.number} اتقفلت`, 'success');
      clearActive({ clearCart: true });
      refresh();
    } catch (e) { toast(C.errorText(e), 'error'); }
  }

  /** «رجّعها»: نسجّل تعديلات الكاشير (لو فيه) ثم unclaim والسلة تفضى */
  async function returnActive(o) {
    const a = S.active;
    if (!a) return false;
    if (a.converted) {
      toast('الفاتورة دي اتحوّلت لسلة عادية — كمّل البيع أو «اتدفعت يدوياً» أو إلغاء', 'warning', 4000);
      return false;
    }
    if (!(o && o.skipSync)) {
      try { await syncActiveEdits({ globalShare: () => 0 }); }
      catch (e) {
        const go = await showConfirm(`تعديلاتك ماتسجّلتش: ${C.errorText(e)}\nترجّعها من غير التعديلات؟`, 'رجّعها', 'رجوع', 'warning');
        if (!go) return false;
      }
    }
    const ok = a.lost ? true : await unclaim(a.id);
    if (!ok) return false;
    clearActive({ clearCart: true });
    toast(`${a.number} رجعت للقايمة`, 'info');
    return true;
  }

  // ───────────────────────────── البائع مقفول (قرار 5) ─────────────────────────────
  function lockedSeller() {
    const a = S.active;
    if (!a || !a.held || !a.held.seller_employee_id) return null;
    return { id: Number(a.held.seller_employee_id), name: a.held.seller_employee_name || '' };
  }
  function applySellerLock() {
    const sel = document.getElementById('checkoutSellerSelect');
    if (!sel) return;
    const s = lockedSeller();
    if (s) {
      if (![...sel.options].some(o => Number(o.value) === s.id)) {
        const o = document.createElement('option'); o.value = String(s.id); o.textContent = s.name; sel.appendChild(o);
      }
      sel.value = String(s.id);
      sel.disabled = true;
      sel.title = 'بائع الفاتورة المعلّقة — للتغيير: رجّعها وبيع عادي';
    } else if (sel.disabled) {
      sel.disabled = false; sel.title = '';
    }
  }

  // ───────────────────────────── F4: تعليق السلة ─────────────────────────────
  async function saveCart(items, customerName, customerPhone, paymentMethods) {
    let sellerId = null;
    try { const s = typeof posSelectedSeller === 'function' ? posSelectedSeller() : null; sellerId = s ? s.id : null; } catch (_) {}
    const payload = C.cartToHoldPayload(items, { customerName, customerPhone, paymentMethods, priceMode: posPriceMode, sellerEmployeeId: sellerId });
    const r = await api('held-invoices', { method: 'POST', body: payload });
    refresh();
    return r;
  }

  // ───────────────────────────── نقل localStorage القديم (مرة واحدة) ─────────────────────────────
  async function migrateLegacy() {
    let list;
    try { list = C.readLegacyHolds(localStorage); } catch (_) { return; }
    if (!list.length) {
      try { if (localStorage.getItem(C.LEGACY_KEY) != null) localStorage.removeItem(C.LEGACY_KEY); } catch (_) {}
      return;
    }
    const payload = C.legacyToImportPayload(list, posPriceMode);
    if (!payload.invoices.length) return;
    try {
      const r = await api('held-invoices/legacy-import', { method: 'POST', body: payload });
      const failed = (r.results || []).filter(x => x.error);
      try {
        localStorage.setItem(C.LEGACY_DONE_KEY, new Date().toISOString());
        localStorage.removeItem(C.LEGACY_KEY);
        if (failed.length) localStorage.setItem('pos_held_invoices_failed', JSON.stringify(list.filter(inv => failed.some(f => String(f.legacy_id) === String(inv.id)))));
      } catch (_) {}
      const dropped = (r.dropped_lines || []).length;
      const n = (r.results || []).filter(x => !x.error).length;
      if (n) toast(`اتنقلت ${n} فاتورة معلّقة للنظام الجديد${dropped ? ` (${dropped} صنف مابقاش متاح)` : ''}`, 'info', 5000);
      if (failed.length) console.warn('[HELD] legacy import failures:', failed);
      refresh();
    } catch (e) {
      // الراوت مش جاهز (لسه بيعمل migration) → نسيب المفتاح ونحاول الفتحة الجاية
      console.warn('[HELD] legacy import failed — هنحاول تاني:', e.message);
    }
  }

  // ───────────────────────────── قفل الشفت (§11) ─────────────────────────────
  /** @returns true = كمّل القفل، false = الكاشير رجع */
  async function beforeShiftClose() {
    await refresh();
    const rows = S.rows.filter(r => r.status === 'open' || r.status === 'claimed');
    if (!rows.length) return true;
    const myId = meId();
    const rowHtml = (r) => {
      const otherClaim = r.status === 'claimed' && Number(r.claimed_by_user_id) !== myId;
      const canCancel = !otherClaim || isSupervisor();
      return `<tr data-id="${r.id}">
        <td><b>${esc(r.number)}</b>${r.kind === 'purchase' ? ' <span class="ph-chip-st ph-st-purchase">شراء</span>' : ''}</td>
        <td>${esc(r.seller_employee_name || (r.source === 'mobile' ? 'بائع' : 'محلّي'))}</td>
        <td>${money(r.total)}</td>
        <td class="ph-muted">${C.fmtAge(r.created_at)}</td>
        <td><select class="ph-input ph-sm" data-dec="${r.id}">
          <option value="leave">سيبها</option>
          ${canCancel ? '<option value="cancel">إلغاء</option>' : ''}
        </select></td></tr>`;
    };
    const res = await modal({
      wide: true,
      title: `فيه ${rows.length} فاتورة معلّقة مفتوحة`,
      body: `<div class="ph-muted">«سيبها» = تفضل مفتوحة وتكمّل لحد ما تنتهي. «إلغاء» = الحجز يتفك والبائع يتبلّغ. اللي معاك هترجع للقايمة تلقائياً.</div>
        <table class="ph-table"><thead><tr><th>الرقم</th><th>البائع</th><th>الإجمالي</th><th>عمرها</th><th>القرار</th></tr></thead>
        <tbody>${rows.map(rowHtml).join('')}</tbody></table>`,
      buttons: [
        { id: 'go', label: 'كمّل القفل', cls: 'ph-primary' },
        { id: 'cancelAll', label: 'إلغاء الكل', cls: 'ph-danger-ghost' },
        { id: 'leaveAll', label: 'سيب الكل وكمّل' },
        { id: '__close', label: 'رجوع' },
      ],
      onAction: (act, w) => {
        if (act === 'cancelAll') { w.querySelectorAll('[data-dec]').forEach(s => { if ([...s.options].some(o => o.value === 'cancel')) s.value = 'cancel'; }); return false; }
        const dec = {};
        if (act === 'go') w.querySelectorAll('[data-dec]').forEach(s => { dec[s.dataset.dec] = s.value; });
        return act === 'go' || act === 'leaveAll' ? { dec } : null;
      },
    });
    if (!res) return false;
    const plan = C.shiftClosePlan(rows, res.dec, myId);
    let failed = 0;
    for (const id of plan.cancel) {
      const r = rows.find(x => Number(x.id) === Number(id));
      const ok = await cancelHold(r, { reason: 'shift_close', silent: true });
      if (!ok) failed++;
    }
    for (const id of plan.unclaim) {
      if (S.active && Number(S.active.id) === Number(id)) { if (!S.active.converted) await returnActive({ skipSync: true }); }
      else await unclaim(id);
    }
    if (plan.cancel.length) toast(`اتلغى ${plan.cancel.length - failed} فاتورة معلّقة${failed ? ` (${failed} ماتلغتش)` : ''}`, failed ? 'warning' : 'info');
    await refresh();
    return true;
  }

  // ───────────────────────────── مراجعة طلب الشراء (§12 — راوتات T4) ─────────────────────────────
  async function openPurchaseReview(id) {
    let detail, ctx = null;
    try { detail = await api(`held-invoices/${id}`); }
    catch (e) { toast(C.errorText(e), 'error'); return; }
    try { ctx = await api(`held-purchases/${id}/context`); } catch (_) { ctx = null; }
    const h = detail.held || {};
    let meta = {};
    try { meta = h.purchase_meta ? JSON.parse(h.purchase_meta) : {}; } catch (_) { meta = {}; }
    const dev = [meta.type, meta.model, meta.storage, meta.ram, meta.color].filter(Boolean).join(' ');
    const agreed = Number(meta.agreed_price != null ? meta.agreed_price : h.total) || 0;
    const ctxRows = (list, kind) => (Array.isArray(list) && list.length ? list.slice(0, 3).map(x => {
      const date = String(x.date || x.created_at || x.purchase_date || x.sale_date || '').slice(0, 10);
      const amt = kind === 'p' ? (x.cost ?? x.purchase_cost ?? x.total_cost ?? x.price) : (x.price ?? x.sell_price ?? x.sale_price ?? x.total);
      return `<div class="ph-ctx-row"><span class="ph-muted">${esc(date)}</span><b>${money(amt)}</b>${x.condition ? ` <span class="ph-muted">${esc(x.condition)}</span>` : ''}</div>`;
    }).join('') : '<div class="ph-muted">مفيش</div>');
    const wallets = (typeof paymentWallets !== 'undefined' && Array.isArray(paymentWallets)) ? paymentWallets : [];
    const walletOpts = (type) => wallets.filter(w => !type || w.type === type).map(w => `<option value="${Number(w.id)}" ${w.is_default ? 'selected' : ''}>${esc(w.name || '')}</option>`).join('');
    const field = (label, val) => (val ? `<div class="ph-kv"><span class="ph-muted">${label}</span><span>${esc(val)}</span></div>` : '');
    const res = await modal({
      wide: true,
      title: `🟣 طلب شراء ${esc(h.number)} — ${esc(h.seller_employee_name || 'بائع')}`,
      body: `<div class="ph-grid2">
          <div>
            ${field('الجهاز', dev)}
            ${field('IMEI', [meta.imei1, meta.imei2].filter(Boolean).join(' / '))}
            ${field('الحالة', meta.condition)}
            ${field('البطارية', meta.battery_health ? meta.battery_health + '%' : '')}
            ${field('الكرتونة', meta.has_box == null ? '' : (meta.has_box ? 'موجودة' : 'مش موجودة'))}
            ${field('صاحب الجهاز', [h.customer_name || meta.seller_name, h.customer_phone || meta.seller_phone].filter(Boolean).join(' '))}
            ${field('ملاحظات', meta.notes || h.notes)}
            ${field('السعر المتفق', money(agreed) + ' ج')}
          </div>
          <div class="ph-ctx">
            <div class="ph-ctx-title">آخر أسعار الموديل</div>
            ${ctx ? `<div class="ph-muted">شراء</div>${ctxRows(ctx.last_purchases, 'p')}<div class="ph-muted" style="margin-top:6px">بيع</div>${ctxRows(ctx.last_sales, 's')}` : '<div class="ph-muted">مش متاح</div>'}
          </div>
        </div>
        <div class="ph-form">
          <label>سعر الشراء <input type="number" class="ph-input" id="phPPrice" min="0" step="1" value="${agreed}"></label>
          <label>سعر البيع المتوقع <input type="number" class="ph-input" id="phPExpected" min="0" step="1" placeholder="اختياري"></label>
          <label>الحالة <input type="text" class="ph-input" id="phPCond" value="${esc(meta.condition || '')}"></label>
          <label>الدفع <select class="ph-input" id="phPMethod">
            <option value="cash">💵 كاش</option><option value="mobile_wallet">📱 محفظة</option><option value="bank">🏦 بنك</option></select></label>
          <label>المحفظة <select class="ph-input" id="phPWallet"><option value="">الافتراضية</option>${walletOpts('cash')}</select></label>
        </div>
        <div class="ph-muted">«دفع واستلام» = الجهاز يدخل المخزون + فاتورة شراء + الفلوس تطلع من درجك — مرة واحدة (صلاحية المشتريات).</div>`,
      buttons: [
        { id: 'pay', label: 'دفع واستلام', cls: 'ph-primary' },
        { id: 'cancel', label: 'إلغاء الطلب', cls: 'ph-danger-ghost' },
        { id: '__close', label: 'رجوع' },
      ],
      onOpen: (w) => {
        const m = w.querySelector('#phPMethod'), ws = w.querySelector('#phPWallet');
        m.addEventListener('change', () => { ws.innerHTML = `<option value="">الافتراضية</option>${walletOpts(m.value)}`; });
      },
      onAction: async (act, w) => {
        if (act === 'cancel') return 'cancel';
        if (act !== 'pay') return null;
        const price = Number(w.querySelector('#phPPrice').value);
        if (!(price > 0)) { toast('اكتب سعر الشراء', 'warning'); return false; }
        const body = { price, payment_method: w.querySelector('#phPMethod').value };
        const wid = w.querySelector('#phPWallet').value; if (wid) body.wallet_id = Number(wid);
        const exp = Number(w.querySelector('#phPExpected').value); if (exp > 0) body.expected_price = exp;
        const cond = w.querySelector('#phPCond').value.trim(); if (cond && cond !== (meta.condition || '')) body.condition = cond;
        const ok = await showConfirm(`تدفع ${money(price)} ج من درجك وتستلم الجهاز؟`, 'دفع واستلام', 'رجوع', 'warning');
        if (!ok) return false;
        try {
          const r = await api(`held-purchases/${id}/pay`, { method: 'POST', body });
          SoundFX.play('success');
          toast(`✅ ${h.number} اتنفّذت${r.invoice_number ? ' — فاتورة شراء ' + r.invoice_number : ''}`, 'success', 4500);
          try { typeof loadTodayCashPreview === 'function' && loadTodayCashPreview(); } catch (_) {}
          return 'paid';
        } catch (e) { toast(C.errorText(e), 'error', 5000); return false; }
      },
    });
    if (res === 'cancel') await cancelHold({ id, number: h.number, kind: 'purchase', source: h.source });
    await refresh();
  }

  // ───────────────────────────── التشغيل ─────────────────────────────
  async function init() {
    ensureBanner();
    try { const s = await api('held-settings'); S.settings = Object.assign(S.settings, s); } catch (_) {}
    S.ipc = subscribeIpc();
    await migrateLegacy();
    await refresh();
    schedulePoll();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && S.open) { e.preventDefault(); e.stopPropagation(); closeDrawer(); }
    }, true);
    const n = C.badgeCount(S.counts);
    if (n > 0) toast(`فيه ${n} فاتورة معلّقة مفتوحة (F5)`, 'info', 4000);
  }

  window.PosHeld = {
    init, refresh, openDrawer, closeDrawer, openByQr,
    isActive: () => !!S.active,
    active: () => S.active,
    count: () => C.badgeCount(S.counts),
    list: () => S.rows.slice(),
    renderBadge,
    saveCart, claimIntoCart, cancelHold, unclaim, extend,
    returnActive, convertActive, beforeAtomicCheckout, afterCheckoutSuccess,
    lockedSeller, applySellerLock, beforeShiftClose, openPurchaseReview,
    atomicEligibility: C.atomicEligibility,
    _state: S,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(init, 400));
  else setTimeout(init, 400);
})();

