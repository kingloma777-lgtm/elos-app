// clients.js - إدارة العملاء (محسّن ✅)

// Fallbacks if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const fmt = window.fmt;
// رمز العملة الحالي — لقيم الـ inputs اللي مبيوصلهاش مُبدِّل العملة (currency-relabel.js)
if (!window.curSym) window.curSym = () => { try { return JSON.parse(localStorage.getItem('appSettings') || '{}').currency || 'ج.م'; } catch (e) { return 'ج.م'; } };
const curSym = window.curSym;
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
const escapeHtml = window.escapeHtml;


// تكلفة تذكرة الصيانة بعد الخصم بقت في js/client-statement-builder.js (repairTicketCost)

let currentClientRev = 0;
let clients = [];
let paymentWallets = []; // ✅ المحافظ الفعلية من قاعدة البيانات
let individualWalletBalances = []; // ✅ أرصدة المحافظ الفردية

// ✅ تحميل المحافظ الفعلية
async function loadPaymentWallets() {
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    if (!res.ok) throw new Error(await res.text());
    paymentWallets = await res.json();
    return paymentWallets;
  } catch (error) {
    Logger.error('Failed to load payment wallets:', error);
    return [];
  }
}

// ✅ تحديث قائمة المحافظ حسب النوع
async function updateClientPaymentWalletsList() {
  const walletTypeSelect = document.getElementById('paymentWalletType');
  const walletSelectGroup = document.getElementById('clientPaymentWalletSelectGroup');
  const walletSelect = document.getElementById('clientPaymentWalletSelect');
  
  if (!walletTypeSelect || !walletSelectGroup || !walletSelect) return;
  
  const walletType = walletTypeSelect.value;
  
  // Load wallets if not already loaded
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // Filter wallets by type
  const filteredWallets = paymentWallets.filter(w => w.type === walletType);
  
  if (filteredWallets.length === 0) {
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    updateClientPaymentWalletBalance();
    return;
  }
  
  // Show the select and populate options
  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    walletSelectGroup.style.display = 'block';
    walletSelect.innerHTML = filteredWallets.map(w => {
      const isDefault = w.is_default ? ' (افتراضي)' : '';
      const displayName = w.name + isDefault;
      return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
    }).join('');
  } else {
    walletSelectGroup.style.display = 'none';
  }
  
  updateClientPaymentWalletBalance();
}

// ✅ تحديث رصيد المحفظة المختارة
async function updateClientPaymentWalletBalance() {
  const walletTypeSelect = document.getElementById('paymentWalletType');
  const walletSelect = document.getElementById('clientPaymentWalletSelect');
  const balanceInput = document.getElementById('clientPaymentWalletBalance');
  
  if (!walletTypeSelect || !balanceInput) return;
  
  const walletType = walletTypeSelect.value;
  
  try {
    const res = await fetch('elos-db://safe-balance');
    if (res.ok) {
      const data = await res.json();
      
      let balance = 0;
      
      // ✅ إذا كان هناك محفظة محددة (wallet_id)
      if (walletSelect && walletSelect.value && data.wallets && Array.isArray(data.wallets)) {
        const walletId = parseInt(walletSelect.value);
        const wallet = data.wallets.find(w => w.id == walletId);
        if (wallet) {
          balance = Number(wallet.balance || 0);
        }
      } else {
        // استخدام الرصيد المجمع حسب النوع (للتوافق العكسي)
        if (data.wallets && Array.isArray(data.wallets)) {
          data.wallets.forEach(w => {
            if (w.type === walletType) balance += Number(w.balance || 0);
          });
        } else if (data.wallets && typeof data.wallets === 'object') {
          balance = Number(data.wallets[walletType]?.balance || 0);
        }
      }
      
      balanceInput.value = fmt(balance) + ' ' + curSym();
      balanceInput.style.color = balance > 0 ? 'var(--success)' : 'var(--danger)';
    } else {
      balanceInput.value = 'غير متاح';
      balanceInput.style.color = 'var(--text-secondary)';
    }
  } catch (e) {
    Logger.error('[WALLET BALANCE] Error:', e);
    balanceInput.value = 'خطأ';
    balanceInput.style.color = 'var(--danger)';
  }
}
window.updateClientPaymentWalletsList = updateClientPaymentWalletsList;

// ═══════════════════════════════════════
// 🔒 التحقق من الصلاحيات
// ═══════════════════════════════════════
function checkPermission(action = 'edit') {
  if (!window.currentUser) {
    showError('يجب تسجيل الدخول أولاً');
    return false;
  }
  
  // المشاهد (viewer) لا يمكنه التعديل أو الحذف
  if (window.currentUser.role === 'viewer') {
    showError('ليس لديك صلاحية لتنفيذ هذا الإجراء');
    return false;
  }
  
  return true;
}

// تحميل البيانات عند فتح الصفحة
window.addEventListener('DOMContentLoaded', () => {
  loadClients(); // ✅ loadClients يحدّث الإحصائيات داخلياً (لا حاجة لاستدعاء loadStats منفصل)

  // إعداد البحث (مع debounce لتقليل الطلبات على كل ضغطة)
  // البحث بيروح للسيرفر ومعاه باقي الحالة (فلتر/فئات/فرز) — كان بيمسح
  // الفلاتر ضمنيًا لأنه كان بينادي راوت تاني بلا حالة.
  let searchTimer = null;
  document.getElementById('searchBox').addEventListener('input', (e) => {
    const query = e.target.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (typeof reloadClients === 'function') reloadClients({ q: query, page: 1 });
      else loadClients();
    }, 300);
  });

  // إعداد نموذج إضافة/تعديل العميل
  document.getElementById('clientForm').addEventListener('submit', (e) => {
    e.preventDefault();
    saveClient();
  });

  // إعداد نموذج الدفع
  document.getElementById('paymentForm').addEventListener('submit', (e) => {
    e.preventDefault();
    processPayment();
  });

  // إعداد نموذج الدفع للعميل
  document.getElementById('payoutForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    processPayout();
  });
});


// ═══════════════════════════════════════
// 📋 تحميل قائمة العملاء
// ═══════════════════════════════════════
// المدخل الموحّد لإعادة تحميل الصفحة: `reloadClients` بتجيب الصفحة
// الحالية من السيرفر بكل الحالة، و`loadStats` بتجيب الكروت الستة —
// الاتنين server-side فمفيش رقم بيتحسب من نسخة قديمة في الذاكرة.
// (ده اللي بيقفل باج «الأرقام بترجع قديمة بعد الدفع».)
async function loadClients() {
  try {
    if (typeof reloadClients === 'function') await reloadClients({});
    await loadStats();
  } catch (error) {
    Logger.error('خطأ في تحميل العملاء:', error);
    showError('فشل تحميل قائمة العملاء: ' + error.message);
  }
}

// ═══════════════════════════════════════
// 🔍 البحث عن العملاء
// ═══════════════════════════════════════
// اتساب كـalias — البحث بقى جزء من حالة `reloadClients` مش مسار منفصل
async function searchClients(query) {
  try {
    if (typeof reloadClients === 'function') await reloadClients({ q: query, page: 1 });
  } catch (error) {
    Logger.error('خطأ في البحث:', error);
    showError('فشل البحث عن العملاء');
  }
}



// ═══════════════════════════════════════
// ➕ فتح نافذة إضافة عميل جديد
// ═══════════════════════════════════════
function openAddModal() {
  if (!checkPermission('add')) return;

  document.getElementById('modalTitle').textContent = 'إضافة عميل جديد';
  document.getElementById('clientForm').reset();
  document.getElementById('clientId').value = '';
  currentClientRev = 0;
  document.getElementById('clientModal').classList.add('active');

  // ✅ إصلاح مشكلة تعليق الـ Input - التركيز بعد فتح الـ Modal
  setTimeout(() => {
    const firstInput = document.getElementById('clientName');
    if (firstInput) {
      firstInput.focus();
      firstInput.select();
    }
  }, 100);
}

// ═══════════════════════════════════════
// ✏️ فتح نافذة تعديل عميل
// ═══════════════════════════════════════
async function editClient(id) {
  if (!checkPermission('edit')) return;
  
  try {
    const res = await fetch(`elos-db://clients?id=${id}`);
    if (!res.ok) throw new Error('فشل تحميل بيانات العميل');
    
    const client = await res.json();
    if (!client) {
      showError('العميل غير موجود');
      return;
    }
    
    document.getElementById('modalTitle').textContent = 'تعديل بيانات العميل';
    // 🛡️ النسخة اللي فتحنا عليها — بترجع مع الحفظ عشان مانضيّعش تعديل جلسة تانية
    currentClientRev = Number(client.rev || 0);
    document.getElementById('clientId').value = client.id;
    document.getElementById('clientName').value = client.name;
    document.getElementById('clientPhone').value = client.phone || '';
    document.getElementById('clientAddress').value = client.address || '';
    document.getElementById('clientBalance').value = client.opening_balance ?? client.balance ?? 0;
    document.getElementById('clientNotes').value = client.notes || '';
    const catEl = document.getElementById('clientCategory');
    if (catEl) catEl.value = client.category || 'regular';
    const climEl = document.getElementById('clientCreditLimit');
    if (climEl) climEl.value = client.credit_limit || 0;
    const typeEl = document.getElementById('clientType');
    if (typeEl) typeEl.value = client.client_type || 'sales';

    document.getElementById('clientModal').classList.add('active');

    // ✅ إصلاح مشكلة تعليق الـ Input - التركيز بعد فتح الـ Modal
    setTimeout(() => {
      const firstInput = document.getElementById('clientName');
      if (firstInput) {
        firstInput.focus();
        firstInput.select();
      }
    }, 100);
  } catch (error) {
    Logger.error('خطأ في تحميل بيانات العميل:', error);
    showError('فشل تحميل بيانات العميل');
  }
}


