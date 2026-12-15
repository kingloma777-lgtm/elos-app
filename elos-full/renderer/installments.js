// ═══════════════════════════════════════════════════════════════
// 📋 نظام الأقساط المتطوّر — صفحة مستقلة (الأجهزة)
// فائدة ثابتة (Flat) · جدول أقساط · تحصيل مربوط بالخزينة ·
// غرامة تأخير · تسوية مبكرة · ملف ضامن ومستندات
// ═══════════════════════════════════════════════════════════════

const INST = {
  devices: [],
  clients: [],
  settings: {},
  contracts: [],
  filter: 'all',
  docs: [],          // data URLs للمستندات المرفوعة في نموذج العقد
  submitting: false,
  idemKey: null,
  current: null,     // العقد المفتوح في المودال
  payContext: null,  // { paymentId, amount, lateFee, daysLate }
  tab: 'due',        // التحصيل هو الافتراضي — شغل اليوم المتكرر
  dueScope: 'all',   // overdue | today | week | all
  dueRows: [],       // طابور التحصيل المحمّل (البحث بيتفلتر عليه محلياً)
  dueCounts: {},     // عدّادات الفلاتر
  stats: {},
  wallets: [],       // خزائن/محافظ الدفع (payment-wallets)
  contractsTotal: 0, // إجمالي العقود المطابقة للبحث (مش المعروض)
  contractsHasMore: false,
  contractsLoading: false,
  devicePicker: null,
  clientPicker: null,
};

function instNewIdemKey() {
  try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
  return 'inst_' + Date.now() + '_' + Math.random().toString(36).slice(2);
}

function fmt(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
}
function esc(s) { const d = document.createElement('div'); d.textContent = String(s == null ? '' : s); return d.innerHTML; }
// 🌍 «الرقم القومي» في مصر · «الرقم المدني» في الكويت … (renderer/js/country.js)
function nidLabel() { return (window.ElosCountry && window.ElosCountry.current().idLabel) || 'الرقم القومي'; }
function instToast(msg, type, duration) {
  if (typeof window.showToast === 'function') window.showToast(msg, type || 'info', duration || undefined);
  else console.log('[Installments]', type || 'info', msg);
}
function todayStr() { return new Date().toLocaleDateString('en-CA'); }
function r2(n) { return elosRound((Number(n) || 0)); }

window.initInstallments = async function () {
  try {
    await loadSettings();
    initPickers();                 // قبل التحميل — loadDevices/loadClients بيغذّوهم
    await Promise.all([loadDevices(), loadClients(), loadPaymentWallets()]);
    applySettingDefaults();
    refreshAllWalletSelects();
    // طابور التحصيل هو أول حاجة تتحمّل — هو التاب المفتوح
    await Promise.all([loadStats(), loadDueQueue(), loadContracts()]);
    recalc();
  } catch (e) {
    console.error('[Installments] init error:', e);
  }
};

// ── الإعدادات ──
async function loadSettings() {
  try {
    const res = await fetch('elos-db://settings');
    if (!res.ok) return;
    const data = await res.json();
    const map = {};
    if (Array.isArray(data)) data.forEach(s => { if (s && s.key != null) map[s.key] = s.value; });
    else if (data && Array.isArray(data.settings)) data.settings.forEach(s => { if (s && s.key != null) map[s.key] = s.value; });
    else if (data && typeof data === 'object') Object.assign(map, data);
    INST.settings = map;
  } catch (e) { console.warn('[Installments] settings error:', e.message); }
}

function applySettingDefaults() {
  const s = INST.settings;
  // عدد الشهور
  const monthsOpts = String(s.installmentMonthsOptions || '3,6,9,12,18,24,36')
    .split(',').map(x => parseInt(x.trim())).filter(x => x > 0);
  const sel = document.getElementById('fMonths');
  if (sel) {
    sel.innerHTML = monthsOpts.map(m => `<option value="${m}"${m === 12 ? ' selected' : ''}>${m} شهر</option>`).join('')
      + '<option value="custom">عدد مخصص…</option>';
  }
  const rate = document.getElementById('fRate');
  if (rate && !rate.value) rate.value = s.installmentDefaultRate || 24;
  const late = document.getElementById('fLateFee');
  if (late && (!late.value || late.value === '0')) late.value = s.installmentLateFeePerDay || 0;
  // تاريخ أول قسط: بعد شهر من اليوم افتراضيًا
  const start = document.getElementById('fStart');
  if (start && !start.value) {
    const d = new Date(); d.setMonth(d.getMonth() + 1);
    start.value = d.toLocaleDateString('en-CA');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔎 بيكر البحث — مكوّن واحد للجهاز والعميل
// القوايم المنسدلة العادية بتنهار مع آلاف العملاء: مفيش بحث، ولازم تفضل
// تسكرول. ده بيفلتر وأنت بتكتب ويعرض أول N نتيجة، وبيشتغل بالكيبورد.
// الـhidden input هو مصدر الحقيقة (بيحمل الـid) فباقي الصفحة ما اتغيرتش.
// ═══════════════════════════════════════════════════════════════
const PICK_MAX = 40;   // سقف المعروض — الباقي بيتقال للمستخدم إنه يضيّق البحث

function createPicker(cfg) {
  const input = document.getElementById(cfg.inputId);
  const list = document.getElementById(cfg.listId);
  const hidden = document.getElementById(cfg.hiddenId);
  const clearBtn = document.getElementById(cfg.clearId);
  const picked = document.getElementById(cfg.pickedId);
  if (!input || !list || !hidden) return null;

  const api = { items: [], shown: [], idx: -1 };

  const hide = () => { list.hidden = true; api.idx = -1; };

  const select = (item) => {
    hidden.value = item ? item.id : '';
    input.value = item ? cfg.label(item) : '';
    if (clearBtn) clearBtn.hidden = !item;
    if (picked) {
      const html = item ? cfg.picked(item) : '';
      picked.innerHTML = html;
      picked.hidden = !html;
    }
    hide();
    if (cfg.onSelect) cfg.onSelect(item);
  };

  const render = () => {
    const q = input.value.trim().toLowerCase();
    // لو اللي مكتوب هو نص العنصر المختار نفسه، اعرض الكل (المستخدم فتح تاني)
    const sel = api.items.find(i => String(i.id) === String(hidden.value));
    const isLabelOfSelected = sel && input.value === cfg.label(sel);
    const filtered = (!q || isLabelOfSelected) ? api.items : api.items.filter(i => cfg.match(i, q));
    api.shown = filtered.slice(0, PICK_MAX);
    api.idx = api.shown.length ? 0 : -1;

    if (!api.items.length) {
      list.innerHTML = `<div class="pick-note">${esc(cfg.emptyAll || 'لا توجد بيانات')}</div>`;
    } else if (!filtered.length) {
      list.innerHTML = `<div class="pick-note">مفيش نتايج لـ «${esc(input.value.trim())}»${cfg.emptyExtra || ''}</div>`;
    } else {
      list.innerHTML = api.shown.map((it, i) =>
        `<div class="pick-item${i === 0 ? ' active' : ''}" data-i="${i}">${cfg.row(it)}</div>`).join('') +
        (filtered.length > api.shown.length
          ? `<div class="pick-note">معروض ${api.shown.length} من <b>${filtered.length}</b> — اكتب أكتر عشان تضيّق</div>` : '');
    }
    list.hidden = false;
  };

  const move = (d) => {
    if (!api.shown.length) return;
    api.idx = (api.idx + d + api.shown.length) % api.shown.length;
    list.querySelectorAll('.pick-item').forEach(el => {
      const on = Number(el.dataset.i) === api.idx;
      el.classList.toggle('active', on);
      if (on) el.scrollIntoView({ block: 'nearest' });
    });
  };

  input.addEventListener('input', render);
  input.addEventListener('focus', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) render(); else move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') {
      if (!list.hidden && api.idx >= 0) { e.preventDefault(); select(api.shown[api.idx]); }
    } else if (e.key === 'Escape') {
      // Escape جوّه البيكر يقفل القايمة بس — مايوصلش لمعالج المودالات
      if (!list.hidden) { e.preventDefault(); e.stopPropagation(); hide(); }
    }
  });
  list.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.pick-item');
    if (el) { e.preventDefault(); select(api.shown[Number(el.dataset.i)]); }
  });
  // blur مع تأخير بسيط عشان الكليك على العنصر يسبق الإخفاء
  input.addEventListener('blur', () => setTimeout(() => {
    // لو المستخدم ساب الحقل من غير اختيار، رجّع نص العنصر المختار (أو فضّيه)
    const sel = api.items.find(i => String(i.id) === String(hidden.value));
    input.value = sel ? cfg.label(sel) : '';
    hide();
  }, 150));
  if (clearBtn) clearBtn.addEventListener('click', () => { select(null); input.focus(); });

  api.setItems = (items) => {
    api.items = items || [];
    // لو المختار اتشال من القايمة (مثلاً الجهاز اتباع) فضّي الاختيار
    if (hidden.value && !api.items.some(i => String(i.id) === String(hidden.value))) select(null);
  };
  api.select = select;
  api.selectById = (id) => { const it = api.items.find(i => String(i.id) === String(id)); if (it) select(it); };
  return api;
}

// نص الجهاز: النوع والموديل والمساحة واللون
function deviceLabel(d) {
  return [d.type, d.model, d.storage, d.color].filter(Boolean).join(' - ') || 'جهاز';
}

// ── الأجهزة المتاحة في المخزن ──
async function loadDevices() {
  try {
    const res = await fetch('elos-db://devices');
    if (!res.ok) return;
    const data = await res.json();
    const all = Array.isArray(data) ? data : (data.devices || []);
    INST.devices = all.filter(d => d.status === 'in_stock');
    if (INST.devicePicker) INST.devicePicker.setItems(INST.devices);
  } catch (e) { console.warn('[Installments] devices error:', e.message); }
}

// ── العملاء ──
async function loadClients() {
  try {
    const res = await fetch('elos-db://clients');
    if (!res.ok) return;
    const data = await res.json();
    INST.clients = Array.isArray(data) ? data : (data.clients || data.data || []);
    if (INST.clientPicker) INST.clientPicker.setItems(INST.clients);
  } catch (e) { console.warn('[Installments] clients error:', e.message); }
}

function initPickers() {
  INST.devicePicker = createPicker({
    inputId: 'fDeviceSearch', listId: 'fDeviceList', hiddenId: 'fDevice',
    clearId: 'fDeviceClear', pickedId: 'fDevicePicked',
    emptyAll: 'مفيش أجهزة متاحة في المخزن',
    label: deviceLabel,
    // البحث بالنوع/الموديل/اللون/المساحة + IMEI + الكود المختصر
    match: (d, q) => (
      deviceLabel(d).toLowerCase().includes(q) ||
      String(d.imei1 || '').includes(q) ||
      String(d.imei2 || '').toLowerCase().includes(q) ||
      String(d.short_code || '').includes(q)
    ),
    row: (d) => {
      const price = Number(d.expected_price || 0);
      // deviceSourceLabel من js/device-source.js — مصدر واحد لترجمة المصدر
      const src = (typeof window.deviceSourceLabel === 'function')
        ? window.deviceSourceLabel(d.source, { name: d.source_name }) : '';
      const bits = [
        d.imei1 ? `<span class="ltr">IMEI ${esc(d.imei1)}</span>` : '',
        d.short_code ? `كود ${esc(d.short_code)}` : '',
        src ? esc(src) : ''
      ].filter(Boolean);
      return `<div class="pi-1"><span>${esc(deviceLabel(d))}</span>${price > 0 ? `<span class="price">${fmt(price)}</span>` : ''}</div>` +
             (bits.length ? `<div class="pi-2">${bits.join(' · ')}</div>` : '');
    },
    picked: (d) => {
      const src = (typeof window.deviceSourceLabel === 'function')
        ? window.deviceSourceLabel(d.source, { name: d.source_name }) : '';
      const bits = [
        d.imei1 ? `IMEI <b class="ltr">${esc(d.imei1)}</b>` : '',
        d.short_code ? `كود <b>${esc(d.short_code)}</b>` : '',
        src ? `المصدر: <b>${esc(src)}</b>` : ''
      ].filter(Boolean);
      return bits.join(' · ');
    },
    onSelect: onDeviceChange
  });

  INST.clientPicker = createPicker({
    inputId: 'fClientSearch', listId: 'fClientList', hiddenId: 'fClient',
    clearId: 'fClientClear', pickedId: 'fClientPicked',
    emptyAll: 'مفيش عملاء مسجّلين',
    emptyExtra: ' — اضغط «+ عميل جديد» فوق',
    label: (c) => c.name + (c.phone ? ' · ' + c.phone : ''),
    match: (c, q) => (c.name || '').toLowerCase().includes(q) || String(c.phone || '').includes(q),
    row: (c) => {
      const bal = Number(c.balance || 0);
      return `<div class="pi-1"><span>${esc(c.name || 'بدون اسم')}</span>` +
             (bal > 0 ? `<span class="price" style="color:var(--danger,#ef4444)">عليه ${fmt(bal)}</span>` : '') + `</div>` +
             (c.phone ? `<div class="pi-2"><span class="ltr">${esc(c.phone)}</span></div>` : '');
    },
    picked: (c) => {
      const bal = Number(c.balance || 0);
      return `<b>${esc(c.name)}</b>` + (c.phone ? ` · <span class="ltr">${esc(c.phone)}</span>` : '') +
             (bal > 0 ? ` · مديونية سابقة: <b style="color:var(--danger,#ef4444)">${fmt(bal)}</b>` : '');
    }
  });
}

