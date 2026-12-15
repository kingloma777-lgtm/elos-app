// ═══════════════════════════════════════════════════════════════
// 💱 قسم التحويلات المستقل — منطق الصفحة
// مالياً منفصل تماماً عن درج الـ POS (محافظ + أرصدة خاصة)
// ═══════════════════════════════════════════════════════════════

const TW = { wallets: [], cashWallet: null, clients: [], rates: {}, direction: 'deposit', submitting: false, idemKey: null };

// مفتاح idempotency: ثابت عبر محاولات الإرسال للتحويل نفسه (يُصفّر بعد النجاح)،
// عشان لو الرد ضاع والمستخدم ضغط تاني السيرفر يرجّع نفس التحويل بدل ما يكرّره.
function twNewIdemKey() {
  try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
  return 'tw_' + Date.now() + '_' + Math.random().toString(36).slice(2);
}

const TW_TYPE_NAMES = {
  vodafone_cash: 'فودافون كاش', etisalat_cash: 'اتصالات كاش', orange_cash: 'اورنج كاش',
  we_pay: 'وي باي', instapay: 'انستاباي', other: 'أخرى'
};

function fmt(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
}
function twToast(msg, type) {
  if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  else console.log('[Transfers]', type || 'info', msg);
}
function esc(s) {
  const d = document.createElement('div'); d.textContent = String(s == null ? '' : s); return d.innerHTML;
}

window.initTransfers = async function () {
  try {
    restoreCommMode();
    renderDirHint();
    await loadCommissionRates();
    await loadWallets();
    await loadClients();
    logPreset('week'); // بيظبط نطاق السجل (7 أيام) وبيحمّله
  } catch (e) {
    console.error('[Transfers] init error:', e);
  }
};

// ═══════════════════════════════════════════════════════════════
// 🔎 بيكر بحث العميل (للتحويل الآجل)
// القايمة المنسدلة بكل العملاء بتنهار مع الآلاف. الـhidden #twClient هو
// مصدر الحقيقة فـsubmitTransfer ماتغيّرش.
// ═══════════════════════════════════════════════════════════════
const TW_PICK_MAX = 40;

function twCreatePicker(cfg) {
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
    if (picked) { picked.innerHTML = item ? cfg.picked(item) : ''; picked.hidden = !item; }
    hide();
  };

  const render = () => {
    const q = input.value.trim().toLowerCase();
    const sel = api.items.find(i => String(i.id) === String(hidden.value));
    const isLabelOfSelected = sel && input.value === cfg.label(sel);
    const filtered = (!q || isLabelOfSelected) ? api.items : api.items.filter(i => cfg.match(i, q));
    api.shown = filtered.slice(0, TW_PICK_MAX);
    api.idx = api.shown.length ? 0 : -1;
    if (!api.items.length) list.innerHTML = `<div class="pick-note">مفيش عملاء مسجّلين</div>`;
    else if (!filtered.length) list.innerHTML = `<div class="pick-note">مفيش نتايج لـ «${esc(input.value.trim())}»</div>`;
    else list.innerHTML = api.shown.map((it, i) =>
      `<div class="pick-item${i === 0 ? ' active' : ''}" data-i="${i}">${cfg.row(it)}</div>`).join('') +
      (filtered.length > api.shown.length
        ? `<div class="pick-note">معروض ${api.shown.length} من <b>${filtered.length}</b> — اكتب أكتر عشان تضيّق</div>` : '');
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
    else if (e.key === 'Enter') { if (!list.hidden && api.idx >= 0) { e.preventDefault(); select(api.shown[api.idx]); } }
    else if (e.key === 'Escape') { if (!list.hidden) { e.preventDefault(); e.stopPropagation(); hide(); } }
  });
  list.addEventListener('mousedown', (e) => {
    const el = e.target.closest('.pick-item');
    if (el) { e.preventDefault(); select(api.shown[Number(el.dataset.i)]); }
  });
  input.addEventListener('blur', () => setTimeout(() => {
    const sel = api.items.find(i => String(i.id) === String(hidden.value));
    input.value = sel ? cfg.label(sel) : '';
    hide();
  }, 150));
  if (clearBtn) clearBtn.addEventListener('click', () => { select(null); input.focus(); });

  api.setItems = (items) => {
    api.items = items || [];
    if (hidden.value && !api.items.some(i => String(i.id) === String(hidden.value))) select(null);
  };
  api.select = select;
  return api;
}

// ── العملاء المسجّلون (للتحويل الآجل) ──
async function loadClients() {
  try {
    const res = await fetch('elos-db://clients');
    if (!res.ok) return;
    const data = await res.json();
    TW.clients = Array.isArray(data) ? data : (data.clients || data.data || []);
    if (!TW.clientPicker) {
      TW.clientPicker = twCreatePicker({
        inputId: 'twClientSearch', listId: 'twClientList', hiddenId: 'twClient',
        clearId: 'twClientClear', pickedId: 'twClientPicked',
        label: (c) => c.name + (c.phone ? ' · ' + c.phone : ''),
        match: (c, q) => (c.name || '').toLowerCase().includes(q) || String(c.phone || '').includes(q),
        row: (c) => {
          const bal = Number(c.balance || 0);
          return `<div class="pi-1"><span>${esc(c.name || 'بدون اسم')}</span>` +
            (bal > 0 ? `<span style="color:var(--danger,#ef4444)">عليه ${fmt(bal)}</span>` : '') + `</div>` +
            (c.phone ? `<div class="pi-2">${esc(c.phone)}</div>` : '');
        },
        picked: (c) => {
          const bal = Number(c.balance || 0);
          // الرصيد الحالي مهم هنا: التحويل الآجل بيزوّد الدين
          return `<b>${esc(c.name)}</b>` + (c.phone ? ` · ${esc(c.phone)}` : '') +
            (bal > 0 ? ` · مديونية حالية: <b style="color:var(--danger,#ef4444)">${fmt(bal)}</b>` : '');
        }
      });
    }
    TW.clientPicker?.setItems(TW.clients);
  } catch (e) { console.warn('[Transfers] clients error:', e.message); }
}

// ── تبديل وضع الآجل ──
function onDeferredToggle() {
  const on = document.getElementById('twDeferred').checked;
  document.getElementById('twClientField').style.display = on ? '' : 'none';
  renderDirHint();   // شرح الاتجاه بيختلف في الآجل
  updateSummary();   // بيقفل/يفتح سياسة العمولة ويحدّث الأرقام
}

// ── إعدادات العمولة ──
async function loadCommissionRates() {
  try {
    const res = await fetch('elos-db://settings');
    if (!res.ok) return;
    const data = await res.json();
    // elos-db://settings بيرجّع object (key→value). نتعامل برضه مع array أو {settings:[]} احتياطاً.
    const map = {};
    if (Array.isArray(data)) {
      data.forEach(s => { if (s && s.key != null) map[s.key] = s.value; });
    } else if (data && Array.isArray(data.settings)) {
      data.settings.forEach(s => { if (s && s.key != null) map[s.key] = s.value; });
    } else if (data && typeof data === 'object') {
      Object.assign(map, data);
    }
    TW.rates = map;
  } catch (e) { console.warn('[Transfers] rates error:', e.message); }
}

// ── المحافظ + الأرصدة ──
async function loadWallets() {
  try {
    const res = await fetch('elos-db://transfer-wallets');
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    TW.wallets = data.wallets || [];
    TW.cashWallet = TW.wallets.find(w => w.type === 'cash' && w.is_active) || TW.wallets.find(w => w.type === 'cash') || null;

    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('twTotalBalance', fmt(data.total_balance));
    set('twCommToday', fmt(data.commission_today));
    set('twDepToday', fmt(data.deposits_today));
    set('twWdToday', fmt(data.withdrawals_today));
    set('twCountToday', data.count_today || 0);

    renderWallets();
    populateServiceSelect();
    checkLimit();   // أرصدة/ليمت اتحدّثوا — راجع التحذير
  } catch (e) {
    console.error('[Transfers] loadWallets error:', e);
    twToast('تعذّر تحميل المحافظ', 'error');
  }
}

function walletIcon(type) {
  if (type === 'cash') return 'banknote';
  if (type === 'bank') return 'landmark';
  return 'smartphone';
}

function renderWallets() {
  const box = document.getElementById('twWallets');
  if (!box) return;
  if (!TW.wallets.length) { box.innerHTML = '<div class="tw-empty">لا توجد محافظ — أضف محفظة</div>'; return; }
  box.innerHTML = TW.wallets.map(w => {
    const neg = Number(w.balance) < 0;
    // زر ترحيل للخزنة على محافظ الكاش اللي ليها رصيد موجب
    const canSweep = w.type === 'cash' && Number(w.balance) > 0;
    // متبقّي الليمت الشهري (للمحافظ اللي ليها حد)
    let limitHtml = '';
    if (w.remaining_monthly != null && Number(w.limit_monthly) > 0) {
      const lim = Number(w.limit_monthly), used = Number(w.used_monthly) || 0, rem = Number(w.remaining_monthly) || 0;
      const pct = Math.min(100, Math.round(used / lim * 100));
      const cls = pct >= 90 ? 'd' : pct >= 70 ? 'w' : '';
      limitHtml = `<div class="tw-limit">
        <div class="tw-limit-row"><span>متبقّي الشهر</span><span class="${cls}">${fmt(rem)}</span></div>
        <div class="tw-limit-bar"><div class="tw-limit-fill ${cls}" style="width:${pct}%"></div></div>
        <div class="tw-limit-sub">${fmt(used)} / ${fmt(lim)}</div>
      </div>`;
    }
    // 📱 مطابقة الرصيد الفعلي من آخر رسالة محفظة (لو المحفظة ليها رسايل)
    let smsBalHtml = '';
    if (w.sms_balance != null) {
      const diff = Number(w.sms_balance) - (Number(w.balance) || 0);
      const at = (w.sms_balance_at || '').replace('T', ' ').slice(5, 16);
      smsBalHtml = Math.abs(diff) < 0.01
        ? `<div class="tw-smsbal ok" title="آخر رسالة: ${esc(at)}">📱 مطابق لرسايل المحفظة ✓</div>`
        : `<div class="tw-smsbal warn" title="آخر رسالة: ${esc(at)} — الرصيد المسجل ${fmt(w.balance)}">📱 الفعلي من الرسايل: <b>${fmt(w.sms_balance)}</b> (فرق ${diff > 0 ? '+' : ''}${fmt(diff)})</div>`;
    }
    return `<div class="tw-wallet">
      <div class="wn">
        <span class="wn-name"><i data-lucide="${w.icon || walletIcon(w.type)}"></i> ${esc(w.name)}</span>
        <span class="tw-wallet-acts">
          <button title="تعديل الاسم" onclick="openWalletModal(${w.id})"><i data-lucide="pencil"></i></button>
          ${w.type === 'cash' ? '' : `<button title="حذف المحفظة" class="del" onclick="deleteWallet(${w.id})"><i data-lucide="trash-2"></i></button>`}
        </span>
      </div>
      <div class="wb ${neg ? 'neg' : ''}">${fmt(w.balance)}</div>
      ${smsBalHtml}
      ${limitHtml}
      <div class="wa">
        <button class="in" onclick="openFloat(${w.id},'in')">+ شحن</button>
        <button class="out" onclick="openFloat(${w.id},'out')">− سحب</button>
      </div>
      ${canSweep ? `<button class="tw-sweep-btn" onclick="openSweepToSafe(${w.id})"><i data-lucide="arrow-up-to-line"></i> ترحيل فايض للخزنة</button>` : ''}
    </div>`;
  }).join('');
  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
}

function populateServiceSelect() {
  const sel = document.getElementById('twServiceWallet');
  if (!sel) return;
  // محافظ الخدمة = كل المحافظ ما عدا الكاش (الكاش هو الطرف المقابل تلقائياً)
  const services = TW.wallets.filter(w => w.is_active && w.type !== 'cash');
  sel.innerHTML = services.map(w => `<option value="${w.id}">${esc(w.name)}</option>`).join('')
    || '<option value="">— أضف محفظة خدمة أولاً —</option>';
}

// ── النموذج ──
function setDir(dir) {
  TW.direction = dir;
  document.getElementById('dirDeposit').classList.toggle('active', dir === 'deposit');
  document.getElementById('dirWithdraw').classList.toggle('active', dir === 'withdraw');
  // الآجل متاح في الاتجاهين — الدين في الحالتين = المبلغ + العمولة
  const isDep = dir === 'deposit';
  const hint = document.getElementById('twDeferredHint');
  if (hint) hint.textContent = isDep
    ? 'بتبعتله على محفظته دلوقتي ويدفع بعدين — المبلغ + العمولة دين عليه'
    : 'بياخد كاش دلوقتي ويحوّل بعدين — المبلغ + العمولة دين عليه';
  renderDirHint();
  // الاتجاه بيغيّر المحفظة المصدر → الليمت المحسوب بيتغيّر معاه
  checkLimit();
  updateSummary();
}
// ═══════════════════════════════════════════════════════════════
// 🧭 شرح الاتجاه — «إيداع» و«سحب» بيتلغبطوا لأن الاسم بيوصف العملية من
//    ناحية الزبون، والكاشير بيفكّر بمحفظته هو. فبدل الاسم المجرّد بنعرض
//    حركة الفلوس نفسها: مين بيدي مين، وأنهي محفظة بتزيد وأنهي بتقل.
// ═══════════════════════════════════════════════════════════════
const TW_DIR_HINTS = {
  deposit: {
    title: 'إيداع — الزبون عايز يشحن رقمه',
    line: 'بياخد منه <b>كاش</b> وتبعتله على <b>محفظته</b>.',
    flow: '<span>الكاش <b class="up">بيزيد ↑</b></span><span>محفظة الخدمة <b class="dn">بتقل ↓</b></span>'
  },
  withdraw: {
    title: 'سحب — الزبون عايز يقبض كاش',
    line: 'بيبعتلك على <b>محفظتك</b> وتديله <b>كاش</b>.',
    flow: '<span>محفظة الخدمة <b class="up">بتزيد ↑</b></span><span>الكاش <b class="dn">بيقل ↓</b></span>'
  }
};

function renderDirHint() {
  const box = document.getElementById('twDirHint');
  if (!box) return;
  let h = TW_DIR_HINTS[TW.direction] || TW_DIR_HINTS.deposit;
  // الآجل: الطرف المقابل مابيتحركش دلوقتي — الشرح العادي كان هيقول إنه بيزيد
  if (document.getElementById('twDeferred')?.checked) {
    h = TW.direction === 'withdraw'
      ? { title: 'سحب آجل — الزبون ياخد كاش ويحوّل بعدين',
          line: 'تديله <b>كاش</b> دلوقتي، والمبلغ + العمولة يتسجلوا <b>دين عليه</b>.',
          flow: '<span>الكاش <b class="dn">بيقل ↓</b></span><span>محفظة الخدمة <b>ثابتة</b> لحد ما يسدد</span>' }
      : { title: 'إيداع آجل — تبعتله دلوقتي ويدفع بعدين',
          line: 'تبعتله على <b>محفظته</b> دلوقتي، والمبلغ + العمولة يتسجلوا <b>دين عليه</b>.',
          flow: '<span>محفظة الخدمة <b class="dn">بتقل ↓</b></span><span>الكاش <b>ثابت</b> لحد ما يسدد</span>' };
  }
  box.innerHTML = `<span class="h">${h.title}</span> — ${h.line}<div class="flow">${h.flow}</div>`;
}

