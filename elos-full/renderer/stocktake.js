/**
 * Stocktake Management - ELOS Accounting (Redesigned)
 * نظام الجرد المبسط
 */
(function() {
  'use strict';

  const API = 'elos-db://';

  // ════════════════════════════════════════
  // STATE
  // ════════════════════════════════════════
  let state = {
    stocktakes: [],
    warehouses: [],
    currentStocktake: null,
    currentItems: [],
    countingFilter: 'uncounted',
    countingSearch: '',
    pendingAction: null,  // { type, id, stocktakeNo }
    saveTimers: {},
  };

  // ════════════════════════════════════════
  // INIT
  // ════════════════════════════════════════
  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    setupEventListeners();
    setupBackButton();
    await Promise.all([loadWarehouses(), loadStocktakes()]);
    hideLoading();
    applyIncomingWarehouse();
  }

  // جاي من زرار «جرد المخزن ده» في صفحة مخزن — بنختار المخزن مقدمًا
  // ونفتح المودال، فالمستخدم مايختارش من قائمة وهو أصلاً واقف جوه المخزن.
  function applyIncomingWarehouse() {
    const p = new URLSearchParams(location.search);
    const wid = p.get('warehouse_id');
    if (!wid) return;

    const sel = q('#newWarehouse');
    if (sel && [...sel.options].some(o => o.value === String(wid))) {
      sel.value = String(wid);
    }
    // نفلتر القائمة على المخزن ده كمان عشان يشوف جرداته السابقة
    const filter = q('#filterWarehouse');
    if (filter && [...filter.options].some(o => o.value === String(wid))) {
      filter.value = String(wid);
      renderList();
    }
    if (p.get('autostart') === '1') openModal('newStocktakeModal');
  }

  function hideLoading() {
    const el = document.getElementById('loadingOverlay');
    if (el) el.classList.add('hidden');
  }

  // ════════════════════════════════════════
  // EVENT LISTENERS
  // ════════════════════════════════════════
  function setupEventListeners() {
    // List View
    q('#btnRefresh')?.addEventListener('click', loadStocktakes);
    q('#btnNewStocktake')?.addEventListener('click', () => openModal('newStocktakeModal'));
    q('#btnNewStocktakeEmpty')?.addEventListener('click', () => openModal('newStocktakeModal'));
    q('#btnCreateStocktake')?.addEventListener('click', createStocktake);

    // Filters
    q('#searchInput')?.addEventListener('input', debounce(renderList, 300));
    q('#filterStatus')?.addEventListener('change', renderList);
    q('#filterWarehouse')?.addEventListener('change', renderList);

    // Counting View
    q('#btnBackToList')?.addEventListener('click', backToList);
    q('#btnCompleteCounting')?.addEventListener('click', openCompleteModal);
    q('#btnCancelStocktake')?.addEventListener('click', cancelStocktake);
    q('#barcodeInput')?.addEventListener('keypress', e => { if (e.key === 'Enter') scanBarcode(); });

    // Counting filters
    document.querySelectorAll('.st-filter-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.st-filter-toggle').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        state.countingFilter = btn.dataset.filter;
        renderCards();
      });
    });
    q('#countSearchInput')?.addEventListener('input', debounce(() => {
      state.countingSearch = q('#countSearchInput').value.trim().toLowerCase();
      renderCards();
    }, 300));

    // Confirm action
    q('#btnConfirmAction')?.addEventListener('click', executeConfirmedAction);

    // Complete
    q('#btnConfirmComplete')?.addEventListener('click', confirmComplete);

    // Partial commit (ترحيل المعدود فقط بدون إنهاء الجرد)
    q('#btnCommitCounted')?.addEventListener('click', openCommitCountedModal);
    q('#btnConfirmCommitCounted')?.addEventListener('click', confirmCommitCounted);

    // Modal close buttons
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => closeModal(btn.dataset.close));
    });
    document.querySelectorAll('.st-modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', e => {
        if (e.target === overlay) overlay.classList.remove('active');
      });
    });
  }

  function setupBackButton() {
    q('#backBtn')?.addEventListener('click', e => {
      e.preventDefault();
      if (window.parent?.router) window.parent.router.navigate('warehouses');
      else window.location.href = 'app.html';
    });
  }

  // ════════════════════════════════════════
  // API HELPERS
  // ════════════════════════════════════════
  async function api(path, opts = {}) {
    const res = await fetch(API + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', ...opts.headers },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || data.message || 'خطأ في الطلب');
    return data;
  }

  // ════════════════════════════════════════
  // WAREHOUSES
  // ════════════════════════════════════════
  async function loadWarehouses() {
    try {
      const res = await api('warehouses');
      state.warehouses = (res.warehouses || res || []).filter(w => w.is_active);

      // Populate selects
      const options = state.warehouses.map(w => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
      const filterSel = q('#filterWarehouse');
      if (filterSel) filterSel.innerHTML = '<option value="">كل المخازن</option>' + options;
      const newSel = q('#newWarehouse');
      if (newSel) newSel.innerHTML = '<option value="">-- اختر المخزن --</option>' + options;
    } catch (e) {
      console.error('[STOCKTAKE] loadWarehouses error:', e);
    }
  }

  // ════════════════════════════════════════
  // STOCKTAKES LIST
  // ════════════════════════════════════════
  async function loadStocktakes() {
    try {
      const data = await api('stocktakes?limit=200');
      state.stocktakes = data.stocktakes || [];
      renderList();
    } catch (e) {
      console.error('[STOCKTAKE] loadStocktakes error:', e);
      toast('فشل تحميل قائمة الجرد', 'error');
    }
  }

  function renderList() {
    const search = (q('#searchInput')?.value || '').toLowerCase();
    const statusFilter = q('#filterStatus')?.value || '';
    const whFilter = q('#filterWarehouse')?.value || '';

    let filtered = state.stocktakes.filter(s => {
      if (statusFilter && s.status !== statusFilter) return false;
      if (whFilter && String(s.warehouse_id) !== whFilter) return false;
      if (search) {
        const hay = `${s.stocktake_no} ${s.warehouse_name || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    // Stats
    const inProgress = state.stocktakes.filter(s => s.status === 'in_progress').length;
    const completed = state.stocktakes.filter(s => s.status === 'completed').length;
    q('#statInProgress').textContent = inProgress;
    q('#statCompleted').textContent = completed;

    const tbody = q('#stocktakeTableBody');
    const emptyEl = q('#emptyState');
    const tableEl = q('#stocktakeTable');

    if (filtered.length === 0) {
      tbody.innerHTML = '';
      emptyEl.style.display = '';
      tableEl.style.display = 'none';
      return;
    }

    emptyEl.style.display = 'none';
    tableEl.style.display = '';

    tbody.innerHTML = filtered.map(s => {
      const pct = s.total_items > 0 ? Math.round((s.counted_items / s.total_items) * 100) : 0;
      const statusBadge = s.status === 'in_progress'
        ? '<span class="st-badge st-badge-progress">⏳ جاري</span>'
        : s.status === 'completed'
        ? '<span class="st-badge st-badge-completed">✅ مكتمل</span>'
        : '<span class="st-badge st-badge-cancelled">✕ ملغي</span>';

      const date = s.created_at ? new Date(s.created_at).toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' }) : '-';

      let actions = '';
      if (s.status === 'in_progress') {
        actions += `<button class="st-action-btn st-action-continue" onclick="window._st.enterCounting(${s.id})">متابعة ▶</button> `;
        actions += `<button class="st-action-btn st-action-delete" onclick="window._st.confirmAction('delete', ${s.id}, '${esc(s.stocktake_no)}')">حذف</button>`;
      } else if (s.status === 'completed') {
        actions += `<button class="st-action-btn st-action-view" onclick="window._st.viewReport(${s.id})">التقرير 📊</button>`;
      } else if (s.status === 'cancelled') {
        actions += `<button class="st-action-btn st-action-continue" onclick="window._st.confirmAction('reopen', ${s.id}, '${esc(s.stocktake_no)}')">إعادة فتح ↺</button> `;
        actions += `<button class="st-action-btn st-action-delete" onclick="window._st.confirmAction('delete', ${s.id}, '${esc(s.stocktake_no)}')">حذف</button>`;
      }

      return `<tr>
        <td style="font-weight:600; font-family:monospace;">${esc(s.stocktake_no)}</td>
        <td>${esc(s.warehouse_name || '-')}</td>
        <td>${statusBadge}</td>
        <td>
          <div class="st-progress-mini">
            <div class="st-progress-mini-bar"><div class="st-progress-mini-fill" style="width:${pct}%"></div></div>
            <span class="st-progress-mini-text">${s.counted_items || 0}/${s.total_items || 0}</span>
          </div>
        </td>
        <td>${date}</td>
        <td>${actions}</td>
      </tr>`;
    }).join('');
  }

  // ════════════════════════════════════════
  // CREATE STOCKTAKE
  // ════════════════════════════════════════
  async function createStocktake() {
    const warehouseId = q('#newWarehouse')?.value;
    if (!warehouseId) { toast('اختر المخزن', 'warning'); return; }

    const btn = q('#btnCreateStocktake');
    btn.disabled = true; btn.textContent = 'جاري الإنشاء...';

    try {
      const result = await api('stocktakes', {
        method: 'POST',
        body: { warehouse_id: parseInt(warehouseId) }
      });

      closeModal('newStocktakeModal');
      toast(`تم إنشاء الجرد بنجاح (${result.total_items} صنف)`, 'success');
      await loadStocktakes();
      enterCounting(result.stocktake_id);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      btn.disabled = false; btn.textContent = 'ابدأ الجرد';
    }
  }

  // ════════════════════════════════════════
  // COUNTING VIEW
  // ════════════════════════════════════════
  async function enterCounting(stocktakeId) {
    try {
      const [stocktake, itemsData] = await Promise.all([
        api(`stocktakes/${stocktakeId}`),
        api(`stocktakes/${stocktakeId}/items`)
      ]);

      state.currentStocktake = stocktake;
      state.currentItems = itemsData.items || [];
      state.countingFilter = 'uncounted';
      state.countingSearch = '';
      state.scanOrder = [];

      // Reset filter UI
      document.querySelectorAll('.st-filter-toggle').forEach(b => b.classList.remove('active'));
      document.querySelector('[data-filter="uncounted"]')?.classList.add('active');
      const searchInput = q('#countSearchInput');
      if (searchInput) searchInput.value = '';

      // Update header
      q('#countingTitle').textContent = `جرد: ${esc(stocktake.warehouse_name || '-')}`;
      q('#countingStocktakeNo').textContent = stocktake.stocktake_no;

      // Show counting view
      q('#listView').style.display = 'none';
      q('#countingView').style.display = 'block';

      // Check if completed/cancelled -> read-only
      const readOnly = stocktake.status === 'completed' || stocktake.status === 'cancelled';
      q('#btnCompleteCounting').style.display = readOnly ? 'none' : '';
      q('#btnCancelStocktake').style.display = readOnly ? 'none' : '';

      renderCards();
      updateProgress();
      updateFloatSummary();

      // Focus barcode input
      if (!readOnly) setTimeout(() => q('#barcodeInput')?.focus(), 200);
    } catch (e) {
      toast('فشل تحميل بيانات الجرد: ' + e.message, 'error');
    }
  }

  function renderCards() {
    const items = getFilteredItems();
    const grid = q('#cardsGrid');
    const readOnly = state.currentStocktake?.status === 'completed' || state.currentStocktake?.status === 'cancelled';

    q('#filterCount').textContent = `${items.length} صنف`;

    if (items.length === 0) {
      grid.innerHTML = `<div class="st-empty" style="grid-column: 1/-1;">
        <div class="st-empty-icon">${state.countingFilter === 'uncounted' ? '🎉' : '📦'}</div>
        <div class="st-empty-text">${state.countingFilter === 'uncounted' ? 'تم جرد كل الأصناف!' : 'لا توجد أصناف'}</div>
      </div>`;
      return;
    }

    grid.innerHTML = items.map(item => {
      const counted = item.counted_quantity !== null && item.counted_quantity !== undefined;
      const committed = !!item.committed_at;
      const variance = counted ? item.counted_quantity - item.system_quantity : null;

      let cardClass = 'st-card';
      let badgeHtml = '';
      if (counted) {
        if (variance > 0) {
          cardClass += ' st-card-surplus';
          badgeHtml = `<span class="st-variance-badge surplus">+${variance}</span>`;
        } else if (variance < 0) {
          cardClass += ' st-card-deficit';
          badgeHtml = `<span class="st-variance-badge deficit">${variance}</span>`;
        } else {
          cardClass += ' st-card-matched';
          badgeHtml = `<span class="st-variance-badge matched">مطابق ✓</span>`;
        }
      }
      if (committed) {
        badgeHtml += `<span class="st-variance-badge" style="background:#16a34a;color:#fff;margin-right:0.25rem;">✅ مُرحَّل</span>`;
      }

      const inputClass = counted ? 'st-card-actual-input counted' : 'st-card-actual-input';
      const inputValue = counted ? item.counted_quantity : '';
      const disabled = (readOnly || committed) ? 'disabled' : '';

      if (state.scanOrder?.[0] === item.id) cardClass += ' st-card-last';

      return `<div class="${cardClass}" data-item-id="${item.id}" id="card-${item.id}">
        <div class="st-card-header">
          <div>
            <div class="st-card-name">${esc(item.item_name || '-')}</div>
            <div class="st-card-barcode">${esc(item.barcode || '-')}</div>
          </div>
          ${badgeHtml}
        </div>
        <div class="st-card-body">
          <div class="st-card-system">
            <div class="st-card-system-label">كمية النظام</div>
            <div class="st-card-system-value">${item.system_quantity}</div>
          </div>
          <div class="st-card-arrow">←</div>
          <div class="st-card-actual">
            <div class="st-card-actual-label">الكمية الفعلية</div>
            <input type="number" class="${inputClass}" value="${inputValue}" min="0"
              data-item-id="${item.id}" ${disabled}
              onchange="window._st.onCountChange(${item.id}, this.value)"
              onfocus="this.select()">
          </div>
        </div>
      </div>`;
    }).join('');
  }

  function getFilteredItems() {
    let items = state.currentItems;
    const filter = state.countingFilter;
    const search = state.countingSearch;

    if (filter === 'uncounted') {
      items = items.filter(i => i.counted_quantity === null || i.counted_quantity === undefined);
    } else if (filter === 'counted') {
      items = items.filter(i => i.counted_quantity !== null && i.counted_quantity !== undefined);
    } else if (filter === 'variance') {
      items = items.filter(i => i.counted_quantity !== null && i.counted_quantity !== undefined && i.counted_quantity !== i.system_quantity);
    }

    if (search) {
      items = items.filter(i => {
        const hay = `${i.item_name || ''} ${i.barcode || ''} ${i.alt_codes || ''}`.toLowerCase();
        return hay.includes(search);
      });
    }

    // اللي اتمسح بالسكانر يطلع الأول (الأحدث فوق)، والباقي على ترتيبه
    const order = state.scanOrder || [];
    if (order.length) {
      const rank = new Map(order.map((id, idx) => [id, idx]));
      items = [...items].sort((a, b) => (rank.has(a.id) ? rank.get(a.id) : Infinity) - (rank.has(b.id) ? rank.get(b.id) : Infinity));
    }

    return items;
  }

  function updateProgress() {
    const total = state.currentItems.length;
    const counted = state.currentItems.filter(i => i.counted_quantity !== null && i.counted_quantity !== undefined).length;
    const pct = total > 0 ? Math.round((counted / total) * 100) : 0;

    q('#progressText').textContent = `${counted} / ${total}`;
    q('#progressPct').textContent = `(${pct}%)`;

    const fill = q('#progressFill');
    fill.style.width = `${pct}%`;
    fill.className = 'st-progress-fill' + (pct < 25 ? ' low' : pct < 75 ? ' mid' : ' high');
  }

  function updateFloatSummary() {
    const items = state.currentItems;
    const total = items.length;
    const counted = items.filter(i => i.counted_quantity !== null && i.counted_quantity !== undefined).length;
    const surplus = items.filter(i => i.counted_quantity !== null && i.counted_quantity > i.system_quantity).length;
    const deficit = items.filter(i => i.counted_quantity !== null && i.counted_quantity < i.system_quantity).length;
    const varianceValue = items.reduce((sum, i) => {
      if (i.counted_quantity !== null && i.counted_quantity !== undefined) {
        return sum + ((i.counted_quantity - i.system_quantity) * (i.unit_cost || 0));
      }
      return sum;
    }, 0);

    q('#floatCounted').textContent = `${counted} / ${total}`;
    q('#floatSurplus').textContent = surplus;
    q('#floatDeficit').textContent = deficit;
    q('#floatVarianceValue').textContent = fmtNum(Math.abs(varianceValue)) + ' ج.م';
    q('#floatVarianceValue').style.color = varianceValue < 0 ? 'var(--ds-danger)' : varianceValue > 0 ? 'var(--ds-success)' : 'var(--ds-text-secondary)';
  }

  // ════════════════════════════════════════
  // BARCODE SCANNING
  // ════════════════════════════════════════
  async function scanBarcode() {
    const input = q('#barcodeInput');
    const barcode = input.value.trim();
    if (!barcode || !state.currentStocktake) return;

    input.value = '';
    input.focus();

    try {
      const result = await api(`stocktakes/${state.currentStocktake.id}/count`, {
        method: 'POST',
        body: { barcode }
      });

      // Update local state
      const item = state.currentItems.find(i => i.id === result.item_id);
      if (item) {
        item.counted_quantity = result.counted_quantity;
        item.counted_at = new Date().toISOString();
      }

      // الكارت اللي اتمسح يطلع أول الشبكة ويتعلّم «آخر مسح»
      state.scanOrder = [result.item_id, ...(state.scanOrder || []).filter(id => id !== result.item_id)];
      document.querySelectorAll('#cardsGrid .st-card-last').forEach(c => c.classList.remove('st-card-last'));

      // Flash the card
      const card = document.getElementById(`card-${result.item_id}`);
      if (card) {
        const grid = q('#cardsGrid');
        if (grid.firstElementChild !== card) grid.prepend(card);
        card.classList.remove('flash');
        void card.offsetWidth; // Force reflow
        card.classList.add('flash', 'st-card-last');

        // Update card content
        renderSingleCard(result.item_id);
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        // Card might not be visible (filtered out), re-render
        renderCards();
      }

      updateProgress();
      updateFloatSummary();
      showSaveIndicator();

      // Play success sound
      if (typeof playSound === 'function') playSound('success');
      toast(`${esc(result.item_name)} → ${result.counted_quantity}`, 'success');
    } catch (e) {
      if (typeof playSound === 'function') playSound('error');
      toast(e.message, 'error');
    }
  }

  // ════════════════════════════════════════
  // MANUAL COUNT
  // ════════════════════════════════════════
  function onCountChange(itemId, value) {
    const countedQty = value === '' ? null : parseInt(value);

    // Update local state immediately
    const item = state.currentItems.find(i => i.id === itemId);
    if (item) {
      item.counted_quantity = countedQty;
    }

    // Debounced save to server
    clearTimeout(state.saveTimers[itemId]);
    state.saveTimers[itemId] = setTimeout(() => saveItemCount(itemId, countedQty), 500);

    // Update card appearance
    renderSingleCard(itemId);
    updateProgress();
    updateFloatSummary();
  }

  async function saveItemCount(itemId, countedQty) {
    if (!state.currentStocktake) return;
    try {
      await api(`stocktakes/${state.currentStocktake.id}/items/${itemId}`, {
        method: 'PUT',
        body: { counted_quantity: countedQty }
      });
      showSaveIndicator();
    } catch (e) {
      toast('فشل حفظ الكمية: ' + e.message, 'error');
    }
  }

  function renderSingleCard(itemId) {
    const card = document.getElementById(`card-${itemId}`);
    if (!card) return;

    const item = state.currentItems.find(i => i.id === itemId);
    if (!item) return;

    const counted = item.counted_quantity !== null && item.counted_quantity !== undefined;
    const variance = counted ? item.counted_quantity - item.system_quantity : null;

    // Update card class
    card.className = 'st-card' +
      (counted && variance > 0 ? ' st-card-surplus' : '') +
      (counted && variance < 0 ? ' st-card-deficit' : '') +
      (counted && variance === 0 ? ' st-card-matched' : '') +
      (card.classList.contains('flash') ? ' flash' : '') +
      (card.classList.contains('st-card-last') ? ' st-card-last' : '');

    // Update badge
    const headerDiv = card.querySelector('.st-card-header');
    const existingBadge = headerDiv.querySelector('.st-variance-badge');
    if (existingBadge) existingBadge.remove();

    if (counted) {
      const badge = document.createElement('span');
      badge.className = 'st-variance-badge ' +
        (variance > 0 ? 'surplus' : variance < 0 ? 'deficit' : 'matched');
      badge.textContent = variance > 0 ? `+${variance}` : variance < 0 ? `${variance}` : 'مطابق ✓';
      headerDiv.appendChild(badge);
    }

    // Update input
    const input = card.querySelector('.st-card-actual-input');
    if (input) {
      input.className = counted ? 'st-card-actual-input counted' : 'st-card-actual-input';
      if (input !== document.activeElement) {
        input.value = counted ? item.counted_quantity : '';
      }
    }
  }

  function showSaveIndicator() {
    const el = q('#saveIndicator');
    if (!el) return;
    el.classList.add('visible');
    setTimeout(() => el.classList.remove('visible'), 2000);
  }

  // ════════════════════════════════════════
  // COMPLETE STOCKTAKE
  // ════════════════════════════════════════
  async function openCompleteModal() {
    if (!state.currentStocktake) return;

    const items = state.currentItems;
    const total = items.length;
    const counted = items.filter(i => i.counted_quantity !== null && i.counted_quantity !== undefined).length;
    const uncounted = total - counted;

    const matched = items.filter(i => i.counted_quantity !== null && i.counted_quantity === i.system_quantity).length;
    const surplusItems = items.filter(i => i.counted_quantity !== null && i.counted_quantity > i.system_quantity);
    const deficitItems = items.filter(i => i.counted_quantity !== null && i.counted_quantity < i.system_quantity);

    const surplusValue = surplusItems.reduce((s, i) => s + ((i.counted_quantity - i.system_quantity) * (i.unit_cost || 0)), 0);
    const deficitValue = deficitItems.reduce((s, i) => s + ((i.system_quantity - i.counted_quantity) * (i.unit_cost || 0)), 0);

    let html = '';

    // Stats
    html += `<div class="st-report-stats">
      <div class="st-report-stat"><div class="st-report-stat-value">${total}</div><div class="st-report-stat-label">إجمالي</div></div>
      <div class="st-report-stat"><div class="st-report-stat-value" style="color:var(--ds-brand)">${counted}</div><div class="st-report-stat-label">تم جردها</div></div>
      <div class="st-report-stat"><div class="st-report-stat-value" style="color:var(--ds-text-secondary)">${matched}</div><div class="st-report-stat-label">مطابق</div></div>
      <div class="st-report-stat"><div class="st-report-stat-value" style="color:var(--ds-success)">${surplusItems.length}</div><div class="st-report-stat-label">زيادة</div></div>
      <div class="st-report-stat"><div class="st-report-stat-value" style="color:var(--ds-danger)">${deficitItems.length}</div><div class="st-report-stat-label">نقص</div></div>
    </div>`;

    // Uncounted warning
    if (uncounted > 0) {
      html += `<div class="st-warning-banner" id="uncountedWarning">
        <span>⚠️</span>
        <span>هناك ${uncounted} صنف لم يتم جردها</span>
        <button class="st-btn st-btn-primary" style="margin-right:auto; padding:0.3rem 0.75rem; font-size:0.8rem;" onclick="window._st.zeroUncounted()">اعتبرها صفر</button>
      </div>`;
    }

    // Deficit section
    if (deficitItems.length > 0) {
      html += `<div class="st-report-section">
        <div class="st-report-section-header deficit">⚠️ نقص (${deficitItems.length} صنف) — قيمة: ${fmtNum(deficitValue)} ج.م</div>
        <table class="st-report-table">
          <thead><tr><th>الصنف</th><th>الباركود</th><th>نظام</th><th>فعلي</th><th>الفرق</th></tr></thead>
          <tbody>${deficitItems.map(i => `<tr>
            <td>${esc(i.item_name)}</td><td style="font-family:monospace">${esc(i.barcode || '-')}</td>
            <td>${i.system_quantity}</td><td>${i.counted_quantity}</td>
            <td style="color:var(--ds-danger);font-weight:600">${i.counted_quantity - i.system_quantity}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>`;
    }

    // Surplus section
    if (surplusItems.length > 0) {
      html += `<div class="st-report-section">
        <div class="st-report-section-header surplus">✅ زيادة (${surplusItems.length} صنف) — قيمة: ${fmtNum(surplusValue)} ج.م</div>
        <table class="st-report-table">
          <thead><tr><th>الصنف</th><th>الباركود</th><th>نظام</th><th>فعلي</th><th>الفرق</th></tr></thead>
          <tbody>${surplusItems.map(i => `<tr>
            <td>${esc(i.item_name)}</td><td style="font-family:monospace">${esc(i.barcode || '-')}</td>
            <td>${i.system_quantity}</td><td>${i.counted_quantity}</td>
            <td style="color:var(--ds-success);font-weight:600">+${i.counted_quantity - i.system_quantity}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>`;
    }

    const hasVariance = deficitItems.length > 0 || surplusItems.length > 0;

    if (!hasVariance && uncounted === 0) {
      html += `<div class="st-empty" style="padding:2rem;"><div class="st-empty-icon">🎉</div><div class="st-empty-text">كل الأصناف مطابقة! لا توجد فروقات.</div></div>`;
    }

    // Reason - مطلوب فقط لو فيه فروقات
    if (hasVariance) {
      html += `<div class="st-form-group" style="margin-top:1rem;">
        <label class="st-form-label">سبب التعديل *</label>
        <textarea id="completeReason" class="st-form-textarea" placeholder="جرد دوري / تسوية مخزن..." required></textarea>
      </div>`;
    }

    q('#completeModalBody').innerHTML = html;

    // Disable confirm if uncounted
    q('#btnConfirmComplete').disabled = uncounted > 0;

    openModal('completeModal');
  }

  async function zeroUncounted() {
    if (!state.currentStocktake) return;
    try {
      const result = await api(`stocktakes/${state.currentStocktake.id}/zero-uncounted`, { method: 'POST' });
      toast(`تم تصفير ${result.zeroed_count} صنف`, 'success');

      // Update local state
      state.currentItems.forEach(i => {
        if (i.counted_quantity === null || i.counted_quantity === undefined) {
          i.counted_quantity = 0;
        }
      });

      updateProgress();
      updateFloatSummary();
      renderCards();

      // Re-open the complete modal with updated data
      openCompleteModal();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  // ════════════════════════════════════════
  // PARTIAL COMMIT (ترحيل المعدود بدون إنهاء)
  // ════════════════════════════════════════
  function openCommitCountedModal() {
    if (!state.currentStocktake) return;
    if (state.currentStocktake.status !== 'in_progress') {
      toast('لا يمكن الترحيل في جرد منتهي', 'warning');
      return;
    }

    // الأصناف المعدوده اللي لسه ما اترحلتش
    const pending = state.currentItems.filter(i =>
      i.counted_quantity !== null && i.counted_quantity !== undefined && !i.committed_at
    );

    if (pending.length === 0) {
      toast('لا توجد أصناف معدوده للترحيل', 'info');
      return;
    }

    const withVariance = pending.filter(i => i.counted_quantity !== i.system_quantity);
    const surplus = pending.filter(i => i.counted_quantity > i.system_quantity).length;
    const deficit = pending.filter(i => i.counted_quantity < i.system_quantity).length;
    const matched = pending.length - surplus - deficit;

    let html = `<div style="text-align:center; padding:0.5rem;">
      <div style="font-size:1.1rem; margin-bottom:1rem;">
        هترحّل <strong style="color:var(--ds-brand)">${pending.length}</strong> صنف معدود الآن إلى المخزن
      </div>
      <div style="display:flex; gap:0.5rem; justify-content:center; flex-wrap:wrap; margin-bottom:1rem;">
        ${matched ? `<span class="st-badge" style="background:#dcfce7;color:#16a34a;padding:0.25rem 0.75rem;border-radius:9999px;">${matched} مطابق</span>` : ''}
        ${surplus ? `<span class="st-badge" style="background:#dbeafe;color:#2563eb;padding:0.25rem 0.75rem;border-radius:9999px;">${surplus} زياده</span>` : ''}
        ${deficit ? `<span class="st-badge" style="background:#fee2e2;color:#dc2626;padding:0.25rem 0.75rem;border-radius:9999px;">${deficit} عجز</span>` : ''}
      </div>
      <div style="background:#fef3c7;border-right:4px solid #f59e0b;padding:0.75rem;border-radius:6px;text-align:right;font-size:0.85rem;color:#92400e;margin-bottom:1rem;">
        ⚠️ بعد الترحيل ما تقدرش تعدّل الكميات دي. يمكنك إكمال جرد باقي الأصناف لاحقاً.
      </div>`;

    if (withVariance.length > 0) {
      html += `<div class="st-form-group" style="text-align:right;">
        <label class="st-form-label">سبب التعديل *</label>
        <textarea id="commitCountedReason" class="st-form-textarea" placeholder="جرد دوري - دفعه يوم..." required></textarea>
      </div>`;
    }

    html += `</div>`;

    q('#commitCountedModalBody').innerHTML = html;
    openModal('commitCountedModal');
  }

  async function confirmCommitCounted() {
    if (!state.currentStocktake) return;

    const reasonEl = q('#commitCountedReason');
    const reason = reasonEl ? reasonEl.value.trim() : '';
    if (reasonEl && !reason) {
      toast('أدخل سبب التعديل', 'warning');
      return;
    }

    const btn = q('#btnConfirmCommitCounted');
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = 'جاري الترحيل...';

    try {
      const result = await api(`stocktakes/${state.currentStocktake.id}/commit-counted`, {
        method: 'POST',
        body: { reason: reason || 'جرد جزئي' }
      });

      try { window.notifyStockChanged?.('stocktake'); } catch (e) {}
      toast(result.message || 'تم الترحيل ✅', 'success');
      closeModal('commitCountedModal');

      // إعادة تحميل الأصناف والإحصائيات
      const itemsData = await api(`stocktakes/${state.currentStocktake.id}/items`);
      state.currentItems = itemsData.items || [];
      renderCards();
      updateProgress();
      updateFloatSummary();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function confirmComplete() {
    const reasonEl = q('#completeReason');
    const reason = reasonEl ? reasonEl.value.trim() : 'جرد مطابق';
    if (reasonEl && !reason) { toast('أدخل سبب التعديل', 'warning'); return; }
    if (!state.currentStocktake) return;

    const btn = q('#btnConfirmComplete');
    btn.disabled = true; btn.textContent = 'جاري الترحيل...';

    try {
      await api(`stocktakes/${state.currentStocktake.id}/complete`, {
        method: 'POST',
        body: { reason }
      });

      try { window.notifyStockChanged?.('stocktake'); } catch (e) {}
      toast('تم ترحيل الجرد بنجاح ✅', 'success');
      closeModal('completeModal');
      backToList();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      btn.disabled = false; btn.textContent = '✅ تأكيد وترحيل';
    }
  }

  // ════════════════════════════════════════
  // VIEW COMPLETED REPORT
  // ════════════════════════════════════════
  async function viewReport(stocktakeId) {
    try {
      state.currentStocktake = await api(`stocktakes/${stocktakeId}`);
      const itemsData = await api(`stocktakes/${stocktakeId}/items`);
      state.currentItems = itemsData.items || [];

      // Use the completion modal as read-only report
      openCompleteModal();

      // Hide confirm button, show only print
      q('#btnConfirmComplete').style.display = 'none';
      const reasonField = q('#completeReason');
      if (reasonField) reasonField.parentElement.style.display = 'none';
    } catch (e) {
      toast('فشل تحميل التقرير: ' + e.message, 'error');
    }
  }

  // ════════════════════════════════════════
  // CANCEL / DELETE
  // ════════════════════════════════════════
  function cancelStocktake() {
    if (!state.currentStocktake) return;
    confirmAction('cancel', state.currentStocktake.id, state.currentStocktake.stocktake_no);
  }

  function confirmAction(type, id, stocktakeNo) {
    state.pendingAction = { type, id, stocktakeNo };
    const msg = type === 'delete'
      ? `هل تريد حذف الجرد ${stocktakeNo}؟ هذا لا يمكن التراجع عنه.`
      : type === 'reopen'
      ? `إعادة فتح الجرد ${stocktakeNo} عشان تكمّل العد؟ الأصناف المعدودة والمترحّلة زي ما هي.`
      : `هل تريد إلغاء الجرد ${stocktakeNo}؟ العدّ اللي اتعمل بيفضل محفوظ، وتقدر تعيد فتحه من القائمة.`;
    q('#confirmTitle').textContent = type === 'delete' ? 'تأكيد الحذف' : type === 'reopen' ? 'إعادة فتح الجرد' : 'تأكيد الإلغاء';
    q('#confirmMessage').textContent = msg;
    openModal('confirmModal');
  }

  async function executeConfirmedAction() {
    const action = state.pendingAction;
    if (!action) return;

    try {
      if (action.type === 'delete') {
        await api(`stocktakes/${action.id}`, { method: 'DELETE' });
        toast('تم حذف الجرد', 'success');
      } else if (action.type === 'reopen') {
        await api(`stocktakes/${action.id}/status`, { method: 'PUT', body: { status: 'in_progress' } });
        toast('تم إعادة فتح الجرد', 'success');
        closeModal('confirmModal');
        state.pendingAction = null;
        await enterCounting(action.id);
        return;
      } else if (action.type === 'cancel') {
        await api(`stocktakes/${action.id}/status`, { method: 'PUT', body: { status: 'cancelled' } });
        toast('تم إلغاء الجرد', 'success');
        if (state.currentStocktake?.id === action.id) {
          backToList();
        }
      }

      closeModal('confirmModal');
      await loadStocktakes();
    } catch (e) {
      toast(e.message, 'error');
    }
    state.pendingAction = null;
  }

  // ════════════════════════════════════════
  // NAVIGATION
  // ════════════════════════════════════════
  function backToList() {
    q('#listView').style.display = 'block';
    q('#countingView').style.display = 'none';
    state.currentStocktake = null;
    state.currentItems = [];
    loadStocktakes();
  }

  // ════════════════════════════════════════
  // MODAL HELPERS
  // ════════════════════════════════════════
  function openModal(id) {
    // Reset complete modal button visibility
    if (id === 'completeModal') {
      q('#btnConfirmComplete').style.display = '';
    }
    q('#' + id)?.classList.add('active');
  }

  function closeModal(id) {
    q('#' + id)?.classList.remove('active');
  }

  // ════════════════════════════════════════
  // UTILITIES
  // ════════════════════════════════════════
  function q(sel) { return document.querySelector(sel); }
  function esc(s) { const d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
  function fmtNum(n) { return Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: elosDp() }); }
  function toast(msg, type) { if (typeof showToast === 'function') showToast(msg, type); }

  function debounce(fn, ms) {
    let t;
    return function(...args) { clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
  }

  // ════════════════════════════════════════
  // EXPOSE FOR INLINE HANDLERS
  // ════════════════════════════════════════
  window._st = {
    enterCounting,
    onCountChange,
    confirmAction,
    viewReport,
    zeroUncounted,
    openCommitCountedModal,
  };

})();

