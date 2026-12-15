// safe.js - إدارة الخزينة المطورة v2.1
// متكامل مع نظام تقفيلات الشفت

const SAFE_TRANSFER_TYPE_NAMES = {
  vodafone_cash: 'فودافون كاش',
  etisalat_cash: 'اتصالات كاش',
  orange_cash: 'اورنج كاش',
  we_pay: 'وي باي',
  instapay: 'انستاباي',
  other: 'أخرى'
};
const SAFE_TRANSFER_TYPE_COLORS = {
  vodafone_cash: '#ef4444', etisalat_cash: '#22c55e', orange_cash: '#f97316',
  we_pay: '#8b5cf6', instapay: '#3b82f6', other: '#64748b'
};

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
const escapeHtml = window.escapeHtml;

// ✅ المستخدم الحالي قد لا يكون على window في سياق الـ iframe — نقرأه من localStorage
// (login بيخزّنه في localStorage.currentUser). يُستخدم لتحديد صلاحية الأدمن.
function getCurrentUser() {
  if (window.currentUser && window.currentUser.role) return window.currentUser;
  try { return JSON.parse(localStorage.getItem('currentUser') || localStorage.getItem('user') || '{}') || {}; }
  catch (_) { return {}; }
}
function isAdminUser() { return getCurrentUser().role === 'admin'; }

let transactions = [];
// ✅ [المرحلة 3] حالة pagination لجدول معاملات المودال (منفصلة عن إحصائيات الصفحة)
let modalTxnRows = [];
let modalTxnPage = 1;
let modalTxnHasNext = false;
let modalTxnLoading = false;
const MODAL_TXN_PAGE_SIZE = 50;
let shiftClosings = [];
let repairClosings = [];
let flowChart = null;
let expensesChart = null;
let walletBalances = { cash: 0, mobile_wallet: 0, bank: 0 };
let paymentWallets = []; // ✅ المحافظ الفعلية من قاعدة البيانات
let individualWalletBalances = []; // ✅ أرصدة المحافظ الفردية من safe-balance API

// Wallet Configuration
const WALLET_CONFIG = {
  cash: { name: 'كاش سائل', icon: '💵', color: 'var(--success)' },
  mobile_wallet: { name: 'محفظة إلكترونية', icon: '📱', color: 'var(--purple)' },
  bank: { name: 'حساب بنكي', icon: '🏦', color: 'var(--accent)' }
};

// ═══════════════════════════════════════════════════════════════════
// 🏷️ قاموس اللابلات الواحد للخزينة
// ═══════════════════════════════════════════════════════════════════
// كان في خمس قواميس متفرقة بتوصف نفس الحاجة بألفاظ مختلفة — أوضحها
// `supplier_payment` اللي كان بيطلع «سداد مورد» في سجل المعاملات
// و«سداد موردين» في التقرير الشامل و«دفع لمورد» في سجل المحفظة.
// نفس المستخدم، نفس العملية، تلات أسماء.
//
// النطاقان مختلفان فعلاً ولازم يفضلوا مفصولين:
//  • `type`     = عمود safe_transactions.type — ستة قيم بالظبط.
//  • `sub_type` = تفصيل العملية (اللي بيتكتب من db.js) — نطاق أوسع
//    بكتير، وهو اللي `supplier_payment` بينتمي ليه فعلاً (مش للـtype).
//
// قاعدة الصياغة: اللابل بيوصف **عملية واحدة** فبيتكتب مفرد
// (بيع/شراء/مصروف)، مش زي كروت التجميع اللي بتتكلم بالجمع.
const SAFE_TYPE_LABELS = {
  deposit:    'إيداع',
  withdrawal: 'سحب',
  sale:       'بيع',
  purchase:   'شراء',
  expense:    'مصروف',
  transfer:   'تحويل'
};

const SAFE_SUBTYPE_LABELS = {
  // داخل
  capital:                'رأس مال',
  revenue:                'إيرادات/أرباح',
  debt_collection:        'تحصيل ديون',
  client_receipt:         'قبض من عميل',
  supplier_receipt:       'قبض من مورد',
  loan_received:          'قرض مستلم',
  partner_investment:     'استثمار شريك',
  shift_closing:          'تقفيل شفت',
  transfer_float_return:  'ترحيل من محفظة تحويلات',
  // خارج
  owner_withdrawal:       'سحب شخصي',
  operating_expense:      'مصروفات تشغيلية',
  salary:                 'رواتب',
  advance:                'سلف',
  supplier_payment:       'سداد مورد',
  supplier_disbursement:  'صرف لمورد',
  client_payout:          'دفع للعميل',
  client_disbursement:    'صرف لعميل',
  loan_payment:           'سداد قرض',
  asset_purchase:         'شراء أصل ثابت',
  to_cash_drawer:         'تحويل لدرج الكاش',
  transfer_float_funding: 'تمويل محفظة تحويلات',
  // الاتجاهين
  internal_transfer:      'تحويل داخلي'
};

// المدخل الوحيد للابل `type`
function safeTypeLabel(type) {
  return SAFE_TYPE_LABELS[type] || type || '';
}

// المدخل الوحيد للابل `sub_type` — بيقبل كمان القيم العربية اللي بعض
// المسارات القديمة بتخزّنها في نفس العمود (بترجع زي ما هي)
function safeSubTypeLabel(sub) {
  return SAFE_SUBTYPE_LABELS[sub] || safeCategoryLabel(sub);
}

// عمود `category` بيتخزّن نصًا عربيًا جاهزًا من السيرفر (`سداد موردين`،
// `تحصيل ديون`…) والشاشة بتعرضه زي ما هو — فده كان **المصدر الخامس**
// للتضارب: صف واحد يقول «سداد موردين» وسطر تاني في نفس الشاشة يقول
// «سداد مورد». مابنغيّرش الداتا المتخزّنة (ده هيخلط تاريخ قديم بجديد
// وهو migration مش تنضيف) — بنوحّد **وقت العرض** بس.
const SAFE_CATEGORY_ALIASES = {
  'سداد موردين': 'سداد مورد',
  'دفع لمورد':   'سداد مورد',
  // فئات آلية بيكتبها السيرفر بالإنجليزي — كانت بتظهر خام في القايمة
  'repair_day_close': 'تقفيل يومية الصيانة'
};
function safeCategoryLabel(cat) {
  const c = String(cat || '').trim();
  return SAFE_CATEGORY_ALIASES[c] || c;
}

// ═══════════════════════════════════════════════════════════════════
// 🧾 «مصروف» — تعريف واحد (Phase 2)
// ═══════════════════════════════════════════════════════════════════
// كان في **تعريفان متناقضان** في نفس الملف:
//   • `isExpenseExcluded` — blacklist: أي سحب مش مذكور في القايمة =
//     مصروف. فسداد المورد (تخفيض التزام، مش مصروف) كان بيتحسب مصروف
//     تشغيلي ويضخّم كارت «مصروفات اليوم» والرسمتين.
//   • `isRealExpense` — whitelist: بس التقرير الشامل هو اللي بيستخدمها.
// النتيجة كانت الرقم اللي الخطة رصدته: أربع معادلات لـ«مصروفات» في
// نفس الشاشة.
//
// دلوقتي whitelist واحدة، **ومصدرها السيرفر**: `/safe-balance` بيرجّع
// `expense_keys` من `db/stats.js`، فالكلاينت مايقدرش ينحرف عن دلالة
// التقارير حتى لو حد عدّل قايمة من غير التانية. القايمة تحت fallback بس
// لو الرد القديم من غير الحقل (سيرفر أقدم).
var SAFE_EXPENSE_KEYS = [
  'operating_expense', 'owner_withdrawal', 'salary', 'advance',
  'مصروفات تشغيلية', 'سحب شخصي', 'مسحوبات المالك', 'رواتب', 'سلف',
  'أكل ومشروبات', 'مواصلات', 'مصروف يومي', 'كهرباء', 'كهرباء ومياه',
  'مياه', 'غاز', 'إنترنت', 'إيجار', 'صيانة', 'تسويق', 'ضرائب', 'نقل',
  'أدوات مكتبية', 'مستلزمات', 'أخرى'
];

/** المسند الوحيد: «الحركة دي مصروف؟» — نفس شرط `safeExpenseWhere` بالحرف */
function isRealExpense(t) {
  if (!t || (t.type !== 'expense' && t.type !== 'withdrawal')) return false;
  const key = String(t.sub_type || t.category || '').trim();
  return SAFE_EXPENSE_KEYS.indexOf(key) !== -1;
}

// ═══════════════════════════════════════
// 💳 PAYMENT WALLETS MANAGEMENT
// ═══════════════════════════════════════
async function loadPaymentWallets() {
  try {
    // ✅ مزامنة المحافظ للحسابات البنكية أولاً (إنشاء محافظ للحسابات التي ليس لها محافظ)
    try {
      await fetch('elos-db://bank-accounts/sync-wallets', { method: 'POST' });
    } catch (syncErr) {
      Logger.warn('Bank accounts sync error (non-critical):', syncErr);
    }

    const res = await fetch('elos-db://payment-wallets?active_only=true');
    if (!res.ok) throw new Error(await res.text());
    paymentWallets = await res.json();
    return paymentWallets;
  } catch (error) {
    Logger.error('Failed to load payment wallets:', error);
    return [];
  }
}

// 💳 إعادة تحميل المحافظ + كروت الأرصدة + أي قائمة محافظ مفتوحة
async function refreshSafeWallets() {
  try {
    paymentWallets = [];
    await loadPaymentWallets();
    if (typeof loadBalance === 'function') await loadBalance();

    // ⚠️ اللوب ده كان صامت بالكامل: الـIDs التلاتة (`depositWalletType`…)
    // **مش موجودة في safe.html** — الأسماء الحقيقية `depositWallet` /
    // `depositWalletSelectGroup`. والحارس `if (getElementById(t) && …)`
    // كان بيبلع الغلط، فولا قايمة محفظة واحدة كانت بتتحدّث بعد الإشعار.
    // بنستخدم دوال الصفحة نفسها بدل تكرار الـIDs — لو اتغيرت الأسماء
    // تاني، ده بيتغير في مكان واحد.
    const refreshers = [
      typeof updateDepositWalletsList === 'function' ? updateDepositWalletsList : null,
      typeof updateWithdrawWalletsList === 'function' ? updateWithdrawWalletsList : null,
      typeof updateTransferFromWalletsList === 'function' ? updateTransferFromWalletsList : null,
      typeof updateTransferToWalletsList === 'function' ? updateTransferToWalletsList : null
    ].filter(Boolean);
    for (const fn of refreshers) {
      try { await fn(); } catch (_) {}
    }

    // 🔢 والأهم: الأرقام نفسها. الإشعار كان بيحدّث المحافظ بس وبيسيب
    // الكروت والرسمتين وسجل المعاملات على قيم قبل العملية — فالشاشة
    // الواحدة بتتناقض مع نفسها بعد أي حركة فلوس من صفحة تانية.
    if (typeof loadTransactions === 'function') await loadTransactions();
    if (typeof loadTransfersPosition === 'function') await loadTransfersPosition();
    if (typeof calculateStats === 'function') calculateStats();
    if (typeof initCharts === 'function') initCharts();
    if (typeof loadCashInShop === 'function') await loadCashInShop();
    if (typeof updateSafeTabBadges === 'function') updateSafeTabBadges();
  } catch (e) { Logger.error('[SAFE] refreshSafeWallets failed:', e); }
}
window.refreshSafeWallets = refreshSafeWallets;

// Update wallets list when deposit wallet type changes
// ✅ [المرحلة 6] دالة موحّدة لتعبئة قائمة المحافظ حسب النوع (بدل 4 دوال متكررة)
async function populateWalletSelect(typeSelectId, groupId, selectId, onDone) {
  const walletTypeSelect = document.getElementById(typeSelectId);
  const walletSelectGroup = document.getElementById(groupId);
  const walletSelect = document.getElementById(selectId);

  if (!walletTypeSelect || !walletSelectGroup || !walletSelect) return;

  const walletType = walletTypeSelect.value;

  // تحميل المحافظ لو لسه ماتحمّلتش
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }

  const filteredWallets = paymentWallets.filter(w => w.type === walletType);

  if (filteredWallets.length === 0) {
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    return;
  }

  // القيمة بتتملى دايمًا، بس الحقل مايبانش غير لو فيه اختيار فعلي —
  // نوع فيه محفظة واحدة كان بيعرض سيلكتين ورا بعض بنفس الكلام
  // («كاش سائل» ثم «كاش سائل - افتراضي») والمستخدم يسأل: بختار مرتين ليه؟
  walletSelect.innerHTML = filteredWallets.map(w => {
    const isDefault = w.is_default ? ' (افتراضي)' : '';
    return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${escapeHtml(w.name) + isDefault}</option>`;
  }).join('');
  if (!walletSelect.value && filteredWallets.length) walletSelect.value = filteredWallets[0].id;
  walletSelectGroup.style.display = filteredWallets.length > 1 ? 'block' : 'none';

  if (typeof onDone === 'function') onDone();
}

async function updateDepositWalletsList() {
  return populateWalletSelect('depositWallet', 'depositWalletSelectGroup', 'depositWalletSelect');
}

async function updateWithdrawWalletsList() {
  return populateWalletSelect('withdrawWallet', 'withdrawWalletSelectGroup', 'withdrawWalletSelect');
}

async function updateTransferFromWalletsList() {
  return populateWalletSelect('transferFrom', 'transferFromWalletSelectGroup', 'transferFromWalletId', onTransferFromChange);
}

async function updateTransferToWalletsList() {
  return populateWalletSelect('transferTo', 'transferToWalletSelectGroup', 'transferToWalletId', onTransferToChange);
}

// Make functions available globally
window.updateDepositWalletsList = updateDepositWalletsList;
window.updateWithdrawWalletsList = updateWithdrawWalletsList;
window.updateTransferFromWalletsList = updateTransferFromWalletsList;
window.updateTransferToWalletsList = updateTransferToWalletsList;

// ═══════════════════════════════════════
// 🚀 Initialize
// ═══════════════════════════════════════
(async function init() {
  Logger.log('💰 Safe Management v2.1 - Initializing...');

  initModalCloseHandlers();

  // Load payment wallets
  await loadPaymentWallets();

  await loadBalance();
  await loadTransactions();
  await loadShiftClosings();
  await loadRepairClosings();
  await loadSafeMonthClosings();
  await loadTransfersPosition();
  await loadCashInShop();

  initCharts();
  calculateStats();
  updateSafeTabBadges();
  restoreSafeTab();   // بيرجّع آخر تبويب كان مفتوح (sessionStorage)

  // ✅ تحديث البيانات عند العودة للصفحة
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      Logger.log('[SAFE] Page became visible - refreshing data...');
      paymentWallets = []; // مسح cache المحافظ
      await loadPaymentWallets();
      await loadBalance();
      await loadTransactions();
      await loadRepairClosings();
      await loadTransfersPosition();
    }
  });

  // ✅ تحديث البيانات عند focus على النافذة
  window.addEventListener('focus', async () => {
    Logger.log('[SAFE] Window focused - refreshing data...');
    paymentWallets = []; // مسح cache المحافظ
    await loadPaymentWallets();
    await loadBalance();
  });

  // 💳 محفظة/بنك اتضاف أو اتعدّل من صفحة تانية (الإعدادات) → إعادة تحميل فوري.
  //    visibilitychange مابيشتغلش لما الـ SPA بيخفي/يظهر الـ iframe، فبنعتمد على
  //    حدث الـ storage (بيوصل لكل الفريمات) + إشعار إعادة إظهار الصفحة.
  window.addEventListener('storage', async (e) => {
    if (e.key !== 'wallets_updated') return;
    Logger.log('[SAFE] 💳 Wallets changed elsewhere — reloading...');
    await refreshSafeWallets();
  });
  window.addEventListener('message', (e) => {
    if (!e.data || e.data.type !== 'elos:page-reshow') return;
    refreshSafeWallets();
  });

  Logger.log('✅ Safe Management Ready!');
})();

// ═══════════════════════════════════════
// 💱 مركز التحويلات المستقل (read-only) — أصول المحافظ + ربح العمولة اليوم
// معزول مالياً عن الخزينة؛ العرض هنا للرؤية فقط (مفيش تحريك أرصدة)
// ═══════════════════════════════════════
let transfersWallets = []; // محافظ التحويلات (للكنس)
async function loadTransfersPosition() {
  const card = document.getElementById('transfersPositionCard');
  if (!card) return;
  try {
    const res = await fetch('elos-db://transfer-wallets');
    if (!res.ok) return; // القسم قد يكون غير مُهيّأ (قبل Migration 83) — نسيب الكارت مخفي
    const data = await res.json();
    const wallets = data.wallets || [];
    transfersWallets = wallets;

    document.getElementById('twPosTotalBalance').textContent = fmt(data.total_balance);
    document.getElementById('twPosCommToday').textContent = fmt(data.commission_today);
    document.getElementById('twPosAmountToday').textContent = fmt(data.amount_today);
    document.getElementById('twPosCountToday').textContent = data.count_today || 0;

    const grid = document.getElementById('transfersWalletsGrid');
    if (grid) {
      grid.innerHTML = wallets.length ? wallets.map(w => {
        const neg = Number(w.balance) < 0;
        return `<div style="background:var(--bg-card,rgba(255,255,255,0.03));border:1px solid var(--border);border-radius:10px;padding:12px 14px;">
          <div style="font-size:13px;color:var(--text-secondary);margin-bottom:4px;">${escapeHtml(w.name)}</div>
          <div style="font-size:18px;font-weight:800;${neg ? 'color:var(--danger);' : ''}">${fmtMoney(w.balance, { abbrev: false })}</div>
        </div>`;
      }).join('') : '<div style="grid-column:1/-1;text-align:center;color:var(--text-secondary);padding:16px;">لا توجد محافظ تحويلات</div>';
    }

    // زر الكنس يظهر فقط لو في محفظة كاش تحويلات برصيد موجب
    const sweepBtn = document.getElementById('twSweepBtn');
    if (sweepBtn) {
      const hasSweepable = wallets.some(w => w.type === 'cash' && Number(w.balance) > 0);
      sweepBtn.style.display = hasSweepable ? '' : 'none';
    }
    card.style.display = '';
  } catch (e) {
    Logger.warn('[SAFE] transfers position load failed:', e.message);
  }
}

// ── تقفيل التحويلات: ترحيل فايض كاش التحويلات للخزنة (Phase E، يستخدم Phase D backend) ──
function openTransfersSweepModal() {
  const cashWallets = (transfersWallets || []).filter(w => w.type === 'cash');
  if (!cashWallets.length) { showToast('لا توجد محفظة كاش تحويلات', 'warning'); return; }
  const sel = document.getElementById('twSweepWallet');
  sel.innerHTML = cashWallets.map(w => `<option value="${w.id}" data-balance="${Number(w.balance) || 0}">${escapeHtml(w.name)} (${fmtMoney(w.balance, { abbrev: false })})</option>`).join('');
  onSweepWalletChange();
  document.getElementById('transfersSweepModal').classList.add('show');
}
function closeTransfersSweepModal() {
  document.getElementById('transfersSweepModal').classList.remove('show');
}
function onSweepWalletChange() {
  const sel = document.getElementById('twSweepWallet');
  const opt = sel.options[sel.selectedIndex];
  const bal = opt ? Number(opt.getAttribute('data-balance')) || 0 : 0;
  document.getElementById('twSweepAmount').value = bal > 0 ? bal : '';
}
let twSweeping = false;
async function submitTransfersSweep() {
  if (twSweeping) return;
  const sel = document.getElementById('twSweepWallet');
  const walletId = Number(sel.value || 0);
  const amount = Number(document.getElementById('twSweepAmount').value || 0);
  const opt = sel.options[sel.selectedIndex];
  const bal = opt ? Number(opt.getAttribute('data-balance')) || 0 : 0;
  if (!walletId) { showToast('اختر محفظة', 'warning'); return; }
  if (!amount || amount <= 0) { showToast('أدخل مبلغ صحيح', 'warning'); return; }
  if (amount > bal) { showToast('المبلغ أكبر من رصيد المحفظة', 'warning'); return; }
  const user = window.currentUser || {};
  const btn = document.getElementById('twSweepConfirm');
  twSweeping = true; if (btn) btn.disabled = true;
  try {
    const res = await fetch('elos-db://transfer-wallet-adjust', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ wallet_id: walletId, kind: 'out', dest: 'safe', amount, user_id: user.id || user.userId || null, username: user.username || null })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'فشل الترحيل');
    showToast('تم ترحيل ' + fmtMoney(amount, { abbrev: false }) + 'للخزنة', 'success');
    closeTransfersSweepModal();
    await loadTransfersPosition();
    await loadBalance();
    notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية
  } catch (e) { showToast(e.message || 'فشل الترحيل', 'error'); }
  finally { twSweeping = false; if (btn) btn.disabled = false; }
}

// ═══════════════════════════════════════
// 💰 Load Balance
// ═══════════════════════════════════════
async function loadBalance() {
  try {
    const res = await fetch('elos-db://safe-balance');
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();

    // لقطة اليوم من السيرفر — بتغذّي calculateStats بدل الحساب في الكلاينت
    safeTodayStats = data.today || null;
    // الرصيد كرقم — التقارير كانت بتقرا **نص** كارت الرصيد وتلزق عليه
    // الرمز، فلو الكارت اتعرض مختصرًا التقرير بياخد المختصر.
    safeCurrentBalance = Number(data.balance) || 0;

    // 🔺 الهرم بيتحدّث مع كل تحميل رصيد. حطّه هنا مش في كل عملية على حدة:
    //    فيه 11 مسار بيحرّك فلوس، ونسيان واحد فيهم معناه إن الرقم الرئيسي
    //    في الصفحة يفضل قديم بعد العملية — وده بالظبط مرض «الأرقام على
    //    نفس الشاشة بتختلف مع بعضها».
    if (typeof loadCashInShop === 'function') { loadCashInShop(); }
    // ودلالة «مصروف» نفسها من السيرفر — قفل ضد الانحراف
    if (Array.isArray(data.expense_keys) && data.expense_keys.length) {
      SAFE_EXPENSE_KEYS = data.expense_keys;
    }

    const balance = Number(data.balance || 0);

    // ✅ تحديث عرض المحافظ - دعم النظام الجديد (wallets array) والقديم (grouped by type)
    if (data.wallets) {
      // النظام الجديد: wallets as array - عرض كل محفظة بشكل منفصل
      if (Array.isArray(data.wallets) && data.wallets.length > 0) {
        Logger.log('[SAFE] Loading balances for', data.wallets.length, 'wallets');
        Logger.log('[SAFE] Wallet balances:', data.wallets.map(w => ({ id: w.id, name: w.name, balance: w.balance })));
        // حفظ أرصدة المحافظ الفردية
        individualWalletBalances = data.wallets;
        // عرض جميع المحافظ الفعلية
        renderWalletsCards(data.wallets);
        
        // حساب الأرصدة المجمعة للتوافق العكسي
        const walletsByType = { cash: 0, mobile_wallet: 0, bank: 0 };
        data.wallets.forEach(w => {
          if (walletsByType.hasOwnProperty(w.type)) {
            walletsByType[w.type] += Number(w.balance || 0);
          }
        });
        walletBalances.cash = walletsByType.cash;
        walletBalances.mobile_wallet = walletsByType.mobile_wallet;
        walletBalances.bank = walletsByType.bank;
      } 
      // النظام القديم: wallets grouped by type - للتوافق العكسي
      else if (data.wallets.cash || data.wallets.mobile_wallet || data.wallets.bank) {
        walletBalances.cash = Number(data.wallets.cash?.balance || 0);
        walletBalances.mobile_wallet = Number(data.wallets.mobile_wallet?.balance || 0);
        walletBalances.bank = Number(data.wallets.bank?.balance || 0);

        // عرض المحافظ الثلاثة القديمة (للتوافق العكسي)
        const legacyWallets = [
          { id: 'cash', name: 'كاش سائل', type: 'cash', balance: walletBalances.cash, is_default: true },
          { id: 'mobile_wallet', name: 'محفظة إلكترونية', type: 'mobile_wallet', balance: walletBalances.mobile_wallet, is_default: false },
          { id: 'bank', name: 'حساب بنكي', type: 'bank', balance: walletBalances.bank, is_default: false }
        ];
        renderWalletsCards(legacyWallets);
      }
    }

    // Update main balance display
    var totalBalanceEl = document.getElementById('totalBalance');
    if (totalBalanceEl) {
      totalBalanceEl.textContent = balance.toLocaleString('en-US', {
        minimumFractionDigits: elosDp(),
        maximumFractionDigits: elosDp()
      });
    }

    // Update header balance
    const headerBalanceEl = document.getElementById('headerBalance');
    if (headerBalanceEl) {
      if (balance >= 1000000) {
        headerBalanceEl.textContent = (balance / 1000000).toFixed(1) + 'M';
      } else if (balance >= 1000) {
        headerBalanceEl.textContent = (balance / 1000).toFixed(0) + 'k';
      } else {
        headerBalanceEl.textContent = balance.toFixed(0);
      }
    }

  } catch (error) {
    Logger.error('Error loading balance:', error);
    showToast('خطأ في تحميل الرصيد', 'error');
  }
}

// ✅ متغير لتخزين الفلتر الحالي
let currentWalletFilter = 'all';
let allWallets = [];

// ═══════════════════════════════════════════════════════════════
// Drag & Drop لبطاقات المحافظ في الخزينة الرئيسية
// ═══════════════════════════════════════════════════════════════

function getSafeWalletCardOrder() {
  try {
    const saved = localStorage.getItem('safeWalletCardOrder');
    return saved ? JSON.parse(saved) : null;
  } catch (e) {
    return null;
  }
}

function saveSafeWalletCardOrder(orderArray) {
  try {
    localStorage.setItem('safeWalletCardOrder', JSON.stringify(orderArray));
  } catch (e) {
    console.error('[SAFE-DND] Failed to save wallet order:', e);
  }
}

// الترتيب الافتراضي لأنواع المحافظ: كاش ← محفظة إلكترونية ← بنك
const DEFAULT_WALLET_TYPE_ORDER = { cash: 0, mobile_wallet: 1, bank: 2 };

function sortSafeWalletsByOrder(wallets, savedOrder) {
  // لو مفيش ترتيب محفوظ من المستخدم، نرتب حسب النوع الافتراضي
  if (!savedOrder || savedOrder.length === 0) {
    return [...wallets].sort((a, b) => {
      const orderA = DEFAULT_WALLET_TYPE_ORDER[a.type] !== undefined ? DEFAULT_WALLET_TYPE_ORDER[a.type] : 99;
      const orderB = DEFAULT_WALLET_TYPE_ORDER[b.type] !== undefined ? DEFAULT_WALLET_TYPE_ORDER[b.type] : 99;
      if (orderA !== orderB) return orderA - orderB;
      // لو نفس النوع، الافتراضي أولاً ثم حسب الاسم
      if (a.is_default && !b.is_default) return -1;
      if (!a.is_default && b.is_default) return 1;
      return (a.name || '').localeCompare(b.name || '', 'ar');
    });
  }

  const orderMap = {};
  savedOrder.forEach((id, index) => { orderMap[id] = index; });

  const sorted = [];
  const unsorted = [];

  wallets.forEach(w => {
    if (orderMap[w.id] !== undefined) {
      sorted.push(w);
    } else {
      unsorted.push(w);
    }
  });

  sorted.sort((a, b) => orderMap[a.id] - orderMap[b.id]);

  // المحافظ الجديدة اللي مش في الترتيب المحفوظ نرتبها حسب النوع الافتراضي
  unsorted.sort((a, b) => {
    const orderA = DEFAULT_WALLET_TYPE_ORDER[a.type] !== undefined ? DEFAULT_WALLET_TYPE_ORDER[a.type] : 99;
    const orderB = DEFAULT_WALLET_TYPE_ORDER[b.type] !== undefined ? DEFAULT_WALLET_TYPE_ORDER[b.type] : 99;
    return orderA - orderB;
  });

  return [...sorted, ...unsorted];
}

let _draggedSafeWalletCard = null;

function initSafeWalletDragDrop() {
  const container = document.getElementById('walletsGrid');
  if (!container) return;

  const cards = container.querySelectorAll('.wallet-card[draggable="true"]');

  cards.forEach(card => {
    card.addEventListener('dragstart', (e) => {
      _draggedSafeWalletCard = card;
      card.classList.add('dragging');
      container.classList.add('drag-active');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.dataset.walletId);
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      container.classList.remove('drag-active');
      container.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
      _draggedSafeWalletCard = null;
    });

    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (_draggedSafeWalletCard && card !== _draggedSafeWalletCard) {
        card.classList.add('drag-over');
      }
    });

    card.addEventListener('dragleave', () => {
      card.classList.remove('drag-over');
    });

    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');

      if (!_draggedSafeWalletCard || card === _draggedSafeWalletCard) return;

      const allCards = [...container.querySelectorAll('.wallet-card')];
      const draggedIndex = allCards.indexOf(_draggedSafeWalletCard);
      const targetIndex = allCards.indexOf(card);

      if (draggedIndex < targetIndex) {
        card.after(_draggedSafeWalletCard);
      } else {
        card.before(_draggedSafeWalletCard);
      }

      // حفظ الترتيب الجديد
      const newOrder = [...container.querySelectorAll('.wallet-card')].map(c => Number(c.dataset.walletId));
      saveSafeWalletCardOrder(newOrder);
    });
  });
}

// ═══════════════════════════════════════════════════════════════

function safeWalletIndividualCard(wallet, currency) {
  const balance = Number(wallet.balance || 0);
  const typeLabel = (WALLET_CONFIG[wallet.type] && WALLET_CONFIG[wallet.type].name) || wallet.type;
  return `
    <div class="wallet-card" draggable="true" data-wallet-id="${wallet.id}" data-wallet-type="${wallet.type}">
      <div class="wallet-header">
        <span class="wallet-drag-handle" title="اسحب لإعادة الترتيب">⠿</span>
        <div class="wallet-info">
          <div class="wallet-name">${escapeHtml(wallet.name)}${wallet.is_default ? ' (افتراضي)' : ''}</div>
          <div class="wallet-type-label">${typeLabel}</div>
        </div>
      </div>
      <div class="wallet-balance">
        <span class="wallet-amount" data-wallet-balance="${wallet.id}">${fmt(balance)}</span>
        <span class="wallet-currency">${currency}</span>
      </div>
      <div class="wallet-actions">
        <button class="wallet-btn deposit" onclick="openDepositModalById(${wallet.id})"><span>إيداع</span></button>
        <button class="wallet-btn withdraw" onclick="openWithdrawModalById(${wallet.id})"><span>سحب</span></button>
        <button class="wallet-btn transfer" onclick="openTransferModalFromWallet(${wallet.id})"><span>تحويل</span></button>
        <button class="wallet-btn history" onclick="openWalletHistoryById(${wallet.id})"><span>كشف</span></button>
      </div>
    </div>`;
}

function safeWalletGroupCard(type, wallets, currency) {
  const config = type === 'mobile_wallet'
    ? { title: 'المحافظ الإلكترونية', icon: '📱' }
    : { title: 'الحسابات البنكية', icon: '🏦' };
  const total = wallets.reduce((sum, wallet) => sum + Number(wallet.balance || 0), 0);
  return `
    <div class="wallet-card wallet-group-card" data-wallet-type="${type}" role="button" tabindex="0"
         onclick="openSafeWalletGroup('${type}')"
         onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openSafeWalletGroup('${type}')}">
      <div class="wallet-header">
        <div class="wallet-icon" style="width:38px;height:38px;display:grid;place-items:center;font-size:22px;">${config.icon}</div>
        <div class="wallet-info">
          <div class="wallet-name">${config.title}</div>
          <div class="wallet-type-label">${wallets.length} ${type === 'bank' ? 'حساب' : 'محفظة'} — اضغط لعرض التفاصيل</div>
        </div>
      </div>
      <div class="wallet-balance">
        <span class="wallet-amount">${fmt(total)}</span>
        <span class="wallet-currency">${currency}</span>
      </div>
      <div class="wallet-actions">
        <button class="wallet-btn history" style="grid-column:1/-1;" onclick="event.stopPropagation();openSafeWalletGroup('${type}')">
          <span>عرض ${wallets.length} ${type === 'bank' ? 'حسابات' : 'محافظ'}</span>
        </button>
      </div>
    </div>`;
}

function closeSafeWalletGroup() {
  const modal = document.getElementById('safeWalletGroupModal');
  if (modal) modal.remove();
}

function openSafeWalletGroup(type) {
  closeSafeWalletGroup();
  const wallets = (allWallets || []).filter(wallet => wallet.type === type);
  const title = type === 'bank' ? 'الحسابات البنكية' : 'المحافظ الإلكترونية';
  const icon = type === 'bank' ? '🏦' : '📱';
  const currency = (JSON.parse(localStorage.getItem('appSettings') || '{}')).currency || 'ج.م';
  const total = wallets.reduce((sum, wallet) => sum + Number(wallet.balance || 0), 0);
  const modal = document.createElement('div');
  modal.id = 'safeWalletGroupModal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.58);display:flex;align-items:center;justify-content:center;padding:18px;';
  modal.onclick = (event) => { if (event.target === modal) closeSafeWalletGroup(); };
  modal.innerHTML = `
    <div style="width:min(760px,96vw);max-height:86vh;overflow:hidden;display:flex;flex-direction:column;background:var(--bg-secondary);border:1px solid var(--border);border-radius:16px;box-shadow:0 18px 55px rgba(0,0,0,.35);">
      <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 18px;border-bottom:1px solid var(--border);">
        <div><div style="font-size:18px;font-weight:800;">${icon} ${title}</div><div style="font-size:12px;color:var(--text-secondary);margin-top:4px;">${wallets.length} عناصر — الإجمالي ${fmt(total)} ${currency}</div></div>
        <button onclick="closeSafeWalletGroup()" style="border:0;background:none;color:var(--text-secondary);font-size:26px;cursor:pointer;">×</button>
      </div>
      <div style="padding:14px;overflow:auto;display:grid;gap:10px;">
        ${wallets.map(wallet => `
          <div style="border:1px solid var(--border);background:var(--bg-tertiary);border-radius:12px;padding:13px 14px;display:grid;grid-template-columns:minmax(160px,1fr) auto;gap:12px;align-items:center;">
            <div><div style="font-weight:800;">${escapeHtml(wallet.name)}${wallet.is_default ? ' <small style="color:var(--success);">(افتراضي)</small>' : ''}</div><div style="font-size:19px;font-weight:900;margin-top:5px;">${fmt(wallet.balance)} <small style="font-size:12px;color:var(--text-secondary);">${currency}</small></div></div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:end;">
              <button class="wallet-btn deposit" onclick="closeSafeWalletGroup();openDepositModalById(${wallet.id})">إيداع</button>
              <button class="wallet-btn withdraw" onclick="closeSafeWalletGroup();openWithdrawModalById(${wallet.id})">سحب</button>
              <button class="wallet-btn transfer" onclick="closeSafeWalletGroup();openTransferModalFromWallet(${wallet.id})">تحويل</button>
              <button class="wallet-btn history" onclick="closeSafeWalletGroup();openWalletHistoryById(${wallet.id})">كشف</button>
            </div>
          </div>`).join('') || '<div style="padding:25px;text-align:center;color:var(--text-secondary);">لا توجد عناصر</div>'}
      </div>
    </div>`;
  document.body.appendChild(modal);
}

window.openSafeWalletGroup = openSafeWalletGroup;
window.closeSafeWalletGroup = closeSafeWalletGroup;

// ✅ عرض الكاش منفردًا، وتجميع المحافظ الإلكترونية والبنوك في بطاقتين
function renderWalletsCards(wallets) {
  const container = document.getElementById('walletsGrid');
  if (!container) return;

  // حفظ جميع المحافظ
  allWallets = wallets || [];

  // ✅ ترتيب المحافظ حسب الترتيب المحفوظ (drag & drop)
  const savedOrder = getSafeWalletCardOrder();
  allWallets = sortSafeWalletsByOrder(allWallets, savedOrder);

  // تطبيق الفلتر
  let filteredWallets = allWallets;
  if (currentWalletFilter !== 'all') {
    filteredWallets = allWallets.filter(w => w.type === currentWalletFilter);
  }

  // تحديث عدادات التابات
  updateWalletTabCounts();

  // تحديث ملخص الأرصدة
  updateWalletsSummary();

  if (!filteredWallets || filteredWallets.length === 0) {
    container.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: var(--text-secondary);">
        <div style="font-size: 24px; margin-bottom: 10px;">—</div>
        <div>لا توجد محافظ ${currentWalletFilter !== 'all' ? 'من هذا النوع' : 'متاحة'}</div>
        <div style="margin-top: 10px; font-size: 12px;">يمكنك إضافة محافظ من زر "إدارة المحافظ"</div>
      </div>
    `;
    return;
  }

  // إضافة كلاس compact إذا كان عدد المحافظ كبير
  if (filteredWallets.length > 8) {
    container.classList.add('compact');
  } else {
    container.classList.remove('compact');
  }

  // أسماء أنواع المحافظ من WALLET_CONFIG (المصدر الواحد) بدل نسخة محلية
  const currency = (JSON.parse(localStorage.getItem('appSettings') || '{}')).currency || 'ج.م';

  let html = '';
  const cashWallets = filteredWallets.filter(wallet => wallet.type === 'cash');
  cashWallets.forEach(wallet => { html += safeWalletIndividualCard(wallet, currency); });
  ['mobile_wallet', 'bank'].forEach(type => {
    const group = filteredWallets.filter(wallet => wallet.type === type);
    if (group.length) html += safeWalletGroupCard(type, group, currency);
  });

  container.innerHTML = html;

  // ✅ تفعيل Drag & Drop
  initSafeWalletDragDrop();
}