// ═══════════════════════════════════════════════════════════════
// 💰 خزائن/محافظ الدفع
// installment-pay و installment-create بيقبلوا wallet_type + wallet_id من
// زمان، والواجهة عمرها ما بعتتهم — فكل تحصيل كان بيروح للمحفظة الافتراضية.
// نفس مصدر باقي الصفحات: payment-wallets?active_only=true
// ═══════════════════════════════════════════════════════════════
async function loadPaymentWallets() {
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    if (!res.ok) return;
    const data = await res.json();
    INST.wallets = Array.isArray(data) ? data : (data.wallets || []);
  } catch (e) { console.warn('[Installments] wallets error:', e.message); }
}

// بيملا سيليكت المحافظ حسب النوع المختار، وبيقدّم الافتراضية
function fillWalletSelect(selectId, type) {
  const sel = document.getElementById(selectId);
  if (!sel) return;
  const list = (INST.wallets || []).filter(w => w.type === type);
  if (!list.length) {
    // مفيش محفظة من النوع ده — نسيبه فاضي والسيرفر هيستخدم الافتراضي
    sel.innerHTML = '<option value="">(الافتراضية)</option>';
    return;
  }
  const def = list.find(w => w.is_default) || list[0];
  sel.innerHTML = list.map(w =>
    `<option value="${w.id}"${w.id === def.id ? ' selected' : ''}>${esc(w.name)}</option>`).join('');
}

// النوع + المعرّف بالشكل اللي السيرفر مستنيه
function walletPayload(methodId, walletId) {
  const type = document.getElementById(methodId)?.value || 'cash';
  const id = document.getElementById(walletId)?.value || '';
  return { payment_method: type, wallet_type: type, wallet_id: id ? Number(id) : null };
}

// كل سيليكتات المحافظ في الصفحة تتملا بالنوع الحالي بتاع الطريقة المقابلة
function refreshAllWalletSelects() {
  [['fDownMethod', 'fDownWallet'], ['pmMethod', 'pmWallet'], ['smMethod', 'smWallet']]
    .forEach(([m, w]) => fillWalletSelect(w, document.getElementById(m)?.value || 'cash'));
}

function onDeviceChange() {
  const id = Number(document.getElementById('fDevice').value || 0);
  const dev = INST.devices.find(d => d.id === id);
  if (dev) {
    document.getElementById('fPrice').value = Number(dev.expected_price || 0) || '';
    // مصاريف إدارية افتراضية كنسبة من السعر
    const pct = Number(INST.settings.installmentDefaultAdminFeePct || 0);
    if (pct > 0) document.getElementById('fAdmin').value = r2(Number(dev.expected_price || 0) * pct / 100);
  }
  recalc();
}

// ── عميل جديد من غير ما تسيب شاشة العقد ──
function openNewClient() {
  ['ncName', 'ncPhone', 'ncAddress'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  // لو المستخدم كان بيكتب اسم مالقاهوش، ابدأ بيه
  const typed = (document.getElementById('fClientSearch')?.value || '').trim();
  if (typed && !document.getElementById('fClient').value) {
    // رقم موبايل ولا اسم؟
    if (/^[0-9+\s-]{6,}$/.test(typed)) document.getElementById('ncPhone').value = typed;
    else document.getElementById('ncName').value = typed;
  }
  openModal('newClientModal');
  setTimeout(() => document.getElementById('ncName')?.focus(), 60);
}

let _ncSaving = false;
async function saveNewClient() {
  if (_ncSaving) return;
  const name = document.getElementById('ncName').value.trim();
  if (!name) return instToast('اكتب اسم العميل', 'error');
  const phone = document.getElementById('ncPhone').value.trim();
  const btn = document.getElementById('ncSave');
  _ncSaving = true; btn.disabled = true;
  try {
    const res = await fetch('elos-db://clients-add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, phone,
        address: document.getElementById('ncAddress').value.trim(),
        notes: 'تم إضافته من شاشة الأقساط',
        client_type: 'sales'
      })
    });
    const data = await res.json();
    // السيرفر بيرفض تكرار رقم الموبايل — نعرض سببه زي ما هو
    if (!res.ok || !data.id) throw new Error(data.error || 'فشل حفظ العميل');
    instToast(`تم تسجيل «${name}»`, 'success');
    closeModal('newClientModal');
    await loadClients();
    INST.clientPicker?.selectById(data.id);
  } catch (e) {
    instToast(e.message, 'error');
  } finally { _ncSaving = false; btn.disabled = false; }
}

function setDownPct(pct) {
  const price = Number(document.getElementById('fPrice').value || 0);
  const disc = Number(document.getElementById('fDiscount').value || 0);
  const base = Math.max(0, price - disc);
  document.getElementById('fDown').value = r2(base * pct / 100);
  recalc();
}

// ── الحاسبة (نفس معادلة السيرفر — Flat) ──
function computePlan() {
  const price = Number(document.getElementById('fPrice').value || 0);
  const disc = Math.max(0, Number(document.getElementById('fDiscount').value || 0));
  const down = Math.max(0, Number(document.getElementById('fDown').value || 0));
  const admin = Math.max(0, Number(document.getElementById('fAdmin').value || 0));
  const months = getMonths();
  const rate = Math.max(0, Number(document.getElementById('fRate').value || 0));
  const startDate = document.getElementById('fStart').value;

  const P = r2(Math.max(0, price - disc));
  const financed = r2(P - down);
  const interest = r2(financed * (rate / 100) * (months / 12));
  const payable = r2(financed + interest);
  const evenMonthly = months > 0 ? r2(payable / months) : 0;

  // قيمة قسط شهري اختيارية يحددها المستخدم — تعيد توزيع نفس الإجمالي (payable)
  // فتطلع أول (n−1) أقساط بالقيمة المختارة وآخر قسط أصغر يمتص الفرق. النطاق المسموح:
  //   evenMonthly ≤ القيمة < payable/(n−1)   (وإلا آخر قسط يبقى أكبر من الباقي أو ≤ صفر)
  const overrideRaw = Number(document.getElementById('fMonthly')?.value || 0);
  const maxMonthly = months > 1 ? r2(payable / (months - 1)) : payable;
  let monthly = evenMonthly;
  let overrideError = '';
  if (overrideRaw > 0 && months > 1 && payable > 0) {
    if (overrideRaw < evenMonthly - 0.005) {
      overrideError = `القيمة لازم تكون ${fmt(evenMonthly)} على الأقل`;
    } else if (overrideRaw * (months - 1) >= payable) {
      overrideError = `أقصى قيمة مسموحة أقل من ${fmt(maxMonthly)}`;
    } else {
      monthly = r2(overrideRaw);
    }
  }
  const grand = r2(down + admin + payable);

  // جدول الأقساط — أول (n−1) بقيمة monthly وآخر قسط = الباقي (الأصغر)
  const schedule = [];
  if (months > 0 && startDate) {
    const base = new Date(startDate + 'T00:00:00');
    for (let i = 0; i < months; i++) {
      const due = new Date(base);
      due.setMonth(due.getMonth() + i);
      const amount = (i === months - 1) ? r2(payable - monthly * (months - 1)) : monthly;
      schedule.push({ n: i + 1, date: due.toLocaleDateString('en-CA'), amount });
    }
  }
  return { P, down, admin, financed, interest, payable, monthly, evenMonthly, grand, months, schedule, overrideError, valid: P > 0 && months > 0 && down <= P && !overrideError };
}

// عدد الشهور: من القائمة، أو من خانة الرقم لو المستخدم اختار «عدد مخصص…»
// (عميل طلب 5 شهور مثلاً — رقم مش موجود في القائمة الافتراضية)
function isCustomMonths() {
  const sel = document.getElementById('fMonths');
  return !!sel && sel.value === 'custom';
}
function getMonths() {
  const src = isCustomMonths() ? document.getElementById('fMonthsCustom') : document.getElementById('fMonths');
  const n = parseInt(src?.value || 0);
  return n > 0 && n <= 120 ? n : 0;
}
function onMonthsChange() {
  const inp = document.getElementById('fMonthsCustom');
  if (inp) {
    inp.hidden = !isCustomMonths();
    if (isCustomMonths()) inp.focus();
  }
  recalc();
}

function recalc() {
  const c = computePlan();
  document.getElementById('pvFinanced').textContent = fmt(c.financed);
  document.getElementById('pvInterest').textContent = fmt(c.interest);
  document.getElementById('pvAdmin').textContent = fmt(c.admin);
  document.getElementById('pvMonthly').textContent = fmt(c.monthly);
  document.getElementById('pvGrand').textContent = fmt(c.grand);

  // تنبيه قيمة القسط المختارة (لو برّه النطاق المسموح)
  const hint = document.getElementById('fMonthlyHint');
  const inp = document.getElementById('fMonthly');
  if (hint) {
    if (c.overrideError) {
      hint.textContent = '⚠️ ' + c.overrideError;
      hint.style.color = 'var(--danger, #ef4444)';
      if (inp) inp.style.borderColor = 'var(--danger, #ef4444)';
    } else {
      hint.textContent = 'اتركها فاضية للتقسيط المتساوي. لو حطيت قيمة أكبر، آخر قسط يطلع أصغر.';
      hint.style.color = 'var(--ds-text-muted, #64748b)';
      if (inp) inp.style.borderColor = '';
    }
  }

  const tbody = document.getElementById('pvSchedule');
  if (!c.schedule.length) {
    tbody.innerHTML = '<tr><td colspan="3" style="padding:20px;color:var(--ds-text-muted,#64748b)">اختر الجهاز وأدخل البيانات</td></tr>';
  } else {
    tbody.innerHTML = c.schedule.map(s => `<tr><td>${s.n}</td><td>${s.date}</td><td>${fmt(s.amount)}</td></tr>`).join('');
  }
}

// ── المستندات (تُخزّن كـ data URLs مضغوطة) ──
function onDocsPick(ev) {
  addDocFiles(ev.target.files);
  ev.target.value = '';
}