// ═══════════════════════════════════════════════════════════════
// 💰 سياسة العمولة — زيادة على المبلغ (الافتراضي) أو مخصومة منه
//    الاختيار بيتحفظ على الجهاز لأنه سياسة محل مش قرار لكل عملية،
//    وخلاصة الحركة تحت بتوضّح الأرقام النهائية في الحالتين.
// ═══════════════════════════════════════════════════════════════
const TW_COMM_MODE_KEY = 'elos_transfer_comm_from_amount';

function commFromAmount() {
  const chk = document.getElementById('twCommFromAmount');
  return !!(chk && chk.checked && !chk.disabled);
}

function onCommModeToggle() {
  const chk = document.getElementById('twCommFromAmount');
  try { localStorage.setItem(TW_COMM_MODE_KEY, chk && chk.checked ? '1' : '0'); } catch (_) {}
  updateSummary();
}

// الآجل بيسجّل الدين = المبلغ + العمولة، فمابيتخلطش مع «العمولة من المبلغ»
function syncCommModeAvailability() {
  const chk = document.getElementById('twCommFromAmount');
  const lbl = document.getElementById('twCommModeLabel');
  const note = document.getElementById('twCommModeNote');
  if (!chk) return;
  const deferredOn = !!document.getElementById('twDeferred')?.checked;
  chk.disabled = deferredOn;
  if (lbl) lbl.classList.toggle('disabled', deferredOn);
  if (note) {
    note.textContent = deferredOn
      ? 'مش متاحة مع الآجل — الدين بيتسجّل المبلغ + العمولة.'
      : (chk.checked
          ? 'الزبون بيدفع المبلغ زي ما هو، والعمولة بتتخصم منه.'
          : 'الزبون بيدفع المبلغ + العمولة.');
  }
}

function restoreCommMode() {
  const chk = document.getElementById('twCommFromAmount');
  if (!chk) return;
  try { chk.checked = localStorage.getItem(TW_COMM_MODE_KEY) === '1'; } catch (_) {}
}

function qa(amount) {
  const el = document.getElementById('twAmount');
  el.value = (Number(el.value) || 0) + amount;
  updateComm();
}
function calcCommission(amount, type) {
  const rateKey = `transferCommissionRate_${type}`;
  const raw = TW.rates[rateKey];
  const rate = (raw != null && raw !== '') ? Number(raw) : 10;
  const calcType = TW.rates.transferCommissionType || 'per_1000';
  if (calcType === 'per_1000') return Math.ceil(amount / 1000) * rate;
  if (calcType === 'percentage') return elosRound(amount * rate / 100);
  return rate;
}
function commHint(type) {
  const raw = TW.rates[`transferCommissionRate_${type}`];
  const rate = (raw != null && raw !== '') ? Number(raw) : 10;
  const calcType = TW.rates.transferCommissionType || 'per_1000';
  if (calcType === 'per_1000') return `(${rate} لكل 1000)`;
  if (calcType === 'percentage') return `(${rate}%)`;
  return `(${rate} ثابت)`;
}
function updateComm() {
  const amount = Number(document.getElementById('twAmount').value || 0);
  const type = document.getElementById('twType').value;
  document.getElementById('twCommHint').textContent = commHint(type);
  if (amount > 0) document.getElementById('twCommission').value = calcCommission(amount, type);
  else document.getElementById('twCommission').value = '';
  updateSummary();
}
function updateSummary() {
  const amount = Number(document.getElementById('twAmount').value || 0);
  const comm = Number(document.getElementById('twCommission').value || 0);
  document.getElementById('twSumAmount').textContent = fmt(amount);
  document.getElementById('twSumComm').textContent = fmt(comm);
  syncCommModeAvailability();
  renderNetSummary(amount, comm);
  checkLimit();
}

// 🧾 الأرقام اللي الكاشير هيقولها للزبون بالظبط — ده أهم من أي شرح نظري،
//    ولإن سياسة العمولة بتغيّرهم، لازم يبانوا قدامه قبل ما يسجّل.
function renderNetSummary(amount, comm) {
  const box = document.getElementById('twNet');
  if (!box) return;
  if (!(amount > 0)) { box.hidden = true; box.innerHTML = ''; return; }

  const included = commFromAmount();
  const isDep = TW.direction === 'deposit';
  const overCommission = included && comm >= amount;

  if (overCommission) {
    box.hidden = false;
    box.innerHTML = `<div style="color:var(--ds-danger,#ef4444);font-weight:700;">⚠️ العمولة لازم تكون أقل من المبلغ لما تكون مخصومة منه.</div>`;
    return;
  }

  // آجل: مفيش حاجة بتتدفع دلوقتي — الزبون بياخد المبلغ كامل (على محفظته في
  // الإيداع، كاش في السحب) والمبلغ + العمولة بيتسجلوا دين عليه.
  if (document.getElementById('twDeferred')?.checked) {
    box.hidden = false;
    box.innerHTML =
      `<div class="row get"><span>${isDep ? 'يوصله على محفظته' : 'تديله كاش'}</span><b>${fmt(amount)} ج.م</b></div>` +
      `<div class="row pay"><span>يتسجّل دين على العميل</span><b>${fmt(amount + comm)} ج.م</b></div>` +
      `<div class="row prof"><span>ربح المحل</span><span>${fmt(comm)} ج.م</span></div>`;
    return;
  }

  // إيداع: الزبون بيدفع كاش وبيوصله على محفظته
  // سحب:  الزبون بيبعت على محفظتك وبياخد كاش
  const pays = isDep ? (included ? amount : amount + comm) : amount;
  const gets = isDep ? (included ? amount - comm : amount) : (amount - comm);

  const payLabel = isDep ? 'الزبون يدفع كاش' : 'الزبون يبعتلك';
  const getLabel = isDep ? 'يوصله على محفظته' : 'تديله كاش';

  box.hidden = false;
  box.innerHTML =
    `<div class="row pay"><span>${payLabel}</span><b>${fmt(pays)} ج.م</b></div>` +
    `<div class="row get"><span>${getLabel}</span><b>${fmt(gets)} ج.م</b></div>` +
    `<div class="row prof"><span>ربح المحل</span><span>${fmt(comm)} ج.م</span></div>`;
}

// ═══════════════════════════════════════════════════════════════
// 🚧 حارس الحد الشهري
// الليمت كان بيتحسب ويتعرض على كارت المحفظة بس — من غير أي تنبيه وقت
// التسجيل، فالمستخدم كان بيكسره ويعرف بعد ما العملية تتسجّل.
// ⚠️ الليمت بيتستهلك من **المحفظة المصدر** بس (الفلوس الطالعة) — نفس منطق
//    used_monthly في transfer-wallets، فالإيداع (من محفظة الخدمة) والسحب
//    (من الكاش) كل واحد بيتحاسب على محفظته.
// ═══════════════════════════════════════════════════════════════
function limitStatus() {
  const box = document.getElementById('twLimitWarn');
  if (!box) return null;
  const amount = Number(document.getElementById('twAmount')?.value || 0);
  const serviceId = Number(document.getElementById('twServiceWallet')?.value || 0);
  if (!amount || amount <= 0 || !serviceId || !TW.cashWallet) return null;

  const fromId = TW.direction === 'deposit' ? serviceId : TW.cashWallet.id;
  const w = TW.wallets.find(x => x.id === fromId);
  const lim = Number(w && w.limit_monthly) || 0;
  if (!w || lim <= 0) return null;                     // محفظة بدون حد

  const used = Number(w.used_monthly) || 0;
  const after = used + amount;
  const remaining = Math.max(0, lim - used);
  return { wallet: w, lim, used, after, remaining, over: after > lim, near: after > lim * 0.9 };
}

function checkLimit() {
  const box = document.getElementById('twLimitWarn');
  if (!box) return;
  const st = limitStatus();
  if (!st || (!st.over && !st.near)) { box.hidden = true; box.textContent = ''; return; }
  box.className = 'tw-limit-warn ' + (st.over ? 'over' : 'warn');
  box.innerHTML = st.over
    ? `🚫 العملية دي هتكسر الحد الشهري لمحفظة <b>${esc(st.wallet.name)}</b>.<br>` +
      `المتبقّي: <b>${fmt(st.remaining)}</b> · المطلوب: <b>${fmt(Number(document.getElementById('twAmount').value || 0))}</b> · ` +
      `الحد: <b>${fmt(st.lim)}</b>`
    : `⚠️ قربت على الحد الشهري لمحفظة <b>${esc(st.wallet.name)}</b> — ` +
      `هيتبقى <b>${fmt(Math.max(0, st.lim - st.after))}</b> بعد العملية دي من أصل <b>${fmt(st.lim)}</b>`;
  box.hidden = false;
}

async function submitTransfer() {
  if (TW.submitting) return;
  const serviceId = Number(document.getElementById('twServiceWallet').value || 0);
  const amount = Number(document.getElementById('twAmount').value || 0);
  const commission = Number(document.getElementById('twCommission').value || 0);
  const type = document.getElementById('twType').value;

  if (!serviceId) { twToast('اختر محفظة الخدمة', 'warning'); return; }
  if (!TW.cashWallet) { twToast('مفيش محفظة كاش — أضف واحدة', 'warning'); return; }
  if (!amount || amount <= 0) { twToast('أدخل مبلغ صحيح', 'warning'); return; }

  const commissionIncluded = commFromAmount();
  if (commissionIncluded && commission >= amount) {
    twToast('العمولة لازم تكون أقل من المبلغ لما تكون مخصومة منه', 'warning');
    return;
  }

  // الآجل (إيداع أو سحب): لازم عميل مسجّل
  const deferredOn = !!(document.getElementById('twDeferred') && document.getElementById('twDeferred').checked);
  const clientId = deferredOn ? Number(document.getElementById('twClient').value || 0) : 0;
  if (deferredOn) {
    if (!clientId) { twToast('اختر العميل المسجّل للتحويل الآجل', 'warning'); return; }
  }

  // 🚧 كسر الحد الشهري: تأكيد صريح بدل ما يعدّي في صمت ويكتشفه بعدين
  const lim = limitStatus();
  if (lim && lim.over) {
    const ok = window.showConfirm
      ? await window.showConfirm(
          `العملية دي هتكسر الحد الشهري لمحفظة «${lim.wallet.name}».\n\n` +
          `المستهلك: ${fmt(lim.used)}\nالمطلوب: ${fmt(amount)}\nالحد: ${fmt(lim.lim)}\n` +
          `المتبقّي المسموح: ${fmt(lim.remaining)}\n\nتأكيد التسجيل برضه؟`,
          'تجاوز الحد الشهري', { confirmText: 'سجّل برضه', cancelText: 'إلغاء', danger: true })
      : confirm('العملية هتكسر الحد الشهري — تأكيد؟');
    if (!ok) return;
  }

  // إيداع: من محفظة الخدمة → الكاش | سحب: من الكاش → محفظة الخدمة
  const fromId = TW.direction === 'deposit' ? serviceId : TW.cashWallet.id;
  const toId = TW.direction === 'deposit' ? TW.cashWallet.id : serviceId;

  const user = window.currentUser || {};
  // ثبّت المفتاح للمحاولة الحالية؛ يُعاد استخدامه لو فشلت ويُصفّر بعد النجاح
  if (!TW.idemKey) TW.idemKey = twNewIdemKey();
  TW.submitting = true;
  const btn = document.getElementById('twSubmit');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('elos-db://transfer-create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transfer_type: type,
        direction: TW.direction,
        transfer_amount: amount,
        commission: commission,
        commission_included: commissionIncluded,
        from_wallet_id: fromId,
        to_wallet_id: toId,
        customer_name: document.getElementById('twCustName').value.trim() || null,
        customer_phone: document.getElementById('twCustPhone').value.trim() || null,
        notes: document.getElementById('twNotes').value.trim() || null,
        user_id: user.id || user.userId || null,
        username: user.username || null,
        client_id: clientId || null,
        idempotency_key: TW.idemKey
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'فشل التحويل');
    TW.idemKey = null; // نجح — المحاولة الجاية تحويل جديد بمفتاح جديد
    twToast(deferredOn
      ? `تم تسجيل تحويل آجل (دين ${fmt(amount + Number(data.commission || 0))} ج.م على العميل)`
      : `تم تسجيل التحويل (عمولة ${fmt(data.commission)} ج.م${commissionIncluded ? ' مخصومة من المبلغ' : ''})`, 'success');
    // تصفير الحقول
    ['twAmount', 'twCommission', 'twCustName', 'twCustPhone', 'twNotes'].forEach(id => { const e = document.getElementById(id); if (e) e.value = ''; });
    const dchk = document.getElementById('twDeferred');
    if (dchk && dchk.checked) { dchk.checked = false; onDeferredToggle(); }
    TW.clientPicker?.select(null);   // بينضّف الـhidden والنص والملخّص سوا
    updateSummary();
    await loadWallets();
    await loadFullHistory();
  } catch (e) {
    twToast(e.message || 'فشل التحويل', 'error');
  } finally {
    TW.submitting = false;
    if (btn) btn.disabled = false;
  }
}