// تحديث عدادات التابات
function updateWalletTabCounts() {
  const tabs = document.querySelectorAll('#walletsTabs .wallet-tab');
  const counts = {
    all: allWallets.length,
    cash: allWallets.filter(w => w.type === 'cash').length,
    mobile_wallet: allWallets.filter(w => w.type === 'mobile_wallet').length,
    bank: allWallets.filter(w => w.type === 'bank').length
  };

  tabs.forEach(tab => {
    const filter = tab.dataset.filter;
    const count = counts[filter] || 0;
    // يمكن إضافة العدد للتاب إذا أردت
  });
}

// تحديث ملخص الأرصدة
function updateWalletsSummary() {
  let totalCash = 0, totalMobile = 0, totalBank = 0;

  allWallets.forEach(w => {
    const balance = Number(w.balance || 0);
    if (w.type === 'cash') totalCash += balance;
    else if (w.type === 'mobile_wallet') totalMobile += balance;
    else if (w.type === 'bank') totalBank += balance;
  });

  const total = totalCash + totalMobile + totalBank;

  const totalEl = document.getElementById('totalBalance');
  const cashEl = document.getElementById('totalCash');
  const mobileEl = document.getElementById('totalMobile');
  const bankEl = document.getElementById('totalBank');

  if (totalEl) totalEl.textContent = fmt(total);
  if (cashEl) cashEl.textContent = fmt(totalCash);
  if (mobileEl) mobileEl.textContent = fmt(totalMobile);
  if (bankEl) bankEl.textContent = fmt(totalBank);
}

// تبديل فلتر المحافظ
function filterWallets(filter) {
  currentWalletFilter = filter;

  // تحديث التابات
  document.querySelectorAll('#walletsTabs .wallet-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.filter === filter);
  });

  // إعادة عرض المحافظ
  renderWalletsCards(allWallets);
}

// إعداد أحداث التابات
document.addEventListener('DOMContentLoaded', function() {
  const tabs = document.querySelectorAll('#walletsTabs .wallet-tab');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => filterWallets(tab.dataset.filter));
  });
});

// ═══════════════════════════════════════
// 📊 Load Transactions
// ═══════════════════════════════════════
// ⚠️ فخ التسريب اللي اتقفل هنا (سبب مباشر لإحساس «الأرقام بتتغير لوحدها»):
// الدالة دي كانت بتقرا `typeFilter`/`dateFromFilter`/`dateToFilter`/
// `searchFilter` — وهم **جوه مودال «سجل المعاملات الكامل»** — وبتحط
// نتيجتهم في `transactions`، اللي بتتغذى منه كروت الصفحة والرسمتين
// و`calculateStats()`. يعني: المستخدم يحط مدى تاريخ جوه المودال، يقفل
// المودال، وأول حركة فلوس جديدة (اللي بتنادي loadTransactions) بتعيد
// حساب كل أرقام الصفحة على **فلتر مخفي** مالوش أي أثر بصري.
// دلوقتي: `loadTransactions` = بيانات الصفحة (بلا فلتر أبدًا)،
// و`loadModalTransactions` = سياق المودال المحلي بترقيمه المستقل.
// القاعدة (قرار 9 في الخطة): فلاتر المودال ممنوع تلمس أرقام الصفحة.
async function loadTransactions() {
  try {
    // 📄 قايمة «آخر المعاملات» على الصفحة محتاجة آخر 20 صف بس — كانت
    //    بتسحب لحد 1,000 صف عشان الكروت والرسوم والتقارير تتحسب منها.
    //    كل دول بقوا من السيرفر (Phase 2 و3)، فالسحب اتقلّص لحجمه الحقيقي.
    //    ده كمان بيقفل سقف الألف: مفيش رقم بيتحسب من المصفوفة دي تاني.
    const res = await fetch('elos-db://safe-transactions?page=1&limit=20');
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();
    transactions = Array.isArray(data) ? data : (data.transactions || []);

    renderRecentTransactions();
    calculateStats();
    initCharts();
    // ✅ [المرحلة 3] جدول المودال بقى له pagination مستقل — نحدّثه لو مفتوح بس
    if (document.getElementById('transactionsModal')?.classList.contains('show')) {
      loadModalTransactions(true);
    }

  } catch (error) {
    Logger.error('Error loading transactions:', error);
    showToast('خطأ في تحميل المعاملات', 'error');
  }
}

// ═══════════════════════════════════════
// 🔐 Load Shift Closings
// ═══════════════════════════════════════
async function loadShiftClosings() {
  try {
    const res = await fetch('elos-db://shift-closings?limit=50');
    if (!res.ok) throw new Error(await res.text());
    
    shiftClosings = await res.json();
    
    renderShiftClosingsList();
    renderShiftClosingsTable();
    
    // Update header count
    const headerShiftsEl = document.getElementById('headerShiftsCount');
    if (headerShiftsEl) {
      headerShiftsEl.textContent = shiftClosings.length;
    }

    // تحديث عدد نقطة البيع في التاب
    const posCountEl = document.getElementById('posClosingsCount');
    if (posCountEl) posCountEl.textContent = shiftClosings.length;
    
  } catch (error) {
    Logger.error('Error loading shift closings:', error);
    // Not critical, just log
  }
}

// ═══════════════════════════════════════
// 📋 Render Recent Transactions
// ═══════════════════════════════════════
function renderRecentTransactions() {
  const container = document.getElementById('recentTransactionsList');
  if (!container) return;
  
  if (!transactions || transactions.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">💰</div>
        <div>لا توجد معاملات حالياً</div>
      </div>
    `;
    return;
  }
  
  const recentTx = transactions.slice(0, 6);
  
  container.innerHTML = recentTx.map(t => {
    const isIncome = ['deposit', 'sale'].includes(t.type);
    const amountClass = isIncome ? 'income' : 'expense';
    const amountSign = isIncome ? '+' : '-';
    const icon = getTransactionIcon(t.type);
    const iconClass = t.type;
    
    // ✅ جلب اسم المحفظة إذا كان wallet_id موجوداً
    let walletName = '';
    if (t.wallet_id && paymentWallets.length > 0) {
      const wallet = paymentWallets.find(w => w.id == t.wallet_id);
      if (wallet) {
        walletName = wallet.name;
      }
    } else if (t.wallet_type && WALLET_CONFIG[t.wallet_type]) {
      // Fallback للتوافق العكسي
      walletName = WALLET_CONFIG[t.wallet_type].name;
    }
    
    // إضافة اسم المحفظة للوصف إذا كان موجوداً
    let description = escapeHtml(t.description || 'لا يوجد وصف');
    if (walletName) {
      description = `<span style="color: var(--text-secondary); font-size: 11px;">💼 ${escapeHtml(walletName)}</span><br>${description}`;
    }
    
    return `
      <div class="transaction-item" onclick="openTransactionsModal()">
        <div class="transaction-icon ${iconClass}">${icon}</div>
        <div class="transaction-info">
          <div class="transaction-category">${escapeHtml(safeCategoryLabel(t.category) || getTypeLabel(t.type))}</div>
          <div class="transaction-desc">${description}</div>
        </div>
        <div class="transaction-amount-wrapper">
          <div class="transaction-amount ${amountClass}">
            ${amountSign}${Number(t.amount || 0).toLocaleString()}
          </div>
          <div class="transaction-date">${formatDateShort(t.created_at)}</div>
        </div>
      </div>
    `;
  }).join('');
}

// ═══════════════════════════════════════
// 📋 Render Transactions Table
// ═══════════════════════════════════════
function renderTransactionsTable() {
  const tbody = document.getElementById('transactionsTableBody');
  if (!tbody) return;

  if (!modalTxnRows || modalTxnRows.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="empty-state">
          <div class="empty-state-icon">💰</div>
          <div>لا توجد معاملات</div>
        </td>
      </tr>
    `;
    updateTxnBulkBar();
    return;
  }

  const isAdmin = isAdminUser();
  tbody.innerHTML = modalTxnRows.map((t, idx) => {
    const isIncome = ['deposit', 'sale'].includes(t.type);
    const amountColor = isIncome ? 'var(--success)' : 'var(--danger)';
    const amountSign = isIncome ? '+' : '-';
    // ✅ [المرحلة 2] معاملة يدوية قابلة للتعديل: مش مشتقّة من عملية ومش تحويل داخلي
    const editable = ['deposit', 'withdrawal', 'expense'].includes(t.type) && !t.reference_type && t.sub_type !== 'internal_transfer';
    
    // ✅ جلب اسم المحفظة إذا كان wallet_id موجوداً
    let walletName = '-';
    if (t.wallet_id && paymentWallets.length > 0) {
      const wallet = paymentWallets.find(w => w.id == t.wallet_id);
      if (wallet) {
        walletName = wallet.name;
      }
    } else if (t.wallet_type && WALLET_CONFIG[t.wallet_type]) {
      // Fallback للتوافق العكسي
      walletName = WALLET_CONFIG[t.wallet_type].name;
    }
    
    const checked = selectedTxnIds.has(t.id) ? 'checked' : '';
    // التاريخ سطر والوقت سطر تحته — السترنج الواحد كان بيتكسر 3 سطور
    // وبيرفع كل صف لـ81px (نفس نمط جدول التحويلات)
    const _d = t.created_at ? new Date(t.created_at) : null;
    const txWhen = _d
      ? `${_d.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' })}<br><span style="color: var(--text-secondary); font-size: 11px;">${_d.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}</span>`
      : '-';
    return `
      <tr>
        <td style="text-align:center;"><input type="checkbox" class="txn-select" value="${t.id}" ${checked} onclick="onTxnSelectChange(${t.id}, this.checked)"></td>
        <td>${idx + 1}</td>
        <td><span class="type-badge ${t.type}">${getTypeLabel(t.type)}</span></td>
        <td style="color: ${amountColor}; font-weight: 700;">
          ${amountSign} ${Number(t.amount || 0).toLocaleString()}
        </td>
        <td>${escapeHtml(safeCategoryLabel(t.category) || '-')}</td>
        <td>${escapeHtml(t.description || '-')}</td>
        <td style="font-size: 12px; color: var(--text-secondary);">${escapeHtml(walletName)}</td>
        <td style="white-space: nowrap; font-size: 12px; line-height: 1.5;">${txWhen}${t.edited_at ? ` <span title="عُدّلت بواسطة ${escapeHtml(t.edited_by || '')}" style="color: var(--warning); font-size: 12px;">✎</span>` : ''}</td>
        <td style="text-align: center; white-space: nowrap;">
          ${isAdmin && editable ? `<button class="btn-icon-edit" onclick="editSafeTransaction(${t.id})" title="تعديل المعاملة" style="background:none;border:none;cursor:pointer;font-size:16px;">✏️</button>` : ''}
          ${isAdmin ? `<button class="btn-icon-delete" onclick="deleteSafeTransaction(${t.id})" title="حذف المعاملة">🗑️</button>` : ''}
          ${!isAdmin ? '<span style="color: var(--text-secondary); font-size: 12px;">—</span>' : ''}
        </td>
      </tr>
    `;
  }).join('');
  // ✅ احتياط: إخفاء/إظهار زر "تحميل المزيد" حسب وجود صفحات أكتر (مستقل عن مسار التحميل)
  setLoadMoreVisible(modalTxnHasNext);
  updateTxnBulkBar();
}

// ═══════════════════════════════════════
// 🔐 Render Shift Closings List
// ═══════════════════════════════════════
function renderShiftClosingsList() {
  const container = document.getElementById('shiftClosingsList');
  if (!container) return;
  
  if (!shiftClosings || shiftClosings.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🔐</div>
        <div>لا توجد تقفيلات حالياً</div>
      </div>
    `;
    return;
  }
  
  const recentClosings = shiftClosings.slice(0, 5);
  
  container.innerHTML = recentClosings.map(s => {
    const diff = Number(s.cash_difference || 0);
    let diffClass = 'zero';
    let diffText = 'متطابق';
    
    if (diff > 0) {
      diffClass = 'positive';
      diffText = `+${diff.toLocaleString()} زيادة`;
    } else if (diff < 0) {
      diffClass = 'negative';
      diffText = `${diff.toLocaleString()} عجز`;
    }
    
    // ✅ v1.2.5: عرض اسم الكاشير
    const cashierName = s.closed_by || 'غير محدد';

    return `
      <div class="shift-closing-item" onclick="openShiftDetails(${s.id})">
        <div class="shift-closing-icon">🔐</div>
        <div class="shift-closing-info">
          <div class="shift-closing-date">${formatDate(s.closed_at)} <span style="color: var(--warning); font-size: 12px; font-weight: 600;">• ${cashierName}</span></div>
          <div class="shift-closing-details">
            <div class="shift-closing-detail">
              <span>🧾</span>
              <span>${s.sales_count || 0} مبيعات</span>
            </div>
            <div class="shift-closing-detail">
              <span>📥</span>
              <span>${s.deposits_count || 0} إيداع</span>
            </div>
            <div class="shift-closing-detail">
              <span>📤</span>
              <span>${s.withdraws_count || 0} سحب</span>
            </div>
          </div>
        </div>
        <div class="shift-closing-amount">
          <div class="shift-closing-total">${Number(s.total_to_safe || 0).toLocaleString()}</div>
          <div class="shift-closing-diff ${diffClass}">${diffText}</div>
        </div>
      </div>
    `;
  }).join('');
}

// ═══════════════════════════════════════
// 🔐 Render Shift Closings Table
// ═══════════════════════════════════════
function renderShiftClosingsTable() {
  const tbody = document.getElementById('shiftClosingsTableBody');
  if (!tbody) return;
  
  if (!shiftClosings || shiftClosings.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="empty-state">
          <div class="empty-state-icon">🔐</div>
          <div>لا توجد تقفيلات</div>
        </td>
      </tr>
    `;
    return;
  }
  
  tbody.innerHTML = shiftClosings.map((s, idx) => {
    const diff = Number(s.cash_difference || 0);
    let diffColor = 'var(--text-secondary)';
    let diffText = '0';

    if (diff > 0) {
      diffColor = 'var(--success)';
      diffText = `+${diff.toLocaleString()}`;
    } else if (diff < 0) {
      diffColor = 'var(--danger)';
      diffText = diff.toLocaleString();
    }

    // ✅ v1.2.5: عرض اسم الكاشير
    const cashierName = s.closed_by || 'غير محدد';

    return `
      <tr onclick="openShiftDetails(${s.id})" style="cursor:pointer;">
        <td>${idx + 1}</td>
        <td>${formatDate(s.closed_at)}</td>
        <td style="color: var(--warning); font-weight: 600;">${cashierName}</td>
        <td style="color: var(--accent);">${Number(s.sales_total || 0).toLocaleString()}</td>
        <td style="color: var(--success);">${Number(s.deposits_total || 0).toLocaleString()}</td>
        <td style="color: var(--danger);">${Number(s.withdraws_total || 0).toLocaleString()}</td>
        <td>${Number(s.expected_cash || 0).toLocaleString()}</td>
        <td>${Number(s.actual_cash || 0).toLocaleString()}</td>
        <td style="color: ${diffColor}; font-weight: 700;">${diffText}</td>
      </tr>
    `;
  }).join('');
}

// ═══════════════════════════════════════
// 📊 Calculate Stats
// ═══════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
// 📊 كروت اليوم — من السيرفر مش من الكلاينت (Phase 2)
// ═══════════════════════════════════════════════════════════════════
// كانت بتتحسب من مصفوفة `transactions` المحمّلة في الصفحة. مشكلتان:
//  ١. المصفوفة مبتورة بسقف صفوف السيرفر — يوم فيه معاملات كتير كان
//     بيدي أرقامًا **أقل من الحقيقة** بصمت.
//  ٢. دلالة «مصروف» هنا كانت blacklist (`isExpenseExcluded`): أي سحب
//     مش مذكور في القايمة بيتحسب مصروف — فسداد المورد (تخفيض التزام)
//     كان بيتحسب مصروف تشغيلي. والتقرير الشامل كان بيستخدم whitelist.
// دلوقتي `safe-balance` بيرجّع `today` محسوبة بنفس شظية `db/stats.js`
// اللي التقارير والرئيسية بيستخدموها.
let safeTodayStats = null;   // آخر لقطة جات من /safe-balance
let safeCurrentBalance = 0;  // الرصيد كرقم (مش نص من الـDOM)

function calculateStats() {
  const today = new Date();
  const todayStr = localDateStr(today);
  const t = safeTodayStats || {};

  const todayDeposits = Number(t.in) || 0;
  const todayExpensesOnly = Number(t.expenses) || 0;
  // «مسحوبات» = كل الخارج ناقص اللي اتحسب مصروف (سداد مورد، تحويل درج…)
  const todayWithdrawals = Math.max(0, (Number(t.out) || 0) - todayExpensesOnly);
  const todayCount = Number(t.count) || 0;

  // Update today stats
  document.getElementById('todayDeposits').textContent = todayDeposits.toLocaleString();
  document.getElementById('todayWithdrawals').textContent = todayWithdrawals.toLocaleString();
  document.getElementById('todayExpenses').textContent = todayExpensesOnly.toLocaleString();
  document.getElementById('headerTodayCount').textContent = todayCount;

  // تقفيلات اليوم: مقارنة تاريخ التقفيل (أول 10 أحرف YYYY-MM-DD) مع تاريخ اليوم
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  let todayClosingsCount = 0;
  let todayShiftTotal = 0;
  shiftClosings.forEach(s => {
    const closedAtStr = (s.closed_at || '').substring(0, 10);
    if (closedAtStr === todayStr) {
      todayClosingsCount++;
      todayShiftTotal += Number(s.total_to_safe || 0);
    }
  });
  document.getElementById('todayShiftTotal').textContent = todayClosingsCount.toLocaleString();

  // صافي اليوم = الداخل - الخارج (من نفس شظية السيرفر)
  const todayNet = Number(t.net) || (todayDeposits - (Number(t.out) || 0));
  document.getElementById('predictedBalance').textContent = todayNet.toLocaleString();

  // Calculate predictions for trends
  calculatePredictions();
}

// ═══════════════════════════════════════
// 🔮 Calculate Predictions
// ═══════════════════════════════════════
// مؤشرات الاتجاه (آخر 30 يوم) — من تجميع السيرفر بدل مصفوفة مبتورة
async function calculatePredictions() {
  const now = new Date();
  const from = localDateStr(new Date(now.getTime() - 30 * 86400000));
  const to = localDateStr(now);
  let periodDeposits = 0, periodExpenses = 0, activeDays = 1;
  try {
    const res = await fetch(`elos-db://safe-report?from=${from}&to=${to}&group=day`);
    if (!res.ok) return;
    const rep = await res.json();
    periodDeposits = rep.totals.in;
    periodExpenses = rep.totals.out;
    activeDays = Math.max(1, (rep.by_day || []).length);
  } catch (e) { return; }

  const avgDailyFlow = (periodDeposits - periodExpenses) / activeDays;

  // Update trends (simplified)
  const depositTrendEl = document.getElementById('depositTrend');
  const expenseTrendEl = document.getElementById('expenseTrend');
  
  if (avgDailyFlow > 0) {
    depositTrendEl.textContent = '↑ نمو';
    depositTrendEl.className = 'stat-card-trend up';
  } else {
    depositTrendEl.textContent = '↓ تراجع';
    depositTrendEl.className = 'stat-card-trend down';
  }
  
  if (periodExpenses > periodDeposits * 0.8) {
    expenseTrendEl.textContent = '↑ مرتفع';
    expenseTrendEl.className = 'stat-card-trend down';
  } else {
    expenseTrendEl.textContent = '↓ معتدل';
    expenseTrendEl.className = 'stat-card-trend up';
  }
}

// ═══════════════════════════════════════
// 📈 Initialize Charts
// ═══════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
// 🏛️ الـIA الجديد (Phase 3) — التبويبات + هرم «الكاش في المحل»
// ═══════════════════════════════════════════════════════════════════
// الصفحة كانت 7 أحزمة كلها ظاهرة في نفس الوقت (~25 رقم عريض، 3 مجموعات
// تابات مستقلة)، ومرتّبة بـ`order:` فترتيب القراءة غير ترتيب الكود.

const SAFE_TABS = ['today', 'wallets', 'transfers', 'closings', 'reports'];
const SAFE_TAB_KEY = 'safe_active_tab';

function switchSafeTab(tab) {
  if (!SAFE_TABS.includes(tab)) tab = 'today';
  document.querySelectorAll('.safe-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.safeTab === tab);
  });
  document.querySelectorAll('.safe-panel').forEach(p => {
    p.classList.toggle('active', p.dataset.safePanel === tab);
  });
  try { sessionStorage.setItem(SAFE_TAB_KEY, tab); } catch (_) {}

  // الرسوم بتترسم على canvas مخفي بأبعاد صفر لو التبويب مقفول — نعيد
  // الرسم أول ما يظهر. (فخ Chart.js المعروف: resize على عنصر hidden.)
  if (tab === 'today') { try { if (flowChart) flowChart.resize(); if (expensesChart) expensesChart.resize(); } catch (_) {} }
  if (window.LucideInit && window.LucideInit.render) window.LucideInit.render();
}
window.switchSafeTab = switchSafeTab;

function restoreSafeTab() {
  let t = 'today';
  try { t = sessionStorage.getItem(SAFE_TAB_KEY) || 'today'; } catch (_) {}
  switchSafeTab(t);
}

// ── هرم «الكاش في المحل» ─────────────────────────────────────────────
// رصيد الخزينة + درج الكاش المفتوح، من `/cash-in-shop` (Phase 2).
let cashInShopData = null;
async function loadCashInShop() {
  try {
    const res = await fetch('elos-db://cash-in-shop');
    if (!res.ok) return;
    const d = await res.json();
    cashInShopData = d;
    const totalEl = document.getElementById('cashInShopTotal');
    // ⚠️ من غير abbrev:false الرقم بيطلع «106K» — والسؤال اللي الهرم ده
    //    موجود عشانه هو «معايا كام بالظبط؟». الاختصار مناسب للكروت
    //    الصغيرة مش للرقم الرئيسي.
    if (totalEl) totalEl.textContent = fmtMoney(d.total, { abbrev: false });
    const drawerEl = document.getElementById('drawerBalance');
    if (drawerEl) drawerEl.textContent = fmt(d.drawer_balance);
    const hintEl = document.getElementById('drawerHint');
    if (hintEl) {
      hintEl.textContent = d.drawer_since
        ? 'من آخر تقفيلة: ' + formatDateShort(d.drawer_since)
        : 'من غير تقفيلة سابقة';
    }
  } catch (e) { Logger.error('[SAFE] cash-in-shop error:', e); }
}

// «الرقم ده جه منين» للدرج — بيفتح تقفيلات POS اللي فيها تفصيل الدرج
function openDrawerBreakdown() {
  switchSafeTab('closings');
  const el = document.querySelector('[data-safe-panel="closings"]');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
window.openDrawerBreakdown = openDrawerBreakdown;

// ── «تحويل لدرج الكاش» كزرار من الدرجة الأولى ────────────────────────
// كان **خيار رقم 9 جوه dropdown جوه مودال السحب** — أهم حركة فلوس يومية
// مدفونة تحت تلات نقرات. الزرار بيفتح نفس مودال السحب بس بيختار النوع
// مسبقًا ويقفل الـdropdown، فالمستخدم يكتب المبلغ ويأكد.
function openDrawerTransferModal() {
  openWithdrawModal();
  setTimeout(() => {
    const typeSel = document.getElementById('withdrawType');
    if (typeSel) {
      typeSel.value = 'to_cash_drawer';
      typeSel.dispatchEvent(new Event('change', { bubbles: true }));
      // النوع محسوم من الزرار — إخفاؤه بيمنع تغييره بالغلط
      const grp = typeSel.closest('.form-group');
      if (grp) grp.style.display = 'none';
    }
    const title = document.getElementById('withdrawModalTitle');
    if (title) title.textContent = '🗃️ تحويل لدرج الكاش';
    const amt = document.getElementById('withdrawAmount');
    if (amt) { try { amt.focus(); } catch (_) {} }
  }, 60);
}
window.openDrawerTransferModal = openDrawerTransferModal;

// عدّادات التبويبات
function updateSafeTabBadges() {
  const w = document.getElementById('tabWalletsCount');
  if (w) w.textContent = (paymentWallets || []).length;
  const c = document.getElementById('tabClosingsCount');
  if (c) c.textContent = (shiftClosings || []).length;
}
window.updateSafeTabBadges = updateSafeTabBadges;

// ═══════════════════════════════════════════════════════════════════
// 🧮 تفكيك تقرير المحافظ من تجميعات السيرفر (Phase 3)
// ═══════════════════════════════════════════════════════════════════
// التقرير الشامل والتصدير كانوا بيجمّعوا من الصفوف — يعني سقف الألف
// بيبترهم زي التقرير الشهري. `safe-report` بيرجّع نفس التفكيك بـGROUP BY
// وبنفس تعريف «مصروف» المعلَن، وبيقبل `wallet_id` فالفلتر بيتطبق في SQL
// مش بعد السحب.
async function fetchSafeBreakdown(dateFrom, dateTo, walletId) {
  const today = localDateStr();
  const from = dateFrom || today;
  const to = dateTo || today;
  let url = `elos-db://safe-report?from=${from}&to=${to}&group=category`;
  if (walletId && walletId !== 'all') url += `&wallet_id=${encodeURIComponent(walletId)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(await res.text());
  const rep = await res.json();

  const depositsByType = {}, withdrawalsByType = {}, withdrawalsByTypeReal = {},
        purchasesByType = {}, otherWithdrawalsByType = {};
  let totalExpensesReal = 0, totalPurchasesWithdrawals = 0, totalOtherWithdrawals = 0;

  (rep.inflow_by_category || []).forEach(r => {
    depositsByType[r.category] = (depositsByType[r.category] || 0) + (Number(r.total) || 0);
  });
  (rep.outflow_by_category || []).forEach(r => {
    const amt = Number(r.total) || 0;
    withdrawalsByType[r.category] = (withdrawalsByType[r.category] || 0) + amt;
    if (r.is_expense) {
      totalExpensesReal += amt;
      withdrawalsByTypeReal[r.category] = (withdrawalsByTypeReal[r.category] || 0) + amt;
    } else if (/مشتريات|purchase/i.test(r.category)) {
      totalPurchasesWithdrawals += amt;
      purchasesByType[r.category] = (purchasesByType[r.category] || 0) + amt;
    } else {
      totalOtherWithdrawals += amt;
      otherWithdrawalsByType[r.category] = (otherWithdrawalsByType[r.category] || 0) + amt;
    }
  });

  return {
    period: rep.period,
    totalDeposits: rep.totals.in,
    totalWithdrawals: rep.totals.out,
    totalExpensesReal, totalPurchasesWithdrawals, totalOtherWithdrawals,
    netFlow: rep.totals.net,
    depositsByType, withdrawalsByType, withdrawalsByTypeReal,
    purchasesByType, otherWithdrawalsByType
  };
}

// ═══════════════════════════════════════════════════════════════════
// 📈 الرسوم — من تجميعات السيرفر (Phase 3)
// ═══════════════════════════════════════════════════════════════════
// كانت بتتحسب من مصفوفة `transactions` المحمّلة في الصفحة، و
// `safe-transactions` بلا ترقيم بيرجّع **1,000 صف بالحد الأقصى** — يعني
// في محل نشط الرسم والتقرير بيعرضوا أقل من الحقيقة **بصمت**. اتقاس في
// بيئة الفحص: على 1,211 صف كان الحساب من الصفوف بيقول 10,000 مصروفات
// والحقيقة 12,530 (فرق 20%).
// `safe-report` بيجمّع بـGROUP BY — مفيش سقف — وبنفس شظايا `db/stats.js`
// بتاعة الكروت والرصيد، فالرسم والكارت والتقرير رقم واحد بالبناء.
let _chartsBusy = false;

async function initCharts() {
  if (_chartsBusy) return;
  _chartsBusy = true;
  try {
    // آخر 7 أيام لرسم التدفق + تفكيك الفئات لنفس المدى
    const to = localDateStr();
    const d = new Date(); d.setDate(d.getDate() - 6);
    const from = localDateStr(d);
    const res = await fetch(`elos-db://safe-report?from=${from}&to=${to}&group=day,category`);
    if (!res.ok) return;
    const rep = await res.json();
    renderFlowChart(rep, from, to);
    renderExpensesChart(rep);
  } catch (e) {
    Logger.error('[SAFE] charts error:', e);
  } finally {
    _chartsBusy = false;
  }
}