// مسار واحد للاختيار والإفلات — بيتجاهل أي ملف مش صورة (الإفلات ممكن يجيب أي حاجة)
function addDocFiles(fileList) {
  const files = Array.from(fileList || []).filter(f => f && /^image\//.test(f.type));
  const skipped = Array.from(fileList || []).length - files.length;
  if (skipped > 0) instToast(`اتجاهل ${skipped} ملف مش صورة`, 'warning');
  files.forEach(file => {
    const reader = new FileReader();
    reader.onload = e => {
      compressImage(e.target.result, 1000, 0.7, dataUrl => {
        INST.docs.push(dataUrl);
        renderDocs();
      });
    };
    reader.readAsDataURL(file);
  });
}

// السحب والإفلات على منطقة المستندات
function initDocsDrop() {
  const zone = document.getElementById('docsDrop');
  if (!zone) return;
  ['dragenter', 'dragover'].forEach(t => zone.addEventListener(t, e => {
    e.preventDefault(); e.stopPropagation(); zone.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach(t => zone.addEventListener(t, e => {
    e.preventDefault(); e.stopPropagation(); zone.classList.remove('over');
  }));
  zone.addEventListener('drop', e => addDocFiles(e.dataTransfer && e.dataTransfer.files));
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDocsDrop, { once: true });
} else {
  initDocsDrop();
}

function compressImage(dataUrl, maxDim, quality, cb) {
  const img = new Image();
  img.onload = () => {
    let { width, height } = img;
    if (width > maxDim || height > maxDim) {
      const scale = maxDim / Math.max(width, height);
      width = Math.round(width * scale); height = Math.round(height * scale);
    }
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(img, 0, 0, width, height);
    try { cb(canvas.toDataURL('image/jpeg', quality)); } catch (e) { cb(dataUrl); }
  };
  img.onerror = () => cb(dataUrl);
  img.src = dataUrl;
}

function renderDocs() {
  const box = document.getElementById('docsPreview');
  box.innerHTML = INST.docs.map((d, i) =>
    `<div class="inst-doc-wrap"><img class="inst-doc" src="${d}"><button class="rm" onclick="removeDoc(${i})">✕</button></div>`).join('');
}
function removeDoc(i) { INST.docs.splice(i, 1); renderDocs(); }

// ── تسجيل العقد ──
async function submitContract() {
  if (INST.submitting) return;
  const deviceId = Number(document.getElementById('fDevice').value || 0);
  const clientId = Number(document.getElementById('fClient').value || 0);
  if (!deviceId) return instToast('اختر الجهاز', 'error');
  if (!clientId) return instToast('اختر العميل', 'error');
  const c = computePlan();
  if (!c.valid) return instToast('راجع السعر والمقدم وعدد الشهور', 'error');

  INST.idemKey = INST.idemKey || instNewIdemKey();
  INST.submitting = true;
  const btn = document.getElementById('btnCreate');
  btn.disabled = true;

  try {
    const res = await fetch('elos-db://installment-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: deviceId,
        client_id: clientId,
        principal: Number(document.getElementById('fPrice').value || 0),
        discount: Number(document.getElementById('fDiscount').value || 0),
        down_payment: c.down,
        months: c.months,
        annual_rate: Number(document.getElementById('fRate').value || 0),
        admin_fees: c.admin,
        custom_monthly: (Number(document.getElementById('fMonthly').value || 0) > 0) ? c.monthly : null,
        late_fee_per_day: Number(document.getElementById('fLateFee').value || 0),
        start_date: document.getElementById('fStart').value,
        // المقدم + المصاريف الإدارية بيدخلوا الخزينة/المحفظة المختارة
        ...walletPayload('fDownMethod', 'fDownWallet'),
        client_national_id: document.getElementById('fClientNid').value.trim() || null,
        guarantor_name: document.getElementById('fGuarName').value.trim() || null,
        guarantor_phone: document.getElementById('fGuarPhone').value.trim() || null,
        guarantor_national_id: document.getElementById('fGuarNid').value.trim() || null,
        documents: INST.docs,
        notes: document.getElementById('fNotes').value.trim() || null,
        idempotency_key: INST.idemKey
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل تسجيل العقد');
    INST.idemKey = null;
    instToast(data.duplicate ? 'العقد مسجّل بالفعل' : `تم تسجيل العقد — القسط ${fmt(data.monthly)} ج.م/شهر`, 'success');
    resetForm();
    await loadDevices();
    await loadStats();
    await loadContracts();
    switchTab('list');
  } catch (e) {
    instToast(e.message, 'error');
  } finally {
    INST.submitting = false;
    btn.disabled = false;
  }
}

function resetForm() {
  // البيكرز بتتصفّر عن طريق select(null) عشان الـhidden والملخّص يتنضّفوا سوا
  INST.devicePicker?.select(null);
  INST.clientPicker?.select(null);
  ['fNotes', 'fClientNid', 'fGuarName', 'fGuarPhone', 'fGuarNid'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('fPrice').value = '';
  document.getElementById('fDiscount').value = '0';
  document.getElementById('fDown').value = '0';
  document.getElementById('fAdmin').value = '0';
  document.getElementById('fMonthly').value = '';
  const mc = document.getElementById('fMonthsCustom');
  if (mc) { mc.value = ''; mc.hidden = true; }
  const ms = document.getElementById('fMonths');
  if (ms && ms.value === 'custom') ms.value = '12';
  INST.docs = []; renderDocs();
  recalc();
}

// ── الإحصائيات ──
function setTxt(id, v) { const el = document.getElementById(id); if (el) el.textContent = v; }
// عدّاد بين قوسين جنب المبلغ — «(3)» يعني الرقم مكوّن من 3 أقساط
function setCount(id, n) { setTxt(id, Number(n) > 0 ? `(${n})` : ''); }

async function loadStats() {
  try {
    const res = await fetch('elos-db://installment-stats');
    if (!res.ok) return;
    const d = await res.json();
    INST.stats = d;
    setTxt('stDueToday', fmt(d.due_today));
    setTxt('stOverdue', fmt(d.overdue));
    setTxt('stCollected', fmt(d.collected_month));
    setTxt('stInterest', fmt(d.interest_profit));
    setTxt('stActive', d.active_contracts || 0);
    // 🆕 إجمالي الدين على العملاء — الـAPI بيرجّعه من زمان والواجهة كانت بترميه
    setTxt('stOutstanding', fmt(d.outstanding));
    setCount('stDueTodayN', d.due_today_count);
    setCount('stOverdueN', d.overdue_count);
    setCount('stCollectedN', d.collected_month_count);
    setCount('stOutstandingN', d.outstanding_count);

    // بادچ التاب = عدد الأقساط اللي محتاجة تحصيل النهاردة أو فايت موعدها
    const urgent = (Number(d.overdue_count) || 0) + (Number(d.due_today_count) || 0);
    const badge = document.getElementById('tabDueBadge');
    if (badge) { badge.textContent = urgent; badge.hidden = urgent === 0; }
  } catch (e) { console.warn('[Installments] stats error:', e.message); }
}

// ═══════════════════════════════════════════════════════════════
// 💰 طابور التحصيل
// الصفحة كانت بتفتح على «عقد جديد» رغم إن شغل اليوم المتكرر هو التحصيل،
// والأرقام فوق كانت بتقول «كام» من غير ما تقول «مين». دلوقتي كل قسط مستحق
// بيبان كسطر بزرار تحصيل مباشر — بدل 4 خطوات جوّه مودال العقد.
// ═══════════════════════════════════════════════════════════════
async function loadDueQueue() {
  const box = document.getElementById('dueList');
  try {
    // بنجيب scope=all مرة واحدة (المتأخر + اللي جاي في أسبوع) والفلاتر
    // بتشتغل محلياً — العدد صغير بطبيعته فمفيش داعي لطلب لكل فلتر.
    const res = await fetch('elos-db://installment-due?scope=all');
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    INST.dueRows = data.rows || [];
    updateDueCounts();
    renderDueQueue();
  } catch (e) {
    console.error('[Installments] due queue error:', e);
    if (box) box.innerHTML = '<div class="inst-empty">تعذّر تحميل طابور التحصيل</div>';
  }
}

// حدود النطاقات محسوبة محلياً بنفس منطق السيرفر — الفلترة بتتم على الصفوف
// المحمّلة (scope=all) عشان التبديل بين الفلاتر يبقى فوري بدون طلب جديد.
function dueBound(days) {
  const d = new Date(); d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
}

function updateDueCounts() {
  const today = todayStr(), wk = dueBound(7), mo = dueBound(30);
  const c = { overdue: 0, today: 0, week: 0, month: 0, all: INST.dueRows.length };
  INST.dueRows.forEach(r => {
    if (r.due_date < today) c.overdue++;
    else if (r.due_date === today) c.today++;
    // الأسبوع والشهر تراكميان (زي نطاقات السيرفر): اللي في الأسبوع داخل الشهر برضه
    if (r.due_date >= today && r.due_date <= wk) c.week++;
    if (r.due_date >= today && r.due_date <= mo) c.month++;
  });
  INST.dueCounts = c;
  setTxt('scOverdue', c.overdue); setTxt('scToday', c.today);
  setTxt('scWeek', c.week); setTxt('scMonth', c.month); setTxt('scAll', c.all);
}

function setDueScope(s) {
  INST.dueScope = s;
  document.querySelectorAll('#dueScopes button').forEach(b => b.classList.toggle('active', b.dataset.s === s));
  renderDueQueue();
}

function clearDueSearch() {
  const el = document.getElementById('dueSearch');
  if (el) { el.value = ''; el.focus(); }
  renderDueQueue();
}

function dueFiltered() {
  const today = todayStr();
  let list = INST.dueRows.slice();
  if (INST.dueScope === 'overdue') list = list.filter(r => r.due_date < today);
  else if (INST.dueScope === 'today') list = list.filter(r => r.due_date === today);
  else if (INST.dueScope === 'week') list = list.filter(r => r.due_date >= today && r.due_date <= dueBound(7));
  else if (INST.dueScope === 'month') list = list.filter(r => r.due_date >= today && r.due_date <= dueBound(30));

  const q = (document.getElementById('dueSearch')?.value || '').trim().toLowerCase();
  if (!q) return list;
  return list.filter(r =>
    (r.client_name || '').toLowerCase().includes(q) ||
    (r.client_phone || '').includes(q) ||
    (r.device_name || '').toLowerCase().includes(q) ||
    (r.invoice_number || '').toLowerCase().includes(q)
  );
}

function renderDueQueue() {
  const box = document.getElementById('dueList');
  const sum = document.getElementById('dueSummary');
  if (!box) return;
  const list = dueFiltered();
  const today = todayStr();

  const totalDue = list.reduce((s, r) => s + Number(r.total_due || 0), 0);
  const lateSum = list.filter(r => r.due_date < today).reduce((s, r) => s + Number(r.total_due || 0), 0);
  const feeSum = list.reduce((s, r) => s + Number(r.late_fee || 0), 0);
  if (sum) {
    sum.innerHTML =
      `<span class="chip">أقساط<b>${list.length}</b></span>` +
      `<span class="chip">الإجمالي<b>${fmt(totalDue)}</b></span>` +
      (lateSum > 0 ? `<span class="chip bad">منها متأخر<b>${fmt(lateSum)}</b></span>` : '') +
      (feeSum > 0 ? `<span class="chip bad">غرامات<b>${fmt(feeSum)}</b></span>` : '');
  }

  if (!list.length) {
    box.innerHTML = `<div class="inst-empty">${INST.dueRows.length ? 'مفيش نتايج للبحث ده' : 'مفيش أقساط مستحقة 👌'}</div>`;
    return;
  }

  box.innerHTML = list.map(r => {
    const late = r.due_date < today;
    const isToday = r.due_date === today;
    const cls = late ? 'late' : (isToday ? 'today' : '');
    const whenTxt = late ? `متأخر ${r.days_late} يوم` : (isToday ? 'النهاردة' : r.due_date);
    return `<div class="due-row ${cls}">
      <div class="d-who">
        <div class="n">${esc(r.client_name || 'عميل')}${Number(r.paid_amount) > 0 ? '<span class="part-badge">مدفوع جزئي</span>' : ''}</div>
        <div class="p">${esc(r.client_phone || '—')}</div>
      </div>
      <div class="d-dev">
        <div>${esc(r.device_name || 'جهاز')}</div>
        <div>قسط ${r.installment_number}/${r.installments_count}</div>
      </div>
      <div class="d-when">
        <div class="dt">${r.due_date}</div>
        <div class="${late ? 'late' : ''}">${esc(whenTxt)}</div>
      </div>
      <div class="d-amt">
        ${fmt(r.amount)}
        ${Number(r.paid_amount) > 0
          ? `<span class="paid-part">من ${fmt(r.full_amount)} · اتحصّل ${fmt(r.paid_amount)}</span>` : ''}
        ${r.late_fee > 0 ? `<span class="fee">+${fmt(r.late_fee)} غرامة</span>` : ''}
      </div>
      <div class="d-acts">
        <button class="collect" onclick="openPayFromQueue(${r.payment_id})" title="تحصيل القسط">
          <i data-lucide="hand-coins"></i> تحصيل
        </button>
        <button class="wa" onclick="remindInstallmentWhatsApp(${r.payment_id})" title="تذكير واتساب">
          <i data-lucide="message-circle"></i>
        </button>
        <button class="open" onclick="openContract(${r.plan_id})" title="فتح العقد">
          <i data-lucide="external-link"></i>
        </button>
      </div>
    </div>`;
  }).join('');
  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
}

// ── تحصيل من طابور التحصيل مباشرة ──
// نفس مودال openPay بس السياق بييجي من صف الطابور (مش من عقد مفتوح)،
// عشان مانضطرش نفتح العقد الأول.
function openPayFromQueue(paymentId) {
  const r = INST.dueRows.find(x => x.payment_id === paymentId);
  if (!r) return;
  // r.amount = المتبقّي على القسط (السيرفر بيحسبه بعد الدفعات الجزئية)
  const already = Number(r.paid_amount || 0);
  const full = Number(r.full_amount != null ? r.full_amount : r.amount);
  INST.payContext = {
    paymentId, amount: Number(r.amount), fullAmount: full, alreadyPaid: already,
    lateFee: Number(r.late_fee || 0),
    daysLate: Number(r.days_late || 0), installmentNumber: r.installment_number,
    fromQueue: true, row: r
  };
  document.getElementById('pmInfo').innerHTML = `
    <div class="inst-kv"><span>العميل</span><b>${esc(r.client_name || '')}</b></div>
    <div class="inst-kv"><span>القسط</span><b>#${r.installment_number}/${r.installments_count} · ${r.due_date}</b></div>
    <div class="inst-kv"><span>الجهاز</span><b>${esc(r.device_name || 'جهاز')}</b></div>
    <div class="inst-kv"><span>قيمة القسط</span><b>${fmt(full)}</b></div>
    ${already > 0 ? `<div class="inst-kv"><span>اتحصّل قبل كده</span><b style="color:var(--success,#10b981)">${fmt(already)}</b></div>
    <div class="inst-kv"><span>المتبقّي على القسط</span><b>${fmt(r.amount)}</b></div>` : ''}
    ${r.late_fee > 0 ? `<div class="inst-kv"><span>غرامة تأخير (${r.days_late} يوم)</span><b style="color:var(--warning,#f59e0b)">${fmt(r.late_fee)}</b></div>` : ''}
  `;
  preparePayAmount();
  openModal('payModal');
}

// تجهيز حقل المبلغ + أزرار سريعة (كامل / نص / ربع)
function preparePayAmount() {
  const ctx = INST.payContext; if (!ctx) return;
  const left = r2(ctx.amount);
  const inp = document.getElementById('pmAmount');
  if (inp) inp.value = left;                    // الافتراضي = تحصيل الباقي كامل
  const quick = document.getElementById('pmQuick');
  if (quick) {
    quick.innerHTML =
      `<button type="button" onclick="setPayAmount(${left})">كامل ${fmt(left)}</button>` +
      `<button type="button" onclick="setPayAmount(${r2(left / 2)})">النص</button>` +
      `<button type="button" onclick="setPayAmount(${r2(left / 4)})">الربع</button>`;
  }
  const lateWrap = document.getElementById('pmLateWrap');
  lateWrap.style.display = ctx.lateFee > 0 ? '' : 'none';
  document.getElementById('pmWaive').checked = false;
  syncPmWhatsapp();
  updatePayTotal();
}

function setPayAmount(v) {
  const inp = document.getElementById('pmAmount');
  if (inp) inp.value = r2(v);
  updatePayTotal();
}

// ── تذكير واتساب لقسط واحد ──
// كان فيه واتساب للعقد كامل بجدوله بس — ده مش اللي محتاجه المتأخر يوم 3.
function remindInstallmentWhatsApp(paymentId) {
  const r = INST.dueRows.find(x => x.payment_id === paymentId);
  if (!r) return;
  const shop = getShopInfo();
  const today = todayStr();
  const late = r.due_date < today;
  let cur = 'ج.م';
  try { cur = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || 'ج.م').trim() || 'ج.م'; } catch (e) {}

  let msg = `${late ? '⚠️' : '🔔'} *${shop.name}*\n`;
  msg += `أهلاً ${r.client_name || ''} 👋\n\n`;
  msg += late
    ? `تذكير بقسط *متأخر ${r.days_late} يوم*:\n`
    : (r.due_date === today ? `قسطك مستحق *النهاردة*:\n` : `تذكير بقسطك الجاي:\n`);
  msg += `━━━━━━━━━━━━━━\n`;
  msg += `الجهاز: ${r.device_name || 'جهاز'}\n`;
  msg += `القسط: ${r.installment_number} من ${r.installments_count}\n`;
  msg += `تاريخ الاستحقاق: ${r.due_date}\n`;
  msg += `المبلغ: *${fmt(r.amount)} ${cur}*\n`;
  if (r.late_fee > 0) {
    msg += `غرامة تأخير: ${fmt(r.late_fee)} ${cur}\n`;
    msg += `*الإجمالي المطلوب: ${fmt(r.total_due)} ${cur}*\n`;
  }
  msg += `━━━━━━━━━━━━━━`;
  if (shop.phone) msg += `\n\n${shop.name} 📞 ${shop.phone}`;

  window.elosSendWhatsApp({ phone: r.client_phone || '', text: msg, customerName: r.client_name || '' });
}

// ── العقود ──
// البحث بيروح للسيرفر، والفلاتر (نشط/متأخر/مكتمل) بتتم محلياً على الصفحة
// المحمّلة لأنها محسوبة من overdue_count.
const CONTRACTS_PAGE = 60;

async function loadContracts(append) {
  if (INST.contractsLoading) return;
  INST.contractsLoading = true;
  try {
    const offset = append ? INST.contracts.length : 0;
    const params = new URLSearchParams({ limit: String(CONTRACTS_PAGE), offset: String(offset) });
    const q = (document.getElementById('contractSearch')?.value || '').trim();
    if (q) params.set('q', q);
    const res = await fetch('elos-db://installment-plans?' + params);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    // الراوت بيرجّع مصفوفة لو مفيش limit، وأوبچكت لو فيه — إحنا دايماً بنبعت limit
    const rows = Array.isArray(data) ? data : (data.plans || []);
    INST.contracts = append ? INST.contracts.concat(rows) : rows;
    INST.contractsTotal = Array.isArray(data) ? rows.length : (Number(data.total) || 0);
    INST.contractsHasMore = Array.isArray(data) ? false : !!data.has_more;
    renderContracts();
  } catch (e) {
    console.error('[Installments] contracts error:', e);
    if (!append) document.getElementById('contractsList').innerHTML = '<div class="inst-empty">تعذّر تحميل العقود</div>';
  } finally { INST.contractsLoading = false; }
}

function loadMoreContracts() { return loadContracts(true); }

let _contractSearchTimer = null;
function onContractSearch() {
  clearTimeout(_contractSearchTimer);
  _contractSearchTimer = setTimeout(() => loadContracts(), 350);  // البحث على السيرفر
}
function clearContractSearch() {
  const el = document.getElementById('contractSearch');
  if (el) { el.value = ''; el.focus(); }
  loadContracts();
}

function setFilter(f) {
  INST.filter = f;
  document.querySelectorAll('.inst-filters button').forEach(b => b.classList.toggle('active', b.dataset.f === f));
  renderContracts();
}

// متأخر = عقد نشط وفيه قسط واحد على الأقل فات تاريخ استحقاقه ولسه مدفعش.
// overdue_count بييجي محسوب من elos-db://installment-plans (استعلام واحد لكل
// العقود) — قبل كده الواجهة ماكانش عندها أي معلومة عن التأخير فالفلتر كان معطّل.
function isOverdue(plan) {
  return plan.status === 'active' && Number(plan.overdue_count || 0) > 0;
}

function renderContracts() {
  const box = document.getElementById('contractsList');
  let list = INST.contracts.slice();
  if (INST.filter === 'completed') list = list.filter(p => p.status === 'completed');
  else if (INST.filter === 'active') list = list.filter(p => p.status === 'active' && !isOverdue(p));
  else if (INST.filter === 'overdue') list = list.filter(isOverdue);

  if (!list.length) {
    const msg = INST.filter === 'overdue' ? 'مفيش عقود متأخرة 👌' : 'لا توجد عقود';
    box.innerHTML = `<div class="inst-empty">${msg}</div>`;
    return;
  }

  box.innerHTML = list.map(p => {
    const late = isOverdue(p);
    const statusCls = p.status === 'completed' ? 'completed' : (late ? 'overdue' : 'active');
    const statusTxt = p.status === 'completed'
      ? (p.settled_early ? 'تسوية مبكرة' : 'مكتمل')
      : (late ? `متأخر · ${p.overdue_count} قسط` : 'نشط');
    const dev = esc(p.device_name || 'جهاز');

    // شريط التقدّم — كان معرّف في الـCSS ومابيترسمش خالص. النسبة من عدد
    // الأقساط المدفوعة (paid_count من نفس استعلام العقود).
    const total = Number(p.installments_count) || 0;
    const paid = Number(p.paid_count) || 0;
    const pct = total > 0 ? Math.round(paid / total * 100) : 0;
    const fillCls = p.status === 'completed' ? 'done' : (late ? 'late' : '');
    const remaining = Math.max(0, Number(p.remaining_amount || 0) - Number(p.paid_amount || 0));

    return `<div class="inst-contract" role="button" tabindex="0"
      onclick="openContract(${p.id})"
      onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openContract(${p.id});}"
      aria-label="عقد ${esc(p.client_name || 'عميل')} — ${dev} — ${paid} من ${total} قسط مدفوع — متبقي ${fmt(remaining)}">
      <div class="c-top">
        <div><div class="c-name">${esc(p.client_name || 'عميل')}</div><div class="c-dev">${dev} · ${total} شهر</div></div>
        <span class="inst-badge ${statusCls}">${statusTxt}</span>
      </div>
      <div class="inst-progress"><div class="inst-progress-fill ${fillCls}" style="width:${pct}%"></div></div>
      <div class="c-meta c-prog"><span>${paid} من ${total} قسط · <b>${pct}%</b></span><span>متبقي: <b>${fmt(remaining)}</b></span></div>
      <div class="c-meta" style="margin-top:6px;"><span>القسط: <b>${fmt(p.installment_amount)}</b></span><span>المقدم: <b>${fmt(p.down_payment)}</b></span></div>
      ${p.next_due_date && p.status !== 'completed'
        ? `<div class="c-meta" style="margin-top:4px;"><span>القسط الجاي</span><b>${p.next_due_date}</b></div>` : ''}
      ${late ? `<div class="c-meta c-late" style="margin-top:6px;"><span>متأخر عليه</span><b>${fmt(p.overdue_amount)}</b></div>` : ''}
    </div>`;
  }).join('');

  // زر «عرض المزيد» — الفلاتر محلية فبنوضّح إن المعروض جزء من الإجمالي
  const more = document.getElementById('contractsMore');
  if (more) {
    more.innerHTML = INST.contractsHasMore
      ? `<button class="inst-load-more" onclick="loadMoreContracts()">عرض المزيد — معروض ${INST.contracts.length} من ${INST.contractsTotal}</button>`
      : (INST.contractsTotal > CONTRACTS_PAGE ? `<div class="inst-more-note">كل الـ${INST.contractsTotal} عقد معروضة</div>` : '');
  }
}

// ── تفاصيل العقد ──
async function openContract(id) {
  try {
    const res = await fetch('elos-db://installment-plans/' + id);
    if (!res.ok) throw new Error(await res.text());
    const plan = await res.json();
    INST.current = plan;
    renderContractDetails(plan);
    openModal('detailsModal');
  } catch (e) { instToast('تعذّر فتح العقد', 'error'); }
}

function renderContractDetails(plan) {
  document.getElementById('dmTitle').textContent = `عقد ${esc(plan.client_name || '')} · ${esc(plan.device_name || 'جهاز')}`;
  const payments = plan.payments || [];
  const today = todayStr();
  const paidCount = payments.filter(p => p.status === 'paid').length;
  const remainingDue = payments.filter(p => p.status !== 'paid')
    .reduce((s, p) => s + (p.amount - (Number(p.paid_amount) || 0)), 0);

  let docs = [];
  try { docs = plan.documents ? JSON.parse(plan.documents) : []; } catch (e) { docs = []; }

  const rows = payments.map(p => {
    const overdue = p.status !== 'paid' && p.due_date < today;
    const partPaid = p.status !== 'paid' && Number(p.paid_amount) > 0;
    const cls = p.status === 'paid' ? 'paid' : (overdue ? 'overdue' : '');
    const action = p.status === 'paid'
      ? `<span style="color:var(--success,#10b981)">✔</span>`
      : `<button class="pay-btn" onclick="openPay(${p.id})">تحصيل</button>`;
    const lateInfo = (p.status === 'paid' && p.late_fee > 0) ? ` <span style="color:var(--warning,#f59e0b);font-size:11px">(+${fmt(p.late_fee)})</span>` : '';
    // القسط المدفوع جزئياً بيبان بالمتبقّي عليه مش بقيمته الكاملة
    const amountCell = partPaid
      ? `${fmt(r2(p.amount - p.paid_amount))}<div style="font-size:10.5px;opacity:.75">من ${fmt(p.amount)}</div>`
      : `${fmt(p.amount)}${lateInfo}`;
    const statusTxt = p.status === 'paid' ? 'مدفوع'
      : (partPaid ? `جزئي<span class="part-badge">${fmt(p.paid_amount)}</span>` : (overdue ? 'متأخر' : 'مستحق'));
    return `<tr class="${cls}"><td>${p.installment_number}</td><td>${p.due_date}</td><td>${amountCell}</td>
      <td>${statusTxt}</td><td>${action}</td></tr>`;
  }).join('');

  const guarantor = (plan.guarantor_name || plan.guarantor_phone || plan.guarantor_national_id || plan.client_national_id) ? `
    <div class="inst-sec">الضامن والمستندات</div>
    ${plan.client_national_id ? `<div class="inst-kv"><span>${esc(nidLabel())} للعميل</span><b>${esc(plan.client_national_id)}</b></div>` : ''}
    ${plan.guarantor_name ? `<div class="inst-kv"><span>الضامن</span><b>${esc(plan.guarantor_name)}</b></div>` : ''}
    ${plan.guarantor_phone ? `<div class="inst-kv"><span>تليفون الضامن</span><b>${esc(plan.guarantor_phone)}</b></div>` : ''}
    ${plan.guarantor_national_id ? `<div class="inst-kv"><span>${esc(nidLabel())} للضامن</span><b>${esc(plan.guarantor_national_id)}</b></div>` : ''}
    ${docs.length ? `<div class="inst-docs">${docs.map(d => `<img class="inst-doc" src="${d}" onclick="window.open('${d}','_blank')">`).join('')}</div>` : ''}
  ` : '';

  const canSettle = plan.status === 'active' && remainingDue > 0;
  // ✏️ تعديل: عقد نشط. 🗑️ حذف: عقد نشط ومفيش أي تحصيل (ولا جزئي) — نفس شرط السيرفر
  const hasCollections = payments.some(p => p.status === 'paid' || (Number(p.paid_amount) || 0) > 0.005);
  const canEdit = plan.status === 'active';
  const canDelete = plan.status === 'active' && !hasCollections;

  document.getElementById('dmBody').innerHTML = `
    <div class="inst-modal-actions" style="margin-top:0;margin-bottom:12px;">
      <button onclick="printContract()"><i data-lucide="printer" style="width:15px;height:15px;"></i> طباعة</button>
      <button onclick="exportContractPDF()"><i data-lucide="file-down" style="width:15px;height:15px;"></i> PDF</button>
      <button onclick="sendContractWhatsApp()" style="color:#25D366;border-color:rgba(37,211,102,0.4)"><i data-lucide="message-circle" style="width:15px;height:15px;"></i> واتساب</button>
    </div>
    <div class="inst-kv"><span>سعر الجهاز</span><b>${fmt(plan.principal_amount || plan.total_amount)}</b></div>
    <div class="inst-kv"><span>المقدم</span><b>${fmt(plan.down_payment)}</b></div>
    <div class="inst-kv"><span>الفايدة (${fmt(plan.annual_rate)}% سنويًا)</span><b style="color:var(--ds-brand,#00BCD4)">${fmt(plan.interest_amount)}</b></div>
    <div class="inst-kv"><span>إجمالي مقسّط</span><b>${fmt(plan.remaining_amount)}</b></div>
    <div class="inst-kv"><span>مدفوع</span><b style="color:var(--success,#10b981)">${paidCount}/${plan.installments_count} قسط</b></div>
    <div class="inst-kv"><span>متبقي</span><b>${fmt(remainingDue)}</b></div>
    <div class="inst-sched" style="margin-top:12px;">
      <table class="inst-table">
        <thead><tr><th>#</th><th>الاستحقاق</th><th>المبلغ</th><th>الحالة</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${guarantor}
    ${canSettle ? `<div class="inst-modal-actions"><button class="warn" onclick="openSettle()">تسوية مبكرة (سداد كامل)</button></div>` : ''}
    ${(canEdit || canDelete) ? `<div class="inst-modal-actions" style="margin-top:8px;">
      ${canEdit ? `<button onclick="openEditContract()"><i data-lucide="pencil" style="width:15px;height:15px;"></i> تعديل العقد</button>` : ''}
      ${canDelete ? `<button class="danger" onclick="deleteContract()"><i data-lucide="trash-2" style="width:15px;height:15px;"></i> حذف العقد</button>` : ''}
    </div>` : ''}
    ${(canEdit && hasCollections) ? `<div style="font-size:11.5px;color:var(--ds-text-muted,#64748b);margin-top:6px;">العقد عليه تحصيلات: ينفع تعدّل بيانات العقد (الضامن/الملاحظات/الغرامة) بس — الجدول والحذف مقفولين.</div>` : ''}
  `;
  if (window.lucide) window.lucide.createIcons();
}

// ── تحصيل قسط ──
function openPay(paymentId) {
  const plan = INST.current;
  const p = (plan.payments || []).find(x => x.id === paymentId);
  if (!p) return;
  const today = todayStr();
  const perDay = Number(plan.late_fee_per_day || 0);
  let daysLate = 0;
  if (p.due_date < today) {
    daysLate = Math.max(0, Math.round((new Date(today) - new Date(p.due_date)) / 86400000));
  }
  const lateFee = r2(daysLate * perDay);
  const already = r2(Number(p.paid_amount) || 0);
  const left = r2(p.amount - already);
  // row بنفس شكل صف الطابور عشان الإيصال يلاقي بيانات العميل والجهاز
  // سواء اتحصّل من الطابور أو من جوّه مودال العقد.
  INST.payContext = {
    paymentId, amount: left, fullAmount: p.amount, alreadyPaid: already,
    lateFee, daysLate, installmentNumber: p.installment_number,
    fromQueue: false,
    row: {
      plan_id: plan.id, client_name: plan.client_name, client_phone: plan.client_phone,
      device_name: plan.device_name, invoice_number: plan.invoice_number,
      installments_count: plan.installments_count, due_date: p.due_date
    }
  };

  document.getElementById('pmInfo').innerHTML = `
    <div class="inst-kv"><span>القسط</span><b>#${p.installment_number} · ${p.due_date}</b></div>
    <div class="inst-kv"><span>قيمة القسط</span><b>${fmt(p.amount)}</b></div>
    ${already > 0 ? `<div class="inst-kv"><span>اتحصّل قبل كده</span><b style="color:var(--success,#10b981)">${fmt(already)}</b></div>
    <div class="inst-kv"><span>المتبقّي على القسط</span><b>${fmt(left)}</b></div>` : ''}
    ${lateFee > 0 ? `<div class="inst-kv"><span>غرامة تأخير (${daysLate} يوم)</span><b style="color:var(--warning,#f59e0b)">${fmt(lateFee)}</b></div>` : ''}
  `;
  preparePayAmount();
  openModal('payModal');
}

// 💵 الزيادة عن القسط: توزيعها على الأقساط الجاية المفتوحة بالترتيب (نفس
//    حسبة السيرفر) — بترجّع القائمة وكام فضل من غير مكان لو الزيادة أكبر
//    من باقي العقد. لو مفيش بيانات الجدول (تحصيل من الطابور) بنرجّع null
//    والسيرفر هو اللي بيتحقق.
function carryPreview(ctx, extra) {
  const plan = INST.current;
  if (!plan || !Array.isArray(plan.payments) || plan.id !== ctx.row?.plan_id) return null;
  const targets = [];
  let left = r2(extra);
  const others = plan.payments.filter(x => x.id !== ctx.paymentId && x.status !== 'paid')
    .sort((a, b) => a.installment_number - b.installment_number);
  for (const n of others) {
    if (left <= 0.005) break;
    const nLeft = r2(n.amount - (Number(n.paid_amount) || 0));
    if (nLeft <= 0.005) continue;
    const take = r2(Math.min(nLeft, left));
    targets.push({ n: n.installment_number, take, completes: take >= nLeft - 0.005 });
    left = r2(left - take);
  }
  return { targets, unplaced: left };
}

function updatePayTotal() {
  const ctx = INST.payContext; if (!ctx) return;
  const waive = document.getElementById('pmWaive').checked;
  const left = r2(ctx.amount);
  const raw = Number(document.getElementById('pmAmount')?.value);
  const principal = (isFinite(raw) && raw > 0) ? r2(raw) : 0;
  const isFull = principal >= left - 0.005;
  const extra = principal > left + 0.005 ? r2(principal - left) : 0;

  // 💵 زيادة عن القسط → اختيار «خصم الزيادة من القسط القادم»
  const carryWrap = document.getElementById('pmCarryWrap');
  const carryChk = document.getElementById('pmCarry');
  const carryOn = !!(carryChk && carryChk.checked);
  let carryBad = false;
  if (carryWrap) {
    carryWrap.style.display = extra > 0 ? '' : 'none';
    if (extra > 0) {
      const preview = carryPreview(ctx, extra);
      const lbl = document.getElementById('pmCarryLabel');
      const ch = document.getElementById('pmCarryHint');
      if (lbl) lbl.textContent = `خصم الزيادة (${fmt(extra)}) من القسط القادم`;
      if (preview && preview.unplaced > 0.005) {
        carryBad = true;
        if (ch) { ch.className = 'pm-hint bad'; ch.textContent = `الزيادة أكبر من المتبقّي على باقي العقد بـ ${fmt(preview.unplaced)}`; }
      } else if (preview && ch) {
        ch.className = 'pm-hint partial';
        ch.textContent = preview.targets.map(t => `القسط ${t.n}: ${fmt(t.take)}${t.completes ? ' (يتقفل)' : ''}`).join(' · ');
      } else if (ch) {
        ch.className = 'pm-hint partial';
        ch.textContent = 'هتتوزع على الأقساط الجاية بالترتيب';
      }
    }
  }

  // الغرامة بتتحصّل مع الدفعة اللي بتقفل القسط بس — نفس منطق السيرفر
  const fee = (isFull && !waive) ? ctx.lateFee : 0;
  document.getElementById('pmTotal').textContent = fmt(r2(principal + fee));

  const hint = document.getElementById('pmHint');
  const btn = document.getElementById('pmConfirm');
  let bad = false, msg = '', cls = 'pm-hint';
  if (!principal) { bad = true; msg = 'اكتب المبلغ المحصّل'; cls += ' bad'; }
  else if (extra > 0 && (!carryOn || carryBad)) { bad = true; msg = carryBad ? `أكبر من المتبقّي على العقد كله` : `أكبر من المتبقّي (${fmt(left)}) — فعّل «خصم الزيادة من القسط القادم» أو قلّل المبلغ`; cls += ' bad'; }
  else if (extra > 0) { msg = `القسط هيتقفل + ${fmt(extra)} هتتخصم من الأقساط الجاية`; cls += ' partial'; }
  else if (!isFull) {
    msg = `دفعة جزئية — هيفضل ${fmt(r2(left - principal))} على القسط` +
          (ctx.lateFee > 0 ? ' · الغرامة هتتحصّل مع الدفعة اللي تقفله' : '');
    cls += ' partial';
  } else {
    msg = 'تحصيل كامل — القسط هيتقفل';
  }
  if (hint) { hint.className = cls; hint.textContent = msg; }
  if (btn) {
    btn.disabled = bad;
    btn.textContent = bad ? 'تأكيد التحصيل' : (extra > 0 ? 'تحصيل + خصم الزيادة' : (isFull ? 'تأكيد التحصيل' : 'تحصيل دفعة جزئية'));
  }
}

async function confirmPay() {
  const ctx = INST.payContext; if (!ctx) return;
  const btn = document.getElementById('pmConfirm'); btn.disabled = true;
  const waive = document.getElementById('pmWaive').checked;
  const wallet = walletPayload('pmMethod', 'pmWallet');
  const method = wallet.payment_method;
  const amountRaw = Number(document.getElementById('pmAmount')?.value);
  const principal = (isFinite(amountRaw) && amountRaw > 0) ? r2(amountRaw) : r2(ctx.amount);
  try {
    // 💵 زيادة عن القسط → السيرفر يوزّعها على الأقساط الجاية (بعد موافقة المستخدم)
    const carryForward = principal > r2(ctx.amount) + 0.005 && !!document.getElementById('pmCarry')?.checked;
    const res = await fetch('elos-db://installment-pay/' + ctx.paymentId, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...wallet, amount: principal, late_fee: waive ? 0 : ctx.lateFee, carry_forward: carryForward })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل التحصيل');
    const carriedTxt = (Number(data.carry_extra) > 0 && Array.isArray(data.carried))
      ? ` + ${fmt(data.carry_extra)} اتخصمت من ${data.carried.map(c => `القسط #${c.installment_number}${c.completed ? ' (اتقفل)' : ''}`).join('، ')}`
      : '';
    instToast(
      (data.partial
        ? `دفعة جزئية ${fmt(data.collected)} — متبقّي ${fmt(data.remaining_on_installment)} على القسط #${ctx.installmentNumber}`
        : `تم سداد القسط #${ctx.installmentNumber} بالكامل` + (data.late_fee > 0 ? ` (+ غرامة ${fmt(data.late_fee)})` : '')) + carriedTxt,
      'success', carriedTxt ? 6000 : undefined);
    closeModal('payModal');

    // إيصال التحصيل — بيتطبع/بيتبعت بعد نجاح العملية بس.
    // ⚠️ الاتنين لازم يتندهوا **قبل** إعادة تحميل الطابور تحت، لأن حسبة
    //    «المتبقّي على العقد» بتعتمد على INST.dueRows قبل الدفعة دي.
    const receiptData = {
      method, lateFee: Number(data.late_fee) || 0, total: Number(data.total_collected) || 0,
      collected: Number(data.collected) || principal,
      partial: !!data.partial, leftOnInstallment: Number(data.remaining_on_installment) || 0
    };
    if (document.getElementById('pmPrint')?.checked) printPaymentReceipt(ctx, receiptData);
    if (document.getElementById('pmWhatsapp')?.checked) sendPaymentReceiptWhatsApp(ctx, receiptData);

    // تحديث كل حاجة متأثرة: الأرقام + الطابور + العقود، والعقد المفتوح لو موجود
    await Promise.all([loadStats(), loadDueQueue(), loadContracts()]);
    if (!ctx.fromQueue && INST.current) await openContract(INST.current.id);
  } catch (e) { instToast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

// ═══════════════════════════════════════════════════════════════
// 💬 إيصال التحصيل واتساب
//    الإيصال المطبوع بيفضل للمحل، والزبون بيمشي من غير أي إثبات. الرسالة
//    دي هي إثباته: اتحصّل كام، فضل كام على القسط، وكام على العقد كله.
// ═══════════════════════════════════════════════════════════════
const PM_WA_KEY = 'elos_inst_wa_receipt';

function onPmWhatsappToggle() {
  const chk = document.getElementById('pmWhatsapp');
  try { localStorage.setItem(PM_WA_KEY, chk && chk.checked ? '1' : '0'); } catch (_) {}
}

// بيتنده مع كل فتحة للمودال: بيرجّع اختيار المستخدم المحفوظ، وبيقفل
// الخيار لو العميل مالوش رقم — إرسال من غير رقم بيفتح واتساب فاضي
function syncPmWhatsapp() {
  const chk = document.getElementById('pmWhatsapp');
  const lbl = document.getElementById('pmWhatsappLabel');
  const note = document.getElementById('pmWhatsappNote');
  if (!chk) return;
  const phone = (INST.payContext && INST.payContext.row && INST.payContext.row.client_phone) || '';
  let saved = false;
  try { saved = localStorage.getItem(PM_WA_KEY) === '1'; } catch (_) {}

  chk.disabled = !phone;
  chk.checked = !!phone && saved;
  if (lbl) lbl.style.opacity = phone ? '' : '0.5';
  if (note) note.textContent = phone ? '' : 'العميل مالوش رقم موبايل مسجّل.';
}

function buildPaymentReceiptText(ctx, res) {
  const r = ctx.row || {};
  const shop = getShopInfo();
  let cur = 'ج.م';
  try { cur = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || 'ج.م').trim() || 'ج.م'; } catch (e) {}

  const collected = Number(res.collected != null ? res.collected : ctx.amount) || 0;
  const lateFee = Number(res.lateFee) || 0;
  const total = Number(res.total) || (collected + lateFee);
  const leftOnInst = Number(res.leftOnInstallment) || 0;
  // باقي أقساط نفس العقد + اللي فضل على القسط ده (نفس حسبة الإيصال المطبوع)
  const restOfPlan = INST.dueRows
    .filter(x => x.plan_id === r.plan_id && x.payment_id !== ctx.paymentId)
    .reduce((sum, x) => sum + Number(x.amount || 0), 0) + leftOnInst;

  let m = `✅ *${shop.name}*\n`;
  m += `إيصال تحصيل قسط\n`;
  m += `━━━━━━━━━━━━━━\n`;
  if (r.client_name) m += `العميل: ${r.client_name}\n`;
  m += `الجهاز: ${r.device_name || 'جهاز'}\n`;
  m += `القسط: ${ctx.installmentNumber} من ${r.installments_count || '—'}\n`;
  m += `التاريخ: ${todayStr()}\n`;
  m += `━━━━━━━━━━━━━━\n`;
  m += `المحصّل: *${fmt(collected)} ${cur}*\n`;
  if (lateFee > 0) {
    m += `غرامة تأخير: ${fmt(lateFee)} ${cur}\n`;
    m += `الإجمالي المدفوع: *${fmt(total)} ${cur}*\n`;
  }
  if (res.partial && leftOnInst > 0) {
    m += `متبقّي على القسط ده: ${fmt(leftOnInst)} ${cur}\n`;
  } else {
    m += `القسط ده اتقفل بالكامل ✔️\n`;
  }
  m += `━━━━━━━━━━━━━━\n`;
  m += restOfPlan > 0.005
    ? `المتبقّي على العقد: *${fmt(restOfPlan)} ${cur}*`
    : `🎉 مبروك — العقد اتسدد بالكامل`;
  if (shop.phone) m += `\n\n${shop.name} 📞 ${shop.phone}`;
  return m;
}

function sendPaymentReceiptWhatsApp(ctx, res) {
  const r = ctx.row || {};
  if (!r.client_phone) return;
  window.elosSendWhatsApp({
    phone: r.client_phone,
    text: buildPaymentReceiptText(ctx, res),
    customerName: r.client_name || '',
    ref: 'installment_payment_' + ctx.paymentId
  });
}

// ── إيصال تحصيل القسط ──
// بيستخدم قالب الإيصالات الموحّد (receipt-builder.js) عشان يورث قالب المحل
// ولغته ومقاس الورق وإعداد الطباعة الصامتة — بدل قالب خاص بالصفحة دي.
function printPaymentReceipt(ctx, res) {
  if (typeof window.buildReceiptHTML !== 'function' || typeof window.printReceiptHTML !== 'function') {
    return instToast('قوالب الإيصالات مش محمّلة', 'warning');
  }
  const r = ctx.row || {};
  const collected = Number(res.collected != null ? res.collected : ctx.amount) || 0;
  const lateFee = Number(res.lateFee) || 0;
  const total = Number(res.total) || (collected + lateFee);
  const leftOnInst = Number(res.leftOnInstallment) || 0;
  // المتبقي بعد الدفعة دي = باقي أقساط نفس العقد + اللي فضل على القسط ده
  const restOfPlan = INST.dueRows
    .filter(x => x.plan_id === r.plan_id && x.payment_id !== ctx.paymentId)
    .reduce((s, x) => s + Number(x.amount || 0), 0) + leftOnInst;

  try {
    const html = window.buildReceiptHTML({
      invoiceNumber: r.invoice_number || ('INST-' + ctx.paymentId),
      sellerName: (typeof window.elosCurrentSellerName === 'function') ? window.elosCurrentSellerName() : '',
      customerName: r.client_name || '',
      customerPhone: r.client_phone || '',
      items: [{
        name: `قسط ${ctx.installmentNumber}/${r.installments_count || ''}` + (res.partial ? ' (دفعة جزئية)' : ''),
        qty: 1,
        price: collected,
        details: (r.device_name || '') + (r.due_date ? ` · استحقاق ${r.due_date}` : '') +
                 (res.partial ? ` · قيمة القسط ${fmt(ctx.fullAmount || ctx.amount)}` : '')
      }],
      subtotal: collected,
      extraFeesAmount: lateFee,
      extraFeesLabel: lateFee > 0 ? `غرامة تأخير (${ctx.daysLate} يوم)` : '',
      total: total,
      paidAmount: total,
      remaining: 0,
      paymentMethod: res.method || 'cash'
    });
    // سطور المتبقي — معلومة العميل بيسأل عليها كل مرة
    const lines = [];
    if (res.partial && leftOnInst > 0) {
      lines.push(`متبقّي على القسط ده: ${fmt(leftOnInst)} ج.م`);
    }
    lines.push(restOfPlan > 0 ? `المتبقي على العقد: ${fmt(restOfPlan)} ج.م` : '✅ العقد اكتمل — مفيش أقساط متبقية');
    const note = `<div style="text-align:center;font-size:10px;font-weight:800;border:1px dashed #000;border-radius:4px;padding:3px 5px;margin:4px auto;max-width:95%">${lines.join('<br>')}</div>`;
    window.printReceiptHTML(html.replace('</body>', note + '</body>'), '🖨️ تم إرسال إيصال التحصيل');
  } catch (e) {
    console.error('[Installments] receipt error:', e);
    instToast('تعذّر إنشاء إيصال التحصيل', 'error');
  }
}

// ── تسوية مبكرة ──
// ═══════════════════════════════════════════════════════════════
// ✏️ تعديل عقد / 🗑️ حذف عقد
// ═══════════════════════════════════════════════════════════════
function openEditContract() {
  const plan = INST.current; if (!plan) return;
  const payments = plan.payments || [];
  const hasCollections = payments.some(p => p.status === 'paid' || (Number(p.paid_amount) || 0) > 0.005);
  INST.editLocked = hasCollections;

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v == null ? '' : v; };
  set('emStart', plan.start_date || '');
  set('emMonths', plan.installments_count || '');
  set('emMonthly', plan.installment_amount || '');
  set('emLateFee', plan.late_fee_per_day || 0);
  set('emNationalId', plan.client_national_id || '');
  set('emGuarantorName', plan.guarantor_name || '');
  set('emGuarantorPhone', plan.guarantor_phone || '');
  set('emGuarantorNid', plan.guarantor_national_id || '');
  set('emNotes', plan.notes || '');

  const sched = document.getElementById('emSchedule');
  const lock = document.getElementById('emScheduleLock');
  ['emStart', 'emMonths', 'emMonthly'].forEach(id => { const el = document.getElementById(id); if (el) el.disabled = hasCollections; });
  if (sched) sched.style.opacity = hasCollections ? '.55' : '1';
  if (lock) lock.style.display = hasCollections ? '' : 'none';
  document.getElementById('emPayable').textContent = fmt(plan.remaining_amount);
  updateEditPreview();
  openModal('editModal');
}

// معاينة القسط: نفس قاعدة السيرفر — القيمة المخصصة لازم ≥ المتساوي وأقل من إجمالي/(n−1)
function updateEditPreview() {
  const plan = INST.current; if (!plan) return;
  const payable = r2(plan.remaining_amount);
  const months = Math.max(1, parseInt(document.getElementById('emMonths')?.value) || 1);
  const even = r2(payable / months);
  const custom = r2(Number(document.getElementById('emMonthly')?.value) || 0);
  const useCustom = custom > 0 && months > 1 && custom >= even - 0.005 && custom * (months - 1) < payable;
  const monthly = useCustom ? custom : even;
  const last = r2(payable - monthly * (months - 1));
  const el = document.getElementById('emPreview');
  if (!el) return;
  if (custom > 0 && !useCustom && months > 1) {
    el.className = 'pm-hint bad';
    el.textContent = `قيمة القسط لازم تكون بين ${fmt(even)} وأقل من ${fmt(r2(payable / (months - 1)))} — هنرجع للتقسيط المتساوي`;
  } else {
    el.className = 'pm-hint partial';
    el.textContent = `${months} قسط × ${fmt(monthly)}` + (Math.abs(last - monthly) > 0.005 ? ` (آخر قسط ${fmt(last)})` : '');
  }
}

async function saveEditContract() {
  const plan = INST.current; if (!plan) return;
  const btn = document.getElementById('emSave'); if (btn) btn.disabled = true;
  const v = (id) => (document.getElementById(id)?.value ?? '').toString().trim();
  const payload = {
    late_fee_per_day: Number(v('emLateFee')) || 0,
    client_national_id: v('emNationalId'),
    guarantor_name: v('emGuarantorName'),
    guarantor_phone: v('emGuarantorPhone'),
    guarantor_national_id: v('emGuarantorNid'),
    notes: v('emNotes')
  };
  if (!INST.editLocked) {
    const start = v('emStart'), months = parseInt(v('emMonths')) || 0, custom = Number(v('emMonthly')) || 0;
    if (!start) { instToast('تاريخ أول قسط مطلوب', 'error'); if (btn) btn.disabled = false; return; }
    if (months < 1 || months > 120) { instToast('عدد الشهور غير صحيح', 'error'); if (btn) btn.disabled = false; return; }
    const changed = start !== plan.start_date || months !== Number(plan.installments_count) || Math.abs(custom - Number(plan.installment_amount)) > 0.005;
    if (changed) { payload.start_date = start; payload.months = months; payload.custom_monthly = custom; }
  }
  try {
    const res = await fetch('elos-db://installment-update/' + plan.id, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل التعديل');
    instToast(data.message || 'تم تعديل العقد', 'success');
    closeModal('editModal');
    await Promise.all([loadStats(), loadDueQueue(), loadContracts()]);
    await openContract(plan.id);
  } catch (e) { instToast(e.message, 'error'); }
  finally { if (btn) btn.disabled = false; }
}

async function deleteContract() {
  const plan = INST.current; if (!plan) return;
  const msg = `هتمسح عقد ${plan.client_name || ''} (${plan.device_name || 'جهاز'}) خالص:\n• الجهاز يرجع للمخزن\n• بيعة التقسيط ودين العميل يتشالوا\n• المقدم${Number(plan.admin_fees) > 0 ? ' والمصاريف الإدارية' : ''} (${fmt(r2(Number(plan.down_payment || 0) + Number(plan.admin_fees || 0)))}) يتعكس من الدرج\n\nمفيش رجوع في الخطوة دي.`;
  let ok = false;
  try {
    ok = window.showConfirm ? await window.showConfirm(msg, 'حذف العقد', 'إلغاء', 'danger') : window.confirm(msg);
  } catch (_) { ok = false; }
  if (!ok) return;
  try {
    const res = await fetch('elos-db://installment-delete/' + plan.id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل الحذف');
    instToast(data.message || 'تم مسح العقد', 'success');
    closeModal('detailsModal');
    INST.current = null;
    await Promise.all([loadStats(), loadDueQueue(), loadContracts()]);
  } catch (e) { instToast(e.message, 'error'); }
}

function openSettle() {
  const plan = INST.current; if (!plan) return;
  const payments = plan.payments || [];
  const unpaid = payments.filter(p => p.status !== 'paid');
  // المتبقّي بعد الدفعات الجزئية — لازم يطابق حساب السيرفر في installment-settle
  const unpaidSum = r2(unpaid.reduce((s, p) => s + (p.amount - (Number(p.paid_amount) || 0)), 0));
  const months = Number(plan.installments_count || payments.length);
  const rebate = r2(Number(plan.interest_amount || 0) * (unpaid.length / months));
  const settlementCash = r2(unpaidSum - rebate);

  document.getElementById('smInfo').innerHTML = `
    <div class="inst-kv"><span>أقساط متبقية</span><b>${unpaid.length}</b></div>
    <div class="inst-kv"><span>إجمالي المتبقي</span><b>${fmt(unpaidSum)}</b></div>
    <div class="inst-kv"><span>خصم فايدة (تسوية مبكرة)</span><b style="color:var(--success,#10b981)">- ${fmt(rebate)}</b></div>
    <div class="inst-kv" style="font-size:15px;"><span>المطلوب سداده الآن</span><b class="mono" style="color:var(--ds-brand,#00BCD4)">${fmt(settlementCash)}</b></div>
  `;
  openModal('settleModal');
}

async function confirmSettle() {
  const plan = INST.current; if (!plan) return;
  const btn = document.getElementById('smConfirm'); btn.disabled = true;
  try {
    const res = await fetch('elos-db://installment-settle/' + plan.id, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(walletPayload('smMethod', 'smWallet'))
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل التسوية');
    instToast(`تمت التسوية — حُصّل ${fmt(data.settlement_cash)} ج.م`, 'success');
    closeModal('settleModal');
    closeModal('detailsModal');
    await loadStats(); await loadContracts();
  } catch (e) { instToast(e.message, 'error'); }
  finally { btn.disabled = false; }
}

// ── تبويبات ومودالات ──
const INST_TABS = { due: ['tabDue', 'paneDue'], list: ['tabList', 'paneList'], new: ['tabNew', 'paneNew'] };

function switchTab(t) {
  if (!INST_TABS[t]) t = 'due';
  INST.tab = t;
  for (const k in INST_TABS) {
    const [btnId, paneId] = INST_TABS[k];
    document.getElementById(btnId)?.classList.toggle('active', k === t);
    const pane = document.getElementById(paneId);
    if (pane) pane.style.display = k === t ? '' : 'none';
  }
  if (t === 'due') { loadStats(); loadDueQueue(); }
  else if (t === 'list') { loadStats(); loadContracts(); }
}
function openModal(id) { document.getElementById(id).classList.add('show'); }
function closeModal(id) { document.getElementById(id).classList.remove('show'); }

// ⎋ Escape يقفل المودال المفتوح — قبل كده الخروج الوحيد كان زرار ✕ بالماوس.
// الترتيب من الأصغر للأكبر: مودالات التحصيل/التسوية بتتفتح **فوق** مودال
// التفاصيل، فلازم تتقفل هي الأول والتفاصيل تفضل مفتوحة تحتها.
const INST_MODAL_STACK = ['editModal', 'shortcutsModal', 'newClientModal', 'payModal', 'settleModal', 'breakdownModal', 'detailsModal'];

// «؟» بتفتح شاشة الاختصارات — إلا لو المستخدم بيكتب في حقل
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key !== '؟' && e.key !== '?') return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  e.preventDefault();
  openModal('shortcutsModal');
});
// مودال تأكيد مفتوح فوق الكل (showConfirm) ليه معالج Escape بتاعه — مانتدخلش.
function instConfirmDialogOpen() {
  return !!document.querySelector('.elos-modal-overlay, #confirmDialogCancel');
}
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || instConfirmDialogOpen()) return;
  for (const id of INST_MODAL_STACK) {
    const el = document.getElementById(id);
    if (el && el.classList.contains('show')) {
      e.preventDefault();
      closeModal(id);
      return;
    }
  }
});