// ═══════════════════════════════════════
// 💾 حفظ بيانات العميل (إضافة أو تعديل)
// ═══════════════════════════════════════
async function saveClient() {
  if (!checkPermission('save')) return;
  
  const id = document.getElementById('clientId').value;
  const name = document.getElementById('clientName').value.trim();
  const phone = document.getElementById('clientPhone').value.trim();
  const address = document.getElementById('clientAddress').value.trim();
  const notes = document.getElementById('clientNotes').value.trim();
  
  if (!name) {
    showError('الرجاء إدخال اسم العميل');
    return;
  }
  
  try {
    const endpoint = id ? 'clients-update' : 'clients-add';
    const openingBalance = parseFloat(document.getElementById('clientBalance').value) || 0;
    const category = document.getElementById('clientCategory')?.value || 'regular';
    const creditLimit = parseFloat(document.getElementById('clientCreditLimit')?.value) || 0;
    const clientType = document.getElementById('clientType')?.value || 'sales';
    const payload = id
      // 🛡️ expected_rev = النسخة اللي الشاشة قرأتها؛ لو الصف اتعدّل من جلسة
      //    تانية السيرفر بيرفض بدل ما نضيّع تعديل حد (AUTH-004).
      ? { id: parseInt(id), name, phone, address, notes, opening_balance: openingBalance, category, credit_limit: creditLimit, client_type: clientType, expected_rev: currentClientRev }
      : { name, phone, address, opening_balance: openingBalance, notes, category, credit_limit: creditLimit, client_type: clientType };
    
    const res = await fetch(`elos-db://${endpoint}`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    
    if (!res.ok) {
      if (res.status === 409) {
        // حد تاني حفظ نفس العميل وإحنا فاتحينه — بنحدّث بدل ما ندوس عليه
        const conflict = await res.json().catch(() => ({}));
        showError(conflict.error || 'السجل اتعدّل من جلسة تانية — تم التحديث');
        closeModal();
        await loadClients();
        return;
      }
      const error = await res.text();
      throw new Error(error);
    }
    
    const result = await res.json();
    if (result.ok) {
      showSuccess(id ? 'تم تحديث بيانات العميل بنجاح' : 'تم إضافة العميل بنجاح');
      closeModal();
      await loadClients(); // ✅ استخدام await لضمان التحديث
    }
  } catch (error) {
    Logger.error('خطأ في حفظ العميل:', error);
    showError('فشل حفظ بيانات العميل: ' + error.message);
  }
}

// ═══════════════════════════════════════
// 🗑️ حذف عميل (Soft Delete للعملاء مع مبيعات)
// ═══════════════════════════════════════
async function deleteClient(id) {
  if (!checkPermission('delete')) return;

  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm(
    'هل أنت متأكد من حذف هذا العميل؟\n\nإذا كان لديه مبيعات مسجلة، سيتم إخفاؤه من القائمة مع الاحتفاظ بسجلاته.',
    'حذف',
    'إلغاء',
    'danger'
  );
  if (!confirmed) {
    return;
  }

  try {
    const res = await fetch('elos-db://clients-delete', {
      method: 'POST',
      body: JSON.stringify({ id })
    });

    if (!res.ok) {
      const error = await res.text();
      throw new Error(error);
    }

    const result = await res.json();
    if (result.ok) {
      if (result.softDeleted) {
        // تم إخفاء العميل (Soft Delete)
        showSuccess(`تم إخفاء العميل من القائمة.\nالسبب: لديه ${result.salesCount} عملية بيع مسجلة.\n\nسجلاته محفوظة في النظام.`);
      } else {
        // تم حذف العميل نهائياً (Hard Delete)
        showSuccess('تم حذف العميل نهائياً.');
      }
      await loadClients(); // ✅ تحديث القائمة والإحصائيات
    }
  } catch (error) {
    Logger.error('خطأ في حذف العميل:', error);
    showError('فشل حذف العميل: ' + error.message);
  }
}

// ═══════════════════════════════════════
// 💰 فتح نافذة تحصيل دفعة
// ═══════════════════════════════════════
async function openPaymentModal(id) {
  if (!checkPermission('payment')) return;
  
  try {
    const res = await fetch(`elos-db://clients?id=${id}`);
    if (!res.ok) throw new Error('فشل تحميل بيانات العميل');
    
    const client = await res.json();
    if (!client) {
      showError('العميل غير موجود');
      return;
    }
    
    // ✅ التحقق من أن العميل لديه رصيد مدين فعلاً
    if (client.balance <= 0) {
      showError('هذا العميل ليس لديه رصيد مدين');
      return;
    }
    
    document.getElementById('paymentClientId').value = client.id;
    document.getElementById('paymentClientName').value = client.name;
    document.getElementById('paymentCurrentBalance').value = `${client.balance.toFixed(elosDp())} ${curSym()}`;
    document.getElementById('paymentAmount').value = '';
    document.getElementById('paymentAmount').max = client.balance; // ✅ تحديد الحد الأقصى
    
    // ✅ تحميل المحافظ وتحديث القائمة
    await loadPaymentWallets();
    document.getElementById('paymentWalletType').value = 'cash';
    await updateClientPaymentWalletsList();
    
    document.getElementById('paymentModal').classList.add('active');
    
    // التركيز على حقل المبلغ
    setTimeout(() => {
      document.getElementById('paymentAmount').focus();
    }, 300);
  } catch (error) {
    Logger.error('خطأ في تحميل بيانات العميل:', error);
    showError('فشل تحميل بيانات العميل');
  }
}

// ═══════════════════════════════════════
// 💸 معالجة تحصيل الدفعة
// ═══════════════════════════════════════
async function processPayment() {
  if (!checkPermission('payment')) return;
  
  const clientId = parseInt(document.getElementById('paymentClientId').value);
  const amount = parseFloat(document.getElementById('paymentAmount').value);
  const currentBalanceStr = document.getElementById('paymentCurrentBalance').value;
  const currentBalance = parseFloat(currentBalanceStr.replace(/[^\d.-]/g, ''));
  
  if (!amount || amount <= 0) {
    showError('الرجاء إدخال مبلغ صحيح');
    return;
  }
  
  // ✅ التحقق من عدم تجاوز الرصيد المستحق
  if (amount > currentBalance) {
    showError(`المبلغ المدخل (${fmtMoney(amount, { abbrev: false })}) أكبر من الرصيد المستحق (${fmtMoney(currentBalance, { abbrev: false })})`);
    return;
  }
  
  try {
    // ✅ الحصول على المحفظة المختارة
    const walletType = document.getElementById('paymentWalletType')?.value || 'cash';
    const walletSelect = document.getElementById('clientPaymentWalletSelect');
    const walletId = (walletSelect && walletSelect.value && (walletType === 'mobile_wallet' || walletType === 'bank')) 
      ? parseInt(walletSelect.value) : null;
    
    const res = await fetch('elos-db://clients-payment', {
      method: 'POST',
      body: JSON.stringify({ 
        client_id: clientId, 
        amount,
        wallet_type: walletType, // للتوافق العكسي
        wallet_id: walletId // ✅ المحفظة المحددة
      })
    });
    
    if (!res.ok) {
      const error = await res.text();
      throw new Error(error);
    }
    
    const result = await res.json();
    if (result.ok) {
      showSuccess(`تم تحصيل ${fmtMoney(amount, { abbrev: false })} بنجاح`);
      closePaymentModal();
      await loadClients(); // ✅ تحديث القائمة والإحصائيات
      notifyWalletsChanged(); // 🔔 الفلوس دخلت محفظة — الخزينة وPOS لازم يعرفوا
    }
  } catch (error) {
    Logger.error('خطأ في تحصيل الدفعة:', error);
    showError('فشل تحصيل الدفعة: ' + error.message);
  }
}

// ═══════════════════════════════════════
// 🚪 إغلاق النوافذ
// ═══════════════════════════════════════
function closeModal() {
  document.getElementById('clientModal').classList.remove('active');
  document.getElementById('clientForm').reset();
  
  // ✅ إعادة تفعيل الحقول (في حالة كانت معطلة للمشاهد)
  document.querySelectorAll('#clientModal input, #clientModal textarea, #clientModal select').forEach(input => {
    input.disabled = false;
  });
  document.querySelector('#clientModal .btn-primary').style.display = '';
}

function closePaymentModal() {
  document.getElementById('paymentModal').classList.remove('active');
  document.getElementById('paymentForm').reset();
}

// ═══════════════════════════════════════
// 💸 دفع للعميل (Payout)
// ═══════════════════════════════════════
async function openPayoutModal(id) {
  if (!checkPermission('payment')) return;

  try {
    const res = await fetch(`elos-db://clients?id=${id}`);
    if (!res.ok) throw new Error('فشل تحميل بيانات العميل');

    const client = await res.json();
    if (!client) { showError('العميل غير موجود'); return; }

    if (client.balance >= 0) {
      showError('هذا العميل ليس لديه رصيد دائن');
      return;
    }

    const creditAmount = Math.abs(client.balance);

    document.getElementById('payoutClientId').value = client.id;
    document.getElementById('payoutClientName').value = client.name;
    document.getElementById('payoutCurrentBalance').value = `${creditAmount.toFixed(elosDp())} ${curSym()}`;
    document.getElementById('payoutAmount').value = '';
    document.getElementById('payoutAmount').max = creditAmount;

    await loadPaymentWallets();
    document.getElementById('payoutWalletType').value = 'cash';
    await updatePayoutWalletsList();

    document.getElementById('payoutModal').classList.add('active');
    setTimeout(() => { document.getElementById('payoutAmount').focus(); }, 300);
  } catch (error) {
    Logger.error('خطأ في تحميل بيانات العميل:', error);
    showError('فشل تحميل بيانات العميل');
  }
}

async function updatePayoutWalletsList() {
  const walletTypeSelect = document.getElementById('payoutWalletType');
  const walletSelectGroup = document.getElementById('payoutWalletSelectGroup');
  const walletSelect = document.getElementById('payoutWalletSelect');

  if (!walletTypeSelect || !walletSelectGroup || !walletSelect) return;

  const walletType = walletTypeSelect.value;
  if (paymentWallets.length === 0) await loadPaymentWallets();

  const filteredWallets = paymentWallets.filter(w => w.type === walletType);

  if (filteredWallets.length === 0) {
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    updatePayoutWalletBalance();
    return;
  }

  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    walletSelectGroup.style.display = 'block';
    walletSelect.innerHTML = filteredWallets.map(w => {
      const isDefault = w.is_default ? ' (افتراضي)' : '';
      return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${escapeHtml(w.name)}${isDefault}</option>`;
    }).join('');
  } else {
    walletSelectGroup.style.display = 'none';
  }

  updatePayoutWalletBalance();
}

async function updatePayoutWalletBalance() {
  const walletTypeSelect = document.getElementById('payoutWalletType');
  const walletSelect = document.getElementById('payoutWalletSelect');
  const balanceInput = document.getElementById('payoutWalletBalance');

  if (!walletTypeSelect || !balanceInput) return;
  const walletType = walletTypeSelect.value;

  try {
    const res = await fetch('elos-db://safe-balance');
    if (res.ok) {
      const data = await res.json();
      let balance = 0;

      if (walletSelect && walletSelect.value && data.wallets && Array.isArray(data.wallets)) {
        const walletId = parseInt(walletSelect.value);
        const wallet = data.wallets.find(w => w.id == walletId);
        if (wallet) balance = Number(wallet.balance || 0);
      } else if (data.wallets && Array.isArray(data.wallets)) {
        data.wallets.forEach(w => {
          if (w.type === walletType) balance += Number(w.balance || 0);
        });
      }

      balanceInput.value = `${balance.toFixed(elosDp())} ${curSym()}`;
      balanceInput.style.color = balance > 0 ? 'var(--success)' : 'var(--danger)';
    }
  } catch (e) {
    balanceInput.value = 'خطأ في التحميل';
  }
}

async function processPayout() {
  if (!checkPermission('payment')) return;

  const clientId = parseInt(document.getElementById('payoutClientId').value);
  const amount = parseFloat(document.getElementById('payoutAmount').value);
  const creditStr = document.getElementById('payoutCurrentBalance').value;
  const creditAmount = parseFloat(creditStr.replace(/[^\d.-]/g, ''));
  const notes = document.getElementById('payoutNotes')?.value || '';

  if (!amount || amount <= 0) { showError('الرجاء إدخال مبلغ صحيح'); return; }
  if (amount > creditAmount) {
    showError(`المبلغ المدخل (${fmtMoney(amount, { abbrev: false })}) أكبر من الرصيد الدائن (${fmtMoney(creditAmount, { abbrev: false })})`);
    return;
  }

  try {
    const walletType = document.getElementById('payoutWalletType')?.value || 'cash';
    const walletSelect = document.getElementById('payoutWalletSelect');
    const walletId = (walletSelect && walletSelect.value && (walletType === 'mobile_wallet' || walletType === 'bank'))
      ? parseInt(walletSelect.value) : null;

    const res = await fetch('elos-db://clients-payout', {
      method: 'POST',
      body: JSON.stringify({
        client_id: clientId,
        amount,
        wallet_type: walletType,
        wallet_id: walletId,
        notes
      })
    });

    if (!res.ok) {
      const error = await res.text();
      throw new Error(error);
    }

    const result = await res.json();
    if (result.ok) {
      showSuccess(`تم دفع ${fmtMoney(amount, { abbrev: false })} للعميل بنجاح`);
      closePayoutModal();
      await loadClients();
      notifyWalletsChanged(); // 🔔 فلوس خرجت من محفظة
    }
  } catch (error) {
    Logger.error('خطأ في دفع للعميل:', error);
    showError('فشل الدفع: ' + error.message);
  }
}

function closePayoutModal() {
  document.getElementById('payoutModal').classList.remove('active');
  document.getElementById('payoutForm').reset();
}

// ═══════════════════════════════════════
// 📢 رسائل التنبيه (Toast System)
// ═══════════════════════════════════════
function showError(message) {
  showToast(message, 'error');
}

function showSuccess(message) {
  showToast(message, 'success');
}



// ═══════════════════════════════════════════════════════════════════
// 👤 جلب عميل واحد — من السيرفر مش من الذاكرة (Phase 4)
// ═══════════════════════════════════════════════════════════════════
// التلات مسارات (PDF/طباعة/واتساب) كانوا بيدوّروا في مصفوفة `clients`
// المحمّلة. بعد ما الترقيم بقى server-side، المصفوفة دي فيها **صفحة
// واحدة بس** — فتصدير كشف عميل من صفحة تانية كان هيقول «العميل غير
// موجود». والأخطر: لو لقاه، الرصيد بتاعه ممكن يكون قديم.
// السيرفر هو المصدر — نفس `clientBalanceSQL` بتاعة الجدول والكشف.
async function fetchClientById(clientId) {
  if (window.currentStatementClient && window.currentStatementClient.id == clientId) {
    return window.currentStatementClient;
  }
  try {
    const res = await fetch(`elos-db://clients?id=${encodeURIComponent(clientId)}`);
    if (res.ok) {
      const c = await res.json();
      if (c && c.id) return c;
    }
  } catch (_) {}
  return null;
}

// ═══════════════════════════════════════
// 📄 تصدير كشف حساب العميل PDF
// ═══════════════════════════════════════
// 📄 صفوف الطباعة/الـPDF + الملخص — من نفس البنّاء اللي بتستخدمه الشاشة
//    (js/client-statement-builder.js). قبل كده كل واحد كان بيبني لوحده: «دفع للعميل»
//    كان ساقط من المطبوع ورصيده بيتجاهله، فالمطبوع كان بيقول رقم والشاشة رقم تاني.
//    المشتريات من العميل بتفضل صفوف معلومات بس (عليه = دفع = 0) زي ما كانت.
function buildPrintableClientStatement(client, data) {
  const showItemDetails = JSON.parse(localStorage.getItem('appSettings') || '{}').printerShowDetails !== false;
  const out = window.ElosClientStatementBuilder.printableStatement(data, client, {
    showItemDetails,
    money: (n) => fmtMoney(n, { abbrev: false })
  });
  return { transactions: out.rows, summary: out.summary };
}

async function exportClientStatementPDF(clientId) {
  const client = await fetchClientById(clientId);
  if (!client) {
    showError('العميل غير موجود');
    return;
  }

  try {
    showToast('⏳ جاري إنشاء كشف الحساب...', 'info');

    const response = await fetch(`elos-db://client-statement?id=${clientId}`);
    if (!response.ok) throw new Error('Failed to load');

    const data = await response.json();
    // 📄 نفس صفوف ورصيد الشاشة بالحرف — buildPrintableClientStatement
    const { transactions, summary: summaryData } = buildPrintableClientStatement(client, data);

    // تحميل المكتبات
    await loadPDFLibraries();

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const pageHeight = pdf.internal.pageSize.getHeight();
    const margin = 10;
    const contentWidth = pageWidth - (margin * 2);


    // تقسيم المعاملات - 10 في كل صفحة
    const ROWS_PER_PAGE = 10;
    const totalPages = Math.max(1, Math.ceil(transactions.length / ROWS_PER_PAGE));

    for (let page = 0; page < totalPages; page++) {
      // الحصول على المعاملات الخاصة بهذه الصفحة
      const startIdx = page * ROWS_PER_PAGE;
      const pageTransactions = transactions.slice(startIdx, startIdx + ROWS_PER_PAGE);

      // إنشاء محتوى HTML لهذه الصفحة
      const printContent = generateClientStatementHTML(client, pageTransactions, summaryData, page + 1, totalPages, startIdx);

      // إنشاء iframe مخفي
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;';
      document.body.appendChild(iframe);
      iframe.contentDocument.write(printContent);
      iframe.contentDocument.close();

      // انتظار تحميل المحتوى
      await new Promise(resolve => setTimeout(resolve, 500));

      const body = iframe.contentDocument.body;

      // تحويل لـ canvas
      const canvas = await html2canvas(body, {
        scale: 2,
        useCORS: true,
        allowTaint: true,
        backgroundColor: '#ffffff',
        width: 794,
        windowWidth: 794
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.95);
      const imgWidth = contentWidth;
      const imgHeight = (canvas.height * contentWidth) / canvas.width;

      // إضافة صفحة جديدة (ما عدا الأولى)
      if (page > 0) {
        pdf.addPage();
      }

      pdf.addImage(imgData, 'JPEG', margin, margin, imgWidth, imgHeight);

      // تنظيف الـ iframe
      document.body.removeChild(iframe);
    }

    // حفظ الملف
    const fileName = `كشف_حساب_${client.name.replace(/\s+/g, '_')}_${localDateStr()}.pdf`;
    pdf.save(fileName);

    showSuccess('تم حفظ كشف الحساب بنجاح');

  } catch (error) {
    Logger.error('Export PDF error:', error);
    showError('فشل إنشاء كشف الحساب: ' + error.message);
  }
}

// تحميل المكتبات
async function loadPDFLibraries() {
  const libs = [
    { name: 'html2canvas', url: 'libs/html2canvas.min.js', check: () => window.html2canvas },
    { name: 'jspdf', url: 'libs/jspdf.min.js', check: () => window.jspdf }
  ];
  for (const lib of libs) {
    if (!lib.check()) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = lib.url;
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
      });
    }
  }
}