function renderFlowChart(rep, from, to) {
  const ctx = document.getElementById('flowChart')?.getContext('2d');
  if (!ctx) return;

  // الأيام السبعة كاملة حتى لو يوم مفيهوش حركة (السيرفر بيرجّع الأيام
  // اللي فيها صفوف بس) — الرسم لازم يفضل بعرض ثابت.
  const byDay = new Map((rep.by_day || []).map(r => [r.day, r]));
  const labels = [], deposits = [], outflow = [];
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(); dt.setDate(dt.getDate() - i);
    const key = localDateStr(dt);
    const row = byDay.get(key) || { in: 0, out: 0 };
    labels.push(dt.toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'short' }));
    deposits.push(row.in);
    outflow.push(row.out);
  }

  if (flowChart) flowChart.destroy();
  flowChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'داخل', data: deposits, backgroundColor: 'rgba(16, 185, 129, 0.7)', borderColor: 'rgb(16, 185, 129)', borderWidth: 1, borderRadius: 6 },
        { label: 'خارج', data: outflow, backgroundColor: 'rgba(239, 68, 68, 0.7)', borderColor: 'rgb(239, 68, 68)', borderWidth: 1, borderRadius: 6 }
      ]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'top', labels: { color: '#8b93a6', font: { size: 11 } } } },
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#8b93a6' } },
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#8b93a6' } }
      }
    }
  });
}

function renderExpensesChart(rep) {
  const ctx = document.getElementById('expensesChart')?.getContext('2d');
  if (!ctx) return;

  // ⚠️ كان بيجمع `expense`+`withdrawal`+`purchase` كلهم تحت اسم
  //    «مصروفات» — يعني سداد المورد وتحويل الدرج كانوا بيبانوا شرايح
  //    في رسم المصروفات. دلوقتي المصروفات بالتعريف الواحد المعلن.
  const rows = (rep.expenses_by_category || []).slice(0, 8);
  const labels = rows.map(r => safeSubTypeLabel(r.category));
  const data = rows.map(r => Number(r.total) || 0);

  const colors = [
    'rgba(239, 68, 68, 0.8)', 'rgba(245, 158, 11, 0.8)', 'rgba(59, 130, 246, 0.8)',
    'rgba(168, 85, 247, 0.8)', 'rgba(6, 182, 212, 0.8)', 'rgba(236, 72, 153, 0.8)',
    'rgba(16, 185, 129, 0.8)', 'rgba(139, 147, 166, 0.8)'
  ];

  if (expensesChart) expensesChart.destroy();
  expensesChart = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels.length ? labels : ['لا توجد مصروفات'],
      datasets: [{
        data: data.length ? data : [1],
        backgroundColor: data.length ? colors.slice(0, labels.length) : ['rgba(139, 147, 166, 0.3)'],
        borderWidth: 0
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { position: 'right', labels: { color: '#8b93a6', font: { size: 11 }, padding: 10 } } },
      cutout: '60%'
    }
  });
}

// ═══════════════════════════════════════
// 📋 Transaction Types Configuration
// ═══════════════════════════════════════
const DEPOSIT_TYPES = {
  capital: {
    label: 'رأس مال',
    icon: '💰',
    affectsCapital: true,
    affectsProfit: false,
    hint: '✅ سيتم إضافة المبلغ إلى رأس المال',
    hintClass: 'capital'
  },
  revenue: {
    label: 'إيرادات/أرباح',
    icon: '📈',
    affectsCapital: false,
    affectsProfit: true,
    hint: '✅ سيتم إضافة المبلغ إلى الأرباح',
    hintClass: 'profit'
  },
  debt_collection: {
    label: 'تحصيل دين',
    icon: '💳',
    affectsCapital: false,
    affectsProfit: false,
    hint: 'ℹ️ تحصيل دين مسجل مسبقاً - لا يؤثر على رأس المال أو الأرباح',
    hintClass: 'neutral'
  },
  loan_received: {
    label: 'قرض/سلفة مستلمة',
    icon: '🏦',
    affectsCapital: false,
    affectsProfit: false,
    hint: '⚠️ سيتم تسجيله كالتزام (دين عليك)',
    hintClass: 'neutral'
  },
  internal_transfer: {
    label: 'تحويل داخلي',
    icon: '🔄',
    affectsCapital: false,
    affectsProfit: false,
    hint: 'ℹ️ تحويل من حساب آخر - لا يؤثر على رأس المال أو الأرباح',
    hintClass: 'neutral'
  }
};

const WITHDRAW_TYPES = {
  owner_withdrawal: {
    label: 'سحب شخصي',
    icon: '👤',
    affectsCapital: true,
    affectsProfit: false,
    hint: '⚠️ سيتم خصم المبلغ من رأس المال (مسحوبات المالك)',
    hintClass: 'capital'
  },
  operating_expense: {
    label: 'مصروفات تشغيلية',
    icon: '🧾',
    affectsCapital: false,
    affectsProfit: true,
    hint: '📉 سيتم خصم المبلغ من الأرباح (مصروف تشغيلي)',
    hintClass: 'expense'
  },
  capital_expense: {
    label: 'مصروف تأسيسي/رأسمالي',
    icon: '🏗️',
    affectsCapital: false,
    affectsProfit: false,
    hint: '🏗️ أصل/تأسيس (ماكينة، تجهيز، خلو رجل) — لا يُخصم من ربح التشغيل',
    hintClass: 'capital'
  },
  salary: {
    label: 'رواتب',
    icon: '💵',
    affectsCapital: false,
    affectsProfit: true,
    hint: '📉 سيتم خصم المبلغ من الأرباح (رواتب)',
    hintClass: 'expense'
  },
  advance: {
    label: 'سلفة موظف',
    icon: '🤝',
    affectsCapital: false,
    affectsProfit: true,
    hint: '📉 سلفة موظف (مقدم راتب) — تُخصم من الأرباح وتُسترد من الرواتب',
    hintClass: 'expense'
  },
  supplier_payment: {
    label: 'سداد مورد',
    icon: '🏭',
    affectsCapital: false,
    affectsProfit: false,
    hint: 'ℹ️ سداد دين لمورد - لا يؤثر على رأس المال أو الأرباح',
    hintClass: 'neutral'
  },
  loan_payment: {
    label: 'سداد قرض',
    icon: '🏦',
    affectsCapital: false,
    affectsProfit: false,
    hint: 'ℹ️ سداد قرض أو سلفة - لا يؤثر على رأس المال أو الأرباح',
    hintClass: 'neutral'
  },
  internal_transfer: {
    label: 'تحويل داخلي',
    icon: '🔄',
    affectsCapital: false,
    affectsProfit: false,
    hint: 'ℹ️ تحويل لحساب آخر - لا يؤثر على رأس المال أو الأرباح',
    hintClass: 'neutral'
  },
  to_cash_drawer: {
    label: 'تحويل لدرج الكاش',
    icon: '🗃️',
    affectsCapital: false,
    affectsProfit: false,
    hint: '🗃️ سيتم تحويل المبلغ لدرج نقطة البيع - لا يؤثر على رأس المال أو الأرباح',
    hintClass: 'neutral'
  }
};

// ═══════════════════════════════════════
// 🪟 Modals - Deposit
// ═══════════════════════════════════════
// Store clients list for debt collection
let clientsList = [];

function openDepositModal(walletType = 'cash') {
  document.getElementById('depositModal').classList.add('show');
  document.getElementById('depositWallet').value = walletType;
  document.getElementById('depositType').value = '';
  document.getElementById('depositAmount').value = '';
  document.getElementById('depositDescription').value = '';
  document.getElementById('depositTypeHint').className = 'type-hint';
  document.getElementById('depositTypeHint').textContent = '';

  // Hide client selection
  document.getElementById('clientSelectGroup').style.display = 'none';
  document.getElementById('depositClient').value = '';
  document.getElementById('clientBalanceHint').style.display = 'none';
  
  // ✅ تحديث قائمة المحافظ حسب النوع
  updateDepositWalletsList();

  setTimeout(() => document.getElementById('depositType').focus(), 100);
}

// ✅ فتح مودال الإيداع باستخدام wallet_id
async function openDepositModalById(walletId) {
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // البحث عن المحفظة
  const wallet = paymentWallets.find(w => w.id == walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }
  
  // فتح المودال مع تحديد النوع والمحفظة
  openDepositModal(wallet.type);
  
  // تحديد المحفظة المحددة في dropdown
  const walletSelect = document.getElementById('depositWalletSelect');
  if (walletSelect) {
    walletSelect.value = walletId;
  }
}

function closeDepositModal() {
  document.getElementById('depositModal').classList.remove('show');
}

async function onDepositTypeChange() {
  const select = document.getElementById('depositType');
  const hint = document.getElementById('depositTypeHint');
  const clientGroup = document.getElementById('clientSelectGroup');
  const typeConfig = DEPOSIT_TYPES[select.value];

  if (typeConfig) {
    hint.textContent = typeConfig.hint;
    hint.className = `type-hint show ${typeConfig.hintClass}`;
  } else {
    hint.className = 'type-hint';
    hint.textContent = '';
  }

  // Show/hide client selection based on type
  if (select.value === 'debt_collection') {
    clientGroup.style.display = 'block';
    await loadClientsList();
  } else {
    clientGroup.style.display = 'none';
    document.getElementById('depositClient').value = '';
    document.getElementById('clientBalanceHint').style.display = 'none';
  }
}

async function loadClientsList() {
  try {
    const res = await fetch('elos-db://clients');
    if (!res.ok) throw new Error(await res.text());

    clientsList = await res.json();
    const select = document.getElementById('depositClient');

    // Filter clients with positive balance (they owe us money)
    const clientsWithDebt = clientsList.filter(c => (parseFloat(c.balance) || 0) > 0);

    select.innerHTML = '<option value="">-- اختر العميل --</option>' +
      clientsWithDebt.map(c => {
        const balance = parseFloat(c.balance) || 0;
        return `<option value="${c.id}" data-balance="${balance}">${escapeHtml(c.name)} (عليه: ${fmtMoney(balance, { abbrev: false })})</option>`;
      }).join('');

    if (clientsWithDebt.length === 0) {
      select.innerHTML = '<option value="">-- لا يوجد عملاء عليهم ديون --</option>';
    }

  } catch (error) {
    Logger.error('Error loading clients:', error);
    showToast('خطأ في تحميل قائمة العملاء', 'error');
  }
}

function onClientSelect() {
  const select = document.getElementById('depositClient');
  const hint = document.getElementById('clientBalanceHint');
  const amountInput = document.getElementById('depositAmount');
  const selectedOption = select.options[select.selectedIndex];

  if (select.value && selectedOption) {
    const balance = parseFloat(selectedOption.dataset.balance) || 0;
    const client = clientsList.find(c => c.id == select.value);

    if (balance > 0) {
      hint.innerHTML = `<span style="color: var(--warning);">💰 المستحق من العميل: <strong>${fmtMoney(balance, { abbrev: false })}</strong></span>`;
      hint.style.display = 'block';
      // Set amount to client balance as suggestion
      if (!amountInput.value) {
        amountInput.value = balance;
      }
    } else {
      hint.innerHTML = `<span style="color: var(--success);">✅ لا يوجد مستحقات على هذا العميل</span>`;
      hint.style.display = 'block';
    }
  } else {
    hint.style.display = 'none';
  }
}