// ── شحن/سحب float ──
let floatWalletId = null, floatKind = 'in';
function openFloat(walletId, kind) {
  floatWalletId = walletId; floatKind = kind;
  const w = TW.wallets.find(x => x.id === walletId);
  document.getElementById('floatTitle').textContent = kind === 'in' ? 'شحن رصيد المحفظة' : 'سحب رصيد المحفظة';
  document.getElementById('floatWalletName').value = w ? w.name : '';
  document.getElementById('floatAmount').value = '';
  document.getElementById('floatNote').value = '';
  // مصدر/وجهة الربط بالخزينة — متاح للشحن (مصدر) والسحب (وجهة)، ويبدأ "خارجي"
  const isIn = kind === 'in';
  const lbl = document.getElementById('floatSourceLabel');
  const optExt = document.getElementById('floatSourceOptExternal');
  const optSafe = document.getElementById('floatSourceOptSafe');
  if (lbl) lbl.textContent = isIn ? 'مصدر الشحن' : 'وجهة السحب';
  if (optExt) optExt.textContent = isIn ? 'خارجي (مايخصمش من الخزينة)' : 'خارجي (مايدخلش الخزينة)';
  if (optSafe) optSafe.textContent = isIn ? 'من الخزينة الرئيسية (كاش)' : 'ترحيل للخزنة الرئيسية (كاش)';
  const srcSel = document.getElementById('floatSource');
  if (srcSel) { srcSel.value = 'external'; srcSel.onchange = onFloatSourceChange; }
  onFloatSourceChange();
  document.getElementById('floatConfirm').style.background = kind === 'in' ? 'var(--success, #10b981)' : 'var(--warning, #f59e0b)';
  document.getElementById('floatConfirm').style.color = '#fff';
  document.getElementById('floatModal').classList.add('show');
  setTimeout(() => document.getElementById('floatAmount').focus(), 50);
}
// ترحيل فايض الكاش للخزنة: يفتح مودال السحب بوجهة "الخزينة" والمبلغ = الرصيد (قابل للتعديل)
function openSweepToSafe(walletId) {
  openFloat(walletId, 'out');
  document.getElementById('floatTitle').textContent = 'ترحيل فايض للخزنة';
  const sel = document.getElementById('floatSource');
  if (sel) { sel.value = 'safe'; onFloatSourceChange(); }
  const w = TW.wallets.find(x => x.id === walletId);
  const amtEl = document.getElementById('floatAmount');
  if (amtEl && w && Number(w.balance) > 0) amtEl.value = Number(w.balance);
}
function closeFloat() { document.getElementById('floatModal').classList.remove('show'); }
function onFloatSourceChange() {
  const sel = document.getElementById('floatSource');
  const hint = document.getElementById('floatSourceHint');
  if (!hint) return;
  if (sel && sel.value === 'safe') {
    hint.textContent = floatKind === 'in'
      ? 'هيتسجّل سحب من خزنة الكاش الرئيسية بنفس المبلغ (نقل أصل — مش مصروف).'
      : 'هيتسجّل إيداع في خزنة الكاش الرئيسية بنفس المبلغ (نقل أصل — مش إيراد).';
    hint.style.display = '';
  } else {
    hint.style.display = 'none';
  }
}
let floatSubmitting = false;
async function submitFloat() {
  if (floatSubmitting) return; // حارس ضد الدبل-كليك (يمنع شحن/سحب مزدوج)
  const amount = Number(document.getElementById('floatAmount').value || 0);
  if (!amount || amount <= 0) { twToast('أدخل مبلغ صحيح', 'warning'); return; }
  const user = window.currentUser || {};
  // الربط بالخزينة: شحن (source) أو سحب-ترحيل (dest)
  const srcSel = document.getElementById('floatSource');
  const useSafe = srcSel && srcSel.value === 'safe';
  const source = (floatKind === 'in' && useSafe) ? 'safe' : undefined;
  const dest = (floatKind === 'out' && useSafe) ? 'safe' : undefined;
  const btn = document.getElementById('floatConfirm');
  floatSubmitting = true;
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('elos-db://transfer-wallet-adjust', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet_id: floatWalletId, kind: floatKind, amount, source, dest, note: document.getElementById('floatNote').value.trim() || null, user_id: user.id || user.userId || null, username: user.username || null })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل');
    twToast(floatKind === 'in'
      ? (data.funded_from_safe ? 'تم الشحن وخصم المبلغ من الخزينة' : 'تم شحن الرصيد')
      : (data.swept_to_safe ? 'تم السحب وترحيل المبلغ للخزنة' : 'تم سحب الرصيد'), 'success');
    closeFloat();
    await loadWallets();
  } catch (e) { twToast(e.message || 'فشل تعديل الرصيد', 'error'); }
  finally { floatSubmitting = false; if (btn) btn.disabled = false; }
}

// ── إدارة المحافظ ──
function openWalletModal(id) {
  document.getElementById('wmId').value = id || '';
  const w = id ? TW.wallets.find(x => x.id === id) : null;
  document.getElementById('wmName').value = w ? w.name : '';
  document.getElementById('wmType').value = w ? w.type : 'mobile_wallet';
  const limEl = document.getElementById('wmLimit');
  if (limEl) limEl.value = w ? (Number(w.limit_monthly) || 0) : '';
  document.getElementById('walletModal').classList.add('show');
}
function closeWalletModal() { document.getElementById('walletModal').classList.remove('show'); }
let walletSaving = false;
async function saveWallet() {
  if (walletSaving) return; // حارس ضد الدبل-كليك (يمنع محفظة مكررة)
  const name = document.getElementById('wmName').value.trim();
  if (!name) { twToast('أدخل اسم المحفظة', 'warning'); return; }
  walletSaving = true;
  try {
    const res = await fetch('elos-db://transfer-wallet', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: document.getElementById('wmId').value || undefined, name, type: document.getElementById('wmType').value, limit_monthly: document.getElementById('wmLimit') ? (document.getElementById('wmLimit').value || 0) : undefined })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل');
    twToast('تم حفظ المحفظة', 'success');
    closeWalletModal();
    await loadWallets();
  } catch (e) { twToast(e.message || 'فشل حفظ المحفظة', 'error'); }
  finally { walletSaving = false; }
}

async function deleteWallet(id) {
  const w = TW.wallets.find(x => x.id === id);
  if (!w) return;
  if (Math.abs(Number(w.balance) || 0) > 0.001) {
    twToast(`لا يمكن حذف «${w.name}» وبها رصيد ${fmt(w.balance)} — رحّل الرصيد أو صفّره أولاً`, 'warning');
    return;
  }
  const ok = window.showConfirm
    ? await window.showConfirm(`هتحذف محفظة «${w.name}». لو عليها حركات سابقة هتتعطّل (تختفي) بدل الحذف النهائي حفاظاً على التقارير. تأكيد؟`, 'حذف محفظة', { confirmText: 'حذف', cancelText: 'إلغاء', danger: true })
    : confirm(`حذف محفظة «${w.name}»؟`);
  if (!ok) return;
  try {
    const user = window.currentUser || {};
    const res = await fetch('elos-db://transfer-wallet-delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, user_id: user.id || user.userId || null, username: user.username || null })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل');
    twToast(data.deleted ? 'تم حذف المحفظة' : 'تم تعطيل المحفظة (عليها حركات سابقة)', 'success');
    await loadWallets();
  } catch (e) { twToast(e.message || 'فشل حذف المحفظة', 'error'); }
}

// ملحوظة: كان فيه هنا loadHistory/renderHistory بيرسموا كارت «سجل اليوم» في
// #twHistory. الكارت ده اتشال من transfers.html لما بقى فيه السجل الكامل
// بفلاتره (وزرار «اليوم» بيغني عنه)، والعنصر مابقاش موجود ولا initTransfers
// كان بينده الدالتين — فاتشالوا.

// ═══════════════════════════════════════════════════════════════
// 📜 سجل التحويلات الكامل — مين بعت لمين، إمتى، وبكام، بفلاتر وبحث
// السيرفر بيفلتر بالتاريخ/النوع/الاتجاه، والبحث النصي client-side
// على الصفوف المُحمّلة (سقف 2000 صف).
// ═══════════════════════════════════════════════════════════════
// rows = الصفوف المعروضة حالياً (بتتراكم مع «عرض المزيد»)
// totals = إجماليات **كل** نتايج الفلتر من السيرفر — مش المعروض بس
const TWH = { rows: [], preset: 'week', totals: null, total: 0, hasMore: false, loading: false };
const TW_PAGE = 200;

function _lgDate(el) { const v = document.getElementById(el).value; return v || null; }
function _lgFmtDay(iso) {
  // "2026-07-17 19:42:50" → "17-07" (والوقت منفصل)
  const d = (iso || '').slice(0, 10), t = (iso || '').slice(11, 16);
  return { day: d.slice(8, 10) + '-' + d.slice(5, 7), time: t };
}
// ⚠️ toISOString() بيحوّل لـUTC، فقبل الساعة 3 الفجر بتوقيت مصر كان بيرجّع
// تاريخ **إمبارح** — يعني زرار «اليوم» بالليل بيعرض تحويلات اليوم اللي فات.
// en-CA بيدّي YYYY-MM-DD بالتوقيت المحلي، وهي الصيغة المستخدمة في باقي السيستم.
function isoLocal(d) { return (d || new Date()).toLocaleDateString('en-CA'); }

function logPreset(kind) {
  TWH.preset = kind;
  const today = new Date();
  const iso = isoLocal;
  let from = new Date(today), to = new Date(today);
  if (kind === 'yesterday') { from.setDate(from.getDate() - 1); to = new Date(from); }
  if (kind === 'week') from.setDate(from.getDate() - 6);
  if (kind === 'month') from.setDate(1);
  document.getElementById('lgFrom').value = iso(from);
  document.getElementById('lgTo').value = iso(to);
  ['lgpToday', 'lgpYest', 'lgpWeek', 'lgpMonth'].forEach(id => document.getElementById(id).classList.remove('active'));
  const btn = { today: 'lgpToday', yesterday: 'lgpYest', week: 'lgpWeek', month: 'lgpMonth' }[kind];
  if (btn) document.getElementById(btn).classList.add('active');
  loadFullHistory();
}
function onLogDateChange() {
  // نطاق يدوي → شيل تفعيل الأزرار السريعة
  ['lgpToday', 'lgpYest', 'lgpWeek', 'lgpMonth'].forEach(id => document.getElementById(id).classList.remove('active'));
  TWH.preset = null;
  loadFullHistory();
}
let _lgSearchTimer = null;
function onLogSearch() {
  clearTimeout(_lgSearchTimer);
  // البحث بقى على السيرفر، فالـdebounce أطول شوية عشان مانضربش طلب لكل حرف
  _lgSearchTimer = setTimeout(() => loadFullHistory(), 350);
}

// append=true → «عرض المزيد» بيضيف للصفوف الموجودة بدل ما يستبدلها
window.loadFullHistory = async function (append) {
  if (TWH.loading) return;
  TWH.loading = true;
  try {
    const offset = append ? TWH.rows.length : 0;
    const params = new URLSearchParams({ limit: String(TW_PAGE), offset: String(offset) });
    const from = _lgDate('lgFrom'), to = _lgDate('lgTo');
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    const type = document.getElementById('lgType').value;
    const dir = document.getElementById('lgDir').value;
    const q = (document.getElementById('lgSearch').value || '').trim();
    if (type) params.set('type', type);
    if (dir) params.set('direction', dir);
    if (q) params.set('q', q);   // 🔎 البحث بقى في SQL — بيوصل لكل السجل مش أول 2000
    const res = await fetch(`elos-db://transfers-list?${params}`);
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    TWH.rows = append ? TWH.rows.concat(data.transfers || []) : (data.transfers || []);
    TWH.totals = data.totals || null;
    TWH.total = Number(data.total) || 0;
    TWH.hasMore = !!data.has_more;
    renderFullHistory();
  } catch (e) {
    console.error('[Transfers] full history error:', e);
    if (!append) document.getElementById('lgList').innerHTML = '<div class="tw-empty">تعذّر تحميل السجل</div>';
  } finally { TWH.loading = false; }
};

// بيرجّع الـpromise عشان أي مستدعي يقدر ينتظر انتهاء التحميل فعلاً
function loadMoreHistory() { return loadFullHistory(true); }

function renderFullHistory() {
  const box = document.getElementById('lgList');
  const chips = document.getElementById('lgChips');
  if (!box) return;
  const list = TWH.rows;

  // ✅ الإجماليات جاية محسوبة من السيرفر على **كل** نتايج الفلتر — قبل كده كانت
  //    بتتحسب من الصفوف المحمّلة بس، فكانت بتتغير كل ما تحمّل صفحة زيادة.
  const t = TWH.totals || { count: list.length, deposits: 0, withdrawals: 0, commission: 0 };
  chips.innerHTML = `
    <span class="tw-log-chip">عمليات<b>${t.count}</b></span>
    <span class="tw-log-chip dep">إيداعات<b>${fmt(t.deposits)}</b></span>
    <span class="tw-log-chip wd">سحوبات<b>${fmt(t.withdrawals)}</b></span>
    <span class="tw-log-chip comm">عمولات<b>${fmt(t.commission)}</b></span>`;

  if (!list.length) { box.innerHTML = '<div class="tw-empty">لا توجد تحويلات في النطاق ده</div>'; return; }

  box.innerHTML = list.map(t => {
    const isDep = t.direction === 'deposit';
    const typeName = TW_TYPE_NAMES[t.transfer_type] || t.transfer_type;
    const when = _lgFmtDay(t.created_at);
    const fromSms = Number(t.sms_count) > 0 || /من رسالة محفظة/.test(t.notes || '');
    const deferred = !!t.client_id;
    // "مين بعت لمين": إيداع = العميل بعت للمحل عبر المحفظة | سحب = المحل بعت للعميل
    const who = deferred ? (t.client_name || 'عميل مسجّل') : (t.customer_name || null);
    const phone = t.customer_phone || null;
    const party = [who, phone].filter(Boolean).join(' · ') || '—';
    const partyLabel = isDep ? 'من' : 'إلى';
    const badges =
      (deferred ? '<span class="tw-defer-badge">آجل</span>' : '') +
      (fromSms ? '<span class="tw-sms-badge">📱 أوتوماتيك</span>' : '');
    return `<div class="tw-log-item">
      <div class="hi ${isDep ? 'dep' : 'wd'}"><i data-lucide="${isDep ? 'arrow-down-left' : 'arrow-up-right'}" style="width:18px;height:18px;"></i></div>
      <div class="lg-main">
        <div class="n">${isDep ? 'إيداع' : 'سحب'} ${esc(typeName)} ${badges}</div>
        <div class="s">${esc(partyLabel)}: ${esc(party)}</div>
      </div>
      <div class="lg-meta">
        <div title="${esc(t.from_wallet_name || '')} ← ${esc(t.to_wallet_name || '')}">${esc(t.from_wallet_name || '؟')} ← ${esc(t.to_wallet_name || '؟')}</div>
        <div>${t.sms_reference ? 'عملية رقم ' + esc(t.sms_reference) : (t.username ? 'بواسطة ' + esc(t.username) : '')}</div>
      </div>
      <div class="lg-when"><div class="d">${when.time}</div><div>${when.day}</div></div>
      <div class="lg-amt">${fmt(t.transfer_amount)} ج.م<div class="c">+${fmt(t.commission)} عمولة</div></div>
      <div class="lg-acts">
        <button class="tw-hist-share" title="مشاركة إيصال العملية على واتساب" onclick="shareTransfer(${t.id})"><i data-lucide="message-circle" style="width:15px;height:15px;"></i></button>
        <button class="tw-hist-print" title="طباعة إيصال العملية" onclick="printTransfer(${t.id})"><i data-lucide="printer" style="width:15px;height:15px;"></i></button>
        <button class="tw-hist-del" title="إلغاء التحويل وعكسه" onclick="openVoidModal(${t.id})"><i data-lucide="trash-2" style="width:15px;height:15px;"></i></button>
      </div>
    </div>`;
  }).join('') +
  // ترقيم حقيقي بدل «معروض أحدث 2000 — ضيّق النطاق»
  (TWH.hasMore
    ? `<button class="tw-load-more" onclick="loadMoreHistory()">عرض المزيد — معروض ${TWH.rows.length} من ${TWH.total}</button>`
    : (TWH.total > TW_PAGE ? `<div class="tw-log-more">كل الـ${TWH.total} عملية معروضة</div>` : ''));
  if (window.lucide && window.lucide.createIcons) window.lucide.createIcons();
}

// ═══════════════════════════════════════════════════════════════
// 🔍 «الرقم ده جه منين» — تفكيك شرايح الـKPI
// «عمولة اليوم 630» كان رقم أعمى: مش بيقول من أنهي خدمة ولا مين سجّلها.
// ═══════════════════════════════════════════════════════════════
const TW_BD = {
  balance:     { title: 'إجمالي الأرصدة', mode: 'wallets' },
  commission:  { title: 'عمولة اليوم', mode: 'ops', field: 'commission' },
  deposits:    { title: 'إيداعات اليوم', mode: 'ops', field: 'transfer_amount' },
  withdrawals: { title: 'سحوبات اليوم', mode: 'ops', field: 'transfer_amount' },
  count:       { title: 'عمليات اليوم', mode: 'ops', field: 'transfer_amount' }
};
let _bdData = null, _bdKind = null, _bdView = 'service';