function generateClientStatementHTML(client, transactions, summary, currentPage = 1, totalPages = 1, startIdx = 0) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || 'ElOs';
  const companyLogo = settings.companyLogo || null;
  const companyPhone = escapeHtml(settings.companyPhone || '');
  const companyAddress = escapeHtml(settings.companyAddress || '');
  const footerMessage = escapeHtml(settings.printerFooterMessage || 'شكراً لتعاملكم معنا');
  const today = new Date().toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const logoHTML = companyLogo
    ? `<img src="${companyLogo}" alt="Logo" style="width: 60px; height: 60px; object-fit: contain; border-radius: 10px;">`
    : `<div style="width: 60px; height: 60px; background: linear-gradient(135deg, #3b82f6, #2563eb); border-radius: 10px; display: flex; align-items: center; justify-content: center; color: white; font-size: 24px; font-weight: bold;">${companyName.charAt(0)}</div>`;

  // رقم الصفحة
  const pageInfo = totalPages > 1 ? `<span style="font-size: 12px; color: #666;">صفحة ${currentPage} من ${totalPages}</span>` : '';

  const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });

  const __statementHTML = `
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>كشف حساب - ${escapeHtml(client.name)}</title>
      <!-- بدون خط خارجي (يعمل offline): يستخدم Cairo إن كان مثبتاً على النظام وإلا Segoe UI/Tahoma -->
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body {
          font-family: 'Cairo', 'Segoe UI', Tahoma, sans-serif;
          background: white;
          color: #1a1a2e;
          padding: 30px;
          line-height: 1.6;
          direction: rtl;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 3px solid #3b82f6;
          padding-bottom: 20px;
          margin-bottom: 25px;
        }
        .company-info {
          display: flex;
          align-items: center;
          gap: 15px;
        }
        .company-info h1 {
          font-size: 26px;
          color: #3b82f6;
          font-weight: 800;
        }
        .company-info p {
          color: #666;
          font-size: 12px;
        }
        .statement-info {
          text-align: left;
        }
        .statement-info h2 {
          font-size: 18px;
          color: #333;
          margin-bottom: 5px;
        }
        .statement-info p {
          font-size: 12px;
          color: #666;
        }
        .client-card {
          background: linear-gradient(135deg, #f8f9fa 0%, #e9ecef 100%);
          border-radius: 12px;
          padding: 20px;
          margin-bottom: 25px;
          border-right: 5px solid #3b82f6;
        }
        .client-card h3 {
          font-size: 20px;
          color: #333;
          margin-bottom: 10px;
          font-weight: 700;
        }
        .client-card .info-row {
          display: flex;
          gap: 40px;
          margin-top: 8px;
        }
        .client-card .info-item {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 14px;
        }
        .client-card .info-item .label { color: #666; }
        .client-card .info-item .value { font-weight: 600; color: #333; }
        .summary-cards {
          display: flex;
          gap: 15px;
          margin-bottom: 25px;
        }
        .summary-card {
          flex: 1;
          background: white;
          border: 2px solid #eee;
          border-radius: 12px;
          padding: 18px;
          text-align: center;
        }
        .summary-card.sales { border-top: 4px solid #ef4444; }
        .summary-card.payment { border-top: 4px solid #10b981; }
        .summary-card.balance { border-top: 4px solid #3b82f6; }
        .summary-card .label {
          font-size: 12px;
          color: #666;
          margin-bottom: 8px;
          font-weight: 600;
        }
        .summary-card .value {
          font-size: 22px;
          font-weight: 800;
        }
        .summary-card.sales .value { color: #ef4444; }
        .summary-card.payment .value { color: #10b981; }
        .summary-card.balance .value { color: #3b82f6; }
        .section-title {
          font-size: 16px;
          font-weight: 700;
          color: #333;
          margin-bottom: 12px;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 10px;
          font-size: 12px;
        }
        th {
          background: #3b82f6;
          color: white;
          padding: 12px 10px;
          text-align: center;
          font-weight: 700;
          font-size: 11px;
        }
        th:first-child { border-radius: 0 8px 0 0; }
        th:last-child { border-radius: 8px 0 0 0; }
        td {
          padding: 10px;
          border-bottom: 1px solid #eee;
          text-align: center;
        }
        tr:nth-child(even) { background: #f8f9fa; }
        .type-badge {
          display: inline-block;
          padding: 4px 10px;
          border-radius: 20px;
          font-size: 10px;
          font-weight: 700;
        }
        .type-badge.sale { background: #fee2e2; color: #ef4444; }
        .type-badge.payment, .type-badge.prepaid { background: #d1fae5; color: #10b981; }
        .type-badge.payout { background: #fef3c7; color: #d97706; }
        .type-badge.purchase { background: #fef3c7; color: #f59e0b; }
        .type-badge.opening { background: #e0e7ff; color: #4f46e5; }
        .type-badge.deferred_transfer { background: #fce7f3; color: #be185d; }
        .type-badge.accessory_sale, .type-badge.repair_part_sale { background: #e0f2fe; color: #0369a1; }
        .type-badge.repair_service { background: #fce7f3; color: #9d174d; }
        .type-badge.return { background: #fef3c7; color: #d97706; }
        .type-badge.adjustment { background: #ede9fe; color: #7c3aed; }
        .amount { font-weight: 700; font-size: 12px; }
        .amount.debit { color: #ef4444; }
        .amount.credit { color: #10b981; }
        .amount.balance { color: #3b82f6; }
        .footer {
          margin-top: 30px;
          padding-top: 15px;
          border-top: 2px solid #eee;
          text-align: center;
          color: #666;
          font-size: 11px;
        }
        .footer p { margin: 3px 0; }

        /* منع قطع الصفوف بين الصفحات */
        tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        thead {
          display: table-header-group;
        }
        tbody tr {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        .header, .client-card, .summary-cards {
          page-break-inside: avoid !important;
          break-inside: avoid !important;
        }
        .section-title {
          page-break-after: avoid !important;
          break-after: avoid !important;
        }
        table {
          page-break-inside: auto;
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="company-info">
          ${logoHTML}
          <div>
            <h1>${companyName}</h1>
            <p>نظام المحاسبة المتكامل</p>
            ${companyPhone ? `<p dir="ltr">📞 ${companyPhone}</p>` : ''}
            ${companyAddress ? `<p>📍 ${companyAddress}</p>` : ''}
          </div>
        </div>
        <div class="statement-info">
          <h2>📋 كشف حساب عميل</h2>
          <p>تاريخ الإصدار: ${today}</p>
          ${pageInfo}
        </div>
      </div>

      <div class="client-card">
        <h3>👤 ${escapeHtml(client.name)}</h3>
        <div class="info-row">
          <div class="info-item">
            <span class="label">📞 الهاتف:</span>
            <span class="value">${escapeHtml(client.phone || 'غير محدد')}</span>
          </div>
          <div class="info-item">
            <span class="label">📍 العنوان:</span>
            <span class="value">${escapeHtml(client.address || 'غير محدد')}</span>
          </div>
        </div>
      </div>
      
      <div class="summary-cards">
        <div class="summary-card sales">
          <div class="label">إجمالي المبيعات</div>
          <div class="value">${fmtMoney(summary.totalSales, { abbrev: false })}</div>
        </div>
        <div class="summary-card payment">
          <div class="label">إجمالي المدفوعات</div>
          <div class="value">${fmtMoney(summary.totalPaidNow + summary.totalPayments, { abbrev: false })}</div>
        </div>
        ${(summary.totalReturns || 0) > 0 ? `
        <div class="summary-card" style="border-top: 4px solid #f59e0b;">
          <div class="label">إجمالي المرتجعات</div>
          <div class="value" style="color: #f59e0b;">${fmtMoney(summary.totalReturns, { abbrev: false })}</div>
        </div>
        ` : ''}
        ${(summary.totalPurchases || 0) > 0 ? `
        <div class="summary-card" style="background: linear-gradient(135deg, #fef3c7 0%, #fcd34d 100%);">
          <div class="label">مشتريات منه</div>
          <div class="value">${fmtMoney(summary.totalPurchases, { abbrev: false })}</div>
        </div>
        ` : ''}
        <div class="summary-card balance">
          <div class="label">الرصيد المستحق</div>
          <div class="value" style="color: ${summary.currentBalance < 0 ? '#10b981' : summary.currentBalance > 0 ? '#ef4444' : '#3b82f6'};">${summary.currentBalance < 0 ? '-' : ''}${fmtMoney(Math.abs(summary.currentBalance), { abbrev: false })}</div>
        </div>
      </div>
      
      <div class="section-title">📋 تفاصيل المعاملات</div>
      <table>
        <thead>
          <tr>
            <th style="width: 40px;">#</th>
            <th style="width: 90px;">التاريخ</th>
            <th style="width: 70px;">النوع</th>
            <th>البيان</th>
            <th style="width: 90px;">عليه</th>
            <th style="width: 90px;">دفع</th>
            <th style="width: 100px;">الرصيد</th>
          </tr>
        </thead>
        <tbody>
          ${transactions.length === 0 ? `
            <tr>
              <td colspan="7" style="text-align: center; padding: 30px; color: #999;">
                لا توجد معاملات مسجلة
              </td>
            </tr>
          ` : transactions.map((tx, i) => {
            const dateStr = new Date(tx.date).toLocaleDateString('ar-EG-u-nu-latn');
            const typeLabels = { opening: 'رصيد افتتاحي', sale: 'بيع', payment: 'تحصيل', prepaid: 'دفع مقدم', payout: 'دفع للعميل', purchase: 'شراء منه', deferred_transfer: 'تحويل آجل', accessory_sale: 'إكسسوار', repair_part_sale: 'قطع غيار', repair_service: 'صيانة', return: 'مرتجع', adjustment: 'قيد يدوي' };
            const typeClass = typeLabels[tx.type] ? tx.type : 'payment';
            const typeText = typeLabels[tx.type] || 'تحصيل';

            return `
              <tr>
                <td style="font-weight: 600; color: #999;">${startIdx + i + 1}</td>
                <td>${dateStr}</td>
                <td><span class="type-badge ${typeClass}">${typeText}</span></td>
                <td style="text-align: right; padding-right: 15px;">${escapeHtml(tx.description)}</td>
                <td class="amount debit">${tx.debit > 0 ? fmt(tx.debit) : '-'}</td>
                <td class="amount credit">${tx.credit > 0 ? fmt(tx.credit) : '-'}</td>
                <td class="amount balance">${fmt(tx.balance)}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
      
      <div class="footer">
        <p style="font-size:13px;color:#333;margin-bottom:5px;"><strong>${footerMessage}</strong></p>
        <p><strong>هذا كشف حساب رسمي صادر من ${companyName}</strong></p>
        ${companyPhone || companyAddress ? `<p>${[companyPhone, companyAddress].filter(Boolean).join(' — ')}</p>` : ''}
        <p>تاريخ الطباعة: ${new Date().toLocaleString('ar-EG-u-nu-latn')}</p>
      </div>
    </body>
    </html>
  `;

  // 💱 استبدال رمز العملة الثابت (ج.م) بعملة النظام — مسار الـ PDF/الطباعة بيبني HTML
  //    منفصل فمبيمرّش على مُبدِّل العملة الحي (currency-relabel.js) للـ DOM.
  try {
    const _cur = (settings.currency || '').trim();
    if (_cur && _cur !== 'ج.م') return __statementHTML.replace(/ج\.م/g, _cur);
  } catch (e) {}
  return __statementHTML;
}

// ═══════════════════════════════════════
// 📱 إرسال كشف حساب واتساب
// ═══════════════════════════════════════
async function shareClientWhatsApp(clientId) {
  const client = await fetchClientById(clientId);
  if (!client) {
    showError('العميل غير موجود');
    return;
  }
  if (!client.phone) {
    showError('لا يوجد رقم واتساب مسجل للعميل');
    return;
  }
  
  try {
    const response = await fetch(`elos-db://client-statement?id=${clientId}`);
    if (!response.ok) throw new Error('Failed to load');

    const data = await response.json();
    // 🧮 نفس إجماليات الشاشة والمطبوع (buildPrintableClientStatement) — كان ساقط منها «دفع للعميل»
    const { summary: printable } = buildPrintableClientStatement(client, data);
    const { totalSales, totalPayments, totalReturns, totalAdjustments, totalPayouts, totalPurchases, currentBalance } = printable;
    const openingBalance = client.opening_balance || 0;
    const visibleSummary = window.currentClientStatementSummary?.clientId == client.id
      ? window.currentClientStatementSummary
      : null;
    const sentSales = visibleSummary ? visibleSummary.totalSales : totalSales;
    const sentPayments = visibleSummary ? visibleSummary.totalPayments : totalPayments;
    const sentReturns = visibleSummary ? visibleSummary.totalReturns : totalReturns;
    const sentBalance = visibleSummary ? visibleSummary.currentBalance : currentBalance;
    const sentAdjustments = visibleSummary ? visibleSummary.totalAdjustments : totalAdjustments;
    const sentPayouts = visibleSummary ? visibleSummary.totalPayouts : totalPayouts;

    const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
    const companyName = JSON.parse(localStorage.getItem('appSettings') || '{}').companyName || 'ElOs';

    // إنشاء نص الرسالة
    let openingBalanceLine = '';
    if (openingBalance > 0) {
      openingBalanceLine = `│ 📋 رصيد افتتاحي: ${fmtMoney(openingBalance, { abbrev: false })}\n`;
    }
    let purchasesLine = '';
    if (totalPurchases > 0) {
      purchasesLine = `│ 📥 مشتريات منه: ${fmtMoney(totalPurchases, { abbrev: false })} (مدفوع)\n`;
    }
    let adjustmentsLine = '';
    if (sentAdjustments !== 0) {
      adjustmentsLine = `│ ✍️ قيود يدوية: ${sentAdjustments > 0 ? '+' : ''}${fmtMoney(sentAdjustments, { abbrev: false })}\n`;
    }
    const payoutsLine = sentPayouts > 0 ? `│ 💸 مدفوع للعميل: ${fmtMoney(sentPayouts, { abbrev: false })}\n` : '';

    const balanceMeaning = sentBalance > 0 ? 'مستحق على العميل' : sentBalance < 0 ? 'رصيد لصالح العميل' : 'الحساب متعادل';
    const message = `
📋 *كشف حساب*
━━━━━━━━━━━━━━━
🏢 *${companyName}*
━━━━━━━━━━━━━━━

👤 *العميل:* ${client.name}
📞 *الهاتف:* ${client.phone || '-'}

📊 *ملخص الحساب:*
┌─────────────────┐
${openingBalanceLine}│ 🛒 مبيعات له: ${fmtMoney(sentSales, { abbrev: false })}
│ 💰 مدفوعات منه: ${fmtMoney(sentPayments, { abbrev: false })}
${sentReturns > 0 ? `│ 🔄 مرتجعات: ${fmtMoney(sentReturns, { abbrev: false })}\n` : ''}${adjustmentsLine}${payoutsLine}${purchasesLine}│ ━━━━━━━━━━━━━━━
│ 💳 *صافي الرصيد: ${fmtMoney(sentBalance, { abbrev: false })}*
│ ℹ️ ${balanceMeaning}
└─────────────────┘

📅 تاريخ: ${new Date().toLocaleDateString('ar-EG-u-nu-latn')}

{{WA_CLOSING}}
    `.trim();
    
    // إرسال موحّد — رمز العملة حسب المختارة، ثم خدمة Baileys أو wa.me
    let _waMsg = message;
    try { var _curMsg = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') _waMsg = _waMsg.replace(/ج\.م/g, _curMsg); } catch (e) {}
    const statementHtml = typeof window.buildCurrentClientStatementWhatsAppHTML === 'function'
      ? window.buildCurrentClientStatementWhatsAppHTML()
      : '';
    if (!statementHtml) throw new Error('تعذر تجهيز ملف كشف الحساب');
    await window.elosSendWhatsApp({
      phone: client.phone,
      text: _waMsg,
      html: statementHtml,
      customerName: client.name || '',
      ref: `client-statement-${client.id}-${localDateStr()}`
    });

  } catch (error) {
    Logger.error('WhatsApp error:', error);
    showError('فشل إرسال الرسالة');
  }
}