async function confirmDeposit() {
  const walletType = document.getElementById('depositWallet').value;
  const walletSelect = document.getElementById('depositWalletSelect');
  const walletId = walletSelect && walletSelect.value ? parseInt(walletSelect.value) : null;
  const depositType = document.getElementById('depositType').value;
  const amount = Number(document.getElementById('depositAmount').value || 0);
  const description = document.getElementById('depositDescription').value.trim();

  // Validation
  if (!depositType) {
    showToast('الرجاء اختيار نوع الإيداع', 'error');
    document.getElementById('depositType').focus();
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('depositAmount').focus();
    return;
  }

  // Validate client selection for debt_collection
  const clientId = document.getElementById('depositClient')?.value;
  if (depositType === 'debt_collection') {
    if (!clientId) {
      showToast('الرجاء اختيار العميل', 'error');
      document.getElementById('depositClient').focus();
      return;
    }
  }

  const typeConfig = DEPOSIT_TYPES[depositType];
  const walletConfig = WALLET_CONFIG[walletType];

  try {
    // إذا كان تحصيل دين من عميل، نستخدم API المخصص للعملاء
    if (depositType === 'debt_collection' && clientId) {
      const client = clientsList.find(c => c.id == clientId);
      const clientName = client?.name || 'عميل';

      const res = await fetch('elos-db://clients-payment', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: parseInt(clientId),
          amount: amount,
          payment_method: walletType === 'cash' ? 'cash' : (walletType === 'bank' ? 'bank' : 'wallet'),
          wallet_type: walletType,
          wallet_id: walletId,
          notes: description || `تحصيل دين من العميل إلى ${walletConfig.name}`
        })
      });

      if (!res.ok) throw new Error(await res.text());

      const result = await res.json();

      closeDepositModal();
      await loadBalance();
      await loadTransactions();
      initCharts();
      notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

      showToast(`✅ تم تحصيل ${fmtMoney(amount, { abbrev: false })} من العميل "${clientName}" إلى ${walletConfig.name}`, 'success');

    } else {
      // إيداع عادي
      const depositBody = {
        type: 'deposit',
        sub_type: depositType,
        amount: amount,
        category: typeConfig.label,
        description: description || `${typeConfig.icon} ${typeConfig.label}`,
        wallet_type: walletType,
        wallet_id: walletId,
        affects_capital: typeConfig.affectsCapital,
        affects_profit: typeConfig.affectsProfit
      };
      let res = await fetch('elos-db://safe-transaction-add', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(depositBody)
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.duplicate) {
          // ✅ FIX: confirm() الأصلي في Electron بيجمّد خانات الكتابة بعد إغلاقه
          const proceed = typeof showConfirm === 'function' ? await showConfirm('⚠️ تم اكتشاف معاملة مشابهة خلال آخر 5 دقائق.\n\nهل تريد الاستمرار في إنشاء هذه المعاملة؟', 'استمرار', 'إلغاء', 'warning') : true;
          if (proceed) {
            depositBody.skip_duplicate_check = true;
            res = await fetch('elos-db://safe-transaction-add', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(depositBody)
            });
            if (!res.ok) throw new Error(await res.text());
          } else {
            return;
          }
        } else {
          throw new Error((data && data.error) || 'فشل في إنشاء المعاملة');
        }
      }

      closeDepositModal();
      await loadBalance();
      await loadTransactions();
      initCharts();
      notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

      showToast(`✅ تم إيداع ${fmtMoney(amount, { abbrev: false })} في ${walletConfig.name} (${typeConfig.label})`, 'success');
    }

  } catch (error) {
    Logger.error('Deposit error:', error);
    showToast('❌ خطأ في الإيداع: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════
// 🪟 Modals - Withdraw
// ═══════════════════════════════════════
// Store suppliers list
let suppliersList = [];
let loansList = [];

function openWithdrawModal(walletType = 'cash') {
  document.getElementById('withdrawModal').classList.add('show');
  document.getElementById('withdrawWallet').value = walletType;
  document.getElementById('withdrawType').value = '';
  document.getElementById('withdrawAmount').value = '';
  document.getElementById('withdrawDescription').value = '';
  document.getElementById('withdrawTypeHint').className = 'type-hint';
  document.getElementById('withdrawTypeHint').textContent = '';

  // Hide supplier selection
  document.getElementById('supplierSelectGroup').style.display = 'none';
  document.getElementById('withdrawSupplier').value = '';
  document.getElementById('supplierBalanceHint').style.display = 'none';

  // Hide loan selection
  const loanGroup = document.getElementById('loanSelectGroup');
  if (loanGroup) {
    loanGroup.style.display = 'none';
    document.getElementById('withdrawLoan').value = '';
    document.getElementById('loanBalanceHint').style.display = 'none';
  }

  // ✅ تحديث قائمة المحافظ حسب النوع
  updateWithdrawWalletsList();

  setTimeout(() => document.getElementById('withdrawType').focus(), 100);
}

function closeWithdrawModal() {
  document.getElementById('withdrawModal').classList.remove('show');
  // ⚠️ زرار «تحويل للدرج» بيفتح نفس المودال بنوع محسوم ويخفي الـdropdown
  //    ويغيّر العنوان. لازم نرجّع الحالة عند القفل، وإلا فتحة السحب
  //    العادية اللي بعدها تفضل مقفولة على «تحويل لدرج الكاش».
  const t = document.getElementById('withdrawModalTitle');
  if (t) t.textContent = 'سحب نقدي';
  const typeSel = document.getElementById('withdrawType');
  if (typeSel) {
    const grp = typeSel.closest('.form-group');
    if (grp) grp.style.display = '';
  }
}

// ✅ فتح مودال السحب باستخدام wallet_id
async function openWithdrawModalById(walletId) {
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // البحث عن المحفظة
  const wallet = paymentWallets.find(w => w.id == walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }
  
  // فتح المودال مع تحديد النوع والمحفظة
  openWithdrawModal(wallet.type);
  
  // ✅ انتظار تحديث dropdown المحافظ ثم تحديد المحفظة المحددة
  // نستخدم setTimeout للتأكد من أن updateWithdrawWalletsList() أنهت العمل
  setTimeout(() => {
    const walletSelect = document.getElementById('withdrawWalletSelect');
    if (walletSelect) {
      walletSelect.value = walletId;
      Logger.log('[SAFE] Selected wallet for withdrawal:', walletId, wallet.name);
    } else {
      Logger.warn('[SAFE] withdrawWalletSelect element not found');
    }
  }, 200);
}

async function onWithdrawTypeChange() {
  const select = document.getElementById('withdrawType');
  const hint = document.getElementById('withdrawTypeHint');
  const supplierGroup = document.getElementById('supplierSelectGroup');
  const typeConfig = WITHDRAW_TYPES[select.value];

  if (typeConfig) {
    hint.textContent = typeConfig.hint;
    hint.className = `type-hint show ${typeConfig.hintClass}`;
  } else {
    hint.className = 'type-hint';
    hint.textContent = '';
  }

  // Show/hide supplier selection based on type
  if (select.value === 'supplier_payment') {
    supplierGroup.style.display = 'block';
    await loadSuppliersList();
  } else {
    supplierGroup.style.display = 'none';
    document.getElementById('withdrawSupplier').value = '';
    document.getElementById('supplierBalanceHint').style.display = 'none';
  }

  // Show/hide loan selection based on type
  const loanGroup = document.getElementById('loanSelectGroup');
  if (loanGroup) {
    if (select.value === 'loan_payment') {
      loanGroup.style.display = 'block';
      await loadLoansList();
    } else {
      loanGroup.style.display = 'none';
      document.getElementById('withdrawLoan').value = '';
      document.getElementById('loanBalanceHint').style.display = 'none';
    }
  }
}

// 🏦 تحميل القروض/السلف المفتوحة (المتبقّي > 0) لمودال السداد
async function loadLoansList() {
  try {
    const res = await fetch('elos-db://loans-outstanding');
    if (!res.ok) throw new Error(await res.text());

    loansList = await res.json();
    const select = document.getElementById('withdrawLoan');

    if (!loansList.length) {
      select.innerHTML = '<option value="">لا توجد قروض مفتوحة</option>';
      return;
    }

    select.innerHTML = '<option value="">-- اختر القرض --</option>' +
      loansList.map(l => {
        const outstanding = Number(l.outstanding) || 0;
        const dateStr = l.created_at ? new Date(l.created_at).toLocaleDateString('ar-EG-u-nu-latn') : '';
        const desc = (l.description || '').trim();
        const label = `${desc ? desc + ' — ' : ''}${fmtMoney(outstanding, { abbrev: false })} متبقّي (${dateStr})`;
        return `<option value="${l.id}" data-outstanding="${outstanding}">${label}</option>`;
      }).join('');

  } catch (error) {
    Logger.error('Error loading loans:', error);
    showToast('خطأ في تحميل قائمة القروض', 'error');
  }
}

// عند اختيار قرض: عرض المتبقّي + اقتراح المبلغ
function onLoanSelect() {
  const select = document.getElementById('withdrawLoan');
  const hint = document.getElementById('loanBalanceHint');
  const amountInput = document.getElementById('withdrawAmount');
  const selectedOption = select.options[select.selectedIndex];

  if (select.value && selectedOption) {
    const outstanding = parseFloat(selectedOption.dataset.outstanding) || 0;
    hint.innerHTML = `<span style="color: var(--danger);">💰 المتبقّي على القرض: <strong>${fmtMoney(outstanding, { abbrev: false })}</strong></span>`;
    hint.style.display = 'block';
    // اقتراح المبلغ = المتبقّي (قابل للتعديل، لكن السيرفر بيمنع التجاوز)
    if (!amountInput.value || Number(amountInput.value) === 0) {
      amountInput.value = outstanding;
    }
  } else {
    hint.style.display = 'none';
  }
}

async function loadSuppliersList() {
  try {
    const res = await fetch('elos-db://suppliers');
    if (!res.ok) throw new Error(await res.text());

    suppliersList = await res.json();
    const select = document.getElementById('withdrawSupplier');

    select.innerHTML = '<option value="">-- اختر المورد --</option>' +
      suppliersList.map(s => {
        const balance = parseFloat(s.balance) || 0;
        const balanceText = balance > 0 ? ` (عليه: ${fmtMoney(balance, { abbrev: false })})` : '';
        return `<option value="${s.id}" data-balance="${balance}">${escapeHtml(s.name)}${balanceText}</option>`;
      }).join('');

  } catch (error) {
    Logger.error('Error loading suppliers:', error);
    showToast('خطأ في تحميل قائمة الموردين', 'error');
  }
}

function onSupplierSelect() {
  const select = document.getElementById('withdrawSupplier');
  const hint = document.getElementById('supplierBalanceHint');
  const amountInput = document.getElementById('withdrawAmount');
  const selectedOption = select.options[select.selectedIndex];

  if (select.value && selectedOption) {
    const balance = parseFloat(selectedOption.dataset.balance) || 0;
    const supplier = suppliersList.find(s => s.id == select.value);

    if (balance > 0) {
      hint.innerHTML = `<span style="color: var(--danger);">💰 المستحق للمورد: <strong>${fmtMoney(balance, { abbrev: false })}</strong></span>`;
      hint.style.display = 'block';
      // Set amount to supplier balance as suggestion
      if (!amountInput.value) {
        amountInput.value = balance;
      }
    } else {
      hint.innerHTML = `<span style="color: var(--success);">✅ لا يوجد مستحقات لهذا المورد</span>`;
      hint.style.display = 'block';
    }
  } else {
    hint.style.display = 'none';
  }
}

async function confirmWithdraw() {
  const walletType = document.getElementById('withdrawWallet').value;
  const walletSelect = document.getElementById('withdrawWalletSelect');
  const walletId = walletSelect && walletSelect.value ? parseInt(walletSelect.value) : null;
  const withdrawType = document.getElementById('withdrawType').value;
  const amount = Number(document.getElementById('withdrawAmount').value || 0);
  const description = document.getElementById('withdrawDescription').value.trim();

  // Validation
  if (!withdrawType) {
    showToast('الرجاء اختيار نوع السحب', 'error');
    document.getElementById('withdrawType').focus();
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('withdrawAmount').focus();
    return;
  }

  // Validate supplier selection for supplier_payment
  const supplierId = document.getElementById('withdrawSupplier')?.value;
  if (withdrawType === 'supplier_payment') {
    if (!supplierId) {
      showToast('الرجاء اختيار المورد', 'error');
      document.getElementById('withdrawSupplier').focus();
      return;
    }
  }

  // Validate loan selection for loan_payment
  const loanSelectEl = document.getElementById('withdrawLoan');
  const loanId = loanSelectEl?.value;
  if (withdrawType === 'loan_payment') {
    if (!loanId) {
      showToast('الرجاء اختيار القرض/السلفة المراد سدادها', 'error');
      loanSelectEl?.focus();
      return;
    }
    // منع تجاوز المتبقّي (السيرفر بيمنعها كمان كخط دفاع تاني)
    const selOpt = loanSelectEl.options[loanSelectEl.selectedIndex];
    const outstanding = parseFloat(selOpt?.dataset.outstanding) || 0;
    if (amount > outstanding + 0.005) {
      showToast(`المبلغ أكبر من المتبقّي على القرض (${fmtMoney(outstanding, { abbrev: false })})`, 'error');
      document.getElementById('withdrawAmount').focus();
      return;
    }
  }

  // ✅ جلب اسم المحفظة والرصيد الفردي
  let walletConfig = WALLET_CONFIG[walletType];
  let walletBalance = walletBalances[walletType] || 0;
  let walletName = walletConfig?.name || '-';
  
  if (walletId && paymentWallets.length > 0) {
    const wallet = paymentWallets.find(w => w.id == walletId);
    if (wallet) {
      walletName = wallet.name;
      // جلب الرصيد الفردي
      if (individualWalletBalances.length > 0) {
        const walletBalanceData = individualWalletBalances.find(w => w.id == walletId);
        if (walletBalanceData) walletBalance = Number(walletBalanceData.balance || 0);
      }
    }
  }

  // Check balance
  if (amount > walletBalance) {
    showToast(`❌ رصيد ${walletName} غير كافي (${fmtMoney(walletBalance, { abbrev: false })})`, 'error');
    return;
  }

  const typeConfig = WITHDRAW_TYPES[withdrawType];

  try {
    // إذا كان سداد مورد، نستخدم API المخصص للموردين
    if (withdrawType === 'supplier_payment' && supplierId) {
      const supplier = suppliersList.find(s => s.id == supplierId);
      const supplierName = supplier?.name || 'مورد';

      const res = await fetch('elos-db://suppliers-payment', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          supplier_id: parseInt(supplierId),
          amount: amount,
          payment_method: walletType === 'cash' ? 'cash' : (walletType === 'bank' ? 'bank' : 'wallet'),
          wallet_type: walletType,
          wallet_id: walletId,
          notes: description || `سداد للمورد من ${walletName}`
        })
      });

      if (!res.ok) throw new Error(await res.text());

      const result = await res.json();

      closeWithdrawModal();
      await loadBalance();
      await loadTransactions();
      initCharts();
      notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

      showToast(`✅ تم سداد ${fmtMoney(amount, { abbrev: false })} للمورد "${supplierName}" من ${walletName}`, 'success');

    } else if (withdrawType === 'to_cash_drawer') {
      // تحويل لدرج الكاش (نقطة البيع)
      const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
      const res = await fetch('elos-db://transfer-to-cash-drawer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          amount: amount,
          wallet_type: walletType,
          wallet_id: walletId,
          user_id: currentUser?.id || null,
          username: currentUser?.username || 'system',
          notes: description || `تحويل من ${walletName} لدرج الكاش`
        })
      });

      if (!res.ok) throw new Error(await res.text());

      closeWithdrawModal();
      await loadBalance();
      await loadTransactions();
      initCharts();
      notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

      showToast(`✅ تم تحويل ${fmtMoney(amount, { abbrev: false })} من ${walletName} إلى درج الكاش`, 'success');

    } else {
      // معاملة سحب عادية
      const withdrawBody = {
        type: 'withdrawal',
        sub_type: withdrawType,
        amount: amount,
        category: typeConfig.label,
        description: description || `${typeConfig.icon} ${typeConfig.label}`,
        wallet_type: walletType,
        wallet_id: walletId,
        affects_capital: typeConfig.affectsCapital,
        affects_profit: typeConfig.affectsProfit
      };
      // 🏦 ربط سداد القرض بالقرض الأصلي عشان يتحسب المتبقّي صح
      if (withdrawType === 'loan_payment' && loanId) {
        withdrawBody.reference_type = 'loan';
        withdrawBody.reference_id = parseInt(loanId);
      }
      let res = await fetch('elos-db://safe-transaction-add', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(withdrawBody)
      });

      if (!res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.duplicate) {
          // ✅ FIX: confirm() الأصلي في Electron بيجمّد خانات الكتابة بعد إغلاقه
          const proceed = typeof showConfirm === 'function' ? await showConfirm('⚠️ تم اكتشاف معاملة مشابهة خلال آخر 5 دقائق.\n\nهل تريد الاستمرار في إنشاء هذه المعاملة؟', 'استمرار', 'إلغاء', 'warning') : true;
          if (proceed) {
            withdrawBody.skip_duplicate_check = true;
            res = await fetch('elos-db://safe-transaction-add', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(withdrawBody)
            });
            if (!res.ok) throw new Error(await res.text());
          } else {
            return;
          }
        } else {
          throw new Error((data && data.error) || 'فشل في إنشاء المعاملة');
        }
      }

      closeWithdrawModal();
      
      // ✅ تحديث الرصيد بشكل صريح بعد السحب
      Logger.log('[SAFE] Withdraw completed - wallet_id:', walletId, 'wallet_type:', walletType, 'amount:', amount);
      await loadBalance();
      await loadTransactions();
      initCharts();
      notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

      showToast(`✅ تم سحب ${fmtMoney(amount, { abbrev: false })} من ${walletConfig.name} (${typeConfig.label})`, 'success');
    }

  } catch (error) {
    Logger.error('Withdraw error:', error);
    showToast('❌ خطأ في السحب: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════
// 🪟 Modals - Expense
// ═══════════════════════════════════════
let expenseCategories = []; // ✅ فئات المصروفات من جدول expense_categories

async function openExpenseModal() {
  document.getElementById('expenseModal').classList.add('show');
  document.getElementById('expenseAmount').value = '';
  document.getElementById('expenseDescription').value = '';
  loadExpenseTemplates();
  // ✅ نفس مودال صفحة المصروفات: فئة من القائمة + اختيار المحفظة/طريقة الدفع
  await Promise.all([loadExpenseCategories(), loadExpenseWalletOptions()]);
  setTimeout(() => document.getElementById('expenseAmount').focus(), 100);
}

// تحميل فئات المصروفات في القائمة (نفس مصدر صفحة المصروفات)
async function loadExpenseCategories() {
  const sel = document.getElementById('expenseCategory');
  if (!sel) return;
  try {
    const res = await fetch('elos-db://expense-categories');
    expenseCategories = res.ok ? await res.json() : [];
  } catch (e) {
    Logger.error('loadExpenseCategories', e);
    expenseCategories = [];
  }
  if (expenseCategories.length) {
    sel.innerHTML = expenseCategories.map(c => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`).join('');
    sel.value = expenseCategories[0].name;
  } else {
    // fallback لو الجدول فاضي
    sel.innerHTML = '<option value="مصروف">مصروف</option>';
  }
}

// تحميل قائمة المحفظة/طريقة الدفع (كاش + المحافظ النشطة)
async function loadExpenseWalletOptions() {
  const sel = document.getElementById('expenseWallet');
  if (!sel) return;
  if (!paymentWallets.length) await loadPaymentWallets();
  const typeLabel = { cash: 'نقدي', mobile_wallet: 'محفظة', bank: 'بنك' };
  sel.innerHTML = '<option value="cash">نقدي (الخزينة)</option>' +
    paymentWallets.filter(w => w.type !== 'cash').map(w =>
      `<option value="${w.id}">${escapeHtml(w.name)} (${typeLabel[w.type] || w.type})</option>`
    ).join('');
  sel.value = 'cash';
}

function closeExpenseModal() {
  document.getElementById('expenseModal').classList.remove('show');
}

// ═══════════════════════════════════════
// 📑 [المرحلة 4] قوالب المصروفات المتكررة
// ═══════════════════════════════════════
let expenseTemplates = [];
async function loadExpenseTemplates() {
  try {
    const res = await fetch('elos-db://safe-transaction-templates');
    if (!res.ok) return;
    const all = await res.json();
    expenseTemplates = (Array.isArray(all) ? all : []).filter(t => t.type === 'expense');
    const sel = document.getElementById('expenseTemplateSelect');
    if (sel) {
      sel.innerHTML = '<option value="">— بدون قالب —</option>' +
        expenseTemplates.map(t => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join('');
    }
  } catch (e) { Logger.error('loadExpenseTemplates', e); }
}
function applyExpenseTemplate(id) {
  if (!id) return;
  const t = expenseTemplates.find(x => x.id == id);
  if (!t) return;
  if (t.amount != null) document.getElementById('expenseAmount').value = t.amount;
  // التصنيف بقى قائمة: لو فئة القالب مش موجودة نضيفها كخيار مؤقت عشان تتحدد
  const catSel = document.getElementById('expenseCategory');
  if (catSel && t.category) {
    const exists = Array.from(catSel.options).some(o => o.value === t.category);
    if (!exists) catSel.add(new Option(t.category, t.category));
    catSel.value = t.category;
  }
  document.getElementById('expenseDescription').value = t.description || '';
}
async function saveExpenseAsTemplate() {
  const amount = document.getElementById('expenseAmount').value;
  const category = document.getElementById('expenseCategory').value.trim();
  const description = document.getElementById('expenseDescription').value.trim();
  if (!category && !description) { showToast('املأ التصنيف أو الوصف قبل الحفظ كقالب', 'error'); return; }
  const name = prompt('اسم القالب:', category || 'مصروف متكرر');
  if (!name || !name.trim()) return;
  try {
    const res = await fetch('elos-db://safe-transaction-templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), type: 'expense', amount: amount || null, category, description, created_by: window.currentUser?.username || 'user' })
    });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'فشل الحفظ'); }
    showToast('✅ تم حفظ القالب', 'success');
    await loadExpenseTemplates();
  } catch (err) { showToast('❌ ' + err.message, 'error'); }
}
async function deleteSelectedExpenseTemplate() {
  const sel = document.getElementById('expenseTemplateSelect');
  const id = sel?.value;
  if (!id) { showToast('اختر قالباً لحذفه', 'error'); return; }
  const okDelTpl = typeof showConfirm === 'function' ? await showConfirm('حذف هذا القالب؟', 'حذف', 'إلغاء', 'danger') : true;
  if (!okDelTpl) return;
  try {
    const res = await fetch('elos-db://safe-transaction-templates/' + id, { method: 'DELETE' });
    if (!res.ok) throw new Error('فشل الحذف');
    showToast('✅ تم حذف القالب', 'success');
    await loadExpenseTemplates();
  } catch (err) { showToast('❌ ' + err.message, 'error'); }
}

async function confirmExpense() {
  const amount = Number(document.getElementById('expenseAmount').value || 0);
  const category = document.getElementById('expenseCategory').value.trim() || 'مصروف';
  const description = document.getElementById('expenseDescription').value.trim();
  
  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('expenseAmount').focus();
    return;
  }
  
  try {
    // ✅ نوع الفئة بيتحدد من جدول الفئات (kind): owner_withdrawal يمسّ رأس المال لا الربح،
    //    وأي فئة تانية (تشغيلي/رواتب) تُخصم من صافي الربح فتظهر في التقارير.
    const _catKind = (expenseCategories.find(c => c.name === category) || {}).kind || 'operating';
    const _isOwner = _catKind === 'owner_withdrawal';
    const expenseBody = {
      type: 'expense',
      amount: amount,
      category: category,
      description: description || `مصروف - ${category}`,
      payment_method: 'cash',
      affects_profit: _isOwner ? 0 : 1,
      affects_capital: _isOwner ? 1 : 0
    };
    // ✅ المحفظة / طريقة الدفع: كاش (الخزينة) أو محفظة محددة بالـ id
    const _walletVal = document.getElementById('expenseWallet')?.value || 'cash';
    if (_walletVal === 'cash') {
      expenseBody.wallet_type = 'cash';
    } else {
      expenseBody.wallet_id = Number(_walletVal);
    }
    let res = await fetch('elos-db://safe-transaction-add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(expenseBody)
    });

    if (!res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.duplicate) {
        const proceed = confirm('⚠️ تم اكتشاف معاملة مشابهة خلال آخر 5 دقائق.\n\nهل تريد الاستمرار في إنشاء هذه المعاملة؟');
        if (proceed) {
          expenseBody.skip_duplicate_check = true;
          res = await fetch('elos-db://safe-transaction-add', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(expenseBody)
          });
          if (!res.ok) throw new Error(await res.text());
        } else {
          return;
        }
      } else {
        throw new Error((data && data.error) || 'فشل في إنشاء المعاملة');
      }
    }

    closeExpenseModal();
    await loadBalance();
    await loadTransactions();
    initCharts();
    notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

    showToast(`✅ تم تسجيل مصروف ${fmtMoney(amount, { abbrev: false })}`, 'success');

  } catch (error) {
    Logger.error('Expense error:', error);
    showToast('❌ خطأ في تسجيل المصروف', 'error');
  }
}

// ═══════════════════════════════════════
// 🪟 Modals - Transfer (تحويل بين المحافظ)
// ═══════════════════════════════════════
async function openTransferModal(fromWalletType = '') {
  document.getElementById('transferModal').classList.add('show');
  document.getElementById('transferFrom').value = fromWalletType;
  document.getElementById('transferTo').value = '';
  document.getElementById('transferAmount').value = '';
  document.getElementById('transferDescription').value = '';
  document.getElementById('transferSummary').style.display = 'none';

  // ✅ إخفاء dropdownات المحافظ المحددة
  document.getElementById('transferFromWalletSelectGroup').style.display = 'none';
  document.getElementById('transferToWalletSelectGroup').style.display = 'none';

  // ✅ تحديث قائمة المحافظ إذا تم تحديد النوع (await لضمان تحميل القائمة قبل تحديث الرصيد)
  if (fromWalletType) {
    await updateTransferFromWalletsList();
  } else {
    document.getElementById('fromWalletBalance').className = 'wallet-balance-hint';
  }
  document.getElementById('toWalletBalance').className = 'wallet-balance-hint';

  setTimeout(() => document.getElementById('transferFrom').focus(), 100);
}

function closeTransferModal() {
  document.getElementById('transferModal').classList.remove('show');
}

// ✅ فتح مودال التحويل باستخدام wallet_id للمحفظة المصدر
async function openTransferModalFromWallet(walletId) {
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // البحث عن المحفظة
  const wallet = paymentWallets.find(w => w.id == walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }
  
  // فتح المودال مع تحديد النوع والمحفظة (await لضمان تحميل القائمة)
  await openTransferModal(wallet.type);

  // ✅ الآن القائمة محملة - نحدد المحفظة المطلوبة مباشرة
  const fromSelect = document.getElementById('transferFromWalletId');
  if (fromSelect) {
    fromSelect.value = walletId;
    Logger.log('[SAFE] Selected wallet for transfer FROM:', walletId, wallet.name);
    onTransferFromChange(); // تحديث الرصيد والملخص
  } else {
    Logger.warn('[SAFE] transferFromWalletId element not found');
  }
}

// ═══════════════════════════════════════
// 📋 WALLET HISTORY MODAL
// ═══════════════════════════════════════

// ✅ فتح سجل المحفظة باستخدام wallet_id
async function openWalletHistoryById(walletId) {
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // البحث عن المحفظة
  const wallet = paymentWallets.find(w => w.id == walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }
  
  // ✅ فتح السجل مع تحديد wallet_id بدلاً من wallet_type فقط
  await openWalletHistoryByIdInternal(walletId, wallet.type, wallet.name);
}

// ✅ فتح سجل المحفظة باستخدام wallet_id (الدالة الداخلية)
async function openWalletHistoryByIdInternal(walletId, walletType, walletName) {
  const modal = document.getElementById('walletHistoryModal');
  const listContainer = document.getElementById('walletHistoryList');
  const walletNameEl = document.getElementById('walletHistoryName');
  const walletIconEl = document.getElementById('walletHistoryIcon');

  // تحديد الأيقونة حسب النوع
  const walletIcon = walletType === 'cash' ? '💵' : walletType === 'mobile_wallet' ? '📱' : '🏦';
  walletNameEl.textContent = walletName;
  walletIconEl.textContent = walletIcon;

  // Show loading
  listContainer.innerHTML = `
    <div class="history-empty">
      <div class="history-empty-icon">⏳</div>
      <div>جاري تحميل السجل...</div>
    </div>
  `;

  modal.classList.add('show');

  try {
    // ✅ Fetch wallet transactions using wallet_id
    const res = await fetch(`elos-db://wallet-transactions?wallet_id=${walletId}&wallet_type=${walletType}`);
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();
    const walletTransactions = data.transactions || data || [];

    if (walletTransactions.length === 0) {
      listContainer.innerHTML = `
        <div class="history-empty">
          <div class="history-empty-icon">📋</div>
          <div>لا توجد معاملات في هذه المحفظة</div>
        </div>
      `;
      return;
    }

    // Render transactions
    listContainer.innerHTML = walletTransactions.map(t => {
      const isIncome = ['deposit', 'sale', 'transfer_in', 'client_payment'].includes(t.type);
      const iconInfo = getHistoryIcon(t.type, isIncome);

      return `
        <div class="history-item">
          <div class="history-icon ${iconInfo.class}">${iconInfo.icon}</div>
          <div class="history-content">
            <div class="history-title">${getHistoryTitle(t.type)}</div>
            <div class="history-desc">${escapeHtml(t.description || safeCategoryLabel(t.category) || '-')}</div>
          </div>
          <div class="history-amount ${isIncome ? 'positive' : 'negative'}">
            ${isIncome ? '+' : '-'}${fmtMoney(Number(t.amount || 0), { abbrev: false })}
            <div class="history-date">${formatDateShort(t.created_at)}</div>
          </div>
        </div>
      `;
    }).join('');

  } catch (error) {
    Logger.error('Error loading wallet history:', error);
    listContainer.innerHTML = `
      <div class="history-empty">
        <div class="history-empty-icon">❌</div>
        <div>فشل في تحميل السجل</div>
      </div>
    `;
  }
}

function closeWalletHistoryModal() {
  document.getElementById('walletHistoryModal').classList.remove('show');
}

function getHistoryIcon(type, isIncome) {
  const icons = {
    'deposit': { icon: '📥', class: 'deposit' },
    'withdrawal': { icon: '📤', class: 'withdraw' },
    'sale': { icon: '🧾', class: 'sale' },
    'purchase': { icon: '🛒', class: 'purchase' },
    'transfer_in': { icon: '⬅️', class: 'transfer-in' },
    'transfer_out': { icon: '➡️', class: 'transfer-out' },
    'expense': { icon: '💸', class: 'withdraw' },
    'client_payment': { icon: '💰', class: 'deposit' },
    'supplier_payment': { icon: '💸', class: 'withdraw' }
  };
  return icons[type] || { icon: '📝', class: isIncome ? 'deposit' : 'withdraw' };
}

function getHistoryTitle(type) {
  return safeTypeLabel(type);
}

function onTransferFromChange() {
  const fromWalletType = document.getElementById('transferFrom').value;
  const fromWalletIdSelect = document.getElementById('transferFromWalletId');
  const fromWalletId = fromWalletIdSelect && fromWalletIdSelect.value ? parseInt(fromWalletIdSelect.value) : null;
  const hint = document.getElementById('fromWalletBalance');

  // ✅ إذا كان wallet_id محدداً، استخدم الرصيد الفردي
  if (fromWalletId && individualWalletBalances.length > 0) {
    const wallet = individualWalletBalances.find(w => w.id == fromWalletId);
    if (wallet) {
      const balance = Number(wallet.balance || 0);
      hint.textContent = `💰 الرصيد المتاح: ${fmtMoney(balance, { abbrev: false })}`;
      hint.className = 'wallet-balance-hint show';
      updateTransferSummary();
      return;
    }
  }

  // النظام القديم: استخدام wallet_type فقط (للتوافق العكسي)
  if (fromWalletType && WALLET_CONFIG[fromWalletType]) {
    const balance = walletBalances[fromWalletType] || 0;
    hint.textContent = `💰 الرصيد المتاح: ${fmtMoney(balance, { abbrev: false })}`;
    hint.className = 'wallet-balance-hint show';
  } else {
    hint.className = 'wallet-balance-hint';
  }

  updateTransferSummary();
}

function onTransferToChange() {
  const toWalletType = document.getElementById('transferTo').value;
  const toWalletIdSelect = document.getElementById('transferToWalletId');
  const toWalletId = toWalletIdSelect && toWalletIdSelect.value ? parseInt(toWalletIdSelect.value) : null;
  const hint = document.getElementById('toWalletBalance');

  // ✅ إذا كان wallet_id محدداً، استخدم الرصيد الفردي
  if (toWalletId && individualWalletBalances.length > 0) {
    const wallet = individualWalletBalances.find(w => w.id == toWalletId);
    if (wallet) {
      const balance = Number(wallet.balance || 0);
      hint.textContent = `💰 الرصيد الحالي: ${fmtMoney(balance, { abbrev: false })}`;
      hint.className = 'wallet-balance-hint show';
      updateTransferSummary();
      return;
    }
  }

  // النظام القديم: استخدام wallet_type فقط (للتوافق العكسي)
  if (toWalletType && WALLET_CONFIG[toWalletType]) {
    const balance = walletBalances[toWalletType] || 0;
    hint.textContent = `💰 الرصيد الحالي: ${fmtMoney(balance, { abbrev: false })}`;
    hint.className = 'wallet-balance-hint show';
  } else {
    hint.className = 'wallet-balance-hint';
  }

  updateTransferSummary();
}

function updateTransferSummary() {
  const fromWalletType = document.getElementById('transferFrom').value;
  const fromWalletIdSelect = document.getElementById('transferFromWalletId');
  const fromWalletId = fromWalletIdSelect && fromWalletIdSelect.value ? parseInt(fromWalletIdSelect.value) : null;
  
  const toWalletType = document.getElementById('transferTo').value;
  const toWalletIdSelect = document.getElementById('transferToWalletId');
  const toWalletId = toWalletIdSelect && toWalletIdSelect.value ? parseInt(toWalletIdSelect.value) : null;
  
  const summary = document.getElementById('transferSummary');

  // ✅ التحقق من أن المحفظتين مختلفتين
  const walletsMatch = (fromWalletId && toWalletId && fromWalletId === toWalletId) || 
                       (!fromWalletId && !toWalletId && fromWalletType === toWalletType);
  
  if ((fromWalletType || fromWalletId) && (toWalletType || toWalletId) && !walletsMatch) {
    // ✅ جلب أسماء المحافظ الفعلية
    let fromWalletName = '-';
    let toWalletName = '-';
    
    if (fromWalletId && paymentWallets.length > 0) {
      const wallet = paymentWallets.find(w => w.id == fromWalletId);
      if (wallet) fromWalletName = wallet.name;
    } else if (fromWalletType) {
      fromWalletName = WALLET_CONFIG[fromWalletType]?.name || '-';
    }
    
    if (toWalletId && paymentWallets.length > 0) {
      const wallet = paymentWallets.find(w => w.id == toWalletId);
      if (wallet) toWalletName = wallet.name;
    } else if (toWalletType) {
      toWalletName = WALLET_CONFIG[toWalletType]?.name || '-';
    }
    
    document.getElementById('transferFromName').textContent = fromWalletName;
    document.getElementById('transferToName').textContent = toWalletName;
    summary.style.display = 'block';
  } else {
    summary.style.display = 'none';
  }
}

async function confirmTransfer() {
  const fromWalletType = document.getElementById('transferFrom').value;
  const fromWalletIdSelect = document.getElementById('transferFromWalletId');
  const fromWalletId = fromWalletIdSelect && fromWalletIdSelect.value ? parseInt(fromWalletIdSelect.value) : null;
  
  const toWalletType = document.getElementById('transferTo').value;
  const toWalletIdSelect = document.getElementById('transferToWalletId');
  const toWalletId = toWalletIdSelect && toWalletIdSelect.value ? parseInt(toWalletIdSelect.value) : null;
  
  const amount = Number(document.getElementById('transferAmount').value || 0);
  const description = document.getElementById('transferDescription').value.trim();

  // Validations
  if (!fromWalletType && !fromWalletId) {
    showToast('الرجاء اختيار المحفظة المصدر', 'error');
    return;
  }

  if (!toWalletType && !toWalletId) {
    showToast('الرجاء اختيار المحفظة الهدف', 'error');
    return;
  }

  // ✅ التحقق من أن المحفظتين مختلفتين
  const walletsMatch = (fromWalletId && toWalletId && fromWalletId === toWalletId) || 
                       (!fromWalletId && !toWalletId && fromWalletType === toWalletType);
  if (walletsMatch) {
    showToast('لا يمكن التحويل لنفس المحفظة', 'error');
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    return;
  }

  // ✅ جلب أسماء المحافظ الفعلية للرسائل
  let fromWalletName = '-';
  let toWalletName = '-';
  let fromWalletBalance = 0;
  
  if (fromWalletId && paymentWallets.length > 0) {
    const wallet = paymentWallets.find(w => w.id == fromWalletId);
    if (wallet) {
      fromWalletName = wallet.name;
      // جلب الرصيد الفردي
      if (individualWalletBalances.length > 0) {
        const walletBalance = individualWalletBalances.find(w => w.id == fromWalletId);
        if (walletBalance) fromWalletBalance = Number(walletBalance.balance || 0);
      }
    }
  } else if (fromWalletType) {
    fromWalletName = WALLET_CONFIG[fromWalletType]?.name || '-';
    fromWalletBalance = walletBalances[fromWalletType] || 0;
  }
  
  if (toWalletId && paymentWallets.length > 0) {
    const wallet = paymentWallets.find(w => w.id == toWalletId);
    if (wallet) toWalletName = wallet.name;
  } else if (toWalletType) {
    toWalletName = WALLET_CONFIG[toWalletType]?.name || '-';
  }

  // Check balance
  if (amount > fromWalletBalance) {
    showToast(`❌ رصيد ${fromWalletName} غير كافي (${fmtMoney(fromWalletBalance, { abbrev: false })})`, 'error');
    return;
  }

  try {
    // ✅ [المرحلة 1.2] تحويل ذرّي مربوط — طلب واحد ينشئ الـ leg-تين معاً
    // (بدل طلبين منفصلين كانوا ممكن يسيبوا نص تحويل لو فشل التاني).
    const transferBody = {
      from_wallet_type: fromWalletType,
      from_wallet_id: fromWalletId,
      to_wallet_type: toWalletType,
      to_wallet_id: toWalletId,
      amount: amount,
      description: description
    };
    let res = await fetch('elos-db://safe-transfer-add', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(transferBody)
    });

    if (!res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.duplicate) {
        // ✅ FIX: confirm() الأصلي في Electron بيجمّد خانات الكتابة بعد إغلاقه
        const proceed = typeof showConfirm === 'function' ? await showConfirm('⚠️ تم اكتشاف معاملة تحويل مشابهة خلال آخر 5 دقائق.\n\nهل تريد الاستمرار في إنشاء هذه المعاملة؟', 'استمرار', 'إلغاء', 'warning') : true;
        if (!proceed) return;
        transferBody.skip_duplicate_check = true;
        res = await fetch('elos-db://safe-transfer-add', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(transferBody)
        });
        if (!res.ok) throw new Error(await res.text());
      } else {
        throw new Error((data && data.error) || 'فشل في إنشاء التحويل');
      }
    }

    closeTransferModal();
    await loadBalance();
    await loadTransactions();
    initCharts();
    notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

    showToast(`✅ تم تحويل ${fmtMoney(amount, { abbrev: false })} من ${fromWalletName} إلى ${toWalletName}`, 'success');

  } catch (error) {
    Logger.error('Transfer error:', error);
    showToast('❌ خطأ في التحويل: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════
// 🪟 Modals - Transactions
// ═══════════════════════════════════════
function openTransactionsModal() {
  document.getElementById('transactionsModal').classList.add('show');
  loadModalTransactions(true);
}

function closeTransactionsModal() {
  document.getElementById('transactionsModal').classList.remove('show');
}

// ✅ إظهار/إخفاء زر "تحميل المزيد" بشكل قاطع (display + visibility + hidden)
function setLoadMoreVisible(show) {
  const btn = document.getElementById('txnLoadMoreBtn');
  if (!btn) return;
  if (show) { btn.style.display = 'inline-block'; btn.style.visibility = 'visible'; btn.hidden = false; }
  else { btn.style.display = 'none'; btn.style.visibility = 'hidden'; btn.hidden = true; }
}

// ═══════════════════════════════════════
// 📄 [المرحلة 3] تحميل معاملات المودال بـ pagination من السيرفر
// ═══════════════════════════════════════
async function loadModalTransactions(reset) {
  if (modalTxnLoading) return;
  modalTxnLoading = true;
  if (reset) {
    modalTxnPage = 1; modalTxnRows = [];
    selectedTxnIds.clear();
    const sa = document.getElementById('txnSelectAll'); if (sa) sa.checked = false;
  }

  try {
    const typeFilter = document.getElementById('typeFilter')?.value || '';
    const dateFrom = document.getElementById('dateFromFilter')?.value || '';
    const dateTo = document.getElementById('dateToFilter')?.value || '';
    const searchQuery = document.getElementById('searchFilter')?.value?.trim() || '';

    const params = [`page=${modalTxnPage}`, `limit=${MODAL_TXN_PAGE_SIZE}`];
    if (typeFilter) params.push(`type=${encodeURIComponent(typeFilter)}`);
    if (dateFrom) params.push(`from=${encodeURIComponent(dateFrom)}`);
    if (dateTo) params.push(`to=${encodeURIComponent(dateTo)}`);
    if (searchQuery) params.push(`search=${encodeURIComponent(searchQuery)}`);

    const res = await fetch('elos-db://safe-transactions?' + params.join('&'));
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    // ✅ متين ضد شكل الرد: object فيه pagination أو array عادي (لو السيرفر قديم)
    const isPaged = data && !Array.isArray(data) && data.pagination;
    const rows = Array.isArray(data) ? data : (data.transactions || []);
    modalTxnRows = reset ? rows : modalTxnRows.concat(rows);
    const total = isPaged ? data.pagination.total : modalTxnRows.length;
    modalTxnHasNext = isPaged ? !!data.pagination.has_next : false;
    // ✅ احتياط: لو حمّلنا كل الصفوف (أو مفيش pagination) نخفي الزر بأي حال
    if (modalTxnRows.length >= total) modalTxnHasNext = false;

    renderTransactionsTable();

    // عدّاد الإجمالي + زر "تحميل المزيد"
    const totalEl = document.getElementById('txnModalTotal');
    if (totalEl) totalEl.textContent = `${modalTxnRows.length} من ${total}`;
    setLoadMoreVisible(modalTxnHasNext);
  } catch (error) {
    Logger.error('Error loading modal transactions:', error);
    showToast('خطأ في تحميل المعاملات', 'error');
  } finally {
    modalTxnLoading = false;
  }
}

function loadMoreModalTransactions() {
  if (!modalTxnHasNext || modalTxnLoading) return;
  modalTxnPage++;
  loadModalTransactions(false);
}

let _modalTxnSearchTimer = null;
function debouncedLoadModalTransactions() {
  clearTimeout(_modalTxnSearchTimer);
  _modalTxnSearchTimer = setTimeout(() => loadModalTransactions(true), 300);
}

// ═══════════════════════════════════════
// ☑️ [المرحلة 4] تحديد جماعي + تصدير + حذف جماعي
// ═══════════════════════════════════════
let selectedTxnIds = new Set();

function onTxnSelectChange(id, checked) {
  if (checked) selectedTxnIds.add(id); else selectedTxnIds.delete(id);
  updateTxnBulkBar();
}
function toggleSelectAllTxns(cb) {
  if (cb.checked) modalTxnRows.forEach(t => selectedTxnIds.add(t.id));
  else modalTxnRows.forEach(t => selectedTxnIds.delete(t.id));
  document.querySelectorAll('.txn-select').forEach(el => { el.checked = cb.checked; });
  updateTxnBulkBar();
}
function clearTxnSelection() {
  selectedTxnIds.clear();
  document.querySelectorAll('.txn-select').forEach(el => { el.checked = false; });
  const sa = document.getElementById('txnSelectAll'); if (sa) sa.checked = false;
  updateTxnBulkBar();
}
function updateTxnBulkBar() {
  const count = selectedTxnIds.size;
  const bar = document.getElementById('txnBulkBar');
  if (bar) bar.style.display = count > 0 ? 'flex' : 'none';
  const countEl = document.getElementById('txnBulkCount');
  if (countEl) countEl.textContent = `${count} محدد`;
  const delBtn = document.getElementById('txnBulkDeleteBtn');
  if (delBtn) delBtn.style.display = isAdminUser() ? 'inline-block' : 'none';
}

function _walletNameOf(t) {
  if (t.wallet_id && paymentWallets.length > 0) {
    const w = paymentWallets.find(x => x.id == t.wallet_id);
    if (w) return w.name;
  }
  if (t.wallet_type && WALLET_CONFIG[t.wallet_type]) return WALLET_CONFIG[t.wallet_type].name;
  return '-';
}
function _csvCell(v) {
  const s = (v == null ? '' : String(v)).replace(/"/g, '""');
  return `"${s}"`;
}
function _downloadCSV(rows, filename) {
  const headers = ['النوع', 'المبلغ', 'الفئة', 'الوصف', 'المحفظة', 'التاريخ'];
  const lines = [headers.map(_csvCell).join(',')];
  rows.forEach(t => {
    lines.push([
      getTypeLabel(t.type), Number(t.amount || 0), safeCategoryLabel(t.category) || '',
      t.description || '', _walletNameOf(t), formatDate(t.created_at)
    ].map(_csvCell).join(','));
  });
  const csv = '﻿' + lines.join('\r\n'); // BOM لدعم العربي في Excel
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 100);
}

async function exportTransactionsCSV(selectedOnly) {
  try {
    let rows;
    if (selectedOnly) {
      rows = modalTxnRows.filter(t => selectedTxnIds.has(t.id));
      if (!rows.length) { showToast('لم تحدد أي معاملة', 'error'); return; }
    } else {
      const typeFilter = document.getElementById('typeFilter')?.value || '';
      const dateFrom = document.getElementById('dateFromFilter')?.value || '';
      const dateTo = document.getElementById('dateToFilter')?.value || '';
      const searchQuery = document.getElementById('searchFilter')?.value?.trim() || '';
      const params = [];
      if (typeFilter) params.push(`type=${encodeURIComponent(typeFilter)}`);
      if (dateFrom) params.push(`from=${encodeURIComponent(dateFrom)}`);
      if (dateTo) params.push(`to=${encodeURIComponent(dateTo)}`);
      if (searchQuery) params.push(`search=${encodeURIComponent(searchQuery)}`);
      const url = 'elos-db://safe-transactions' + (params.length ? '?' + params.join('&') : '');
      const res = await fetch(url);
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      rows = Array.isArray(data) ? data : (data.transactions || []);
      if (!rows.length) { showToast('لا توجد معاملات للتصدير', 'error'); return; }
    }
    const stamp = localDateStr();
    _downloadCSV(rows, `معاملات-الخزينة-${stamp}.csv`);
    showToast(`✅ تم تصدير ${rows.length} معاملة`, 'success');
  } catch (err) {
    Logger.error('Export CSV error:', err);
    showToast('❌ خطأ في التصدير: ' + err.message, 'error');
  }
}

async function deleteSelectedTransactions() {
  const ids = Array.from(selectedTxnIds);
  if (!ids.length) return;
  const okBulkDel = typeof showConfirm === 'function' ? await showConfirm(`هل أنت متأكد من حذف ${ids.length} معاملة؟ لا يمكن التراجع.`, 'حذف', 'إلغاء', 'danger') : true;
  if (!okBulkDel) return;
  try {
    const res = await fetch('elos-db://safe-transactions-bulk-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, deleted_by: window._currentUsername || window.currentUser?.username || 'user' })
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      throw new Error(e.error || 'فشل الحذف الجماعي');
    }
    const data = await res.json();
    clearTxnSelection();
    showToast(`✅ تم حذف ${data.deleted} معاملة`, 'success');
    await loadTransactions();
    await loadBalance();
    loadModalTransactions(true);
    calculateStats(); initCharts();
    notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية
  } catch (err) {
    Logger.error('Bulk delete error:', err);
    showToast('❌ ' + err.message, 'error');
  }
}

// ═══════════════════════════════════════
// 🪟 Modals - Shift Closings
// ═══════════════════════════════════════
function openShiftClosingsModal() {
  document.getElementById('shiftClosingsModal').classList.add('show');
}

function closeShiftClosingsModal() {
  document.getElementById('shiftClosingsModal').classList.remove('show');
}

async function openShiftDetails(shiftId) {
  const grid = document.getElementById('shiftDetailsGrid');
  const invoicesEl = document.getElementById('shiftDetailsInvoices');

  invoicesEl.innerHTML = '<p class="loading-text">جاري تحميل التفاصيل...</p>';
  grid.innerHTML = '';

  document.getElementById('shiftDetailsModal').classList.add('show');

  let shift = shiftClosings.find(s => s.id === shiftId);
  let invoices = [];
  let transfersOutTotal = 0;
  let transferCommissionsTotal = 0;
  let transfersDetails = [];
  let computedTotalToSafe = null;
  let safeWithdrawsTotal = 0;
  let returnsTotal = 0;
  let clientPaymentsTotal = 0;

  try {
    const res = await fetch(`elos-db://shift-closings/${shiftId}/details`);
    if (res.ok) {
      const data = await res.json();
      shift = data.shift;
      invoices = data.invoices || [];
      transfersOutTotal = Number(data.transfers_out_total || 0);
      transferCommissionsTotal = Number(data.transfer_commissions_total || 0);
      transfersDetails = data.transfers_details || [];
      computedTotalToSafe = data.computed_total_to_safe != null ? Number(data.computed_total_to_safe) : null;
      safeWithdrawsTotal = Number(data.safe_withdraws_total || 0);
      returnsTotal = Number(data.returns_total || 0);
      clientPaymentsTotal = Number(data.client_payments_total || 0);
    }
  } catch (e) {
    Logger.warn('Shift details API failed, using local data', e);
  }

  if (!shift) {
    invoicesEl.innerHTML = '<p class="danger">لم يتم العثور على بيانات التقفيل.</p>';
    return;
  }

  const hasInvoices = invoices.length > 0;
  const hasTransfers = transfersDetails.length > 0;

  if (!hasInvoices && !hasTransfers) {
    invoicesEl.innerHTML = '<p class="text-secondary">لا توجد فواتير أو تحويلات في نطاق هذا الشفت.</p>';
  } else {
    const transferTypeNames = {
      'vodafone_cash': 'فودافون كاش',
      'etisalat_cash': 'اتصالات كاش',
      'orange_cash': 'اورنج كاش',
      'we_pay': 'وي باي',
      'instapay': 'انستاباي',
      'other': 'أخرى'
    };

    // بناء التبويبات
    let tabsHtml = '<div class="shift-details-tabs">';

    if (hasInvoices) {
      tabsHtml += `<button class="shift-tab active" onclick="switchShiftTab(this, 'invoicesPanel')">🧾 الفواتير (${invoices.length})</button>`;
    }
    if (hasTransfers) {
      tabsHtml += `<button class="shift-tab ${!hasInvoices ? 'active' : ''}" onclick="switchShiftTab(this, 'transfersPanel')">💱 التحويلات (${transfersDetails.length})</button>`;
    }
    tabsHtml += '</div>';

    // محتوى الفواتير
    let invoicesPanel = '';
    if (hasInvoices) {
      invoicesPanel = `
        <div id="invoicesPanel" class="shift-tab-panel" style="display: block;">
          <table>
            <thead>
              <tr>
                <th>رقم الفاتورة</th>
                <th>المحتوى</th>
                <th>الإجمالي</th>
                <th>الربح</th>
              </tr>
            </thead>
            <tbody>
              ${invoices.map(inv => `
                <tr>
                  <td>${escapeHtml(inv.invoice_number)}</td>
                  <td>${escapeHtml(inv.items_summary || '-')}</td>
                  <td>${fmt(inv.total)}</td>
                  <td class="inv-profit">${fmt(inv.profit)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    // محتوى التحويلات
    let transfersPanel = '';
    if (hasTransfers) {
      transfersPanel = `
        <div id="transfersPanel" class="shift-tab-panel" style="display: ${!hasInvoices ? 'block' : 'none'};">
          <table>
            <thead>
              <tr>
                <th>النوع</th>
                <th>العميل</th>
                <th>المبلغ</th>
                <th>العمولة</th>
              </tr>
            </thead>
            <tbody>
              ${transfersDetails.map(tr => `
                <tr>
                  <td>${transferTypeNames[tr.transfer_type] || tr.transfer_type || '-'}${tr.direction === 'withdraw' ? ' (سحب)' : ' (إيداع)'}</td>
                  <td>${escapeHtml(tr.customer_name || tr.customer_phone || '-')}</td>
                  <td>${fmt(Number(tr.transfer_amount || 0))}</td>
                  <td class="inv-profit">${fmt(Number(tr.commission || 0))}</td>
                </tr>
              `).join('')}
              <tr style="font-weight: bold; border-top: 2px solid var(--border);">
                <td colspan="2">الإجمالي (${transfersDetails.length} تحويل)</td>
                <td>${fmt(transfersDetails.reduce((s, t) => s + Number(t.transfer_amount || 0), 0))}</td>
                <td class="inv-profit">${fmt(transferCommissionsTotal)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      `;
    }

    invoicesEl.innerHTML = tabsHtml + invoicesPanel + transfersPanel;
  }

  const diff = Number(shift.cash_difference || 0);
  let diffClass = '';
  if (diff > 0) diffClass = 'success';
  else if (diff < 0) diffClass = 'danger';
  const cashierName = shift.closed_by || 'غير محدد';

  grid.innerHTML = `
    <div class="shift-summary-item">
      <div class="shift-summary-label">📅 تاريخ التقفيل</div>
      <div class="shift-summary-value">${formatDate(shift.closed_at)}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">👤 الكاشير</div>
      <div class="shift-summary-value" style="color: var(--warning); font-weight: 700;">${escapeHtml(cashierName)}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">🧾 عدد المبيعات</div>
      <div class="shift-summary-value">${shift.sales_count || 0}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">💵 مبيعات نقدي</div>
      <div class="shift-summary-value success">${Number(shift.sales_cash || 0).toLocaleString()}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">💳 مبيعات بطاقة</div>
      <div class="shift-summary-value">${Number(shift.sales_card || 0).toLocaleString()}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">🏦 مبيعات تحويل</div>
      <div class="shift-summary-value">${Number(shift.sales_transfer || 0).toLocaleString()}</div>
    </div>
    ${safeWithdrawsTotal > 0 ? `
    <div class="shift-summary-item">
      <div class="shift-summary-label">🏦 سحب من الخزينة</div>
      <div class="shift-summary-value" style="color: var(--info);">${Number(safeWithdrawsTotal).toLocaleString()}</div>
    </div>
    ` : ''}
    ${returnsTotal > 0 ? `
    <div class="shift-summary-item">
      <div class="shift-summary-label">🔄 مرتجعات</div>
      <div class="shift-summary-value danger">-${Number(returnsTotal).toLocaleString()}</div>
    </div>
    ` : ''}
    ${clientPaymentsTotal > 0 ? `
    <div class="shift-summary-item">
      <div class="shift-summary-label">💰 تحصيلات عملاء</div>
      <div class="shift-summary-value success">${Number(clientPaymentsTotal).toLocaleString()}</div>
    </div>
    ` : ''}
    <div class="shift-summary-item">
      <div class="shift-summary-label">📥 إيداعات يدوية</div>
      <div class="shift-summary-value success">${Number(shift.deposits_total || 0).toLocaleString()}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">📤 المسحوبات</div>
      <div class="shift-summary-value danger">${Number(shift.withdraws_total || 0).toLocaleString()}</div>
    </div>
    ${transfersOutTotal > 0 ? `
    <div class="shift-summary-item">
      <div class="shift-summary-label">💱 تحويلات من الدرج</div>
      <div class="shift-summary-value" style="color: var(--warning);">${Number(transfersOutTotal).toLocaleString()}</div>
    </div>
    ` : ''}
    ${transferCommissionsTotal > 0 ? `
    <div class="shift-summary-item">
      <div class="shift-summary-label">💰 عمولات تحويلات</div>
      <div class="shift-summary-value success">${Number(transferCommissionsTotal).toLocaleString()}</div>
    </div>
    ` : ''}
    <div class="shift-summary-item">
      <div class="shift-summary-label">💰 المتوقع في الدرج</div>
      <div class="shift-summary-value">${Number(shift.expected_cash || 0).toLocaleString()}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">💵 الفعلي في الدرج</div>
      <div class="shift-summary-value">${Number(shift.actual_cash || 0).toLocaleString()}</div>
    </div>
    <div class="shift-summary-item">
      <div class="shift-summary-label">📊 الفرق</div>
      <div class="shift-summary-value ${diffClass}">${diff >= 0 ? '+' : ''}${diff.toLocaleString()}</div>
    </div>
    <div class="shift-summary-item" style="grid-column: span 2;">
      <div class="shift-summary-label">🏦 إجمالي للخزنة</div>
      <div class="shift-summary-value success" style="font-size: 32px;">${(computedTotalToSafe != null ? computedTotalToSafe : Number(shift.total_to_safe || 0)).toLocaleString()}</div>
    </div>
    ${shift.notes ? `
      <div class="shift-summary-item" style="grid-column: span 2;">
        <div class="shift-summary-label">📝 ملاحظات</div>
        <div class="shift-summary-value" style="font-size: 14px;">${escapeHtml(shift.notes)}</div>
      </div>
    ` : ''}
  `;
}

function closeShiftDetailsModal() {
  document.getElementById('shiftDetailsModal').classList.remove('show');
}

function switchShiftTab(btn, panelId) {
  // إزالة active من كل التبويبات
  btn.parentElement.querySelectorAll('.shift-tab').forEach(t => t.classList.remove('active'));
  btn.classList.add('active');
  // إخفاء كل الأقسام وإظهار المطلوب
  btn.parentElement.parentElement.querySelectorAll('.shift-tab-panel').forEach(p => p.style.display = 'none');
  const panel = document.getElementById(panelId);
  if (panel) panel.style.display = 'block';
}

// ═══════════════════════════════════════
// 📊 Reports - التقارير الاحترافية
// ═══════════════════════════════════════

// Daily Report
// ═══════════════════════════════════════════════════════════════════
// 📅 التقرير اليومي — من تجميعات السيرفر (Phase 3)
// ═══════════════════════════════════════════════════════════════════
// كان بيتحسب من مصفوفة `transactions` (سقف 1,000 صف) وبدلالة رابعة
// لـ«مصروفات». دلوقتي `safe-report` بنفس شظية الكروت والرصيد.
// وكل تقرير **بيعلن فترته** صراحة في العنوان — كانت الفترة ضمنية.
async function generateDailyReport() {
  const todayStr = localDateStr();
  try {
    const [repRes, listRes] = await Promise.all([
      fetch(`elos-db://safe-report?from=${todayStr}&to=${todayStr}&group=category`),
      fetch(`elos-db://safe-transactions?from=${todayStr}&to=${todayStr}&page=1&limit=10`)
    ]);
    if (!repRes.ok) throw new Error(await repRes.text());
    const rep = await repRes.json();
    const listData = listRes.ok ? await listRes.json() : { transactions: [] };
    const todayTx = Array.isArray(listData) ? listData : (listData.transactions || []);

    const deposits = rep.totals.in;
    const expensesOnly = rep.totals.expenses;
    // مسحوبات = كل الخارج ناقص اللي اتحسب مصروف
    const withdrawals = Math.max(0, rep.totals.out - expensesOnly);
    const purchases = (rep.outflow_by_category || [])
      .filter(r => /مشتريات|purchase/i.test(r.category))
      .reduce((s, r) => s + (Number(r.total) || 0), 0);
    const net = rep.totals.net;
    const count = rep.totals.count;

    document.getElementById('dailyReportDate').textContent = todayStr;
    document.getElementById('dailyDepositsTotal').textContent = deposits.toLocaleString();
    document.getElementById('dailyExpensesTotal').textContent = expensesOnly.toLocaleString();
    const dailyWithdrawalsEl = document.getElementById('dailyWithdrawalsTotal');
    const dailyPurchasesEl = document.getElementById('dailyPurchasesTotal');
    if (dailyWithdrawalsEl) dailyWithdrawalsEl.textContent = withdrawals.toLocaleString();
    if (dailyPurchasesEl) dailyPurchasesEl.textContent = purchases.toLocaleString();
    document.getElementById('dailyNetTotal').textContent = (net >= 0 ? '+' : '') + net.toLocaleString();
    document.getElementById('dailyTxCount').textContent = count;
    document.getElementById('dailyCurrentBalance').textContent = fmtMoney(safeCurrentBalance, { abbrev: false });

    const netEl = document.getElementById('dailyNetTotal');
    netEl.style.color = net > 0 ? 'var(--success)' : (net < 0 ? 'var(--danger)' : 'var(--text-primary)');

    // 💸 «راحت فين النهاردة؟» — تفكيك كل الخارج بالفئة. مجموع البنود
    //    هنا = «مصروفات + مسحوبات» في الكروت فوق **بالمليم**، لأن
    //    الاتنين من نفس الاستعلام.
    const outEl = document.getElementById('dailyOutflowBreakdown');
    if (outEl) {
      const rows = rep.outflow_by_category || [];
      if (!rows.length) {
        outEl.innerHTML = '<div class="empty-state" style="padding:16px;"><div>مفيش فلوس خرجت النهاردة</div></div>';
      } else {
        const max = Math.max(...rows.map(r => Number(r.total) || 0), 1);
        outEl.innerHTML = rows.map(r => {
          const amt = Number(r.total) || 0;
          const pct = Math.round((amt / max) * 100);
          const tag = r.is_expense ? 'مصروف' : 'سحب';
          return `
          <div class="report-category-item">
            <div style="flex:1;">
              <div class="report-category-name">
                <span>${r.is_expense ? '🧾' : '🏧'}</span>
                <span>${escapeHtml(safeSubTypeLabel(r.category))}</span>
                <span style="font-size:10.5px;color:var(--text-secondary);">· ${tag} · ${r.count} حركة</span>
              </div>
              <div class="report-category-bar" style="width:${pct}%;"></div>
            </div>
            <div class="report-category-amount">${fmtMoney(amt, { abbrev: false })}</div>
          </div>`;
        }).join('');
      }
    }

    const listEl = document.getElementById('dailyTransactionsList');
    if (!todayTx.length) {
      listEl.innerHTML = '<div class="empty-state"><div class="empty-state-icon">💰</div><div>لا توجد معاملات اليوم</div></div>';
    } else {
      listEl.innerHTML = todayTx.map(t => {
        const isInternalTransfer = t.type === 'transfer' || t.sub_type === 'internal_transfer';
        const isIncome = !isInternalTransfer && ['deposit', 'sale'].includes(t.type);
        const amountClass = isInternalTransfer ? 'transfer' : (isIncome ? 'positive' : 'negative');
        const sign = isInternalTransfer ? '↔' : (isIncome ? '+' : '-');
        return `
        <div class="report-tx-item">
          <div class="report-tx-info">
            <div class="report-tx-category">${escapeHtml(safeCategoryLabel(t.category) || getTypeLabel(t.type))}</div>
            <div class="report-tx-time">${formatDateShort(t.created_at)}</div>
          </div>
          <div class="report-tx-amount ${amountClass}">${sign}${Number(t.amount || 0).toLocaleString()}</div>
        </div>`;
      }).join('');
    }

    document.getElementById('dailyReportModal').classList.add('show');
  } catch (e) {
    Logger.error('[SAFE] daily report error:', e);
    showToast('فشل تحميل التقرير اليومي', 'error');
  }
}

function closeDailyReportModal() {
  document.getElementById('dailyReportModal').classList.remove('show');
}

// Monthly Report
// ═══════════════════════════════════════════════════════════════════
// 🗓️ التقرير الشهري — من تجميعات السيرفر (Phase 3)
// ═══════════════════════════════════════════════════════════════════
// ده كان **أخطر مستهلك** لسقف الألف صف: الشهر المزدحم بيتجاوز الألف
// بسهولة، فالتقرير كان بيعرض رقمًا أقل من الحقيقة من غير أي تحذير.
// اتقاس في بيئة الفحص: على 1,211 صف الحساب من الصفوف قال 10,000
// والحقيقة 12,530.
async function generateMonthlyReport() {
  const now = new Date();
  const monthStart = localDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
  const today = localDateStr(now);
  try {
    const res = await fetch(`elos-db://safe-report?from=${monthStart}&to=${today}&group=category`);
    if (!res.ok) throw new Error(await res.text());
    const rep = await res.json();

    const deposits = rep.totals.in;
    const expensesOnly = rep.totals.expenses;
    const withdrawals = Math.max(0, rep.totals.out - expensesOnly);
    const purchases = (rep.outflow_by_category || [])
      .filter(r => /مشتريات|purchase/i.test(r.category))
      .reduce((s, r) => s + (Number(r.total) || 0), 0);
    const net = rep.totals.net;

    // 🗓️ التقرير بيعلن فترته صراحة — كانت ضمنية («الشهر» من غير ما يقول
    //    من إمتى لإمتى)، فمستحيل المستخدم يتأكد إن الرقم ده لأنهي مدى.
    document.getElementById('monthlyReportDate').textContent =
      now.toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' }) +
      ` (${rep.period.from} ← ${rep.period.to})`;
    document.getElementById('monthlyDepositsTotal').textContent = deposits.toLocaleString();
    document.getElementById('monthlyExpensesTotal').textContent = expensesOnly.toLocaleString();
    const mw = document.getElementById('monthlyWithdrawalsTotal');
    const mp = document.getElementById('monthlyPurchasesTotal');
    if (mw) mw.textContent = withdrawals.toLocaleString();
    if (mp) mp.textContent = purchases.toLocaleString();
    document.getElementById('monthlyNetTotal').textContent = (net >= 0 ? '+' : '') + net.toLocaleString();
    document.getElementById('monthlyTxCount').textContent = rep.totals.count;
    document.getElementById('monthlyCurrentBalance').textContent = fmtMoney(safeCurrentBalance, { abbrev: false });

    const netEl = document.getElementById('monthlyNetTotal');
    netEl.style.color = net > 0 ? 'var(--success)' : (net < 0 ? 'var(--danger)' : 'var(--text-primary)');

    const top = (rep.expenses_by_category || []).slice(0, 5);
    const maxAmount = top.length ? Number(top[0].total) || 1 : 1;
    const categoriesEl = document.getElementById('monthlyTopCategories');
    if (!top.length) {
      categoriesEl.innerHTML = '<div class="empty-state" style="padding: 20px;"><div>لا توجد مصروفات هذا الشهر</div></div>';
    } else {
      categoriesEl.innerHTML = top.map(r => {
        const amt = Number(r.total) || 0;
        const percentage = Math.round((amt / maxAmount) * 100);
        return `
        <div class="report-category-item">
          <div style="flex: 1;">
            <div class="report-category-name">
              <span>🏷️</span>
              <span>${escapeHtml(safeSubTypeLabel(r.category))}</span>
            </div>
            <div class="report-category-bar" style="width: ${percentage}%;"></div>
          </div>
          <div class="report-category-amount">${fmtMoney(amt, { abbrev: false })}</div>
        </div>`;
      }).join('');
    }

    document.getElementById('monthlyReportModal').classList.add('show');
  } catch (e) {
    Logger.error('[SAFE] monthly report error:', e);
    showToast('فشل تحميل التقرير الشهري', 'error');
  }
}

function closeMonthlyReportModal() {
  document.getElementById('monthlyReportModal').classList.remove('show');
}

// Shift Report
function generateShiftReport() {
  if (!shiftClosings || shiftClosings.length === 0) {
    showToast('لا توجد تقفيلات حالياً', 'warning');
    return;
  }
  
  let totalSales = 0;
  let totalDeposits = 0;
  let totalWithdraws = 0;
  let totalDiff = 0;
  let positiveDiff = 0;
  let negativeDiff = 0;
  let zeroDiff = 0;
  
  shiftClosings.forEach(s => {
    totalSales += Number(s.sales_total || 0);
    totalDeposits += Number(s.deposits_total || 0);
    totalWithdraws += Number(s.withdraws_total || 0);
    
    const diff = Number(s.cash_difference || 0);
    totalDiff += diff;
    
    if (diff > 0) positiveDiff++;
    else if (diff < 0) negativeDiff++;
    else zeroDiff++;
  });
  
  const netToSafe = totalSales + totalDeposits - totalWithdraws;
  
  // Update modal content
  document.getElementById('shiftReportCount').textContent = shiftClosings.length;
  document.getElementById('shiftReportSales').textContent = totalSales.toLocaleString();
  document.getElementById('shiftReportDeposits').textContent = totalDeposits.toLocaleString();
  document.getElementById('shiftReportWithdraws').textContent = totalWithdraws.toLocaleString();
  document.getElementById('shiftReportNet').textContent = fmtMoney(netToSafe, { abbrev: false });
  
  // Render diff summary
  document.getElementById('shiftDiffSummary').innerHTML = `
    <div class="shift-diff-item">
      <div class="shift-diff-label">✅ تقفيلات متطابقة</div>
      <div class="shift-diff-value zero">${zeroDiff}</div>
    </div>
    <div class="shift-diff-item">
      <div class="shift-diff-label">📈 تقفيلات بزيادة</div>
      <div class="shift-diff-value positive">${positiveDiff}</div>
    </div>
    <div class="shift-diff-item">
      <div class="shift-diff-label">📉 تقفيلات بعجز</div>
      <div class="shift-diff-value negative">${negativeDiff}</div>
    </div>
  `;
  
  // Render recent shifts
  const listEl = document.getElementById('shiftReportList');
  listEl.innerHTML = shiftClosings.slice(0, 5).map(s => {
    const diff = Number(s.cash_difference || 0);
    let diffText = 'متطابق';
    if (diff > 0) diffText = `+${diff.toLocaleString()} زيادة`;
    else if (diff < 0) diffText = `${diff.toLocaleString()} عجز`;
    
    return `
      <div class="report-shift-item">
        <div class="report-shift-icon">🔐</div>
        <div class="report-shift-info">
          <div class="report-shift-date">${formatDateShort(s.closed_at)}</div>
          <div class="report-shift-details">${s.sales_count || 0} مبيعات • ${diffText}</div>
        </div>
        <div class="report-shift-total">${Number(s.total_to_safe || 0).toLocaleString()}</div>
      </div>
    `;
  }).join('');
  
  // Open modal
  document.getElementById('shiftReportModal').classList.add('show');
}

function closeShiftReportModal() {
  document.getElementById('shiftReportModal').classList.remove('show');
}

// Print Report
function printReport(type) {
  let title = '';
  let contentId = '';
  
  switch(type) {
    case 'daily':
      title = 'التقرير اليومي';
      contentId = 'dailyReportModal';
      break;
    case 'monthly':
      title = 'التقرير الشهري';
      contentId = 'monthlyReportModal';
      break;
    case 'shift':
      title = 'تقرير تقفيلات الشفت';
      contentId = 'shiftReportModal';
      break;
  }
  
  const modal = document.getElementById(contentId);
  const content = modal.querySelector('.modal-body').innerHTML;
  
  const printWindow = window.open('', '_blank');
  printWindow.document.write(`
    <!DOCTYPE html>
    <html dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>${title}</title>
      <style>
        body {
          font-family: 'Cairo', 'Segoe UI', sans-serif;
          padding: 20px;
          background: white;
          color: #333;
        }
        h1 { text-align: center; margin-bottom: 20px; }
        .report-summary-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; margin: 20px 0; }
        .report-summary-card { border: 1px solid #ddd; padding: 16px; text-align: center; border-radius: 8px; }
        .report-summary-value { font-size: 24px; font-weight: bold; }
        .report-section { margin: 20px 0; }
        .report-section-title { font-weight: bold; margin-bottom: 10px; border-bottom: 2px solid #333; padding-bottom: 5px; }
        .report-balance-box { background: #f5f5f5; border: 2px solid #333; padding: 20px; text-align: center; margin-top: 20px; border-radius: 8px; }
        .report-balance-value { font-size: 32px; font-weight: bold; }
        @media print { body { padding: 0; } }
      </style>
    </head>
    <body>
      <h1>🏦 ${title}</h1>
      ${content}
      <script>window.onload = () => { window.print(); }</script>
    </body>
    </html>
  `);
  printWindow.document.close();
}

// Export Report as PDF (Daily / Monthly)
async function exportReportPDF(type) {
  try {
    showToast('جاري إنشاء تقرير PDF...', 'info');
    await loadPDFLibraries();

    const modalId = type === 'daily' ? 'dailyReportModal' : 'monthlyReportModal';
    const title = type === 'daily' ? 'التقرير اليومي' : 'التقرير الشهري';
    const modal = document.getElementById(modalId);
    const bodyEl = modal.querySelector('.modal-body');

    // Create a hidden container with white bg for PDF
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;background:#fff;padding:24px;direction:rtl;font-family:Arial,sans-serif;color:#1e293b;';
    container.innerHTML = '<h2 style="text-align:center;margin-bottom:16px;">' + escapeHtml(title) + '</h2>' + bodyEl.innerHTML;
    document.body.appendChild(container);

    // Fix colors for print (dark theme -> white bg)
    container.querySelectorAll('*').forEach(el => {
      const s = el.style;
      if (s.color && (s.color.includes('var(') || s.color === 'inherit')) s.color = '#1e293b';
    });
    container.querySelectorAll('.stat-value, .report-stat-value, .report-summary-value, h3, h4, strong').forEach(el => {
      el.style.color = '#1e293b';
    });

    await new Promise(r => setTimeout(r, 300));

    const canvas = await html2canvas(container, {
      scale: 2, useCORS: true, backgroundColor: '#ffffff', width: 794, windowWidth: 794
    });

    document.body.removeChild(container);

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const contentWidth = pageWidth - margin * 2;
    const imgHeight = (canvas.height * contentWidth) / canvas.width;

    // Handle multi-page if content is tall
    if (imgHeight <= pageHeight - margin * 2) {
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', margin, margin, contentWidth, imgHeight);
    } else {
      let y = 0;
      const pageContentHeight = pageHeight - margin * 2;
      const sourcePageHeight = (canvas.width * pageContentHeight) / contentWidth;
      while (y < canvas.height) {
        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = canvas.width;
        pageCanvas.height = Math.min(sourcePageHeight, canvas.height - y);
        const ctx = pageCanvas.getContext('2d');
        ctx.drawImage(canvas, 0, y, canvas.width, pageCanvas.height, 0, 0, canvas.width, pageCanvas.height);
        const ratio = contentWidth / pageCanvas.width;
        pdf.addImage(pageCanvas.toDataURL('image/jpeg', 0.95), 'JPEG', margin, margin, contentWidth, pageCanvas.height * ratio);
        y += sourcePageHeight;
        if (y < canvas.height) pdf.addPage();
      }
    }

    const dateStr = localDateStr();
    pdf.save(title + '_' + dateStr + '.pdf');
    showToast('تم حفظ التقرير بنجاح', 'success');
  } catch (err) {
    console.error('[SAFE] Export PDF error:', err);
    showToast('فشل إنشاء التقرير: ' + err.message, 'error');
  }
}

// Period Comparison (Current Month vs Previous Month)
// من السيرفر بـ`compare=1` — الفترة السابقة بنفس **طول** الحالية بالظبط،
// وكانت بتتقارن بشهر كامل مقابل جزء من الشهر الجاري (يعني النسبة دايمًا
// سالبة أول الشهر). وبنفس الشظية فمفيش سقف صفوف ولا دلالة تانية.
async function openPeriodComparisonModal() {
  const now = new Date();
  const monthStart = localDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
  const today = localDateStr(now);
  let current, previous;
  try {
    const res = await fetch(`elos-db://safe-report?from=${monthStart}&to=${today}&compare=1`);
    if (!res.ok) throw new Error(await res.text());
    const rep = await res.json();
    const shape = t => ({
      deposits: t.in,
      expensesOnly: t.expenses,
      withdrawals: Math.max(0, t.out - t.expenses),
      purchases: 0,
      net: t.net
    });
    current = shape(rep.totals);
    previous = shape((rep.compare || {}).totals || { in: 0, out: 0, expenses: 0, net: 0 });
  } catch (e) {
    Logger.error('[SAFE] comparison error:', e);
    showToast('فشل تحميل المقارنة', 'error');
    return;
  }

  function pctChange(curr, prev) {
    if (prev === 0) return curr > 0 ? 100 : 0;
    return ((curr - prev) / prev) * 100;
  }

  function changeHtml(curr, prev, invertColor) {
    const pct = pctChange(curr, prev);
    const rounded = Math.round(Math.abs(pct));
    // invertColor: for expenses, increase is bad (red), decrease is good (green)
    let color, arrow;
    if (pct > 0) {
      arrow = '\u25B2';
      color = invertColor ? '#ef4444' : '#10b981';
    } else if (pct < 0) {
      arrow = '\u25BC';
      color = invertColor ? '#10b981' : '#ef4444';
    } else {
      arrow = '—';
      color = '#94a3b8';
    }
    return '<span style="color:' + color + ';font-weight:bold;">' + arrow + ' ' + rounded + '%</span>';
  }

  const currentMonthName = now.toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' });
  const prevMonthName = prevMonthEnd.toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' });

  const rows = [
    { label: 'الإيرادات', icon: '📥', prev: previous.deposits, curr: current.deposits, invert: false },
    { label: 'المصروفات', icon: '📤', prev: previous.expensesOnly, curr: current.expensesOnly, invert: true },
    { label: 'المسحوبات', icon: '💸', prev: previous.withdrawals, curr: current.withdrawals, invert: true },
    { label: 'الصافي', icon: '📊', prev: previous.net, curr: current.net, invert: false }
  ];

  let html = '<div style="margin-bottom:16px;text-align:center;font-size:14px;color:var(--text-secondary);">' +
    prevMonthName + ' مقابل ' + currentMonthName +
    '</div>';

  html += '<table style="width:100%;border-collapse:collapse;direction:rtl;">';
  html += '<thead><tr style="border-bottom:2px solid var(--border-primary);">';
  html += '<th style="padding:12px 8px;text-align:right;color:var(--text-secondary);font-size:13px;">البند</th>';
  html += '<th style="padding:12px 8px;text-align:center;color:var(--text-secondary);font-size:13px;">' + escapeHtml(prevMonthName) + '</th>';
  html += '<th style="padding:12px 8px;text-align:center;color:var(--text-secondary);font-size:13px;">' + escapeHtml(currentMonthName) + '</th>';
  html += '<th style="padding:12px 8px;text-align:center;color:var(--text-secondary);font-size:13px;">التغيير</th>';
  html += '</tr></thead><tbody>';

  rows.forEach(row => {
    const prevVal = row.prev;
    const currVal = row.curr;
    const isNet = row.label === 'الصافي';
    const prevColor = isNet ? (prevVal >= 0 ? 'var(--success)' : 'var(--danger)') : 'var(--text-primary)';
    const currColor = isNet ? (currVal >= 0 ? 'var(--success)' : 'var(--danger)') : 'var(--text-primary)';

    html += '<tr style="border-bottom:1px solid var(--border-primary);">';
    html += '<td style="padding:14px 8px;font-weight:600;font-size:14px;">' + row.icon + ' ' + row.label + '</td>';
    html += '<td style="padding:14px 8px;text-align:center;color:' + prevColor + ';font-size:14px;">' + prevVal.toLocaleString() + '</td>';
    html += '<td style="padding:14px 8px;text-align:center;color:' + currColor + ';font-size:14px;">' + currVal.toLocaleString() + '</td>';
    html += '<td style="padding:14px 8px;text-align:center;font-size:14px;">' + changeHtml(currVal, prevVal, row.invert) + '</td>';
    html += '</tr>';
  });

  html += '</tbody></table>';

  document.getElementById('periodComparisonBody').innerHTML = html;
  document.getElementById('periodComparisonModal').classList.add('show');
}

function closePeriodComparisonModal() {
  document.getElementById('periodComparisonModal').classList.remove('show');
}

// ═══════════════════════════════════════
// 🛠️ Utilities
// ═══════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════
// ✕ إغلاق المودالات — الإصلاح (Phase 3)
// ═══════════════════════════════════════════════════════════════════
// كان الإغلاق بالخلفية وبـEsc **بيشيل الكلاس بإيده** بدل ما ينادي دالة
// الإغلاق بتاعة المودال. يعني أي مودال بيرجّع حالة عند القفل كان بيتخطى:
// افتح «تحويل لدرج الكاش» (بيخفي الـdropdown ويغيّر العنوان) → اقفل
// بـEsc → افتح «سحب» عادي → هتلاقيه لسه مقفول على تحويل الدرج.
// ده معنى «مودالات مكسورة الإغلاق» في الخطة.
//
// وكمان `manageWalletsModal` بيفتح بـ`style.display` مش بكلاس `.show`،
// فماكانش بيتقفل بالخلفية ولا بـEsc خالص.
function closeSafeModal(modal) {
  if (!modal) return;
  // الأولوية لدالة الإغلاق الخاصة بالمودال (بترجّع الحالة)
  const own = 'close' + modal.id.charAt(0).toUpperCase() + modal.id.slice(1);
  const fn = window[own] || window[own.replace(/Modal$/, '') + 'Modal'];
  if (typeof fn === 'function') { try { fn(); return; } catch (_) {} }
  modal.classList.remove('show');
  if (modal.style.display === 'flex') modal.style.display = 'none';
}

function isSafeModalOpen(modal) {
  return modal.classList.contains('show') || modal.style.display === 'flex';
}

function initModalCloseHandlers() {
  // Close on backdrop click
  document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeSafeModal(modal);
    });
  });

  // Close on ESC — أعلى مودال مفتوح بس، مش كلهم مرة واحدة
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.modal')].filter(isSafeModalOpen);
    if (open.length) closeSafeModal(open[open.length - 1]);
  });
}