async function openBreakdown(kind) {
  const meta = TW_BD[kind];
  if (!meta) return;
  _bdKind = kind; _bdView = meta.mode === 'wallets' ? 'rows' : 'service';
  document.getElementById('twBdTitle').textContent = meta.title;
  document.getElementById('twBdBody').innerHTML = '<div class="tw-empty">جارٍ التحميل…</div>';
  document.getElementById('twBreakdownModal').classList.add('show');
  try {
    const res = await fetch('elos-db://transfer-breakdown?kind=' + encodeURIComponent(kind));
    if (!res.ok) throw new Error(await res.text());
    _bdData = await res.json();
    renderBreakdown();
  } catch (e) {
    console.error('[Transfers] breakdown error:', e);
    document.getElementById('twBdBody').innerHTML = '<div class="tw-empty">تعذّر تحميل التفاصيل</div>';
  }
}
function closeBreakdown() { document.getElementById('twBreakdownModal').classList.remove('show'); }
function setBdView(v) { _bdView = v; renderBreakdown(); }

function renderBreakdown() {
  const body = document.getElementById('twBdBody');
  const meta = TW_BD[_bdKind];
  const d = _bdData;
  if (!d) return;

  // أرصدة المحافظ — جدول واحد بسيط
  if (meta.mode === 'wallets') {
    const rows = d.rows || [];
    if (!rows.length) { body.innerHTML = '<div class="tw-empty">مفيش محافظ</div>'; return; }
    const TYPES = { cash: 'كاش', mobile_wallet: 'محفظة إلكترونية', bank: 'بنك' };
    body.innerHTML =
      `<table class="bd-table"><thead><tr><th>المحفظة</th><th>النوع</th><th>الحد الشهري</th><th class="bd-num">الرصيد</th></tr></thead><tbody>` +
      rows.map(w => `<tr><td>${esc(w.name)}</td><td>${esc(TYPES[w.type] || w.type)}</td>` +
        `<td>${Number(w.limit_monthly) > 0 ? fmt(w.limit_monthly) : '—'}</td>` +
        `<td class="bd-num"${Number(w.balance) < 0 ? ' style="color:var(--danger,#ef4444)"' : ''}>${fmt(w.balance)}</td></tr>`).join('') +
      `</tbody></table><div class="bd-foot"><span>${rows.length} محفظة</span><span>الإجمالي: <span class="bd-num">${fmt(d.total)}</span></span></div>`;
    return;
  }

  const field = meta.field;
  const isComm = field === 'commission';
  const SERVICE = TW_TYPE_NAMES;
  const DIRS = { deposit: 'إيداع', withdraw: 'سحب' };

  const tabs = `<div class="bd-tabs">
    <button class="${_bdView === 'service' ? 'active' : ''}" onclick="setBdView('service')">بالخدمة</button>
    <button class="${_bdView === 'user' ? 'active' : ''}" onclick="setBdView('user')">بالمستخدم</button>
    <button class="${_bdView === 'direction' ? 'active' : ''}" onclick="setBdView('direction')">بالاتجاه</button>
    <button class="${_bdView === 'rows' ? 'active' : ''}" onclick="setBdView('rows')">كل العمليات (${d.count})</button>
  </div>`;

  if (_bdView === 'rows') {
    const rows = d.rows || [];
    if (!rows.length) { body.innerHTML = tabs + '<div class="tw-empty">مفيش عمليات</div>'; return; }
    body.innerHTML = tabs +
      `<table class="bd-table"><thead><tr><th>الوقت</th><th>الخدمة</th><th>الاتجاه</th><th>الطرف</th><th>بواسطة</th><th class="bd-num">المبلغ</th><th class="bd-num">العمولة</th></tr></thead><tbody>` +
      rows.map(r => `<tr>
        <td class="bd-num">${String(r.created_at || '').slice(11, 16)}</td>
        <td>${esc(SERVICE[r.transfer_type] || r.transfer_type || '—')}</td>
        <td>${esc(DIRS[r.direction] || r.direction)}</td>
        <td>${esc(r.client_name || r.customer_name || r.customer_phone || '—')}</td>
        <td>${esc(r.username || '—')}</td>
        <td class="bd-num">${fmt(r.transfer_amount)}</td>
        <td class="bd-num" style="color:var(--success,#10b981)">${fmt(r.commission)}</td>
      </tr>`).join('') +
      `</tbody></table><div class="bd-foot"><span>${rows.length} عملية</span><span>${isComm ? 'إجمالي العمولات' : 'الإجمالي'}: <span class="bd-num">${fmt(d.total)}</span></span></div>`;
    return;
  }

  const groups = _bdView === 'service' ? d.by_service : _bdView === 'user' ? d.by_user : d.by_direction;
  const label = (k) => _bdView === 'service' ? (SERVICE[k] || k) : _bdView === 'direction' ? (DIRS[k] || k) : k;
  if (!groups || !groups.length) { body.innerHTML = tabs + '<div class="tw-empty">مفيش بيانات</div>'; return; }
  body.innerHTML = tabs +
    `<table class="bd-table"><thead><tr><th>${_bdView === 'service' ? 'الخدمة' : _bdView === 'user' ? 'المستخدم' : 'الاتجاه'}</th><th class="bd-num">عدد</th><th class="bd-num">المبلغ</th><th class="bd-num">العمولة</th></tr></thead><tbody>` +
    groups.map(g => `<tr>
      <td>${esc(label(g.key))}</td>
      <td class="bd-num">${g.count}</td>
      <td class="bd-num">${fmt(g.amount)}</td>
      <td class="bd-num" style="color:var(--success,#10b981)">${fmt(g.commission)}</td>
    </tr>`).join('') +
    `</tbody></table><div class="bd-foot"><span>${groups.length} ${_bdView === 'service' ? 'خدمة' : _bdView === 'user' ? 'مستخدم' : 'اتجاه'}</span>` +
    `<span>${isComm ? 'إجمالي العمولات' : 'الإجمالي'}: <span class="bd-num">${fmt(d.total)}</span></span></div>`;
}

// ═══════════════════════════════════════════════════════════════
// 🧾 إيصال العملية — طباعة ومشاركة
// الأقساط فيها إيصال وواتساب، والتحويلات ماكانش فيها أي مشاركة خالص رغم إن
// العميل غالباً بيطلب إثبات العملية.
// ═══════════════════════════════════════════════════════════════
function twCurrency() {
  try { return (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || 'ج.م').trim() || 'ج.م'; }
  catch (e) { return 'ج.م'; }
}
function twShopInfo() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
  return { name: s.companyName || ElosBrand.fallback(), phone: s.companyPhone || '' };
}
function twFindTransfer(id) { return (TWH.rows || []).find(x => x.id === id); }

function printTransfer(id) {
  const t = twFindTransfer(id);
  if (!t) return twToast('العملية مش موجودة في المعروض', 'warning');
  if (typeof window.buildReceiptHTML !== 'function' || typeof window.printReceiptHTML !== 'function') {
    return twToast('قوالب الإيصالات مش محمّلة', 'warning');
  }
  const isDep = t.direction === 'deposit';
  const typeName = TW_TYPE_NAMES[t.transfer_type] || t.transfer_type;
  const amount = Number(t.transfer_amount) || 0;
  const comm = Number(t.commission) || 0;
  try {
    const html = window.buildReceiptHTML({
      invoiceNumber: 'TRF-' + t.id,
      customerName: t.client_name || t.customer_name || '',
      customerPhone: t.customer_phone || '',
      items: [{ name: `${isDep ? 'إيداع' : 'سحب'} ${typeName}`, qty: 1, price: amount,
                details: `${isDep ? 'من' : 'إلى'}: ${t.client_name || t.customer_name || '—'}` }],
      subtotal: amount,
      extraFeesAmount: comm, extraFeesLabel: comm > 0 ? 'عمولة' : '',
      // الآجل (client_id): مفيش حاجة اتدفعت — المبلغ + العمولة دين على العميل.
      // قبل كده الإيصال كان بيتطبع «مدفوع بالكامل، كاش» لأي تحويل.
      total: amount + comm,
      paidAmount: t.client_id ? 0 : amount + comm,
      remaining: t.client_id ? amount + comm : 0,
      paymentMethod: t.client_id ? 'deferred' : 'cash'
    });
    const ref = t.sms_reference ? `<div style="text-align:center;font-size:10px;font-weight:800;margin:4px auto">رقم العملية: ${esc(t.sms_reference)}</div>` : '';
    window.printReceiptHTML(html.replace('</body>', ref + '</body>'), '🖨️ تم إرسال إيصال العملية');
  } catch (e) {
    console.error('[Transfers] receipt error:', e);
    twToast('تعذّر إنشاء الإيصال', 'error');
  }
}

function shareTransfer(id) {
  const t = twFindTransfer(id);
  if (!t) return twToast('العملية مش موجودة في المعروض', 'warning');
  const shop = twShopInfo(), cur = twCurrency();
  const isDep = t.direction === 'deposit';
  const typeName = TW_TYPE_NAMES[t.transfer_type] || t.transfer_type;
  const when = String(t.created_at || '').slice(0, 16).replace('T', ' ');
  let msg = `✅ *${shop.name}*\n*إيصال ${isDep ? 'إيداع' : 'سحب'}* — ${typeName}\n`;
  msg += `━━━━━━━━━━━━━━\n`;
  const who = t.client_name || t.customer_name;
  if (who) msg += `${isDep ? 'من' : 'إلى'}: ${who}\n`;
  msg += `المبلغ: *${fmt(t.transfer_amount)} ${cur}*\n`;
  if (Number(t.commission) > 0) msg += `العمولة: ${fmt(t.commission)} ${cur}\n`;
  if (t.client_id) msg += `*آجل* — على الحساب: *${fmt((Number(t.transfer_amount) || 0) + (Number(t.commission) || 0))} ${cur}*\n`;
  if (t.sms_reference) msg += `رقم العملية: ${t.sms_reference}\n`;
  msg += `التاريخ: ${when}\n━━━━━━━━━━━━━━`;
  if (shop.phone) msg += `\n\n${shop.name} 📞 ${shop.phone}`;
  window.elosSendWhatsApp({ phone: t.customer_phone || '', text: msg, customerName: who || '' });
}

// ربط شرايح الـKPI بمودال التفكيك
function twBindKpiChips() {
  document.querySelectorAll('.tw-kpi').forEach(btn => {
    btn.addEventListener('click', () => openBreakdown(btn.dataset.kind));
  });
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', twBindKpiChips, { once: true });
} else {
  twBindKpiChips();
}