// ═══════════════════════════════════════════════════════════════
// 🔍 «الرقم ده جه منين» — تفكيك شرايح الـKPI
// نفس فكرة «تفاصيل الشفت» في الصيانة ومودال الرئيسية: الرقم مايفضلش أعمى.
// الصفوف بتتجاب عند الفتح بس (مش مع تحميل الصفحة).
// ═══════════════════════════════════════════════════════════════
const BD_KINDS = {
  overdue:     { title: 'متأخرات', mode: 'payments' },
  due_today:   { title: 'مستحق اليوم', mode: 'payments' },
  outstanding: { title: 'المتبقي على العملاء', mode: 'payments' },
  collected:   { title: 'محصّل الشهر', mode: 'collected' },
  interest:    { title: 'أرباح الفوايد', mode: 'plans' },
  active:      { title: 'عقود نشطة', mode: 'plans' }
};

async function openBreakdown(kind) {
  const meta = BD_KINDS[kind];
  if (!meta) return;
  document.getElementById('bdTitle').textContent = meta.title;
  document.getElementById('bdBody').innerHTML = '<div class="inst-empty">جارٍ التحميل…</div>';
  openModal('breakdownModal');
  try {
    const res = await fetch('elos-db://installment-breakdown?kind=' + encodeURIComponent(kind));
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    renderBreakdown(meta, data);
  } catch (e) {
    console.error('[Installments] breakdown error:', e);
    document.getElementById('bdBody').innerHTML = '<div class="inst-empty">تعذّر تحميل التفاصيل</div>';
  }
}