function getTypeLabel(type) {
  return safeTypeLabel(type);
}

function getTransactionIcon(type) {
  const icons = {
    deposit: '📥',
    withdrawal: '📤',
    expense: '🧾',
    sale: '💰',
    purchase: '🛒',
    transfer: '🔄',
    supplier_payment: '💸'
  };
  return icons[type] || '💵';
}

// ═══════════════════════════════════════
// ⚙️ MANAGE WALLETS MODAL
// ═══════════════════════════════════════
async function openManageWalletsModal() {
  const modal = document.getElementById('manageWalletsModal');
  if (!modal) {
    console.error('[SAFE] manageWalletsModal not found');
    return;
  }
  
  // اتوحد على `.show` زي باقي المودالات — كان بـstyle.display فماكانش
  // بيتقفل بالخلفية ولا بـEsc.
  modal.style.display = '';
  modal.classList.add('show');
  await loadWalletsInSafe();
  await loadBankAccountsInSafe();
}

function closeManageWalletsModal() {
  const modal = document.getElementById('manageWalletsModal');
  if (modal) { modal.classList.remove('show'); modal.style.display = ''; }
}

// Make functions available globally immediately
if (typeof window !== 'undefined') {
  window.openManageWalletsModal = openManageWalletsModal;
  window.closeManageWalletsModal = closeManageWalletsModal;
}

async function loadWalletsInSafe() {
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=false');
    if (!res.ok) throw new Error(await res.text());
    const wallets = await res.json();
    
    const listEl = document.getElementById('walletsListInSafe');
    if (!listEl) return;
    
    if (wallets.length === 0) {
      listEl.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد محافظ</div>';
      return;
    }
    
    listEl.innerHTML = wallets.map(w => `
      <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 8px;">
        <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
          <div>
            <div style="font-weight: 700; font-size: 13px; margin-bottom: 4px;">${escapeHtml(w.name)}${w.bank_id ? ' <span style="font-size:10px;color:var(--accent);border:1px solid var(--accent);border-radius:6px;padding:1px 5px;">من حساب بنكي</span>' : ''}</div>
            <div style="font-size: 11px; color: var(--text-secondary);">
              ${escapeHtml((WALLET_CONFIG[w.type] && WALLET_CONFIG[w.type].name) || w.type)}
              ${w.provider ? ` • ${escapeHtml(w.provider)}` : ''}
              ${w.account_number ? ` • ${escapeHtml(w.account_number)}` : ''}
            </div>
          </div>
          <div style="display: flex; gap: 4px;">
            ${w.is_default ? '<span style="background: var(--success); color: white; padding: 2px 6px; border-radius: 4px; font-size: 10px;">افتراضي</span>' : ''}
            ${!w.is_active ? '<span style="background: var(--danger); color: white; padding: 2px 6px; border-radius: 4px; font-size: 10px;">معطل</span>' : ''}
          </div>
        </div>
        <div style="display: flex; gap: 6px;">
          <button class="btn btn-secondary" style="flex: 1; font-size: 11px; padding: 6px;" onclick="editWalletFromSafe(${w.id})">✏️ تعديل</button>
          ${w.is_default ? `<button class="btn" style="flex: 1; font-size: 11px; padding: 6px; opacity: 0.4; cursor: not-allowed; background: var(--bg-secondary); color: var(--text-secondary);" disabled title="لا يمكن حذف المحفظة الافتراضية">🔒 محمية</button>` : `<button class="btn btn-danger" style="flex: 1; font-size: 11px; padding: 6px;" onclick="deleteWalletFromSafe(${w.id})">🗑️ حذف</button>`}
        </div>
      </div>
    `).join('');
  } catch (error) {
    Logger.error('[WALLETS] Load error:', error);
    showToast('فشل تحميل المحافظ', 'error');
  }
}