// ── إلغاء/عكس تحويل ──
let voidTransferId = null, voidSubmitting = false;
function openVoidModal(id) {
  voidTransferId = id;
  const t = (TWH.rows || []).find(x => x.id === id);
  const info = document.getElementById('voidInfo');
  if (info) {
    if (t) {
      const dep = t.direction === 'deposit';
      const typeName = TW_TYPE_NAMES[t.transfer_type] || t.transfer_type;
      info.innerHTML = `<b>${dep ? 'إيداع' : 'سحب'} ${esc(typeName)}</b> — ${fmt(t.transfer_amount)} ج.م + عمولة ${fmt(t.commission)} ج.م${t.client_id ? ' <span class="tw-defer-badge">آجل</span>' : ''}`;
    } else info.textContent = '';
  }
  const r = document.getElementById('voidReason'); if (r) r.value = '';
  document.getElementById('voidModal').classList.add('show');
}
function closeVoidModal() { document.getElementById('voidModal').classList.remove('show'); }
async function confirmVoid() {
  if (voidSubmitting || !voidTransferId) return;
  const btn = document.getElementById('voidConfirm');
  voidSubmitting = true;
  if (btn) btn.disabled = true;
  try {
    const user = window.currentUser || {};
    const res = await fetch('elos-db://transfer-delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: voidTransferId,
        reason: (document.getElementById('voidReason') ? document.getElementById('voidReason').value.trim() : '') || null,
        user_id: user.id || user.userId || null, username: user.username || null
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل الإلغاء');
    twToast('تم إلغاء التحويل وعكس العمليات', 'success');
    closeVoidModal();
    voidTransferId = null;
    await loadWallets();
    await loadFullHistory();
  } catch (e) { twToast(e.message || 'فشل إلغاء التحويل', 'error'); }
  finally { voidSubmitting = false; if (btn) btn.disabled = false; }
}

// ═══════════════════════════════════════════════════════════════
// 💬 رسائل المحافظ (SMS) — مراجعة وترحيل
// الرسائل بتيجي من تليفون صاحب المحل عبر mobile_requests، بتتسجّل في
// wallet_sms_transfers (طابور مراجعة). هنا بنعرضها ونحسمها (ترحيل/ربط/تجاهل).
// ═══════════════════════════════════════════════════════════════
const WALLET_PROVIDER_NAMES = {
  vodafone_cash: 'فودافون كاش', instapay: 'انستاباي', etisalat_cash: 'اتصالات كاش',
  orange_cash: 'اورنج كاش', we_cash: 'وي كاش', unknown: 'غير معروف'
};
let _smsRows = [];
let _smsWallets = [];

window.loadWalletSms = async function () {
  try {
    const res = await fetch('elos-db://wallet-sms-list?status=pending');
    if (!res.ok) return; // الجدول ممكن يكون لسه فاضي/مش متاح
    const data = await res.json();
    _smsRows = data.rows || [];
    _smsWallets = data.wallets || [];
    const card = document.getElementById('twSmsCard');
    const badge = document.getElementById('twSmsBadge');
    if (!card) return;
    if (_smsRows.length === 0) { card.style.display = 'none'; return; }
    card.style.display = '';
    if (badge) badge.textContent = _smsRows.length;
    renderWalletSms(_smsRows);
  } catch (e) { console.warn('[Transfers] wallet-sms error:', e.message); }
};

// تحديث البانل من غير ما المستخدم يخرج ويدخل:
// - بث لحظي من الـ sync لما رسالة جديدة توصل (لو الـ bridge متاح في السياق ده).
//   بنحدّث المحافظ كمان عشان مؤشر "الرصيد الفعلي من الرسايل" يتحدث فوراً.
// - polling احتياطي كل 30 ثانية طول ما الصفحة مفتوحة (قراءة محلية رخيصة).
try { window.walletSmsBridge?.onNew?.(() => { loadWalletSms(); loadWallets(); }); } catch (_) {}
// عبر IntervalManager (مش setInterval خام) عشان يتلغي مع الصفحة زي باقي
// الدوريات في السيستم، ومايتكررش لو الملف اتحمّل مرتين.
if (window.IntervalManager) {
  window.IntervalManager.set('twWalletSms', () => { try { loadWalletSms(); } catch (_) {} }, 30000);
} else {
  setInterval(() => { try { loadWalletSms(); } catch (_) {} }, 30000);
}

function renderWalletSms(rows) {
  const box = document.getElementById('twSmsList');
  if (!box) return;
  box.innerHTML = rows.map(r => {
    const prov = WALLET_PROVIDER_NAMES[r.provider] || r.provider || 'محفظة';
    // لقطة رصيد افتتاحي (أول تشغيل للموبايل): مفيش مبلغ/اتجاه — بس آخر رصيد معروف
    const isSnapshot = r.amount == null && r.direction == null && r.balance_after != null;
    const dir = r.direction === 'in' ? 'وارد ⬇️' : r.direction === 'out' ? 'صادر ⬆️' : (isSnapshot ? 'لقطة رصيد 📊' : '—');
    const time = (r.received_at || '').replace('T', ' ').slice(0, 16);
    const amt = isSnapshot
      ? '<span style="color:var(--success,#10b981)">آخر رصيد معروف: ' + fmt(r.balance_after) + ' ج.م</span>'
      : (r.amount != null ? fmt(r.amount) + ' ج.م' : '<span style="color:var(--warning,#f59e0b)">مبلغ غير مقروء</span>');
    const unparsed = (r.parsed || isSnapshot) ? '' : '<span style="background:var(--warning,#f59e0b);color:#000;border-radius:6px;padding:1px 6px;font-size:11px;margin-inline-start:6px;">يحتاج مراجعة</span>';
    let sugg = '';
    if (r.suggestion) {
      sugg = `<div style="font-size:12px;color:var(--ds-text-tertiary,#94a3b8);margin-top:4px;">
        💡 مطابقة مقترحة: تحويل #${r.suggestion.id} (${fmt(r.suggestion.transfer_amount)} ج.م، ثقة ${r.suggested_confidence}%)
        <button onclick="resolveSms(${r.id},'link',${r.suggestion.id},${r.suggested_confidence})" style="background:none;border:1px solid var(--success,#10b981);color:var(--success,#10b981);border-radius:6px;padding:2px 8px;font-size:12px;cursor:pointer;margin-inline-start:6px;">ربط</button>
      </div>`;
    }
    return `<div style="border:1px solid var(--ds-border,#2a3441);border-radius:10px;padding:10px 12px;margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <div>
          <b>${esc(prov)}</b> · ${dir} · <b>${amt}</b>${unparsed}
          <div style="font-size:12px;color:var(--ds-text-tertiary,#94a3b8);margin-top:2px;">${esc(r.counterparty || '')} ${time ? '· ' + time : ''}</div>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${isSnapshot ? '' : `<button onclick="openSmsCreate(${r.id})" style="background:var(--ds-brand,#00BCD4);color:#032;border:none;border-radius:6px;padding:5px 10px;font-size:12px;font-weight:700;cursor:pointer;">➕ إنشاء تحويل</button>`}
          <button onclick="resolveSms(${r.id},'ignore')" style="background:none;border:1px solid var(--ds-border,#2a3441);color:var(--ds-text-tertiary,#94a3b8);border-radius:6px;padding:5px 10px;font-size:12px;cursor:pointer;">تجاهل</button>
        </div>
      </div>
      ${sugg}
      <div style="font-size:11px;color:var(--ds-text-tertiary,#64748b);margin-top:6px;direction:rtl;white-space:pre-wrap;">${esc(r.raw_text)}</div>
    </div>`;
  }).join('');
}

async function resolveSms(id, action, transferId, confidence) {
  try {
    const body = { id, action };
    if (action === 'link') { body.transfer_id = transferId; body.confidence = confidence; }
    const res = await fetch('elos-db://wallet-sms-resolve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل الإجراء');
    twToast(action === 'ignore' ? 'تم تجاهل الرسالة' : 'تم ربط الرسالة بالتحويل', 'success');
    await loadWalletSms();
    if (action === 'link') { await loadWallets(); await loadFullHistory(); }
  } catch (e) { twToast(e.message || 'فشل الإجراء', 'error'); }
}

function openSmsCreate(id) {
  const r = _smsRows.find(x => x.id === id);
  if (!r) return;
  document.getElementById('smsCreateId').value = id;
  document.getElementById('smsCreateRaw').textContent = r.raw_text || '';
  document.getElementById('smsCreateAmount').value = r.amount != null ? r.amount : '';
  document.getElementById('smsCreateDir').value = r.direction === 'out' ? 'withdraw' : 'deposit';
  document.getElementById('smsCreateComm').value = '';
  // ملء قوائم المحافظ (المصدر يُقترح المحفظة المطابقة للمزود)
  const wallets = (_smsWallets.length ? _smsWallets : (TW.wallets || []));
  const opts = wallets.map(w => `<option value="${w.id}">${esc(w.name)}</option>`).join('');
  const fromSel = document.getElementById('smsCreateFromWallet');
  const toSel = document.getElementById('smsCreateToWallet');
  fromSel.innerHTML = opts; toSel.innerHTML = opts;
  if (r.matched_wallet) fromSel.value = r.matched_wallet.id;
  // الوجهة الافتراضية = الكاش
  const cash = wallets.find(w => w.type === 'cash');
  if (cash) toSel.value = cash.id;
  document.getElementById('smsCreateModal').classList.add('show');
}
function closeSmsCreate() { document.getElementById('smsCreateModal').classList.remove('show'); }

async function confirmSmsCreate() {
  try {
    const id = parseInt(document.getElementById('smsCreateId').value, 10);
    const amount = parseFloat(document.getElementById('smsCreateAmount').value);
    const commRaw = document.getElementById('smsCreateComm').value.trim();
    const body = {
      id, action: 'create',
      transfer_amount: amount,
      direction: document.getElementById('smsCreateDir').value,
      from_wallet_id: parseInt(document.getElementById('smsCreateFromWallet').value, 10),
      to_wallet_id: parseInt(document.getElementById('smsCreateToWallet').value, 10),
    };
    if (commRaw !== '') body.commission = parseFloat(commRaw);
    const res = await fetch('elos-db://wallet-sms-resolve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل تسجيل التحويل');
    twToast(`تم تسجيل التحويل (عمولة ${fmt(data.commission)} ج.م)`, 'success');
    closeSmsCreate();
    await loadWalletSms();
    await loadWallets();
    await loadFullHistory();
  } catch (e) { twToast(e.message || 'فشل تسجيل التحويل', 'error'); }
}

// ═══════════════════════════════════════════════════════════════
// ⎋ Escape يقفل المودال المفتوح
// كل المودالات هنا بتتفتح بـclassList.add('show') من غير أي مسار خروج
// بالكيبورد — الطريقة الوحيدة كانت زرار ✕ بالماوس.
// بنستدعي دالة الإغلاق الخاصة بكل مودال (مش بس بنشيل الكلاس) عشان
// الحالة اللي جواها تتصفّر زي ما بيعمل زرار الإلغاء بالظبط.
// ═══════════════════════════════════════════════════════════════
function openShortcuts() { document.getElementById('twShortcutsModal').classList.add('show'); }
function closeShortcuts() { document.getElementById('twShortcutsModal').classList.remove('show'); }

const TW_MODAL_CLOSERS = {
  twDefModal: closeDeferredRepay,    // سداد تحويل آجل
  twRepPrevModal: twRepPrevClose,    // معاينة طباعة التقرير (فوق مودال التقرير)
  twCloseModal: closeDailyClose,
  twRepModal: closeDailyReport,
  twShortcutsModal: closeShortcuts,  // الأحدث فتحاً الأول — لو اتفتح فوق واحد تاني
  smsCreateModal: closeSmsCreate,
  voidModal: closeVoidModal,
  walletModal: closeWalletModal,
  floatModal: closeFloat,
  twBreakdownModal: closeBreakdown
};

// ═══════════════════════════════════════════════════════════════
// ⌨️ اختصارات الكيبورد
// shortcutKey بيقرا المفتاح الفيزيائي (e.code) فبتشتغل مع الكيبورد العربي
// ومع الكابس لوك — زي باقي الصفحات.
// ═══════════════════════════════════════════════════════════════
document.addEventListener('keydown', (e) => {
  // «؟» بتفتح شاشة الاختصارات — إلا لو المستخدم بيكتب في حقل
  if (!e.ctrlKey && !e.altKey && !e.metaKey && (e.key === '؟' || e.key === '?')) {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault();
    openShortcuts();
    return;
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  const key = (window.shortcutKey ? window.shortcutKey(e) : (e.key || '').toLowerCase());

  if (key === 'k') {                       // بحث في السجل
    e.preventDefault();
    document.getElementById('lgSearch')?.focus();
  } else if (key === 'r') {                // تحديث — بتوست عشان المستخدم يشوف إنه حصل
    e.preventDefault();
    twToast('جارٍ التحديث…', 'info');
    Promise.all([loadWallets(), loadFullHistory()])
      .then(() => twToast('تم التحديث', 'success'))
      .catch(() => twToast('تعذّر التحديث', 'error'));
  } else if (key === 'n') {                // تحويل جديد
    e.preventDefault();
    const amt = document.getElementById('twAmount');
    if (amt) { amt.focus(); amt.select(); }
  }
});

// مودال تأكيد مفتوح فوق الكل (showConfirm/showAlert من modal-dialogs.js أو
// shared.js) — ليه معالج Escape بتاعه، فمانتدخلش عشان مانقفلش الاتنين بضغطة.
function twConfirmDialogOpen() {
  return !!document.querySelector('.elos-modal-overlay, #confirmDialogCancel');
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || twConfirmDialogOpen()) return;
  for (const id in TW_MODAL_CLOSERS) {
    const el = document.getElementById(id);
    if (el && el.classList.contains('show')) {
      e.preventDefault();
      TW_MODAL_CLOSERS[id]();
      return; // مودال واحد بس في الضغطة
    }
  }
});

// ═══════════════════════════════════════════════════════════════
// 📋🔒 تقرير وتقفيل اليومية (بالشفت زي الصيانة)
// الراوتات: transfers-daily-report · transfers-closing-preview ·
// transfers-close-shift · transfers-closings · transfers-closing
// السيرفر هو الحكم في الصلاحيات (التقفيل محتاج كتابة transfers)، والواجهة
// بتعرض رسالته زي ما هي.
// ═══════════════════════════════════════════════════════════════
const TWR = { mode: 'shift', data: null, closings: [], closingsTotal: 0, hasMore: false, selId: null, reqSeq: 0, printHtml: '' };
const TWC = { pv: null, idem: null, submitting: false };