function renderBreakdown(meta, data) {
  const rows = data.rows || [];
  const body = document.getElementById('bdBody');
  if (!rows.length) { body.innerHTML = '<div class="inst-empty">مفيش بيانات وراء الرقم ده</div>'; return; }
  const today = todayStr();
  let head = '', tbody = '', total = 0, totalLabel = 'الإجمالي';

  if (meta.mode === 'payments') {
    head = '<tr><th>العميل</th><th>الجهاز</th><th>القسط</th><th>الاستحقاق</th><th class="bd-num">المبلغ</th></tr>';
    tbody = rows.map(r => {
      total += Number(r.amount) || 0;
      const late = r.due_date < today;
      return `<tr>
        <td>${esc(r.client_name || '—')}<div style="font-size:11px;opacity:.7;direction:ltr;text-align:right">${esc(r.client_phone || '')}</div></td>
        <td>${esc(r.device_name || 'جهاز')}</td>
        <td>#${r.installment_number}</td>
        <td class="${late ? 'bd-late' : ''}">${r.due_date}${late ? ` <span style="font-size:11px">(${r.days_late} يوم)</span>` : ''}</td>
        <td class="bd-num">${fmt(r.amount)}</td>
      </tr>`;
    }).join('');
  } else if (meta.mode === 'collected') {
    head = '<tr><th>العميل</th><th>الجهاز</th><th>القسط</th><th>تاريخ السداد</th><th class="bd-num">المحصّل</th></tr>';
    tbody = rows.map(r => {
      const got = (Number(r.amount) || 0) + (Number(r.late_fee) || 0);
      total += got;
      return `<tr>
        <td>${esc(r.client_name || '—')}</td>
        <td>${esc(r.device_name || 'جهاز')}</td>
        <td>#${r.installment_number}</td>
        <td>${String(r.paid_date || '').slice(0, 16).replace('T', ' ')}</td>
        <td class="bd-num">${fmt(got)}${r.late_fee > 0 ? `<div style="font-size:11px;color:var(--warning,#f59e0b)">منها ${fmt(r.late_fee)} غرامة</div>` : ''}</td>
      </tr>`;
    }).join('');
  } else { // plans — الفوايد أو العقود النشطة
    const isInterest = data.kind === 'interest';
    totalLabel = isInterest ? 'إجمالي الفوايد' : 'إجمالي المتبقي';
    head = `<tr><th>العميل</th><th>الجهاز</th><th>المدة</th><th>مدفوع</th><th class="bd-num">${isInterest ? 'الفايدة' : 'المتبقي'}</th></tr>`;
    tbody = rows.map(r => {
      const v = isInterest ? Number(r.interest_amount) || 0 : Number(r.remaining_amount) || 0;
      total += v;
      return `<tr>
        <td>${esc(r.client_name || '—')}</td>
        <td>${esc(r.device_name || 'جهاز')}</td>
        <td>${r.installments_count} شهر${isInterest && r.annual_rate ? ` · ${fmt(r.annual_rate)}%` : ''}</td>
        <td>${r.paid_count}/${r.installments_count}</td>
        <td class="bd-num">${fmt(v)}</td>
      </tr>`;
    }).join('');
  }

  body.innerHTML = `
    <table class="bd-table"><thead>${head}</thead><tbody>${tbody}</tbody></table>
    <div class="bd-foot"><span>${rows.length} سطر</span><span>${totalLabel}: <span class="bd-num">${fmt(total)}</span></span></div>`;
}