async function loadBankAccountsInSafe() {
  try {
    const res = await fetch('elos-db://bank-accounts?active_only=false');
    if (!res.ok) throw new Error(await res.text());
    const accounts = await res.json();
    
    const listEl = document.getElementById('bankAccountsListInSafe');
    if (!listEl) return;
    
    if (accounts.length === 0) {
      listEl.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد حسابات بنكية</div>';
      return;
    }
    
    listEl.innerHTML = accounts.map(a => `
      <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 8px;">
        <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
          <div>
            <div style="font-weight: 700; font-size: 13px; margin-bottom: 4px;">${a.bank_name}</div>
            <div style="font-size: 11px; color: var(--text-secondary);">
              ${a.account_number}
              ${a.account_name ? ` • ${a.account_name}` : ''}
            </div>
          </div>
          <div style="display: flex; gap: 4px;">
            ${a.is_default ? '<span style="background: var(--success); color: white; padding: 2px 6px; border-radius: 4px; font-size: 10px;">افتراضي</span>' : ''}
            ${!a.is_active ? '<span style="background: var(--danger); color: white; padding: 2px 6px; border-radius: 4px; font-size: 10px;">معطل</span>' : ''}
          </div>
        </div>
        <div style="display: flex; gap: 6px;">
          <button class="btn btn-secondary" style="flex: 1; font-size: 11px; padding: 6px;" onclick="editBankAccountFromSafe(${a.id})">✏️ تعديل</button>
          <button class="btn btn-danger" style="flex: 1; font-size: 11px; padding: 6px;" onclick="deleteBankAccountFromSafe(${a.id})">🗑️ حذف</button>
        </div>
      </div>
    `).join('');
  } catch (error) {
    Logger.error('[BANK-ACCOUNTS] Load error:', error);
    showToast('فشل تحميل الحسابات البنكية', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════════
// 💳 إضافة/تعديل محفظة **في مكانها** (Phase 3)
// ═══════════════════════════════════════════════════════════════════
// الاتنين كانوا `gotoWalletSettings(...)` — بيرموا المستخدم على صفحة
// الإعدادات — بينما «حذف» جنبهم بيشتغل مكانه. تلات أزرار متجاورة، واحد
// بيشتغل واتنين بيطلّعوك من الصفحة. الـAPI بيدعم CRUD كامل من الأول،
// فالرمي ده ماكانش ليه سبب تقني.
function openWalletForm(wallet) {
  const modal = document.getElementById('walletFormModal');
  const isEdit = !!(wallet && wallet.id);
  document.getElementById('walletFormTitle').textContent = isEdit ? 'تعديل محفظة' : 'إضافة محفظة';
  document.getElementById('walletFormId').value = isEdit ? wallet.id : '';
  document.getElementById('walletFormName').value = isEdit ? (wallet.name || '') : '';
  document.getElementById('walletFormType').value = isEdit ? (wallet.type || 'cash') : 'mobile_wallet';
  document.getElementById('walletFormProvider').value = isEdit ? (wallet.provider || '') : '';
  document.getElementById('walletFormAccount').value = isEdit ? (wallet.account_number || '') : '';
  document.getElementById('walletFormDefault').checked = isEdit ? !!wallet.is_default : false;
  document.getElementById('walletFormNotes').value = isEdit ? (wallet.notes || '') : '';
  // السيستم بيسمح بمحفظة كاش واحدة — نوضّحها بدل ما السيرفر يرفض بعد الحفظ
  onWalletFormTypeChange();
  // النموذج بيتفتح من داخل مودال الإدارة. نقله لآخر body يضمن إنه
  // آخر مودال مفتوح بصريًا وكمان زر Esc يقفله قبل المودال الأب.
  document.body.appendChild(modal);
  modal.classList.add('show');
  setTimeout(() => { try { document.getElementById('walletFormName').focus(); } catch (_) {} }, 60);
}
window.openWalletForm = openWalletForm;

function onWalletFormTypeChange() {
  const t = document.getElementById('walletFormType')?.value;
  const hint = document.getElementById('walletFormCashHint');
  const editing = !!document.getElementById('walletFormId')?.value;
  const hasCash = (paymentWallets || []).some(w => w.type === 'cash');
  if (hint) hint.style.display = (t === 'cash' && hasCash && !editing) ? 'block' : 'none';
}
window.onWalletFormTypeChange = onWalletFormTypeChange;

function closeWalletForm() {
  document.getElementById('walletFormModal').classList.remove('show');
}
window.closeWalletForm = closeWalletForm;

async function saveWalletFromSafe() {
  const id = document.getElementById('walletFormId').value;
  const payload = {
    name: document.getElementById('walletFormName').value.trim(),
    type: document.getElementById('walletFormType').value,
    provider: document.getElementById('walletFormProvider').value.trim() || null,
    account_number: document.getElementById('walletFormAccount').value.trim() || null,
    is_default: document.getElementById('walletFormDefault').checked,
    notes: document.getElementById('walletFormNotes').value.trim() || null
  };
  if (!payload.name) { showToast('اسم المحفظة مطلوب', 'warning'); return; }
  try {
    const res = await fetch(id ? `elos-db://payment-wallets/${id}` : 'elos-db://payment-wallets', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(await res.text());
    showToast(id ? 'تم تعديل المحفظة' : 'تمت إضافة المحفظة', 'success');
    closeWalletForm();
    await loadWalletsInSafe();
    await refreshSafeWallets();
    updateSafeTabBadges();
    notifyWalletsChanged();   // 🔔 قوائم المحافظ في POS وباقي الشاشات
  } catch (e) {
    showToast('فشل الحفظ: ' + (e.message || ''), 'error');
  }
}
window.saveWalletFromSafe = saveWalletFromSafe;

function openWalletModalFromSafe() {
  openWalletForm(null);
}

async function editWalletFromSafe(walletId) {
  let wallet = (paymentWallets || []).find(w => w.id == walletId);
  if (!wallet) {
    try {
      const res = await fetch(`elos-db://payment-wallets/${walletId}`);
      if (res.ok) wallet = await res.json();
    } catch (_) {}
  }
  if (!wallet) { showToast('المحفظة غير موجودة', 'error'); return; }
  openWalletForm(wallet);
}

async function deleteWalletFromSafe(walletId) {
  const okDelWallet = typeof showConfirm === 'function' ? await showConfirm('هل أنت متأكد من حذف هذه المحفظة؟', 'حذف', 'إلغاء', 'danger') : true;
  if (!okDelWallet) return;
  
  try {
    const res = await fetch(`elos-db://payment-wallets/${walletId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(await res.text());
    showToast('تم حذف المحفظة بنجاح', 'success');
    await loadWalletsInSafe();
    await refreshSafeWallets();
    notifyWalletsChanged();
  } catch (error) {
    showToast('فشل حذف المحفظة: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════════════════════════════════
// 🏦 إضافة/تعديل حساب بنكي **في مكانه** (Phase 6)
// ═══════════════════════════════════════════════════════════════════
// في Phase 3 سبت الاتنين بيروحوا للإعدادات لأني استنتجت إن راوت
// `PUT /bank-accounts/:id` مش موجود. الاستنتاج كان **غلط** — الراوت
// موجود من الأول بسيليكتور regex (`route.match(/^bank-accounts\/\d+$/)`)
// مش نص حرفي، فبحثي عن `route === 'bank-accounts/...'` ماشافهوش.
// الدرس: البحث بالنص الحرفي بيفوّت الراوتات المبنية بـregex.
function openBankAccountForm(acc) {
  const modal = document.getElementById('bankAccountFormModal');
  const isEdit = !!(acc && acc.id);
  document.getElementById('bankFormTitle').textContent = isEdit ? 'تعديل حساب بنكي' : 'إضافة حساب بنكي';
  document.getElementById('bankFormId').value = isEdit ? acc.id : '';
  document.getElementById('bankFormName').value = isEdit ? (acc.bank_name || '') : '';
  document.getElementById('bankFormAccountNumber').value = isEdit ? (acc.account_number || '') : '';
  document.getElementById('bankFormAccountName').value = isEdit ? (acc.account_name || '') : '';
  document.getElementById('bankFormBranch').value = isEdit ? (acc.branch_name || '') : '';
  document.getElementById('bankFormIban').value = isEdit ? (acc.iban || '') : '';
  document.getElementById('bankFormDefault').checked = isEdit ? !!acc.is_default : false;
  document.body.appendChild(modal);
  modal.classList.add('show');
  setTimeout(() => { try { document.getElementById('bankFormName').focus(); } catch (_) {} }, 60);
}
window.openBankAccountForm = openBankAccountForm;

function closeBankAccountForm() {
  document.getElementById('bankAccountFormModal').classList.remove('show');
}
window.closeBankAccountForm = closeBankAccountForm;

async function saveBankAccountFromSafe() {
  const id = document.getElementById('bankFormId').value;
  const payload = {
    bank_name: document.getElementById('bankFormName').value.trim(),
    account_number: document.getElementById('bankFormAccountNumber').value.trim(),
    account_name: document.getElementById('bankFormAccountName').value.trim() || null,
    branch_name: document.getElementById('bankFormBranch').value.trim() || null,
    iban: document.getElementById('bankFormIban').value.trim() || null,
    is_default: document.getElementById('bankFormDefault').checked
  };
  if (!payload.bank_name || !payload.account_number) {
    showToast('اسم البنك ورقم الحساب مطلوبين', 'warning');
    return;
  }
  try {
    const res = await fetch(id ? `elos-db://bank-accounts/${id}` : 'elos-db://bank-accounts', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error(await res.text());
    showToast(id ? 'تم تعديل الحساب البنكي' : 'تمت إضافة الحساب البنكي', 'success');
    closeBankAccountForm();
    await loadBankAccountsInSafe();
    await loadWalletsInSafe();
    await refreshSafeWallets();
    updateSafeTabBadges();
    notifyWalletsChanged();
  } catch (e) {
    showToast('فشل الحفظ: ' + (e.message || ''), 'error');
  }
}
window.saveBankAccountFromSafe = saveBankAccountFromSafe;

function openBankAccountModalFromSafe() {
  openBankAccountForm(null);
}

async function editBankAccountFromSafe(accountId) {
  try {
    const res = await fetch(`elos-db://bank-accounts/${accountId}`);
    if (!res.ok) throw new Error(await res.text());
    const acc = await res.json();
    if (!acc || !acc.id) { showToast('الحساب البنكي غير موجود', 'error'); return; }
    openBankAccountForm(acc);
  } catch (e) {
    showToast('فشل تحميل الحساب: ' + (e.message || ''), 'error');
  }
}

async function deleteBankAccountFromSafe(accountId) {
  const okDelBank = typeof showConfirm === 'function' ? await showConfirm('هل أنت متأكد من حذف هذا الحساب البنكي؟', 'حذف', 'إلغاء', 'danger') : true;
  if (!okDelBank) return;
  
  try {
    const res = await fetch(`elos-db://bank-accounts/${accountId}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(await res.text());
    showToast('تم حذف الحساب البنكي بنجاح', 'success');
    await loadBankAccountsInSafe();
  } catch (error) {
    showToast('فشل حذف الحساب البنكي: ' + error.message, 'error');
  }
}

// ═══════════════════════════════════════
// 📊 WALLET REPORT MODAL - تقرير شامل للمحافظ
// ═══════════════════════════════════════

async function openWalletReportModal() {
  const modal = document.getElementById('walletReportModal');
  if (!modal) {
    // إنشاء المودال إذا لم يكن موجوداً
    createWalletReportModal();
  }

  document.getElementById('walletReportModal').classList.add('show');
  await generateWalletReport();
}

function createWalletReportModal() {
  const modalHtml = `
    <div id="walletReportModal" class="modal">
      <div class="modal-content" style="max-width: 900px;">
        <div class="modal-header">
          <div class="modal-title">تقرير شامل للخزنة</div>
          <button class="modal-close" onclick="closeWalletReportModal()">×</button>
        </div>
        <div class="modal-body">
          <!-- فلاتر التقرير -->
          <div class="report-filters" style="display: flex; gap: 16px; margin-bottom: 20px; flex-wrap: wrap;">
            <div class="form-group" style="flex: 1; min-width: 150px;">
              <label class="form-label">من تاريخ</label>
              <input type="date" class="form-input" id="reportDateFrom" onchange="generateWalletReport()">
            </div>
            <div class="form-group" style="flex: 1; min-width: 150px;">
              <label class="form-label">إلى تاريخ</label>
              <input type="date" class="form-input" id="reportDateTo" onchange="generateWalletReport()">
            </div>
            <div class="form-group" style="flex: 1; min-width: 150px;">
              <label class="form-label">المحفظة</label>
              <select class="form-input" id="reportWalletFilter" onchange="generateWalletReport()">
                <option value="all">جميع المحافظ</option>
              </select>
            </div>
          </div>

          <!-- محتوى التقرير -->
          <div id="walletReportContent">
            <div style="text-align: center; padding: 40px; color: var(--text-secondary);">
              جاري تحميل التقرير...
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="closeWalletReportModal()">إغلاق</button>
          <button class="btn btn-primary" onclick="exportWalletReportPDF()">تصدير PDF</button>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', modalHtml);
}

async function generateWalletReport() {
  const container = document.getElementById('walletReportContent');
  const walletFilter = document.getElementById('reportWalletFilter');
  const dateFrom = document.getElementById('reportDateFrom')?.value || '';
  const dateTo = document.getElementById('reportDateTo')?.value || '';
  const selectedWallet = walletFilter?.value || 'all';

  // تحديث قائمة المحافظ
  if (walletFilter && walletFilter.options.length <= 1 && allWallets.length > 0) {
    allWallets.forEach(w => {
      const opt = document.createElement('option');
      opt.value = w.id;
      opt.textContent = w.name;
      walletFilter.appendChild(opt);
    });
  }

  container.innerHTML = '<div style="text-align: center; padding: 40px;">جاري تحميل التقرير...</div>';

  try {
    // جلب المعاملات
    let url = 'elos-db://safe-transactions?limit=500';
    if (dateFrom) url += `&from=${dateFrom}`;
    if (dateTo) url += `&to=${dateTo}`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());

    let transactions = await res.json();

    // فلترة حسب المحفظة
    if (selectedWallet !== 'all') {
      transactions = transactions.filter(t => t.wallet_id == selectedWallet);
    }

    // حساب الإحصائيات — المصروف الحقيقي = مصروفات تشغيلية فقط. مرتجعات/مسحوبات درج/عجز = سحوبات أخرى
    let totalDeposits = 0, totalWithdrawals = 0, totalExpensesReal = 0, totalPurchasesWithdrawals = 0, totalOtherWithdrawals = 0;
    let depositsByType = {};
    let withdrawalsByType = {};
    let withdrawalsByTypeReal = {}; // مصروف تشغيلي فقط (خسارة)
    let purchasesByType = {};
    let otherWithdrawalsByType = {}; // مرتجعات، مسحوبات درج، عجز كاش، سحب، إلخ

    // التجميع من السيرفر (بلا سقف صفوف، وبتعريف «مصروف» المعلَن)
    const _bd = await fetchSafeBreakdown(dateFrom, dateTo, selectedWallet);
    totalDeposits = _bd.totalDeposits;
    totalWithdrawals = _bd.totalWithdrawals;
    totalExpensesReal = _bd.totalExpensesReal;
    totalPurchasesWithdrawals = _bd.totalPurchasesWithdrawals;
    totalOtherWithdrawals = _bd.totalOtherWithdrawals;
    depositsByType = _bd.depositsByType;
    withdrawalsByType = _bd.withdrawalsByType;
    withdrawalsByTypeReal = _bd.withdrawalsByTypeReal;
    purchasesByType = _bd.purchasesByType;
    otherWithdrawalsByType = _bd.otherWithdrawalsByType;

    const netFlow = _bd.netFlow;

    let depositsHtml = '';
    Object.entries(depositsByType).forEach(([type, amount]) => {
      depositsHtml += '<div style="display: flex; justify-content: space-between; padding: 12px; background: var(--bg-tertiary); border-radius: 8px;">' +
        '<span>' + getDepositTypeLabel(type) + '</span>' +
        '<span style="color: #10b981; font-weight: 600;">' + fmtMoney(amount, { abbrev: false }) + '</span>' +
        '</div>';
    });
    if (!depositsHtml) {
      depositsHtml = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد إيداعات</div>';
    }

    // تفاصيل المصروفات = مصروف حقيقي (خسارة) فقط type=expense
    let withdrawalsHtml = '';
    Object.entries(withdrawalsByTypeReal).forEach(([type, amount]) => {
      withdrawalsHtml += '<div style="display: flex; justify-content: space-between; padding: 12px; background: var(--bg-tertiary); border-radius: 8px;">' +
        '<span>' + getWithdrawTypeLabel(type) + '</span>' +
        '<span style="color: #ef4444; font-weight: 600;">' + fmtMoney(amount, { abbrev: false }) + '</span>' +
        '</div>';
    });
    if (!withdrawalsHtml) {
      withdrawalsHtml = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد مصروفات (خسارة)</div>';
    }

    // تفاصيل السحوبات (مشتريات وتوريد) = سحب عادي وليس مصروفاً
    let purchasesHtml = '';
    Object.entries(purchasesByType).forEach(([type, amount]) => {
      purchasesHtml += '<div style="display: flex; justify-content: space-between; padding: 12px; background: var(--bg-tertiary); border-radius: 8px;">' +
        '<span>' + getWithdrawTypeLabel(type) + '</span>' +
        '<span style="color: #f59e0b; font-weight: 600;">' + fmtMoney(amount, { abbrev: false }) + '</span>' +
        '</div>';
    });
    if (!purchasesHtml) {
      purchasesHtml = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد سحوبات مشتريات/توريد</div>';
    }

    // تفاصيل السحوبات الأخرى (مرتجعات، مسحوبات درج، عجز كاش، سحب — ليست مصروفاً)
    let otherWithdrawalsHtml = '';
    Object.entries(otherWithdrawalsByType).forEach(([type, amount]) => {
      otherWithdrawalsHtml += '<div style="display: flex; justify-content: space-between; padding: 12px; background: var(--bg-tertiary); border-radius: 8px;">' +
        '<span>' + getWithdrawTypeLabel(type) + '</span>' +
        '<span style="color: #6366f1; font-weight: 600;">' + fmtMoney(amount, { abbrev: false }) + '</span>' +
        '</div>';
    });
    if (!otherWithdrawalsHtml) {
      otherWithdrawalsHtml = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد سحوبات أخرى</div>';
    }

    let transactionsHtml = '';
    transactions.slice(0, 50).forEach(t => {
      const isIncome = ['deposit', 'sale'].includes(t.type);
      const colorStyle = isIncome ? '#10b981' : '#ef4444';
      const sign = isIncome ? '+' : '-';
      transactionsHtml += '<tr>' +
        '<td style="padding: 10px; border-bottom: 1px solid var(--border);">' + formatDateShort(t.created_at) + '</td>' +
        '<td style="padding: 10px; border-bottom: 1px solid var(--border);">' + getTransactionTypeLabel(t.type) + '</td>' +
        '<td style="padding: 10px; border-bottom: 1px solid var(--border);">' + escapeHtml(t.description || t.category || '-') + '</td>' +
        '<td style="padding: 10px; border-bottom: 1px solid var(--border); color: ' + colorStyle + '; font-weight: 600;">' +
          sign + fmtMoney(t.amount, { abbrev: false }) +
        '</td>' +
        '</tr>';
    });

    const netFlowColor = netFlow >= 0 ? '#10b981' : '#ef4444';
    const netFlowSign = netFlow >= 0 ? '+' : '';

    container.innerHTML =
      '<div class="report-summary-grid" style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-bottom: 24px;">' +
        '<div class="report-summary-card success">' +
          '<div class="report-summary-value" style="color: #10b981; font-size: 24px; font-weight: 700;">' +
            fmtMoney(totalDeposits, { abbrev: false }) +
          '</div>' +
          '<div class="report-summary-label">إجمالي الإيداعات</div>' +
        '</div>' +
        '<div class="report-summary-card danger">' +
          '<div class="report-summary-value" style="color: #ef4444; font-size: 24px; font-weight: 700;">' +
            fmtMoney(totalExpensesReal, { abbrev: false }) +
          '</div>' +
          '<div class="report-summary-label">إجمالي المصروفات (خسارة)</div>' +
        '</div>' +
        '<div class="report-summary-card" style="border: 1px solid #f59e0b;">' +
          '<div class="report-summary-value" style="color: #f59e0b; font-size: 24px; font-weight: 700;">' +
            fmtMoney(totalPurchasesWithdrawals, { abbrev: false }) +
          '</div>' +
          '<div class="report-summary-label">سحوبات (مشتريات وتوريد)</div>' +
        '</div>' +
        '<div class="report-summary-card info">' +
          '<div class="report-summary-value" style="color: ' + netFlowColor + '; font-size: 24px; font-weight: 700;">' +
            netFlowSign + fmtMoney(netFlow, { abbrev: false }) +
          '</div>' +
          '<div class="report-summary-label">صافي التدفق</div>' +
        '</div>' +
      '</div>' +

      '<div style="display: grid; grid-template-columns: 1fr 1fr 1fr 1fr; gap: 20px;">' +
        '<div>' +
          '<h4 style="margin-bottom: 12px; color: var(--text-primary);">تفاصيل الإيداعات</h4>' +
          '<div style="display: flex; flex-direction: column; gap: 8px;">' +
            depositsHtml +
          '</div>' +
        '</div>' +
        '<div>' +
          '<h4 style="margin-bottom: 12px; color: var(--text-primary);">تفاصيل المصروفات (خسارة) — مصروفات تشغيلية فقط</h4>' +
          '<div style="display: flex; flex-direction: column; gap: 8px;">' +
            withdrawalsHtml +
          '</div>' +
        '</div>' +
        '<div>' +
          '<h4 style="margin-bottom: 12px; color: var(--text-primary);">تفاصيل السحوبات (مشتريات وتوريد)</h4>' +
          '<div style="display: flex; flex-direction: column; gap: 8px;">' +
            purchasesHtml +
          '</div>' +
        '</div>' +
        '<div>' +
          '<h4 style="margin-bottom: 12px; color: var(--text-primary);">تفاصيل السحوبات الأخرى (مرتجعات، درج، عجز، سحب)</h4>' +
          '<div style="display: flex; flex-direction: column; gap: 8px;">' +
            otherWithdrawalsHtml +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div style="margin-top: 24px;">' +
        '<h4 style="margin-bottom: 12px; color: var(--text-primary);">آخر المعاملات (' + transactions.length + ')</h4>' +
        '<div style="max-height: 300px; overflow-y: auto;">' +
          '<table style="width: 100%; border-collapse: collapse;">' +
            '<thead>' +
              '<tr style="background: var(--bg-tertiary);">' +
                '<th style="padding: 10px; text-align: right; border-bottom: 1px solid var(--border);">التاريخ</th>' +
                '<th style="padding: 10px; text-align: right; border-bottom: 1px solid var(--border);">النوع</th>' +
                '<th style="padding: 10px; text-align: right; border-bottom: 1px solid var(--border);">الوصف</th>' +
                '<th style="padding: 10px; text-align: right; border-bottom: 1px solid var(--border);">المبلغ</th>' +
              '</tr>' +
            '</thead>' +
            '<tbody>' +
              transactionsHtml +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>';

  } catch (error) {
    console.error('Error generating report:', error);
    container.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--danger);">فشل في تحميل التقرير</div>';
  }
}

function closeWalletReportModal() {
  const modal = document.getElementById('walletReportModal');
  if (modal) modal.classList.remove('show');
}

// تسميات أنواع الإيداع (نطاق sub_type)
function getDepositTypeLabel(type) {
  return safeSubTypeLabel(type);
}

// تسميات أنواع السحب/المصروفات (نطاق sub_type)
function getWithdrawTypeLabel(type) {
  return safeSubTypeLabel(type);
}

// تسميات أنواع المعاملات
function getTransactionTypeLabel(type) {
  return safeTypeLabel(type);
}

// تحميل مكتبات PDF
async function loadPDFLibraries() {
  var libs = [
    { name: 'html2canvas', url: 'libs/html2canvas.min.js', check: function() { return window.html2canvas; } },
    { name: 'jspdf', url: 'libs/jspdf.min.js', check: function() { return window.jspdf; } }
  ];
  for (var i = 0; i < libs.length; i++) {
    var lib = libs[i];
    if (!lib.check()) {
      await new Promise(function(resolve, reject) {
        var script = document.createElement('script');
        script.src = lib.url;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
  }
}

// تصدير PDF - نفس أسلوب كشف حساب العميل
async function exportWalletReportPDF() {
  var walletFilter = document.getElementById('reportWalletFilter');
  var dateFrom = document.getElementById('reportDateFrom');
  var dateTo = document.getElementById('reportDateTo');
  var selectedWalletId = walletFilter ? walletFilter.value : 'all';
  var dateFromValue = dateFrom ? dateFrom.value : '';
  var dateToValue = dateTo ? dateTo.value : '';

  // الحصول على اسم المحفظة المختارة
  var walletName = 'جميع المحافظ';
  if (selectedWalletId !== 'all' && allWallets && allWallets.length > 0) {
    var selectedWallet = allWallets.find(function(w) { return w.id == selectedWalletId; });
    if (selectedWallet) walletName = selectedWallet.name;
  }

  try {
    showToast('جاري إنشاء تقرير PDF...', 'info');

    // جلب المعاملات
    var url = 'elos-db://safe-transactions?limit=500';
    if (dateFromValue) url += '&from=' + dateFromValue;
    if (dateToValue) url += '&to=' + dateToValue;

    var res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());

    var transactions = await res.json();

    // فلترة حسب المحفظة
    if (selectedWalletId !== 'all') {
      transactions = transactions.filter(function(t) { return t.wallet_id == selectedWalletId; });
    }

    // حساب الإحصائيات — المصروف الحقيقي = مصروفات تشغيلية فقط. مرتجعات/درج/عجز = سحوبات أخرى
    var totalDeposits = 0, totalWithdrawals = 0, totalExpensesReal = 0, totalPurchasesWithdrawals = 0, totalOtherWithdrawals = 0;
    var depositsByType = {};
    var withdrawalsByType = {};
    var withdrawalsByTypeReal = {};
    var purchasesByType = {};
    var otherWithdrawalsByType = {};

    // نفس تجميع السيرفر بتاع التقرير على الشاشة — فالمطبوع = المعروض
    var _bd = await fetchSafeBreakdown(dateFromValue, dateToValue, selectedWalletId);
    totalDeposits = _bd.totalDeposits;
    totalWithdrawals = _bd.totalWithdrawals;
    totalExpensesReal = _bd.totalExpensesReal;
    totalPurchasesWithdrawals = _bd.totalPurchasesWithdrawals;
    totalOtherWithdrawals = _bd.totalOtherWithdrawals;
    depositsByType = _bd.depositsByType;
    withdrawalsByType = _bd.withdrawalsByType;
    withdrawalsByTypeReal = _bd.withdrawalsByTypeReal;
    purchasesByType = _bd.purchasesByType;
    otherWithdrawalsByType = _bd.otherWithdrawalsByType;

    var netFlow = _bd.netFlow;

    // تحميل المكتبات
    await loadPDFLibraries();

    var jsPDF = window.jspdf.jsPDF;
    var pdf = new jsPDF('p', 'mm', 'a4');
    var pageWidth = pdf.internal.pageSize.getWidth();
    var margin = 10;
    var contentWidth = pageWidth - (margin * 2);

    var summaryData = {
      totalDeposits: totalDeposits,
      totalWithdrawals: totalWithdrawals,
      totalExpensesReal: totalExpensesReal,
      totalPurchasesWithdrawals: totalPurchasesWithdrawals,
      totalOtherWithdrawals: totalOtherWithdrawals,
      netFlow: netFlow,
      depositsByType: depositsByType,
      withdrawalsByType: withdrawalsByTypeReal,
      purchasesByType: purchasesByType,
      otherWithdrawalsByType: otherWithdrawalsByType
    };

    // تقسيم المعاملات - 12 في كل صفحة
    var ROWS_PER_PAGE = 12;
    var totalPages = Math.max(1, Math.ceil(transactions.length / ROWS_PER_PAGE));

    for (var page = 0; page < totalPages; page++) {
      var startIdx = page * ROWS_PER_PAGE;
      var pageTransactions = transactions.slice(startIdx, startIdx + ROWS_PER_PAGE);

      // إنشاء محتوى HTML لهذه الصفحة
      var printContent = generateWalletStatementHTML(walletName, pageTransactions, summaryData, page + 1, totalPages, startIdx, dateFromValue, dateToValue);

      // إنشاء iframe مخفي
      var iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;';
      document.body.appendChild(iframe);
      iframe.contentDocument.write(printContent);
      iframe.contentDocument.close();

      // انتظار تحميل المحتوى
      await new Promise(function(resolve) { setTimeout(resolve, 500); });

      var body = iframe.contentDocument.body;

      // تحويل لـ canvas
      var canvas = await html2canvas(body, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        width: 794,
        windowWidth: 794
      });

      var imgData = canvas.toDataURL('image/jpeg', 0.95);
      var imgWidth = contentWidth;
      var imgHeight = (canvas.height * contentWidth) / canvas.width;

      // إضافة صفحة جديدة (ما عدا الأولى)
      if (page > 0) {
        pdf.addPage();
      }

      pdf.addImage(imgData, 'JPEG', margin, margin, imgWidth, imgHeight);

      // تنظيف الـ iframe
      document.body.removeChild(iframe);
    }

    // حفظ الملف
    var fileName = 'كشف_حساب_' + walletName.replace(/\s+/g, '_') + '_' + localDateStr() + '.pdf';
    pdf.save(fileName);

    showToast('تم حفظ التقرير بنجاح', 'success');

  } catch (error) {
    console.error('Export PDF error:', error);
    showToast('فشل إنشاء التقرير: ' + error.message, 'error');
  }
}

// قالب HTML لكشف حساب المحفظة
function generateWalletStatementHTML(walletName, transactions, summary, currentPage, totalPages, startIdx, dateFrom, dateTo) {
  var settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  var companyName = settings.companyName || 'ElOs';
  var companyLogo = settings.companyLogo || null;
  var today = new Date().toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  var logoHTML = companyLogo
    ? '<img src="' + companyLogo + '" alt="Logo" style="width: 60px; height: 60px; object-fit: contain; border-radius: 10px;">'
    : '<div style="width: 60px; height: 60px; background: linear-gradient(135deg, #3b82f6, #2563eb); border-radius: 10px; display: flex; align-items: center; justify-content: center; color: white; font-size: 24px; font-weight: bold;">' + companyName.charAt(0) + '</div>';

  var pageInfo = totalPages > 1 ? '<span style="font-size: 12px; color: #666;">صفحة ' + currentPage + ' من ' + totalPages + '</span>' : '';

  var fmt = function(n) { return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() }); };

  var dateRange = (dateFrom || 'البداية') + ' إلى ' + (dateTo || 'الآن');

  // بناء صفوف الجدول
  var tableRows = '';
  if (transactions.length === 0) {
    tableRows = '<tr><td colspan="5" style="text-align: center; padding: 30px; color: #999;">لا توجد معاملات مسجلة</td></tr>';
  } else {
    for (var i = 0; i < transactions.length; i++) {
      var tx = transactions[i];
      var dateStr = new Date(tx.created_at).toLocaleDateString('ar-EG-u-nu-latn');
      var isIncome = (tx.type === 'deposit' || tx.type === 'sale');
      var typeClass = isIncome ? 'deposit' : 'withdrawal';
      var typeText = getTransactionTypeLabel(tx.type);
      var colorStyle = isIncome ? '#10b981' : '#ef4444';
      var sign = isIncome ? '+' : '-';

      tableRows += '<tr>' +
        '<td style="font-weight: 600; color: #999;">' + (startIdx + i + 1) + '</td>' +
        '<td>' + dateStr + '</td>' +
        '<td><span class="type-badge ' + typeClass + '">' + typeText + '</span></td>' +
        '<td style="text-align: right; padding-right: 15px;">' + escapeHtml(tx.description || tx.category || '-') + '</td>' +
        '<td class="amount" style="color: ' + colorStyle + ';">' + sign + fmtMoney(tx.amount, { abbrev: false }) + '</td>' +
        '</tr>';
    }
  }

  // بناء تفاصيل الإيداعات
  var depositsDetails = '';
  var depositEntries = Object.entries(summary.depositsByType);
  if (depositEntries.length === 0) {
    depositsDetails = '<div style="text-align: center; padding: 10px; color: #999; font-size: 12px;">لا توجد إيداعات</div>';
  } else {
    for (var j = 0; j < depositEntries.length; j++) {
      var type = depositEntries[j][0];
      var amount = depositEntries[j][1];
      depositsDetails += '<div style="display: flex; justify-content: space-between; padding: 8px; background: #f8f9fa; border-radius: 6px; margin-bottom: 4px;">' +
        '<span style="font-size: 12px;">' + getDepositTypeLabel(type) + '</span>' +
        '<span style="color: #10b981; font-weight: 600; font-size: 12px;">' + fmt(amount) + '</span>' +
        '</div>';
    }
  }

  // بناء تفاصيل المصروفات (خسارة فقط)
  var withdrawalsDetails = '';
  var withdrawalEntries = Object.entries(summary.withdrawalsByType || {});
  if (withdrawalEntries.length === 0) {
    withdrawalsDetails = '<div style="text-align: center; padding: 10px; color: #999; font-size: 12px;">لا توجد مصروفات (خسارة)</div>';
  } else {
    for (var k = 0; k < withdrawalEntries.length; k++) {
      var type = withdrawalEntries[k][0];
      var amount = withdrawalEntries[k][1];
      withdrawalsDetails += '<div style="display: flex; justify-content: space-between; padding: 8px; background: #f8f9fa; border-radius: 6px; margin-bottom: 4px;">' +
        '<span style="font-size: 12px;">' + getWithdrawTypeLabel(type) + '</span>' +
        '<span style="color: #ef4444; font-weight: 600; font-size: 12px;">' + fmt(amount) + '</span>' +
        '</div>';
    }
  }

  // بناء تفاصيل السحوبات (مشتريات وتوريد)
  var purchasesDetails = '';
  var purchaseEntries = Object.entries(summary.purchasesByType || {});
  if (purchaseEntries.length === 0) {
    purchasesDetails = '<div style="text-align: center; padding: 10px; color: #999; font-size: 12px;">لا توجد سحوبات مشتريات/توريد</div>';
  } else {
    for (var p = 0; p < purchaseEntries.length; p++) {
      var pType = purchaseEntries[p][0];
      var pAmount = purchaseEntries[p][1];
      purchasesDetails += '<div style="display: flex; justify-content: space-between; padding: 8px; background: #f8f9fa; border-radius: 6px; margin-bottom: 4px;">' +
        '<span style="font-size: 12px;">' + getWithdrawTypeLabel(pType) + '</span>' +
        '<span style="color: #f59e0b; font-weight: 600; font-size: 12px;">' + fmt(pAmount) + '</span>' +
        '</div>';
    }
  }

  // بناء تفاصيل السحوبات الأخرى (مرتجعات، مسحوبات درج، عجز، سحب)
  var otherWithdrawalsDetails = '';
  var otherEntries = Object.entries(summary.otherWithdrawalsByType || {});
  if (otherEntries.length === 0) {
    otherWithdrawalsDetails = '<div style="text-align: center; padding: 10px; color: #999; font-size: 12px;">لا توجد سحوبات أخرى</div>';
  } else {
    for (var o = 0; o < otherEntries.length; o++) {
      var oType = otherEntries[o][0];
      var oAmount = otherEntries[o][1];
      otherWithdrawalsDetails += '<div style="display: flex; justify-content: space-between; padding: 8px; background: #f8f9fa; border-radius: 6px; margin-bottom: 4px;">' +
        '<span style="font-size: 12px;">' + getWithdrawTypeLabel(oType) + '</span>' +
        '<span style="color: #6366f1; font-weight: 600; font-size: 12px;">' + fmt(oAmount) + '</span>' +
        '</div>';
    }
  }

  var netFlowColor = summary.netFlow >= 0 ? '#10b981' : '#ef4444';
  var netFlowSign = summary.netFlow >= 0 ? '+' : '';

  return '<!DOCTYPE html>' +
    '<html lang="ar" dir="rtl">' +
    '<head>' +
      '<meta charset="UTF-8">' +
      '<title>كشف حساب - ' + walletName + '</title>' +
      '<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">' +
      '<style>' +
        '* { margin: 0; padding: 0; box-sizing: border-box; }' +
        'body {' +
          'font-family: "Cairo", "Segoe UI", Tahoma, sans-serif;' +
          'background: white;' +
          'color: #1a1a2e;' +
          'padding: 30px;' +
          'line-height: 1.6;' +
          'direction: rtl;' +
        '}' +
        '.header {' +
          'display: flex;' +
          'justify-content: space-between;' +
          'align-items: center;' +
          'border-bottom: 3px solid #3b82f6;' +
          'padding-bottom: 20px;' +
          'margin-bottom: 25px;' +
        '}' +
        '.company-info {' +
          'display: flex;' +
          'align-items: center;' +
          'gap: 15px;' +
        '}' +
        '.company-info h1 {' +
          'font-size: 26px;' +
          'color: #3b82f6;' +
          'font-weight: 800;' +
        '}' +
        '.company-info p {' +
          'color: #666;' +
          'font-size: 12px;' +
        '}' +
        '.statement-info {' +
          'text-align: left;' +
        '}' +
        '.statement-info h2 {' +
          'font-size: 18px;' +
          'color: #333;' +
          'margin-bottom: 5px;' +
        '}' +
        '.statement-info p {' +
          'font-size: 12px;' +
          'color: #666;' +
        '}' +
        '.wallet-card {' +
          'background: linear-gradient(135deg, #f8f9fa 0%, #e9ecef 100%);' +
          'border-radius: 12px;' +
          'padding: 20px;' +
          'margin-bottom: 25px;' +
          'border-right: 5px solid #3b82f6;' +
        '}' +
        '.wallet-card h3 {' +
          'font-size: 20px;' +
          'color: #333;' +
          'margin-bottom: 10px;' +
          'font-weight: 700;' +
        '}' +
        '.wallet-card .info-row {' +
          'display: flex;' +
          'gap: 40px;' +
          'margin-top: 8px;' +
        '}' +
        '.wallet-card .info-item {' +
          'display: flex;' +
          'align-items: center;' +
          'gap: 8px;' +
          'font-size: 14px;' +
        '}' +
        '.wallet-card .info-item .label { color: #666; }' +
        '.wallet-card .info-item .value { font-weight: 600; color: #333; }' +
        '.summary-cards {' +
          'display: flex;' +
          'gap: 15px;' +
          'margin-bottom: 25px;' +
        '}' +
        '.summary-card {' +
          'flex: 1;' +
          'background: white;' +
          'border: 2px solid #eee;' +
          'border-radius: 12px;' +
          'padding: 18px;' +
          'text-align: center;' +
        '}' +
        '.summary-card.deposits { border-top: 4px solid #10b981; }' +
        '.summary-card.withdrawals { border-top: 4px solid #ef4444; }' +
        '.summary-card.purchases { border-top: 4px solid #f59e0b; }' +
        '.summary-card.balance { border-top: 4px solid #3b82f6; }' +
        '.summary-card .label {' +
          'font-size: 12px;' +
          'color: #666;' +
          'margin-bottom: 8px;' +
          'font-weight: 600;' +
        '}' +
        '.summary-card .value {' +
          'font-size: 22px;' +
          'font-weight: 800;' +
        '}' +
        '.summary-card.deposits .value { color: #10b981; }' +
        '.summary-card.withdrawals .value { color: #ef4444; }' +
        '.summary-card.purchases .value { color: #f59e0b; }' +
        '.summary-card.balance .value { color: #3b82f6; }' +
        '.details-grid {' +
          'display: grid;' +
          'grid-template-columns: 1fr 1fr 1fr 1fr;' +
          'gap: 20px;' +
          'margin-bottom: 25px;' +
        '}' +
        '.details-section {' +
          'background: #fff;' +
          'border: 1px solid #eee;' +
          'border-radius: 10px;' +
          'padding: 15px;' +
        '}' +
        '.details-section h4 {' +
          'font-size: 14px;' +
          'color: #333;' +
          'margin-bottom: 10px;' +
          'padding-bottom: 8px;' +
          'border-bottom: 2px solid #eee;' +
        '}' +
        '.section-title {' +
          'font-size: 16px;' +
          'font-weight: 700;' +
          'color: #333;' +
          'margin-bottom: 12px;' +
          'display: flex;' +
          'align-items: center;' +
          'gap: 8px;' +
        '}' +
        'table {' +
          'width: 100%;' +
          'border-collapse: collapse;' +
          'margin-top: 10px;' +
          'font-size: 12px;' +
        '}' +
        'th {' +
          'background: #3b82f6;' +
          'color: white;' +
          'padding: 12px 10px;' +
          'text-align: center;' +
          'font-weight: 700;' +
          'font-size: 11px;' +
        '}' +
        'th:first-child { border-radius: 0 8px 0 0; }' +
        'th:last-child { border-radius: 8px 0 0 0; }' +
        'td {' +
          'padding: 10px;' +
          'border-bottom: 1px solid #eee;' +
          'text-align: center;' +
        '}' +
        'tr:nth-child(even) { background: #f8f9fa; }' +
        '.type-badge {' +
          'display: inline-block;' +
          'padding: 4px 10px;' +
          'border-radius: 20px;' +
          'font-size: 10px;' +
          'font-weight: 700;' +
        '}' +
        '.type-badge.deposit { background: #d1fae5; color: #10b981; }' +
        '.type-badge.withdrawal { background: #fee2e2; color: #ef4444; }' +
        '.amount { font-weight: 700; font-size: 12px; }' +
        '.footer {' +
          'margin-top: 30px;' +
          'padding-top: 15px;' +
          'border-top: 2px solid #eee;' +
          'text-align: center;' +
          'color: #666;' +
          'font-size: 11px;' +
        '}' +
        '.footer p { margin: 3px 0; }' +
      '</style>' +
    '</head>' +
    '<body>' +
      '<div class="header">' +
        '<div class="company-info">' +
          logoHTML +
          '<div>' +
            '<h1>' + companyName + '</h1>' +
            '<p>نظام المحاسبة المتكامل</p>' +
          '</div>' +
        '</div>' +
        '<div class="statement-info">' +
          '<h2>كشف حساب الخزينة</h2>' +
          '<p>تاريخ الإصدار: ' + today + '</p>' +
          pageInfo +
        '</div>' +
      '</div>' +

      '<div class="wallet-card">' +
        '<h3>' + walletName + '</h3>' +
        '<div class="info-row">' +
          '<div class="info-item">' +
            '<span class="label">الفترة:</span>' +
            '<span class="value">' + dateRange + '</span>' +
          '</div>' +
          '<div class="info-item">' +
            '<span class="label">عدد المعاملات:</span>' +
            '<span class="value">' + transactions.length + '</span>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="summary-cards">' +
        '<div class="summary-card deposits">' +
          '<div class="label">إجمالي الإيداعات</div>' +
          '<div class="value">' + fmtMoney(summary.totalDeposits, { abbrev: false }) + '</div>' +
        '</div>' +
        '<div class="summary-card withdrawals">' +
          '<div class="label">إجمالي المصروفات (خسارة)</div>' +
          '<div class="value">' + fmtMoney(summary.totalExpensesReal != null ? summary.totalExpensesReal : 0, { abbrev: false }) + '</div>' +
        '</div>' +
        '<div class="summary-card purchases">' +
          '<div class="label">سحوبات (مشتريات وتوريد)</div>' +
          '<div class="value">' + fmtMoney(summary.totalPurchasesWithdrawals != null ? summary.totalPurchasesWithdrawals : 0, { abbrev: false }) + '</div>' +
        '</div>' +
        '<div class="summary-card balance">' +
          '<div class="label">صافي التدفق</div>' +
          '<div class="value" style="color: ' + netFlowColor + ';">' + netFlowSign + fmtMoney(summary.netFlow, { abbrev: false }) + '</div>' +
        '</div>' +
      '</div>' +

      '<div class="details-grid">' +
        '<div class="details-section">' +
          '<h4>تفاصيل الإيداعات</h4>' +
          depositsDetails +
        '</div>' +
        '<div class="details-section">' +
          '<h4>تفاصيل المصروفات (خسارة)</h4>' +
          withdrawalsDetails +
        '</div>' +
        '<div class="details-section">' +
          '<h4>تفاصيل السحوبات (مشتريات وتوريد)</h4>' +
          purchasesDetails +
        '</div>' +
        '<div class="details-section">' +
          '<h4>تفاصيل السحوبات الأخرى (مرتجعات، درج، عجز، سحب)</h4>' +
          otherWithdrawalsDetails +
        '</div>' +
      '</div>' +

      '<div class="section-title">تفاصيل المعاملات</div>' +
      '<table>' +
        '<thead>' +
          '<tr>' +
            '<th style="width: 40px;">#</th>' +
            '<th style="width: 90px;">التاريخ</th>' +
            '<th style="width: 80px;">النوع</th>' +
            '<th>الوصف</th>' +
            '<th style="width: 110px;">المبلغ</th>' +
          '</tr>' +
        '</thead>' +
        '<tbody>' +
          tableRows +
        '</tbody>' +
      '</table>' +

      '<div class="footer">' +
        '<p><strong>هذا كشف حساب رسمي صادر من ' + companyName + '</strong></p>' +
        '<p>تاريخ الطباعة: ' + new Date().toLocaleString('ar-EG-u-nu-latn') + '</p>' +
      '</div>' +
    '</body>' +
    '</html>';
}

// ═══════════════════════════════════════
// 🗑️ حذف معاملة من الخزينة (مع تأكيد)
// ═══════════════════════════════════════
var _pendingDeleteId = null;

function deleteSafeTransaction(transactionId) {
  const tx = transactions.find(t => t.id === transactionId);
  if (!tx) {
    showToast('المعاملة غير موجودة', 'error');
    return;
  }

  _pendingDeleteId = transactionId;

  // عرض تفاصيل المعاملة في المودال
  var isIncome = ['deposit', 'sale'].includes(tx.type);
  var amountColor = isIncome ? 'var(--success)' : 'var(--danger)';
  var amountSign = isIncome ? '+' : '-';

  var detailsHtml = '<div style="display: flex; flex-direction: column; gap: 10px; font-size: 14px;">' +
    '<div style="display: flex; justify-content: space-between;"><span style="color: var(--text-secondary);">النوع:</span><span>' + getTypeLabel(tx.type) + '</span></div>' +
    '<div style="display: flex; justify-content: space-between;"><span style="color: var(--text-secondary);">المبلغ:</span><span style="color: ' + amountColor + '; font-weight: 700;">' + amountSign + ' ' + fmtMoney(tx.amount, { abbrev: false }) + '</span></div>' +
    '<div style="display: flex; justify-content: space-between;"><span style="color: var(--text-secondary);">الفئة:</span><span>' + escapeHtml(tx.category || '-') + '</span></div>' +
    '<div style="display: flex; justify-content: space-between;"><span style="color: var(--text-secondary);">الوصف:</span><span>' + escapeHtml(tx.description || '-') + '</span></div>' +
    '<div style="display: flex; justify-content: space-between;"><span style="color: var(--text-secondary);">التاريخ:</span><span>' + formatDate(tx.created_at) + '</span></div>' +
  '</div>';

  document.getElementById('deleteConfirmDetails').innerHTML = detailsHtml;
  document.getElementById('deleteConfirmModal').classList.add('show');
}

function closeDeleteConfirmModal() {
  document.getElementById('deleteConfirmModal').classList.remove('show');
  _pendingDeleteId = null;
}

// ═══════════════════════════════════════
// ✏️ [المرحلة 2] تعديل معاملة يدوية (أدمن)
// ═══════════════════════════════════════
function editSafeTransaction(transactionId) {
  const tx = transactions.find(t => t.id === transactionId);
  if (!tx) { showToast('المعاملة غير موجودة', 'error'); return; }
  document.getElementById('editTxnId').value = tx.id;
  document.getElementById('editTxnAmount').value = Number(tx.amount || 0);
  document.getElementById('editTxnCategory').value = tx.category || '';
  document.getElementById('editTxnDescription').value = tx.description || '';
  document.getElementById('editTxnMeta').innerHTML =
    `النوع: <b>${getTypeLabel(tx.type)}</b> · التاريخ: ${formatDate(tx.created_at)}`;
  document.getElementById('editTransactionModal').classList.add('show');
}

function closeEditTransactionModal() {
  document.getElementById('editTransactionModal').classList.remove('show');
}

async function saveTransactionEdit() {
  const id = parseInt(document.getElementById('editTxnId').value);
  const amount = Number(document.getElementById('editTxnAmount').value || 0);
  const category = document.getElementById('editTxnCategory').value.trim();
  const description = document.getElementById('editTxnDescription').value.trim();
  if (!id) return;
  if (!(amount > 0)) { showToast('المبلغ يجب أن يكون أكبر من صفر', 'error'); return; }
  try {
    const res = await fetch('elos-db://safe-transaction-edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, amount, category, description, edited_by: window._currentUsername || window.currentUser?.username || 'user' })
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || 'فشل في تعديل المعاملة');
    }
    closeEditTransactionModal();
    showToast('✅ تم تعديل المعاملة', 'success');
    await loadBalance();
    await loadTransactions();
    initCharts();
    notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية
  } catch (err) {
    Logger.error('Edit transaction error:', err);
    showToast('❌ ' + err.message, 'error');
  }
}

async function confirmDeleteTransaction() {
  if (!_pendingDeleteId) return;

  var transactionId = _pendingDeleteId;
  closeDeleteConfirmModal();

  try {
    var res = await fetch('elos-db://safe-transaction-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: transactionId, deleted_by: window._currentUsername || 'user' })
    });

    if (!res.ok) {
      var errData = await res.json().catch(function() { return {}; });
      throw new Error(errData.error || 'فشل في حذف المعاملة');
    }

    var delData = await res.json().catch(function() { return {}; });
    // 🔁 سداد/قبض مورد: المبلغ اتعكس على دفتر المورد (db/supplier-safe-reversal.js)
    showToast(delData.supplier_reversed ? 'تم حذف المعاملة ورجع المبلغ على حساب المورد' : 'تم حذف المعاملة بنجاح', 'success');

    // إعادة تحميل البيانات
    await loadTransactions();
    await loadPaymentWallets();
    await loadBalance();
    calculateStats(); initCharts();
    notifyWalletsChanged(); // 🔔 POS keepAlive + أي شاشة تانية

  } catch (err) {
    console.error('[SAFE] Delete transaction error:', err);
    showToast(err.message, 'error');
  }
}

// Make remaining functions available globally
if (typeof window !== 'undefined') {
  window.openDepositModalById = openDepositModalById;
  window.openWithdrawModalById = openWithdrawModalById;
  window.openTransferModalFromWallet = openTransferModalFromWallet;
  window.openWalletHistoryById = openWalletHistoryById;
  window.openWalletModalFromSafe = openWalletModalFromSafe;
  window.editWalletFromSafe = editWalletFromSafe;
  window.deleteWalletFromSafe = deleteWalletFromSafe;
  window.openBankAccountModalFromSafe = openBankAccountModalFromSafe;
  window.editBankAccountFromSafe = editBankAccountFromSafe;
  window.deleteBankAccountFromSafe = deleteBankAccountFromSafe;
  window.openWalletReportModal = openWalletReportModal;
  window.closeWalletReportModal = closeWalletReportModal;
  window.generateWalletReport = generateWalletReport;
  window.exportWalletReportPDF = exportWalletReportPDF;
  window.exportReportPDF = exportReportPDF;
  window.openPeriodComparisonModal = openPeriodComparisonModal;
  window.closePeriodComparisonModal = closePeriodComparisonModal;
  window.filterWallets = filterWallets;
  window.deleteSafeTransaction = deleteSafeTransaction;
  window.confirmDeleteTransaction = confirmDeleteTransaction;
  window.closeDeleteConfirmModal = closeDeleteConfirmModal;
  window.openReconciliationModal = openReconciliationModal;
  window.closeReconciliationModal = closeReconciliationModal;
  window.editSafeTransaction = editSafeTransaction;
  window.closeEditTransactionModal = closeEditTransactionModal;
  window.saveTransactionEdit = saveTransactionEdit;
  window.loadModalTransactions = loadModalTransactions;
  window.loadMoreModalTransactions = loadMoreModalTransactions;
  window.debouncedLoadModalTransactions = debouncedLoadModalTransactions;
  window.onTxnSelectChange = onTxnSelectChange;
  window.toggleSelectAllTxns = toggleSelectAllTxns;
  window.clearTxnSelection = clearTxnSelection;
  window.exportTransactionsCSV = exportTransactionsCSV;
  window.deleteSelectedTransactions = deleteSelectedTransactions;
  window.applyExpenseTemplate = applyExpenseTemplate;
  window.saveExpenseAsTemplate = saveExpenseAsTemplate;
  window.deleteSelectedExpenseTemplate = deleteSelectedExpenseTemplate;
}

// ═══════════════════════════════════════
// 🔎 [المرحلة 1.4] تدقيق ومطابقة الخزينة (read-only)
// ═══════════════════════════════════════
function closeReconciliationModal() {
  const m = document.getElementById('reconciliationModal');
  if (m) m.classList.remove('show');
}

async function openReconciliationModal() {
  const modal = document.getElementById('reconciliationModal');
  const body = document.getElementById('reconciliationBody');
  if (modal) modal.classList.add('show');
  if (body) body.innerHTML = '<div style="text-align:center; padding:40px; color: var(--text-secondary);">جارٍ الفحص…</div>';

  try {
    const res = await fetch('elos-db://safe-reconciliation');
    if (!res.ok) throw new Error(await res.text());
    const d = await res.json();
    if (body) body.innerHTML = renderReconciliation(d);
  } catch (err) {
    Logger.error('Reconciliation error:', err);
    if (body) body.innerHTML = `<div style="text-align:center; padding:30px; color: var(--danger);">❌ تعذّر إجراء الفحص: ${err.message}</div>`;
  }
}

function renderReconciliation(d) {
  const money = (n) => fmtMoney(n, { abbrev: false });
  const sevColor = { high: 'var(--danger)', medium: 'var(--warning)', low: 'var(--text-secondary)' };
  const sevIcon = { high: '🔴', medium: '🟠', low: '🟡' };

  // شريط الحالة
  const statusBox = d.clean
    ? `<div style="background: rgba(16,185,129,0.12); border:1px solid var(--success); border-radius:12px; padding:16px; text-align:center; margin-bottom:16px;">
         <div style="font-size:32px;">✅</div>
         <div style="font-weight:700; color: var(--success); font-size:18px;">الأرصدة سليمة — لا توجد فروقات</div>
       </div>`
    : `<div style="background: rgba(239,68,68,0.1); border:1px solid var(--danger); border-radius:12px; padding:14px; text-align:center; margin-bottom:16px;">
         <div style="font-weight:700; color: var(--danger); font-size:17px;">⚠️ تم رصد ${d.issues.length} ملاحظة</div>
         <div style="color: var(--text-secondary); margin-top:4px;">🔴 ${d.summary.high} خطيرة · 🟠 ${d.summary.medium} متوسطة · 🟡 ${d.summary.low} بسيطة</div>
       </div>`;

  // الإجماليات
  // بعد توحيد المعادلة (Phase 2) المقارنة بقت: مجموع المحافظ ↔ الإجمالي
  const diff = (d.sum_wallets - (d.sum_total !== undefined ? d.sum_total : d.total_balance));
  const totalsBox = `
    <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:16px;">
      <div style="flex:1; min-width:150px; background: var(--bg-secondary); border-radius:10px; padding:12px; text-align:center;">
        <div style="color: var(--text-secondary); font-size:13px;">إجمالي رصيد الخزينة</div>
        <div style="font-weight:700; font-size:18px;">${money(d.total_balance)}</div>
      </div>
      <div style="flex:1; min-width:150px; background: var(--bg-secondary); border-radius:10px; padding:12px; text-align:center;">
        <div style="color: var(--text-secondary); font-size:13px;">مطابقة المحافظ ↔ الإجمالي</div>
        <div style="font-weight:700; font-size:18px; color: ${Math.abs(diff) < elosEps() ? 'var(--success)' : 'var(--danger)'};">${Math.abs(diff) < elosEps() ? '✔ متطابق' : 'فرق ' + money(diff)}</div>
      </div>
      <div style="flex:1; min-width:150px; background: var(--bg-secondary); border-radius:10px; padding:12px; text-align:center;">
        <div style="color: var(--text-secondary); font-size:13px;">أزواج التحويل الداخلي</div>
        <div style="font-weight:700; font-size:18px; color: ${Math.abs(d.internal_transfers.deposits - d.internal_transfers.withdrawals) < elosEps() ? 'var(--success)' : 'var(--danger)'};">${Math.abs(d.internal_transfers.deposits - d.internal_transfers.withdrawals) < elosEps() ? '✔ متوازنة' : '⚠ غير متوازنة'}</div>
      </div>
    </div>`;

  // جدول المحافظ
  const walletRows = (d.wallets || []).map(w => `
    <tr>
      <td style="padding:8px;">${escapeHtml(w.name)}${w.is_default ? ' ⭐' : ''}</td>
      <td style="padding:8px; color: var(--text-secondary);">${w.type}</td>
      <td style="padding:8px; text-align:left; font-weight:700; color: ${w.balance < -0.005 ? 'var(--danger)' : 'var(--text-primary)'};">${money(w.balance)}</td>
    </tr>`).join('');
  const walletsTable = `
    <div style="font-weight:700; margin:8px 0;">أرصدة المحافظ</div>
    <table style="width:100%; border-collapse:collapse; background: var(--bg-secondary); border-radius:10px; overflow:hidden;">
      <thead><tr style="background: rgba(255,255,255,0.04);">
        <th style="padding:8px; text-align:right;">المحفظة</th>
        <th style="padding:8px; text-align:right;">النوع</th>
        <th style="padding:8px; text-align:left;">الرصيد</th>
      </tr></thead>
      <tbody>${walletRows}</tbody>
    </table>`;

  // قائمة الملاحظات
  const issuesList = d.issues.length ? `
    <div style="font-weight:700; margin:16px 0 8px;">الملاحظات</div>
    ${d.issues.map(i => `
      <div style="display:flex; gap:8px; align-items:flex-start; padding:10px; background: var(--bg-secondary); border-right:3px solid ${sevColor[i.severity]}; border-radius:8px; margin-bottom:6px;">
        <span>${sevIcon[i.severity]}</span>
        <span style="flex:1;">${i.message}</span>
      </div>`).join('')}` : '';

  return statusBox + totalsBox + walletsTable + issuesList;
}

function formatDate(dateStr) {
  if (!dateStr) return '-';
  const date = new Date(dateStr);
  return date.toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatDateShort(dateStr) {
  if (!dateStr) return '-';
  const date = new Date(dateStr);
  const now = new Date();
  
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
  }
  
  return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
}

// escapeHtml() is now imported from utils.js (window.escapeHtml)

// ═══════════════════════════════════════
// 💬 Toast
// ═══════════════════════════════════════
function showToast(message, type = 'info', duration = 3000) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  
  toast.textContent = message;
  toast.className = `toast ${type} show`;

  setTimeout(() => {
    toast.classList.remove('show');
  }, duration);
}

// ═══════════════════════════════════════════════════════════════
// MONEY TRANSFERS MODAL - تحويلات الأموال
// ═══════════════════════════════════════════════════════════════

function openMoneyTransfersModal() {
  const modal = document.getElementById('moneyTransfersModal');
  if (!modal) return;

  // Set default dates: current month
  const now = new Date();
  const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const getYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  const fromEl = document.getElementById('safeTransfersDateFrom');
  const toEl = document.getElementById('safeTransfersDateTo');
  if (fromEl) fromEl.value = getYMD(firstOfMonth);
  if (toEl) toEl.value = getYMD(now);

  // Reset filters
  const typeFilter = document.getElementById('safeTransfersTypeFilter');
  const dirFilter = document.getElementById('safeTransfersDirFilter');
  if (typeFilter) typeFilter.value = '';
  if (dirFilter) dirFilter.value = '';

  modal.style.display = 'flex';
  loadSafeMoneyTransfers();
}

function closeMoneyTransfersModal() {
  const modal = document.getElementById('moneyTransfersModal');
  if (modal) modal.style.display = 'none';
}

// Close on outside click
document.getElementById('moneyTransfersModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeMoneyTransfersModal();
});