async function twApi(url, body) {
  const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(url, opt);
  let data = {};
  try { data = await res.json(); } catch (e) { data = {}; }
  if (!res.ok || data.error) {
    const err = new Error(data.error || 'حصلت مشكلة — جرّب تاني');
    err.status = res.status;
    throw err;
  }
  return data;
}
// 'YYYY-MM-DD HH:MM:SS' توقيت الجهاز — نحوّل المسافة لـT عشان مايتفسرش UTC
function twDT(s) {
  if (!s) return '—';
  const d = new Date(String(s).replace(' ', 'T'));
  if (isNaN(d.getTime())) return esc(s);
  return d.toLocaleString('ar-EG-u-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function twHM(s, withDate) {
  const v = String(s || '');
  return (withDate ? v.slice(5, 10) + ' ' : '') + v.slice(11, 16);
}
function twSigned(n) {
  const v = Number(n) || 0;
  return (v > 0 ? '+' : '') + fmt(v);
}
function twDiffHtml(diff) {
  if (diff == null || diff === '') return '—';
  const v = Number(diff) || 0;
  if (Math.abs(v) < 0.005) return '<span class="rp-pos">مظبوط</span>';
  return `<span class="${v < 0 ? 'rp-neg' : 'rp-pos'}">${v < 0 ? 'عجز ' : 'زيادة '}${fmt(Math.abs(v))}</span>`;
}

// ── توحيد شكل الرد (شفت/يوم/تقفيلة) ──
function twRepNorm(d) {
  const cl = d.mode === 'closing' ? d.closing : null;
  const wallets = cl ? (d.lines || []) : (d.wallets || []);
  const totals = cl
    ? { opening_total: cl.opening_total, in_total: cl.in_total, out_total: cl.out_total, closing_total: cl.closing_total }
    : (d.totals || {});
  return {
    cl, wallets, totals,
    summary: d.summary || {},
    wd: d.withdrawals || { rows: [], totals: {} },
    dep: d.deposits || { rows: [], totals: {} },
    breakdown: d.movements_breakdown || [],
    other: d.other_movements || [],
    from: d.from, to: d.to, mode: d.mode
  };
}
function twRepTitle(n) {
  if (n.cl) return 'تقفيلة رقم ' + n.cl.id + ' — ' + twDT(n.cl.closed_at);
  if (n.mode === 'date' || n.mode === 'day') return 'يوم ' + String(n.from || '').slice(0, 10);
  return 'الشفت المفتوح';
}
function twRepMulti(n) {
  return String(n.from || '').slice(0, 10) !== String(n.to || n.from || '').slice(0, 10);
}

// ── جداول العرض ──
function twWalletsTable(n, forClose) {
  const hasCl = !!n.cl;
  const rows = n.wallets.map(w => `<tr>
      <td>${esc(w.wallet_name)}${w.is_main_cash ? ' <span class="rp-flag">كاش</span>' : ''}</td>
      <td class="n">${fmt(w.opening_balance)}</td>
      <td class="n rp-pos">${fmt(w.total_in)}</td>
      <td class="n rp-neg">${fmt(w.total_out)}</td>
      <td class="n"><b>${fmt(w.closing_balance)}</b></td>
      ${hasCl ? `<td class="n">${fmt(w.swept_amount)}</td><td class="n">${fmt(w.remaining_balance)}</td>
        <td class="n">${w.actual_balance == null ? '—' : fmt(w.actual_balance)}</td><td class="n">${twDiffHtml(w.diff)}</td>` : ''}
      ${forClose ? `<td class="n"><input class="rp-act" type="number" min="0" step="0.01" inputmode="decimal" placeholder="اختياري" data-wid="${Number(w.wallet_id)}" data-sys="${Number(w.closing_balance) || 0}" oninput="twCloseDiff(this)"></td><td class="n" id="twDiff${Number(w.wallet_id)}">—</td>` : ''}
    </tr>`).join('');
  const t = n.totals;
  const tot = `<tr class="tot"><td>الإجمالي</td><td class="n">${fmt(t.opening_total)}</td><td class="n rp-pos">${fmt(t.in_total)}</td><td class="n rp-neg">${fmt(t.out_total)}</td><td class="n">${fmt(t.closing_total)}</td>
      ${hasCl ? `<td class="n">${fmt(n.cl.sweep_amount)}</td><td class="n">${fmt(n.cl.remaining_total)}</td><td class="n">${n.cl.actual_total == null ? '—' : fmt(n.cl.actual_total)}</td><td class="n">${twDiffHtml(n.cl.diff_total)}</td>` : ''}
      ${forClose ? '<td></td><td class="n" id="twDiffTotal">—</td>' : ''}</tr>`;
  return `<div class="rp-scroll"><table class="rp-tbl"><thead><tr>
      <th>المحفظة</th><th class="n">افتتاحي</th><th class="n">داخل</th><th class="n">خارج</th><th class="n">ختامي</th>
      ${hasCl ? '<th class="n">المرحّل للخزنة</th><th class="n">الباقي</th><th class="n">الفعلي</th><th class="n">الفرق</th>' : ''}
      ${forClose ? '<th class="n">الرصيد الفعلي</th><th class="n">الفرق</th>' : ''}
    </tr></thead><tbody>${rows || '<tr><td colspan="9" class="rp-empty">مفيش محافظ</td></tr>'}${tot}</tbody></table></div>`;
}
function twSummaryCards(s) {
  const c = (l, v, sub) => `<div class="rp-cardx"><div class="l">${l}</div><div class="v">${v}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
  return `<div class="rp-cards">
    ${c('عدد العمليات', Number(s.transfers_count) || 0, s.voided_count ? 'ملغي: ' + Number(s.voided_count) : '')}
    ${c('إجمالي الإيداعات', fmt(s.deposits_total), (Number(s.deposits_count) || 0) + ' عملية')}
    ${c('إجمالي السحوبات', fmt(s.withdrawals_total), (Number(s.withdrawals_count) || 0) + ' عملية')}
    ${c('العمولة', fmt(s.commission_total), 'محصّلة ' + fmt(s.commission_collected) + ' · آجلة ' + fmt(s.commission_deferred))}
    ${c('الآجل', fmt(s.deferred_total), (Number(s.deferred_count) || 0) + ' عملية')}
  </div>`;
}
function twFlagsHtml(r) {
  return (Number(r.is_deferred) ? '<span class="rp-flag def">آجل</span>' : '') +
    (Number(r.commission_included) ? '<span class="rp-flag inc">عمولة من المبلغ</span>' : '') +
    (Number(r.voided_after_close) ? '<span class="rp-flag vd">اتلغى بعد التقفيل</span>' : '');
}
function twWho(r) {
  return [r.client_name || r.customer_name, r.customer_phone].filter(Boolean).join(' · ') || '—';
}
function twStatementTable(st, multiDay) {
  const rows = (st.rows || []).map(r => `<tr class="${Number(r.voided_after_close) ? 'void' : ''}">
      <td>${esc(twHM(r.created_at, multiDay))}</td>
      <td>${esc(TW_TYPE_NAMES[r.transfer_type] || r.transfer_type || '—')}</td>
      <td class="n">${fmt(r.transfer_amount)}</td>
      <td class="n">${fmt(r.commission)}</td>
      <td>${esc(twWho(r))}</td>
      <td>${esc(r.username || '—')}</td>
      <td class="flag">${twFlagsHtml(r)}</td>
    </tr>`).join('');
  const t = st.totals || {};
  return `<div class="rp-scroll"><table class="rp-tbl"><thead><tr>
      <th>الوقت</th><th>الخدمة</th><th class="n">المبلغ</th><th class="n">العمولة</th><th>العميل / الاسم</th><th>المستخدم</th><th></th>
    </tr></thead><tbody>${rows || '<tr><td colspan="7" class="rp-empty">مفيش عمليات</td></tr>'}
    <tr class="tot"><td>الإجمالي (${Number(t.count) || 0})</td><td></td><td class="n">${fmt(t.amount)}</td><td class="n">${fmt(t.commission)}</td>
      <td colspan="3">${Number(t.deferred_count) ? `منها آجل: ${Number(t.deferred_count)} عملية · ${fmt(t.deferred_amount)} + عمولة ${fmt(t.deferred_commission)}` : ''}</td></tr>
    </tbody></table></div>`;
}
function twOtherMovements(n) {
  if (!n.breakdown.some(b => b.category !== 'transfer' && b.category !== 'commission') && !n.other.length) {
    return '<div class="rp-empty">مفيش حركات تانية على المحافظ</div>';
  }
  const bdRows = n.breakdown.map(b => `<tr><td>${esc(b.label)}</td><td class="n">${Number(b.count) || 0}</td><td class="n rp-pos">${fmt(b.total_in)}</td><td class="n rp-neg">${fmt(b.total_out)}</td></tr>`).join('');
  const multi = twRepMulti(n);
  const oRows = n.other.map(m => `<tr>
      <td>${esc(twHM(m.created_at, multi))}</td><td>${esc(m.category_label || '')}</td><td>${esc(m.wallet_name || '')}</td>
      <td class="n ${m.kind === 'in' ? 'rp-pos' : 'rp-neg'}">${m.kind === 'in' ? '+' : '−'}${fmt(m.amount)}</td>
      <td class="n">${m.balance_after == null ? '—' : fmt(m.balance_after)}</td><td>${esc(m.note || '')}</td><td>${esc(m.username || '—')}</td></tr>`).join('');
  return `<div class="rp-scroll" style="margin-bottom:10px;"><table class="rp-tbl"><thead><tr><th>نوع الحركة</th><th class="n">العدد</th><th class="n">داخل</th><th class="n">خارج</th></tr></thead><tbody>${bdRows}</tbody></table></div>` +
    (oRows ? `<div class="rp-scroll"><table class="rp-tbl"><thead><tr><th>الوقت</th><th>النوع</th><th>المحفظة</th><th class="n">المبلغ</th><th class="n">الرصيد بعدها</th><th>ملاحظة</th><th>المستخدم</th></tr></thead><tbody>${oRows}</tbody></table></div>` : '');
}
function twRepBodyHtml(d) {
  const n = twRepNorm(d);
  const multi = twRepMulti(n);
  const period = `من ${twDT(n.from)} ${n.to ? 'إلى ' + twDT(n.to) : '— لحد دلوقتي'}`;
  let h = `<div class="rp-period"><b>${esc(twRepTitle(n))}</b> · ${period}${n.cl ? ' · قفّلها: ' + esc(n.cl.closed_by || '—') : ''}${n.cl && n.cl.notes ? ' · ملاحظة: ' + esc(n.cl.notes) : ''}</div>`;
  h += `<div class="rp-sec" style="margin-top:0"><h4>أرصدة المحافظ</h4>${twWalletsTable(n, false)}</div>`;
  h += `<div class="rp-sec"><h4>الملخص</h4>${twSummaryCards(n.summary)}</div>`;
  h += `<div class="rp-sec"><h4>كشف السحوبات <span class="rp-flag">${Number((n.wd.totals || {}).count) || 0}</span></h4>${twStatementTable(n.wd, multi)}</div>`;
  h += `<div class="rp-sec"><h4>كشف الإيداعات <span class="rp-flag">${Number((n.dep.totals || {}).count) || 0}</span></h4>${twStatementTable(n.dep, multi)}</div>`;
  h += `<div class="rp-sec"><h4>حركات تانية على المحافظ</h4>${twOtherMovements(n)}</div>`;
  return h;
}

// ── مودال التقرير ──
function openDailyReport() {
  document.getElementById('twRepModal').classList.add('show');
  twRepSetMode(TWR.mode === 'closings' ? 'closings' : 'shift');
}
function closeDailyReport() { document.getElementById('twRepModal').classList.remove('show'); }
function twRepSetMode(m) {
  TWR.mode = m;
  document.querySelectorAll('#twRepTabs button').forEach(b => b.classList.toggle('active', b.dataset.m === m));
  const dt = document.getElementById('twRepDate');
  dt.style.display = m === 'day' ? '' : 'none';
  document.getElementById('twRepClosingsBox').style.display = m === 'closings' ? '' : 'none';
  if (m === 'shift') twRepLoad('elos-db://transfers-daily-report');
  else if (m === 'day') { if (!dt.value) dt.value = isoLocal(); twRepLoadDay(); }
  else {
    twRepLoadClosings(false);
    if (!TWR.selId) { TWR.data = null; document.getElementById('twRepBody').innerHTML = '<div class="rp-empty">اختار تقفيلة من القايمة عشان تشوف تفاصيلها</div>'; }
  }
}
function twRepLoadDay() {
  const v = document.getElementById('twRepDate').value;
  if (!v) return;
  twRepLoad('elos-db://transfers-daily-report?date=' + encodeURIComponent(v));
}
async function twRepLoad(url) {
  const body = document.getElementById('twRepBody');
  const seq = ++TWR.reqSeq;
  body.innerHTML = '<div class="rp-empty">جارٍ التحميل…</div>';
  try {
    const d = await twApi(url);
    if (seq !== TWR.reqSeq) return;
    TWR.data = d;
    body.innerHTML = twRepBodyHtml(d);
  } catch (e) {
    if (seq !== TWR.reqSeq) return;
    TWR.data = null;
    body.innerHTML = `<div class="rp-err">${esc(e.message)}</div>`;
  }
}
async function twRepLoadClosings(more) {
  const box = document.getElementById('twRepClosingsBox');
  const off = more ? TWR.closings.length : 0;
  if (!more) box.innerHTML = '<div class="rp-empty">جارٍ التحميل…</div>';
  try {
    const d = await twApi('elos-db://transfers-closings?limit=50&offset=' + off);
    TWR.closings = more ? TWR.closings.concat(d.closings || []) : (d.closings || []);
    TWR.closingsTotal = d.total || TWR.closings.length;
    TWR.hasMore = !!d.has_more;
    twRepRenderClosings();
  } catch (e) { box.innerHTML = `<div class="rp-err">${esc(e.message)}</div>`; }
}
function twRepRenderClosings() {
  const box = document.getElementById('twRepClosingsBox');
  if (!TWR.closings.length) { box.innerHTML = '<div class="rp-empty">لسه ماحصلش تقفيل — اقفل اليومية من زرار «تقفيل اليومية»</div>'; return; }
  const rows = TWR.closings.map(c => `<tr class="click ${c.id === TWR.selId ? 'sel' : ''}" onclick="twRepOpenClosing(${Number(c.id)})">
      <td>#${Number(c.id)}</td><td>${twDT(c.closed_at)}</td><td>${esc(c.closed_by || '—')}</td>
      <td class="n">${fmt(c.deposits_total)}</td><td class="n">${fmt(c.withdrawals_total)}</td><td class="n">${fmt(c.commission_total)}</td>
      <td class="n">${fmt(c.sweep_amount)}</td><td class="n">${twDiffHtml(c.diff_total)}</td></tr>`).join('');
  box.innerHTML = `<div class="rp-scroll" style="max-height:220px;overflow-y:auto;"><table class="rp-tbl"><thead><tr>
      <th>#</th><th>الوقت</th><th>مين قفل</th><th class="n">الإيداعات</th><th class="n">السحوبات</th><th class="n">العمولة</th><th class="n">المرحّل</th><th class="n">الفرق</th>
    </tr></thead><tbody>${rows}</tbody></table></div>` +
    (TWR.hasMore ? `<button class="tw-load-more" onclick="twRepLoadClosings(true)">عرض المزيد — معروض ${TWR.closings.length} من ${TWR.closingsTotal}</button>` : '');
}
function twRepOpenClosing(id) {
  TWR.selId = id;
  twRepRenderClosings();
  twRepLoad('elos-db://transfers-closing?id=' + encodeURIComponent(id));
}

// ── الطباعة (معاينة ثم طباعة — نفس مسار تقرير الصيانة) ──
function twRepPrint() {
  if (!TWR.data) return twToast('مفيش بيانات للطباعة — اختار تقرير الأول', 'warning');
  const scope = document.getElementById('twRepScope').value;
  const a4 = document.getElementById('twRepFormat').value === 'a4';
  TWR.printHtml = twRepBuildPrintHTML(TWR.data, scope, a4);
  document.getElementById('twRepPrevModal').classList.add('show');
  const f = document.getElementById('twRepPrevFrame');
  const doc = f.contentDocument || f.contentWindow.document;
  doc.open(); doc.write(TWR.printHtml); doc.close();
}
function twRepPrevClose() { document.getElementById('twRepPrevModal').classList.remove('show'); }
function twRepPrevPrint() {
  if (typeof window.printReceiptHTML !== 'function') return twToast('دالة الطباعة مش متاحة', 'error');
  window.printReceiptHTML(TWR.printHtml, '🖨️ تم إرسال التقرير للطابعة');
  twRepPrevClose();
}

function twFlagsText(r) {
  return [Number(r.is_deferred) ? 'آجل' : '', Number(r.commission_included) ? 'عمولة من المبلغ' : '', Number(r.voided_after_close) ? 'اتلغى بعد التقفيل' : ''].filter(Boolean).join(' · ');
}
function twRepBuildPrintHTML(d, scope, a4) {
  const n = twRepNorm(d);
  let st = {};
  try { st = JSON.parse(localStorage.getItem('appSettings') || '{}'); } catch (e) {}
  const cur = esc(twCurrency());
  const shop = twShopInfo();
  const paper = st.printerPaperWidth === '58' ? '54mm' : '76mm';
  const user = (window.currentUser && window.currentUser.username) || '';
  const multi = twRepMulti(n);
  const scopeLbl = scope === 'withdrawals' ? ' — كشف السحوبات' : scope === 'deposits' ? ' — كشف الإيداعات' : '';
  const periodTxt = `من ${twDT(n.from)} ${n.to ? 'إلى ' + twDT(n.to) : 'لحد دلوقتي'}`;
  const nowTxt = new Date().toLocaleString('ar-EG-u-nu-latn', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const s = n.summary, t = n.totals, cl = n.cl;
  let h = `<!DOCTYPE html><html dir="rtl" lang="ar"${a4 ? ' data-elos-paper="a4"' : ''}><head><meta charset="UTF-8"><title>تقرير اليومية</title><style>`;
  h += '*{margin:0;padding:0;box-sizing:border-box}';
  if (a4) {
    h += '@page{size:A4;margin:10mm}body{font-family:Arial,Tahoma,sans-serif;color:#000;background:#fff;font-size:12px;padding:6mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}';
    h += 'h1{font-size:20px;text-align:center}.sub{text-align:center;font-size:12px;margin:2mm 0 4mm}h2{font-size:14px;margin:5mm 0 2mm;border-bottom:2px solid #000;padding-bottom:1mm}';
    h += 'table{width:100%;border-collapse:collapse;margin-bottom:2mm}th,td{border:1px solid #444;padding:3px 5px;text-align:right;font-size:11px}th{background:#e5e7eb}td.n,th.n{text-align:left}tr.tot td{font-weight:900;background:#f3f4f6}tr.void td{color:#777;text-decoration:line-through}';
    h += '.kv{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:12px}.kv span b{margin-inline-start:4px}';
  } else {
    h += '@page{margin:0}body{font-family:Arial,Tahoma,sans-serif;width:' + paper + ';max-width:' + paper + ';margin:0 auto;padding:2mm 6mm;background:#fff;color:#000;font-size:11px;line-height:1.3;font-weight:700;-webkit-print-color-adjust:exact;print-color-adjust:exact}';
    h += '@media print{body{width:100%;max-width:100%;margin:0}}';
    h += '.title{background:#000;color:#fff;padding:2mm;text-align:center;font-weight:900;font-size:13px;margin:2mm 0}.shop{text-align:center;font-size:16px;font-weight:900}';
    h += '.sec{border:0.4mm solid #000;margin-bottom:2mm}.sh{background:#000;color:#fff;padding:1.2mm;text-align:center;font-weight:900}.sc{padding:1.5mm}';
    h += '.r{display:flex;justify-content:space-between;padding:0.6mm 0;font-size:10.5px}.r.b{font-weight:900;border-top:0.3mm solid #000;margin-top:1mm;padding-top:1mm}';
    h += '.op{border-bottom:0.3mm dashed #000;padding:1.2mm 0;break-inside:avoid}.op:last-child{border:none}.op .s{font-size:9.5px;font-weight:700}.op.void{text-decoration:line-through}';
    h += '.w{border-bottom:0.3mm dashed #000;padding:1mm 0}.w .nm{font-weight:900}.mut{font-size:9.5px}';
  }
  h += '</style></head><body>';
  if (a4) {
    h += `<h1>${esc(shop.name)}</h1><div class="sub"><b>تقرير اليومية${scopeLbl} — ${esc(twRepTitle(n))}</b><br>${periodTxt}<br>طُبع: ${esc(nowTxt)}${user ? ' · ' + esc(user) : ''}</div>`;
  } else {
    h += `<div class="shop">${esc(shop.name)}</div><div class="title">تقرير اليومية${scopeLbl}</div>`;
    h += `<div class="r"><span>${esc(twRepTitle(n))}</span></div><div class="r"><span>${periodTxt}</span></div><div class="r"><span>طُبع: ${esc(nowTxt)}</span><span>${esc(user)}</span></div>`;
  }

  const stmt = (title, sx) => {
    const tx = sx.totals || {};
    const rows = sx.rows || [];
    if (a4) {
      h += `<h2>${title} (${Number(tx.count) || 0})</h2><table><thead><tr><th>الوقت</th><th>الخدمة</th><th class="n">المبلغ</th><th class="n">العمولة</th><th>العميل / الاسم</th><th>المستخدم</th><th>ملاحظات</th></tr></thead><tbody>`;
      rows.forEach(r => {
        h += `<tr class="${Number(r.voided_after_close) ? 'void' : ''}"><td>${esc(twHM(r.created_at, multi))}</td><td>${esc(TW_TYPE_NAMES[r.transfer_type] || r.transfer_type || '')}</td><td class="n">${fmt(r.transfer_amount)}</td><td class="n">${fmt(r.commission)}</td><td>${esc(twWho(r))}</td><td>${esc(r.username || '')}</td><td>${esc(twFlagsText(r))}</td></tr>`;
      });
      if (!rows.length) h += '<tr><td colspan="7" style="text-align:center">مفيش عمليات</td></tr>';
      h += `<tr class="tot"><td colspan="2">الإجمالي</td><td class="n">${fmt(tx.amount)}</td><td class="n">${fmt(tx.commission)}</td><td colspan="3">${Number(tx.deferred_count) ? 'منها آجل: ' + Number(tx.deferred_count) + ' · ' + fmt(tx.deferred_amount) : ''}</td></tr></tbody></table>`;
    } else {
      h += `<div class="sec"><div class="sh">${title} (${Number(tx.count) || 0})</div><div class="sc">`;
      rows.forEach(r => {
        const fl = twFlagsText(r);
        h += `<div class="op ${Number(r.voided_after_close) ? 'void' : ''}"><div class="r"><span>${esc(twHM(r.created_at, multi))} ${esc(TW_TYPE_NAMES[r.transfer_type] || r.transfer_type || '')}</span><span>${fmt(r.transfer_amount)}</span></div>` +
          `<div class="s">عمولة ${fmt(r.commission)} · ${esc(twWho(r))} · ${esc(r.username || '')}${fl ? ' · ' + esc(fl) : ''}</div></div>`;
      });
      if (!rows.length) h += '<div class="mut" style="text-align:center">مفيش عمليات</div>';
      h += `<div class="r b"><span>إجمالي المبلغ</span><span>${fmt(tx.amount)} ${cur}</span></div><div class="r"><span>إجمالي العمولة</span><span>${fmt(tx.commission)}</span></div>`;
      if (Number(tx.deferred_count)) h += `<div class="r"><span>منها آجل (${Number(tx.deferred_count)})</span><span>${fmt(tx.deferred_amount)}</span></div>`;
      h += '</div></div>';
    }
  };

  if (scope === 'all') {
    if (a4) {
      h += '<h2>أرصدة المحافظ</h2><table><thead><tr><th>المحفظة</th><th class="n">افتتاحي</th><th class="n">داخل</th><th class="n">خارج</th><th class="n">ختامي</th>' +
        (cl ? '<th class="n">المرحّل</th><th class="n">الباقي</th><th class="n">الفعلي</th><th class="n">الفرق</th>' : '') + '</tr></thead><tbody>';
      n.wallets.forEach(w => {
        h += `<tr><td>${esc(w.wallet_name)}</td><td class="n">${fmt(w.opening_balance)}</td><td class="n">${fmt(w.total_in)}</td><td class="n">${fmt(w.total_out)}</td><td class="n">${fmt(w.closing_balance)}</td>` +
          (cl ? `<td class="n">${fmt(w.swept_amount)}</td><td class="n">${fmt(w.remaining_balance)}</td><td class="n">${w.actual_balance == null ? '—' : fmt(w.actual_balance)}</td><td class="n">${w.diff == null ? '—' : twSigned(w.diff)}</td>` : '') + '</tr>';
      });
      h += `<tr class="tot"><td>الإجمالي</td><td class="n">${fmt(t.opening_total)}</td><td class="n">${fmt(t.in_total)}</td><td class="n">${fmt(t.out_total)}</td><td class="n">${fmt(t.closing_total)}</td>` +
        (cl ? `<td class="n">${fmt(cl.sweep_amount)}</td><td class="n">${fmt(cl.remaining_total)}</td><td class="n">${cl.actual_total == null ? '—' : fmt(cl.actual_total)}</td><td class="n">${cl.diff_total == null ? '—' : twSigned(cl.diff_total)}</td>` : '') + '</tr></tbody></table>';
      h += `<h2>الملخص</h2><div class="kv"><span>عدد العمليات<b>${Number(s.transfers_count) || 0}</b></span><span>الإيداعات<b>${fmt(s.deposits_total)} (${Number(s.deposits_count) || 0})</b></span><span>السحوبات<b>${fmt(s.withdrawals_total)} (${Number(s.withdrawals_count) || 0})</b></span><span>العمولة<b>${fmt(s.commission_total)}</b></span><span>محصّلة<b>${fmt(s.commission_collected)}</b></span><span>آجلة<b>${fmt(s.commission_deferred)}</b></span><span>الآجل<b>${fmt(s.deferred_total)} (${Number(s.deferred_count) || 0})</b></span></div>`;
    } else {
      h += '<div class="sec"><div class="sh">أرصدة المحافظ</div><div class="sc">';
      n.wallets.forEach(w => {
        h += `<div class="w"><div class="nm">${esc(w.wallet_name)}</div><div class="r"><span>افتتاحي</span><span>${fmt(w.opening_balance)}</span></div><div class="r"><span>داخل / خارج</span><span>${fmt(w.total_in)} / ${fmt(w.total_out)}</span></div><div class="r"><span>ختامي</span><span>${fmt(w.closing_balance)}</span></div>` +
          (cl ? `<div class="r"><span>مرحّل / باقي</span><span>${fmt(w.swept_amount)} / ${fmt(w.remaining_balance)}</span></div>` + (w.actual_balance != null ? `<div class="r"><span>الفعلي / الفرق</span><span>${fmt(w.actual_balance)} / ${twSigned(w.diff)}</span></div>` : '') : '') + '</div>';
      });
      h += `<div class="r b"><span>إجمالي افتتاحي</span><span>${fmt(t.opening_total)}</span></div><div class="r"><span>داخل</span><span>${fmt(t.in_total)}</span></div><div class="r"><span>خارج</span><span>${fmt(t.out_total)}</span></div><div class="r b"><span>إجمالي ختامي</span><span>${fmt(t.closing_total)}</span></div>`;
      if (cl) h += `<div class="r"><span>المرحّل للخزنة</span><span>${fmt(cl.sweep_amount)}</span></div><div class="r"><span>الباقي</span><span>${fmt(cl.remaining_total)}</span></div>` + (cl.actual_total != null ? `<div class="r"><span>الفعلي</span><span>${fmt(cl.actual_total)}</span></div><div class="r b"><span>الفرق</span><span>${twSigned(cl.diff_total)}</span></div>` : '');
      h += '</div></div>';
      h += `<div class="sec"><div class="sh">الملخص</div><div class="sc"><div class="r"><span>عدد العمليات</span><span>${Number(s.transfers_count) || 0}</span></div><div class="r"><span>الإيداعات</span><span>${fmt(s.deposits_total)} (${Number(s.deposits_count) || 0})</span></div><div class="r"><span>السحوبات</span><span>${fmt(s.withdrawals_total)} (${Number(s.withdrawals_count) || 0})</span></div><div class="r b"><span>العمولة</span><span>${fmt(s.commission_total)}</span></div><div class="r"><span>محصّلة / آجلة</span><span>${fmt(s.commission_collected)} / ${fmt(s.commission_deferred)}</span></div><div class="r"><span>الآجل</span><span>${fmt(s.deferred_total)} (${Number(s.deferred_count) || 0})</span></div></div></div>`;
    }
  }
  if (scope === 'all' || scope === 'withdrawals') stmt('كشف السحوبات', n.wd);
  if (scope === 'all' || scope === 'deposits') stmt('كشف الإيداعات', n.dep);
  if (scope === 'all' && n.breakdown.some(b => b.category !== 'transfer' && b.category !== 'commission')) {
    const bd = n.breakdown;
    if (a4) {
      h += '<h2>حركات تانية على المحافظ</h2><table><thead><tr><th>النوع</th><th class="n">العدد</th><th class="n">داخل</th><th class="n">خارج</th></tr></thead><tbody>' +
        bd.map(b => `<tr><td>${esc(b.label)}</td><td class="n">${Number(b.count) || 0}</td><td class="n">${fmt(b.total_in)}</td><td class="n">${fmt(b.total_out)}</td></tr>`).join('') + '</tbody></table>';
    } else {
      h += '<div class="sec"><div class="sh">حركات تانية على المحافظ</div><div class="sc">' +
        bd.map(b => `<div class="r"><span>${esc(b.label)} (${Number(b.count) || 0})</span><span>+${fmt(b.total_in)} / −${fmt(b.total_out)}</span></div>`).join('') + '</div></div>';
    }
  }
  h += '</body></html>';
  return h;
}

// ── مودال التقفيل ──
function openDailyClose() {
  document.getElementById('twCloseModal').classList.add('show');
  twCloseLoad();
}
function closeDailyClose() { document.getElementById('twCloseModal').classList.remove('show'); }
async function twCloseLoad(errMsg) {
  const body = document.getElementById('twCloseBody');
  const btn = document.getElementById('twCloseConfirm');
  body.innerHTML = '<div class="rp-empty">جارٍ التحميل…</div>';
  btn.disabled = true;
  TWC.pv = null;
  try {
    const pv = await twApi('elos-db://transfers-closing-preview');
    TWC.pv = pv;
    TWC.idem = twNewIdemKey();
    const n = twRepNorm(pv);
    const safes = pv.safe_wallets || [];
    const defSweep = Number(pv.sweep_default) || 0;
    body.innerHTML = (errMsg ? `<div class="rp-err">${esc(errMsg)}</div>` : '') +
      `<div class="rp-period">الشفت من ${twDT(pv.from)} لحد دلوقتي — التقفيل بيقفل كل اللي حصل من آخر تقفيلة.</div>` +
      `<div class="rp-sec" style="margin-top:0"><h4>أرصدة المحافظ</h4>${twWalletsTable(n, true)}</div>` +
      `<div class="rp-sec"><h4>الملخص</h4>${twSummaryCards(n.summary)}</div>` +
      `<div class="rp-sec"><h4>ترحيل الكاش للخزنة الرئيسية</h4><div class="rp-sweep">
        <div class="tw-field"><label>المبلغ المرحّل للخزنة (الأقصى ${fmt(pv.sweep_max)})</label>
          <input type="number" id="twCloseSweep" min="0" max="${Number(pv.sweep_max) || 0}" step="0.01" value="${defSweep}" oninput="twCloseSweepChanged()"></div>
        <div class="tw-field"><label>الخزنة اللي هيتحط فيها</label>
          <select id="twCloseSafe">${safes.map(x => `<option value="${Number(x.id)}" ${x.id === pv.default_safe_wallet_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>
        </div><div class="rp-note" id="twCloseRemain"></div></div>` +
      `<div class="tw-field" style="margin-top:14px;"><label>ملاحظة (اختياري)</label><input type="text" id="twCloseNotes" placeholder="مثلاً: شفت الصبح"></div>`;
    twCloseSweepChanged();
    btn.disabled = false;
  } catch (e) {
    body.innerHTML = `<div class="rp-err">${esc(e.message)}</div>`;
  }
}
function twCloseCashBal() {
  const pv = TWC.pv; if (!pv) return 0;
  const w = (pv.wallets || []).find(x => x.is_main_cash || x.wallet_id === pv.main_cash_wallet_id);
  return w ? Number(w.closing_balance) || 0 : Number(pv.sweep_max) || 0;
}
function twCloseSweepChanged() {
  const el = document.getElementById('twCloseSweep'); if (!el || !TWC.pv) return;
  const max = Number(TWC.pv.sweep_max) || 0;
  const v = el.value === '' ? 0 : Number(el.value);
  const note = document.getElementById('twCloseRemain');
  if (!(v >= 0) || v > max + 0.0001) {
    note.innerHTML = `<span class="rp-neg">المبلغ لازم يكون من صفر لـ ${fmt(max)}</span>`;
    return;
  }
  note.innerHTML = `هيفضل في كاش التحويلات للشفت الجاي: <b>${fmt(twCloseCashBal() - v)} ${esc(twCurrency())}</b>`;
}
function twCloseDiff(inp) {
  const cell = document.getElementById('twDiff' + inp.dataset.wid);
  if (cell) cell.innerHTML = inp.value === '' ? '—' : twDiffHtml(Number(inp.value) - Number(inp.dataset.sys));
  let tot = 0, any = false;
  document.querySelectorAll('#twCloseBody .rp-act').forEach(i => { if (i.value !== '') { any = true; tot += Number(i.value) - Number(i.dataset.sys); } });
  const tc = document.getElementById('twDiffTotal');
  if (tc) tc.innerHTML = any ? twDiffHtml(tot) : '—';
}
async function twCloseSubmit() {
  if (TWC.submitting || !TWC.pv) return;
  const pv = TWC.pv;
  const max = Number(pv.sweep_max) || 0;
  const sweepEl = document.getElementById('twCloseSweep');
  const sweep = sweepEl.value === '' ? 0 : Number(sweepEl.value);
  if (!(sweep >= 0) || sweep > max + 0.0001) { twToast(`مبلغ الترحيل لازم يكون من صفر لـ ${fmt(max)}`, 'warning'); return; }
  const actual = {};
  let bad = false;
  document.querySelectorAll('#twCloseBody .rp-act').forEach(i => {
    if (i.value === '') return;
    const v = Number(i.value);
    if (!(v >= 0)) bad = true; else actual[i.dataset.wid] = v;
  });
  if (bad) { twToast('الرصيد الفعلي لازم يكون رقم موجب أو صفر', 'warning'); return; }
  const safeSel = document.getElementById('twCloseSafe');
  const safeId = safeSel && safeSel.value ? Number(safeSel.value) : null;
  const safeName = safeSel && safeSel.selectedOptions[0] ? safeSel.selectedOptions[0].textContent : 'الخزنة';
  const cur = twCurrency();
  const msg = sweep > 0
    ? `هتقفل اليومية وهيتم ترحيل ${fmt(sweep)} ${cur} من كاش التحويلات إلى «${safeName}». التقفيل مش بيترجع. تأكيد؟`
    : 'هتقفل اليومية من غير ترحيل أي مبلغ للخزنة. التقفيل مش بيترجع. تأكيد؟';
  const ok = window.showConfirm
    ? await window.showConfirm(msg, 'تقفيل اليومية', { confirmText: 'قفّل اليومية', cancelText: 'رجوع' })
    : confirm(msg);
  if (!ok) return;
  TWC.submitting = true;
  const btn = document.getElementById('twCloseConfirm');
  btn.disabled = true;
  try {
    const user = window.currentUser || {};
    const d = await twApi('elos-db://transfers-close-shift', {
      prev_closing_id: pv.prev_closing_id == null ? null : pv.prev_closing_id,
      sweep_amount: sweep, safe_wallet_id: safeId, actual_balances: actual,
      notes: (document.getElementById('twCloseNotes').value || '').trim() || null,
      idempotency_key: TWC.idem,
      user_id: user.id || user.userId || null, username: user.username || null
    });
    twToast(d.duplicate ? 'التقفيلة دي اتسجلت قبل كده' : `تم تقفيل اليومية${sweep > 0 ? ' وترحيل ' + fmt(sweep) + ' ' + cur + ' للخزنة' : ''}`, 'success');
    TWC.idem = null; TWC.pv = null;
    closeDailyClose();
    loadWallets(); loadFullHistory();
    // نعرض تفاصيل التقفيلة اللي لسه اتعملت (فيها زرار الطباعة)
    TWR.selId = d.closing ? d.closing.id : null;
    document.getElementById('twRepModal').classList.add('show');
    twRepSetMode('closings');
    TWR.reqSeq++;
    TWR.data = d;
    document.getElementById('twRepBody').innerHTML = twRepBodyHtml(d);
  } catch (e) {
    if (e.status === 409) await twCloseLoad(e.message); // اتقفلت من جهاز تاني — حدّث المعاينة
    else twToast(e.message, 'error');
  } finally {
    TWC.submitting = false;
    if (TWC.pv) btn.disabled = false;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🤝 سداد تحويل آجل — الفلوس بتدخل محفظة التحويلات اللي العميل دفع عليها
// الراوتات: transfers-deferred-debtors · transfers-deferred-repay · transfers-deferred-repay-void
// السيرفر هو الحكم (الحد الأقصى/الصلاحيات/اليومية المقفولة) والواجهة بتعرض رسالته زي ما هي.
// ═══════════════════════════════════════════════════════════════
const TWD = { debtors: [], sel: null, repayments: [], walletId: null, idem: null, submitting: false, err: '', voidId: null, reqSeq: 0, q: '' };

async function twDefRefreshBadge() {
  try {
    const d = await twApi('elos-db://transfers-deferred-debtors');
    const t = d.totals || {};
    const b = document.getElementById('twDefBadge');
    if (b) {
      const v = Number(t.max_repayable) || 0;
      b.style.display = v > 0 ? '' : 'none';
      b.textContent = fmt(v);
      b.title = 'باقي آجل على ' + (Number(t.count) || 0) + ' عميل';
    }
  } catch (e) { /* العدّاد تجميلي — ما نزعجش المستخدم */ }
}

async function openDeferredRepay() {
  TWD.sel = null; TWD.repayments = []; TWD.err = ''; TWD.voidId = null; TWD.q = '';
  TWD.idem = twNewIdemKey(); TWD.submitting = false;
  TWD.walletId = (TW.cashWallet && TW.cashWallet.id) || null;
  document.getElementById('twDefModal').classList.add('show');
  await twDefLoadList();
}
function closeDeferredRepay() {
  document.getElementById('twDefModal').classList.remove('show');
  TWD.sel = null; TWD.voidId = null; TWD.err = '';
}

async function twDefLoadList() {
  const body = document.getElementById('twDefBody');
  body.innerHTML = '<div class="rp-empty">جارٍ التحميل…</div>';
  try {
    const d = await twApi('elos-db://transfers-deferred-debtors');
    TWD.debtors = d.clients || [];
    twDefRefreshBadge();
    twDefRender();
  } catch (e) {
    body.innerHTML = `<div class="df-err">${esc(e.message)}</div>`;
  }
}

function twDefRowsHtml() {
  const q = TWD.q.trim().toLowerCase();
  const list = TWD.debtors.filter(c => !q || String(c.client_name || '').toLowerCase().includes(q) || String(c.client_phone || '').includes(q));
  return list.map(c => {
    const on = TWD.sel && TWD.sel.client_id === c.client_id;
    return `<button type="button" class="df-row${on ? ' on' : ''}" data-cid="${Number(c.client_id)}">
      <span class="nm"><b>${esc(c.client_name || '')}</b>${c.client_phone ? `<small>${esc(c.client_phone)}</small>` : ''}</span>
      <span class="am">${fmt(c.max_repayable)}<small>أقصى سداد · باقي آجل ${fmt(c.deferred_remaining)}</small></span>
    </button>`;
  }).join('') || `<div class="rp-empty">${TWD.debtors.length ? 'مفيش عميل بالاسم ده' : 'مفيش عملاء عليهم تحويلات آجلة مفتوحة'}</div>`;
}

function twDefFormHtml() {
  const c = TWD.sel;
  const wallets = (TW.wallets || []).filter(w => w.is_active);
  const wbtns = wallets.map(w => `<button type="button" data-wid="${Number(w.id)}" class="${w.id === TWD.walletId ? 'on' : ''}">${esc(w.name)}<small>${w.type === 'cash' ? 'كاش' : 'خدمة'}</small></button>`).join('');
  let h = `<div class="df-info">${esc(c.client_name)} — باقي التحويلات الآجلة: <b>${fmt(c.deferred_remaining)}</b> · رصيد العميل: <b>${fmt(c.balance)}</b> · أقصى مبلغ يتسدد: <b>${fmt(c.max_repayable)}</b></div>`;
  if (Number(c.max_repayable) > 0) {
    h += `<div class="tw-field"><label>المبلغ</label><div class="df-amt"><input type="number" id="twDefAmount" min="0" step="0.01" placeholder="0.00"><button type="button" id="twDefAll">كل الباقي</button></div></div>
      <div class="tw-field"><label>الفلوس دخلت في محفظة</label><div class="df-wal" id="twDefWal">${wbtns || '<span class="rp-empty">مفيش محفظة نشطة</span>'}</div></div>
      <div class="tw-field"><label>ملاحظة (اختياري)</label><input type="text" id="twDefNotes" placeholder="مثلاً: العميل دفع كاش في المحل"></div>
      <div class="df-after" id="twDefAfter"></div>`;
  } else {
    h += '<div class="rp-empty">العميل ده مالوش حاجة تتسدد دلوقتي.</div>';
  }
  return h;
}

function twDefHistoryHtml() {
  const rows = TWD.repayments.map(r => {
    const voided = !!r.voided_at;
    const box = TWD.voidId === r.repay_id ? `<div class="df-void-box">
        <span style="font-size:12px;">هتعكس سداد ${fmt(r.amount)} وتشيله من «${esc(r.wallet_name || 'المحفظة')}» وترجّع الدين على العميل.</span>
        <input type="text" id="twDefVoidReason" placeholder="السبب (اختياري)">
        <button type="button" class="danger" data-vconfirm="${Number(r.repay_id)}">أيوه، اعكس</button>
        <button type="button" class="plain" data-vcancel="1">رجوع</button>
      </div>` : '';
    return `<div class="df-hist-row${voided ? ' void' : ''}">
      <span class="df-t">${esc(twDT(r.created_at))} · ${esc(r.wallet_name || '—')}<small>${esc(r.created_by || '—')}</small></span>
      <span class="df-m">${fmt(r.amount)}</span>
      ${voided ? `<span class="rp-flag vd">اتعكس ${esc(twDT(r.voided_at))}</span>` : `<button type="button" data-vopen="${Number(r.repay_id)}">عكس</button>`}
      ${box}
    </div>`;
  }).join('');
  return `<div class="rp-sec"><h4>سدادات العميل السابقة</h4>${rows ? `<div class="rp-scroll">${rows}</div>` : '<div class="rp-empty">لسه ما اتسددش حاجة</div>'}</div>`;
}

function twDefRender() {
  const body = document.getElementById('twDefBody');
  if (!body) return;
  const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
  const keepAmt = val('twDefAmount'), keepNotes = val('twDefNotes'), keepReason = val('twDefVoidReason');
  body.innerHTML = (TWD.err ? `<div class="df-err">${esc(TWD.err)}</div>` : '') +
    `<div class="tw-field" style="margin-bottom:0;"><label>العميل</label>
      <input type="text" id="twDefSearch" placeholder="ابحث باسم العميل أو التليفون…" autocomplete="off" value="${esc(TWD.q)}"></div>
    <div class="df-list" id="twDefList">${twDefRowsHtml()}</div>` +
    (TWD.sel ? `<div style="margin-top:14px;">${twDefFormHtml()}</div>${twDefHistoryHtml()}` : '');
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  set('twDefAmount', keepAmt); set('twDefNotes', keepNotes); set('twDefVoidReason', keepReason);
  const save = document.getElementById('twDefSave');
  if (save) {
    save.style.display = TWD.sel && Number(TWD.sel.max_repayable) > 0 ? '' : 'none';
    save.disabled = TWD.submitting;
    save.textContent = TWD.submitting ? 'جارٍ التسجيل…' : 'تسجيل السداد';
  }
  twDefAfter();
}

function twDefAfter() {
  const el = document.getElementById('twDefAfter');
  if (!el || !TWD.sel) return;
  const amt = parseFloat((document.getElementById('twDefAmount') || {}).value) || 0;
  const max = Number(TWD.sel.max_repayable) || 0;
  if (amt <= 0) { el.textContent = ''; return; }
  if (amt > max + 0.005) { el.innerHTML = `<span class="rp-neg">المبلغ أكبر من المسموح سداده (${fmt(max)})</span>`; return; }
  el.innerHTML = `الباقي على العميل بعد السداد: <span class="rp-pos">${fmt(Math.max((Number(TWD.sel.balance) || 0) - amt, 0))}</span>`;
}

async function twDefSelect(cid) {
  const seq = ++TWD.reqSeq;
  TWD.err = ''; TWD.voidId = null;
  TWD.idem = twNewIdemKey();   // مفتاح جديد مع كل عميل؛ ثابت لمحاولات نفس السداد
  try {
    const d = await twApi('elos-db://transfers-deferred-debtors?client_id=' + encodeURIComponent(cid));
    if (seq !== TWD.reqSeq) return;
    TWD.sel = d.client; TWD.repayments = d.repayments || [];
    const a = document.getElementById('twDefAmount'); if (a) a.value = '';
    twDefRender();
    const amt = document.getElementById('twDefAmount'); if (amt) amt.focus();
  } catch (e) {
    if (seq !== TWD.reqSeq) return;
    TWD.err = e.message; twDefRender();
  }
}

// بعد سداد/عكس: حدّث العميل والقايمة والمحافظ
async function twDefReload(cid) {
  await Promise.all([loadWallets(), (async () => {
    try {
      const [l, d] = await Promise.all([
        twApi('elos-db://transfers-deferred-debtors'),
        twApi('elos-db://transfers-deferred-debtors?client_id=' + encodeURIComponent(cid))
      ]);
      TWD.debtors = l.clients || [];
      TWD.sel = d.client; TWD.repayments = d.repayments || [];
    } catch (e) { TWD.err = e.message; }
  })()]);
  twDefRefreshBadge();
}

async function twDefSubmit() {
  if (TWD.submitting || !TWD.sel) return;
  const c = TWD.sel;
  const amount = Math.round((parseFloat(document.getElementById('twDefAmount').value) || 0) * 100) / 100;
  const max = Number(c.max_repayable) || 0;
  const w = (TW.wallets || []).find(x => x.id === TWD.walletId);
  if (!(amount > 0)) { twToast('اكتب المبلغ اللي العميل سدّده', 'error'); return; }
  if (amount > max + 0.005) { twToast('المبلغ أكبر من المسموح سداده (' + fmt(max) + ')', 'error'); return; }
  if (!w) { twToast('اختار المحفظة اللي الفلوس دخلت فيها', 'error'); return; }
  const notes = document.getElementById('twDefNotes').value.trim();
  TWD.submitting = true; TWD.err = ''; twDefRender();
  try {
    const r = await twApi('elos-db://transfers-deferred-repay', { client_id: c.client_id, amount, wallet_id: w.id, notes: notes || undefined, idempotency_key: TWD.idem });
    twToast(`${r.duplicate ? 'السداد ده اتسجل قبل كده — ' : 'تم السداد: '}${fmt(r.amount)} دخلت «${r.wallet_name || w.name}» · الباقي على ${c.client_name}: ${fmt(r.client_balance)}`, 'success');
    TWD.idem = twNewIdemKey();
    TWD.submitting = false;
    await twDefReload(c.client_id);
    const a = document.getElementById('twDefAmount'); if (a) a.value = '';
    const n = document.getElementById('twDefNotes'); if (n) n.value = '';
  } catch (e) {
    TWD.submitting = false;
    TWD.err = e.message;
  }
  twDefRender();
}

async function twDefVoid(repayId) {
  if (TWD.submitting || !TWD.sel) return;
  const cid = TWD.sel.client_id;
  const reason = ((document.getElementById('twDefVoidReason') || {}).value || '').trim();
  TWD.submitting = true; TWD.err = '';
  try {
    const r = await twApi('elos-db://transfers-deferred-repay-void', { id: repayId, reason: reason || undefined });
    twToast(`اتعكس السداد — الباقي على العميل: ${fmt(r.client_balance)}`, 'success');
    TWD.voidId = null; TWD.submitting = false;
    await twDefReload(cid);
  } catch (e) {
    TWD.submitting = false; TWD.err = e.message;
  }
  twDefRender();
}

document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t || !t.closest || !t.closest('#twDefModal')) return;
  const row = t.closest('[data-cid]');
  if (row) { twDefSelect(Number(row.dataset.cid)); return; }
  const wb = t.closest('[data-wid]');
  if (wb) { TWD.walletId = Number(wb.dataset.wid); document.querySelectorAll('#twDefWal button').forEach(b => b.classList.toggle('on', b === wb)); return; }
  if (t.closest('#twDefAll')) { const a = document.getElementById('twDefAmount'); if (a && TWD.sel) { a.value = Number(TWD.sel.max_repayable) || 0; twDefAfter(); } return; }
  const vo = t.closest('[data-vopen]'); if (vo) { TWD.voidId = Number(vo.dataset.vopen); twDefRender(); return; }
  if (t.closest('[data-vcancel]')) { TWD.voidId = null; twDefRender(); return; }
  const vc = t.closest('[data-vconfirm]'); if (vc) twDefVoid(Number(vc.dataset.vconfirm));
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (!t || !t.closest || !t.closest('#twDefModal')) return;
  if (t.id === 'twDefSearch') { TWD.q = t.value; const l = document.getElementById('twDefList'); if (l) l.innerHTML = twDefRowsHtml(); }
  else if (t.id === 'twDefAmount') twDefAfter();
});
// عدّاد الدين الآجل على الزرار
window.addEventListener('load', () => { twDefRefreshBadge(); });