// ═══════════════════════════════════════════════════════════════
// ⌨️ اختصارات الكيبورد
// shortcutKey بيقرا المفتاح الفيزيائي (e.code) فبتشتغل مع الكيبورد
// العربي ومع الكابس لوك — زي باقي الصفحات.
// ═══════════════════════════════════════════════════════════════
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const key = (window.shortcutKey ? window.shortcutKey(e) : (e.key || '').toLowerCase());

  if (key === 'k') {                       // بحث في طابور التحصيل
    e.preventDefault();
    if (INST.tab !== 'due') switchTab('due');
    document.getElementById('dueSearch')?.focus();
  } else if (key === 'r') {                // تحديث — بتوست عشان المستخدم يشوف إنه حصل
    e.preventDefault();
    instToast('جارٍ التحديث…', 'info');
    Promise.all([loadStats(), loadDueQueue(), loadContracts()])
      .then(() => instToast('تم التحديث', 'success'))
      .catch(() => instToast('تعذّر التحديث', 'error'));
  } else if (key === 'n') {                // عقد جديد — الفوكس على بحث الجهاز
    e.preventDefault();
    switchTab('new');
    document.getElementById('fDeviceSearch')?.focus();
  }
});

// ربط شرايح الـKPI بمودال التفكيك (بدل onclick في الـHTML)
function bindKpiChips() {
  document.querySelectorAll('.inst-kpi').forEach(btn => {
    btn.addEventListener('click', () => openBreakdown(btn.dataset.kind));
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bindKpiChips, { once: true });
} else {
  bindKpiChips();
}

// ═══════════════════════════════════════════════════════════════
// 🧾 طباعة / PDF / واتساب لعقد التقسيط
// ═══════════════════════════════════════════════════════════════

function getShopInfo() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
  return {
    name: s.companyName || ElosBrand.fallback(),
    address: s.companyAddress || '',
    phone: s.companyPhone || '',
    logo: s.companyLogo || ''
  };
}