// ═══════════════════════════════════════
// 🖨️ طباعة كشف الحساب
// ═══════════════════════════════════════
async function printClientStatement(clientId) {
  const client = await fetchClientById(clientId);
  if (!client) {
    showError('العميل غير موجود');
    return;
  }

  try {
    const response = await fetch(`elos-db://client-statement?id=${clientId}`);
    if (!response.ok) throw new Error('Failed to load');

    const data = await response.json();
    // 📄 نفس صفوف ورصيد الشاشة بالحرف — buildPrintableClientStatement
    const { transactions, summary: summaryData } = buildPrintableClientStatement(client, data);

    // إنشاء محتوى HTML للطباعة
    const printContent = generateClientStatementHTML(client, transactions, summaryData);

    // فتح نافذة طباعة جديدة
    const printWindow = window.open('', '_blank', 'width=800,height=600');
    printWindow.document.write(printContent);
    printWindow.document.close();

    // انتظار تحميل المحتوى ثم طباعة
    printWindow.onload = function() {
      printWindow.print();
    };

  } catch (error) {
    Logger.error('Print error:', error);
    showError('فشل الطباعة');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📊 EXPORT CLIENTS TO CSV
// ═══════════════════════════════════════════════════════════════
async function exportClientsToCSV() {
  try {
    showToast('📊 جاري تصدير بيانات العملاء...', 'info');

    // جلب كل العملاء (all=1 — من غير سقف الـ500)
    const response = await fetch('elos-db://clients?all=1');
    const allClients = await response.json();

    if (!allClients || allClients.length === 0) {
      showToast('⚠️ لا توجد بيانات للتصدير', 'warning');
      return;
    }

    // إنشاء محتوى CSV
    const headers = ['الاسم', 'الهاتف', 'العنوان', 'الرصيد الافتتاحي', 'حد الائتمان', 'التصنيف', 'ملاحظات'];
    let csv = headers.join(',') + '\n';

    allClients.forEach(client => {
      // تصدير الرصيد الحالي (كشف الحساب) ليكون رصيداً افتتاحياً عند الاستيراد على جهاز آخر
      const balanceToExport = client.balance ?? client.opening_balance ?? 0;
      const row = [
        `"${(client.name || '').replace(/"/g, '""')}"`,
        // 📞 ="0112…" عشان Excel يفتحه نص ومايشيلش الصفر اللي على الشمال
        //    (الاستيراد بيفك الصيغة دي — normalizeImportPhone)
        client.phone ? `"=""${String(client.phone).replace(/"/g, '')}"""` : '""',
        `"${(client.address || '').replace(/"/g, '""')}"`,
        balanceToExport,
        client.credit_limit || 0,
        `"${client.category || 'regular'}"`,
        `"${(client.notes || '').replace(/"/g, '""')}"`
      ];
      csv += row.join(',') + '\n';
    });

    // إنشاء رابط التحميل
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `العملاء_${localDateStr()}.csv`;
    link.click();

    showToast(`✅ تم تصدير ${allClients.length} عميل بنجاح`, 'success');

  } catch (error) {
    Logger.error('[EXPORT] Failed:', error);
    showToast('❌ فشل التصدير', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📊 EXPORT DEBTORS TO EXCEL — العملاء اللي عليهم فلوس برصيدهم
// ═══════════════════════════════════════════════════════════════
// طلب مستخدمين كتير (2026-10-21). الرصيد هو نفس رصيد القائمة (clientBalanceSQL):
// موجب = على العميل. مترتب من الأكبر للأصغر وفي الآخر سطر الإجمالي.
async function exportDebtorsExcel() {
  try {
    if (typeof XLSX === 'undefined') { showToast('❌ مكتبة Excel مش متاحة', 'error'); return; }
    showToast('📊 جاري تجهيز ملف المديونيات...', 'info');

    const response = await fetch('elos-db://clients?all=1');
    const allClients = await response.json();
    const debtors = (Array.isArray(allClients) ? allClients : [])
      .filter(c => Number(c.balance) > 0.005)
      .sort((a, b) => Number(b.balance) - Number(a.balance));

    if (!debtors.length) {
      showToast('✅ مفيش عملاء عليهم فلوس', 'info');
      return;
    }

    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const header = ['م', 'اسم العميل', 'الهاتف', 'العنوان', 'الرصيد المستحق', 'حد الائتمان', 'عدد الفواتير'];
    const rows = debtors.map((c, i) => [
      i + 1,
      c.name || '',
      c.phone ? String(c.phone) : '', // نص عشان الصفر اللي على الشمال مايضيعش
      c.address || '',
      round2(c.balance),
      round2(c.credit_limit),
      Number(c.invoice_count) || 0,
    ]);
    const total = round2(debtors.reduce((s, c) => s + (Number(c.balance) || 0), 0));
    const aoa = [
      [`العملاء المدينين — ${localDateStr()}`],
      header,
      ...rows,
      ['', `الإجمالي (${debtors.length} عميل)`, '', '', total, '', ''],
    ];

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 15 }, { wch: 28 }, { wch: 16 }, { wch: 12 }, { wch: 12 }];
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: header.length - 1 } }];
    // الهاتف نص صريح، والمبالغ بفاصل الآلاف
    for (let r = 2; r < aoa.length; r++) {
      const phone = ws[XLSX.utils.encode_cell({ r, c: 2 })];
      if (phone) phone.t = 's';
      [4, 5].forEach(c => { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell && cell.t === 'n') cell.z = '#,##0.00'; });
    }
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] }; // الشيت يفتح من اليمين
    XLSX.utils.book_append_sheet(wb, ws, 'المديونيات');
    XLSX.writeFile(wb, `العملاء_المدينين_${localDateStr()}.xlsx`);

    showToast(`✅ تم تصدير ${debtors.length} عميل مدين`, 'success');
  } catch (error) {
    Logger.error('[EXPORT-DEBTORS] Failed:', error);
    showToast('❌ فشل تصدير المديونيات', 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📥 IMPORT CLIENTS FROM CSV
// ═══════════════════════════════════════════════════════════════
let clientImportData = [];
let clientImportMode = 'add'; // 'add' أو 'update'

function openClientsImportModal() {
  // إنشاء modal الاستيراد إذا لم يكن موجوداً
  let modal = document.getElementById('clientsImportModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'clientsImportModal';
    modal.className = 'modal';
    modal.innerHTML = `
      <div class="modal-content" style="max-width: 800px;">
        <div class="modal-header">
          <h2 class="modal-title"><span>📥</span> استيراد العملاء</h2>
          <button class="modal-close" onclick="closeClientsImportModal()">✕</button>
        </div>
        <div class="modal-body" style="padding: 20px;">
          <!-- منطقة السحب والإفلات -->
          <div id="clientsImportDropZone" style="border: 2px dashed var(--border); border-radius: 12px; padding: 30px 20px; text-align: center; cursor: pointer; transition: all 0.3s;" onclick="document.getElementById('clientsImportFileInput').click()">
            <div style="font-size: 48px; margin-bottom: 15px;">📄</div>
            <p style="color: var(--text-secondary); margin-bottom: 10px;">اسحب ملف CSV أو Excel هنا أو اضغط للاختيار</p>
            <p style="font-size: 12px; color: var(--text-muted);">الأعمدة: الاسم، الهاتف، العنوان، الرصيد الافتتاحي، حد الائتمان، التصنيف، ملاحظات</p>
          </div>
          <input type="file" id="clientsImportFileInput" accept=".csv,.xlsx,.xls" style="display: none;" onchange="handleClientsImportFile(event)">

          <!-- معلومات الملف -->
          <div id="clientsImportFileInfo" style="display: none; margin-top: 15px; padding: 12px; background: var(--bg-tertiary); border-radius: 8px;">
            <div style="display: flex; align-items: center; justify-content: space-between;">
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="font-size: 24px;">📄</span>
                <div>
                  <div id="clientsImportFileName" style="font-weight: 600;"></div>
                  <div id="clientsImportFileCount" style="font-size: 12px; color: var(--text-secondary);"></div>
                </div>
              </div>
              <button class="btn btn-ghost" style="padding: 6px 12px; font-size: 12px;" onclick="document.getElementById('clientsImportFileInput').click()">
                🔄 تغيير الملف
              </button>
            </div>
          </div>

          <!-- وضع الاستيراد -->
          <div id="clientsImportModeSection" style="display: none; margin-top: 15px; padding: 15px; background: var(--bg-tertiary); border-radius: 8px;">
            <label style="font-weight: 600; margin-bottom: 10px; display: block;">⚙️ وضع الاستيراد:</label>
            <div style="display: flex; gap: 15px; flex-wrap: wrap;">
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 10px 15px; background: var(--bg-secondary); border-radius: 8px; border: 2px solid var(--border); transition: all 0.3s;" id="importModeAdd">
                <input type="radio" name="clientImportMode" value="add" checked onchange="setClientImportMode('add')" style="accent-color: var(--primary);">
                <div>
                  <div style="font-weight: 600;">➕ إضافة جديد فقط</div>
                  <div style="font-size: 11px; color: var(--text-secondary);">تجاهل العملاء الموجودين</div>
                </div>
              </label>
              <label style="display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 10px 15px; background: var(--bg-secondary); border-radius: 8px; border: 2px solid var(--border); transition: all 0.3s;" id="importModeUpdate">
                <input type="radio" name="clientImportMode" value="update" onchange="setClientImportMode('update')" style="accent-color: var(--warning);">
                <div>
                  <div style="font-weight: 600;">🔄 تحديث الموجودين</div>
                  <div style="font-size: 11px; color: var(--text-secondary);">تحديث بالهاتف + إضافة الجدد</div>
                </div>
              </label>
            </div>
          </div>

          <!-- معاينة البيانات -->
          <div id="clientsImportPreview" style="display: none; margin-top: 15px;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
              <label style="font-weight: 600;">👁️ معاينة البيانات:</label>
              <span id="clientsPreviewStats" style="font-size: 12px; color: var(--text-secondary);"></span>
            </div>
            <div style="max-height: 250px; overflow: auto; border: 1px solid var(--border); border-radius: 8px;">
              <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
                <thead style="position: sticky; top: 0; background: var(--bg-tertiary);">
                  <tr>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الحالة</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الاسم</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الهاتف</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">العنوان</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">الرصيد</th>
                    <th style="padding: 8px; text-align: right; border-bottom: 1px solid var(--border);">التصنيف</th>
                  </tr>
                </thead>
                <tbody id="clientsPreviewTableBody"></tbody>
              </table>
            </div>
          </div>

          <!-- زر الاستيراد -->
          <button id="clientsImportBtn" class="btn btn-primary" style="width: 100%; margin-top: 20px; padding: 12px;" onclick="executeClientsImport()" disabled>
            📥 استيراد البيانات
          </button>

          <!-- ملاحظة النموذج -->
          <div style="margin-top: 15px; padding: 12px; background: rgba(59,130,246,0.1); border-radius: 8px;">
            <p style="font-size: 12px; color: var(--primary); margin: 0;">
              💡 <strong>ملاحظة:</strong> يمكنك تحميل
              <a href="#" onclick="downloadClientsTemplate(); return false;" style="color: var(--primary); text-decoration: underline;">نموذج CSV</a>
              للمساعدة في تنسيق البيانات
            </p>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    setupClientsImportDragDrop();
  }

  clientImportData = [];
  clientImportMode = 'add';
  document.getElementById('clientsImportFileInput').value = '';
  document.getElementById('clientsImportFileInfo').style.display = 'none';
  document.getElementById('clientsImportModeSection').style.display = 'none';
  document.getElementById('clientsImportPreview').style.display = 'none';
  document.getElementById('clientsImportBtn').disabled = true;
  modal.classList.add('active');
}

function setClientImportMode(mode) {
  clientImportMode = mode;
  // تحديث تنسيق الأزرار
  const addBtn = document.getElementById('importModeAdd');
  const updateBtn = document.getElementById('importModeUpdate');
  if (mode === 'add') {
    addBtn.style.borderColor = 'var(--primary)';
    addBtn.style.background = 'rgba(59,130,246,0.1)';
    updateBtn.style.borderColor = 'var(--border)';
    updateBtn.style.background = 'var(--bg-secondary)';
  } else {
    updateBtn.style.borderColor = 'var(--warning)';
    updateBtn.style.background = 'rgba(245,158,11,0.1)';
    addBtn.style.borderColor = 'var(--border)';
    addBtn.style.background = 'var(--bg-secondary)';
  }
  // إعادة تحليل المعاينة
  if (clientImportData.length > 0) {
    renderClientsImportPreview();
  }
}
window.setClientImportMode = setClientImportMode;

function closeClientsImportModal() {
  const modal = document.getElementById('clientsImportModal');
  if (modal) modal.classList.remove('active');
  clientImportData = [];
}

function setupClientsImportDragDrop() {
  const dropZone = document.getElementById('clientsImportDropZone');
  if (!dropZone) return;

  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--primary)';
    dropZone.style.background = 'rgba(59,130,246,0.1)';
  });

  dropZone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--border)';
    dropZone.style.background = 'transparent';
  });

  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.style.borderColor = 'var(--border)';
    dropZone.style.background = 'transparent';

    const file = e.dataTransfer.files[0];
    if (file && isSupportedImportFile(file.name)) {
      processClientsImportFile(file);
    } else {
      showToast('⚠️ يرجى اختيار ملف CSV أو Excel', 'warning');
    }
  });
}

function isSupportedImportFile(name) {
  return /\.(csv|xlsx|xls)$/i.test(name || '');
}

function handleClientsImportFile(event) {
  const file = event.target.files[0];
  if (!file) return;

  if (!isSupportedImportFile(file.name)) {
    showToast('⚠️ يرجى اختيار ملف CSV أو Excel', 'warning');
    return;
  }

  processClientsImportFile(file);
}

function processClientsImportFile(file) {
  const isExcel = /\.(xlsx|xls)$/i.test(file.name);

  // ملفات Excel تحتاج مكتبة SheetJS (محمّلة محلياً من libs/xlsx.full.min.js)
  if (isExcel && typeof XLSX === 'undefined') {
    showToast('❌ مكتبة Excel غير محمّلة — يرجى استخدام ملف CSV', 'error');
    return;
  }

  const reader = new FileReader();
  reader.onload = async function(e) {
    try {
      if (isExcel) {
        clientImportData = parseClientsXLSX(e.target.result);
      } else {
        clientImportData = parseClientsCSV(e.target.result);
      }
    } catch (err) {
      console.error('[Clients Import] parse error:', err);
      showToast('❌ تعذّر قراءة الملف: ' + err.message, 'error');
      return;
    }

    document.getElementById('clientsImportFileName').textContent = file.name;
    document.getElementById('clientsImportFileCount').textContent = `${clientImportData.length} عميل`;
    document.getElementById('clientsImportFileInfo').style.display = 'block';

    if (clientImportData.length > 0) {
      // إظهار وضع الاستيراد والمعاينة
      document.getElementById('clientsImportModeSection').style.display = 'block';
      document.getElementById('clientsImportPreview').style.display = 'block';
      document.getElementById('clientsImportBtn').disabled = false;

      // رسم المعاينة
      await renderClientsImportPreview();

      showToast(`✅ تم قراءة ${clientImportData.length} عميل من الملف`, 'success');
    } else {
      document.getElementById('clientsImportModeSection').style.display = 'none';
      document.getElementById('clientsImportPreview').style.display = 'none';
      showToast('⚠️ الملف فارغ أو غير صالح', 'warning');
    }
  };
  if (isExcel) {
    reader.readAsArrayBuffer(file);
  } else {
    // CSV من Excel بيتحفظ windows-1256 — القراءة UTF-8 مباشرة كانت بتبوّظ العربي (js/csv-decode.js)
    window.elosReadCsvText(file).then(text => reader.onload({ target: { result: text } }))
      .catch(err => showToast('تعذّر قراءة الملف: ' + (err && err.message || err), 'error'));
  }
}

// 📞 تنضيف رقم الموبايل في الاستيراد:
//   • ="0112…" (صيغة التصدير عشان Excel) → 0112…
//   • Excel بيشيل الصفر اللي على الشمال لو فتح الملف وحفظه: 1126773602 →
//     رقم موبايل مصري من 10 أرقام بيبدأ بـ1 بيرجعله الصفر (01126773602)،
//     وإلا كان هيتسجّل عميل مكرر برقم غلط.
function normalizeImportPhone(v) {
  let s = (v == null ? '' : String(v)).trim();
  s = s.replace(/^=\s*/, '').replace(/^"+|"+$/g, '').replace(/^'/, '').trim();
  if (/^1[0125]\d{8}$/.test(s)) s = '0' + s;
  return s;
}

// قراءة ملف Excel (xlsx/xls) عبر SheetJS وتحويله لنفس بنية صفوف CSV
function parseClientsXLSX(arrayBuffer) {
  const workbook = XLSX.read(new Uint8Array(arrayBuffer), { type: 'array' });
  const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!firstSheet) return [];

  // header:1 => مصفوفة صفوف خام؛ defval:'' حتى لا تُحذف الخلايا الفارغة فتختل ترتيب الأعمدة
  const rows = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: '', blankrows: false });
  if (rows.length < 2) return [];

  const data = [];
  // تجاهل السطر الأول (العناوين) — نفس ترتيب أعمدة CSV
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const name = (r[0] != null ? String(r[0]) : '').trim();
    if (!name) continue; // صف بدون اسم يُتخطّى (يظهر في تقرير الخادم لاحقاً)
    data.push({
      name: name,
      phone: normalizeImportPhone(r[1]),
      address: (r[2] != null ? String(r[2]) : '').trim(),
      opening_balance: parseFloat(r[3]) || 0,
      credit_limit: parseFloat(r[4]) || 0,
      category: (r[5] != null ? String(r[5]) : '').trim() || 'regular',
      notes: (r[6] != null ? String(r[6]) : '').trim()
    });
  }

  return data;
}

async function renderClientsImportPreview() {
  const tbody = document.getElementById('clientsPreviewTableBody');
  const statsEl = document.getElementById('clientsPreviewStats');

  // جلب العملاء الحاليين للمقارنة
  let existingClients = [];
  try {
    const response = await fetch('elos-db://clients?all=1');
    existingClients = await response.json();
  } catch (e) {}

  // إنشاء map للبحث السريع بالهاتف
  const existingByPhone = {};
  existingClients.forEach(c => {
    if (c.phone) existingByPhone[c.phone.trim()] = c;
  });

  let newCount = 0;
  let updateCount = 0;
  let skipCount = 0;

  let html = '';
  clientImportData.forEach((client, index) => {
    const existing = client.phone ? existingByPhone[client.phone.trim()] : null;
    let status, statusColor, statusIcon;

    if (existing) {
      if (clientImportMode === 'update') {
        status = 'تحديث';
        statusColor = 'var(--warning)';
        statusIcon = '🔄';
        updateCount++;
      } else {
        status = 'تجاهل';
        statusColor = 'var(--text-secondary)';
        statusIcon = '⏭️';
        skipCount++;
      }
    } else {
      status = 'جديد';
      statusColor = 'var(--success)';
      statusIcon = '✨';
      newCount++;
    }

    // تمييز client لاستخدامه لاحقاً
    client._existing = existing;
    client._status = status;

    html += `
      <tr style="border-bottom: 1px solid var(--border); ${existing && clientImportMode === 'add' ? 'opacity: 0.5;' : ''}">
        <td style="padding: 8px;">
          <span style="display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border-radius: 12px; font-size: 11px; background: ${statusColor}20; color: ${statusColor};">
            ${statusIcon} ${status}
          </span>
        </td>
        <td style="padding: 8px; font-weight: 600;">${escapeHtml(client.name || '-')}</td>
        <td style="padding: 8px; direction: ltr; font-family: monospace;">${escapeHtml(client.phone || '-')}</td>
        <td style="padding: 8px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(client.address || '-')}</td>
        <td style="padding: 8px; font-family: monospace;">${Number(client.opening_balance) || 0}</td>
        <td style="padding: 8px;">${escapeHtml(client.category || 'regular')}</td>
      </tr>
    `;
  });

  tbody.innerHTML = html;

  // تحديث الإحصائيات
  if (clientImportMode === 'add') {
    statsEl.innerHTML = `<span style="color: var(--success);">✨ ${newCount} جديد</span> | <span style="color: var(--text-secondary);">⏭️ ${skipCount} تجاهل</span>`;
  } else {
    statsEl.innerHTML = `<span style="color: var(--success);">✨ ${newCount} جديد</span> | <span style="color: var(--warning);">🔄 ${updateCount} تحديث</span>`;
  }
}

function parseClientsCSV(content) {
  // توحيد نهايات الأسطر (Windows/Mac) لتفادي حرف \r العالق وفقدان الصفوف
  const lines = content.replace(/\r\n?/g, '\n').split('\n').filter(line => line.trim());
  if (lines.length < 2) return [];

  // تجاهل السطر الأول (العناوين)
  const data = [];

  for (let i = 1; i < lines.length; i++) {
    const values = parseCSVLine(lines[i]);
    if (values.length >= 1 && values[0].trim()) {
      data.push({
        name: values[0]?.trim() || '',
        phone: normalizeImportPhone(values[1]),
        address: values[2]?.trim() || '',
        opening_balance: parseFloat(values[3]) || 0,
        credit_limit: parseFloat(values[4]) || 0,
        category: values[5]?.trim() || 'regular',
        notes: values[6]?.trim() || ''
      });
    }
  }

  return data;
}

function parseCSVLine(line) {
  const values = [];
  let current = '';
  let inQuotes = false;

  for (let char of line) {
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  values.push(current.trim());

  return values.map(v => v.replace(/^"|"$/g, '').replace(/""/g, '"'));
}

async function executeClientsImport() {
  if (clientImportData.length === 0) {
    showToast('⚠️ لا توجد بيانات للاستيراد', 'warning');
    return;
  }

  const btn = document.getElementById('clientsImportBtn');
  btn.disabled = true;
  btn.textContent = `جاري استيراد ${clientImportData.length} عميل...`;

  // إرسال كل العملاء دفعة واحدة في معاملة واحدة على الخادم.
  // هذا يتجاوز حد المعدّل (1000/دقيقة) لطلبات clients-add الفردية الذي كان
  // يُسقط آلاف الصفوف بصمت عند استيراد الملفات الكبيرة.
  const payload = clientImportData.map(client => ({
    name: client.name,
    phone: client.phone,
    address: client.address,
    opening_balance: client.opening_balance || 0,
    credit_limit: client.credit_limit || 0,
    category: client.category || 'regular',
    notes: client.notes || '',
    existingId: client._existing ? client._existing.id : null
  }));

  let result = null;
  try {
    const response = await fetch('elos-db://clients-bulk-import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clients: payload, mode: clientImportMode })
    });
    if (response.ok) {
      result = await response.json();
    } else {
      const msg = await response.text().catch(() => '');
      showToast(`❌ فشل الاستيراد: ${msg || response.status}`, 'error');
    }
  } catch (error) {
    showToast(`❌ فشل الاستيراد: ${error.message}`, 'error');
  }

  btn.textContent = '📥 استيراد البيانات';
  btn.disabled = false;

  if (!result) return;

  const addedCount = result.added || 0;
  const updatedCount = result.updated || 0;
  const skippedCount = (result.skippedExisting || 0);
  const noNameCount = result.skippedNoName || 0;
  const errorCount = result.failed || 0;

  // عرض النتائج (تقرير مفصّل حتى يرى المستخدم سبب أي نقص)
  let resultMsg = '';
  if (addedCount > 0) resultMsg += `✅ تم إضافة ${addedCount} عميل جديد. `;
  if (updatedCount > 0) resultMsg += `🔄 تم تحديث ${updatedCount} عميل. `;
  if (skippedCount > 0) resultMsg += `⏭️ تم تجاهل ${skippedCount} عميل موجود مسبقاً. `;
  if (noNameCount > 0) resultMsg += `⚠️ ${noNameCount} صف بدون اسم تم تخطيه. `;
  if (errorCount > 0) resultMsg += `❌ فشل ${errorCount} عملية.`;

  if (addedCount > 0 || updatedCount > 0) {
    showToast(resultMsg.trim(), 'success');
    closeClientsImportModal();
    // تحديث قائمة العملاء
    if (typeof loadClients === 'function') loadClients();
  } else if (skippedCount > 0 && errorCount === 0) {
    showToast('⚠️ كل العملاء موجودين بالفعل', 'warning');
  } else {
    showToast(resultMsg.trim() || '❌ فشل الاستيراد', 'error');
  }
}

function downloadClientsTemplate() {
  const headers = ['الاسم', 'الهاتف', 'العنوان', 'الرصيد الافتتاحي', 'حد الائتمان', 'التصنيف', 'ملاحظات'];
  const sampleData = [
    ['أحمد محمد', '01012345678', 'القاهرة', '0', '5000', 'regular', 'عميل جديد'],
    ['محمد علي', '01098765432', 'الإسكندرية', '1000', '10000', 'vip', '']
  ];

  let csv = headers.join(',') + '\n';
  sampleData.forEach(row => {
    csv += row.map(v => `"${v}"`).join(',') + '\n';
  });

  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'نموذج_استيراد_العملاء.csv';
  link.click();

  showToast('✅ تم تحميل النموذج', 'success');
}

// تصدير الدوال للاستخدام العام
window.exportClientsToCSV = exportClientsToCSV;
window.openClientsImportModal = openClientsImportModal;
window.closeClientsImportModal = closeClientsImportModal;
window.handleClientsImportFile = handleClientsImportFile;
window.executeClientsImport = executeClientsImport;
window.downloadClientsTemplate = downloadClientsTemplate;