async function loadSafeMoneyTransfers() {
  try {
    const dateFrom = document.getElementById('safeTransfersDateFrom')?.value || '';
    const dateTo = document.getElementById('safeTransfersDateTo')?.value || '';
    const typeFilter = document.getElementById('safeTransfersTypeFilter')?.value || '';
    const dirFilter = document.getElementById('safeTransfersDirFilter')?.value || '';

    let url = 'elos-db://money-transfers?';
    if (dateFrom) url += `from=${dateFrom}&`;
    if (dateTo) url += `to=${dateTo}&`;
    if (typeFilter) url += `transfer_type=${typeFilter}&`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());
    let transfers = await res.json();

    // Client-side direction filter (deferred = has client_id)
    if (dirFilter) {
      if (dirFilter === 'deferred') {
        transfers = transfers.filter(t => !!t.client_id);
      } else {
        transfers = transfers.filter(t => !t.client_id && t.direction === dirFilter);
      }
    }

    // Calculate stats
    let totalAmount = 0, totalCommission = 0;
    transfers.forEach(t => {
      totalAmount += Number(t.transfer_amount || 0);
      totalCommission += Number(t.commission || 0);
    });

    document.getElementById('safeTransfersCount').textContent = transfers.length;
    document.getElementById('safeTransfersTotalAmount').textContent = fmtMoney(totalAmount, { abbrev: false });
    document.getElementById('safeTransfersTotalCommission').textContent = fmtMoney(totalCommission, { abbrev: false });
    document.getElementById('safeTransfersTableCount').textContent = transfers.length + ' تحويل';

    renderSafeTransfersTypeBreakdown(transfers);
    renderSafeTransfersTable(transfers);

  } catch (e) {
    console.error('[SAFE] Error loading money transfers:', e);
    showToast('خطأ في تحميل التحويلات: ' + e.message, 'error');
  }
}

function renderSafeTransfersTypeBreakdown(transfers) {
  const container = document.getElementById('safeTransfersTypeBreakdown');
  if (!container) return;

  if (!transfers || transfers.length === 0) {
    container.innerHTML = '<div style="text-align:center; color:var(--text-muted); padding:12px; font-size:13px;">لا توجد تحويلات في هذه الفترة</div>';
    return;
  }

  // Group by type
  const groups = {};
  transfers.forEach(t => {
    const type = t.transfer_type || 'other';
    if (!groups[type]) groups[type] = { count: 0, amount: 0, commission: 0 };
    groups[type].count++;
    groups[type].amount += Number(t.transfer_amount || 0);
    groups[type].commission += Number(t.commission || 0);
  });

  const totalAmount = transfers.reduce((s, t) => s + Number(t.transfer_amount || 0), 0);

  container.innerHTML = Object.entries(groups)
    .sort((a, b) => b[1].amount - a[1].amount)
    .map(([type, data]) => {
      const name = SAFE_TRANSFER_TYPE_NAMES[type] || type;
      const color = SAFE_TRANSFER_TYPE_COLORS[type] || '#64748b';
      const pct = totalAmount > 0 ? (data.amount / totalAmount * 100).toFixed(1) : 0;
      return `
        <div style="display:flex; align-items:center; gap:10px; padding:8px 0; border-bottom:1px solid rgba(255,255,255,0.05);">
          <div style="width:8px; height:8px; border-radius:50%; background:${color}; flex-shrink:0;"></div>
          <span style="flex:1; font-size:13px; font-weight:600; color:var(--text-primary);">${name}</span>
          <span style="font-size:12px; color:var(--text-muted);">${data.count} تحويل</span>
          <span style="font-size:13px; font-weight:700; color:var(--text-primary); min-width:90px; text-align:left;">${fmtMoney(data.amount, { abbrev: false })}</span>
          <span style="font-size:12px; color:#10b981; font-weight:600; min-width:80px; text-align:left;">عمولة: ${fmt(data.commission)}</span>
          <span style="font-size:11px; color:var(--text-muted); min-width:40px; text-align:left;">${pct}%</span>
        </div>
      `;
    }).join('');
}

function renderSafeTransfersTable(transfers) {
  const tbody = document.getElementById('safeTransfersTableBody');
  if (!tbody) return;

  if (!transfers || transfers.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" style="padding:30px; text-align:center; color:var(--text-secondary); font-size:13px;">لا توجد تحويلات في هذه الفترة</td></tr>';
    return;
  }

  // Sort by date descending
  const sorted = [...transfers].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  tbody.innerHTML = sorted.map((t, i) => {
    const date = t.created_at ? new Date(t.created_at) : new Date();
    const dateStr = date.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
    const timeStr = date.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });
    const typeName = SAFE_TRANSFER_TYPE_NAMES[t.transfer_type] || t.transfer_type;
    const typeColor = SAFE_TRANSFER_TYPE_COLORS[t.transfer_type] || '#64748b';
    const isDeferred = !!t.client_id;
    const dirText = isDeferred ? '⏳ آجل' : (t.direction === 'deposit' ? '📥 إيداع' : '📤 سحب');
    const dirColor = isDeferred ? '#a78bfa' : (t.direction === 'deposit' ? '#10b981' : '#f59e0b');
    const customerName = isDeferred
      ? (t.client_name ? escapeHtml(t.client_name) : '-')
      : (t.customer_name ? escapeHtml(t.customer_name) : '-');
    const customerPhone = isDeferred
      ? (t.client_phone ? escapeHtml(t.client_phone) : '-')
      : (t.customer_phone ? escapeHtml(t.customer_phone) : '-');
    const wallets = (t.from_wallet_name || '-') + (t.to_wallet_name ? ' → ' + t.to_wallet_name : (isDeferred ? ' → حساب العميل' : ''));

    return `
      <tr style="border-bottom:1px solid rgba(255,255,255,0.04);">
        <td style="padding:10px 8px; font-size:12px; color:var(--text-muted);">${i + 1}</td>
        <td style="padding:10px 8px; font-size:12px; white-space:nowrap;">${dateStr}<br><span style="color:var(--text-muted);font-size:11px;">${timeStr}</span></td>
        <td style="padding:10px 8px;"><span style="background:${typeColor}20;color:${typeColor};padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700;">${typeName}</span></td>
        <td style="padding:10px 8px;"><span style="color:${dirColor};font-weight:700;font-size:12px;">${dirText}</span></td>
        <td style="padding:10px 8px; font-weight:800; font-size:13px;">${fmtMoney(t.transfer_amount, { abbrev: false })}</td>
        <td style="padding:10px 8px; color:#10b981; font-weight:700; font-size:12px;">${fmtMoney(t.commission, { abbrev: false })}</td>
        <td style="padding:10px 8px; font-size:12px;">${customerName}</td>
        <td style="padding:10px 8px; font-size:12px; color:var(--text-muted); direction:ltr; text-align:center;">${customerPhone}</td>
        <td style="padding:10px 8px; font-size:11px; color:var(--text-muted);">${escapeHtml(wallets)}</td>
        <td style="padding:10px 8px; font-size:12px; color:var(--text-muted);">${escapeHtml(t.username || '-')}</td>
      </tr>
    `;
  }).join('');
}