// تطبيع رقم الواتساب حسب كود الدولة المشتق من العملة (SAR→966 السعودية، غير كده→20 مصر)
if (!window.waFormatPhone) window.waFormatPhone = function (raw) {
  if (!raw) return '';
  var d = String(raw).replace(/[^0-9]/g, '');
  if (!d) return '';
  if (String(raw).trim().charAt(0) === '+') return d;
  var intl = ['966','971','965','973','968','974','962','964','218','216','212','213','249','20'];
  for (var i = 0; i < intl.length; i++) { if (d.indexOf(intl[i]) === 0 && d.length >= intl[i].length + 7) return d; }
  var sa = false;
  try { var c = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').toString().toUpperCase(); sa = (c === 'SAR' || c.indexOf('ريال') !== -1 || c.indexOf('ر.س') !== -1); } catch (e) {}
  if (d.charAt(0) === '0') return (sa ? '966' : '20') + d.slice(1);
  if (sa) { if (/^5\d{8}$/.test(d)) return '966' + d; }
  else if (/^1\d{9}$/.test(d)) return '20' + d;
  return d;
};
// تطبيع رقم الموبايل لصيغة wa.me (E.164 بدون +) — كود الدولة موحّد في window.waFormatPhone
function formatPhoneWa(raw) {
  return window.waFormatPhone(raw);
}

function planTotals(plan) {
  const principal = Number(plan.principal_amount || plan.total_amount || 0);
  const down = Number(plan.down_payment || 0);
  const interest = Number(plan.interest_amount || 0);
  const admin = Number(plan.admin_fees || 0);
  const payable = Number(plan.remaining_amount || 0);
  const grand = r2(down + admin + payable);
  return { principal, down, interest, admin, payable, grand };
}

// محتوى العقد (HTML داخلي — يُستخدم للطباعة والـ PDF)
function buildContractInner(plan) {
  const shop = getShopInfo();
  const t = planTotals(plan);
  const payments = plan.payments || [];
  const paidCount = payments.filter(p => p.status === 'paid').length;
  const today = todayStr();

  const rows = payments.map(p => {
    const overdue = p.status !== 'paid' && p.due_date < today;
    const st = p.status === 'paid' ? 'مدفوع' : (overdue ? 'متأخر' : 'مستحق');
    const color = p.status === 'paid' ? '#16a34a' : (overdue ? '#dc2626' : '#334155');
    const late = (p.status === 'paid' && p.late_fee > 0) ? ` (+${fmt(p.late_fee)} غرامة)` : '';
    const paidOn = p.status === 'paid' && p.paid_date ? String(p.paid_date).slice(0, 10) : '—';
    return `<tr>
      <td>${p.installment_number}</td>
      <td>${p.due_date}</td>
      <td>${fmt(p.amount)}${late}</td>
      <td style="color:${color};font-weight:700">${st}</td>
      <td>${paidOn}</td>
    </tr>`;
  }).join('');

  const guarantorBlock = (plan.guarantor_name || plan.guarantor_phone || plan.guarantor_national_id) ? `
    <div class="party">
      <div class="party-h">الضامن</div>
      <div>الاسم: <b>${esc(plan.guarantor_name || '—')}</b></div>
      <div>التليفون: <b>${esc(plan.guarantor_phone || '—')}</b></div>
      <div>${esc(nidLabel())}: <b>${esc(plan.guarantor_national_id || '—')}</b></div>
    </div>` : '';

  return `
  <div class="contract" dir="rtl">
    <div class="head">
      ${shop.logo ? `<img src="${shop.logo}" class="logo">` : ''}
      <div class="shop">
        <div class="shop-name">${esc(shop.name)}</div>
        ${shop.address ? `<div class="shop-sub">${esc(shop.address)}</div>` : ''}
        ${shop.phone ? `<div class="shop-sub">📞 ${esc(shop.phone)}</div>` : ''}
      </div>
    </div>
    <div class="title">عقد بيع بالتقسيط</div>
    <div class="meta">
      <span>رقم العقد: <b>${esc(plan.invoice_number || plan.id)}</b></span>
      <span>التاريخ: <b>${String(plan.created_at || '').slice(0, 10) || todayStr()}</b></span>
    </div>

    <div class="parties">
      <div class="party">
        <div class="party-h">العميل</div>
        <div>الاسم: <b>${esc(plan.client_name || '—')}</b></div>
        <div>التليفون: <b>${esc(plan.client_phone || '—')}</b></div>
        <div>${esc(nidLabel())}: <b>${esc(plan.client_national_id || '—')}</b></div>
      </div>
      ${guarantorBlock}
    </div>

    <div class="device">الجهاز: <b>${esc(plan.device_name || 'جهاز')}</b></div>

    <table class="fin">
      <tr><td>سعر الجهاز</td><td>${fmt(t.principal)}</td><td>الفايدة (${fmt(plan.annual_rate)}% سنويًا)</td><td>${fmt(t.interest)}</td></tr>
      <tr><td>المقدم</td><td>${fmt(t.down)}</td><td>المصاريف الإدارية</td><td>${fmt(t.admin)}</td></tr>
      <tr><td>عدد الأقساط</td><td>${plan.installments_count} شهر</td><td>القسط الشهري</td><td>${fmt(plan.installment_amount)}</td></tr>
      <tr class="grand"><td>إجمالي المقسّط</td><td>${fmt(t.payable)}</td><td>إجمالي ما يدفعه العميل</td><td>${fmt(t.grand)}</td></tr>
    </table>

    <div class="sched-h">جدول الأقساط (${paidCount}/${plan.installments_count} مدفوع)</div>
    <table class="sched">
      <thead><tr><th>#</th><th>تاريخ الاستحقاق</th><th>المبلغ</th><th>الحالة</th><th>تاريخ السداد</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>

    <div class="terms">
      أقرّ أنا الموقّع أدناه (العميل) باستلام الجهاز الموضّح أعلاه، والالتزام بسداد الأقساط في مواعيدها.
      يستحق على الأقساط المتأخرة غرامة تأخير${Number(plan.late_fee_per_day) > 0 ? ` بقيمة ${fmt(plan.late_fee_per_day)} ج.م عن كل يوم تأخير` : ' حسب الاتفاق'}.
    </div>
    <div class="signs">
      <div class="sign">توقيع العميل<br><span></span></div>
      ${guarantorBlock ? '<div class="sign">توقيع الضامن<br><span></span></div>' : ''}
      <div class="sign">عن المحل<br><span></span></div>
    </div>
  </div>`;
}

const CONTRACT_CSS = `
  * { box-sizing: border-box; }
  body { font-family: "Tajawal", "Segoe UI", Tahoma, sans-serif; color: #0f172a; margin: 0; padding: 16px; background: #fff; }
  .contract { max-width: 800px; margin: 0 auto; font-size: 13px; }
  .head { display: flex; align-items: center; gap: 14px; border-bottom: 2px solid #0ea5b7; padding-bottom: 10px; }
  .logo { width: 60px; height: 60px; object-fit: contain; border-radius: 8px; }
  .shop-name { font-size: 22px; font-weight: 800; }
  .shop-sub { font-size: 12px; color: #475569; }
  .title { text-align: center; font-size: 18px; font-weight: 800; margin: 14px 0 8px; color: #0ea5b7; }
  .meta { display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 12px; }
  .parties { display: flex; gap: 12px; margin-bottom: 12px; }
  .party { flex: 1; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; font-size: 12px; line-height: 1.7; }
  .party-h { font-weight: 800; color: #0ea5b7; margin-bottom: 4px; }
  .device { background: #f1f5f9; border-radius: 8px; padding: 8px 12px; margin-bottom: 12px; }
  table.fin { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  table.fin td { border: 1px solid #cbd5e1; padding: 7px 10px; font-size: 12.5px; }
  table.fin td:nth-child(odd) { color: #475569; background: #f8fafc; width: 25%; }
  table.fin td:nth-child(even) { font-weight: 800; width: 25%; }
  table.fin tr.grand td:nth-child(even) { color: #0ea5b7; }
  .sched-h { font-weight: 800; margin-bottom: 6px; }
  table.sched { width: 100%; border-collapse: collapse; font-size: 12px; }
  table.sched th, table.sched td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: center; }
  table.sched th { background: #0ea5b7; color: #fff; }
  table.sched tr:nth-child(even) td { background: #f8fafc; }
  .terms { font-size: 11.5px; color: #475569; margin: 14px 0; line-height: 1.7; border-top: 1px dashed #cbd5e1; padding-top: 10px; }
  .signs { display: flex; justify-content: space-between; gap: 16px; margin-top: 22px; }
  .sign { flex: 1; text-align: center; font-size: 12px; font-weight: 700; }
  .sign span { display: block; border-top: 1px solid #475569; margin-top: 38px; }
  @media print { body { padding: 0; } .contract { max-width: 100%; } }
`;

function buildContractDoc(plan) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="UTF-8">
    <title>عقد تقسيط ${esc(plan.invoice_number || plan.id)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Tajawal:wght@400;700;800&display=swap" rel="stylesheet">
    <style>${CONTRACT_CSS}</style></head><body>${buildContractInner(plan)}</body></html>`;
}

function printContract() {
  const plan = INST.current; if (!plan) return;
  const w = window.open('', '_blank', 'width=820,height=700');
  if (!w) return instToast('فشل فتح نافذة الطباعة', 'error');
  w.document.write(buildContractDoc(plan) + '<scr' + 'ipt>setTimeout(function(){window.print();},400)</scr' + 'ipt>');
  w.document.close();
}

// تحميل مكتبة الـ PDF عند الطلب — html2pdf.min.js هي نسخة الـ bundle (شاملة jsPDF
// و html2canvas جواها، ~900KB) وكانت محمّلة دايماً في صفحة keepAlive عايشة في
// الرام + معاها نسخ منفصلة زيادة من jspdf و html2canvas (~560KB كمان) — وهي
// مستخدمة هنا بس في تصدير العقد
let _pdfLibsPromise = null;
function ensurePdfLibs() {
  if (typeof html2pdf !== 'undefined') return Promise.resolve();
  if (_pdfLibsPromise) return _pdfLibsPromise;
  _pdfLibsPromise = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'libs/html2pdf.min.js';
    s.onload = res;
    s.onerror = () => { _pdfLibsPromise = null; rej(new Error('فشل تحميل html2pdf')); };
    document.head.appendChild(s);
  });
  return _pdfLibsPromise;
}

async function exportContractPDF() {
  const plan = INST.current; if (!plan) return;
  instToast('جارٍ إنشاء الـ PDF…', 'info');
  try {
    await ensurePdfLibs();
  } catch (e) {
    return instToast('مكتبة الـ PDF غير محمّلة', 'error');
  }

  // ⚠️ عنصر منفصل (detached) — مانثبّتوش بـ position:fixed;left:-9999px لأن ده بيخلي
  // html2canvas يطلّع صفحة بيضا. html2pdf بيلحقه مؤقتًا للصفحة وقت الالتقاط.
  const holder = document.createElement('div');
  holder.style.cssText = 'width:800px;background:#fff;';
  holder.innerHTML = `<style>${CONTRACT_CSS}</style>` + buildContractInner(plan);

  try {
    // ننتظر تحميل أي صور (اللوجو) قبل الالتقاط — وإلا تطلع الصورة فاضية/الصفحة بيضا
    const imgs = Array.from(holder.querySelectorAll('img'));
    await Promise.all(imgs.map(img => (img.complete && img.naturalWidth)
      ? Promise.resolve()
      : new Promise(res => { img.onload = img.onerror = () => res(); setTimeout(res, 1500); })));
    // مهلة بسيطة لضمان رسم الخطوط
    await new Promise(r => setTimeout(r, 120));

    await html2pdf().set({
      margin: [8, 8, 8, 8],
      filename: `عقد_تقسيط_${plan.invoice_number || plan.id}.pdf`,
      image: { type: 'jpeg', quality: 0.97 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff', letterRendering: true },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
    }).from(holder).save();
    instToast('تم حفظ الـ PDF', 'success');
  } catch (e) {
    console.error('[Installments] PDF error:', e);
    instToast('تعذّر إنشاء الـ PDF', 'error');
  } finally {
    if (holder.parentNode) holder.parentNode.removeChild(holder);
  }
}

function buildContractText(plan) {
  const shop = getShopInfo();
  const t = planTotals(plan);
  const payments = plan.payments || [];
  const today = todayStr();
  let msg = `🧾 *${shop.name}*\n*عقد تقسيط* رقم ${plan.invoice_number || plan.id}\n`;
  msg += `العميل: ${plan.client_name || ''}\n`;
  msg += `الجهاز: ${plan.device_name || 'جهاز'}\n`;
  msg += `━━━━━━━━━━━━━━\n`;
  msg += `سعر الجهاز: ${fmt(t.principal)} ج.م\n`;
  msg += `المقدم: ${fmt(t.down)} ج.م\n`;
  if (t.interest > 0) msg += `الفايدة (${fmt(plan.annual_rate)}%): ${fmt(t.interest)} ج.م\n`;
  if (t.admin > 0) msg += `مصاريف إدارية: ${fmt(t.admin)} ج.م\n`;
  msg += `القسط الشهري: *${fmt(plan.installment_amount)} ج.م* × ${plan.installments_count} شهر\n`;
  msg += `إجمالي المقسّط: ${fmt(t.payable)} ج.م\n`;
  msg += `━━━━━━━━━━━━━━\n*جدول الأقساط:*\n`;
  payments.forEach(p => {
    const icon = p.status === 'paid' ? '✅' : (p.due_date < today ? '⚠️' : '🔹');
    msg += `${icon} ${p.installment_number}) ${p.due_date} — ${fmt(p.amount)} ج.م\n`;
  });
  const remaining = payments.filter(p => p.status !== 'paid')
    .reduce((s, p) => s + (p.amount - (Number(p.paid_amount) || 0)), 0);
  msg += `━━━━━━━━━━━━━━\nالمتبقي: *${fmt(remaining)} ج.م*`;
  if (shop.phone) msg += `\n\n${shop.name} 📞 ${shop.phone}`;
  return msg;
}

function sendContractWhatsApp() {
  const plan = INST.current; if (!plan) return;
  let msg = buildContractText(plan);
  try { var _curMsg = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') msg = msg.replace(/ج\.م/g, _curMsg); } catch (e) {}
  // إرسال موحّد: خدمة Baileys أو wa.me
  window.elosSendWhatsApp({ phone: plan.client_phone || '', text: msg, customerName: plan.client_name || '' });
}

