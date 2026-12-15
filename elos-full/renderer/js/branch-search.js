// ═══════════════════════════════════════════════════════════════════
// js/branch-search.js — 🔍 البحث عن صنف في الفروع التانية + طلبه (المرحلة 2)
// ───────────────────────────────────────────────────────────────────
// كل فرع عنده نسخة قراءة من مخزون الفروع التانية (المزامنة كل دقيقة)، فالبحث
// بيروح لراوت `branch-search` المحلي. «اطلب» بيكتب طلب يملكه فرعنا
// (`branch-requests/create`) — الفرع التاني بيشوفه في تبويب طلبات الفروع
// ويبعت شحنة أو يعتذر (المرحلة 3). الحالة بتتحسب عند السيرفر وقت القراءة.
//
// الاستخدام: <script src="js/branch-search.js"> ثم
//   BranchSearch.mount('#container', { className })   ← زرار يظهر لو فيه فروع تانية
//   BranchSearch.open({ q: 'A54' })                    ← فتح مباشر
// مستقل تماماً (أنماط inline + متغيرات الثيم) عشان يشتغل في المخزون ونقطة البيع.
// ═══════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  if (window.BranchSearch) return;

  const esc = (s) => (window.escapeHtml ? window.escapeHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const toast = (m, t, d) => { if (typeof showToast === 'function') showToast(m, t || 'info', d); else console.log('[BranchSearch]', m); };
  const fmtMoney = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: elosDp() });
  const TYPE_LABEL = { device: 'جهاز', accessory: 'إكسسوار', repair_part: 'قطعة غيار' };
  const STATUS = {
    open:        { label: 'في انتظار الرد', color: '#f59e0b' },
    sent:        { label: 'اتبعت — في الطريق', color: '#3b82f6' },
    received:    { label: 'استلمناها', color: '#10b981' },
    declined:    { label: 'اعتذروا', color: '#ef4444' },
    cancelled:   { label: 'ملغي', color: '#6b7280' },
    unavailable: { label: 'الصنف مش متاح عندهم دلوقتي', color: '#ef4444' },
  };

  async function api(route, opts) {
    const res = await fetch('elos-db://' + route, opts);
    let data = null; try { data = await res.json(); } catch (_) {}
    if (!res.ok) throw new Error((data && data.error) || 'فشل الطلب');
    return data;
  }

  let _otherBranches = null; // cache
  async function otherBranches() {
    if (_otherBranches) return _otherBranches;
    try {
      const [all, cur] = await Promise.all([api('branches'), api('branches/current')]);
      const me = cur && cur.branchId;
      _otherBranches = (Array.isArray(all) ? all : []).filter(b => b.id !== me && b.is_active);
    } catch (_) { _otherBranches = []; }
    return _otherBranches;
  }

  // ── المودال ──────────────────────────────────────────────────────
  let overlay = null, state = { tab: 'search', q: '', type: 'all', items: [], mine: [] };

  function ensureModal() {
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.id = 'branchSearchOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);backdrop-filter:blur(3px);z-index:100000;display:none;align-items:center;justify-content:center;padding:16px;direction:rtl;';
    overlay.innerHTML = `
      <div style="background:var(--card,var(--bg-primary,#fff));color:var(--text-primary,var(--ink,#111));border:1px solid var(--border,#e5e7eb);border-radius:14px;width:min(960px,100%);max-height:92vh;display:flex;flex-direction:column;box-shadow:0 25px 80px rgba(0,0,0,.45);overflow:hidden;">
        <div style="display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--border,#e5e7eb);">
          <span style="font-size:16px;font-weight:800;">🔍 البحث في الفروع</span>
          <span id="bsBranchesNote" style="font-size:12px;color:var(--text-secondary,#6b7280);"></span>
          <span style="flex:1"></span>
          <button type="button" id="bsTabSearch" data-tab="search" style="border:1px solid var(--border,#ddd);background:transparent;color:inherit;border-radius:8px;padding:6px 12px;cursor:pointer;font-weight:700;">بحث</button>
          <button type="button" id="bsTabMine" data-tab="mine" style="border:1px solid var(--border,#ddd);background:transparent;color:inherit;border-radius:8px;padding:6px 12px;cursor:pointer;font-weight:700;">طلباتي <span id="bsMineCount" style="display:none;background:#f59e0b;color:#fff;border-radius:10px;padding:0 7px;font-size:11px;"></span></button>
          <button type="button" id="bsClose" style="border:none;background:rgba(239,68,68,.12);color:#ef4444;border-radius:8px;width:32px;height:32px;cursor:pointer;font-size:18px;">×</button>
        </div>
        <div id="bsSearchPane" style="display:flex;flex-direction:column;min-height:0;flex:1;">
          <div style="display:flex;gap:8px;padding:12px 16px;border-bottom:1px solid var(--border,#e5e7eb);flex-wrap:wrap;">
            <input type="text" id="bsQuery" placeholder="موديل / اسم / IMEI / باركود — حرفين على الأقل" autocomplete="off"
              style="flex:1;min-width:220px;padding:10px 12px;border:1px solid var(--border,#ddd);border-radius:8px;background:var(--bg-secondary,var(--bg-tertiary,transparent));color:inherit;font-size:14px;">
            <select id="bsType" style="padding:10px 12px;border:1px solid var(--border,#ddd);border-radius:8px;background:var(--bg-secondary,transparent);color:inherit;">
              <option value="all">كل الأنواع</option><option value="device">أجهزة</option><option value="accessory">إكسسوارات</option><option value="repair_part">قطع غيار</option>
            </select>
            <button type="button" id="bsGo" style="padding:10px 18px;border:none;border-radius:8px;background:var(--brand,#3b82f6);color:#fff;font-weight:700;cursor:pointer;">بحث</button>
          </div>
          <div id="bsResults" style="overflow:auto;flex:1;padding:8px 16px 16px;"></div>
        </div>
        <div id="bsMinePane" style="display:none;overflow:auto;flex:1;padding:8px 16px 16px;"></div>
        <div style="padding:8px 16px;border-top:1px solid var(--border,#e5e7eb);font-size:11px;color:var(--text-secondary,#6b7280);">
          النتايج من آخر مزامنة (كل دقيقة تقريباً). الطلب مش حجز — الفرع التاني هو اللي بيبعت الشحنة أو يعتذر، وهتشوف الحالة في «طلباتي» وفي صفحة تحويلات الفروع.
        </div>
      </div>`;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('#bsClose').onclick = close;
    overlay.querySelector('#bsGo').onclick = () => search();
    overlay.querySelector('#bsQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    overlay.querySelector('#bsType').onchange = () => search();
    overlay.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => setTab(b.dataset.tab); });
    overlay.querySelector('#bsResults').addEventListener('click', onResultsClick);
    overlay.querySelector('#bsMinePane').addEventListener('click', onMineClick);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && overlay.style.display !== 'none') close(); });
    return overlay;
  }

  function setTab(tab) {
    state.tab = tab;
    const s = overlay.querySelector('#bsSearchPane'), m = overlay.querySelector('#bsMinePane');
    s.style.display = tab === 'search' ? 'flex' : 'none';
    m.style.display = tab === 'mine' ? 'block' : 'none';
    overlay.querySelectorAll('[data-tab]').forEach(b => {
      const on = b.dataset.tab === tab;
      b.style.background = on ? 'var(--brand,#3b82f6)' : 'transparent';
      b.style.color = on ? '#fff' : 'inherit';
    });
    if (tab === 'mine') loadMine();
  }

  async function open(opts) {
    ensureModal();
    const others = await otherBranches();
    overlay.querySelector('#bsBranchesNote').textContent = others.length
      ? `(${others.map(b => b.name).join('، ')})` : '(مفيش فروع تانية نشطة)';
    overlay.style.display = 'flex';
    const q = overlay.querySelector('#bsQuery');
    if (opts && opts.q) q.value = opts.q;
    if (opts && opts.type) overlay.querySelector('#bsType').value = opts.type;
    setTab((opts && opts.tab) || 'search');
    setTimeout(() => q.focus(), 30);
    if (q.value.trim().length >= 2) search();
    loadMine(true);
  }
  function close() { if (overlay) overlay.style.display = 'none'; }

  async function search() {
    const q = overlay.querySelector('#bsQuery').value.trim();
    const type = overlay.querySelector('#bsType').value;
    const box = overlay.querySelector('#bsResults');
    if (q.length < 2) { box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-secondary,#888)">اكتب حرفين على الأقل</div>'; return; }
    box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-secondary,#888)">جاري البحث…</div>';
    try {
      const data = await api(`branch-search?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`);
      state.items = data.items || [];
      renderResults();
    } catch (e) {
      box.innerHTML = `<div style="text-align:center;padding:30px;color:#ef4444">${esc(e.message)}</div>`;
    }
  }

  function renderResults() {
    const box = overlay.querySelector('#bsResults');
    if (!state.items.length) { box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-secondary,#888)">مفيش نتايج في الفروع التانية</div>'; return; }
    const showCost = state.items.some(i => i.cost != null);
    box.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="color:var(--text-secondary,#6b7280);font-size:12px;">
          <th style="text-align:right;padding:8px 6px;">الفرع</th><th style="text-align:right;padding:8px 6px;">الصنف</th>
          <th style="padding:8px 6px;">النوع</th><th style="padding:8px 6px;">المتاح</th><th style="padding:8px 6px;">سعر البيع</th>
          ${showCost ? '<th style="padding:8px 6px;">التكلفة</th>' : ''}<th style="padding:8px 6px;"></th>
        </tr></thead>
        <tbody>${state.items.map((it, i) => `
          <tr style="border-top:1px solid var(--border,#eee);${it.branch_active ? '' : 'opacity:.55'}">
            <td style="padding:8px 6px;font-weight:700;">${esc(it.branch_name)}</td>
            <td style="padding:8px 6px;"><div style="font-weight:600;">${esc(it.name)}</div><div style="font-size:11px;color:var(--text-secondary,#6b7280)">${esc(it.details || '')}${it.imei1 ? ' · IMEI ' + esc(it.imei1) : ''}${it.code ? ' · ' + esc(it.code) : ''}</div></td>
            <td style="padding:8px 6px;text-align:center;">${TYPE_LABEL[it.item_type] || it.item_type}</td>
            <td style="padding:8px 6px;text-align:center;font-weight:700;">${it.available}</td>
            <td style="padding:8px 6px;text-align:center;">${fmtMoney(it.price)}</td>
            ${showCost ? `<td style="padding:8px 6px;text-align:center;color:var(--text-secondary,#6b7280)">${it.cost != null ? fmtMoney(it.cost) : '—'}</td>` : ''}
            <td style="padding:8px 6px;text-align:center;">
              ${it.has_open_request ? '<span style="font-size:11px;color:#f59e0b;font-weight:700;">⏳ عليه طلب مفتوح</span>'
                : `<button type="button" data-req="${i}" style="padding:6px 12px;border:none;border-radius:8px;background:#10b981;color:#fff;font-weight:700;cursor:pointer;">📨 اطلب</button>`}
            </td>
          </tr>`).join('')}
        </tbody></table>`;
  }

  async function onResultsClick(e) {
    const btn = e.target.closest('[data-req]');
    if (!btn) return;
    const it = state.items[Number(btn.dataset.req)];
    if (!it) return;
    let qty = 1, notes = '';
    if (it.item_type !== 'device') {
      const v = prompt(`الكمية المطلوبة من «${it.name}» (المتاح ${it.available}):`, '1');
      if (v === null) return;
      qty = Math.max(1, parseInt(v, 10) || 1);
      if (qty > it.available) { toast(`المتاح عند ${it.branch_name} ${it.available} فقط`, 'error'); return; }
    }
    const n = prompt('ملاحظة للفرع (اختياري) — مثلاً: عميل واقف', '');
    if (n === null) return;
    notes = n.trim();
    btn.disabled = true; btn.textContent = '…';
    try {
      const r = await api('branch-requests/create', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ item_type: it.item_type, item_id: it.item_id, quantity: qty, notes })
      });
      toast(`📨 اتبعت طلب «${r.item_name}» لفرع ${r.to_branch_name} — هيوصلهم مع المزامنة`, 'success', 5000);
      it.has_open_request = 1;
      renderResults();
      loadMine(true);
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false; btn.textContent = '📨 اطلب';
    }
  }

  async function loadMine(silent) {
    try {
      state.mine = await api('branch-requests/outgoing');
    } catch (e) { if (!silent) toast(e.message, 'error'); state.mine = []; }
    const openN = state.mine.filter(r => r.effective_status === 'open' || r.effective_status === 'sent').length;
    const badge = overlay.querySelector('#bsMineCount');
    badge.style.display = openN ? 'inline-block' : 'none'; badge.textContent = openN;
    if (state.tab === 'mine') renderMine();
  }

  function renderMine() {
    const box = overlay.querySelector('#bsMinePane');
    if (!state.mine.length) { box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--text-secondary,#888)">مفيش طلبات من فرعك</div>'; return; }
    box.innerHTML = `
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="color:var(--text-secondary,#6b7280);font-size:12px;">
          <th style="text-align:right;padding:8px 6px;">التاريخ</th><th style="text-align:right;padding:8px 6px;">الصنف</th>
          <th style="text-align:right;padding:8px 6px;">من فرع</th><th style="padding:8px 6px;">الكمية</th><th style="text-align:right;padding:8px 6px;">الحالة</th><th></th>
        </tr></thead>
        <tbody>${state.mine.map(r => {
          const st = STATUS[r.effective_status] || { label: r.effective_status, color: '#6b7280' };
          const extra = r.effective_status === 'declined' && r.reply_reason ? ` — ${esc(r.reply_reason)}` : '';
          return `<tr style="border-top:1px solid var(--border,#eee);">
            <td style="padding:8px 6px;white-space:nowrap;font-size:12px;">${esc((r.created_at || '').slice(0, 16))}</td>
            <td style="padding:8px 6px;"><div style="font-weight:600;">${esc(r.item_name)}</div><div style="font-size:11px;color:var(--text-secondary,#6b7280)">${esc(r.item_details || '')}${r.notes ? ' · ' + esc(r.notes) : ''}</div></td>
            <td style="padding:8px 6px;">${esc(r.to_branch_name || r.to_branch_id)}</td>
            <td style="padding:8px 6px;text-align:center;">${r.quantity}</td>
            <td style="padding:8px 6px;"><span style="color:${st.color};font-weight:700;">${st.label}</span><span style="font-size:11px;color:var(--text-secondary,#6b7280)">${extra}</span></td>
            <td style="padding:8px 6px;text-align:center;">${r.effective_status === 'open' || r.effective_status === 'unavailable'
              ? `<button type="button" data-cancel="${r.id}" style="padding:5px 10px;border:1px solid #ef4444;border-radius:8px;background:transparent;color:#ef4444;cursor:pointer;font-size:12px;">إلغاء</button>` : ''}</td>
          </tr>`; }).join('')}
        </tbody></table>`;
  }

  async function onMineClick(e) {
    const btn = e.target.closest('[data-cancel]');
    if (!btn) return;
    const ok = typeof showConfirm === 'function' ? await showConfirm('إلغاء الطلب ده؟', 'إلغاء الطلب', 'رجوع', 'warning') : confirm('إلغاء الطلب؟');
    if (!ok) return;
    try {
      await api(`branch-requests/${btn.dataset.cancel}/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      toast('اتلغى الطلب', 'success');
      loadMine();
      if (state.items.length) search();
    } catch (err) { toast(err.message, 'error'); }
  }

  // ── الزرار: بيظهر بس لو فيه فروع تانية نشطة ────────────────────
  async function mount(selector, opts) {
    const host = typeof selector === 'string' ? document.querySelector(selector) : selector;
    if (!host || host.querySelector('.branch-search-btn')) return null;
    const others = await otherBranches();
    if (!others.length) return null;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'branch-search-btn ' + ((opts && opts.className) || '');
    btn.title = 'ابحث عن صنف عند الفروع التانية واطلبه';
    btn.innerHTML = (opts && opts.html) || '🔍 <span>في الفروع</span>';
    if (opts && opts.style) btn.style.cssText = opts.style;
    btn.onclick = () => open(opts && opts.open);
    if (opts && opts.prepend) host.prepend(btn); else host.appendChild(btn);
    return btn;
  }

  window.BranchSearch = { open, close, mount, refresh: () => { _otherBranches = null; } };
})();