// ═══════════════════════════════════════
// 🔧 REPAIR DAY CLOSINGS
// ═══════════════════════════════════════

// تبديل التابز (نقطة البيع / الصيانة)
function switchClosingsTab(tab) {
  // تحديث أزرار التابز
  document.querySelectorAll('.closings-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  // تحديث محتوى التابز
  document.getElementById('posClosingsTab').classList.toggle('active', tab === 'pos');
  document.getElementById('repairsClosingsTab').classList.toggle('active', tab === 'repairs');
  const safeTab = document.getElementById('safeMonthClosingsTab');
  if (safeTab) safeTab.classList.toggle('active', tab === 'safe');
  if (tab === 'safe') loadSafeMonthClosings();
}

// ═══════════════════════════════════════════════════════════════════
// 🔒 التقفيل الشهري للخزنة الرئيسية — safe-month-closings / safe-month-close / safe-month-reopen
// ───────────────────────────────────────────────────────────────────
// لقطة + قفل فترة (db/safe-period-lock.js): مفيش قيود بتتكتب في الخزنة إلا
// فرق العدّ الفعلي لو المستخدم اختار يسجّله (اختياري — قرار أسامة).
// التقفيل والفتح للأدمن بس؛ الباقي بيشوف القائمة والمعاينة.
// ═══════════════════════════════════════════════════════════════════
let safeMonthClosings = [];
let safeMonthState = { locked_until: null, suggested_month: null, this_month: null };
const smcMoney = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
const smcEsc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const smcMonthLabel = (ym) => {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m) return ym || '';
  return new Date(y, m - 1, 1).toLocaleDateString('ar-EG-u-nu-latn', { month: 'long', year: 'numeric' });
};

async function loadSafeMonthClosings() {
  try {
    const res = await fetch('elos-db://safe-month-closings?limit=24');
    if (!res.ok) throw new Error(await res.text());
    const data = await res.json();
    safeMonthClosings = data.closings || [];
    safeMonthState = { locked_until: data.locked_until || null, suggested_month: data.suggested_month || null, this_month: data.this_month || null };
    const countEl = document.getElementById('safeMonthClosingsCount');
    if (countEl) countEl.textContent = safeMonthClosings.filter(c => !c.reopened_at).length;
    const pick = document.getElementById('safeMonthPick');
    if (pick && !pick.value) pick.value = safeMonthState.suggested_month || '';
    renderSafeMonthLockLine();
    renderSafeMonthClosingsList();
    const box = document.getElementById('safeMonthCloseBox');
    if (box) box.style.display = isAdminUser() ? '' : 'none';
  } catch (e) {
    Logger.error('[SAFE] month closings load failed:', e);
  }
}

function renderSafeMonthLockLine() {
  const el = document.getElementById('safeMonthLockLine');
  if (!el) return;
  if (safeMonthState.locked_until) {
    el.style.display = 'block';
    el.innerHTML = `🔒 حركات الخزنة حتى <b dir="ltr">${smcEsc(safeMonthState.locked_until)}</b> مقفولة — مايتعدّلوش ومايتحذفوش إلا بفتح الشهر.`
      + (safeMonthState.suggested_month ? ` <span style="color:var(--text-secondary)">· الشهر الجاهز للتقفيل: <b>${smcMonthLabel(safeMonthState.suggested_month)}</b></span>` : '');
  } else if (safeMonthState.suggested_month) {
    el.style.display = 'block';
    el.innerHTML = `ℹ️ مفيش شهور متقفّلة لسه. الشهر الجاهز للتقفيل: <b>${smcMonthLabel(safeMonthState.suggested_month)}</b>.`;
  } else {
    el.style.display = 'none';
  }
}

function renderSafeMonthClosingsList() {
  const container = document.getElementById('safeMonthClosingsList');
  if (!container) return;
  if (!safeMonthClosings.length) {
    container.innerHTML = `<div class="empty-state"><div class="empty-state-icon">🔒</div><div>مفيش تقفيلات شهرية لسه</div></div>`;
    return;
  }
  const admin = isAdminUser();
  container.innerHTML = safeMonthClosings.map(c => {
    const reopened = !!c.reopened_at;
    const v = Number(c.variance || 0);
    const vText = c.counted_total == null ? 'بدون عدّ فعلي' : (Math.abs(v) < 0.005 ? 'العدّ مطابق' : (v > 0 ? `+${smcMoney(v)} زيادة` : `${smcMoney(v)} عجز`));
    const vClass = c.counted_total == null ? 'zero' : (Math.abs(v) < 0.005 ? 'zero' : (v > 0 ? 'positive' : 'negative'));
    const mismatch = Number(c.opening_mismatch) === 1;
    return `
      <div class="shift-closing-item" style="${reopened ? 'opacity:.65;' : ''}" onclick="toggleSafeMonthDetails(${c.id})">
        <div class="shift-closing-icon">${reopened ? '🔓' : '🔒'}</div>
        <div class="shift-closing-info">
          <div class="shift-closing-date">${smcMonthLabel(c.month)}
            <span style="color:var(--text-secondary); font-size:12px; font-weight:600;">• ${smcEsc(c.closed_by || '')} • ${formatDate(c.closed_at)}</span>
            ${reopened ? `<span class="wh-badge wh-badge--muted" style="margin-inline-start:6px">مفتوح — ${smcEsc(c.reopen_reason || '')}</span>` : ''}
            ${mismatch ? `<span class="wh-badge" style="margin-inline-start:6px;background:rgba(245,158,11,.15);color:#b45309">⚠️ الافتتاحي مايطابقش ختامي الشهر السابق</span>` : ''}
          </div>
          <div class="shift-closing-details">
            <div class="shift-closing-detail"><span>🏁</span><span>افتتاحي ${smcMoney(c.opening_total)}</span></div>
            <div class="shift-closing-detail"><span>📥</span><span>داخل ${smcMoney(c.in_total)}</span></div>
            <div class="shift-closing-detail"><span>📤</span><span>خارج ${smcMoney(c.out_total)}</span></div>
          </div>
          <div id="safeMonthDetails-${c.id}" style="display:none; margin-top:8px;"></div>
        </div>
        <div class="shift-closing-amount">
          <div class="shift-closing-total">${smcMoney(c.closing_total)}</div>
          <div class="shift-closing-diff ${vClass}">${vText}</div>
          ${admin && !reopened ? `<button class="btn btn-secondary btn-sm" style="margin-top:6px" onclick="event.stopPropagation(); askReopenSafeMonth(${c.id})">فتح الشهر</button>` : ''}
        </div>
      </div>`;
  }).join('');
}

function safeMonthWalletsTable(wallets, withCount) {
  const rows = (wallets || []).map(w => `<tr>
      <td>${smcEsc(w.name)} <span style="color:var(--text-secondary);font-size:11px">${w.type === 'cash' ? 'كاش' : w.type === 'bank' ? 'بنك' : 'محفظة'}</span></td>
      <td class="num">${smcMoney(w.opening)}</td>
      <td class="num" style="color:var(--success)">${smcMoney(w.in)}</td>
      <td class="num" style="color:var(--danger)">${smcMoney(w.out)}</td>
      <td class="num" style="font-weight:800">${smcMoney(w.closing)}</td>
      ${withCount ? `<td class="num">${Number(w.count || 0)}</td>` : ''}
    </tr>`).join('');
  return `<div class="wh-table-wrap"><table class="wh-table" style="width:100%">
    <thead><tr><th>المحفظة</th><th class="num">افتتاحي</th><th class="num">داخل</th><th class="num">خارج</th><th class="num">ختامي</th>${withCount ? '<th class="num">حركات</th>' : ''}</tr></thead>
    <tbody>${rows || '<tr><td colspan="6" style="text-align:center;color:var(--text-secondary)">مفيش محافظ</td></tr>'}</tbody>
  </table></div>`;
}

window.toggleSafeMonthDetails = function (id) {
  const c = safeMonthClosings.find(x => x.id === id);
  const el = document.getElementById(`safeMonthDetails-${id}`);
  if (!c || !el) return;
  if (el.style.display === 'none') {
    el.innerHTML = safeMonthWalletsTable(c.by_wallet, false)
      + (c.notes ? `<div style="margin-top:6px;font-size:12px;color:var(--text-secondary)">📝 ${smcEsc(c.notes)}</div>` : '')
      + (c.counted_total != null ? `<div style="margin-top:4px;font-size:12px">العدّ الفعلي: <b>${smcMoney(c.counted_total)}</b>${c.variance_tx_id ? ' — الفرق اتسجّل كحركة في الخزنة' : ''}</div>` : '');
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
};

window.previewSafeMonthClose = async function () {
  const pick = document.getElementById('safeMonthPick');
  const out = document.getElementById('safeMonthPreview');
  if (!pick || !out) return;
  if (!pick.value) { out.innerHTML = ''; return; }
  out.innerHTML = '<div style="color:var(--text-secondary);font-size:13px">جاري حساب اللقطة…</div>';
  try {
    const res = await fetch(`elos-db://safe-month-closings?month=${encodeURIComponent(pick.value)}&preview=1`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'فشل المعاينة');
    const t = data.totals || {};
    let head = '';
    if (data.not_finished) head = `<div class="summary-box" style="padding:10px 14px;margin-bottom:10px;border-right:3px solid var(--warning);font-size:13px">⏳ الشهر ده لسه ماخلصش — التقفيل بيبقى بعد نهايته.</div>`;
    else if (data.already_closed) head = `<div class="summary-box" style="padding:10px 14px;margin-bottom:10px;border-right:3px solid #6366f1;font-size:13px">🔒 الشهر ده متقفّل أصلاً (${formatDate(data.already_closed.closed_at)} • ${smcEsc(data.already_closed.closed_by || '')}). لو عايز تعيد تقفيله افتحه من القائمة تحت.</div>`;
    if (data.opening_mismatch && data.prev_closing) head += `<div class="summary-box" style="padding:10px 14px;margin-bottom:10px;border-right:3px solid var(--danger);font-size:13px">⚠️ الرصيد الافتتاحي (${smcMoney(t.opening)}) مايطابقش ختامي تقفيلة ${smcMonthLabel(data.prev_closing.month)} (${smcMoney(data.prev_closing.closing_total)}) — يعني حركة قديمة اتعدّلت بعد التقفيل. التقفيل هيتسجّل مع علامة تحذير.</div>`;
    const canClose = data.closable && isAdminUser();
    out.innerHTML = head
      + `<div style="display:flex;gap:14px;flex-wrap:wrap;margin-bottom:10px;font-size:13px">
           <span>الفترة: <b dir="ltr">${smcEsc(data.period_from)} → ${smcEsc(data.period_to)}</b></span>
           <span>افتتاحي <b>${smcMoney(t.opening)}</b></span>
           <span style="color:var(--success)">داخل <b>${smcMoney(t.in)}</b></span>
           <span style="color:var(--danger)">خارج <b>${smcMoney(t.out)}</b></span>
           <span>ختامي <b style="font-size:15px">${smcMoney(t.closing)}</b></span>
           <span style="color:var(--text-secondary)">${Number(t.count || 0)} حركة</span>
         </div>`
      + safeMonthWalletsTable(data.wallets, true)
      + (canClose ? `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px;align-items:end">
          <div>
            <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">الرصيد الفعلي بالعدّ (اختياري)</label>
            <input type="number" id="safeMonthCounted" class="form-input" step="0.01" placeholder="سيبه فاضي لو ما عدّيتش" oninput="updateSafeMonthVarianceHint(${t.closing})">
            <div id="safeMonthVarianceHint" style="font-size:12px;margin-top:4px;color:var(--text-secondary)"></div>
            <label style="display:flex;align-items:center;gap:6px;font-size:12.5px;margin-top:6px;cursor:pointer">
              <input type="checkbox" id="safeMonthRecordVariance"> تسجيل الفرق كحركة عجز/زيادة في الخزنة (زي تقفيل الدرج)
            </label>
          </div>
          <div>
            <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">ملاحظات</label>
            <input type="text" id="safeMonthNotes" class="form-input" maxlength="500" placeholder="اختياري">
            <button class="btn btn-primary" style="margin-top:8px;width:100%" onclick="confirmSafeMonthClose('${smcEsc(data.month)}', ${t.closing})">🔒 تقفيل ${smcMonthLabel(data.month)}</button>
          </div>
        </div>` : '');
  } catch (e) {
    out.innerHTML = `<div style="color:var(--danger);font-size:13px">❌ ${smcEsc(e.message)}</div>`;
  }
};

window.updateSafeMonthVarianceHint = function (closing) {
  const v = document.getElementById('safeMonthCounted')?.value;
  const hint = document.getElementById('safeMonthVarianceHint');
  if (!hint) return;
  if (v === '' || v == null) { hint.textContent = ''; return; }
  const diff = elosRound((Number(v) - Number(closing)));
  hint.innerHTML = Math.abs(diff) < 0.005 ? '✅ العدّ مطابق للدفتر' : (diff > 0 ? `<span style="color:var(--success)">زيادة ${smcMoney(diff)}</span>` : `<span style="color:var(--danger)">عجز ${smcMoney(Math.abs(diff))}</span>`);
};

window.confirmSafeMonthClose = async function (month, closing) {
  const countedRaw = document.getElementById('safeMonthCounted')?.value;
  const counted = (countedRaw === '' || countedRaw == null) ? null : Number(countedRaw);
  const recordVariance = !!document.getElementById('safeMonthRecordVariance')?.checked;
  const notes = document.getElementById('safeMonthNotes')?.value || '';
  const diff = counted == null ? 0 : elosRound((counted - closing));
  let msg = `تقفيل ${smcMonthLabel(month)}؟\n\nالرصيد الختامي الدفتري: ${smcMoney(closing)}`;
  if (counted != null) msg += `\nالعدّ الفعلي: ${smcMoney(counted)} (${Math.abs(diff) < 0.005 ? 'مطابق' : (diff > 0 ? 'زيادة ' : 'عجز ') + smcMoney(Math.abs(diff))})`;
  if (recordVariance && Math.abs(diff) >= 0.005) msg += `\n\n⚠️ هيتسجّل الفرق كحركة ${diff > 0 ? 'زيادة' : 'عجز'} في محفظة الكاش.`;
  msg += '\n\nبعد التقفيل حركات الشهر مايتعدّلوش ومايتحذفوش إلا بفتح الشهر.';
  const ok = typeof showConfirm === 'function' ? await showConfirm(msg, 'تقفيل', 'إلغاء', 'warning') : true;
  if (!ok) return;
  try {
    const res = await fetch('elos-db://safe-month-close', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ month, counted_total: counted, record_variance: recordVariance, notes }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'فشل التقفيل');
    showToast(`🔒 اتقفل ${smcMonthLabel(month)} — الختامي ${smcMoney(data.closing.closing_total)}` + (data.opening_mismatch ? ' (مع تحذير الافتتاحي)' : ''), data.opening_mismatch ? 'warning' : 'success', 6000);
    document.getElementById('safeMonthPreview').innerHTML = '';
    const pick = document.getElementById('safeMonthPick'); if (pick) pick.value = '';
    await loadSafeMonthClosings();
    if (data.variance_recorded) { await loadBalance(); await loadTransactions(); }
  } catch (e) {
    showToast('❌ ' + e.message, 'error', 6000);
  }
};

window.askReopenSafeMonth = function (id) {
  const c = safeMonthClosings.find(x => x.id === id);
  const el = document.getElementById(`safeMonthDetails-${id}`);
  if (!c || !el) return;
  el.style.display = 'block';
  el.innerHTML = `
    <div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;padding:8px;border:1px dashed var(--border);border-radius:8px" onclick="event.stopPropagation()">
      <div style="flex:1;min-width:220px">
        <label style="display:block;font-size:12px;color:var(--text-secondary);margin-bottom:4px">سبب فتح ${smcMonthLabel(c.month)} (بيتسجّل)</label>
        <input type="text" id="safeMonthReopenReason-${id}" class="form-input" maxlength="300" placeholder="مثال: تصحيح مصروف مسجّل غلط">
      </div>
      <button class="btn btn-primary btn-sm" onclick="reopenSafeMonth(${id})">🔓 فتح الشهر</button>
      <button class="btn btn-secondary btn-sm" onclick="toggleSafeMonthDetails(${id})">إلغاء</button>
    </div>`;
};

window.reopenSafeMonth = async function (id) {
  const reason = document.getElementById(`safeMonthReopenReason-${id}`)?.value?.trim() || '';
  if (reason.length < 3) { showToast('اكتب سبب فتح الشهر الأول', 'warning'); return; }
  try {
    const res = await fetch('elos-db://safe-month-reopen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, reason }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'فشل فتح الشهر');
    showToast('🔓 الشهر اتفتح — تقدر تعدّل حركاته، واقفله تاني لما تخلّص', 'success', 6000);
    await loadSafeMonthClosings();
    await loadBalance(); await loadTransactions();
  } catch (e) {
    showToast('❌ ' + e.message, 'error', 6000);
  }
};

// تحميل تقفيلات يومية الصيانة
async function loadRepairClosings() {
  try {
    const res = await fetch('elos-db://repair-day-closings?limit=50');
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();
    repairClosings = data.closings || [];

    renderRepairClosingsList();
    renderRepairClosingsTable();

    // تحديث عدد التقفيلات في التاب
    const countEl = document.getElementById('repairClosingsCount');
    if (countEl) countEl.textContent = repairClosings.length;

    // تحديث عدد نقطة البيع
    const posCountEl = document.getElementById('posClosingsCount');
    if (posCountEl) posCountEl.textContent = shiftClosings.length;

  } catch (error) {
    Logger.error('Error loading repair closings:', error);
  }
}

// ساعة التقفيلة — اليوم الواحد ممكن يبقى فيه أكتر من تقفيلة (شفتات)، والتاريخ
// لوحده مابيفرّقش بينهم. `closed_at` محفوظ بتوقيت الجهاز 'YYYY-MM-DD HH:MM:SS'.
//  قبل كده كان بيتعرض `closing_date` (تاريخ من غير وقت) بـformatDate، فالساعة
//  كانت بتطلع ثابتة وغلط («02:00 ص») على كل التقفيلات.
function repairClosingWhen(c) {
  const at = String((c && c.closed_at) || '');
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(at)) return formatDate(at.replace(' ', 'T'));
  return formatDate(c && c.closing_date);
}

// عرض قائمة تقفيلات الصيانة (الكروت في الصفحة الرئيسية)
function renderRepairClosingsList() {
  const container = document.getElementById('repairClosingsList');
  if (!container) return;

  if (!repairClosings || repairClosings.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">🔧</div>
        <div>لا توجد تقفيلات صيانة حالياً</div>
      </div>
    `;
    return;
  }

  const recent = repairClosings.slice(0, 5);

  container.innerHTML = recent.map(c => {
    const walletParts = [];
    if (Number(c.cash_total || 0) > 0) walletParts.push(`💵 ${Number(c.cash_total).toLocaleString()}`);
    if (Number(c.mobile_wallet_total || 0) > 0) walletParts.push(`📱 ${Number(c.mobile_wallet_total).toLocaleString()}`);
    if (Number(c.bank_total || 0) > 0) walletParts.push(`🏦 ${Number(c.bank_total).toLocaleString()}`);

    return `
      <div class="shift-closing-item" onclick="openRepairClosingDetails(${c.id})">
        <div class="shift-closing-icon" style="background: linear-gradient(135deg, rgba(245,158,11,0.15) 0%, rgba(249,115,22,0.15) 100%); border-color: rgba(245,158,11,0.3);">
          🔧
        </div>
        <div class="shift-closing-info">
          <div class="shift-closing-date">${repairClosingWhen(c)} <span style="color: var(--warning); font-size: 12px; font-weight: 600;">• ${escapeHtml(c.closed_by || 'غير محدد')}</span></div>
          <div class="shift-closing-details">
            <div class="shift-closing-detail">
              <span>📋</span>
              <span>${c.new_tickets || 0} جديدة</span>
            </div>
            <div class="shift-closing-detail">
              <span>✅</span>
              <span>${c.delivered_tickets || 0} تسليم</span>
            </div>
            <div class="shift-closing-detail">
              <span>${walletParts.join(' • ') || '-'}</span>
            </div>
          </div>
        </div>
        <div class="shift-closing-amount">
          <div class="shift-closing-total">${Number(c.collections || 0).toLocaleString()}</div>
          <div style="font-size: 11px; color: var(--text-secondary);">ج.م تحصيلات</div>
        </div>
      </div>
    `;
  }).join('');
}

// عرض جدول تقفيلات الصيانة (في المودال)
function renderRepairClosingsTable() {
  const tbody = document.getElementById('repairClosingsTableBody');
  if (!tbody) return;

  if (!repairClosings || repairClosings.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="empty-state">
          <div class="empty-state-icon">🔧</div>
          <div>لا توجد تقفيلات صيانة</div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = repairClosings.map((c, idx) => {
    return `
      <tr onclick="openRepairClosingDetails(${c.id})" style="cursor:pointer;">
        <td>${idx + 1}</td>
        <td>${repairClosingWhen(c)}</td>
        <td style="color: var(--warning); font-weight: 600;">${escapeHtml(c.closed_by || 'غير محدد')}</td>
        <td>${c.new_tickets || 0}</td>
        <td style="color: var(--success); font-weight: 600;">${c.delivered_tickets || 0}</td>
        <td style="font-weight: 700;">${Number(c.collections || 0).toLocaleString()}</td>
        <td>${Number(c.cash_total || 0).toLocaleString()}</td>
        <td>${Number(c.mobile_wallet_total || 0).toLocaleString()}</td>
        <td>${Number(c.bank_total || 0).toLocaleString()}</td>
      </tr>
    `;
  }).join('');
}

// فتح/إغلاق مودال قائمة تقفيلات الصيانة
function openRepairClosingsModal() {
  document.getElementById('repairClosingsModal').classList.add('show');
}

function closeRepairClosingsModal() {
  document.getElementById('repairClosingsModal').classList.remove('show');
}

// فتح/إغلاق مودال تفاصيل تقفيل صيانة
function closeRepairClosingDetailsModal() {
  document.getElementById('repairClosingDetailsModal').classList.remove('show');
}

async function openRepairClosingDetails(closingId) {
  const modal = document.getElementById('repairClosingDetailsModal');
  const headerEl = document.getElementById('rcDetailHeader');
  const statsEl = document.getElementById('rcStatsRow');
  const financialEl = document.getElementById('rcFinancialBox');
  const paymentsEl = document.getElementById('rcPaymentsList');
  const deliveredSection = document.getElementById('rcDeliveredSection');
  const deliveredEl = document.getElementById('rcDeliveredList');

  // Reset
  paymentsEl.innerHTML = '<p class="loading-text">جاري تحميل التفاصيل...</p>';
  deliveredSection.style.display = 'none';
  headerEl.innerHTML = '';
  statsEl.innerHTML = '';
  financialEl.innerHTML = '';

  modal.classList.add('show');

  // إيجاد بيانات التقفيل المحلية
  let closing = repairClosings.find(c => c.id === closingId);

  try {
    const res = await fetch(`elos-db://repair-day-closings/${closingId}/details`);
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();
    closing = data.closing || closing;
    const payments = data.payments || [];
    const deliveredTickets = data.delivered_tickets || [];

    // هيدر - التاريخ والموظف
    headerEl.innerHTML = `
      <div class="rc-date">📅 ${repairClosingWhen(closing)}</div>
      <div class="rc-employee">👤 ${escapeHtml(closing.closed_by || 'غير محدد')}</div>
    `;

    // بطاقات الإحصائيات
    statsEl.innerHTML = `
      <div class="rc-stat-card">
        <div class="rc-stat-icon">📋</div>
        <div class="rc-stat-value">${closing.new_tickets || 0}</div>
        <div class="rc-stat-label">تذاكر جديدة</div>
      </div>
      <div class="rc-stat-card">
        <div class="rc-stat-icon">✅</div>
        <div class="rc-stat-value" style="color: var(--success);">${closing.delivered_tickets || 0}</div>
        <div class="rc-stat-label">تم التسليم</div>
      </div>
      <div class="rc-stat-card">
        <div class="rc-stat-icon">❌</div>
        <div class="rc-stat-value" style="color: var(--danger);">${closing.cancelled_tickets || 0}</div>
        <div class="rc-stat-label">ملغاة</div>
      </div>
      <div class="rc-stat-card">
        <div class="rc-stat-icon">📂</div>
        <div class="rc-stat-value" style="color: var(--accent);">${closing.open_tickets || 0}</div>
        <div class="rc-stat-label">مفتوحة</div>
      </div>
    `;

    // الملخص المالي
    const deferredAmount = Number(data.deferred_amount || 0);
    const deferredCount = Number(data.deferred_count || 0);
    const deferredHtml = deferredAmount > 0.001 ? `
      <div class="rc-fin-row" style="padding: 8px 10px; margin-top: 4px; background: rgba(245,158,11,0.08); border-radius: 6px; border: 1px dashed rgba(245,158,11,0.4);">
        <span class="rc-fin-label" style="color: #f59e0b; font-weight: 600;">⏳ حسابات آجلة (${deferredCount} تذكرة)</span>
        <span class="rc-fin-value" style="color: #f59e0b; font-weight: 700;">${fmtMoney(deferredAmount, { abbrev: false })}</span>
      </div>
    ` : '';

    financialEl.innerHTML = `
      <div class="rc-fin-title">💰 الملخص المالي</div>
      <div class="rc-fin-row">
        <span class="rc-fin-label">إيرادات (فواتير مُسلَّمة)</span>
        <span class="rc-fin-value" style="color: var(--success);">${fmtMoney(Number(closing.revenue || 0), { abbrev: false })}</span>
      </div>
      <div class="rc-fin-row">
        <span class="rc-fin-label">التحصيلات (عربونات + دفعات)</span>
        <span class="rc-fin-value">${fmtMoney(Number(closing.collections || 0), { abbrev: false })}</span>
      </div>
      ${deferredHtml}
      <div class="rc-fin-divider"></div>
      <div class="rc-wallets-row">
        <div class="rc-wallet-item">
          <span>💵</span>
          <span>كاش:</span>
          <span class="rc-wallet-value">${Number(closing.cash_total || 0).toLocaleString()}</span>
        </div>
        <div class="rc-wallet-item">
          <span>📱</span>
          <span>محفظة:</span>
          <span class="rc-wallet-value">${Number(closing.mobile_wallet_total || 0).toLocaleString()}</span>
        </div>
        <div class="rc-wallet-item">
          <span>🏦</span>
          <span>بنكي:</span>
          <span class="rc-wallet-value">${Number(closing.bank_total || 0).toLocaleString()}</span>
        </div>
      </div>
      ${(closing.parts_cost > 0 || closing.net_profit !== undefined) ? `
      <div class="rc-fin-divider"></div>
      <div class="rc-fin-row">
        <span class="rc-fin-label">🔧 تكلفة القطع</span>
        <span class="rc-fin-value" style="color: var(--danger);">${fmtMoney(Number(closing.parts_cost || 0), { abbrev: false })}</span>
      </div>
      ${(closing.damaged_parts_loss || 0) > 0 ? `
      <div class="rc-fin-row">
        <span class="rc-fin-label">🗑️ منها خسائر قطع تالفة</span>
        <span class="rc-fin-value" style="color: var(--danger);">${fmtMoney(Number(closing.damaged_parts_loss || 0), { abbrev: false })}</span>
      </div>
      ` : ''}
      <div class="rc-fin-row">
        <span class="rc-fin-label">💵 صافي الربح</span>
        <span class="rc-fin-value" style="color: ${(closing.net_profit || 0) >= 0 ? 'var(--success)' : 'var(--danger)'};">${fmtMoney(Number(closing.net_profit || 0), { abbrev: false })}</span>
      </div>
      ` : ''}
    `;

    // تفاصيل المدفوعات
    if (payments.length === 0) {
      paymentsEl.innerHTML = '<p style="text-align: center; color: var(--text-secondary); padding: 16px;">لا توجد مدفوعات في هذا اليوم</p>';
    } else {
      const kindLabels = {
        deposit: { text: '💰 عربون / دفعة مقدمة', cls: 'deposit', icon: '💰' },
        final: { text: '✅ تحصيل نهائي (جهاز مُسلَّم)', cls: 'final', icon: '✅' },
        refund: { text: '↩️ استرداد', cls: 'refund', icon: '↩️' }
      };

      paymentsEl.innerHTML = payments.map(p => {
        const kind = kindLabels[p.effective_kind] || kindLabels.deposit;
        // اسم المحفظة من WALLET_CONFIG (المصدر الواحد) — كانت نسخة رابعة
        const wcfg = WALLET_CONFIG[p.wallet_type];
        const walletLabel = wcfg ? (wcfg.icon + ' ' + wcfg.name) : p.wallet_type;
        const isRefund = p.effective_kind === 'refund';

        return `
          <div class="rc-payment-item">
            <div class="rc-pay-icon ${kind.cls}">${kind.icon}</div>
            <div class="rc-pay-info">
              <div class="rc-pay-device">${escapeHtml(p.device_brand || '')} ${escapeHtml(p.device_model || 'جهاز')}</div>
              <div class="rc-pay-customer">${escapeHtml(p.customer_name || '-')} • تذكرة #${p.ticket_no || '-'}</div>
              <span class="rc-pay-kind-label ${kind.cls}">${kind.text}</span>
            </div>
            <div style="text-align: left;">
              <div class="rc-pay-amount ${isRefund ? 'refund' : ''}">${isRefund ? '-' : ''}${fmtMoney(Number(p.amount || 0), { abbrev: false })}</div>
              <div class="rc-pay-wallet-tag">${walletLabel}</div>
            </div>
          </div>
        `;
      }).join('');
    }

    // أجهزة تم تسليمها
    if (deliveredTickets.length > 0) {
      deliveredSection.style.display = 'block';
      deliveredEl.innerHTML = deliveredTickets.map(t => `
        <div class="rc-delivered-item">
          <div class="rc-del-info">
            <strong>#${t.ticket_no}</strong> • ${escapeHtml(t.device_brand || '')} ${escapeHtml(t.device_model || '')} • ${escapeHtml(t.customer_name || '-')}
          </div>
          <div class="rc-del-cost">${Number(t.total_cost || 0) > 0
            ? fmtMoney(Number(t.total_cost), { abbrev: false })
            : `مدفوع ${fmtMoney(Number(t.paid || 0), { abbrev: false })}`}</div>
        </div>
      `).join('');
    }

    // ⏳ التذاكر الآجلة — تذاكر مُسلَّمة لسه عليها متبقي
    const oldDeferredSection = document.getElementById('rcDeferredSection');
    if (oldDeferredSection) oldDeferredSection.remove();

    const deferredTickets = data.deferred_tickets || [];
    if (deferredTickets.length > 0) {
      const deferredSectionHtml = `
        <div id="rcDeferredSection">
          <h4 class="shift-details-section-title" style="margin-top: 16px; color: #f59e0b;">
            ⏳ تذاكر آجلة (عليها متبقي)
          </h4>
          <div class="rc-delivered-list">
            ${deferredTickets.map(t => `
              <div class="rc-delivered-item" style="border-right: 3px solid #f59e0b;">
                <div class="rc-del-info">
                  <strong>#${t.ticket_no}</strong> • ${escapeHtml(t.device_brand || '')} ${escapeHtml(t.device_model || '')} • ${escapeHtml(t.customer_name || '-')}
                  <div style="font-size: 11px; color: var(--text-muted); margin-top: 2px;">
                    التكلفة: ${Number(t.effective_cost || 0).toLocaleString()} • مدفوع: ${Number(t.paid || 0).toLocaleString()}
                  </div>
                </div>
                <div class="rc-del-cost" style="color: #f59e0b; font-weight: 700;">متبقي ${fmtMoney(Number(t.remaining || 0), { abbrev: false })}</div>
              </div>
            `).join('')}
          </div>
        </div>
      `;
      deliveredSection.insertAdjacentHTML('afterend', deferredSectionHtml);
    }

  } catch (error) {
    Logger.error('Error loading repair closing details:', error);
    paymentsEl.innerHTML = `<p style="text-align: center; color: var(--danger); padding: 16px;">❌ فشل في تحميل التفاصيل: ${escapeHtml(error.message)}</p>`;
  }
}

