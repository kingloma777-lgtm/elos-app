// ═══════════════════════════════════════════════════════════════
// 🎯 ELOS POS SYSTEM - Enhanced Performance Version
// ═══════════════════════════════════════════════════════════════

// Logger fallback if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };

// fmt fallback if utils.js not loaded yet
if (!window.fmt) window.fmt = (n, decimals = 2) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
const fmt = window.fmt;

// shortcutKey fallback — pos.html هي الصفحة الوحيدة اللي مابتحمّلش
// shared.js، فمن غير ده كل ضغطة زرار هنا هترمي ReferenceError.
// نفس منطق النسخة اللي في shared.js: المفتاح الفيزيائي (e.code) عشان
// الاختصار يشتغل مع الكيبورد العربي ومع الكابس لوك.
if (!window.shortcutKey) {
  window.shortcutKey = function (e) {
    const code = e.code || '';
    if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    if (/^Digit[0-9]$/.test(code)) return code.slice(5);
    if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
    const k = e.key || '';
    return k.length === 1 ? k.toLowerCase() : k;
  };
}
const shortcutKey = window.shortcutKey;

// escapeHtml fallback if utils.js not loaded yet
if (!window.escapeHtml) window.escapeHtml = (text) => { if (text === null || text === undefined) return ''; const div = document.createElement('div'); div.textContent = String(text); return div.innerHTML; };
const escapeHtml = window.escapeHtml;

// ═══════════════════════════════════════════════════════════════
// 👁️ إظهار/إخفاء الأرباح في نقطة البيع (Profit visibility toggle)
// زر توجل شيك يتحكم في كل مواضع عرض الربح (ملخص السلة، الصنف،
// الفاتورة، درج الكاش). الأرباح لا تظهر إطلاقاً لغير المدير/المشرف
// مهما كانت حالة الزر — الدور هو حد الأمان، والزر مجرد راحة عرض.
// الحالة تُحفظ محلياً لكل جهاز، والافتراضي = مخفي (خصوصية أمام العملاء).
// ═══════════════════════════════════════════════════════════════
const PosProfitPref = {
  KEY: 'pos_profit_visible',
  get() { try { return localStorage.getItem(this.KEY) === '1'; } catch (_) { return false; } },
  set(v) { try { localStorage.setItem(this.KEY, v ? '1' : '0'); } catch (_) {} }
};

// هل المستخدم الحالي مسموح له يشوف الأرباح أصلاً؟ (مدير/مشرف فقط)
function posCanSeeProfit() {
  const user = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  return !!(user && (user.role === 'admin' || user.role === 'manager'));
}

// المصدر الوحيد للحقيقة: هل نعرض الربح الآن؟
function posShouldShowProfit() {
  return posCanSeeProfit() && PosProfitPref.get();
}

// طبّق حالة الإظهار على كل عناصر الأرباح فوراً (بدون إعادة رسم السلة)
function applyProfitVisibility() {
  const show = posShouldShowProfit();
  if (document.body) document.body.classList.toggle('pos-show-profit', show);

  // فاتورة إتمام البيع + بطاقة ربح درج الكاش (تُدار بستايل مباشر من JS)
  const invRow = document.getElementById('invoiceProfitRow');
  if (invRow) invRow.style.display = show ? 'flex' : 'none';
  const pCard = document.getElementById('profitCard');
  if (pCard) pCard.style.display = show ? 'flex' : 'none';

  // زر التوجل: يظهر فقط لمن يحق له رؤية الأرباح، وحالته تعكس الإظهار
  const btn = document.getElementById('btnProfitToggle');
  if (btn) {
    btn.style.display = posCanSeeProfit() ? 'flex' : 'none';
    btn.classList.toggle('active', show);
    const txt = btn.querySelector('.profit-toggle-text');
    if (txt) txt.textContent = show ? 'الأرباح ظاهرة' : 'الأرباح';
    // إعادة بناء الأيقونة كل مرة (lucide يستبدل <i> بـ<svg> بعد أول تحويل)
    const icoWrap = document.getElementById('profitToggleIco');
    if (icoWrap) {
      icoWrap.innerHTML = `<i data-lucide="${show ? 'eye' : 'eye-off'}" style="width:14px;height:14px;"></i>`;
      if (window.lucide && window.lucide.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
    }
  }
}

// تبديل حالة الإظهار (زر التوجل + اختصار Ctrl+P)
function togglePosProfitVisibility() {
  if (!posCanSeeProfit()) return; // حماية: غير المدير لا يفعّل الأرباح
  const next = !PosProfitPref.get();
  PosProfitPref.set(next);
  applyProfitVisibility();
  if (typeof showToast === 'function') {
    showToast(next ? '👁️ تم إظهار الأرباح' : '🙈 تم إخفاء الأرباح', next ? 'success' : 'info', 1500);
  }
}
window.togglePosProfitVisibility = togglePosProfitVisibility;

// ═══════════════════════════════════════════════════════════════
// 🔒 FIX (#8): اعتراض مركزي لبوابة الترخيص (HTTP 402)
// أي طلب بيانات يرجع 402 (ترخيص منتهي/موقوف) يقفل الشاشة بوضوح
// بدل ما يظهر كأخطاء أصناف مبعثرة وسط البيع.
// ═══════════════════════════════════════════════════════════════
(function initLicenseGateInterceptor() {
  if (window.__elosLicenseFetchPatched) return;
  window.__elosLicenseFetchPatched = true;
  const _origFetch = window.fetch.bind(window);
  let _locked = false;

  window.fetch = async function(...args) {
    const res = await _origFetch(...args);
    try {
      if (res && res.status === 402 && !_locked) {
        _locked = true;
        showLicenseLockOverlay(res);
      }
    } catch (_) { /* تجاهل */ }
    return res;
  };

  function showLicenseLockOverlay(res) {
    if (document.getElementById('elosLicenseLock')) return;
    // اقرأ رسالة السيرفر (إن وُجدت) وحدّثها لاحقاً
    try {
      res.clone().json().then(d => {
        const m = d && (d.error || d.message);
        const el = document.getElementById('elosLicenseLockMsg');
        if (m && el) el.textContent = m;
      }).catch(() => {});
    } catch (_) {}

    const o = document.createElement('div');
    o.id = 'elosLicenseLock';
    o.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(8,12,18,0.97);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:18px;text-align:center;color:#e6edf3;padding:24px;';
    o.innerHTML =
      '<div style="width:74px;height:74px;border-radius:18px;background:rgba(239,68,68,0.12);display:flex;align-items:center;justify-content:center;"><i data-lucide="lock" style="width:40px;height:40px;color:#ef4444;"></i></div>' +
      '<h2 style="margin:0;font-size:23px;font-weight:800;">الترخيص غير مُفعّل</h2>' +
      '<p id="elosLicenseLockMsg" style="margin:0;max-width:440px;color:#94a3b8;font-size:15px;line-height:1.7;">تم إيقاف الترخيص أو انتهت صلاحيته. برجاء التواصل مع الدعم.</p>' +
      '<button id="elosLicenseLockBtn" style="margin-top:6px;background:#00BCD4;color:#062a30;border:none;border-radius:10px;padding:12px 28px;font-size:15px;font-weight:700;cursor:pointer;">إعادة الفحص</button>';
    document.body.appendChild(o);
    document.getElementById('elosLicenseLockBtn').addEventListener('click', () => location.reload());
    if (window.lucide && window.lucide.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
  }
})();

// ═══════════════════════════════════════════════════════════════
// 🔄 FIX (#10): تنظيف الحالة المؤقتة عند رجوع الـ POS للظهور (keepAlive iframe)
// الـ page-loader بيبعت 'elos:page-reshow'. بنقفل أي عملية إرجاع/شراء نص-مكتملة
// ونصفّر بياناتها المؤقتة — السلة بتفضل زي ما هي عمداً (مش بنمسحها).
// ═══════════════════════════════════════════════════════════════
window.addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'elos:page-reshow') return;
  try {
    const rm = document.getElementById('returnModal');
    if (rm && rm.style.display !== 'none' && typeof closeReturnModal === 'function') closeReturnModal();
    const pm = document.getElementById('purchaseModal');
    if (pm && pm.style.display !== 'none' && typeof closePurchaseModal === 'function') closePurchaseModal();
    pendingReturnData = null;
    purchasePendingData = null;
    selectedInvoiceForReturn = null;
  } catch (_) { /* تجاهل */ }
  // 💳 شبكة أمان: كل مرة نرجع للصفحة نعيد تحميل المحافظ (لو اتضافت وحدة جديدة
  //    والـ storage event ما وصلش لأي سبب)
  try { if (typeof refreshPaymentWallets === 'function') refreshPaymentWallets(); } catch (_) {}
});

// ═══════════════════════════════════════════════════════════════
// 🛡️ GLOBAL ERROR BOUNDARIES - حماية من الأخطاء غير المتوقعة
// ═══════════════════════════════════════════════════════════════
(function initGlobalErrorHandlers() {
  // التعامل مع أخطاء JavaScript العامة
  window.addEventListener('error', (event) => {
    Logger.error('🔴 Global Error:', {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      error: event.error
    });

    // عرض رسالة للمستخدم (لو showToast موجودة)
    if (typeof showToast === 'function') {
      showToast('حدث خطأ غير متوقع. جاري المحاولة...', 'error');
    }

    // محاولة استعادة الحالة
    try {
      if (typeof isLoading !== 'undefined') isLoading = false;
      hideSearchLoading?.();
    } catch (e) {
      Logger.error('Error in recovery:', e);
    }

    // ✅ FIX: لا نمنع الخطأ من الظهور في الكونسول — ده بيخبي bugs حقيقية
    // event.preventDefault() محذوف عمداً — الخطأ هيظهر في الكونسول للـ debugging
  });

  // التعامل مع Promise rejections غير المعالجة
  window.addEventListener('unhandledrejection', (event) => {
    Logger.error('🔴 Unhandled Promise Rejection:', event.reason);

    // عرض رسالة للمستخدم
    if (typeof showToast === 'function') {
      const message = event.reason?.message || 'حدث خطأ في العملية';
      showToast(message, 'error');
    }

    // محاولة استعادة الحالة
    try {
      if (typeof isLoading !== 'undefined') isLoading = false;
      hideSearchLoading?.();
    } catch (e) {
      Logger.error('Error in recovery:', e);
    }

    // ✅ FIX: لا نمنع الخطأ — بيظهر في الكونسول للـ debugging
    // event.preventDefault() محذوف عمداً
  });

  Logger.log('✅ Global error handlers initialized');
})();

// ===== Performance Optimizations =====
const DEBOUNCE_DELAY = 150;
const SEARCH_MIN_LENGTH = 0;
const MAX_VISIBLE_CARDS = 100;
const CACHE_DURATION = 180000; // 3 minutes cache (was 30 seconds)
const LAZY_LOAD_BATCH = 20;   // عدد العناصر في كل تحميل
const VIRTUAL_LIST_THRESHOLD = 50; // Start virtualizing lists with 50+ items
const VIRTUAL_LIST_WINDOW = 20; // Render 20 items at a time

// ═══════════════════════════════════════════════════════════════
// 🏪 POS MAIN WAREHOUSE FILTERS
// ═══════════════════════════════════════════════════════════════
const posMainWarehouses = {
  devicesId: null,
  accessoriesId: null,
  repairPartsId: null,
  loaded: false,
  loadPromise: null
};

async function loadPosMainWarehouses() {
  if (posMainWarehouses.loaded) return posMainWarehouses;
  if (posMainWarehouses.loadPromise) return posMainWarehouses.loadPromise;

  posMainWarehouses.loadPromise = (async () => {
    try {
      const res = await fetch('elos-db://warehouses');
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      const warehouses = (data.warehouses || data || []).filter(w => w.is_active !== 0);

      posMainWarehouses.devicesId = warehouses.find(w => w.type === 'devices' && !w.is_storage_only)?.id || null;
      posMainWarehouses.accessoriesId = warehouses.find(w => w.type === 'accessories' && !w.is_storage_only)?.id || null;
      posMainWarehouses.repairPartsId = warehouses.find(w => w.type === 'repair_parts' && !w.is_storage_only)?.id || null;

      posMainWarehouses.loaded = true;
      Logger.log('[POS] Main warehouses loaded:', {
        devicesId: posMainWarehouses.devicesId,
        accessoriesId: posMainWarehouses.accessoriesId,
        repairPartsId: posMainWarehouses.repairPartsId
      });
    } catch (error) {
      Logger.error('[POS] Failed to load main warehouses:', error);
    } finally {
      posMainWarehouses.loadPromise = null;
    }
    return posMainWarehouses;
  })();

  return posMainWarehouses.loadPromise;
}

function filterToMainWarehouse(items, mainWarehouseId) {
  if (!Array.isArray(items)) return [];
  // ✅ إرجاع كل العناصر من جميع المخازن (رئيسية + تخزينية) للبيع من نقطة البيع
  return items;
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ الشركات المخصصة — الشركة اللي اتكتبت تحت "أخرى" وقت تسجيل الجهاز
//    بتظهر هنا كزر فلتر أساسي جنب Apple/Samsung... (نفس نمط purchases.js)
// ═══════════════════════════════════════════════════════════════

// البراندات اللي ليها أزرار ثابتة في pos.html (لازم تفضل متطابقة مع POS_BRAND_KEYWORDS)
const POS_BUILTIN_BRANDS = ['Apple', 'Samsung', 'Oppo', 'Xiaomi', 'Realme', 'Vivo', 'Huawei', 'Nokia'];

// كلمات/مرادفات كل ماركة — مصدر واحد للفلترة (search) وعنوان الكارت ودمج
// الشيبس المكررة (كانت BRAND_INDEX محلية جوة search())
const POS_BRAND_KEYWORDS = new Map([
  ['apple', ['apple', 'iphone']],
  ['samsung', ['samsung', 'galaxy']],
  ['oppo', ['oppo']],
  ['xiaomi', ['xiaomi', 'redmi', 'poco']],
  ['realme', ['realme']],
  ['vivo', ['vivo']],
  ['huawei', ['huawei']],
  ['nokia', ['nokia']]
]);

// أسماء الشركات المخصصة بحروفها الصغيرة — بتستخدمها search() في الفلترة
let posCustomBrands = [];

async function loadPosCustomBrands() {
  try {
    const res = await fetch('elos-db://device-brands');
    if (!res.ok) return posCustomBrands;
    const list = await res.json();
    const builtin = new Set(POS_BUILTIN_BRANDS.map(b => b.toLowerCase()));
    // مرادفات الماركات الأساسية كمان: "iPhone" المكتوبة يدوي تحت «أخرى» كانت
    // بتاخد زر فلتر لوحدها جنب Apple رغم إن فلتر Apple بيشملها أصلًا
    const builtinSynonyms = new Set(Array.from(POS_BRAND_KEYWORDS.values()).flat());
    posCustomBrands = (Array.isArray(list) ? list : [])
      .map(b => String(b).trim())
      .filter(b => b && b !== 'أخرى' && b.toLowerCase() !== 'other'
        && !builtin.has(b.toLowerCase()) && !builtinSynonyms.has(b.toLowerCase()));
  } catch (e) {
    Logger.warn('[POS-BRANDS] Failed to load custom brands:', e);
  }
  return posCustomBrands;
}

// هل الاسم ده شركة مخصصة؟ (مقارنة بالحروف الصغيرة)
function isPosCustomBrand(name) {
  const lower = String(name || '').trim().toLowerCase();
  if (!lower) return false;
  return posCustomBrands.some(b => b.toLowerCase() === lower);
}

// حقن أزرار الشركات المخصصة قبل زر "أخرى"
// (الأزرار بتاخد ستايلها تلقائي من .filter-btn والضغط شغال بالـdelegation في pos.html)
function renderPosCustomBrandFilters() {
  const container = document.querySelector('.quick-filters');
  if (!container) return;

  // شيل الأزرار المخصصة القديمة قبل ما نعيد الرسم (منع التكرار عند التحديث)
  container.querySelectorAll('.filter-btn[data-custom-brand="1"]').forEach(btn => btn.remove());

  if (!posCustomBrands.length) return;

  const otherBtn = container.querySelector('.filter-btn[data-filter="Other"]');
  posCustomBrands.forEach(brand => {
    const btn = document.createElement('button');
    btn.className = 'filter-btn';
    btn.dataset.filter = brand;
    btn.dataset.customBrand = '1';
    btn.textContent = brand;
    container.insertBefore(btn, otherBtn || null);
  });
}

async function refreshPosCustomBrandFilters() {
  await loadPosCustomBrands();
  renderPosCustomBrandFilters();
}

// ═══════════════════════════════════════════════════════════════
// ⭐ نقاط الولاء في نقطة البيع
//    الواجهة بتقترح بس — السيرفر هو اللي بيتحقق من الرصيد والسقف
//    ويقلّم العدد لو لزم (راوت loyalty-redeem).
// ═══════════════════════════════════════════════════════════════

const loyaltyState = {
  enabled: false,
  pointValue: 0.5,
  maxRedeemPct: 50,
  minRedeemPoints: 1,
  balance: 0,
  clientId: null
};

function resetLoyaltyRedeemUI() {
  loyaltyState.balance = 0;
  loyaltyState.clientId = null;
  const input = document.getElementById('loyaltyRedeemPoints');
  if (input) input.value = '';
  const block = document.getElementById('loyaltyRedeemBlock');
  if (block) block.style.display = 'none';
  const hint = document.getElementById('loyaltyRedeemHint');
  if (hint) hint.textContent = '';
}

// بتتنادى عند اختيار العميل في مودال الدفع
async function loadLoyaltyForClient(clientId) {
  if (!clientId) { resetLoyaltyRedeemUI(); return; }
  try {
    const res = await fetch(`elos-db://loyalty-summary?client_id=${clientId}`);
    if (!res.ok) { resetLoyaltyRedeemUI(); return; }
    const data = await res.json();

    loyaltyState.enabled = !!data.enabled;
    loyaltyState.pointValue = Number(data.point_value) || 0.5;
    loyaltyState.maxRedeemPct = Number(data.max_redeem_percent) || 50;
    loyaltyState.minRedeemPoints = Number(data.min_redeem_points) || 1;
    loyaltyState.balance = Number(data.balance) || 0;
    loyaltyState.clientId = clientId;

    const block = document.getElementById('loyaltyRedeemBlock');
    const label = document.getElementById('loyaltyBalanceLabel');
    if (label) {
      label.textContent = `${loyaltyState.balance} نقطة ≈ ${fmt(loyaltyState.balance * loyaltyState.pointValue)} ج.م`;
      label.style.color = loyaltyState.balance < 0 ? 'var(--danger)' : '#f59e0b';
    }
    // البلوك مخفي في وضع الجملة — الجملة برّه برنامج الولاء
    const isWholesaleMode = typeof posPriceMode !== 'undefined' && posPriceMode === 'wholesale';
    if (block) block.style.display = (data.can_redeem && !isWholesaleMode) ? 'block' : 'none';

    const input = document.getElementById('loyaltyRedeemPoints');
    if (input) input.value = '';
    updateLoyaltyRedeemHint();
  } catch (e) {
    Logger.warn('[LOYALTY] summary failed:', e);
    resetLoyaltyRedeemUI();
  }
}

// أقصى نقاط مسموح بيها على السلة الحالية (سقف النسبة + رصيد العميل)
function maxRedeemablePoints() {
  if (!loyaltyState.enabled || loyaltyState.balance < loyaltyState.minRedeemPoints) return 0;
  if (!(loyaltyState.pointValue > 0)) return 0;

  // إجمالي السلة بعد خصومات الأصناف والخصم اليدوي — نفس الأساس اللي السيرفر بيتحقق بيه
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((t, item) => t + (item.discount || 0), 0);
  const afterItemDiscounts = subtotal - itemDiscounts;
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  let manualDiscount = pct > 0 ? afterItemDiscounts * (Math.min(pct, MAX_DISCOUNT_PERCENT) / 100) : (val > 0 ? val : 0);
  const gross = Math.max(0, afterItemDiscounts - manualDiscount);
  if (gross <= 0) return 0;

  // نفس صيغة السيرفر بالظبط: قيمة الخصم ≤ نسبة × الإجمالي.
  // هنا gross هو الإجمالي قبل خصم النقاط، فالسقف مباشر (من غير معادلة عكسية).
  const maxValue = gross * (loyaltyState.maxRedeemPct / 100);
  return Math.max(0, Math.min(loyaltyState.balance, Math.floor(maxValue / loyaltyState.pointValue)));
}

// النقاط المطلوب استبدالها فعلياً (مقلّمة على الحد الأقصى)
function getLoyaltyRedeemPoints() {
  if (!loyaltyState.enabled) return 0;
  // الجملة برّه برنامج الولاء كسباً واستبدالاً — نفس استثناء الباك اند
  if (typeof posPriceMode !== 'undefined' && posPriceMode === 'wholesale') return 0;
  // حارس هوية: الرصيد المحمّل لازم يخص العميل المختار حالياً — تغيير العميل
  // بسرعة ممكن يحلّ الطلبين بترتيب معكوس ويسيب رصيد عميل تاني على الشاشة
  if (!loyaltyState.clientId || String(loyaltyState.clientId) !== String(selectedClientId ?? '')) return 0;
  const raw = Math.floor(Number(document.getElementById('loyaltyRedeemPoints')?.value || 0));
  if (!(raw > 0)) return 0;
  return Math.min(raw, maxRedeemablePoints());
}

function updateLoyaltyRedeemHint() {
  const hint = document.getElementById('loyaltyRedeemHint');
  if (!hint) return;
  const maxPts = maxRedeemablePoints();
  const points = getLoyaltyRedeemPoints();
  if (points > 0) {
    hint.innerHTML = `هيتخصم <b style="color:#10b981;">${fmt(points * loyaltyState.pointValue)} ج.م</b> من الفاتورة (${points} نقطة) — الرصيد بعدها ${loyaltyState.balance - points} نقطة`;
  } else {
    hint.textContent = maxPts > 0
      ? `متاح تستخدم لحد ${maxPts} نقطة على الفاتورة دي (سقف ${loyaltyState.maxRedeemPct}%)`
      : 'مفيش نقاط قابلة للاستخدام على الفاتورة دي';
  }
}

function onLoyaltyRedeemInput() {
  const input = document.getElementById('loyaltyRedeemPoints');
  const maxPts = maxRedeemablePoints();
  if (input && Number(input.value) > maxPts) input.value = maxPts || '';
  updateLoyaltyRedeemHint();
  updateCheckoutTotals();
}

function applyMaxLoyaltyPoints() {
  const input = document.getElementById('loyaltyRedeemPoints');
  if (!input) return;
  const maxPts = maxRedeemablePoints();
  input.value = maxPts > 0 ? maxPts : '';
  updateLoyaltyRedeemHint();
  updateCheckoutTotals();
}

// تسجيل الاستبدال بعد نجاح البيع — السيرفر بيتحقق ويقلّم
async function commitLoyaltyRedeem(invoiceNumber, clientId, points) {
  if (!(points > 0) || !clientId || !invoiceNumber) return;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch('elos-db://loyalty-redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: clientId, invoice_number: invoiceNumber, points })
      });
      const data = JSON.parse(await res.text());
      if (data.ok) {
        if (data.duplicate) return;
        // السيرفر ممكن يقلّم النقاط (الرصيد اتغير من جهاز تاني/السقف) — الفاتورة
        // اتسجلت بالخصم الكامل، فلازم ننبّه بالفرق بدل ما نبلعه في صمت
        if (data.clamped || Number(data.points) < points) {
          const requestedValue = points * (loyaltyState.pointValue || 0);
          showToast(`⚠️ اتخصم ${data.points} نقطة بس بدل ${points} (الرصيد أو السقف اتغير) — الفاتورة فيها خصم ${fmt(requestedValue)} ج.م والمسجل من النقاط ${fmt(data.value)} ج.م. راجع الفاتورة أو اعمل تسوية نقاط`, 'warning', 9000);
        } else {
          showToast(`⭐ اتخصم ${fmt(data.value)} ج.م مقابل ${data.points} نقطة — الرصيد ${data.balance} نقطة`, 'success', 4000);
        }
        return;
      }
      Logger.warn('[LOYALTY] redeem rejected:', data.error);
      showToast(`⚠️ الخصم اتطبق على الفاتورة بس النقاط ماتخصمتش: ${data.error || 'خطأ غير معروف'}`, 'warning', 6000);
      return;
    } catch (e) {
      Logger.warn(`[LOYALTY] redeem attempt ${attempt + 1} failed:`, e);
    }
  }
  showToast('⚠️ الخصم اتطبق على الفاتورة بس تسجيل خصم النقاط فشل — راجع سجل نقاط العميل', 'warning', 6000);
}

// ===== Performance Instrumentation =====
const PerfMonitor = {
  enabled: true, // Set to false in production if needed
  marks: new Map(),
  
  start(label) {
    if (!this.enabled) return;
    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark(`${label}-start`);
    }
    if (console.time) {
      console.time(label);
    }
    this.marks.set(label, performance.now());
  },
  
  end(label) {
    if (!this.enabled) return;
    if (typeof performance !== 'undefined' && performance.mark) {
      performance.mark(`${label}-end`);
      try {
        performance.measure(label, `${label}-start`, `${label}-end`);
      } catch (e) {}
    }
    if (console.timeEnd) {
      console.timeEnd(label);
    }
    const start = this.marks.get(label);
    if (start) {
      const duration = performance.now() - start;
      if (duration > 16) { // Log if > 1 frame (16ms)
        Logger.log(`⏱️ [PERF] ${label}: ${duration.toFixed(elosDp())}ms`);
      }
      this.marks.delete(label);
    }
  }
};

// ===== localStorage Session Cache =====
const SessionCache = {
  _cache: new Map(),
  _dirty: new Set(),
  
  get(key, parseJson = true) {
    if (this._cache.has(key)) {
      return this._cache.get(key);
    }
    try {
      const value = localStorage.getItem(key);
      if (value !== null) {
        if (parseJson) {
          try {
            const parsed = JSON.parse(value);
            this._cache.set(key, parsed);
            return parsed;
          } catch {
            // If JSON parse fails, return as string
            this._cache.set(key, value);
            return value;
          }
        } else {
          // Return raw string
          this._cache.set(key, value);
          return value;
        }
      }
    } catch (e) {
      Logger.warn('SessionCache.get error:', e);
    }
    return null;
  },
  
  set(key, value, parseJson = true) {
    this._cache.set(key, value);
    this._dirty.add(key);
    // Defer localStorage write to avoid blocking
    setTimeout(() => this._flush(key, parseJson), 0);
  },
  
  _flush(key, parseJson = true) {
    if (!this._dirty.has(key)) return;
    try {
      const value = this._cache.get(key);
      if (value !== null && value !== undefined) {
        if (parseJson && typeof value !== 'string') {
          localStorage.setItem(key, JSON.stringify(value));
        } else {
          localStorage.setItem(key, String(value));
        }
      }
      this._dirty.delete(key);
    } catch (e) {
      Logger.warn('SessionCache._flush error:', e);
    }
  },
  
  flushAll() {
    this._dirty.forEach(key => {
      const value = this._cache.get(key);
      const parseJson = typeof value !== 'string';
      this._flush(key, parseJson);
    });
  },
  
  clear(key) {
    this._cache.delete(key);
    this._dirty.delete(key);
    try {
      localStorage.removeItem(key);
    } catch (e) {
      Logger.warn('SessionCache.clear error:', e);
    }
  }
};

// Flush cache on page unload
window.addEventListener('beforeunload', () => {
  SessionCache.flushAll();
});

// ===== Security Limits =====
const MAX_DISCOUNT_PERCENT = 50; // الحد الأقصى للخصم 50%
const MIN_SALE_PRICE = 1; // الحد الأدنى لسعر البيع 1 جنيه

// ═══════════════════════════════════════════════════════════════
// 🎭 UNIFIED MODAL SYSTEM - نظام موحد للمودالات
// ═══════════════════════════════════════════════════════════════
const ModalSystem = {
  // قائمة بكل selectors المودالات
  modalSelectors: [
    '.modal[style*="display: flex"]',
    '.modal-overlay[style*="display: flex"]',
    '.cash-tx-modal.show',
    '.drawer-modal-overlay.show',
    '.unified-checkout-modal.show',
    '.checkout-modal.show',
    '#dynamicPrintModal',
    '#help-modal',
    '#shiftConfirmModal',
    '#shiftReportModal',
    '#tradeinRefundModal'
  ],

  // إغلاق كل المودالات المفتوحة - إصلاح شامل لمنع تعليق الـ overlays
  closeAll(exceptId = null) {
    const verificationModal = document.getElementById('cashVerificationModal');
    const shouldKeepVerificationOpen = verificationModal && verificationModal.style.display === 'flex';

    // ✅ FIX: Loop واحد يقفل كل أنواع المودالات بالكامل
    const allModalSelectors = '.cash-tx-modal, .drawer-modal-overlay, .unified-checkout-modal, .checkout-modal, .modal, .modal-overlay';
    document.querySelectorAll(allModalSelectors).forEach(modal => {
      if (exceptId && modal.id === exceptId) return;
      if (shouldKeepVerificationOpen && modal.id === 'cashVerificationModal') return;

      // شيل .show class + display + opacity/visibility كلهم مرة واحدة
      modal.classList.remove('show');
      if (modal.style.display === 'flex' || modal.style.display === 'block') {
        modal.style.display = 'none';
      }
      // تنظيف inline styles اللي ممكن تخلي overlay عالق
      modal.style.opacity = '';
      modal.style.visibility = '';
    });

    // إزالة المودالات الديناميكية
    ['dynamicPrintModal', 'help-modal', 'shiftConfirmModal', 'shiftReportModal', 'tradeinRefundModal'].forEach(id => {
      if (exceptId && id === exceptId) return;
      const modal = document.getElementById(id);
      if (modal) modal.remove();
    });
  },

  // التحقق من وجود مودال مفتوح
  hasOpenModal() {
    return this.modalSelectors.some(selector => document.querySelector(selector));
  }
};

// جعل ModalSystem متاح globally
window.ModalSystem = ModalSystem;

// ═══════════════════════════════════════════════════════════════
// 🛡️ OVERLAY GUARD - حماية ضد تعليق المودالات
// ═══════════════════════════════════════════════════════════════

// تنظيف أي overlay عالق بيمنع الكتابة
ModalSystem.cleanupStaleOverlays = function() {
  const allOverlays = document.querySelectorAll(
    '.modal-overlay, .drawer-modal-overlay, .cash-tx-modal, .modal, .unified-checkout-modal, .checkout-modal'
  );
  allOverlays.forEach(overlay => {
    const style = window.getComputedStyle(overlay);
    const isVisible = style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0;
    if (!isVisible) return;

    // لو المودال ظاهر بس مفيش محتوى فعلي فيه = عالق
    const hasContent = overlay.querySelector('.modal-container, .drawer-modal-container, .cash-tx-content, .checkout-container');
    if (hasContent && hasContent.offsetHeight > 0) return; // مودال شغال فعلاً - متقفلوش

    console.warn('[ModalSystem] 🧹 تنظيف overlay عالق:', overlay.id || overlay.className);
    overlay.classList.remove('show');
    overlay.style.display = 'none';
    overlay.style.opacity = '';
    overlay.style.visibility = '';
  });
};

// ✅ FIX: فحص دوري كل 10 ثواني بدل 3 — لمنع إغلاق modals لسه بتتحمل
setInterval(() => {
  if (!ModalSystem.hasOpenModal()) {
    ModalSystem.cleanupStaleOverlays();
  }
}, 10000);

// لو اليوزر ضغط على الـ body (مش على مودال) = في overlay عالق
document.addEventListener('click', (e) => {
  if (e.target === document.body || e.target === document.documentElement) {
    ModalSystem.cleanupStaleOverlays();
  }
}, true);

// ═══════════════════════════════════════════════════════════════
// 🌐 UNIFIED API LAYER - طبقة API موحدة
// ═══════════════════════════════════════════════════════════════
const API = {
  // Cache للبيانات المتكررة
  _cache: new Map(),
  _pendingRequests: new Map(),

  // دالة مساعدة للـ fetch مع معالجة الأخطاء
  async _fetch(url, options = {}) {
    try {
      const res = await fetch(url, options);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || data.message || 'فشل في الاتصال');
      }
      return data;
    } catch (error) {
      Logger.error(`[API] Error fetching ${url}:`, error);
      throw error;
    }
  },

  // GET مع caching
  async get(endpoint, params = {}, useCache = false, cacheDuration = CACHE_DURATION) {
    const queryString = new URLSearchParams(params).toString();
    const url = queryString ? `elos-db://${endpoint}?${queryString}` : `elos-db://${endpoint}`;
    const cacheKey = url;

    // تحقق من الـ cache
    if (useCache && this._cache.has(cacheKey)) {
      const cached = this._cache.get(cacheKey);
      if (Date.now() - cached.timestamp < cacheDuration) {
        return cached.data;
      }
      this._cache.delete(cacheKey);
    }

    // تجنب الطلبات المتكررة المتزامنة
    if (this._pendingRequests.has(cacheKey)) {
      return this._pendingRequests.get(cacheKey);
    }

    const promise = this._fetch(url);
    this._pendingRequests.set(cacheKey, promise);

    try {
      const data = await promise;
      // حفظ في الـ cache
      if (useCache) {
        this._cache.set(cacheKey, { data, timestamp: Date.now() });
      }
      return data;
    } finally {
      this._pendingRequests.delete(cacheKey);
    }
  },

  // POST request
  async post(endpoint, body) {
    return this._fetch(`elos-db://${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  },

  // PUT request
  async put(endpoint, body) {
    return this._fetch(`elos-db://${endpoint}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  },

  // DELETE request
  async delete(endpoint) {
    return this._fetch(`elos-db://${endpoint}`, { method: 'DELETE' });
  },

  // مسح الـ cache
  clearCache(pattern = null) {
    if (pattern) {
      for (const key of this._cache.keys()) {
        if (key.includes(pattern)) this._cache.delete(key);
      }
    } else {
      this._cache.clear();
    }
  },

  // ===== API Methods المحددة =====

  // العملاء
  clients: {
    getAll: () => API.get('clients', {}, true),
    create: (data) => API.post('clients', data),
    payment: (data) => API.post('clients-payment', data)
  },

  // الموردين
  suppliers: {
    getAll: () => API.get('suppliers', {}, true),
    payment: (data) => API.post('suppliers-payment', data)
  },

  // المخزون
  inventory: {
    search: (params) => API.get('inventory', params),
    getAccessories: () => API.get('accessories', {}, true, 60000)
  },

  // المبيعات
  sales: {
    getByDate: (from, to) => API.get('sales', { from, to }),
    sell: (data) => API.post('sell', data),
    sellAccessory: (data) => API.post('accessory-sale', data),
    getInvoiceNumber: () => API.get('invoice-number/sale'),
    getInvoice: (num) => API.get(`invoice/${num}`),
    returnInvoice: (data) => API.post('return-invoice', data)
  },

  // الإكسسوارات
  accessories: {
    getMovements: (params) => API.get('accessory-movements', params)
  },

  // الخزينة
  safe: {
    getBalance: () => API.get('main-safe-balance'),
    getLedger: (from, to) => API.get('cash-ledger', { from, to }),
    transferToDrawer: (data) => API.post('safe-to-drawer-transfer', data),
    closeShift: (data) => API.post('shift-close', data)
  },

  // التبديل (Trade-in)
  tradeIn: {
    create: (data) => API.post('trade-in-device', data),
    buyFromCustomer: (data) => API.post('buy-device-from-customer', data)
  },

  // المستخدمين
  users: {
    getCurrentRole: () => API.get('current-user-role', {}, true, 300000)
  },

  // الفواتير
  invoices: {
    getAll: () => API.get('invoices')
  }
};

// ═══════════════════════════════════════════════════════════════
// ⏳ UI LOADING STATE MANAGER - إدارة حالات التحميل
// ═══════════════════════════════════════════════════════════════
const UILoader = {
  _activeLoaders: new Set(),
  _overlay: null,

  // إنشاء الـ overlay لو مش موجود
  _ensureOverlay() {
    if (this._overlay) return this._overlay;

    this._overlay = document.createElement('div');
    this._overlay.id = 'ui-loader-overlay';
    this._overlay.innerHTML = `
      <div class="ui-loader-content">
        <div class="ui-loader-spinner"></div>
        <div class="ui-loader-text">جاري التحميل...</div>
      </div>
    `;
    this._overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(10, 14, 20, 0.85);
      backdrop-filter: blur(4px);
      z-index: 99998;
      display: none;
      align-items: center;
      justify-content: center;
      transition: opacity 0.15s ease;
      opacity: 0;
    `;

    // إضافة الـ styles
    if (!document.getElementById('ui-loader-styles')) {
      const style = document.createElement('style');
      style.id = 'ui-loader-styles';
      style.textContent = `
        .ui-loader-content {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 12px;
        }
        .ui-loader-spinner {
          width: 45px;
          height: 45px;
          border: 3px solid rgba(59, 130, 246, 0.2);
          border-top-color: #3b82f6;
          border-radius: 50%;
          animation: ui-spin 0.7s linear infinite;
        }
        .ui-loader-text {
          color: #e6e8ee;
          font-size: 14px;
          font-weight: 600;
        }
        @keyframes ui-spin {
          to { transform: rotate(360deg); }
        }

        /* Button loading state */
        .btn-loading {
          position: relative;
          pointer-events: none;
          opacity: 0.7;
        }
        .btn-loading::after {
          content: '';
          position: absolute;
          width: 16px;
          height: 16px;
          top: 50%;
          left: 50%;
          margin-top: -8px;
          margin-left: -8px;
          border: 2px solid rgba(255,255,255,0.3);
          border-top-color: #fff;
          border-radius: 50%;
          animation: ui-spin 0.6s linear infinite;
        }

        /* Input loading state */
        .input-loading {
          background-image: url('data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="35" fill="none" stroke="%233b82f6" stroke-width="8" stroke-dasharray="55 45" transform="rotate(0)"><animateTransform attributeName="transform" type="rotate" from="0 50 50" to="360 50 50" dur="0.8s" repeatCount="indefinite"/></circle></svg>');
          background-repeat: no-repeat;
          background-position: left 10px center;
          background-size: 20px;
          padding-left: 40px !important;
        }
      `;
      document.head.appendChild(style);
    }

    document.body.appendChild(this._overlay);
    return this._overlay;
  },

  // إظهار loader عام
  show(message = 'جاري التحميل...', key = 'default') {
    this._activeLoaders.add(key);
    const overlay = this._ensureOverlay();
    const textEl = overlay.querySelector('.ui-loader-text');
    if (textEl) textEl.textContent = message;

    overlay.style.display = 'flex';
    requestAnimationFrame(() => {
      overlay.style.opacity = '1';
    });
  },

  // إخفاء loader
  hide(key = 'default') {
    this._activeLoaders.delete(key);

    // لا تخفي لو فيه loaders تانية شغالة
    if (this._activeLoaders.size > 0) return;

    if (this._overlay) {
      this._overlay.style.opacity = '0';
      setTimeout(() => {
        if (this._activeLoaders.size === 0) {
          this._overlay.style.display = 'none';
        }
      }, 150);
    }
  },

  // تحديث النص
  updateText(message) {
    const textEl = this._overlay?.querySelector('.ui-loader-text');
    if (textEl) textEl.textContent = message;
  },

  // تفعيل loading على زر
  buttonLoading(btn, loading = true) {
    if (!btn) return;
    if (loading) {
      btn.classList.add('btn-loading');
      btn.disabled = true;
      // ✅ v1.2.7: حفظ innerHTML بدلاً من textContent للحفاظ على الأيقونات
      btn._originalHTML = btn.innerHTML;
      btn.innerHTML = '<span class="btn-spinner"></span>';
    } else {
      btn.classList.remove('btn-loading');
      btn.disabled = false;
      // استعادة المحتوى الأصلي
      if (btn._originalHTML) {
        btn.innerHTML = btn._originalHTML;
        delete btn._originalHTML;
      }
    }
  },

  // تفعيل loading على input
  inputLoading(input, loading = true) {
    if (!input) return;
    if (loading) {
      input.classList.add('input-loading');
    } else {
      input.classList.remove('input-loading');
    }
  }
};

// ═══════════════════════════════════════════════════════════════
// ↩️ UNDO MANAGER - نظام التراجع عن العمليات
// ═══════════════════════════════════════════════════════════════
const UndoManager = {
  history: [],
  maxHistory: 20,

  push(action, data, description) {
    this.history.push({
      action,
      data: JSON.parse(JSON.stringify(data)),
      description,
      timestamp: Date.now()
    });
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
  },

  canUndo() {
    return this.history.length > 0;
  },

  undo() {
    if (!this.canUndo()) {
      showToast('لا توجد عمليات للتراجع عنها', 'info');
      return false;
    }

    const { action, data, description } = this.history.pop();

    try {
      switch (action) {
        case 'remove-from-cart':
          cart.push(data);
          renderCart();
          showToast(`↩️ تم التراجع: ${description}`, 'success', 2500);
          break;

        case 'clear-cart':
          cart = data;
          renderCart();
          showToast(`↩️ تم استرجاع السلة (${data.length} عنصر)`, 'success', 2500);
          break;

        case 'change-qty':
          const qtyItem = cart.find(c => c.id === data.itemId);
          if (qtyItem) {
            qtyItem.qty = data.oldQty;
            renderCart();
            showToast(`↩️ تم التراجع عن تغيير الكمية`, 'success', 2500);
          }
          break;

        case 'apply-discount':
          const discItem = cart.find(c => c.id === data.itemId);
          if (discItem) {
            discItem.discount = data.oldDiscount || 0;
            discItem.discountReason = data.oldReason || '';
            renderCart();
            showToast(`↩️ تم التراجع عن الخصم`, 'success', 2500);
          }
          break;

        default:
          Logger.warn('Unknown undo action:', action);
          return false;
      }
      return true;
    } catch (e) {
      Logger.error('Undo error:', e);
      return false;
    }
  },

  clear() {
    this.history = [];
  }
};

// ═══════════════════════════════════════════════════════════════
// 💡 TOOLTIP SYSTEM - نظام التلميحات
// ═══════════════════════════════════════════════════════════════
const TooltipSystem = {
  _tooltip: null,
  _hideTimeout: null,

  init() {
    // إنشاء عنصر التلميح
    this._tooltip = document.createElement('div');
    this._tooltip.id = 'ux-tooltip';
    this._tooltip.style.cssText = `
      position: fixed;
      background: var(--bg-tertiary, #1a1f29);
      color: var(--text-primary, #e6e8ee);
      padding: 8px 12px;
      border-radius: 8px;
      font-size: 12px;
      z-index: 99999;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s ease;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
      border: 1px solid var(--border, #1e2530);
      max-width: 250px;
      text-align: center;
    `;
    document.body.appendChild(this._tooltip);

    // إضافة CSS للـ shortcut badge
    const style = document.createElement('style');
    style.id = 'tooltip-styles';
    style.textContent = `
      .tooltip-shortcut {
        display: inline-block;
        background: var(--accent, #3b82f6);
        color: white;
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 10px;
        font-weight: 600;
        margin-top: 4px;
      }
      [data-tooltip] {
        position: relative;
      }
    `;
    document.head.appendChild(style);

    // Event delegation للـ tooltips
    document.addEventListener('mouseover', (e) => {
      try {
        if (!e.target || typeof e.target.closest !== 'function') return;
        const target = e.target.closest('[data-tooltip]');
        if (target) this.show(target);
      } catch (err) { /* ignore */ }
    }, true);

    document.addEventListener('mouseout', (e) => {
      try {
        if (!e.target || typeof e.target.closest !== 'function') return;
        const target = e.target.closest('[data-tooltip]');
        if (target) this.hide();
      } catch (err) { /* ignore */ }
    }, true);
  },

  show(element) {
    clearTimeout(this._hideTimeout);

    const text = element.dataset.tooltip;
    const shortcut = element.dataset.shortcut;

    if (!text) return;

    let html = text;
    if (shortcut) {
      html += `<div class="tooltip-shortcut">${shortcut}</div>`;
    }
    this._tooltip.innerHTML = html;

    const rect = element.getBoundingClientRect();
    const tooltipRect = this._tooltip.getBoundingClientRect();

    // حساب الموقع
    let top = rect.top - 10 - 40;
    let left = rect.left + (rect.width / 2);

    // التأكد من عدم الخروج من الشاشة
    if (top < 10) top = rect.bottom + 10;
    if (left < 10) left = 10;
    if (left > window.innerWidth - 130) left = window.innerWidth - 130;

    this._tooltip.style.top = top + 'px';
    this._tooltip.style.left = left + 'px';
    this._tooltip.style.transform = 'translateX(-50%)';
    this._tooltip.style.opacity = '1';
  },

  hide() {
    this._hideTimeout = setTimeout(() => {
      this._tooltip.style.opacity = '0';
    }, 100);
  }
};

// ═══════════════════════════════════════════════════════════════
// 📭 EMPTY STATE MANAGER - إدارة الحالات الفارغة
// ═══════════════════════════════════════════════════════════════
const EmptyStateManager = {
  templates: {
    cart: {
      icon: '🛒',
      title: 'السلة فارغة',
      description: 'ابدأ بإضافة منتجات من القائمة',
      hint: '💡 استخدم F1 للبحث أو امسح الباركود'
    },
    search: {
      icon: '🔍',
      title: 'لا توجد نتائج',
      description: 'لم يتم العثور على منتجات مطابقة',
      hint: '💡 جرب كلمات بحث مختلفة'
    },
    held: {
      icon: '📂',
      title: 'لا توجد فواتير معلقة',
      description: 'جميع الفواتير تم معالجتها',
      hint: ''
    },
    clients: {
      icon: '👥',
      title: 'لا يوجد عملاء',
      description: 'لم يتم العثور على عملاء مسجلين',
      hint: ''
    }
  },

  render(type, container, customMessage = null) {
    const template = this.templates[type];
    if (!template || !container) return;

    container.innerHTML = `
      <div class="empty-state-box">
        <div class="empty-state-icon">${template.icon}</div>
        <div class="empty-state-title">${customMessage || template.title}</div>
        <div class="empty-state-desc">${template.description}</div>
        ${template.hint ? `<div class="empty-state-hint">${template.hint}</div>` : ''}
      </div>
    `;
  },

  injectStyles() {
    if (document.getElementById('empty-state-styles')) return;

    const style = document.createElement('style');
    style.id = 'empty-state-styles';
    style.textContent = `
      .empty-state-box {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 32px 16px;
        text-align: center;
        min-height: 200px;
        background: linear-gradient(135deg, rgba(59,130,246,0.03) 0%, rgba(168,85,247,0.03) 100%);
        border-radius: 12px;
        border: 1px dashed var(--border, #1e2530);
        margin: 16px;
      }
      .empty-state-icon {
        font-size: 48px;
        margin-bottom: 12px;
        animation: emptyFloat 3s ease-in-out infinite;
      }
      @keyframes emptyFloat {
        0%, 100% { transform: translateY(0); }
        50% { transform: translateY(-8px); }
      }
      .empty-state-title {
        font-size: 16px;
        font-weight: 600;
        color: var(--text-primary, #e6e8ee);
        margin-bottom: 6px;
      }
      .empty-state-desc {
        font-size: 13px;
        color: var(--text-secondary, #8b93a6);
        margin-bottom: 12px;
      }
      .empty-state-hint {
        font-size: 12px;
        background: rgba(59,130,246,0.1);
        padding: 8px 12px;
        border-radius: 6px;
        border-right: 3px solid var(--accent, #3b82f6);
      }
    `;
    document.head.appendChild(style);
  }
};

// ═══════════════════════════════════════════════════════════════
// 🖱️ CONTEXT MENU - قائمة السياق (Right-Click)
// ═══════════════════════════════════════════════════════════════
const ContextMenu = {
  _menu: null,

  init() {
    this._menu = document.createElement('div');
    this._menu.id = 'context-menu';
    this._menu.style.cssText = `
      position: fixed;
      background: var(--bg-secondary, #151921);
      border: 1px solid var(--border, #1e2530);
      border-radius: 8px;
      padding: 4px;
      z-index: 99999;
      box-shadow: 0 8px 24px rgba(0,0,0,0.4);
      min-width: 160px;
      display: none;
    `;
    document.body.appendChild(this._menu);

    // إغلاق عند النقر خارج القائمة
    document.addEventListener('click', () => this.hide());
    document.addEventListener('contextmenu', (e) => {
      if (!e.target.closest('#context-menu')) {
        this.hide();
      }
    });

    // إضافة CSS
    const style = document.createElement('style');
    style.id = 'context-menu-styles';
    style.textContent = `
      .ctx-menu-item {
        display: flex;
        align-items: center;
        gap: 8px;
        width: 100%;
        padding: 8px 12px;
        border: none;
        background: transparent;
        color: var(--text-primary, #e6e8ee);
        text-align: right;
        cursor: pointer;
        font-size: 13px;
        border-radius: 4px;
        transition: all 0.15s ease;
      }
      .ctx-menu-item:hover {
        background: var(--bg-tertiary, #1a1f29);
      }
      .ctx-menu-item.danger {
        color: var(--danger, #ef4444);
      }
      .ctx-menu-item.danger:hover {
        background: rgba(239,68,68,0.1);
      }
      .ctx-menu-divider {
        height: 1px;
        background: var(--border, #1e2530);
        margin: 4px 0;
      }
    `;
    document.head.appendChild(style);
  },

  show(x, y, items) {
    this._menu.innerHTML = '';

    items.forEach(item => {
      if (item.divider) {
        const div = document.createElement('div');
        div.className = 'ctx-menu-divider';
        this._menu.appendChild(div);
        return;
      }

      const btn = document.createElement('button');
      btn.className = 'ctx-menu-item' + (item.danger ? ' danger' : '');
      btn.innerHTML = `<span>${item.icon || ''}</span><span>${item.label}</span>`;
      btn.onclick = (e) => {
        e.stopPropagation();
        this.hide();
        item.action();
      };
      this._menu.appendChild(btn);
    });

    // تحديد الموقع
    this._menu.style.display = 'block';
    const menuRect = this._menu.getBoundingClientRect();

    let finalX = x;
    let finalY = y;

    if (x + menuRect.width > window.innerWidth) {
      finalX = window.innerWidth - menuRect.width - 10;
    }
    if (y + menuRect.height > window.innerHeight) {
      finalY = window.innerHeight - menuRect.height - 10;
    }

    this._menu.style.left = finalX + 'px';
    this._menu.style.top = finalY + 'px';
  },

  hide() {
    this._menu.style.display = 'none';
  }
};

// ═══════════════════════════════════════════════════════════════
// ✨ VISUAL FEEDBACK - التأثيرات البصرية
// ═══════════════════════════════════════════════════════════════
const VisualFeedback = {
  injectStyles() {
    if (document.getElementById('visual-feedback-styles')) return;

    const style = document.createElement('style');
    style.id = 'visual-feedback-styles';
    style.textContent = `
      /* تأثير إضافة للسلة */
      @keyframes addToCartPop {
        0% { transform: scale(1); }
        50% { transform: scale(1.05); background: rgba(16,185,129,0.2); }
        100% { transform: scale(1); }
      }
      .cart-item-added {
        animation: addToCartPop 0.4s ease;
      }

      /* تأثير تغيير السعر */
      @keyframes priceChange {
        0% { background: rgba(59,130,246,0.3); }
        100% { background: transparent; }
      }
      .price-updated {
        animation: priceChange 0.6s ease;
        border-radius: 4px;
      }

      /* تأثير الحذف */
      @keyframes removeSlide {
        0% { opacity: 1; transform: translateX(0); }
        100% { opacity: 0; transform: translateX(50px); }
      }
      .item-removing {
        animation: removeSlide 0.3s ease forwards;
      }

      /* Badge للسلة */
      .cart-badge {
        position: absolute;
        top: -8px;
        right: -8px;
        background: var(--danger, #ef4444);
        color: white;
        min-width: 20px;
        height: 20px;
        border-radius: 10px;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 11px;
        font-weight: bold;
        animation: badgePop 0.3s ease;
      }
      @keyframes badgePop {
        0% { transform: scale(0); }
        50% { transform: scale(1.3); }
        100% { transform: scale(1); }
      }

      /* تأثير النجاح */
      @keyframes successPulse {
        0% { box-shadow: 0 0 0 0 rgba(16,185,129,0.4); }
        70% { box-shadow: 0 0 0 10px rgba(16,185,129,0); }
        100% { box-shadow: 0 0 0 0 rgba(16,185,129,0); }
      }
      .success-pulse {
        animation: successPulse 0.6s ease;
      }

      /* Shortcut feedback */
      .shortcut-feedback {
        position: fixed;
        bottom: 80px;
        left: 50%;
        transform: translateX(-50%);
        background: var(--bg-tertiary, #1a1f29);
        color: var(--text-primary, #e6e8ee);
        padding: 10px 16px;
        border-radius: 8px;
        font-size: 13px;
        z-index: 99999;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        border: 1px solid var(--border, #1e2530);
        animation: feedbackIn 0.3s ease, feedbackOut 0.3s ease 1.5s forwards;
      }
      .shortcut-feedback kbd {
        background: var(--accent, #3b82f6);
        color: white;
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 11px;
        margin-right: 6px;
      }
      @keyframes feedbackIn {
        from { opacity: 0; transform: translateX(-50%) translateY(20px); }
        to { opacity: 1; transform: translateX(-50%) translateY(0); }
      }
      @keyframes feedbackOut {
        from { opacity: 1; }
        to { opacity: 0; }
      }
    `;
    document.head.appendChild(style);
  },

  showShortcutFeedback(key, action) {
    const feedback = document.createElement('div');
    feedback.className = 'shortcut-feedback';
    feedback.innerHTML = `<kbd>${key}</kbd> ${action}`;
    document.body.appendChild(feedback);
    setTimeout(() => feedback.remove(), 2000);
  },

  animateAdd(element) {
    element.classList.add('cart-item-added');
    setTimeout(() => element.classList.remove('cart-item-added'), 400);
  },

  animateRemove(element, callback) {
    element.classList.add('item-removing');
    setTimeout(() => {
      if (callback) callback();
    }, 300);
  },

  animatePriceUpdate(element) {
    element.classList.add('price-updated');
    setTimeout(() => element.classList.remove('price-updated'), 600);
  }
};

// ═══════════════════════════════════════════════════════════════
// 🔤 FONT SIZE CONTROL - التحكم بحجم الخط
// ═══════════════════════════════════════════════════════════════
const FontSizeControl = {
  levels: ['صغير', 'عادي', 'كبير', 'أكبر'],
  currentLevel: 1, // عادي

  init() {
    const saved = localStorage.getItem('elos-font-size');
    if (saved !== null) {
      this.currentLevel = parseInt(saved);
      this.apply();
    }
  },

  increase() {
    if (this.currentLevel < this.levels.length - 1) {
      this.currentLevel++;
      this.apply();
      this.save();
      showToast(`حجم الخط: ${this.levels[this.currentLevel]}`, 'info', 1500);
    } else {
      showToast('وصلت للحد الأقصى', 'warning', 1500);
    }
  },

  decrease() {
    if (this.currentLevel > 0) {
      this.currentLevel--;
      this.apply();
      this.save();
      showToast(`حجم الخط: ${this.levels[this.currentLevel]}`, 'info', 1500);
    } else {
      showToast('وصلت للحد الأدنى', 'warning', 1500);
    }
  },

  apply() {
    const sizes = [14, 16, 18, 20];
    document.documentElement.style.fontSize = sizes[this.currentLevel] + 'px';
  },

  save() {
    localStorage.setItem('elos-font-size', this.currentLevel);
  }
};

// ═══════════════════════════════════════════════════════════════
// ❓ HELP SYSTEM - نظام المساعدة
// ═══════════════════════════════════════════════════════════════
const HelpSystem = {
  // ⚠️ القايمة دي لازم تفضل مطابقة للهاندلر الفعلي (document.keydown تحت)
  shortcuts: [
    { key: 'F1', action: 'التركيز على البحث' },
    { key: 'Enter', action: 'إضافة أول نتيجة بحث للسلة' },
    { key: 'F2', action: 'إتمام البيع' },
    { key: 'F3', action: 'مسح السلة' },
    { key: 'F4', action: 'تعليق الفاتورة' },
    { key: 'F5', action: 'استرجاع فاتورة معلقة' },
    { key: 'F6', action: 'تبديل أجهزة/إكسسوارات' },
    { key: 'F7', action: 'طباعة آخر فاتورة' },
    { key: 'F8', action: 'فتح الدرج' },
    { key: 'F9', action: 'إغلاق الوردية' },
    { key: 'Ctrl+Enter', action: 'إتمام/تأكيد البيع' },
    { key: '1-5', action: 'طريقة الدفع داخل مودال البيع (Alt+رقم أثناء الكتابة)' },
    { key: 'Ctrl+B', action: 'باركود — وداخل الدفع: المبلغ المستلم' },
    { key: 'Ctrl+D', action: 'خصم سريع 10% (داخل الدفع)' },
    { key: 'Ctrl+Z', action: 'التراجع عن آخر عملية' },
    { key: 'Ctrl+Shift+P', action: 'إظهار/إخفاء الأرباح' },
    { key: 'Ctrl+R', action: 'تحديث الصفحة' },
    { key: 'Ctrl+K', action: 'البحث السريع في البرنامج' },
    { key: 'Ctrl+/', action: 'عرض الاختصارات' },
    { key: 'Ctrl++', action: 'تكبير الخط' },
    { key: 'Ctrl+-', action: 'تصغير الخط' },
    { key: 'Escape', action: 'إغلاق النوافذ' }
  ],

  showModal() {
    // إزالة modal سابق لو موجود
    const existing = document.getElementById('help-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'help-modal';
    modal.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.6);
      z-index: 2500;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: fadeIn 0.2s ease;
    `;

    modal.innerHTML = `
      <div style="
        background: var(--bg-secondary, #151921);
        border-radius: 16px;
        padding: 24px;
        max-width: 500px;
        width: 90%;
        max-height: 80vh;
        overflow-y: auto;
        box-shadow: 0 20px 50px rgba(0,0,0,0.5);
        border: 1px solid var(--border, #1e2530);
      ">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px;">
          <h2 style="margin: 0; color: var(--text-primary, #e6e8ee); font-size: 20px;">
            ⌨️ اختصارات لوحة المفاتيح
          </h2>
          <button onclick="document.getElementById('help-modal').remove()" style="
            background: transparent;
            border: none;
            color: var(--text-secondary, #8b93a6);
            font-size: 24px;
            cursor: pointer;
            padding: 4px;
          ">&times;</button>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${this.shortcuts.map(s => `
            <div style="
              display: flex;
              justify-content: space-between;
              align-items: center;
              padding: 10px 12px;
              background: var(--bg-tertiary, #1a1f29);
              border-radius: 8px;
            ">
              <span style="color: var(--text-primary, #e6e8ee);">${s.action}</span>
              <kbd style="
                background: var(--accent, #3b82f6);
                color: white;
                padding: 4px 10px;
                border-radius: 6px;
                font-size: 12px;
                font-weight: 600;
              ">${s.key}</kbd>
            </div>
          `).join('')}
        </div>
        <div style="
          margin-top: 20px;
          padding: 12px;
          background: rgba(59,130,246,0.1);
          border-radius: 8px;
          border-right: 3px solid var(--accent, #3b82f6);
          font-size: 13px;
          color: var(--text-secondary, #8b93a6);
        ">
          💡 <strong>نصيحة:</strong> اضغط <kbd style="background: #333; padding: 2px 6px; border-radius: 4px;">Ctrl+/</kbd> في أي وقت لعرض هذه القائمة
        </div>
      </div>
    `;

    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.remove();
    });

    document.body.appendChild(modal);
  }
};

// ═══════════════════════════════════════════════════════════════
// 🚀 UX ENHANCEMENTS INIT - تهيئة تحسينات UX
// ═══════════════════════════════════════════════════════════════
function initUXEnhancements() {
  // تهيئة الأنظمة
  TooltipSystem.init();
  ContextMenu.init();
  EmptyStateManager.injectStyles();
  VisualFeedback.injectStyles();
  FontSizeControl.init();

  // إضافة Tooltips على الأزرار الرئيسية
  setTimeout(() => {
    const tooltips = [
      { selector: '#q', text: 'ابحث واضغط Enter لإضافة أول نتيجة', shortcut: 'F1' },
      { selector: '#btnOpenCart', text: 'إتمام البيع', shortcut: 'F2' },
      { selector: '#btnClear', text: 'مسح السلة بالكامل', shortcut: 'F3' },
      { selector: '#btnHold', text: 'تعليق الفاتورة الحالية', shortcut: 'F4' },
      { selector: '#btnRetrieve', text: 'استرجاع فاتورة معلقة', shortcut: 'F5' },
      { selector: '#btnOpenDrawer', text: 'فتح درج النقود', shortcut: 'F8' },
      { selector: '#btnCloseShift', text: 'إغلاق الوردية وتسليمها', shortcut: 'F9' }
    ];

    tooltips.forEach(({ selector, text, shortcut }) => {
      const el = document.querySelector(selector);
      if (el) {
        el.dataset.tooltip = text;
        if (shortcut) el.dataset.shortcut = shortcut;
      }
    });
  }, 500);

  // Right-Click على عناصر السلة
  document.addEventListener('contextmenu', (e) => {
    const cartItem = e.target.closest('.cart-item, .cart-row');
    if (cartItem) {
      e.preventDefault();
      const itemId = cartItem.dataset.id || cartItem.dataset.itemId;

      ContextMenu.show(e.pageX, e.pageY, [
        { icon: '✏️', label: 'تعديل السعر', action: () => editCartItemPrice(itemId) },
        { icon: '🏷️', label: 'تطبيق خصم', action: () => openDiscountModal(itemId) },
        { icon: '📝', label: 'إضافة ملاحظة', action: () => addCartItemNote(itemId) },
        { divider: true },
        { icon: '🗑️', label: 'حذف من السلة', action: () => removeFromCartWithUndo(itemId), danger: true }
      ]);
    }
  });

  // إظهار رسالة ترحيبية للمستخدم الجديد
  const isFirstTime = !localStorage.getItem('elos-pos-welcomed');
  if (isFirstTime) {
    setTimeout(() => {
      showToast('👋 مرحباً! اضغط Ctrl+/ لعرض اختصارات لوحة المفاتيح', 'info', 5000);
      localStorage.setItem('elos-pos-welcomed', '1');
    }, 2000);
  }

  Logger.log('✅ UX Enhancements initialized');
}

// دالة حذف مع دعم Undo
function removeFromCartWithUndo(itemId) {
  const index = cart.findIndex(c => c.id == itemId || c.id === Number(itemId));
  if (index === -1) return;

  const item = cart[index];
  UndoManager.push('remove-from-cart', item, `حذف ${item.label || item.name}`);

  cart.splice(index, 1);
  renderCart();
  showToast(`🗑️ تم الحذف (Ctrl+Z للتراجع)`, 'success', 3000);
}

// تهيئة عند تحميل الصفحة
document.addEventListener('DOMContentLoaded', () => {
  initUXEnhancements();
  // تحديث بطاقة المستخدم بعد تحميل الصفحة
  setTimeout(() => {
    updateUserCard();
  }, 100);
});

// ═══════════════════════════════════════════════════════════════
// 📦 CENTRALIZED STATE MANAGEMENT - إدارة الحالة المركزية
// ═══════════════════════════════════════════════════════════════
const AppState = {
  // بيانات العملاء
  clients: {
    list: [],
    selectedId: null
  },

  // بيانات المخزون
  inventory: {
    devices: [],      // أجهزة
    accessories: [],  // إكسسوارات
    currentStore: 'devices' // 'devices' or 'accessories'
  },

  // حالة التطبيق
  ui: {
    isLoading: false,
    currentPage: 'pos'
  }
};

// Backward compatibility - للتوافق مع الكود القديم
let clientsList = AppState.clients.list;
let selectedClientId = AppState.clients.selectedId;

// ═══════════════════════════════════════════════════════════════
// 🛒 البيع للمورد — الطرف إما عميل إما مورد، مش الاتنين
// ═══════════════════════════════════════════════════════════════
// المحل بيبيع للمورد زي ما بيشتري منه. الفرق الوحيد في المحاسبة:
// الجزء **الآجل** بيتخصم من اللي إحنا مدينين للمورد بدل ما يعمل دين
// جديد. الكاش بيدخل الدرج زي أي بيعة.
//
// 🔴 لازم واحد بس يتبعت للسيرفر — السيرفر بيرفض الاتنين مع بعض (400)،
//    لأن ده كان هيعمل دين على العميل **و** خصم من المورد لنفس الفلوس.
let posPartyType = 'client';

// ═══════════════════════════════════════════════════════════════
// 🔤 تطبيع عربي للبحث — نفس خريطة السيرفر بالظبط (`AR_FOLD` في db.js)
// ═══════════════════════════════════════════════════════════════
// 🔴 المقارنة بالنص الخام بتفشل بين «أحمد» و«احمد» — نفس الاسم بشكلين.
//    والكاشير مش هيعرف السبب: هيفتكر إن الطرف مش متسجّل ويعمله تاني.
//    (بحث «شارع» بينجح لأن مافيهوش حرف بشكلين — وده اللي بيخلّي العيب
//     يبان عشوائي.)
const POS_AR_FOLD = [
  ['\u0623', '\u0627'], ['\u0625', '\u0627'], ['\u0622', '\u0627'], ['\u0671', '\u0627'],
  ['\u0629', '\u0647'], ['\u0649', '\u064A'], ['\u0624', '\u0648'], ['\u0626', '\u064A'],
  ['\u0640', ''],
  ['\u064B', ''], ['\u064C', ''], ['\u064D', ''],
  ['\u064E', ''], ['\u064F', ''], ['\u0650', ''],
  ['\u0651', ''], ['\u0652', ''], ['\u0670', ''],
];
function posArNorm(v) {
  let out = String(v == null ? '' : v).toLowerCase();
  for (const [from, to] of POS_AR_FOLD) out = out.split(from).join(to);
  return out;
}
window.posArNorm = posArNorm;

// ═══════════════════════════════════════════════════════════════
// 📍 تثبيت القايمة المنسدلة بره الحاوية اللي بتقصّها
// ═══════════════════════════════════════════════════════════════
// 🔴 `.unified-payment-section` عندها `overflow-y: auto` — وأي عنصر
//    `position: absolute` جوّاها **بيتقصّ عند حدودها**. فالقايمة كانت
//    بتبان ناقصة كل ما الخانة تكون قريبة من تحت.
//    الحل: `position: fixed` بإحداثيات محسوبة من الخانة نفسها — كده
//    بتطلع فوق أي حاوية.
function posPinDropdown(box, input) {
  if (!box || !input) return;
  // 🔴 `position: fixed` بيبقى بالنسبة لأقرب جد عليه `transform` — ومودال
  //    البيع فيه أنيميشن بـtransform. فبننقل القايمة لـ`body` أول مرة:
  //    كده هي بره الحاوية اللي بتقصّ **وبره** أي جد متحوّل.
  if (box.parentElement !== document.body) document.body.appendChild(box);
  // 🔴 وبما إنها بقت **أخت** المودال مش جوّاه، الـz-index بتاعها (1000 من
  //    الـCSS) بقى بيتقارن بـz-index المودال (2000) — فكانت بتترسم **وراه**
  //    وتختفي خالص. جوّه المودال كانت متكدّسة معاه فالرقم مكانش فارق.
  //    9000: فوق مودال البيع وتحت مودال صلاحية الأدمن (10000).
  box.style.zIndex = '9000';
  const r = input.getBoundingClientRect();
  const below = window.innerHeight - r.bottom;
  const above = r.top;
  const wanted = Math.min(260, box.scrollHeight || 260);
  box.style.position = 'fixed';
  box.style.left = r.left + 'px';
  box.style.right = 'auto';
  box.style.width = r.width + 'px';
  // لو المساحة تحت مش كفاية والمساحة فوق أكبر → افتحها لفوق
  if (below < wanted + 8 && above > below) {
    box.style.maxHeight = Math.max(120, above - 12) + 'px';
    box.style.top = Math.max(8, r.top - Math.min(wanted, above - 12)) + 'px';
  } else {
    box.style.maxHeight = Math.max(120, below - 12) + 'px';
    box.style.top = r.bottom + 'px';
  }
}
window.posPinDropdown = posPinDropdown;

let selectedSupplierId = null;
let selectedSupplierName = '';

function setPosPartyType(type) {
  posPartyType = (type === 'supplier') ? 'supplier' : 'client';
  const isSup = posPartyType === 'supplier';

  const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
  show('posSupplierWrapper', isSup);
  document.querySelectorAll('.client-search-wrapper').forEach(el => { el.style.display = isSup ? 'none' : ''; });
  show('clientInputsSection', !isSup);
  show('saveNewClientOption', false);
  // ⭐ الولاء للعملاء بس — السيرفر بيتخطاه لما مافيش `client_id`،
  //    والواجهة لازم تخفيه عشان ماتوعدش بحاجة مش هتحصل.
  show('loyaltyRedeemBlock', !isSup);
  show('checkoutClientBalance', false);

  const title = document.getElementById('posPartyTitle');
  if (title) title.textContent = isSup ? 'المورد' : 'العميل';

  const optC = document.getElementById('posPartyOptClient');
  const optS = document.getElementById('posPartyOptSupplier');
  if (optC) optC.classList.toggle('is-active', !isSup);
  if (optS) optS.classList.toggle('is-active', isSup);

  // 🔴 تفريغ الطرف التاني — لو سابناه، المستخدم يختار عميل وبعدين يحوّل
  //    لمورد ويفضل `selectedClientId` متعلّق، فالسيرفر يرفض الفاتورة.
  if (isSup) {
    selectedClientId = null;
    const sel = document.getElementById('checkoutClientSelect');
    if (sel) sel.value = '';
    const csi = document.getElementById('clientSearchInput');
    if (csi) csi.value = '';
    const nm = document.getElementById('checkoutName'); if (nm) nm.value = '';
    const ph = document.getElementById('checkoutPhone'); if (ph) ph.value = '';
  } else {
    clearPosSupplier();
  }
  // اللافتة تقول الطرف الصح — «المتبقي على العميل» وإحنا مختارين مورد
  // بتخلّي الكاشير يشك إنه مختار غلط.
  const remLbl = document.getElementById('checkoutRemainingLabel');
  if (remLbl) remLbl.textContent = isSup ? 'المتبقي على المورد' : 'المتبقي على العميل';
  // 🔴 حالة زرار «تأكيد البيع» بتتحسب في `updateCheckoutRemaining` —
  //    من غير النداء ده الزرار بيفضل مقفول لحد ما المستخدم يلمس أي حاجة
  //    تانية، وهو مختار مورد فعلاً.
  try { if (typeof updateCheckoutTotals === 'function') updateCheckoutTotals(); } catch (_) {}
  try { if (typeof updateCheckoutRemaining === 'function') updateCheckoutRemaining(); } catch (_) {}
}

const POS_SUPPLIER_HINT_DEFAULT =
  'الآجل في الفاتورة دي بيتقيّد على حساب المورد: بيقلّل اللي إنت مدين له، ولو مافيش بيبقى رصيد لك عنده.';

function clearPosSupplier() {
  selectedSupplierId = null;
  selectedSupplierName = '';
  const hint = document.getElementById('posSupplierHint');
  if (hint) hint.textContent = POS_SUPPLIER_HINT_DEFAULT;
  const i = document.getElementById('supplierSearchInput'); if (i) i.value = '';
  const b = document.getElementById('checkoutSupplierBalance'); if (b) b.style.display = 'none';
  const sg = document.getElementById('checkoutSupplierSuggestions'); if (sg) sg.style.display = 'none';
}

// 🔑 الجملة بتتغيّر حسب رصيد المورد — الكاشير يعرف **قبل** ما يبيع
//    الفلوس دي هتروح فين بالظبط، بدل جملة عامة بتوصف حالة واحدة.
function posSupplierHintFor(balance) {
  const b = Number(balance || 0);
  if (b > 0) {
    return 'الآجل هيتخصم من الـ' + fmt(b) + ' اللي إنت مدين له — واللي يزيد يبقى رصيد لك عنده.';
  }
  if (b < 0) {
    return 'عندك رصيد ' + fmt(-b) + ' عنده — والآجل هيزوّده. تقدر تشتري بيه منه بعدين.';
  }
  return 'الحساب متوازن — الآجل هيتسجّل رصيد لك عنده تقدر تشتري بيه منه.';
}

function applyPosSupplier(sup) {
  selectedSupplierId = Number(sup.id);
  selectedSupplierName = sup.name || '';
  const i = document.getElementById('supplierSearchInput');
  if (i) i.value = selectedSupplierName + (sup.phone ? ' (' + sup.phone + ')' : '');
  const sg = document.getElementById('checkoutSupplierSuggestions');
  if (sg) sg.style.display = 'none';

  // الرصيد الموجب = إحنا مدينين له. السالب = هو مدين لنا.
  const bal = Number(sup.balance || 0);
  const box = document.getElementById('checkoutSupplierBalance');
  const lbl = document.getElementById('checkoutSupplierBalanceLabel');
  const val = document.getElementById('checkoutSupplierBalanceValue');
  if (box && val) {
    box.style.display = '';
    if (lbl) lbl.textContent = bal >= 0 ? '🚚 مستحق للمورد' : '🚚 له عندك (رصيد لك)';
    // 🔴 `fmt` مش `fmtMoney`: `shared.js` **مش متحمّل في نقطة البيع**، فـ
    //    `window.fmtMoney` مش موجودة هنا خالص. النداء عليها كان بيرمي
    //    TypeError جوّه الـtry فيطلع «تعذّر البحث» — والراوت سليم تماماً.
    val.textContent = fmt(Math.abs(bal));
  }
  const hint = document.getElementById('posSupplierHint');
  if (hint) hint.textContent = posSupplierHintFor(bal);
  // اختيار المورد بيفتح زرار التأكيد فوراً (هو الطرف المتتبّع)
  try { if (typeof updateCheckoutRemaining === 'function') updateCheckoutRemaining(); } catch (_) {}
}

async function searchPosSuppliers(term) {
  const box = document.getElementById('checkoutSupplierSuggestions');
  if (!box) return;
  const q = (term || '').trim();
  if (q.length < 1) { box.style.display = 'none'; return; }
  try {
    const res = await fetch('elos-db://suppliers?q=' + encodeURIComponent(q) + '&limit=20');
    const data = await res.json();
    const list = Array.isArray(data) ? data : (data.suppliers || data.data || []);
    if (!list.length) {
      box.innerHTML = '<div class="client-suggestion-item" style="opacity:.6">مفيش مورد بالاسم ده</div>';
      box.style.display = '';
      posPinDropdown(box, document.getElementById('supplierSearchInput'));
      return;
    }
    box.innerHTML = list.slice(0, 20).map(sup => {
      const bal = Number(sup.balance || 0);
      const tag = bal > 0 ? 'مستحق له ' + fmt(bal)
                : bal < 0 ? 'لك عنده ' + fmt(-bal)
                : 'متوازن';
      return '<div class="client-suggestion-item" data-sup=\'' + JSON.stringify(sup).replace(/'/g, '&#39;') + '\'>'
        + '<strong>' + escapeHtml(sup.name || '') + '</strong>'
        + (sup.phone ? ' <span style="opacity:.7">(' + escapeHtml(sup.phone) + ')</span>' : '')
        + ' <span style="float:left;opacity:.7;font-size:11px">' + tag + '</span>'
        + '</div>';
    }).join('');
    box.style.display = '';
    posPinDropdown(box, document.getElementById('supplierSearchInput'));
    box.querySelectorAll('.client-suggestion-item[data-sup]').forEach(el => {
      el.addEventListener('click', () => {
        try { applyPosSupplier(JSON.parse(el.getAttribute('data-sup'))); } catch (_) {}
      });
    });
  } catch (e) {
    // 🔴 مانخفيش القايمة في السكوت — الاختفاء الصامت مايفرقش عند المستخدم
    //    عن «مفيش نتايج»، وهو فرق كبير: واحد يعني دوّر وملقاش، والتاني
    //    يعني البحث نفسه بايظ.
    Logger.warn('[POS-SUPPLIER] search failed:', e);
    box.innerHTML = '<div class="client-suggestion-item" style="opacity:.75">تعذّر البحث عن الموردين — جرّب تاني</div>';
    box.style.display = '';
    posPinDropdown(box, document.getElementById('supplierSearchInput'));
  }
}

// 🔴 مربوطة من `oninput` في الـHTML مباشرة — مش من مستمع بيتسجّل وقت
//    التحميل. ده الفرق اللي خلّى المبدّل يشتغل والبحث لأ.
let _posSupplierTimer = null;
function onPosSupplierInput(value) {
  // الكتابة بإيد المستخدم بتلغي الاختيار — عشان مايفضلش مورد قديم متعلّق
  // والخانة مكتوب فيها حاجة تانية.
  selectedSupplierId = null;
  clearTimeout(_posSupplierTimer);
  _posSupplierTimer = setTimeout(() => searchPosSuppliers(value), 180);
}
window.onPosSupplierInput = onPosSupplierInput;

window.setPosPartyType = setPosPartyType;
window.searchPosSuppliers = searchPosSuppliers;

// 📍 مستمعين على مستوى الموديول — **مش** جوّه `DOMContentLoaded`.
//    الحدث ده بيكون فات في نقطة البيع (iframe دائم)، فأي ربط جوّاه بيموت.
//    و`document` موجود من أول سطر، فالتسجيل عليه آمن دلوقتي حالاً.
document.addEventListener('click', (e) => {
  const t = e.target;
  if (!t || !t.closest) return;
  if (!t.closest('#supplierSearchInput') && !t.closest('#checkoutSupplierSuggestions')) {
    const b = document.getElementById('checkoutSupplierSuggestions');
    if (b) b.style.display = 'none';
  }
}, true);

// التمرير مابيطلعش لفوق (مابيعملش bubble)، فبنسمعه في مرحلة الالتقاط
// عشان نلحق تمرير أي حاوية جوّه المودال.
document.addEventListener('scroll', () => {
  ['checkoutSupplierSuggestions', 'checkoutClientSuggestions'].forEach(id => {
    const b = document.getElementById(id);
    if (b && b.style.display !== 'none') b.style.display = 'none';
  });
}, true);

let currentStore = AppState.inventory.currentStore;
let accessoriesPool = AppState.inventory.accessories;
let devicesPool = AppState.inventory.devices;
let repairPartsPool = []; // قطع الغيار

// ═══════════════════════════════════════════════════════════════
// 🏷️ وضع التسعير: قطاعي (retail) / جملة (wholesale)
//    توجل عام لنقطة البيع — يحدد أي سعر يُسحب عند إضافة المنتج للعربة.
//    يُحفظ في localStorage فيفضل ثابت بعد إعادة التحميل.
// ═══════════════════════════════════════════════════════════════
// 🏪 المحل اللي بيبيع قطاعي بس (إجابة معالج الإعداد أو الإعدادات) مالوش
//    لازمة بالتوجل ده في وشّه كل يوم. الغياب = ظاهر، عشان العملاء القدام
//    اللي مالهمش الإعداد ده مايفقدوش الميزة.
function posWholesaleEnabled() {
  try {
    const v = JSON.parse(localStorage.getItem('appSettings') || '{}').wholesaleEnabled;
    return !(v === false || v === 'false');
  } catch (_) { return true; }
}

let posPriceMode = (() => {
  try {
    if (!posWholesaleEnabled()) return 'retail';
    return localStorage.getItem('posPriceMode') === 'wholesale' ? 'wholesale' : 'retail';
  } catch (_) { return 'retail'; }
})();

// بيطبّق إعداد «التسعير في نقطة البيع» على الواجهة فورًا (إظهار/إخفاء
// توجل القطاعي-جملة، وإرجاع الوضع للقطاعي لو الجملة اتقفلت).
// 🔴 كان بيتقرا **مرة واحدة عند التحميل** بس، ونقطة البيع بتفضل حيّة في
//    إطار طول تشغيل البرنامج (keepAlive) — فتغيير الإعداد من صفحة
//    الإعدادات ماكانش بيبان غير بعد قفل البرنامج وفتحه. نفس علة
//    المحفظة الجديدة وتوجل تجميع الأجهزة.
function applyWholesaleSetting({ rerender = true } = {}) {
  const enabled = posWholesaleEnabled();

  const btn = document.getElementById('priceModeToggle');
  if (btn) btn.style.display = enabled ? '' : 'none';

  // الجملة اتقفلت والوضع الحالي جملة؟ لازم يرجع قطاعي وتتسعّر السلة تاني —
  // وإلا نفضل بايعين بسعر جملة والإعداد بيقول قطاعي بس
  if (!enabled && posPriceMode === 'wholesale') {
    setPriceMode('retail');
    return;
  }

  updatePriceModeUI();
  if (rerender) refreshCurrentGrid();
}

// عند التحميل الأولي: نظبّط الواجهة بس من غير إعادة رسم — الـpool لسه
// فاضي وأول بحث هو اللي هيملا الجريد
document.addEventListener('DOMContentLoaded', () => applyWholesaleSetting({ rerender: false }));

// السعر الفعّال لوحدة المنتج حسب الوضع الحالي.
// لو وضع الجملة وسعر الجملة > 0 يرجّعه، وإلا يرجع للسعر القطاعي (fallback).
function posUnitPrice(p, type) {
  const retail = type === 'device'
    ? Number(p.expected_price || 0)
    : Number(p.sell_price || p.sale_price || 0);
  if (posPriceMode === 'wholesale') {
    const w = Number(p.wholesale_price || 0);
    if (w > 0) return w;
  }
  return retail;
}

// ═══════════════════════════════════════════════════════════════
// 📦 تجميع الأجهزة المتشابهة في كارت واحد (اختياري من الإعدادات)
//    الأجهزة أصلاً صف لكل IMEI في الداتا بيز — ده تجميع **عرض** بحت:
//    السلة والفاتورة والتكلفة والربح كلهم بيفضلوا على الوحدة نفسها
//    بالظبط زي الأول، مفيش أي لمس للداتا.
// ═══════════════════════════════════════════════════════════════
function posGroupDevicesEnabled() {
  try {
    const v = JSON.parse(localStorage.getItem('appSettings') || '{}').posGroupDevices;
    return v === true || v === 'true';
  } catch (_) { return false; }
}

// المواصفات اللي بتحدد «نفس المنتج».
// 🔑 المفتاح = **الاسم اللي بيتعرض على الكارت** · الفرع، وبس
//    (قرار صريح من صاحب النظام: الشركة والموديل بس).
//
//    🔴 ليه الاسم المعروض مش `model` الخام: نفس الجهاز بيتكتب بأكتر من
//    صيغة في الداتا الحقيقية — `type='iPhone', model='11 Pro'` و
//    `type='iPhone', model='iPhone 11 Pro'` الاتنين بيبانوا على الشاشة
//    «iPhone 11 Pro» لأن posDeviceTitle بيكمّل اسم الشركة الناقص، لكن
//    القيمة المخزّنة مختلفة. المفتاح الخام كان بيشوفهم موديلين وصاحب
//    المحل شايف كارتين بنفس الاسم بالحرف — ده اللي كسر الفيتشر في
//    التجربة الحية. التجميع بالاسم المعروض بيخلي «اللي شكله واحد
//    يتجمّع مع بعضه»، وبيبلع كمان اختلاف `type` (Apple / iPhone).
//
//    وكل باقي المواصفات — اللون والرام والمساحة والحالة والبطارية
//    والكرتونة والسعر — برّه المفتاح، لأن أي واحدة فيهم كانت بتفصل
//    كروت صاحب المحل شايفها موديل واحد (خصوصاً الرام والمساحة اللي
//    بتتكتب على جهاز وتتساب فاضية على التاني).
//    ⚠️ نتيجة مباشرة: المجموعة ممكن تخلط مساحات وحالات مختلفة، فالكارت
//    **ممنوع** يعرض مواصفة قطعة واحدة كإنها مواصفة الكل — كل شريحة
//    بتتحسب على كل الوحدات (شوف createDeviceGroupCard)، والسعر مدى.
//    الفرع بس هو اللي فاضل في المفتاح عشان مخزون فرع تاني (للعرض بس)
//    مايتخلطش بمخزون فرعك في كارت واحد.
function deviceGroupKey(d) {
  // 🔢 وضع الكمية: الصنف (الشركة+الموديل+المساحة+الرام+الحالة) من السيرفر
  if (posQtyModeEnabled()) {
    const k = d.sku_key || [d.type, d.model, d.storage, d.ram, d.condition].map(x => String(x || '').trim().toLowerCase()).join('|');
    return ['sku:' + k, d.branch_id == null ? '' : String(d.branch_id)].join('|');
  }
  const title = posDeviceTitle(d, posDeviceBrand(d));
  // مسافات متكررة بتتلم في مسافة واحدة عشان «iPhone  11 Pro» مايبقاش موديل تالت
  const norm = String(title || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return [norm, d.branch_id == null ? '' : String(d.branch_id)].join('|');
}

// الوحدات المتاحة حالياً من مجموعة — بتتقرا من الـpool كل مرة عشان
// اللي دخل السلة أو اتباع يختفي فوراً من المودال
function deviceGroupUnits(key) {
  return pool.filter(d => deviceGroupKey(d) === key);
}

// بيحوّل قائمة الأجهزة لعناصر عرض:
//   { single: true, device }  أو  { single: false, key, units }
// مجموعة بقطعة واحدة بترجع كارت عادي — من غير كده المحل اللي بضاعته
// فردية بياخد كليك زيادة على كل بيعة من غير أي فايدة.
function buildCardEntries(list) {
  if (!posGroupDevicesEnabled() && !posQtyModeEnabled()) return list.map(d => ({ single: true, device: d }));
  const groups = new Map();   // Map بتحافظ على ترتيب أول ظهور
  list.forEach(d => {
    const k = deviceGroupKey(d);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(d);
  });
  const entries = [];
  groups.forEach((units, key) => {
    if (units.length === 1) entries.push({ single: true, device: units[0] });
    else entries.push({ single: false, key, units });
  });
  return entries;
}

function entryUnitCount(entry) { return entry.single ? 1 : entry.units.length; }

// ملخص أسعار المجموعة حسب وضع التسعير الشغال (قطاعي/جملة).
// 🔴 ده أهم جزء في الفيتشر: لو الكارت عرض رقم واحد والقطع أسعارها
//    مختلفة، الكاشير هيقول للزبون رقم غلط. فبنحسب المدى الحقيقي.
function deviceGroupPriceInfo(units) {
  const prices = units.map(u => posUnitPrice(u, 'device')).filter(v => v > 0);
  const withWholesale = units.filter(u => Number(u.wholesale_price) > 0).length;
  return {
    pricedCount: prices.length,
    unpricedCount: units.length - prices.length,
    min: prices.length ? Math.min(...prices) : 0,
    max: prices.length ? Math.max(...prices) : 0,
    allWholesale: withWholesale === units.length,
    anyWholesale: withWholesale > 0
  };
}

// اسم الشركة من الـtype أو من الموديل (كان مكرر في createDeviceCard و addToCart)
const POS_CARD_BRANDS = ['Apple', 'Samsung', 'Oppo', 'Realme', 'Vivo', 'Xiaomi', 'Nokia', 'Huawei'];
function posDeviceBrand(device) {
  let brand = device.type || 'أخرى';
  if (!POS_CARD_BRANDS.includes(brand)) {
    for (const b of POS_CARD_BRANDS) {
      if (device.model && device.model.toLowerCase().includes(b.toLowerCase())) { brand = b; break; }
    }
  }
  return brand;
}

// العنوان بالماركة: كارت موديله "12" يبقى "Apple 12". المرادفات محسوبة —
// "iPhone 12" أو "Redmi 13C" مش بياخدوا بادئة لأن الموديل شامل كلمة الماركة
function posDeviceTitle(device, brand) {
  let title = device.model || 'جهاز';
  if (device.model && brand && brand !== 'أخرى') {
    const modelLower = device.model.toLowerCase();
    const keywords = POS_BRAND_KEYWORDS.get(brand.toLowerCase()) || [brand.toLowerCase()];
    if (!keywords.some(k => modelLower.includes(k))) title = `${brand} ${device.model}`;
  }
  return title;
}

// صيغة الجمع العربي — "قطعتين" مش "2 قطع"
function arPieces(n) {
  if (n === 1) return 'قطعة واحدة';
  if (n === 2) return 'قطعتين';
  if (n <= 10) return `${n} قطع`;
  return `${n} قطعة`;
}

// n===2 → المثنى، 3..10 → جمع القلة، 11+ → تمييز مفرد
function arCountLabel(n, dual, few, many) {
  if (n === 2) return dual;
  if (n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}

const POS_CONDITION_LABELS = { new: 'جديد', like_new: 'كالجديد', used: 'مستعمل', faulty: 'عاطل' };

const arColors    = (n) => arCountLabel(n, 'لونين', 'ألوان', 'لون');
const arStorages  = (n) => arCountLabel(n, 'مساحتين', 'مساحات', 'مساحة');

// ═══════════════════════════════════════════════════════════════
// 💳 PAYMENT WALLETS MANAGEMENT - إدارة المحافظ المتعددة
// ═══════════════════════════════════════════════════════════════
let paymentWallets = []; // قائمة المحافظ المتاحة

// تحميل المحافظ من الخادم
async function loadPaymentWallets() {
  try {
    const res = await fetch('elos-db://payment-wallets?active_only=true');
    if (!res.ok) throw new Error(await res.text());
    paymentWallets = await res.json();
    Logger.log('[POS] Payment wallets loaded:', paymentWallets.length);
    return paymentWallets;
  } catch (error) {
    Logger.error('[POS] Failed to load payment wallets:', error);
    return [];
  }
}

// ✅ تحديث قائمة المحافظ حسب نوع الشراء (لشراء من موزع في POS)
async function updatePOSPurchaseWalletsList() {
  const paymentMethod = document.getElementById('purchasePaymentMethod')?.value;
  const walletSelectGroup = document.getElementById('posPurchaseWalletSelectGroup');
  const walletSelect = document.getElementById('posPurchaseWalletSelect');
  
  if (!paymentMethod || !walletSelectGroup || !walletSelect) return;
  
  // تحديد نوع المحفظة
  let walletType = null;
  if (paymentMethod === 'transfer') {
    walletType = 'mobile_wallet';
  } else if (paymentMethod === 'bank') {
    walletType = 'bank';
  }
  
  // فقط للمحافظ الإلكترونية والحسابات البنكية
  if (!walletType) {
    walletSelectGroup.style.display = 'none';
    return;
  }
  
  // Load wallets if not already loaded
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // Filter wallets by type
  const filteredWallets = paymentWallets.filter(w => w.type === walletType);
  
  if (filteredWallets.length === 0) {
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    return;
  }
  
  // Show the select and populate options
  walletSelectGroup.style.display = 'block';
  walletSelect.innerHTML = filteredWallets.map(w => {
    const isDefault = w.is_default ? ' (افتراضي)' : '';
    const displayName = w.name + isDefault;
    return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
  }).join('');
}
window.updatePOSPurchaseWalletsList = updatePOSPurchaseWalletsList;

// ✅ تحديث قائمة المحافظ حسب نوع المرتجع (للمرتجع في POS)
async function updatePOSReturnWalletsList() {
  const walletTypeSelect = document.getElementById('returnWalletType');
  const walletSelectGroup = document.getElementById('posReturnWalletSelectGroup');
  const walletSelect = document.getElementById('posReturnWalletSelect');
  
  if (!walletTypeSelect || !walletSelectGroup || !walletSelect) return;
  
  const walletType = walletTypeSelect.value;

  // فقط للمحافظ الإلكترونية والحسابات البنكية
  if (walletType !== 'mobile_wallet' && walletType !== 'bank') {
    walletSelectGroup.style.display = 'none';
    // ✅ FIX: مسح القائمة عند الرجوع للكاش — القيمة القديمة (محفظة إلكترونية/بنك) كانت بتفضل
    // محفوظة وهي مخفية، وبتتلقط كـ walletId في المرتجع → عرض/خصم على محفظة غلط
    walletSelect.innerHTML = '';
    return;
  }
  
  // Load wallets if not already loaded
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // Filter wallets by type
  const filteredWallets = paymentWallets.filter(w => w.type === walletType);
  
  if (filteredWallets.length === 0) {
    walletSelectGroup.style.display = 'none';
    walletSelect.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    return;
  }
  
  // Show the select and populate options
  walletSelectGroup.style.display = 'block';
  walletSelect.innerHTML = filteredWallets.map(w => {
    const isDefault = w.is_default ? ' (افتراضي)' : '';
    const displayName = w.name + isDefault;
    return `<option value="${w.id}" ${w.is_default ? 'selected' : ''}>${displayName}</option>`;
  }).join('');
}
window.updatePOSReturnWalletsList = updatePOSReturnWalletsList;

// ═══════════════════════════════════════════════════════════════
// Drag & Drop لبطاقات المحافظ في درج الكاش
// ═══════════════════════════════════════════════════════════════

function getWalletCardOrder() {
  try {
    const saved = localStorage.getItem('walletCardOrder');
    return saved ? JSON.parse(saved) : null;
  } catch (e) {
    return null;
  }
}

function saveWalletCardOrder(orderArray) {
  try {
    localStorage.setItem('walletCardOrder', JSON.stringify(orderArray));
  } catch (e) {
    Logger.error('[WALLET-DND] Failed to save wallet order:', e);
  }
}

function sortWalletsByOrder(wallets, savedOrder) {
  if (!savedOrder || savedOrder.length === 0) return wallets;

  const orderMap = {};
  savedOrder.forEach((id, index) => { orderMap[id] = index; });

  // محافظ موجودة في الترتيب المحفوظ
  const sorted = [];
  const unsorted = [];

  wallets.forEach(w => {
    if (orderMap[w.id] !== undefined) {
      sorted.push(w);
    } else {
      unsorted.push(w); // محافظ جديدة → في الآخر
    }
  });

  sorted.sort((a, b) => orderMap[a.id] - orderMap[b.id]);
  return [...sorted, ...unsorted];
}

let _draggedWalletCard = null;

function initWalletDragDrop() {
  const container = document.getElementById('drawerWalletsSection') || document.querySelector('.drawer-wallets-section');
  if (!container) return;

  const cards = container.querySelectorAll('.drawer-wallet-card[draggable="true"]');

  cards.forEach(card => {
    card.addEventListener('dragstart', (e) => {
      _draggedWalletCard = card;
      card.classList.add('dragging');
      container.classList.add('drag-active');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.dataset.walletId);
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      container.classList.remove('drag-active');
      container.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
      _draggedWalletCard = null;
    });

    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (_draggedWalletCard && card !== _draggedWalletCard) {
        card.classList.add('drag-over');
      }
    });

    card.addEventListener('dragleave', () => {
      card.classList.remove('drag-over');
    });

    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-over');

      if (!_draggedWalletCard || card === _draggedWalletCard) return;

      // تحديد مكان الإدراج (قبل أو بعد البطاقة الهدف)
      const allCards = [...container.querySelectorAll('.drawer-wallet-card')];
      const draggedIndex = allCards.indexOf(_draggedWalletCard);
      const targetIndex = allCards.indexOf(card);

      if (draggedIndex < targetIndex) {
        card.after(_draggedWalletCard);
      } else {
        card.before(_draggedWalletCard);
      }

      // حفظ الترتيب الجديد
      const newOrder = [...container.querySelectorAll('.drawer-wallet-card')].map(c => Number(c.dataset.walletId));
      saveWalletCardOrder(newOrder);

      Logger.log('[WALLET-DND] New order saved:', newOrder);
    });
  });
}

// ═══════════════════════════════════════════════════════════════

// تحديث عرض المحافظ في درج الكاش
async function updateDrawerWalletsDisplay(walletsMap, cashTotal, mobileTotal, bankTotal) {
  const walletsSection = document.getElementById('drawerWalletsSection') || document.querySelector('.drawer-wallets-section');
  if (!walletsSection) return;

  walletsMap = walletsMap || currentCashData?.walletsMap || {};

  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }

  // أيقونات وألوان المحافظ
  const walletIcons = {
    cash: '💵',
    mobile_wallet: '📱',
    bank: '🏦'
  };

  const walletColors = {
    cash: '#10b981',
    mobile_wallet: '#8b5cf6',
    bank: '#3b82f6'
  };

  // ✅ ترتيب المحافظ حسب الترتيب المحفوظ (drag & drop)
  const activeWallets = paymentWallets.filter(w => w.is_active !== 0);
  const savedOrder = getWalletCardOrder();
  const sortedWallets = sortWalletsByOrder(activeWallets, savedOrder);

  // إنشاء HTML: الكاش منفرد، والمحافظ الإلكترونية والبنوك مجموعتان
  let walletsHTML = '';

  const renderIndividual = (wallet) => {
    const type = wallet.type;
    const balance = walletsMap[wallet.id]?.balance || 0;
    const icon = walletIcons[type];
    const color = walletColors[type];
    const cardClass = type === 'mobile_wallet' ? 'mobile' : type;

    return `
      <div class="drawer-wallet-card ${cardClass}${Number(balance) === 0 ? ' is-empty' : ''}" draggable="true" data-wallet-id="${wallet.id}" data-wallet-type="${type}" style="border-left: 4px solid ${color};">
        <div class="wallet-card-header">
          <span class="wallet-drag-handle" title="اسحب لإعادة الترتيب">⠿</span>
          <div class="wallet-card-icon">${icon}</div>
          <div class="wallet-card-title">${escapeHtml(wallet.name)}${wallet.is_default ? ' <span style="font-size: 10px; color: var(--success);">(افتراضي)</span>' : ''}</div>
        </div>
        <div class="wallet-card-balance">
          <span class="wallet-amount" data-wallet-balance="${wallet.id}">${fmt(balance)}</span>
          <span class="wallet-currency">ج.م</span>
        </div>
        <div class="wallet-card-stats">
          <span class="wallet-stat"><span class="stat-icon">📥</span> <span data-wallet-in="${wallet.id}">0</span></span>
          <span class="wallet-stat"><span class="stat-icon">📤</span> <span data-wallet-out="${wallet.id}">0</span></span>
        </div>
        <div class="wallet-card-actions">
          <button class="wallet-action-btn deposit" onclick="openWalletDepositModalById(${wallet.id})" title="إيداع">
            <span>📥</span> إيداع
          </button>
          <button class="wallet-action-btn withdraw" onclick="openWalletWithdrawModalById(${wallet.id})" title="سحب">
            <span>📤</span> سحب
          </button>
          <button class="wallet-action-btn transfer" onclick="openWalletTransferModal(${wallet.id})" title="تحويل">
            <span>🔄</span> تحويل
          </button>
          <button class="wallet-action-btn history" onclick="openWalletHistoryModal(${wallet.id}, '${escapeHtml(wallet.name)}')" title="سجل المعاملات">
            <span>📋</span> السجل
          </button>
        </div>
      </div>
    `;
  };

  sortedWallets.filter(wallet => wallet.type === 'cash').forEach(wallet => { walletsHTML += renderIndividual(wallet); });
  ['mobile_wallet', 'bank'].forEach(type => {
    const wallets = sortedWallets.filter(wallet => wallet.type === type);
    if (!wallets.length) return;
    const total = wallets.reduce((sum, wallet) => sum + Number(walletsMap[wallet.id]?.balance || 0), 0);
    const icon = walletIcons[type];
    const color = walletColors[type];
    const cardClass = type === 'mobile_wallet' ? 'mobile' : 'bank';
    const title = type === 'mobile_wallet' ? 'المحافظ الإلكترونية' : 'الحسابات البنكية';
    walletsHTML += `
      <div class="drawer-wallet-card ${cardClass}${Number(total) === 0 ? ' is-empty' : ''}" data-wallet-type="${type}" role="button" tabindex="0"
           onclick="openDrawerWalletGroup('${type}')"
           onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openDrawerWalletGroup('${type}')}" style="border-left:4px solid ${color};cursor:pointer;">
        <div class="wallet-card-header">
          <div class="wallet-card-icon">${icon}</div>
          <div class="wallet-card-title">${title}<div style="font-size:10px;color:var(--text-muted);margin-top:3px;">${wallets.length} ${type === 'bank' ? 'حساب' : 'محفظة'} — اضغط للتفاصيل</div></div>
        </div>
        <div class="wallet-card-balance"><span class="wallet-amount">${fmt(total)}</span><span class="wallet-currency">ج.م</span></div>
        <div class="wallet-card-actions"><button class="wallet-action-btn history" onclick="event.stopPropagation();openDrawerWalletGroup('${type}')"><span>📋</span> عرض الكل</button></div>
      </div>`;
  });

  // تحديث HTML
  walletsSection.innerHTML = walletsHTML || walletsSection.innerHTML;

  // ✅ تفعيل Drag & Drop
  initWalletDragDrop();
}

function closeDrawerWalletGroup() {
  const modal = document.getElementById('drawerWalletGroupModal');
  if (modal) modal.remove();
}

function openDrawerWalletHistoryById(walletId) {
  const wallet = paymentWallets.find(item => Number(item.id) === Number(walletId));
  if (!wallet) return;
  closeDrawerWalletGroup();
  openWalletHistoryModal(wallet.id, wallet.name);
}

function openDrawerWalletGroup(type) {
  closeDrawerWalletGroup();
  const wallets = paymentWallets.filter(wallet => wallet.is_active !== 0 && wallet.type === type);
  const walletsMap = currentCashData?.walletsMap || {};
  const title = type === 'bank' ? 'الحسابات البنكية' : 'المحافظ الإلكترونية';
  const icon = type === 'bank' ? '🏦' : '📱';
  const total = wallets.reduce((sum, wallet) => sum + Number(walletsMap[wallet.id]?.balance || 0), 0);
  const modal = document.createElement('div');
  modal.id = 'drawerWalletGroupModal';
  modal.style.cssText = 'position:fixed;inset:0;z-index:30000;background:rgba(0,0,0,.62);display:flex;align-items:center;justify-content:center;padding:18px;';
  modal.onclick = (event) => { if (event.target === modal) closeDrawerWalletGroup(); };
  modal.innerHTML = `
    <div style="width:min(780px,96vw);max-height:86vh;overflow:hidden;display:flex;flex-direction:column;background:var(--bg-secondary);border:1px solid var(--line);border-radius:16px;box-shadow:0 18px 60px rgba(0,0,0,.4);">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:16px 18px;border-bottom:1px solid var(--line);">
        <div><div style="font-size:18px;font-weight:800;">${icon} ${title}</div><div style="font-size:12px;color:var(--text-muted);margin-top:4px;">${wallets.length} عناصر — الإجمالي ${fmt(total)} ج.م</div></div>
        <button onclick="closeDrawerWalletGroup()" style="border:0;background:none;color:var(--text-muted);font-size:27px;cursor:pointer;">×</button>
      </div>
      <div style="padding:14px;overflow:auto;display:grid;gap:10px;">
        ${wallets.map(wallet => {
          const balance = Number(walletsMap[wallet.id]?.balance || 0);
          return `<div style="border:1px solid var(--line);background:var(--bg-tertiary);border-radius:12px;padding:13px 14px;display:grid;grid-template-columns:minmax(170px,1fr) auto;gap:12px;align-items:center;">
            <div><div style="font-weight:800;">${escapeHtml(wallet.name)}${wallet.is_default ? ' <small style="color:var(--success);">(افتراضي)</small>' : ''}</div><div style="font-size:20px;font-weight:900;margin-top:5px;">${fmt(balance)} <small style="font-size:12px;color:var(--text-muted);">ج.م</small></div></div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;justify-content:end;">
              <button class="wallet-action-btn deposit" onclick="closeDrawerWalletGroup();openWalletDepositModalById(${wallet.id})">📥 إيداع</button>
              <button class="wallet-action-btn withdraw" onclick="closeDrawerWalletGroup();openWalletWithdrawModalById(${wallet.id})">📤 سحب</button>
              <button class="wallet-action-btn transfer" onclick="closeDrawerWalletGroup();openWalletTransferModal(${wallet.id})">🔄 تحويل</button>
              <button class="wallet-action-btn history" onclick="openDrawerWalletHistoryById(${wallet.id})">📋 السجل</button>
            </div>
          </div>`;
        }).join('') || '<div style="padding:25px;text-align:center;color:var(--text-muted);">لا توجد عناصر</div>'}
      </div>
    </div>`;
  document.body.appendChild(modal);
}

window.openDrawerWalletGroup = openDrawerWalletGroup;
window.closeDrawerWalletGroup = closeDrawerWalletGroup;
window.openDrawerWalletHistoryById = openDrawerWalletHistoryById;

// ✅ تحديث ملخص المحافظ في التقفيل
async function updateClosingWalletsSummary(walletsMap, data) {
  const container = document.getElementById('closingWalletsContainer');
  if (!container) return;
  
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  if (!walletsMap || Object.keys(walletsMap).length === 0) {
    container.innerHTML = '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد محافظ</div>';
    return;
  }
  
  // أيقونات وألوان المحافظ
  const walletIcons = {
    cash: '💵',
    mobile_wallet: '📱',
    bank: '🏦'
  };
  
  const walletColors = {
    cash: '#10b981',
    mobile_wallet: '#8b5cf6',
    bank: '#3b82f6'
  };
  
  // تجميع المحافظ حسب النوع
  const walletsByType = {
    cash: [],
    mobile_wallet: [],
    bank: []
  };
  
  Object.values(walletsMap).forEach(w => {
    if (walletsByType[w.type]) {
      walletsByType[w.type].push(w);
    }
  });
  
  let walletsHTML = '';
  let grandTotal = 0;
  
  // عرض المحافظ حسب النوع
  ['cash', 'mobile_wallet', 'bank'].forEach(type => {
    const wallets = walletsByType[type];
    if (wallets.length === 0) return;
    
    wallets.forEach(wallet => {
      // ✅ استخدام الرصيد الفعلي من walletsMap (من cash_ledger)
      const actualBalance = walletsMap[wallet.id]?.balance || 0;
      
      // ✅ حساب المبيعات لهذه المحفظة المحددة (per wallet_id من API)
      let walletSales = walletsMap[wallet.id]?.sales || 0;
      // حساب الإيداعات والمسحوبات من حركات اليوم
      const deposits = data.walletDepositsById?.[wallet.id] || 0;
      const withdraws = data.walletWithdrawsById?.[wallet.id] || 0;
      
      // حساب المشتريات (حالياً per type - نعرضها للمحفظة الافتراضية فقط)
      let purchases = 0;
      if (wallet.is_default) {
        if (type === 'cash') {
          purchases = data.posPurchasesCash || 0;
        } else if (type === 'mobile_wallet') {
          purchases = data.posPurchasesMobile || 0;
        } else if (type === 'bank') {
          purchases = data.posPurchasesBank || 0;
        }
      }

      // حساب فائض السحب (حالياً per type - نعرضها للمحفظة الافتراضية فقط)
      let safeWithdrawsSurplus = 0;
      if (wallet.is_default) {
        if (type === 'cash') {
          safeWithdrawsSurplus = data.safeWithdrawsSurplusCash || 0;
        } else if (type === 'mobile_wallet') {
          safeWithdrawsSurplus = data.safeWithdrawsSurplusMobile || 0;
        } else if (type === 'bank') {
          safeWithdrawsSurplus = data.safeWithdrawsSurplusBank || 0;
        }
      }
      
      // ✅ استخدام الرصيد الفعلي بدلاً من حساب الصافي من حركات اليوم فقط
      // الرصيد الفعلي يشمل كل الحركات (منذ بداية النظام)، وليس فقط حركات اليوم
      const net = actualBalance;
      grandTotal += net;
      
      const icon = walletIcons[type];
      const color = walletColors[type];
      
      walletsHTML += `
        <div class="closing-wallet-row" data-wallet-type="${type}" style="border-right: 4px solid ${color};">
          <div class="wallet-row-header">
            <span class="wallet-row-icon">${icon}</span>
            <span class="wallet-row-name">${escapeHtml(wallet.name)}${wallet.is_default ? ' <span style="font-size: 10px; color: var(--success);">(افتراضي)</span>' : ''}</span>
          </div>
          <div class="wallet-row-details">
            <div class="wallet-detail">
              <span class="detail-label">مبيعات</span>
              <span class="detail-value positive">${fmt(walletSales)}</span>
            </div>
            ${deposits > 0 ? `
            <div class="wallet-detail">
              <span class="detail-label">إيداعات</span>
              <span class="detail-value positive">${fmt(deposits)}</span>
            </div>
            ` : ''}
            ${withdraws > 0 ? `
            <div class="wallet-detail">
              <span class="detail-label">مسحوبات</span>
              <span class="detail-value negative">${fmt(withdraws)}</span>
            </div>
            ` : ''}
            ${purchases > 0 ? `
            <div class="wallet-detail">
              <span class="detail-label">مشتريات</span>
              <span class="detail-value negative">${fmt(purchases)}</span>
            </div>
            ` : ''}
            <div class="wallet-detail net">
              <span class="detail-label">الصافي</span>
              <span class="detail-value ${net >= 0 ? 'positive' : 'negative'}">${fmt(net)}</span>
            </div>
          </div>
        </div>
      `;
    });
  });
  
  container.innerHTML = walletsHTML;
  
  // تحديث الإجمالي
  const closingGrandTotal = document.getElementById('closingGrandTotal');
  if (closingGrandTotal) {
    closingGrandTotal.textContent = fmt(grandTotal) + ' ج.م';
  }
}

// تحديث قائمة المحافظ في dropdown حسب نوع الدفع
async function updateWalletSelect(walletType, selectElementId) {
  const select = document.getElementById(selectElementId);
  if (!select) return;
  
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // فلترة المحافظ حسب النوع
  const filteredWallets = paymentWallets.filter(w => w.type === walletType);
  
  // تحديث options
  select.innerHTML = '';
  if (filteredWallets.length === 0) {
    select.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
    select.disabled = true;
  } else {
    select.disabled = false;
    filteredWallets.forEach(w => {
      const option = document.createElement('option');
      option.value = w.id;
      option.textContent = w.name + (w.is_default ? ' (افتراضي)' : '');
      if (w.is_default) option.selected = true;
      select.appendChild(option);
    });
  }
}

// Sync helpers
function syncClientState() {
  AppState.clients.list = clientsList;
  AppState.clients.selectedId = selectedClientId;
}

function syncInventoryState() {
  AppState.inventory.devices = devicesPool;
  AppState.inventory.accessories = accessoriesPool;
  AppState.inventory.currentStore = currentStore;
}

// ===== Error Messages Translation =====
const ERROR_TRANSLATIONS = {
  'network error': 'خطأ في الاتصال بالشبكة',
  'connection refused': 'تم رفض الاتصال بالخادم',
  'timeout': 'انتهت مهلة الاتصال',
  'not found': 'العنصر غير موجود',
  'unauthorized': 'غير مصرح لك بهذا الإجراء',
  'forbidden': 'هذا الإجراء محظور',
  'internal server error': 'خطأ داخلي في الخادم',
  'bad request': 'طلب غير صالح',
  'service unavailable': 'الخدمة غير متوفرة حالياً',
  'failed to fetch': 'فشل في الاتصال بالخادم',
  'database error': 'خطأ في قاعدة البيانات',
  'validation error': 'خطأ في البيانات المدخلة',
  'duplicate entry': 'هذا العنصر موجود مسبقاً',
  'insufficient stock': 'الكمية المطلوبة غير متوفرة',
  'insufficient balance': 'الرصيد غير كافي',
  'permission denied': 'ليس لديك صلاحية لهذا الإجراء',
  'session expired': 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً',
  'invalid credentials': 'بيانات الدخول غير صحيحة',
  'record not found': 'السجل غير موجود',
  'already exists': 'موجود مسبقاً',
  'cannot delete': 'لا يمكن الحذف',
  'operation failed': 'فشلت العملية'
};

function translateError(message) {
  if (!message) return 'حدث خطأ غير معروف';
  const lowerMsg = message.toLowerCase();
  for (const [eng, ar] of Object.entries(ERROR_TRANSLATIONS)) {
    if (lowerMsg.includes(eng)) return ar;
  }
  return message; // Return original if no translation found
}

// ═══════════════════════════════════════════════════════════════
// 🔊 SOUND TOGGLE FUNCTIONS
// ═══════════════════════════════════════════════════════════════
function toggleAppSound() {
  const isEnabled = SoundFX.toggle();
  updateSoundButtonState();
  if (isEnabled) SoundFX.play('click');
}

function updateSoundButtonState() {
  const soundOnIcon = document.getElementById('soundOnIcon');
  const soundOffIcon = document.getElementById('soundOffIcon');
  const soundBtn = document.getElementById('soundToggleBtn');

  if (!soundOnIcon || !soundOffIcon || !soundBtn) return;

  if (SoundFX.enabled) {
    soundOnIcon.style.display = 'block';
    soundOffIcon.style.display = 'none';
    soundBtn.style.background = '';
    soundBtn.title = 'كتم الصوت';
  } else {
    soundOnIcon.style.display = 'none';
    soundOffIcon.style.display = 'block';
    soundBtn.style.background = 'rgba(239, 68, 68, 0.2)';
    soundBtn.title = 'تشغيل الصوت';
  }
}

// Initialize sound button state when page loads
setTimeout(updateSoundButtonState, 100);

// تهيئة مؤشر وضع التسعير (قطاعي/جملة) عند تحميل الصفحة
setTimeout(() => { try { updatePriceModeUI(); } catch (_) {} }, 100);

// ═══════════════════════════════════════════════════════════════
// 🌙 DARK MODE TOGGLE
// ═══════════════════════════════════════════════════════════════
// Theme Toggle (Default is Dark, toggle to Light)
const ThemeToggle = {
  key: 'pos_light_mode',

  init() {
    // Check saved preference - default is dark (no class)
    const isLight = localStorage.getItem(this.key) === 'true';
    if (isLight) {
      this.enableLight(false);
    }
    this.updateButton();
  },

  toggle() {
    if (document.documentElement.classList.contains('light-mode')) {
      this.enableDark(true);
    } else {
      this.enableLight(true);
    }
    this.updateButton();
  },

  enableLight(save = true) {
    document.documentElement.classList.add('light-mode');
    if (save) localStorage.setItem(this.key, 'true');
    // Removed debug ingest call
  },

  enableDark(save = true) {
    document.documentElement.classList.remove('light-mode');
    if (save) localStorage.setItem(this.key, 'false');
  },

  isLight() {
    return document.documentElement.classList.contains('light-mode');
  },

  updateButton() {
    const btn = document.getElementById('darkModeBtn');
    const moonIcon = document.getElementById('moonIcon');
    const sunIcon = document.getElementById('sunIcon');

    if (!btn) return;

    const isLight = this.isLight();

    // Moon = switch to dark, Sun = switch to light
    if (moonIcon) moonIcon.style.display = isLight ? 'block' : 'none';
    if (sunIcon) sunIcon.style.display = isLight ? 'none' : 'block';
    btn.title = isLight ? 'الوضع المظلم' : 'الوضع الفاتح';
  }
};

// Alias for backwards compatibility
const DarkMode = ThemeToggle;

function toggleDarkMode() {
  DarkMode.toggle();
}

// Initialize dark mode
setTimeout(() => DarkMode.init(), 50);

// ═══════════════════════════════════════════════════════════════
// 🔄 CROSS-PAGE SYNC - مزامنة التحديثات بين الصفحات
// ═══════════════════════════════════════════════════════════════
// الاستماع لتغييرات من صفحات أخرى (مثل المرتجعات من صفحة المبيعات)
window.addEventListener('storage', (e) => {
  // ⚠️ stock_updated جاي من صفحات المخازن (إضافة/تعديل/تحويل/تلف).
  //    نقطة البيع هي الصفحة الوحيدة اللي بتفضل حيّة في iframe (keepAlive)،
  //    فكانت بتفضل عارضة الكميات القديمة بعد أي تعديل في المخزن لحد ما
  //    البرنامج يتقفل. باقي الصفحات بتتعاد تحميلها فمش محتاجة الإشعار.
  if (e.key === 'pos_data_updated' || e.key === 'stock_updated') {
    Logger.log('[POS] 🔄 Stock changed elsewhere — refreshing...');
    SmartCache.invalidate();
    // 🏷️ أزرار الشركات كانت بتتحمّل **مرة واحدة عند الإقلاع** وبس. ونقطة
    //    البيع هي الصفحة الوحيدة اللي بتفضل حيّة في iframe (keepAlive)، فأي
    //    شركة جديدة اتسجّلت من المخزن أو المشتريات ماكانتش بتظهر هنا غير بعد
    //    ما البرنامج يتقفل ويتفتح. الصفحتين بيبعتوا `stock_updated` أصلاً —
    //    كان ناقص إن المستمع يحدّث القايمة زي ما بيحدّث الكميات.
    (async () => {
      try {
        await loadPosCustomBrands();
        renderPosCustomBrandFilters();
      } catch (err) { Logger.warn('[POS-BRANDS] refresh failed:', err); }
    })();
    search();
    searchAccessories();
    // قطع الغيار كانت ناقصة من التحديث ده — لو المستخدم واقف على تابها
    // كان بيفضل شايف كميات قديمة حتى بعد ما الكاش يتصفّر
    if (typeof searchRepairParts === 'function') searchRepairParts();
  }
  // 💳 محفظة/بنك اتضاف أو اتعدّل من الإعدادات → نصفّر الكاش ونعيد التحميل.
  //    مهم جداً لصفحة POS تحديداً لأنها بتفضل حيّة في iframe طول تشغيل البرنامج
  //    (keepAlive) فكانت المحفظة الجديدة ما تظهرش غير بعد إعادة تشغيل البرنامج.
  if (e.key === 'wallets_updated') {
    Logger.log('[POS] 💳 Wallets changed elsewhere — reloading...');
    refreshPaymentWallets();
  }
  // ⚙️ الإعدادات اتغيّرت من صفحة الإعدادات. نقطة البيع بتفضل حيّة في iframe
  //    (keepAlive) فتوجل «تجميع الأجهزة المتشابهة» كان مش هيبان غير بعد
  //    إعادة تشغيل البرنامج — زي بالظبط مشكلة المحفظة الجديدة.
  if (e.key === 'appSettings') {
    Logger.log('[POS] ⚙️ Settings changed elsewhere — re-applying display settings...');
    if (typeof closeDeviceGroupPicker === 'function') closeDeviceGroupPicker();
    if (typeof applyWholesaleSetting === 'function') applyWholesaleSetting();
    if (currentStore === 'devices' && typeof renderCards === 'function') renderCards();
  }
});

// إعادة تحميل المحافظ وتحديث كل القوائم اللي معروضة دلوقتي
async function refreshPaymentWallets() {
  try {
    paymentWallets = [];
    await loadPaymentWallets();
    // كل عرض بيتحدث لوحده — لو عرض الدرج رمى (مفيش وردية مفتوحة مثلاً) قوائم
    // المحافظ اللي بعده كانت بتتخطى، فإشعار wallets_updated يوصل من غير مفعول
    try { if (typeof updateDrawerWalletsDisplay === 'function') await updateDrawerWalletsDisplay(); } catch (e) { Logger.warn('[POS] drawer wallets display skipped:', e?.message); }
    try { if (typeof updateClosingWalletsSummary === 'function') await updateClosingWalletsSummary(); } catch (e) { Logger.warn('[POS] closing wallets summary skipped:', e?.message); }
    // قوائم المحافظ المفتوحة في الشاشة (الدفع/الشراء/المرتجع)
    const walletSelectPairs = [
      ['paymentWalletType', 'walletSelect'],
      ['posPurchaseWalletType', 'posPurchaseWalletSelect'],
      ['returnWalletType', 'returnWalletSelect']
    ];
    for (const [typeId, selId] of walletSelectPairs) {
      const typeEl = document.getElementById(typeId);
      const selEl = document.getElementById(selId);
      if (typeEl && selEl && typeof updateWalletSelect === 'function') {
        try { await updateWalletSelect(typeEl.value, selId); } catch (_) {}
      }
    }
  } catch (e) { Logger.error('[POS] refreshPaymentWallets failed:', e); }
}
window.refreshPaymentWallets = refreshPaymentWallets;

// ═══════════════════════════════════════════════════════════════
// ⚠️ UNSAVED CART WARNING - تحذير عند الخروج مع وجود سلة
// ═══════════════════════════════════════════════════════════════
window.addEventListener('beforeunload', (e) => {
  if (typeof cart !== 'undefined' && cart.length > 0) {
    const message = 'يوجد منتجات في السلة! هل أنت متأكد من الخروج؟';
    e.preventDefault();
    e.returnValue = message;
    return message;
  }
});

// دالة لإخطار الصفحات الأخرى بالتحديثات
function notifyDataUpdate() {
  localStorage.setItem('pos_data_updated', Date.now().toString());
}

// ═══════════════════════════════════════════════════════════════
// 🚀 SMART CACHE SYSTEM - لتحسين الأداء
// ═══════════════════════════════════════════════════════════════
const SmartCache = {
  data: new Map(),
  timestamps: new Map(),
  maxSize: 100, // Maximum cache entries to prevent memory leaks

  set(key, value) {
    // Enforce max size - remove oldest entries if needed
    if (this.data.size >= this.maxSize) {
      const oldestKey = this._getOldestKey();
      if (oldestKey) {
        this.data.delete(oldestKey);
        this.timestamps.delete(oldestKey);
      }
    }

    this.data.set(key, value);
    this.timestamps.set(key, Date.now());
  },

  get(key) {
    const timestamp = this.timestamps.get(key);
    if (!timestamp) return null;

    // Check if cache is still valid
    if (Date.now() - timestamp > CACHE_DURATION) {
      this.data.delete(key);
      this.timestamps.delete(key);
      return null;
    }

    return this.data.get(key);
  },

  // Get the oldest cache key
  _getOldestKey() {
    let oldestKey = null;
    let oldestTime = Infinity;

    for (const [key, time] of this.timestamps) {
      if (time < oldestTime) {
        oldestTime = time;
        oldestKey = key;
      }
    }
    return oldestKey;
  },

  // Clean expired entries
  cleanup() {
    const now = Date.now();
    for (const [key, time] of this.timestamps) {
      if (now - time > CACHE_DURATION) {
        this.data.delete(key);
        this.timestamps.delete(key);
      }
    }
  },

  invalidate(key) {
    if (key) {
      this.data.delete(key);
      this.timestamps.delete(key);
    } else {
      // Clear all cache
      this.data.clear();
      this.timestamps.clear();
    }
  },

  // Get cache stats
  stats() {
    return {
      size: this.data.size,
      maxSize: this.maxSize,
      keys: Array.from(this.data.keys())
    };
  },

  // Check if cache needs refresh
  needsRefresh(key) {
    const timestamp = this.timestamps.get(key);
    if (!timestamp) return true;
    return Date.now() - timestamp > CACHE_DURATION;
  }
};

// ═══════════════════════════════════════════════════════════════
// 📜 LAZY LOADING SYSTEM - تحميل تدريجي للمنتجات
// ═══════════════════════════════════════════════════════════════
const LazyLoader = {
  currentPage: 0,
  isLoading: false,
  hasMore: true,
  allItems: [],
  displayedItems: [],

  init(items) {
    this.allItems = items;
    this.currentPage = 0;
    this.displayedItems = [];
    this.hasMore = items.length > LAZY_LOAD_BATCH;
  },

  loadMore() {
    if (this.isLoading || !this.hasMore) return [];

    this.isLoading = true;
    const start = this.currentPage * LAZY_LOAD_BATCH;
    const end = start + LAZY_LOAD_BATCH;
    const batch = this.allItems.slice(start, end);

    this.displayedItems = [...this.displayedItems, ...batch];
    this.currentPage++;
    this.hasMore = end < this.allItems.length;
    this.isLoading = false;

    Logger.log(`[LAZY] Loaded batch ${this.currentPage}: ${batch.length} items, hasMore: ${this.hasMore}`);
    return batch;
  },

  reset() {
    this.currentPage = 0;
    this.displayedItems = [];
    this.hasMore = this.allItems.length > 0;
  },

  getDisplayed() {
    return this.displayedItems;
  }
};

// ===== Helpers =====
// fmt() is now imported from utils.js (window.fmt)
const sum = (arr, k) => arr.reduce((n, x) => n + Number(k ? x[k] || 0 : x || 0), 0);

// ===== XSS Protection =====
// escapeHtml() is now imported from utils.js (window.escapeHtml)

// Safe HTML builder - escapes all dynamic content
function safeHtml(strings, ...values) {
  return strings.reduce((result, str, i) => {
    const value = values[i - 1];
    const escaped = escapeHtml(value);
    return result + escaped + str;
  });
}

// ===== Input Validation =====
const Validators = {
  // رقم الهاتف: مصري 01xxxxxxxxx أو دولي خليجي (+965/966/971/973/974/968) —
  // المنطق كله في ElosCountry.validatePhone (renderer/js/country.js)
  phone(value) {
    if (!value) return { valid: true, value: '' };
    const r = window.ElosCountry.validatePhone(value, window.ElosCountry.current());
    return {
      valid: r.valid,
      value: r.value,
      error: r.valid ? null : 'رقم الهاتف غير صحيح (01xxxxxxxxx أو رقم دولي مع كود الدولة مثل +965)'
    };
  },

  // IMEI: 15 digits
  imei(value) {
    if (!value) return { valid: true, value: '' };
    const cleaned = String(value).replace(/\D/g, '');
    const valid = cleaned.length === 15;
    return {
      valid,
      value: cleaned,
      error: valid ? null : 'رقم IMEI يجب أن يكون 15 رقم'
    };
  },

  // Price: positive number
  price(value) {
    const num = Number(value);
    const valid = !isNaN(num) && num >= 0;
    return {
      valid,
      value: valid ? num : 0,
      error: valid ? null : 'السعر يجب أن يكون رقم موجب'
    };
  },

  // Quantity: positive integer
  quantity(value) {
    const num = parseInt(value, 10);
    const valid = !isNaN(num) && num > 0 && Number.isInteger(num);
    return {
      valid,
      value: valid ? num : 1,
      error: valid ? null : 'الكمية يجب أن تكون رقم صحيح موجب'
    };
  },

  // Discount percentage: 0-50%
  discountPercent(value) {
    const num = Number(value);
    const valid = !isNaN(num) && num >= 0 && num <= MAX_DISCOUNT_PERCENT;
    return {
      valid,
      value: valid ? num : 0,
      error: valid ? null : `الخصم يجب أن يكون بين 0% و ${MAX_DISCOUNT_PERCENT}%`
    };
  },

  // Required text
  required(value, fieldName = 'هذا الحقل') {
    const valid = value && String(value).trim().length > 0;
    return {
      valid,
      value: String(value || '').trim(),
      error: valid ? null : `${fieldName} مطلوب`
    };
  }
};

// ===== Rate Limiting =====
const RateLimiter = {
  _lastCalls: new Map(),

  // Check if action is allowed (returns true if OK, false if too soon)
  check(action, minIntervalMs = 1000) {
    const now = Date.now();
    const lastCall = this._lastCalls.get(action) || 0;

    if (now - lastCall < minIntervalMs) {
      return false;
    }

    this._lastCalls.set(action, now);
    return true;
  },

  // Reset for an action
  reset(action) {
    this._lastCalls.delete(action);
  }
};

// ===== Fetch with Retry =====
async function fetchWithRetry(url, options = {}, retries = 3, delayMs = 1000) {
  let lastError;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const response = await fetch(url, options);
      if (response.ok) return response;

      // Don't retry client errors (4xx)
      if (response.status >= 400 && response.status < 500) {
        throw new Error(await response.text());
      }

      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;

      // Don't retry on last attempt
      if (attempt < retries - 1) {
        // Exponential backoff
        await new Promise(r => setTimeout(r, delayMs * Math.pow(2, attempt)));
      }
    }
  }

  throw lastError;
}

// ===== Debounce Function =====
function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

// ===== Throttle Function (for scroll/resize events) =====
function throttle(func, limit) {
  let inThrottle;
  return function(...args) {
    if (!inThrottle) {
      func.apply(this, args);
      inThrottle = true;
      setTimeout(() => inThrottle = false, limit);
    }
  };
}

// ═══════════════════════════════════════════════════════════════
// 🔊 SOUND EFFECTS SYSTEM - Optimized
// ═══════════════════════════════════════════════════════════════

const SoundFX = {
  enabled: localStorage.getItem('pos_sounds') !== 'off',
  audioContext: null,
  
  getContext() {
    if (!this.audioContext) {
      this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    return this.audioContext;
  },
  
  play(type) {
    if (!this.enabled) return;
    
    try {
      const ctx = this.getContext();
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      
      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      
      const sounds = {
        add: { freq: 800, duration: 0.08, type: 'sine' },
        remove: { freq: 400, duration: 0.12, type: 'triangle' },
        success: { freq: 1200, duration: 0.15, type: 'sine' },
        error: { freq: 200, duration: 0.25, type: 'square' },
        scan: { freq: 1000, duration: 0.04, type: 'sine' }
      };
      
      const config = sounds[type] || sounds.add;
      
      oscillator.frequency.value = config.freq;
      oscillator.type = config.type;
      
      gainNode.gain.setValueAtTime(0.08, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + config.duration);
      
      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + config.duration);
    } catch (e) {
      // Sound not supported
    }
  },
  
  toggle() {
    this.enabled = !this.enabled;
    localStorage.setItem('pos_sounds', this.enabled ? 'on' : 'off');
    return this.enabled;
  }
};

// ═══════════════════════════════════════════════════════════════
// 📊 PROFIT CALCULATOR
// ═══════════════════════════════════════════════════════════════
//
// ⚠️ `calculateProfit(cart)` اتشالت. كانت بترجّع Σ(price − cost) و**بتتجاهل
//    خصم الصنف**، وكان ليها مستهلك واحد بس (شاشة الدفع) — وده اللي خلّى
//    الشاشة تعرض ربح أعلى من الحقيقي بمقدار الخصم كامل.
//    تعريف الربح الوحيد المعتمد دلوقتي: `calculateCartTotals().profit`
//    (= الإجمالي بعد كل الخصومات − التكلفة)، وشاشة الدفع بتخصم عليه خصم
//    النقاط لأنه بيقلّل المحصّل فعلًا.
//    ما ترجّعش دالة ربح تانية هنا — الأداة `tools/audit-pos-money.js`
//    (كاشف ⑤) هتفشّل على أي معادلة ربح جديدة مش مسجّلة.

// ═══════════════════════════════════════════════════════════════
// 🔄 HELD INVOICES SYSTEM
// ═══════════════════════════════════════════════════════════════

// P4 (T2): التعليق بقى في جدول held_invoices (نفس جدول فواتير البائعين من
// الموبايل ونفس ترقيم H-0042) — مش localStorage. ده wrapper رفيع على
// renderer/pos-held.js اللي بينادي راوتات held-invoices/* (عقد §23).
// localStorage.pos_held_invoices القديم بيتنقل مرة واحدة (legacy-import) من pos-held.js.
const HeldInvoices = {
  key: 'pos_held_invoices', // المفتاح القديم — للنقل بس

  /** الصفوف المفتوحة في فرعي (آخر تحديث للوحة) */
  getAll() {
    return window.PosHeld ? window.PosHeld.list() : [];
  },

  /** F4 → POST held-invoices — بيرجّع {id, number, …} أو بيرمي */
  async save(cartItems, customerName, customerPhone, paymentMethods = []) {
    if (!window.PosHeld) throw new Error('لوحة الفواتير المعلّقة مش متحمّلة');
    return window.PosHeld.saveCart(cartItems, customerName, customerPhone, paymentMethods);
  },

  /** claim + بناء السلة من الجهاز/الصنف الحي */
  load(id) {
    return window.PosHeld ? window.PosHeld.claimIntoCart(Number(id)) : Promise.resolve(false);
  },

  /** إلغاء (بسبب — إجباري لفواتير الموبايل) */
  remove(id) {
    if (!window.PosHeld) return Promise.resolve(false);
    const row = this.getAll().find(h => Number(h.id) === Number(id)) || { id: Number(id) };
    return window.PosHeld.cancelHold(row);
  },

  count() {
    return window.PosHeld ? window.PosHeld.count() : 0;
  }
};

// ═══════════════════════════════════════════════════════════════
// 📷 BARCODE SCANNER SUPPORT - Optimized
// ═══════════════════════════════════════════════════════════════

let barcodeBuffer = '';
let barcodeTimeout = null;

function initBarcodeScanner() {
  // ✅ V1.2.6 - تحسين دعم الباركود في نقطة البيع
  // الآن يعمل الباركود حتى لو كان المستخدم في حقل البحث

  let lastKeyTime = 0;
  const BARCODE_SPEED_THRESHOLD = 50; // الباركود سكانر أسرع من الكتابة اليدوية

  document.addEventListener('keypress', (e) => {
    const currentTime = Date.now();
    const timeDiff = currentTime - lastKeyTime;
    lastKeyTime = currentTime;

    const activeEl = document.activeElement;
    const isInInput = activeEl.tagName === 'INPUT' ||
                      activeEl.tagName === 'TEXTAREA' ||
                      activeEl.tagName === 'SELECT';

    // 🛡️ خانات بتستقبل سكان بنفسها (زي IMEI في مودال الشراء): السكانر العام
    // لازم يسيبها تمامًا. من غير الحارس ده، سكان IMEI عشان تسجّل شراء كان
    // بيعدّي على السكانر العام (السرعة عالية) ويدوّر على الجهاز في المخزون
    // ويضيفه للسلة — بيعة بالغلط وانت بتشتري.
    if (isInInput && activeEl.dataset && activeEl.dataset.scanOwn === '1') {
      barcodeBuffer = '';
      clearTimeout(barcodeTimeout);
      return;
    }

    // إذا كان المستخدم في input غير البحث، تجاهل (مثل modals)
    if (isInInput && activeEl.id !== 'searchInput' && activeEl.id !== 'q') {
      // لكن إذا كانت السرعة عالية جداً (باركود سكانر)، نعالجها
      if (timeDiff > BARCODE_SPEED_THRESHOLD) {
        return; // كتابة عادية - تجاهل
      }
    }

    // Clear timeout
    clearTimeout(barcodeTimeout);

    // Add character to buffer
    if (e.key !== 'Enter') {
      barcodeBuffer += e.key;
    }

    // Set timeout to process barcode
    barcodeTimeout = setTimeout(() => {
      // باركود 4 أرقام
      if (barcodeBuffer.length === 4 && /^\d{4}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = ''; // مسح حقل البحث
      }
      // باركود 5 أرقام (النظام الجديد)
      else if (barcodeBuffer.length === 5 && /^\d{5}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
      }
      // باركود 6 أرقام
      else if (barcodeBuffer.length === 6 && /^\d{6}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
      }
      // 🏷️ ملصق الصنف — 7 خانات تبدأ بـ9
      else if (barcodeBuffer.length === 7 && /^9\d{6}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
      }
      // باركود DV (أجهزة من التوريد) - 8 حروف DV + 6 أرقام
      else if (barcodeBuffer.length === 8 && /^DV\d{6}$/i.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
      }
      // Legacy: IMEI أو باركود قديم (10+ أرقام)
      else if (barcodeBuffer.length >= 10 && /^\d+$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
      }
      barcodeBuffer = '';
    }, 100);

    // Process on Enter
    if (e.key === 'Enter') {
      e.preventDefault(); // منع submit الفورم

      // 🧾 P4: QR شاشة البائع (ELOSH1:<branch>:<token>) → لوحة الفواتير المعلّقة
      if (/^ELOSH1:/i.test(barcodeBuffer) && window.PosHeld) {
        const _qr = barcodeBuffer;
        barcodeBuffer = '';
        clearTimeout(barcodeTimeout);
        if (isInInput) activeEl.value = '';
        window._scannerConsumedAt = Date.now();
        window.PosHeld.openByQr(_qr);
        return;
      }

      // باركود 4 أرقام
      if (barcodeBuffer.length === 4 && /^\d{4}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
        barcodeBuffer = '';
      }
      // باركود 5 أرقام (النظام الجديد)
      else if (barcodeBuffer.length === 5 && /^\d{5}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
        barcodeBuffer = '';
      }
      // باركود 6 أرقام
      else if (barcodeBuffer.length === 6 && /^\d{6}$/.test(barcodeBuffer)) {
        const numCode = parseInt(barcodeBuffer, 10);
        if ((numCode >= 1000 && numCode <= 4999) || (numCode >= 5000 && numCode <= 8999)) {
          const shortCode = String(numCode).padStart(4, '0');
          processBarcode(shortCode);
        } else {
          processBarcode(barcodeBuffer);
        }
        if (isInInput) activeEl.value = '';
        barcodeBuffer = '';
      }
      // 🏷️ ملصق الصنف — 7 خانات تبدأ بـ9
      else if (barcodeBuffer.length === 7 && /^9\d{6}$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
        barcodeBuffer = '';
      }
      // باركود DV (أجهزة من التوريد) - 8 حروف DV + 6 أرقام
      else if (barcodeBuffer.length === 8 && /^DV\d{6}$/i.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
        barcodeBuffer = '';
      }
      // Legacy: IMEI أو باركود قديم
      else if (barcodeBuffer.length >= 10 && /^\d+$/.test(barcodeBuffer)) {
        processBarcode(barcodeBuffer);
        if (isInInput) activeEl.value = '';
        barcodeBuffer = '';
      }
      // إذا كان في حقل البحث وضغط Enter بدون باركود - ابحث عادي
      else if (isInInput && barcodeBuffer.length > 0) {
        // الكتابة العادية في البحث - لا تعالج كباركود
        barcodeBuffer = '';
      }
    }
  });
}

async function processBarcode(code) {
  Logger.log('📷 Barcode scanned:', code);
  // علامة للـ Enter handler بتاع #q: السكانر استهلك الإدخال ده —
  // متضيفش أول نتيجة تاني (منع الإضافة المزدوجة)
  window._scannerConsumedAt = Date.now();
  SoundFX.play('scan');

  const cleanCode = String(code).trim();
  await loadPosMainWarehouses();

  // 🏷️ ملصق الصنف (9xxxxxx — docs/device-qty-plan.md) قبل أي بحث تاني
  if (/^9\d{6}$/.test(cleanCode)) { await handleSkuCodeScan(cleanCode); return; }

  // ═══════════════════════════════════════════════════════════════════════════
  // 🔍 البحث الشامل - يبحث في كل الأصناف بأي باركود
  // ═══════════════════════════════════════════════════════════════════════════
  try {
    // البحث في الأجهزة
    // ✅ FIX (#3): استعلام مطابق سريع للكود (الحالة الشائعة) بدل جلب كل المخزون مع كل مسحة.
    let matchedDevice = null;
    try {
      const fastRes = await fetch(`elos-db://inventory?short_code=${encodeURIComponent(cleanCode)}`);
      if (fastRes.ok) {
        const fastJson = await fastRes.json();
        const fastArr = Array.isArray(fastJson) ? fastJson : (fastJson?.devices || []);
        matchedDevice = fastArr.find(d => d.status === 'in_stock') || fastArr[0] || null;
      }
    } catch (_) { /* نكمل للـ fallback */ }

    // ✅ FIX: مسح الجهاز بالـ IMEI — لو الكود طويل (IMEI) ومالقاش بالكود المختصر،
    // ندوّر بالـ IMEI ونطابق تماماً على imei1/imei2 (مش LIKE على الموديل عشان مايجيش جهاز غلط).
    if (!matchedDevice && /^\d{8,}$/.test(cleanCode)) {
      try {
        const imeiRes = await fetch(`elos-db://inventory?imei=${encodeURIComponent(cleanCode)}`);
        if (imeiRes.ok) {
          const imeiJson = await imeiRes.json();
          const imeiArr = Array.isArray(imeiJson) ? imeiJson : (imeiJson?.devices || []);
          const exact = imeiArr.filter(d =>
            String(d.imei1 || '').trim() === cleanCode || String(d.imei2 || '').trim() === cleanCode);
          matchedDevice = exact.find(d => d.status === 'in_stock') || exact[0] || null;
        }
      } catch (_) { /* نكمل للـ fallback */ }
    }

    // fallback نادر: لو المطابقة التامة ملقتش (كود بصيغة مختلفة)، نرجع للبحث الفازي القديم
    if (!matchedDevice) {
      const devicesResponse = await fetch(`elos-db://inventory?limit=100000`);
      if (devicesResponse.ok) {
        const allDevices = await devicesResponse.json();
        const numCode = parseInt(cleanCode, 10);
        // ✅ شمل مطابقة الـ IMEI في الـ fallback كمان
        if (!matchedDevice) {
          matchedDevice = allDevices.find(d =>
            String(d.imei1 || '').trim() === cleanCode || String(d.imei2 || '').trim() === cleanCode);
        }
        // لو ملقاش بالـ IMEI، جرّب البحث الفازي بالكود المختصر
        if (!matchedDevice) matchedDevice = allDevices.find(d => {
          const shortCode = String(d.short_code || '').trim();
          const shortCodeNum = parseInt(shortCode, 10);
          // مقارنة بكل الطرق الممكنة
          return shortCode === cleanCode ||
                 shortCode.toUpperCase() === cleanCode.toUpperCase() ||
                 shortCodeNum === numCode ||
                 shortCode.padStart(6, '0') === cleanCode ||
                 cleanCode.padStart(6, '0') === shortCode;
        });
      }
    }

    if (matchedDevice) {
      Logger.log(`[POS] ✅ Found device: ${matchedDevice.model}, Status: ${matchedDevice.status}`);

      if (matchedDevice.status !== 'in_stock') {
        showToast(`⚠️ الجهاز غير متاح (${matchedDevice.status})`, 'warning');
        if (q) q.value = '';
        return;
      }

      // إضافة للـ pool إذا مش موجود
      if (!pool.find(d => d.id === matchedDevice.id)) {
        pool.push(matchedDevice);
      }
      // 🏢 التوست بيتبع النتيجة — الحارس ممكن يرفض (مخزون فرع تاني)
      if (addToCart(matchedDevice)) showToast(`📱 تم اختيار ${matchedDevice.model || 'جهاز'}${deviceLeftSuffix(matchedDevice)}`, 'success', 2000);
      if (q) q.value = '';
      return;
    }

    // البحث في الإكسسوارات (server-side search للسرعة)
    const accessoriesResponse = await fetch(`elos-db://accessories?search=${encodeURIComponent(cleanCode)}`);
    const allAccessoriesData = accessoriesResponse.ok ? await accessoriesResponse.json() : [];
    const allAccessories = Array.isArray(allAccessoriesData) ? allAccessoriesData : (allAccessoriesData?.accessories || []);

    const matchedAccessory = allAccessories.find(a => {
      const shortCode = String(a.short_code || '').trim();
      const barcode = String(a.barcode || '').trim();
      const numCode = parseInt(cleanCode, 10);
      const shortCodeNum = parseInt(shortCode, 10);
      const barcodeNum = parseInt(barcode, 10);
      return shortCode === cleanCode ||
             barcode === cleanCode ||
             shortCodeNum === numCode ||
             barcodeNum === numCode;
    });

    if (matchedAccessory) {
      Logger.log(`[POS] ✅ Found accessory: ${matchedAccessory.name}`);

      const preventNegative = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
      if (preventNegative && (matchedAccessory.quantity || 0) <= 0) {
        showToast(`⚠️ ${matchedAccessory.name} - نفذت الكمية`, 'warning');
        if (q) q.value = '';
        return;
      }

      if (!accessoriesPool.find(a => a.id === matchedAccessory.id)) {
        accessoriesPool.push(matchedAccessory);
      }
      // 🧾 changeAccessoryQty بيعرض «تمت إضافة … — متبقي كذا» بنفسه؛ التوست
      //    التاني اللي كان هنا كان بيغطّي عليه فالبائع مايشوفش المتبقي
      if (!changeAccessoryQty(matchedAccessory.id, 1)) {
        showToast(`⚠️ ${matchedAccessory.name} — الكمية في السلة وصلت المتاح (${matchedAccessory.quantity})`, 'warning', 2600);
      }
      if (q) q.value = '';
      return;
    }

    // البحث في قطع الغيار (server-side search للسرعة)
    const partsResponse = await fetch(`elos-db://repair-parts?search=${encodeURIComponent(cleanCode)}`);
    if (partsResponse.ok) {
      const partsData = await partsResponse.json();
      const allParts = Array.isArray(partsData) ? partsData : (partsData.parts || []);

      const matchedPart = allParts.find(p => {
        const sku = String(p.sku || '').trim();
        const barcode = String(p.barcode || '').trim();
        return sku === cleanCode || barcode === cleanCode;
      });

      if (matchedPart) {
        Logger.log(`[POS] ✅ Found repair part: ${matchedPart.name}`);

        const stock = sellablePartStock(matchedPart);
        const preventNegative = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
        if (preventNegative && stock <= 0) {
          showToast((Number(matchedPart.reserved_qty) || 0) > 0
            ? `🔒 ${matchedPart.name} - الكمية محجوزة لتذاكر صيانة`
            : `⚠️ ${matchedPart.name} - نفذت الكمية`, 'warning');
          if (q) q.value = '';
          return;
        }

        if (!repairPartsPool.find(p => p.id === matchedPart.id)) {
          repairPartsPool.push(matchedPart);
        }
        if (!changeRepairPartQty(matchedPart.id, 1)) {
          showToast(`⚠️ ${matchedPart.name} — الكمية في السلة وصلت المتاح (${stock})`, 'warning', 2600);
        }
        if (q) q.value = '';
        return;
      }
    }

  } catch (error) {
    Logger.error('[POS] Error in universal barcode search:', error);
  }

  // 🧾 مش منتج؟ يبقى يمكن باركود فاتورة — العميل بيجي بالفاتورة المطبوعة
  //    وبيسكانها عشان نطلعها. بنجرّب ده بعد كل بحث المنتجات عشان ما نخطفش
  //    مسحة منتج عادي.
  try {
    const invRes = await fetch(`elos-db://invoice-by-code/${encodeURIComponent(cleanCode)}`);
    if (invRes.ok) {
      const data = await invRes.json();
      if (data && data.ambiguous) {
        showToast(`⚠️ ${data.error || 'الكود على أكتر من فاتورة'}`, 'warning', 4000);
        if (q) q.value = '';
        return;
      }
      if (data && data.invoice_number) {
        showToast(`🧾 فاتورة ${data.invoice_number}`, 'success', 2000);
        if (q) q.value = '';
        await reprintInvoice(data.invoice_number);
        return;
      }
    }
  } catch (e) {
    Logger.warn('[POS] invoice-by-code lookup failed:', e);
  }

  // لم يتم العثور على أي منتج
  showToast('❌ لا يوجد منتج أو فاتورة بهذا الباركود', 'error');
  if (q) q.value = '';
  return;

  // ═══ الكود القديم (للرجوع إليه) ═══
  // ═══ نظام الباركود الموحد V24.21 ═══
  // أجهزة: 000001-499999 (6 أرقام) - النظام الجديد الموحد
  // أجهزة قديمة: 1000-4999 (4 أرقام)
  // أجهزة (legacy): DV000001-DV999999 (prefix DV) - للتوافق مع الأجهزة القديمة
  // إكسسوارات: 500000-899999 (6 أرقام)
  // إكسسوارات قديمة: 5000-8999 (4 أرقام)
  // قطع غيار: 90000-99999 (5 أرقام)

  // ═══ البحث بباركود DV (أجهزة من التوريد) ═══
  if (/^DV\d{6}$/i.test(cleanCode)) {
    Logger.log(`[POS] 🔍 Searching for DV code: ${cleanCode}`);
    try {
      // ✅ FIX (#3): استعلام مطابق سريع بدل جلب كل الأجهزة مع كل مسحة
      let deviceByCode = null;
      try {
        const fastRes = await fetch(`elos-db://inventory?short_code=${encodeURIComponent(cleanCode.toUpperCase())}`);
        if (fastRes.ok) {
          const fastJson = await fastRes.json();
          const fastArr = Array.isArray(fastJson) ? fastJson : (fastJson?.devices || []);
          deviceByCode = fastArr.find(d => d.status === 'in_stock') || fastArr[0] || null;
        }
      } catch (_) { /* نكمل للـ fallback */ }
      // fallback نادر
      if (!deviceByCode) {
        const allDevicesResponse = await fetch(`elos-db://inventory?limit=100000`);
        if (allDevicesResponse.ok) {
          const allDevices = await allDevicesResponse.json();
          deviceByCode = allDevices.find(d => String(d.short_code || '').trim().toUpperCase() === cleanCode.toUpperCase());
        }
      }

      {
        if (deviceByCode) {
          Logger.log(`[POS] ✅ Found device: ID=${deviceByCode.id}, Model=${deviceByCode.model}, Status=${deviceByCode.status}, Warehouse=${deviceByCode.warehouse_id}`);
          Logger.log(`[POS] POS Main Warehouse ID: ${posMainWarehouses.devicesId}`);

          // التحقق من الحالة
          if (deviceByCode.status !== 'in_stock') {
            showToast(`⚠️ الجهاز موجود لكن حالته: ${deviceByCode.status}`, 'warning');
            if (q) q.value = '';
            return;
          }

              // الجهاز موجود ومتاح
          selectDeviceById(deviceByCode.id);
          showToast(`📱 تم اختيار ${deviceByCode.model || 'جهاز'}`, 'success', 2000);
          if (q) q.value = '';
          return;
        } else {
          Logger.log(`[POS] ❌ No device found with code: ${cleanCode}`);
        }
      }
    } catch (error) {
      Logger.error('Error searching devices by DV code:', error);
    }

    // إذا لم يتم العثور على الجهاز
    showToast('❌ لا يوجد جهاز بهذا الباركود', 'error');
    if (q) q.value = '';
    return;
  }

  // ═══ البحث بباركود 5 أرقام ═══
  if (/^\d{5}$/.test(cleanCode)) {
    const numCode = parseInt(cleanCode, 10);

    // ═══ أجهزة جديدة: 10000-19999 (5 أرقام) ═══
    if (numCode >= 10000 && numCode <= 19999) {
      try {
        const params = new URLSearchParams();
        params.append('status', 'in_stock');
        params.append('limit', '100000'); // ⚠️ limit صريح: الراوت من غيره بيقصّ عند 500 بصمت (م0 — docs/device-qty-plan.md)
        const devicesResponse = await fetch(`elos-db://inventory?${params.toString()}`);
        if (devicesResponse.ok) {
          let devices = await devicesResponse.json();
          devices = filterToMainWarehouse(devices, posMainWarehouses.devicesId);
          const matchedDevice = devices.find(d => {
            const shortCode = String(d.short_code || '').trim();
            const barcode = String(d.barcode || '').trim();
            return shortCode === cleanCode || barcode === cleanCode;
          });

          if (matchedDevice) {
            selectDeviceById(matchedDevice.id);
            showToast(`📱 تم اختيار ${matchedDevice.model || 'جهاز'}`, 'success', 2000);
            if (q) q.value = '';
            return;
          }
        }
      } catch (error) {
        Logger.error('Error searching devices by 5-digit code:', error);
      }
    }

    // ═══ إكسسوارات: 50000-89999 (5 أرقام) ═══
    if (numCode >= 50000 && numCode <= 89999) {
      try {
        const accessoriesResponse = await API.inventory.getAccessories();
        let accessories = Array.isArray(accessoriesResponse) ? accessoriesResponse : (accessoriesResponse?.accessories || []);
        accessories = filterToMainWarehouse(accessories, posMainWarehouses.accessoriesId);

        const matchedAccessory = accessories.find(a => {
          const shortCode = String(a.short_code || '').trim();
          const barcode = String(a.barcode || '').trim();
          return shortCode === cleanCode || barcode === cleanCode;
        });

        if (matchedAccessory) {
          const preventNegativeAcc = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
          if (preventNegativeAcc && (matchedAccessory.quantity || 0) <= 0) {
            showToast(`⚠️ ${matchedAccessory.name} - نفذت الكمية`, 'warning');
            return;
          }

          // Make sure accessory is in the pool for changeAccessoryQty to work
          if (!accessoriesPool.find(a => a.id === matchedAccessory.id)) {
            accessoriesPool.push(matchedAccessory);
          }

          // Add accessory to cart using changeAccessoryQty
          changeAccessoryQty(matchedAccessory.id, 1);
          showToast(`🎧 تمت إضافة ${matchedAccessory.name}${stockLeftSuffix(matchedAccessory.quantity, (cart.find(c => c.id === matchedAccessory.id && c.type === 'accessory')?.qty) || 1)}`, 'success', 2000);
          if (q) q.value = '';
          return;
        }
      } catch (error) {
        Logger.error('Error searching accessories by 5-digit code:', error);
      }
    }

    // ═══ قطع غيار: 90000-99999 (5 أرقام) ═══
    if (numCode >= 90000 && numCode <= 99999) {
      try {
        const partsResponse = await fetch('elos-db://repair-parts');
        if (partsResponse.ok) {
          const partsData = await partsResponse.json();
          let parts = Array.isArray(partsData) ? partsData : (partsData.parts || []);
          parts = filterToMainWarehouse(parts, posMainWarehouses.repairPartsId);

          const matchedPart = parts.find(p => {
            const sku = String(p.sku || '').trim();
            const barcode = String(p.barcode || '').trim();
            return sku === cleanCode || barcode === cleanCode;
          });

          if (matchedPart) {
            const stock = sellablePartStock(matchedPart);
            const preventNegative = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
            if (preventNegative && stock <= 0) {
              showToast((Number(matchedPart.reserved_qty) || 0) > 0
                ? `🔒 ${matchedPart.name} - الكمية محجوزة لتذاكر صيانة`
                : `⚠️ ${matchedPart.name} - نفذت الكمية`, 'warning');
              return;
            }

            // Make sure part is in the pool for changeRepairPartQty to work
            if (!repairPartsPool.find(p => p.id === matchedPart.id)) {
              repairPartsPool.push(matchedPart);
            }

            // Add part to cart
            changeRepairPartQty(matchedPart.id, 1);
            showToast(`🔧 تمت إضافة ${matchedPart.name}${stockLeftSuffix(sellablePartStock(matchedPart), (cart.find(c => c.id === matchedPart.id && c.type === 'repair_part')?.qty) || 1)}`, 'success', 2000);
            if (q) q.value = '';
            return;
          }
        }
      } catch (error) {
        Logger.error('Error searching repair parts by 5-digit code:', error);
      }
    }
  }

  // ═══ البحث بباركود 6 أرقام ═══
  // أجهزة: 000001-499999 (مثال: 000001, 000123, 123456)
  // إكسسوارات: 500000-899999
  if (/^\d{6}$/.test(cleanCode)) {
    const numCode = parseInt(cleanCode, 10);

    // ═══ أجهزة: 000001-499999 (6 أرقام) ═══
    if (numCode >= 1 && numCode <= 499999) {
      try {
        const params = new URLSearchParams();
        params.append('status', 'in_stock');
        params.append('limit', '100000'); // ⚠️ limit صريح: الراوت من غيره بيقصّ عند 500 بصمت (م0 — docs/device-qty-plan.md)
        const devicesResponse = await fetch(`elos-db://inventory?${params.toString()}`);
        if (devicesResponse.ok) {
          let devices = await devicesResponse.json();
          devices = filterToMainWarehouse(devices, posMainWarehouses.devicesId);
          const matchedDevice = devices.find(d => {
            const shortCode = String(d.short_code || '').trim();
            // مقارنة مع padding لدعم 000001 = 1
            const shortCodeNum = parseInt(shortCode, 10);
            return shortCode === cleanCode || shortCodeNum === numCode;
          });

          if (matchedDevice) {
            selectDeviceById(matchedDevice.id);
            showToast(`📱 تم اختيار ${matchedDevice.model || 'جهاز'}`, 'success', 2000);
            if (q) q.value = '';
            return;
          }
        }
      } catch (error) {
        Logger.error('Error searching devices by 6-digit code:', error);
      }
    }

    // ═══ إكسسوارات: 500000-899999 (6 أرقام) ═══
    if (numCode >= 500000 && numCode <= 899999) {
      try {
        const accessoriesResponse = await API.inventory.getAccessories();
        let accessories = Array.isArray(accessoriesResponse) ? accessoriesResponse : (accessoriesResponse?.accessories || []);
        accessories = filterToMainWarehouse(accessories, posMainWarehouses.accessoriesId);

        const matchedAccessory = accessories.find(a => {
          const shortCode = String(a.short_code || '').trim();
          const barcode = String(a.barcode || '').trim();
          return shortCode === cleanCode || barcode === cleanCode;
        });

        if (matchedAccessory) {
          const preventNegativeAcc = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
          if (preventNegativeAcc && (matchedAccessory.quantity || 0) <= 0) {
            showToast(`⚠️ ${matchedAccessory.name} - نفذت الكمية`, 'warning');
            return;
          }

          if (!accessoriesPool.find(a => a.id === matchedAccessory.id)) {
            accessoriesPool.push(matchedAccessory);
          }

          changeAccessoryQty(matchedAccessory.id, 1);
          showToast(`🎧 تمت إضافة ${matchedAccessory.name}${stockLeftSuffix(matchedAccessory.quantity, (cart.find(c => c.id === matchedAccessory.id && c.type === 'accessory')?.qty) || 1)}`, 'success', 2000);
          if (q) q.value = '';
          return;
        }
      } catch (error) {
        Logger.error('Error searching accessories by 6-digit code:', error);
      }
    }
  }

  // ═══ البحث بباركود 4 أرقام ═══
  if (/^\d{4}$/.test(cleanCode)) {
    const numCode = parseInt(cleanCode, 10);
    
    // البحث في الأجهزة (1000-4999)
    if (numCode >= 1000 && numCode <= 4999) {
      try {
        // ✅ البحث باستخدام inventory endpoint مع filter على short_code
        const params = new URLSearchParams();
        params.set('status', 'in_stock');
        params.set('limit', '100000'); // ⚠️ limit صريح: الراوت من غيره بيقصّ عند 500 بصمت (م0 — docs/device-qty-plan.md)
        const response = await fetch(`elos-db://inventory?${params.toString()}`);
        
        if (response.ok) {
          let allDevices = await response.json();
          allDevices = filterToMainWarehouse(allDevices, posMainWarehouses.devicesId);
          
          // البحث عن الجهاز بـ short_code في النتائج
          const device = allDevices.find(d => {
            const deviceShortCode = String(d.short_code || '').trim();
            return deviceShortCode === cleanCode || 
                   deviceShortCode.padStart(4, '0') === cleanCode ||
                   cleanCode.padStart(4, '0') === deviceShortCode;
          });
          
          if (device && device.status === 'in_stock') {
            // البحث في pool أو إضافته
            let deviceInPool = pool.find(d => d.id === device.id);
            if (!deviceInPool) {
              // إضافة الجهاز للـ pool
              pool.push(device);
              deviceInPool = device;
              // تحديث العرض
              renderResults();
            }
            
            // 🏢 التوست بيتبع النتيجة — الحارس ممكن يرفض (مخزون فرع تاني)
            if (addToCart(deviceInPool)) showToast(`📱 تمت إضافة ${device.type || ''} ${device.model || ''}`, 'success', 2000);
            // مسح خانة البحث
            if (q) q.value = '';
            return;
          } else if (device) {
            showToast(`⚠️ الجهاز غير متاح للبيع (${device.status || 'غير معروف'})`, 'warning');
            return;
          } else {
            // الجهاز غير موجود - البحث في pool الحالي أولاً
            const deviceInPool = pool.find(d => {
              const deviceShortCode = String(d.short_code || '').trim();
              return deviceShortCode === cleanCode || 
                     deviceShortCode.padStart(4, '0') === cleanCode ||
                     cleanCode.padStart(4, '0') === deviceShortCode;
            });
            
            if (deviceInPool && deviceInPool.status === 'in_stock') {
              // 🏢 التوست بيتبع النتيجة — الحارس ممكن يرفض (مخزون فرع تاني)
              if (addToCart(deviceInPool)) showToast(`📱 تمت إضافة ${deviceInPool.type || ''} ${deviceInPool.model || ''}`, 'success', 2000);
              if (q) q.value = '';
              return;
            }
          }
        }
      } catch (error) {
        Logger.error('Error searching device by short_code:', error);
        // Fallback: البحث في pool الحالي
        const deviceInPool = pool.find(d => {
          const deviceShortCode = String(d.short_code || '').trim();
          return deviceShortCode === cleanCode || 
                 deviceShortCode.padStart(4, '0') === cleanCode ||
                 cleanCode.padStart(4, '0') === deviceShortCode;
        });
        
        if (deviceInPool && deviceInPool.status === 'in_stock') {
          // 🏢 التوست بيتبع النتيجة — الحارس ممكن يرفض (مخزون فرع تاني)
          if (addToCart(deviceInPool)) showToast(`📱 تمت إضافة ${deviceInPool.type || ''} ${deviceInPool.model || ''}`, 'success', 2000);
          if (q) q.value = '';
          return;
        }
      }
    }
    
    // البحث في الإكسسوارات (5000-8999)
    if (numCode >= 5000 && numCode <= 8999) {
      try {
        const accessoriesResponse = await API.inventory.getAccessories();
        let accessories = Array.isArray(accessoriesResponse) ? accessoriesResponse : (accessoriesResponse?.accessories || []);
        accessories = filterToMainWarehouse(accessories, posMainWarehouses.accessoriesId);
        
        const matchedAccessory = accessories.find(a =>
          a.short_code === cleanCode || 
          (a.code && String(a.code).trim() === cleanCode) ||
          (a.barcode && String(a.barcode).trim() === cleanCode)
        );

        if (matchedAccessory) {
          const preventNegativeAcc = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
          if (preventNegativeAcc && (matchedAccessory.quantity || 0) <= 0) {
            showToast(`⚠️ ${matchedAccessory.name} - نفذت الكمية`, 'warning');
            return;
          }

          if (!accessoriesPool.find(a => a.id === matchedAccessory.id)) {
            accessoriesPool.push(matchedAccessory);
          }

          changeAccessoryQty(matchedAccessory.id, 1);
          showToast(`🎧 تمت إضافة ${matchedAccessory.name}${stockLeftSuffix(matchedAccessory.quantity, (cart.find(c => c.id === matchedAccessory.id && c.type === 'accessory')?.qty) || 1)}`, 'success', 2000);
          return;
        }
      } catch (error) {
        Logger.error('Error searching accessories:', error);
      }
    }
  }

  // ═══ Legacy: البحث بالـ IMEI أو الباركود القديم ═══
  // First, search for device with this IMEI or old barcode
  q.value = code;
  await search();

  // If only one device result, add to cart automatically
  if (pool.length === 1) {
    // 🏢 التوست بيتبع النتيجة — الحارس ممكن يرفض (مخزون فرع تاني)
    if (addToCart(pool[0])) showToast(`📱 تمت إضافة الجهاز تلقائياً`, 'success', 2000);
    return;
  }

  // If multiple devices found
  if (pool.length > 1) {
    showToast(`📱 تم العثور على ${pool.length} أجهزة`, 'info');
    return;
  }

  // No device found - search in accessories (legacy)
  try {
    const accessoriesResponse = await API.inventory.getAccessories();
    const accessories = Array.isArray(accessoriesResponse) ? accessoriesResponse : (accessoriesResponse?.accessories || []);

    // Find accessory by barcode/code (legacy)
    const matchedAccessory = accessories.find(a =>
      a.code === code || a.barcode === code || a.sku === code
    );

    if (matchedAccessory) {
      const preventNegativeAcc = (JSON.parse(localStorage.getItem('appSettings') || '{}')).preventNegativeStock !== false;
      if (preventNegativeAcc && (matchedAccessory.quantity || 0) <= 0) {
        showToast(`⚠️ ${matchedAccessory.name} - نفذت الكمية`, 'warning');
        return;
      }

      if (!accessoriesPool.find(a => a.id === matchedAccessory.id)) {
        accessoriesPool.push(matchedAccessory);
      }

      changeAccessoryQty(matchedAccessory.id, 1);
      showToast(`🎧 تمت إضافة ${matchedAccessory.name}${stockLeftSuffix(matchedAccessory.quantity, (cart.find(c => c.id === matchedAccessory.id && c.type === 'accessory')?.qty) || 1)}`, 'success', 2000);
      return;
    }

    // Nothing found
    showToast(`❌ لم يتم العثور على منتج بهذا الباركود`, 'warning');

  } catch (error) {
    Logger.error('Error searching accessories:', error);
    showToast(`لم يتم العثور على جهاز بهذا الرقم`, 'warning');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎨 TOAST NOTIFICATION SYSTEM - Optimized
// ═══════════════════════════════════════════════════════════════

let toastContainer = null;

function createToastContainer() {
  if (toastContainer) return toastContainer;
  
  toastContainer = document.createElement('div');
  toastContainer.id = 'toast-container';
  toastContainer.style.cssText = `
    position: fixed;
    top: 80px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 10000;
    display: flex;
    flex-direction: column;
    gap: 12px;
    pointer-events: none;
  `;
  document.body.appendChild(toastContainer);
  return toastContainer;
}

function showToast(message, type = 'info', duration = 3000) {
  const container = createToastContainer();
  
  const toast = document.createElement('div');
  const icons = {
    success: '✅',
    error: '❌',
    warning: '⚠️',
    info: 'ℹ️'
  };
  
  const colors = {
    success: '#10b981',
    error: '#ef4444',
    warning: '#f59e0b',
    info: '#3b82f6'
  };
  
  toast.innerHTML = `
    <div style="
      background: linear-gradient(135deg, #1a1f29 0%, #151921 100%);
      border: 1px solid ${colors[type]};
      border-radius: 12px;
      padding: 14px 20px;
      color: #e6e8ee;
      box-shadow: 0 8px 32px rgba(0,0,0,0.4), 0 0 0 1px ${colors[type]}40;
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 280px;
      max-width: 450px;
      pointer-events: auto;
      animation: toastSlideIn 0.3s ease-out;
      font-size: 14px;
      font-weight: 500;
    ">
      <span style="font-size: 18px;">${icons[type]}</span>
      <span style="flex: 1; line-height: 1.4;">${escapeHtml(message)}</span>
    </div>
  `;
  
  // Add animation if not exists
  if (!document.getElementById('toast-animations')) {
    const style = document.createElement('style');
    style.id = 'toast-animations';
    style.textContent = `
      @keyframes toastSlideIn {
        from { opacity: 0; transform: translateY(-20px); }
        to { opacity: 1; transform: translateY(0); }
      }
      @keyframes toastSlideOut {
        from { opacity: 1; transform: translateY(0); }
        to { opacity: 0; transform: translateY(-20px); }
      }
    `;
    document.head.appendChild(style);
  }
  
  container.appendChild(toast);

  // Auto remove
  setTimeout(() => {
    toast.style.animation = 'toastSlideOut 0.3s ease-out';
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

// ═══════════════════════════════════════════════════════════════
// ✅ CONFIRM DIALOG - نافذة التأكيد
// ═══════════════════════════════════════════════════════════════

/**
 * عرض نافذة تأكيد مخصصة
 * @param {string} message - الرسالة
 * @param {string} confirmText - نص زر التأكيد (افتراضي: 'تأكيد')
 * @param {string} cancelText - نص زر الإلغاء (افتراضي: 'إلغاء')
 * @param {string} type - نوع التأكيد: 'danger', 'warning', 'info' (افتراضي: 'warning')
 * @returns {Promise<boolean>}
 */
function showConfirm(message, confirmText = 'تأكيد', cancelText = 'إلغاء', type = 'warning', multiline = false) {
  return new Promise((resolve) => {
    SoundFX.play('warning');

    const colors = {
      danger: '#ef4444',
      warning: '#f59e0b',
      info: '#3b82f6'
    };

    const icons = {
      danger: '⚠️',
      warning: '❓',
      info: 'ℹ️'
    };

    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: none;
      z-index: 2500;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: fadeIn 0.2s ease;
    `;

    const dialog = document.createElement('div');
    dialog.style.cssText = `
      background: linear-gradient(135deg, #1e2433 0%, #181c26 100%);
      border: 1px solid ${colors[type]}40;
      border-radius: 16px;
      padding: 28px;
      min-width: 320px;
      max-width: 450px;
      text-align: center;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.5), 0 0 0 1px ${colors[type]}30;
      animation: slideUp 0.3s ease;
    `;

    dialog.innerHTML = `
      <div style="font-size: 48px; margin-bottom: 16px;">${icons[type]}</div>
      <div style="color: #e6e8ee; font-size: 16px; line-height: 1.6; margin-bottom: 24px;${multiline ? ' white-space: pre-line; text-align: right;' : ''}">${escapeHtml(message)}</div>
      <div style="display: flex; gap: 12px; justify-content: center;">
        <button id="confirmBtn" style="
          background: ${colors[type]};
          color: white;
          border: none;
          padding: 12px 28px;
          border-radius: 10px;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.2s;
        ">${confirmText}</button>
        <button id="cancelBtn" style="
          background: #374151;
          color: #9ca3af;
          border: 1px solid #4b5563;
          padding: 12px 28px;
          border-radius: 10px;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.2s;
        ">${cancelText}</button>
      </div>
    `;

    // Add animations
    if (!document.getElementById('confirm-animations')) {
      const style = document.createElement('style');
      style.id = 'confirm-animations';
      style.textContent = `
        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes slideUp {
          from { opacity: 0; transform: translateY(20px) scale(0.95); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
      `;
      document.head.appendChild(style);
    }

    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const confirmBtn = dialog.querySelector('#confirmBtn');
    const cancelBtn = dialog.querySelector('#cancelBtn');

    const cleanup = () => {
      overlay.style.animation = 'fadeIn 0.2s ease reverse';
      setTimeout(() => overlay.remove(), 200);
    };

    confirmBtn.onclick = () => {
      cleanup();
      resolve(true);
    };

    cancelBtn.onclick = () => {
      cleanup();
      resolve(false);
    };

    overlay.onclick = (e) => {
      if (e.target === overlay) {
        cleanup();
        resolve(false);
      }
    };

    // Focus confirm button
    setTimeout(() => confirmBtn.focus(), 100);
  });
}

// ===== DOM Elements =====
const q = document.getElementById('q');
const cond = document.getElementById('cond');
const btnFind = document.getElementById('btnFind'); // الزر اتشال من الواجهة — null، والاستخدامات كلها null-safe
const cards = document.getElementById('cards');
const empty = document.getElementById('empty');

// ⌨️ كيبورد أولًا: رجّع الفوكس لخانة البحث (بعد إضافة/مسح/بيع) عشان
// السكانر والكتابة يشتغلوا على طول من غير كليك — إلا لو فيه مودال مفتوح
function focusSearch() {
  if (document.querySelector('.modal.show, .modal[style*="display: flex"], .modal[style*="display:flex"]')) return;
  q?.focus();
}

// ===== Loading Indicator Functions =====
function showSearchLoading() {
  if (!cards) return;
  cards.innerHTML = `
    <div class="search-loading" style="
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 60px 20px;
      gap: 16px;
      width: 100%;
    ">
      <div class="loading-spinner" style="
        width: 48px;
        height: 48px;
        border: 4px solid rgba(99, 102, 241, 0.2);
        border-top-color: var(--brand, #6366f1);
        border-radius: 50%;
        animation: spin 1s linear infinite;
      "></div>
      <span style="color: var(--text-secondary, #64748b); font-size: 14px;">جاري البحث...</span>
    </div>
    <style>
      @keyframes spin {
        to { transform: rotate(360deg); }
      }
    </style>
  `;
  if (empty) empty.style.display = 'none';
}

function hideSearchLoading() {
  const loadingEl = cards?.querySelector('.search-loading');
  if (loadingEl) loadingEl.remove();
}

// ===== DOM Elements Cache System =====
// Cache frequently accessed DOM elements to avoid repeated queries
const DOMCache = {
  _cache: new Map(),
  _initialized: false,

  // Get element with caching
  get(selector) {
    if (!this._cache.has(selector)) {
      this._cache.set(selector, document.querySelector(selector));
    }
    return this._cache.get(selector);
  },

  // Get by ID (most common)
  byId(id) {
    const key = `#${id}`;
    if (!this._cache.has(key)) {
      this._cache.set(key, document.getElementById(id));
    }
    return this._cache.get(key);
  },

  // Clear cache (call when DOM structure changes significantly)
  clear() {
    this._cache.clear();
  },

  // Initialize common elements
  init() {
    if (this._initialized) return;
    const commonIds = [
      'sProfit', 'discountRow', 'checkoutAmount', 'paymentSummary',
      'paymentStatus', 'invoiceSubtotal', 'invoiceDiscountRow',
      'invoiceDiscount', 'invoiceTradeinRow', 'invoiceTradeinValue',
      'checkoutGrandTotal', 'unifiedHeaderTotal', 'checkoutChangeSection',
      'checkoutChangeValue', 'checkoutCashReceived'
    ];
    commonIds.forEach(id => this.byId(id));
    this._initialized = true;
  }
};

// Initialize cache after DOM ready
setTimeout(() => DOMCache.init(), 100);

const kAvail = document.getElementById('kAvail');
const kAvgAsk = document.getElementById('kAvgAsk');
const kCartCount = document.getElementById('kCartCount');
const kCartTotal = document.getElementById('kCartTotal');

const cartBox = document.getElementById('cartBox');
const cartItemsMini = document.getElementById('cartItemsMini');
const cartEmpty = document.getElementById('cartEmpty');
const cartCount = document.getElementById('cartCount');
const cartModalCount = document.getElementById('cartModalCount');
// ⚠️ cName/cPhone اتشالوا من الماركب — فاضلين null للتوافق مع كود قديم.
// بيانات عميل الفاتورة المعلقة بتتنقل عبر _heldCustomerPending بدلهم.
const cName = document.getElementById('cName');
const cPhone = document.getElementById('cPhone');
let _heldCustomerPending = null;
const payMethod = document.getElementById('payMethod');
const discPct = document.getElementById('discPct');
const discVal = document.getElementById('discVal');
const sSubtotal = document.getElementById('sSubtotal');
const sDiscount = document.getElementById('sDiscount');
const sTotal = document.getElementById('sTotal');
const sSubtotalModal = document.getElementById('sSubtotalModal');
const sDiscountModal = document.getElementById('sDiscountModal');
const sTotalModal = document.getElementById('sTotalModal');

const btnClear = document.getElementById('btnClear');
// ⚠️ btnCheckout مش موجود في pos.html (الزر الفعلي btnOpenCart) — دايمًا null،
// والمراجع الباقية له null-safe. متضيفش كود جديد يعتمد عليه.
const btnCheckout = document.getElementById('btnCheckout');
const btnOpenCart = document.getElementById('btnOpenCart');
const btnHold = document.getElementById('btnHold');
const btnLoadHeld = document.getElementById('btnLoadHeld');
const btnPrint = document.getElementById('btnPrint');
const btnPrintModal = document.getElementById('btnPrintModal');
const cartModal = document.getElementById('cartModal');

// ===== State =====
let pool = [];       // أجهزة متاحة من السيرفر
let isInitialLoad = true; // حالة التحميل الأولي
let cart = [];       // [{id, label, ask, price, cost}]
let lastSearch = { imeiOrModel: '', condition: '' };
let isLoading = false;

// ═══════════════════════════════════════════════════════════════
// 🏢 الفروع في نقطة البيع — «عرض بس، مش بيع»
// ═══════════════════════════════════════════════════════════════
// مبدّل النطاق عام (localStorage) وبيتحقن في **كل** GET من
// user-controls.js — يعني لما الإدارة تبدّل على «كل الفروع مجمّعة»
// بحث الأصناف في نقطة البيع بيرجّع مخزون الفروع التانية كمان.
//
// ده مقصود للاطلاع (تعرف طنطا عندها الصنف ولا لأ)، بس **البيع منه
// ممنوع**: المخزون مايتخصمش من فرع تاني. القاعدة في القاعدة نفسها
// (حارس M141 بيرفض الكتابة على صف فرع تاني) — والحارس هنا عشان
// المستخدم يعرف السبب قبل ما يوصل للدفع، بدل رسالة خطأ غامضة.
//
// ⚠️ ده **حارس** مش عرض: مايتبعش نطاق الرؤية. مهما كان المعروض،
// البيع من فرع الجهاز وبس.
let myBranchId = null;                  // فرع الجهاز — بيتقرا مرة
const branchNames = new Map();          // id → اسم الفرع (للشارة)

async function loadBranchContext() {
  try {
    const r = await fetch('elos-db://branch-scopes');
    const d = await r.json();
    if (d && d.current != null) myBranchId = Number(d.current);
    (d && d.options || []).forEach(o => {
      if (o.value !== 'all') branchNames.set(Number(o.value), String(o.label).replace(' (الرئيسي)', ''));
    });
  } catch (_) { /* الفرع مش معروف → الحارس بيسيب الأمور تعدي زي الأول */ }
}

// صنف من فرع تاني؟ (لو فرعي مش معروف أو الصنف بلا فرع → لأ، عشان
// مانكسرش تركيبة عميل بجهاز واحد)
function isForeignItem(item) {
  const b = item && item.branch_id;
  return !!(myBranchId && b && Number(b) !== myBranchId);
}

// شارة الفرع — بتبان على أصناف الفروع التانية بس (اللي فرعك مالوش
// شارة، زي باقي الصفحات: الشارة معلومة فرق مش تكرار)
function foreignBranchChip(item) {
  if (!isForeignItem(item)) return '';
  const name = branchNames.get(Number(item.branch_id)) || `فرع ${item.branch_id}`;
  return '<span class="branch-chip" title="مخزون فرع تاني — للعرض بس، مايتباعش من هنا">' +
         escapeHtml(name) + '</span>';
}

// الحارس: بيرجّع true لو الإضافة مرفوضة (وبيوضّح السبب)
function blockForeignAdd(item) {
  if (!isForeignItem(item)) return false;
  const name = branchNames.get(Number(item.branch_id)) || `فرع ${item.branch_id}`;
  showToast(`🏢 الصنف ده مخزون ${name} — للعرض بس. البيع من مخزون فرعك.`, 'warning', 4000);
  return true;
}

// ═══════════════════════════════════════════════════════════════
// 🎯 EVENT DELEGATION MANAGER - منع تسريب الذاكرة
// ═══════════════════════════════════════════════════════════════
const EventManager = {
  // تخزين الـ handlers المسجلة
  _handlers: new Map(),

  // تسجيل handler جديد (يشيل القديم لو موجود)
  register(element, event, handler, key) {
    if (!element) return;

    const handlerKey = `${key}_${event}`;

    // إزالة الـ handler القديم لو موجود
    if (this._handlers.has(handlerKey)) {
      const oldHandler = this._handlers.get(handlerKey);
      element.removeEventListener(event, oldHandler);
    }

    // تسجيل الـ handler الجديد
    element.addEventListener(event, handler);
    this._handlers.set(handlerKey, handler);
  },

  // إزالة handler معين
  unregister(element, event, key) {
    if (!element) return;

    const handlerKey = `${key}_${event}`;
    if (this._handlers.has(handlerKey)) {
      const handler = this._handlers.get(handlerKey);
      element.removeEventListener(event, handler);
      this._handlers.delete(handlerKey);
    }
  },

  // تنظيف كل الـ handlers
  cleanup() {
    this._handlers.clear();
  }
};

// ═══════════════════════════════════════════════════════════════
// 🛒 CART EVENT DELEGATION - تسجيل مرة واحدة فقط
// ═══════════════════════════════════════════════════════════════
let cartEventsInitialized = false;
let cardsEventsInitialized = false;

function initCartEventDelegation() {
  if (cartEventsInitialized || !cartBox) return;

  // Click events (remove, add accessory, etc.)
  EventManager.register(cartBox, 'click', handleCartClick, 'cartBox');

  // Input events (price, discount changes)
  EventManager.register(cartBox, 'input', handleCartInput, 'cartBox');

  // Change events (select changes)
  EventManager.register(cartBox, 'change', handleCartChange, 'cartBox');

  cartEventsInitialized = true;
  Logger.log('✅ Cart event delegation initialized');
}

// Event delegation للـ device cards
function initCardsEventDelegation() {
  if (cardsEventsInitialized || !cards) return;

  EventManager.register(cards, 'click', handleCardClick, 'cards');
  cardsEventsInitialized = true;
  Logger.log('✅ Cards event delegation initialized');
}

// 🔴 الضغطة الواحدة كانت بتعمل **حاجتين**: تثبّت الرقم المكتوب في خانة
//    الكمية (الخروج من الخانة بيطلق `change`) وتضيف واحدة كمان لأن الكليك
//    وصل للكارت. الكاشير يكتب 5 ويدوس على الكارت فيلاقي 6.
//
//    بنعلّم وقت `mousedown` أنهي كارت كان فيه خانة كمية شغّالة. الضغطة
//    اللي بتخرج من الخانة دي = «تثبيت» مش «إضافة».
//    والعلامة على **الكارت نفسه** مش عامة: لو دست على كارت **تاني** وإنت
//    كاتب في الأول، ده إضافة حقيقية ولازم تشتغل.
const POS_CARD_SELECTOR = '.device-card, .card.accessory, .accessory-card, .card.repair-part';
let _qtyCommitCard = null;
document.addEventListener('mousedown', (e) => {
  const active = document.activeElement;
  _qtyCommitCard = (active && active.classList && active.classList.contains('qty-input')
                    && e.target && e.target.closest && !e.target.closest('.qty-input'))
    ? active.closest(POS_CARD_SELECTOR)
    : null;
}, true);

// Handler للضغط على الـ cards
function handleCardClick(e) {
  // تجاهل الضغط على أزرار الكمية
  if (e.target.closest('.qty-btn, .qty-input')) return;

  const card = e.target.closest(POS_CARD_SELECTOR);
  if (!card) return;

  // الضغطة دي خرجت من خانة كمية **في نفس الكارت** → تثبيت بس
  if (_qtyCommitCard && _qtyCommitCard === card) { _qtyCommitCard = null; return; }
  _qtyCommitCard = null;

  // كارت مجمّع: مفيش جهاز واحد نضيفه — نفتح مودال اختيار القطعة (الـIMEI)
  if (card.classList.contains('device-group-card')) {
    try {
      openDeviceGroupPicker(card.dataset.group);
    } catch (err) {
      // فشل صامت هنا معناه إن الكاشير بيدوس ومفيش أي رد فعل — يبقى
      // الفيتشر «مش شغالة» من غير أي دليل. الخطأ لازم يبان.
      Logger.error('[POS] فشل فتح مودال اختيار القطعة:', err);
      showToast('حصلت مشكلة في فتح اختيار القطعة: ' + (err?.message || err), 'error', 6000);
    }
    return;
  }

  const deviceId = card.dataset.id;
  if (!deviceId) return;

  // البحث في الـ pool المناسب
  if (card.classList.contains('accessory') || card.classList.contains('accessory-card')) {
    // للإكسسوارات: زيادة الكمية بـ 1
    changeAccessoryQty(Number(deviceId), 1);
  } else if (card.classList.contains('repair-part')) {
    // لقطع الغيار: زيادة الكمية بـ 1
    changeRepairPartQty(Number(deviceId), 1);
  } else {
    const device = pool.find(d => d.id === Number(deviceId));
    if (device) addToCart(device);
  }
}

// ===== Load Cart from localStorage =====
(function loadCartFromStorage() {
  try {
    const saved = localStorage.getItem('elos-pos-cart');
    if (saved) {
      const savedCart = JSON.parse(saved);
      if (Array.isArray(savedCart) && savedCart.length > 0) {
        cart = savedCart;
        Logger.log('🛒 Loaded cart from storage:', cart.length, 'items');
        // Clear localStorage after loading
        localStorage.removeItem('elos-pos-cart');
      }
    }
  } catch (e) {
    Logger.error('Error loading cart from storage:', e);
  }
})();

// ═══════════════════════════════════════════════════════════════
// 🔍 SEARCH FUNCTION - Optimized
// ═══════════════════════════════════════════════════════════════

async function search() {
  if (isLoading) return;
  isLoading = true;

  // Loading states
  UILoader.inputLoading(q, true);
  UILoader.buttonLoading(btnFind, true);
  showSearchLoading();

  const searchTerm = (q?.value || '').trim();
  const condition = cond?.value || '';

  try {
    await loadPosMainWarehouses();
    const params = new URLSearchParams();

    // Optimized: Brand Index Map for O(1) lookup — المصدر الموحد POS_BRAND_KEYWORDS
    const BRAND_INDEX = POS_BRAND_KEYWORDS;
    const searchLower = searchTerm.toLowerCase();
    const isBuiltinBrand = BRAND_INDEX.has(searchLower);
    // 🏷️ شركة مخصصة (اتكتبت تحت "أخرى" وليها زر فلتر) — بنفلتر بالـtype بالظبط
    const isCustomBrand = !isBuiltinBrand && isPosCustomBrand(searchTerm);
    const isTypeBrand = isBuiltinBrand || isCustomBrand;

    if (searchTerm) {
      if (isTypeBrand) {
        // ✅ Search by type/brand مباشرة
        params.set('type', searchTerm);
      } else {
        // Search by IMEI or model
        params.set('imei', searchTerm);
      }
    }

    if (condition) params.set('condition', condition);
    params.set('status', 'in_stock');
    params.set('limit', '100000'); // ⚠️ limit صريح: الراوت من غيره بيقصّ عند 500 بصمت (م0 — docs/device-qty-plan.md)

    // ✨ Smart Cache - Check cache first for empty search
    const cacheKey = `inventory_${params.toString()}`;
    let devices = null;

    if (!searchTerm && !condition) {
      // Try to get from cache for full inventory
      devices = SmartCache.get(cacheKey);
    }

    if (!devices) {
      // Fetch from API
      const res = await fetch(`elos-db://inventory?${params.toString()}`);
      if (!res.ok) throw new Error(await res.text());

      devices = await res.json();
      devices = filterToMainWarehouse(devices, posMainWarehouses.devicesId);

      // Cache full inventory results
      if (!searchTerm && !condition) {
        SmartCache.set(cacheKey, devices);
      }
    } else {
      devices = filterToMainWarehouse(devices, posMainWarehouses.devicesId);
    }
    
    // Optimized: Brand filtering using BRAND_INDEX Map
    if (searchTerm && isBuiltinBrand) {
      const brandKeywords = BRAND_INDEX.get(searchLower) || [];
      devices = devices.filter(d => {
        const type = (d.type || '').toLowerCase();
        const model = (d.model || '').toLowerCase();
        // O(k) where k is small (2-3 keywords per brand)
        return brandKeywords.some(keyword =>
          type.includes(keyword) || model.includes(keyword)
        );
      });
    }

    // 🏷️ الشركة المخصصة: مطابقة الـtype بالظبط (الاسم اتكتب يدوي فمفيش keywords)
    if (searchTerm && isCustomBrand) {
      devices = devices.filter(d => (d.type || '').trim().toLowerCase() === searchLower);
    }

    // Handle "other" brand filter separately
    if (searchLower === 'other') {
      const allKnownBrands = Array.from(BRAND_INDEX.values()).flat();
      // الشركات المخصصة ليها أزرارها — منعرضهاش تاني تحت "أخرى"
      const customTypes = new Set(posCustomBrands.map(b => b.toLowerCase()));
      devices = devices.filter(d => {
        const type = (d.type || '').trim().toLowerCase();
        const model = (d.model || '').toLowerCase();
        if (customTypes.has(type)) return false;
        return !allKnownBrands.some(brand =>
          type.includes(brand) || model.includes(brand)
        );
      });
    }
    
    // If searching by text (not brand), also search in model
    if (searchTerm && !isTypeBrand) {
      const searchLower = searchTerm.toLowerCase();
      devices = devices.filter(d => {
        const imei1 = (d.imei1 || '').toLowerCase();
        const imei2 = (d.imei2 || '').toLowerCase();
        const model = (d.model || '').toLowerCase();
        const source = (d.source || '').toLowerCase();
        const color = (d.color || '').toLowerCase();
        const shortCode = String(d.short_code || '').trim();
        const shortCodeLower = shortCode.toLowerCase();
        // ✅ البحث في short_code مع دعم padding (1001 أو 00001001)
        const shortCodePadded = shortCode.padStart(4, '0').toLowerCase();
        const searchPadded = searchTerm.padStart(4, '0').toLowerCase();

        return imei1.includes(searchLower) ||
               imei2.includes(searchLower) ||
               model.includes(searchLower) ||
               source.includes(searchLower) ||
               color.includes(searchLower) ||
               shortCodeLower === searchLower ||
               shortCodePadded === searchLower ||
               shortCodeLower === searchPadded ||
               shortCodePadded === searchPadded;
      });
    }
    
    pool = devices;
    
    // Filter out already in cart (only device items)
    const cartDeviceIds = new Set(cart.filter(c => c.type !== 'accessory').map(c => c.id));
    pool = pool.filter(d => !cartDeviceIds.has(d.id));
    
    // Mark initial load as complete
    isInitialLoad = false;
    
    // Update devices count in tab
    updateDevicesCount(pool.length);
    
    // Update KPIs
    updateKPIs();
    
    // Render cards
    renderCards();
    
  } catch (error) {
    Logger.error('Search error:', error);
    showToast('خطأ في البحث: ' + translateError(error.message), 'error');
    pool = [];
    isInitialLoad = false; // تم التحميل (حتى لو فشل)
    renderCards();
  } finally {
    hideSearchLoading();
    UILoader.inputLoading(q, false);
    UILoader.buttonLoading(btnFind, false);
    isLoading = false;
  }
}

// Smart search - switches between devices, accessories, and repair parts based on current store
async function smartSearch() {
  if (currentStore === 'accessories') {
    await searchAccessories();
  } else if (currentStore === 'repair_parts') {
    await searchRepairParts();
  } else {
    await search();
  }
}

// Debounced search for input
const debouncedSearch = debounce(smartSearch, DEBOUNCE_DELAY);

// ═══════════════════════════════════════════════════════════════
// 📊 UPDATE KPIs
// ═══════════════════════════════════════════════════════════════

function updateKPIs() {
  PerfMonitor.start('updateKPIs');
  // Available devices
  if (kAvail) {
    // إذا كان التحميل الأولي ولم يتم تحميل البيانات بعد، نعرض "..."
    if (isInitialLoad && pool.length === 0) {
      kAvail.textContent = '...';
    } else {
      kAvail.textContent = pool.length;
      isInitialLoad = false; // تم التحميل الأولي
    }
  }
  
  // Average price
  if (kAvgAsk) {
    const avg = pool.length > 0 
      ? sum(pool, 'expected_price') / pool.length 
      : 0;
    kAvgAsk.textContent = fmt(avg);
  }
  
  // Cart count (including accessory quantities)
  const totalItems = cart.reduce((sum, item) => {
    return sum + (item.type === 'accessory' ? item.qty : 1);
  }, 0);
  if (kCartCount) kCartCount.textContent = totalItems;
  
  // Cart total
  if (kCartTotal) kCartTotal.textContent = fmt(sum(cart, 'price'));
  PerfMonitor.end('updateKPIs');
}

// ═══════════════════════════════════════════════════════════════
// 🎴 RENDER CARDS - Optimized with DocumentFragment
// ═══════════════════════════════════════════════════════════════

// عناصر العرض الحالية في جريد الأجهزة — كل عنصر إما جهاز مفرد أو مجموعة
// متشابهة. الترقيم (MAX_VISIBLE_CARDS / «تحميل المزيد») بقى عليها،
// أما pool نفسه فبيفضل **وحدات** عشان الـKPIs والبحث والسكان مايتأثروش.
let cardEntries = [];

function renderCardEntry(entry, index) {
  return entry.single ? createDeviceCard(entry.device, index) : createDeviceGroupCard(entry, index);
}

// عدد الأجهزة (مش الكروت) الفاضلة — زرار «تحميل المزيد» لازم يفضل يقول
// رقم يفهمه صاحب المحل، مش عدد كروت مجمّعة
function remainingUnitsFrom(startIdx) {
  let n = 0;
  for (let i = startIdx; i < cardEntries.length; i++) n += entryUnitCount(cardEntries[i]);
  return n;
}

function buildLoadMoreBtn(remainingUnits) {
  const btn = document.createElement('button');
  btn.className = 'load-more-btn';
  btn.style.cssText = `
      width: 100%;
      padding: 16px 24px;
      margin-top: 12px;
      background: linear-gradient(135deg, var(--brand) 0%, var(--purple) 100%);
      border: none;
      border-radius: 12px;
      color: white;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      transition: all 0.3s ease;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    `;
  btn.innerHTML = `
      <span>📦</span>
      تحميل المزيد (${remainingUnits} جهاز إضافي)
    `;
  btn.onclick = () => loadMoreCards();
  return btn;
}

function renderCards() {
  PerfMonitor.start('renderCards');
  if (!cards) {
    PerfMonitor.end('renderCards');
    return;
  }

  cardEntries = buildCardEntries(pool);

  if (cardEntries.length === 0) {
    cards.innerHTML = '';
    if (empty) empty.style.display = 'block';
    refreshDeviceGroupPicker();
    PerfMonitor.end('renderCards');
    return;
  }

  if (empty) empty.style.display = 'none';

  // Reset visible count on new search
  currentVisibleCount = MAX_VISIBLE_CARDS;

  // Use DocumentFragment for better performance
  const fragment = document.createDocumentFragment();

  cardEntries.slice(0, MAX_VISIBLE_CARDS).forEach((entry, index) => {
    fragment.appendChild(renderCardEntry(entry, index));
  });

  cards.innerHTML = '';
  cards.appendChild(fragment);

  // تسجيل event delegation مرة واحدة
  initCardsEventDelegation();

  // Show "Load More" button if truncated
  if (cardEntries.length > MAX_VISIBLE_CARDS) {
    cards.appendChild(buildLoadMoreBtn(remainingUnitsFrom(MAX_VISIBLE_CARDS)));
  }

  // مودال اختيار القطعة (لو مفتوح) لازم يتحدّث مع الجريد — بيعة أو سكان
  // أو بحث جديد بيغيّروا الـpool، والمودال ماينفعش يفضل بقايمة قديمة
  refreshDeviceGroupPicker();
  PerfMonitor.end('renderCards');
}

// Load more cards function
let currentVisibleCount = MAX_VISIBLE_CARDS;

function loadMoreCards() {
  if (!cards) return;

  const nextBatch = cardEntries.slice(currentVisibleCount, currentVisibleCount + LAZY_LOAD_BATCH);
  if (nextBatch.length === 0) return;

  const fragment = document.createDocumentFragment();
  let loadedUnits = 0;

  nextBatch.forEach((entry, index) => {
    fragment.appendChild(renderCardEntry(entry, currentVisibleCount + index));
    loadedUnits += entryUnitCount(entry);
  });

  // Remove load more button
  const loadMoreBtn = cards.querySelector('.load-more-btn');
  if (loadMoreBtn) loadMoreBtn.remove();

  cards.appendChild(fragment);
  currentVisibleCount += nextBatch.length;

  // Add new load more button if there are more items
  if (currentVisibleCount < cardEntries.length) {
    cards.appendChild(buildLoadMoreBtn(remainingUnitsFrom(currentVisibleCount)));
  }

  SoundFX.play('success');
  showToast(`تم تحميل ${loadedUnits} جهاز`, 'success');
}

// ===== Infinite Scroll Implementation =====
let infiniteScrollObserver = null;

function setupInfiniteScroll() {
  // Cleanup previous observer
  if (infiniteScrollObserver) {
    infiniteScrollObserver.disconnect();
  }

  const loadMoreBtn = cards?.querySelector('.load-more-btn');
  if (!loadMoreBtn) return;

  // Use Intersection Observer for efficient scroll detection
  infiniteScrollObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting && currentVisibleCount < cardEntries.length) {
        loadMoreCards();
        // Re-setup observer for new button
        setTimeout(setupInfiniteScroll, 100);
      }
    });
  }, {
    root: null,
    rootMargin: '200px', // Start loading 200px before reaching the button
    threshold: 0.1
  });

  infiniteScrollObserver.observe(loadMoreBtn);
}

// Call setupInfiniteScroll after renderCards
const originalRenderCards = renderCards;
renderCards = function() {
  originalRenderCards();
  // Setup infinite scroll after cards are rendered
  setTimeout(setupInfiniteScroll, 50);
};

function createDeviceCard(device, index) {
  const card = document.createElement('div');
  card.className = 'card device-card';
  card.dataset.id = device.id;
  card.style.animationDelay = `${index * 0.03}s`;
  card.style.cursor = 'pointer';
  
  // اسم الشركة والعنوان — المصدر الموحد (نفس الحسبة في الكارت المجمّع والسلة)
  const brand = posDeviceBrand(device);
  const isApple = brand === 'Apple' || device.type === 'Apple';
  const displayTitle = posDeviceTitle(device, brand);

  // Condition badge
  const conditionLabels = {
    new: 'جديد',
    like_new: 'كالجديد',
    used: 'مستعمل',
    faulty: 'عاطل'
  };
  
  // Battery display - only for Apple devices
  let batteryHtml = '';
  if (isApple) {
    let batteryValue = device.battery_health;
    // If new device and no battery value, show 100%
    if (device.condition === 'new' && (!batteryValue || batteryValue === 0)) {
      batteryValue = 100;
    }
    if (batteryValue) {
      // Color based on battery health
      let batteryColor = '#ef4444'; // red
      if (batteryValue >= 80) batteryColor = '#10b981'; // green
      else if (batteryValue >= 60) batteryColor = '#f59e0b'; // yellow
      
      batteryHtml = `<span class="card-detail" style="color: ${batteryColor};">🔋 ${batteryValue}%</span>`;
    }
    // 🔁 دورات الشحن (M187) — بتتسجّل لأبل المستعمل بس
    const cyc = Number(device.battery_cycles);
    if (device.battery_cycles != null && device.battery_cycles !== '' && Number.isFinite(cyc) && cyc > 0) {
      batteryHtml += `<span class="card-detail">🔁 ${Math.round(cyc)} دورة</span>`;
    }
  }
  
  // Color display
  let colorHtml = '';
  if (device.color) {
    colorHtml = `<span class="card-detail" style="color: var(--purple);">🎨 ${device.color}</span>`;
  }
  
  // IMEI display — آخر 6 أرقام بس (الكامل في tooltip). البحث والسكان على
  // الداتا نفسها مش نص الكارت فمفيش تأثير عليهم
  const shortImei = (v) => {
    const s = String(v);
    return s.length > 6 ? `…${s.slice(-6)}` : s;
  };
  let imeiHtml = '';
  // 🧵 أيقونة المسلسل: 📱 للموبايل زي ما هي، 🔢 لأي نشاط تاني
  const serialIco = window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() !== 'phones' ? '🔢' : '📱';
  if (device.imei1) {
    imeiHtml = `<span class="card-detail" title="${escapeHtml(device.imei1)}" style="font-family: monospace; font-size: calc(10px * var(--font-scale, 1));">${serialIco} ${escapeHtml(shortImei(device.imei1))}</span>`;
    if (device.imei2) {
      imeiHtml += `<span class="card-detail" title="${escapeHtml(device.imei2)}" style="font-family: monospace; font-size: calc(10px * var(--font-scale, 1));">${serialIco} ${escapeHtml(shortImei(device.imei2))}</span>`;
    }
  }
  
  // Source display — الترجمة من js/device-source.js (مصدر واحد لكل الصفحات).
  // ❌ كانت خريطة محلية بتترجم purchase → «شراء من زبون» وهي أصلاً «فاتورة
  //    مشتريات من مورد»، فكل الأجهزة كانت بتبان كإنها متشتراة من زباين.
  let sourceHtml = '';
  if (device.source || device.source_name) {
    const srcLabel = typeof window.deviceSourceLabel === 'function'
      ? window.deviceSourceLabel(device.source, { name: device.source_name })
      : String(device.source || device.source_name || '');
    if (srcLabel) {
      sourceHtml = `<span class="card-detail" style="color: var(--cyan);">🏪 ${escapeHtml(srcLabel)}</span>`;
    }
  }
  
  // Has box indicator
  let boxHtml = '';
  if (device.has_box === 1 || device.has_box === true) {
    boxHtml = `<span class="card-detail" style="color: var(--success);">📦</span>`;
  }
  
  // Cost display for profit calculation — السعر حسب وضع التسعير (قطاعي/جملة)
  const price = posUnitPrice(device, 'device');
  const hasWholesalePrice = Number(device.wholesale_price) > 0;
  const inWholesaleMode = posPriceMode === 'wholesale';
  const priceLabel = (inWholesaleMode && hasWholesalePrice) ? 'سعر الجملة' : 'السعر المتوقع';
  // في وضع الجملة: بادج برتقالي لسعر الجملة الحقيقي (نفس لغة بادج «التسعير: جملة»)،
  // ورمادي + تحذير للجهاز اللي ملوش سعر جملة وواقع على المتوقع — الفرق يتشاف فوراً
  const priceClass = inWholesaleMode ? (hasWholesalePrice ? ' card-price--wholesale' : ' card-price--fallback') : '';
  const tax = Number(device.ntra_tax || 0);
  
  // Tax display
  let taxHtml = '';
  if (tax > 0) {
    taxHtml = `
      <div class="card-tax">
        <span class="tax-label">💵 الضريبة</span>
        <span class="tax-value">${fmt(tax)}</span>
      </div>
    `;
  }
  
  card.innerHTML = `
    <div class="card-content">
      <div class="card-header">
        <div class="card-title">${escapeHtml(displayTitle)}${foreignBranchChip(device)}</div>
        <span class="card-badge badge-${escapeHtml(device.condition)}">${escapeHtml(conditionLabels[device.condition] || device.condition)}</span>
      </div>
      <div class="card-details">
        ${device.storage ? `<span class="card-detail">${escapeHtml(device.storage)}</span>` : ''}
        ${device.ram ? `<span class="card-detail">${escapeHtml(device.ram)}</span>` : ''}
        ${device.machine_category ? `<span class="card-detail">🧵 ${escapeHtml(device.machine_category)}</span>` : ''}
        ${device.thread_count ? `<span class="card-detail">${escapeHtml(String(device.thread_count))} خيوط</span>` : ''}
        ${device.power_type ? `<span class="card-detail">⚡ ${escapeHtml(device.power_type)}</span>` : ''}
        ${colorHtml}
        ${batteryHtml}
        ${boxHtml}
      </div>
      <div class="card-details" style="margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.05);">
        ${imeiHtml}
        ${sourceHtml}
      </div>
      ${taxHtml}
      <div class="card-price${priceClass}">
        <span class="price-label">${priceLabel}${inWholesaleMode && !hasWholesalePrice ? ' ⚠️' : ''}</span>
        ${price > 0
          ? `<span class="price-value">${fmt(price)}</span>`
          : `<span class="price-value price-value--none">بدون سعر</span>`}
      </div>
    </div>
  `;

  // Event delegation بدل addEventListener على كل card
  // الـ click handler موجود في handleCardClick

  return card;
}

// إعدادات العرض بتتقرا من كاش `appSettings` في localStorage، والكاش ده
// **مش** مصدر حقيقي: على جهاز جديد أو بعد استعادة بيبقى فاضي، فالإعداد
// المتسجّل في الداتا بيز يفضل «مش شغال» من غير سبب ظاهر لصاحب المحل.
// فبنسحب من قاعدة البيانات ونعيد الرسم لو الكاش كان مختلف.
async function hydratePosDisplaySettings() {
  try {
    const res = await fetch('elos-db://settings');
    if (!res.ok) return;
    const data = await res.json();
    const srv = (data && data.settings) || data;
    if (!srv || typeof srv !== 'object') return;

    const local = JSON.parse(localStorage.getItem('appSettings') || '{}');
    let changed = false;
    ['posGroupDevices', 'wholesaleEnabled', 'deviceQtyMode', 'posSellerPick'].forEach((k) => {
      if (srv[k] === undefined || srv[k] === null || srv[k] === '') return;
      if (String(local[k]) !== String(srv[k])) { local[k] = srv[k]; changed = true; }
    });
    if (!changed) return;

    localStorage.setItem('appSettings', JSON.stringify(local));
    Logger.log('[POS] ⚙️ display settings hydrated from DB');
    if (typeof applyWholesaleSetting === 'function') applyWholesaleSetting();
    if (currentStore === 'devices' && typeof renderCards === 'function') renderCards();
  } catch (_) { /* الإعداد مش سبب لكسر فتح الصفحة */ }
}

// ═══════════════════════════════════════════════════════════════
// 📦 كارت المجموعة — كل الأجهزة المتشابهة في كارت واحد
//    مافيهوش IMEI ولا سعر واحد ثابت: الاتنين بيتحددوا في مودال الاختيار
// ═══════════════════════════════════════════════════════════════
function createDeviceGroupCard(group, index) {
  const units = group.units;
  const sample = units[0];

  const card = document.createElement('div');
  // device-card متسيبة عشان ستايلات اللايت مود والهوفر تشتغل زي الكارت العادي
  card.className = 'card device-card device-group-card';
  card.dataset.group = group.key;
  card.style.animationDelay = `${index * 0.03}s`;
  card.style.cursor = 'pointer';

  const brand = posDeviceBrand(sample);
  const isApple = brand === 'Apple' || sample.type === 'Apple';
  const displayTitle = posDeviceTitle(sample, brand);

  const conditionLabels = POS_CONDITION_LABELS;

  // 🔴 الحالة برّه المفتاح دلوقتي، فالمجموعة ممكن تخلط جديد ومستعمل.
  //    بادج بحالة العينة كان هيقول «جديد» على مجموعة نصها مستعمل —
  //    ده تضليل مباشر للكاشير، فبنعرض بادج محايد لما تختلف.
  const conds = [...new Set(units.map(u => String(u.condition || '').trim()).filter(Boolean))];
  const badgeHtml = conds.length === 1
    ? `<span class="card-badge badge-${escapeHtml(conds[0])}">${escapeHtml(conditionLabels[conds[0]] || conds[0])}</span>`
    : `<span class="card-badge badge-mixed" title="${escapeHtml(conds.map(c => conditionLabels[c] || c).join('، '))}">حالات مختلفة</span>`;

  // المساحة كمان برّه المفتاح — نفس القاعدة: موحّدة تتعرض، مختلفة تتلخّص
  const storages = [...new Set(units.map(u => String(u.storage || '').trim()).filter(Boolean))];
  let storageHtml = '';
  if (storages.length === 1 && units.every(u => String(u.storage || '').trim())) {
    storageHtml = `<span class="card-detail">${escapeHtml(storages[0])}</span>`;
  } else if (storages.length >= 1) {
    const all = storages.join('، ');
    const label = storages.length <= 3 ? all : arStorages(storages.length);
    storageHtml = `<span class="card-detail" title="${escapeHtml(all)}">💾 ${escapeHtml(label)}</span>`;
  }

  // الألوان — أهم فرق جوه المجموعة (اللون برّه مفتاح التجميع بقرار صريح)
  // فبيبان على وش الكارت عشان الكاشير يعرف عنده إيه من غير ما يفتح
  const colors = [...new Set(units.map(u => String(u.color || '').trim()).filter(Boolean))];
  let colorHtml = '';
  if (colors.length === 1) {
    colorHtml = `<span class="card-detail" style="color: var(--purple);">🎨 ${escapeHtml(colors[0])}</span>`;
  } else if (colors.length > 1) {
    const all = colors.join('، ');
    const label = colors.length <= 3 ? `${arColors(colors.length)}: ${all}` : arColors(colors.length);
    colorHtml = `<span class="card-detail" title="${escapeHtml(all)}" style="color: var(--purple);">🎨 ${escapeHtml(label)}</span>`;
  }

  // البطارية مدى مش رقم واحد (الأجهزة المستعملة بتختلف)
  let batteryHtml = '';
  if (isApple) {
    const vals = units.map(u => {
      let b = Number(u.battery_health || 0);
      if (!b && u.condition === 'new') b = 100;
      return b;
    }).filter(b => b > 0);
    if (vals.length) {
      const mn = Math.min(...vals), mx = Math.max(...vals);
      const color = mn >= 80 ? '#10b981' : (mn >= 60 ? '#f59e0b' : '#ef4444');
      batteryHtml = `<span class="card-detail" style="color: ${color};">🔋 ${mn === mx ? mn + '%' : mn + '% – ' + mx + '%'}</span>`;
    }
  }

  // الرام: بتتحسب على كل الوحدات مش على العينة — عرض رام العينة على
  // مجموعة نصها من غير رام كان هيبقى معلومة غلط
  const rams = [...new Set(units.map(u => String(u.ram || '').trim()).filter(Boolean))];
  let ramHtml = '';
  if (rams.length === 1 && units.every(u => String(u.ram || '').trim())) {
    ramHtml = `<span class="card-detail">${escapeHtml(rams[0])}</span>`;
  } else if (rams.length >= 1) {
    ramHtml = `<span class="card-detail" title="${escapeHtml(rams.join('، '))}">🧠 رام مختلفة</span>`;
  }

  const boxCount = units.filter(u => u.has_box === 1 || u.has_box === true).length;
  const boxHtml = boxCount > 0
    ? `<span class="card-detail" style="color: var(--success);">📦 ${boxCount === units.length ? 'الكل بالكرتونة' : boxCount + ' بالكرتونة'}</span>`
    : '';

  // 🔴 السعر: مدى حقيقي مش رقم واحد. رقم واحد على كارت فيه أسعار
  //    مختلفة معناه إن الكاشير هيقول للزبون سعر غلط.
  const info = deviceGroupPriceInfo(units);
  const inWholesaleMode = posPriceMode === 'wholesale';
  const priceLabel = (inWholesaleMode && info.anyWholesale) ? 'سعر الجملة' : 'السعر المتوقع';
  const priceClass = inWholesaleMode ? (info.allWholesale ? ' card-price--wholesale' : ' card-price--fallback') : '';

  let priceValueHtml;
  if (info.pricedCount === 0) {
    priceValueHtml = `<span class="price-value price-value--none">بدون سعر</span>`;
  } else if (info.max > info.min) {
    // الأطراف الصحيحة من غير .00 — المدى بالكسور كان بيطلع برّه الكارت
    // مع إعداد «الخط الضخم». مفيش تقريب: الكسر بيفضل لو موجود.
    const edge = (v) => Number.isInteger(v) ? fmt(v, 0) : fmt(v);
    priceValueHtml = `<span class="price-value price-value--range" title="أسعار القطع مختلفة — السعر بيتحدد لما تختار القطعة">${edge(info.min)} – ${edge(info.max)}</span>`;
  } else {
    priceValueHtml = `<span class="price-value">${fmt(info.min)}</span>`;
  }

  const unpricedNote = info.unpricedCount > 0
    ? `<div class="group-warn">⚠️ ${arPieces(info.unpricedCount)} من غير سعر</div>`
    : '';

  // الكليك على الكارت نفسه بـclosure على المفتاح — مش معتمد على
  // `dataset.group` ولا على التفويض العام. ده المسار اللي **مايفشلش**.
  card.addEventListener('click', (e) => {
    e.stopPropagation();   // عشان handleCardClick مايعيدش نفس الشغل
    try {
      openDeviceGroupPicker(group.key);
    } catch (err) {
      Logger.error('[POS] فشل فتح مودال اختيار القطعة:', err);
      showToast('حصلت مشكلة في فتح اختيار القطعة: ' + (err?.message || err), 'error', 6000);
    }
  });

  card.innerHTML = `
    <div class="card-content">
      <div class="card-header">
        <div class="card-title">${escapeHtml(displayTitle)}${foreignBranchChip(sample)}</div>
        ${badgeHtml}
      </div>
      <div class="group-bar">
        <span class="group-count">📱 متاح ${arPieces(units.length)}</span>
        <span class="group-hint">اضغط لاختيار الـIMEI</span>
      </div>
      <div class="card-details">
        ${storageHtml}
        ${ramHtml}
        ${colorHtml}
        ${batteryHtml}
        ${boxHtml}
      </div>
      ${unpricedNote}
      <div class="card-price${priceClass}">
        <span class="price-label">${priceLabel}${inWholesaleMode && !info.allWholesale ? ' ⚠️' : ''}</span>
        ${priceValueHtml}
      </div>
    </div>
  `;

  return card;
}

// ═══════════════════════════════════════════════════════════════
// 📱 مودال اختيار القطعة (IMEI) من مجموعة أجهزة متشابهة
// ═══════════════════════════════════════════════════════════════
let deviceGroupPickerKey = null;

function openDeviceGroupPicker(key) {
  if (!key) {
    // كان `return` أعزل — يعني كليك من غير أي رد فعل ولا أي أثر في
    // الكونسول. أسوأ شكل للعطل: الفيتشر تبان «مش شغالة» بلا دليل.
    Logger.error('[POS] مفتاح المجموعة مفقود على الكارت');
    showToast('⚠️ تعذّر تحديد المجموعة — اعمل بحث تاني وجرّب', 'warning', 4000);
    return;
  }
  const units = deviceGroupUnits(key);

  if (units.length === 0) {
    showToast('مفيش قطع متاحة من الموديل ده', 'warning');
    renderCards();
    return;
  }
  // 🔢 وضع الكمية: مودال العدد بدل اختيار قطعة
  if (posQtyModeEnabled()) { openDeviceQtyPicker(key); return; }
  // قطعة واحدة فاضلة = إضافة مباشرة (مودال باختيار واحد = كليك ضايع)
  if (units.length === 1) { addToCart(units[0]); return; }

  document.getElementById('deviceGroupPicker')?.remove();
  deviceGroupPickerKey = key;

  const sample = units[0];
  const title = posDeviceTitle(sample, posDeviceBrand(sample));
  // مفيش مواصفة موحّدة تتحط في العنوان (المساحة والحالة بقوا ممكن
  // يختلفوا جوه المجموعة) — كل قطعة بتعرض مواصفاتها في صفها

  const modal = document.createElement('div');
  modal.id = 'deviceGroupPicker';
  modal.className = 'modal-overlay show active';
  // ⚠️ ModalSystem في الصفحة دي بيتعرّف على المودال المفتوح من
  //    `[style*="display: flex"]` مش من كلاس .show — من غير السطر ده
  //    المودال بيبقى «خفي» عن نظام المودالات الموحّد (حارس الـoverlays
  //    العالقة + Escape العام + closeAll).
  modal.style.display = 'flex';
  modal.innerHTML = `
    <div class="modal-container dgp-modal">
      <div class="dgp-header">
        <div class="dgp-head-text">
          <h3 class="dgp-title">${escapeHtml(title)}</h3>
          <p class="dgp-sub">اختار القطعة اللي هتتباع — كل صف قطعة بالـIMEI بتاعها</p>
        </div>
        <button type="button" class="dgp-close" onclick="closeDeviceGroupPicker()" title="إغلاق (Esc)">✕</button>
      </div>
      <div class="dgp-body" id="dgpBody"></div>
      <div class="dgp-footer">
        <span class="dgp-foot-note" id="dgpCount"></span>
        <button type="button" class="dgp-btn-close" onclick="closeDeviceGroupPicker()">إغلاق</button>
      </div>
    </div>
  `;

  // كليك برّه الصندوق = إغلاق — بشرط إن الضغط والإفلات الاتنين على
  // الغطاء نفسه. من غير الشرط ده الضغطة اللي فتحت المودال ممكن يتولّد
  // منها كليك تاني يقع على الغطاء (بعد ما غطّى الشاشة) فيقفله فورًا،
  // والنتيجة إن الكاشير يدوس ومايشوفش حاجة. وبيمنع كمان قفل المودال لو
  // المستخدم حدّد نص من جواه وسحب لبرّه.
  let overlayPressStarted = false;
  modal.addEventListener('mousedown', (e) => { overlayPressStarted = (e.target === modal); });
  modal.addEventListener('click', (e) => {
    if (e.target === modal && overlayPressStarted) closeDeviceGroupPicker();
    overlayPressStarted = false;
  });

  document.body.appendChild(modal);
  document.addEventListener('keydown', deviceGroupPickerEsc, true);
  renderDeviceGroupPickerBody(units);
  SoundFX.play('scan');   // بليب قصير — مش صوت الإضافة، لسه مافيش حاجة اتضافت
}

function deviceGroupPickerEsc(e) {
  if (e.key === 'Escape' && document.getElementById('deviceGroupPicker')) {
    e.stopPropagation();
    closeDeviceGroupPicker();
  }
}

function closeDeviceGroupPicker() {
  const el = document.getElementById('deviceGroupPicker');
  if (!el) { deviceGroupPickerKey = null; return; }
  el.remove();
  document.removeEventListener('keydown', deviceGroupPickerEsc, true);
  deviceGroupPickerKey = null;
  // كيبورد أولًا: رجّع التركيز لخانة البحث/السكان
  if (typeof focusSearch === 'function') focusSearch();
}

// بتتنده من renderCards — أي تغيير في الـpool (بيعة، سكان باركود، بحث
// جديد) بيتعكس على المودال فوراً، وأول ما القطع تخلص بيقفل لوحده.
// من غيرها المودال ممكن يفضل شايل قطعة اتباعت من ثانية.
function refreshDeviceGroupPicker() {
  if (!deviceGroupPickerKey) return;
  if (!document.getElementById('deviceGroupPicker')) { deviceGroupPickerKey = null; return; }
  const units = deviceGroupUnits(deviceGroupPickerKey);
  if (units.length === 0) { closeDeviceGroupPicker(); return; }
  renderDeviceGroupPickerBody(units);
}

function renderDeviceGroupPickerBody(units) {
  const body = document.getElementById('dgpBody');
  if (!body) return;

  const isApple = posDeviceBrand(units[0]) === 'Apple' || units[0].type === 'Apple';

  body.innerHTML = units.map((u, i) => {
    const price = posUnitPrice(u, 'device');
    const chips = [];

    // المساحة والحالة أول حاجة: بقوا برّه مفتاح التجميع، يعني ممكن
    // يختلفوا من قطعة للتانية جوه نفس الكارت — وهما أكبر فرق في السعر
    if (u.storage) chips.push(`<span class="dgp-chip dgp-chip--key">💾 ${escapeHtml(u.storage)}</span>`);
    const condLabel = POS_CONDITION_LABELS[u.condition] || u.condition || '';
    if (condLabel) chips.push(`<span class="dgp-chip dgp-chip--key">${escapeHtml(condLabel)}</span>`);
    if (u.color) chips.push(`<span class="dgp-chip" style="color: var(--purple);">🎨 ${escapeHtml(u.color)}</span>`);
    if (u.ram) chips.push(`<span class="dgp-chip">🧠 ${escapeHtml(u.ram)}</span>`);

    if (isApple) {
      let b = Number(u.battery_health || 0);
      if (!b && u.condition === 'new') b = 100;
      if (b > 0) {
        const c = b >= 80 ? '#10b981' : (b >= 60 ? '#f59e0b' : '#ef4444');
        chips.push(`<span class="dgp-chip" style="color: ${c};">🔋 ${b}%</span>`);
      }
    }

    if (u.has_box === 1 || u.has_box === true) {
      chips.push(`<span class="dgp-chip" style="color: var(--success);">📦 بالكرتونة</span>`);
    }

    const srcLabel = typeof window.deviceSourceLabel === 'function'
      ? window.deviceSourceLabel(u.source, { name: u.source_name })
      : '';
    if (srcLabel) chips.push(`<span class="dgp-chip" style="color: var(--cyan);">🏪 ${escapeHtml(srcLabel)}</span>`);

    const imei = String(u.imei1 || u.imei2 || '');
    const priceHtml = price > 0
      ? `<span class="dgp-price">${fmt(price)}</span>`
      : `<span class="dgp-price dgp-price--none">بدون سعر</span>`;

    return `
      <button type="button" class="dgp-row" data-id="${u.id}" onclick="pickDeviceFromGroup(${u.id})">
        <span class="dgp-num">${i + 1}</span>
        <span class="dgp-main">
          <span class="dgp-imei">${imei ? '📱 ' + escapeHtml(imei) : '📱 بدون ' + posSerialWord()}</span>
          <span class="dgp-chips">${chips.join('')}</span>
        </span>
        <span class="dgp-side">
          ${priceHtml}
          <span class="dgp-add">إضافة</span>
        </span>
      </button>
    `;
  }).join('');

  const count = document.getElementById('dgpCount');
  if (count) count.textContent = `متاح ${arPieces(units.length)} من نفس الموديل`;
}

function pickDeviceFromGroup(deviceId) {
  const device = pool.find(d => d.id === Number(deviceId));
  if (!device) {
    showToast('القطعة دي مابقتش متاحة', 'warning');
    refreshDeviceGroupPicker();
    return;
  }
  const key = deviceGroupPickerKey;
  // addToCart بينده renderCards اللي بينده refreshDeviceGroupPicker،
  // فالقايمة بتتحدّث لوحدها والمودال بيقفل لما القطع تخلص
  if (!addToCart(device)) return;
  if (key && deviceGroupUnits(key).length === 0) closeDeviceGroupPicker();
}

window.openDeviceGroupPicker = openDeviceGroupPicker;
window.closeDeviceGroupPicker = closeDeviceGroupPicker;
window.pickDeviceFromGroup = pickDeviceFromGroup;

// ═══════════════════════════════════════════════════════════════
// 🛒 CART FUNCTIONS - Optimized
// ═══════════════════════════════════════════════════════════════

// عنصر جهاز في السلة — مصدر واحد لـaddToCart والبيع بالكمية
function buildDeviceCartItem(device) {
  const brandIcons = { 'Apple': '🍎', 'Samsung': '📱', 'Oppo': '📲', 'Realme': '⚡', 'Vivo': '🌟', 'Xiaomi': '🎯', 'Nokia': '📞', 'Huawei': '🔷' };
  const brand = posDeviceBrand(device);
  return {
    id: device.id,
    label: `${device.model || 'جهاز'} ${device.storage || ''}`.trim(),
    model: device.model,
    storage: device.storage,
    color: device.color,
    condition: device.condition,
    // 🧾 تفاصيل بتظهر في الفاتورة المطبوعة — الرام والبطارية والكرتونة
    ram: device.ram || '',
    battery_health: device.battery_health || null,
    battery_cycles: device.battery_cycles ?? null, // 🔁 دورات الشحن (M187) — سطر المواصفات
    has_box: device.has_box,
    ntra_tax: Number(device.ntra_tax || 0), // 📶 بتظهر في سطر مواصفات الفاتورة
    imei1: device.imei1,
    imei2: device.imei2,
    brand: brand,
    brandIcon: brandIcons[brand] || '📱',
    ask: posUnitPrice(device, 'device'),
    price: posUnitPrice(device, 'device'),
    retailPrice: Number(device.expected_price || 0),
    wholesalePrice: Number(device.wholesale_price || 0),
    priceOverridden: false,
    cost: Number(device.purchase_cost || 0),
    discount: 0,
    discountReason: '',
    notes: '',
    accessories: []
  };
}

// ═══════════════════════════════════════════════════════════════
// 🔢 البيع بالكمية للأجهزة (docs/device-qty-plan.md م4)
//    الصنف = الشركة + الموديل + المساحة + الرام + الحالة (d.sku_key من السيرفر).
//    ⚠️ طبقة عرض بس: السلة لسه جهاز لكل عنصر (كل واحد بـid بتاعه ومعلّم
//    qtyGroup) — فالدفع والحسابات والمرتجع والعمولة ماتغيروش خالص. اللي
//    بيتجمّع: الكارت، وسطر السلة، وسطر الفاتورة.
// ═══════════════════════════════════════════════════════════════
function posQtyModeEnabled() {
  try {
    const v = JSON.parse(localStorage.getItem('appSettings') || '{}').deviceQtyMode;
    return v === true || v === 'true';
  } catch (_) { return false; }
}

// ═══════════════════════════════════════════════════════════════
// 🧑‍💼 «البائع» — إعداد «الكاشير بيختار البائع» (Migration 178)
//   الكاشير بيقبض (الدرج والشفت باسمه)، والبائع المختار بياخد التارجت
//   والعمولة. الاختيار إجباري لما الإعداد مفعّل، وبيفضى بعد كل فاتورة.
// ═══════════════════════════════════════════════════════════════
let posCheckoutSellerName = '';   // اسم البائع للإيصال (آخر فاتورة)
function posSellerPickEnabled() {
  try {
    const v = JSON.parse(localStorage.getItem('appSettings') || '{}').posSellerPick;
    return v === true || v === 'true';
  } catch (_) { return false; }
}
function posSelectedSeller() {
  // 🧾 P4: فاتورة معلّقة في السلة → بائعها هو البائع (مقفول — قرار 5)
  const _heldSeller = window.PosHeld && window.PosHeld.lockedSeller();
  if (_heldSeller) return _heldSeller;
  const sel = document.getElementById('checkoutSellerSelect');
  if (!posSellerPickEnabled() || !sel || !sel.value) return null;
  return { id: Number(sel.value), name: sel.options[sel.selectedIndex]?.textContent?.trim() || '' };
}
// بيتلزق في body كل طلب بيع — فاضي لو الإعداد مقفول
function posSellerPayload() {
  const s = posSelectedSeller();
  return s ? { seller_employee_id: s.id } : {};
}
// 📝 ملاحظة الفاتورة (Migration 186) — بتتحفظ مع الفاتورة وتتطبع عليها.
//    بتتمسك وقت بدء البيع (زي اسم البائع) عشان الطباعة بعد البيع تطلع
//    بنفس اللي اتحفظ، حتى بعد ما الخانة تفضى.
let posCheckoutInvoiceNote = '';   // ملاحظة آخر فاتورة اتباعت (للإيصال بعد البيع)
function posInvoiceNoteText() {
  const el = document.getElementById('checkoutInvoiceNote');
  return el ? String(el.value || '').trim().slice(0, 300) : '';
}
function posInvoiceNotePayload() {
  return posCheckoutInvoiceNote ? { invoice_note: posCheckoutInvoiceNote } : {};
}
async function preparePosSellerBlock() {
  const block = document.getElementById('posSellerBlock');
  const sel = document.getElementById('checkoutSellerSelect');
  if (!block || !sel) return;
  if (!posSellerPickEnabled()) { block.style.display = 'none'; return; }
  block.style.display = '';
  const keep = sel.value;
  try {
    const res = await fetch('elos-db://employees-basic');
    const list = res.ok ? await res.json() : [];
    const rows = Array.isArray(list) ? list : (list.employees || list.data || []);
    sel.innerHTML = '<option value="">— اختار البائع —</option>' +
      rows.map(e => `<option value="${Number(e.id)}">${escapeHtml(e.name || '')}</option>`).join('');
    if (keep && rows.some(e => String(e.id) === keep)) sel.value = keep;
  } catch (e) {
    Logger.warn('[POS-SELLER] employees load failed:', e);
  }
  if (window.PosHeld) window.PosHeld.applySellerLock();
}
// true = نكمّل؛ false = الإعداد مفعّل ومفيش بائع
function ensurePosSellerChosen() {
  if (!posSellerPickEnabled()) return true;
  if (posSelectedSeller()) return true;
  showToast('اختار البائع الأول — التارجت والعمولة بيتحسبوا له', 'error', 3500);
  const sel = document.getElementById('checkoutSellerSelect');
  if (sel && sel.offsetParent) { sel.focus(); sel.style.borderColor = 'var(--danger)'; setTimeout(() => { sel.style.borderColor = ''; }, 2500); }
  return false;
}

// الأقدم دخولاً الأول (FIFO) — قرار أسامة
function fifoSort(units) {
  return [...units].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')) || (a.id - b.id));
}

function qtyGroupItems(key) {
  return cart.filter(c => c.qtyGroup === key);
}

// سعر الصنف = أحدث جهاز فيه (قرار أسامة) — لو الصنف في السلة بياخد سعر السطر الحالي
function qtyGroupReference(key, units) {
  const all = [...units, ...pool.filter(d => deviceGroupKey(d) === key)];
  return all.reduce((a, b) => (!a || Number(b.id) > Number(a.id) ? b : a), null);
}

// إضافة أجهزة لسطر الصنف في السلة (رسم مرة واحدة في الآخر)
function addUnitsToCart(units, key) {
  const list = (units || []).filter(u => u && !cart.some(c => c.id === u.id));
  if (!list.length) return 0;
  if (list.some(u => blockForeignAdd(u))) return 0;
  const existing = qtyGroupItems(key)[0];
  const ref = qtyGroupReference(key, list);
  const retail = existing ? existing.retailPrice : Number(ref.expected_price || 0);
  const wholesale = existing ? existing.wholesalePrice : Number(ref.wholesale_price || 0);
  const price = existing ? existing.price : posUnitPrice(ref, 'device');
  if (!(price > 0)) {
    showToast('⚠️ الصنف بدون سعر — حدّد سعر البيع من صفحة المخزون الأول', 'warning', 3500);
    return 0;
  }
  list.forEach(u => {
    const item = buildDeviceCartItem(u);
    item.qtyGroup = key;
    // اسم الصنف الموحّد من السيرفر («Hot 70» مش «hot70» اللي اتكتب على الجهاز)
    if (u.sku_model) {
      item.skuModel = u.sku_model;
      item.label = `${u.sku_model} ${u.storage || ''}`.trim();
    }
    item.retailPrice = retail;
    item.wholesalePrice = wholesale;
    item.ask = existing ? existing.ask : price;
    item.price = price;
    if (existing && existing.priceOverridden) item.priceOverridden = true;
    cart.push(item);
  });
  const ids = new Set(list.map(u => u.id));
  pool = pool.filter(d => !ids.has(d.id));
  SoundFX.play('add');
  renderCards();
  renderCart();
  updateKPIs();
  const n = qtyGroupItems(key).length;
  showToast(`🛒 ${list.length > 1 ? list.length + ' × ' : ''}${escapeHtml(list[0].model || posDeviceWord())} — في السلة ${n}`, 'success', 2000);
  return list.length;
}

// الجهاز الجاي من الصنف: اللي من غير IMEI الأول (اللي عليه IMEI فاضل للي عايزه بالتحديد)، والأقدم دخولاً
function nextQtyUnit(key) {
  const units = fifoSort(deviceGroupUnits(key));
  return units.find(u => !String(u.imei1 || '').trim()) || units[0] || null;
}

function changeDeviceGroupQty(key, delta) {
  if (delta > 0) {
    const u = nextQtyUnit(key);
    if (!u) { showToast('مفيش أجهزة تانية متاحة من الصنف ده', 'warning'); return; }
    addUnitsToCart([u], key);
    return;
  }
  const items = qtyGroupItems(key);
  if (!items.length) return;
  // آخر جهاز اتضاف هو اللي يطلع
  const last = items[items.length - 1];
  cart = cart.filter(c => c.id !== last.id);
  SoundFX.play('remove');
  search();
  renderCart();
  updateKPIs();
}

function removeDeviceGroup(key) {
  const n = qtyGroupItems(key).length;
  cart = cart.filter(c => c.qtyGroup !== key);
  SoundFX.play('remove');
  search();
  renderCart();
  updateKPIs();
  showToast(`تم إزالة ${n} جهاز من السلة`, 'info', 2000);
}

// سعر الوحدة للسطر كله — حد التخفيض بيتفحص على الصنف
function updateDeviceGroupPrice(key, value) {
  const items = qtyGroupItems(key);
  if (!items.length) return;
  const price = parseFloat(value) || 0;
  const check = _checkPriceLimit(items[0].ask, price);
  if (!check.allowed) {
    showToast(`⚠️ الحد الأقصى للتخفيض ${check.maxPercent}% — أقل سعر مسموح: ${fmt(check.minPrice)} ج.م`, 'error', 3000);
    renderCart();
    return;
  }
  items.forEach(it => { it.price = price; it.priceOverridden = true; });
  renderCart();
  updateKPIs();
}

// خصم السطر كله بيتوزّع على الأجهزة بالتساوي (الباقي على آخر جهاز)
function updateDeviceGroupDiscount(key, value) {
  const items = qtyGroupItems(key);
  if (!items.length) return;
  const total = Math.max(0, parseFloat(value) || 0);
  const lineTotal = items.reduce((s, it) => s + (Number(it.price) || 0), 0);
  if (total > lineTotal) { showToast('الخصم أكبر من إجمالي السطر', 'error'); renderCart(); return; }
  const each = typeof elosRound === 'function' ? elosRound(total / items.length) : Math.round(total / items.length * 100) / 100;
  let used = 0;
  items.forEach((it, i) => {
    const d = i === items.length - 1 ? Math.round((total - used) * 1000) / 1000 : each;
    it.discount = d;
    used += d;
  });
  renderCart();
  updateKPIs();
}

window.changeDeviceGroupQty = changeDeviceGroupQty;
window.removeDeviceGroup = removeDeviceGroup;
window.updateDeviceGroupPrice = updateDeviceGroupPrice;
window.updateDeviceGroupDiscount = updateDeviceGroupDiscount;

// ملخص سطر الصنف للعرض
function qtyGroupSummary(key) {
  const items = qtyGroupItems(key);
  const first = items[0] || {};
  const imeis = items.map(i => String(i.imei1 || '').trim()).filter(Boolean);
  return {
    items, first, n: items.length, imeis,
    unitPrice: Number(first.price) || 0,
    total: items.reduce((s, it) => s + (Number(it.price) || 0) - (Number(it.discount) || 0), 0),
    discount: items.reduce((s, it) => s + (Number(it.discount) || 0), 0),
    label: `${first.skuModel || first.model || posDeviceWord()} ${first.storage || ''}${first.ram ? ' / ' + first.ram : ''}`.trim()
  };
}

function renderDeviceGroupMini(key) {
  const g = qtyGroupSummary(key);
  const k = escapeHtml(key).replace(/'/g, '&#39;');
  const div = document.createElement('div');
  div.className = 'cart-item-mini';
  const priceChars = Math.max(4, String(g.unitPrice).length + 1);
  div.innerHTML = `
    <button class="cart-item-mini-remove" onclick="removeDeviceGroup('${k}')" title="حذف السطر كله">✕</button>
    <div class="cart-item-mini-info">
      <div class="cart-item-mini-main">
        <span class="cart-item-mini-brand">${g.first.brandIcon || '📱'}</span>
        <div class="cart-item-mini-name">${g.n} × ${escapeHtml(g.label)}</div>
      </div>
      <div class="cart-item-mini-details">
        <span class="cart-qty-stepper">
          <button class="cart-qty-btn" onclick="event.stopPropagation(); changeDeviceGroupQty('${k}', -1)" title="تقليل">−</button>
          <span class="cart-qty-val">${g.n}</span>
          <button class="cart-qty-btn" onclick="event.stopPropagation(); changeDeviceGroupQty('${k}', 1)" title="زيادة (الأقدم دخولاً)">+</button>
        </span>
        ${g.first.condition ? `<span class="cart-item-mini-detail-tag">${getConditionLabel(g.first.condition)}</span>` : ''}
        ${g.imeis.length ? `<span class="cart-item-mini-detail-tag" title="${escapeHtml(g.imeis.join('، '))}">${g.imeis.length} IMEI</span>` : ''}
        <span class="cart-item-mini-detail-tag">= ${fmt(g.total)}</span>
      </div>
    </div>
    <div class="price-adjuster">
      <div class="price-adj-display">
        <input type="number" class="price-adj-input" style="width: calc(${priceChars}ch + 14px)"
               value="${g.unitPrice}" min="0" step="1" title="سعر الوحدة للسطر كله"
               onchange="updateDeviceGroupPrice('${k}', this.value)" onclick="event.stopPropagation(); this.select();" />
        <span class="price-adj-currency">ج.م</span>
      </div>
    </div>`;
  return div;
}

function renderDeviceGroupFull(key) {
  const g = qtyGroupSummary(key);
  const k = escapeHtml(key).replace(/'/g, '&#39;');
  const div = document.createElement('div');
  div.className = 'cart-item';
  const conditionLabels = { new: 'جديد', like_new: 'كالجديد', used: 'مستعمل', faulty: 'عاطل' };
  div.innerHTML = `
    <div class="cart-item-header">
      <span class="cart-item-name">
        <span class="cart-item-brand">${g.first.brandIcon || '📱'}</span>
        ${g.n} × ${escapeHtml(g.label)}
        <span class="cart-item-condition ${g.first.condition || ''}">${conditionLabels[g.first.condition] || ''}</span>
      </span>
      <button class="cart-item-remove" onclick="removeDeviceGroup('${k}')">✕</button>
    </div>
    <div class="cart-item-details">
      <span class="cart-qty-stepper">
        <button class="cart-qty-btn" onclick="changeDeviceGroupQty('${k}', -1)">−</button>
        <span class="cart-qty-val">${g.n}</span>
        <button class="cart-qty-btn" onclick="changeDeviceGroupQty('${k}', 1)">+</button>
      </span>
      ${g.imeis.length ? `<span class="cart-item-detail" title="${escapeHtml(g.imeis.join('، '))}">📱 ${g.imeis.length} IMEI</span>` : ''}
    </div>
    <div class="cart-item-price">
      <input type="number" value="${g.unitPrice}" min="0" step="0.01" class="cart-price-input" title="سعر الوحدة"
             onchange="updateDeviceGroupPrice('${k}', this.value)" ${_canEditPrices() ? '' : 'readonly style="opacity:0.7;cursor:not-allowed;"'} />
      <span class="cart-item-total">${fmt(g.total)} ج.م</span>
    </div>
    <div class="cart-item-discount-row">
      <span style="font-size: 10px; color: var(--warning);">🏷️</span>
      <input type="number" value="${g.discount || ''}" min="0" step="0.01" placeholder="خصم السطر" class="cart-discount-input"
             onchange="updateDeviceGroupDiscount('${k}', this.value)" />
    </div>`;
  return div;
}

// للطباعة: أجهزة الصنف الواحد سطر واحد (qty = العدد، السعر = الإجمالي، الـIMEIs متجمّعة)
function collapseDeviceGroupsForPrint(devices) {
  const out = [];
  const seen = new Map();
  devices.forEach(d => {
    if (!d.qtyGroup) { out.push(d); return; }
    let m = seen.get(d.qtyGroup);
    if (!m) {
      m = { ...d, baseLabel: d.label || d.model, qty: 0, price: 0, discount: 0, _imeis: [], color: '' };
      seen.set(d.qtyGroup, m);
      out.push(m);
    }
    m.qty += 1;
    m.price += Number(d.price) || 0;
    m.discount += Number(d.discount) || 0;
    if (String(d.imei1 || '').trim()) m._imeis.push(String(d.imei1).trim());
  });
  seen.forEach(m => {
    m.imei1 = m._imeis.join('، ');
    m.label = `${m.baseLabel} ×${m.qty}`;
    delete m._imeis;
  });
  return out;
}

// مودال العدد: عدد + (لو فيه IMEIs) قايمة يختار منها — الأقدم دخولاً متعلّم افتراضياً
let deviceQtyPickerKey = null;
function openDeviceQtyPicker(key) {
  const units = fifoSort(deviceGroupUnits(key));
  if (!units.length) { showToast('مفيش أجهزة متاحة من الصنف ده', 'warning'); renderCards(); return; }
  document.getElementById('deviceQtyPicker')?.remove();
  deviceQtyPickerKey = key;
  const sample = units[units.length - 1];
  const title = `${posDeviceTitle(sample, posDeviceBrand(sample))} ${sample.storage || ''}${sample.ram ? ' / ' + sample.ram : ''}`.trim();
  const withImei = units.filter(u => String(u.imei1 || '').trim()).length;
  const ref = qtyGroupReference(key, []);
  const price = ref ? posUnitPrice(ref, 'device') : 0;
  const modal = document.createElement('div');
  modal.id = 'deviceQtyPicker';
  modal.className = 'modal-overlay show active';
  modal.style.display = 'flex';
  modal.innerHTML = `
    <div class="modal-container dgp-modal">
      <div class="dgp-header">
        <div class="dgp-head-text">
          <h3 class="dgp-title">${escapeHtml(title)}</h3>
          <p class="dgp-sub">متاح ${units.length} · ${withImei ? `${withImei} عليهم IMEI` : 'من غير IMEI'} · السعر ${fmt(price)}</p>
        </div>
        <button type="button" class="dgp-close" onclick="closeDeviceQtyPicker()" title="إغلاق (Esc)">✕</button>
      </div>
      <div class="dgp-body" style="padding:14px;">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">
          <label style="font-weight:700;">العدد</label>
          <input type="number" id="dqpQty" min="1" max="${units.length}" value="1" style="width:110px;font-size:18px;font-weight:800;text-align:center;padding:6px;border-radius:8px;border:1px solid var(--border);background:var(--bg-secondary);color:var(--text);">
          <button type="button" class="dgp-chip" id="dqpAll" style="cursor:pointer;">الكل (${units.length})</button>
          <span id="dqpTotal" style="margin-inline-start:auto;font-weight:800;color:var(--success);"></span>
        </div>
        ${withImei ? `<div style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;">اختار الأجهزة اللي هتتباع — الأقدم دخولاً متعلّم تلقائياً:</div>
        <div id="dqpList" style="max-height:45vh;overflow:auto;border:1px solid var(--border);border-radius:8px;">
          ${units.map((u, i) => `<label style="display:flex;align-items:center;gap:10px;padding:7px 10px;border-bottom:1px solid var(--border);cursor:pointer;">
            <input type="checkbox" class="dqp-unit" data-id="${u.id}" style="width:17px;height:17px;">
            <span style="width:22px;color:var(--text-secondary);">${i + 1}</span>
            <span dir="ltr" style="font-family:monospace;flex:1;text-align:right;">${escapeHtml(u.imei1 || ('بدون ' + posSerialWord()))}</span>
            <span style="color:var(--text-secondary);font-size:12px;">${escapeHtml(u.color || '')}</span>
            <span style="color:var(--text-secondary);font-size:11px;">${escapeHtml(String(u.created_at || '').slice(0, 10))}</span>
          </label>`).join('')}
        </div>` : ''}
      </div>
      <div class="dgp-footer" style="display:flex;gap:8px;justify-content:flex-end;padding:12px 14px;">
        <button type="button" class="btn btn-secondary" onclick="closeDeviceQtyPicker()">إلغاء</button>
        <button type="button" class="btn btn-primary" id="dqpAdd">🛒 إضافة للسلة</button>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const qtyEl = modal.querySelector('#dqpQty');
  const boxes = [...modal.querySelectorAll('.dqp-unit')];
  const totalEl = modal.querySelector('#dqpTotal');
  const clamp = (v) => Math.max(1, Math.min(units.length, parseInt(v, 10) || 1));
  const showTotal = () => {
    const n = boxes.length ? boxes.filter(b => b.checked).length : clamp(qtyEl.value);
    totalEl.textContent = `${n} × ${fmt(price)} = ${fmt(n * price)}`;
  };
  // العدد → نعلّم الأقدم N
  const selectOldest = () => {
    const n = clamp(qtyEl.value);
    qtyEl.value = n;
    boxes.forEach((b, i) => { b.checked = i < n; });
    showTotal();
  };
  qtyEl.addEventListener('input', selectOldest);
  boxes.forEach(b => b.addEventListener('change', () => {
    const n = boxes.filter(x => x.checked).length;
    if (n > 0) qtyEl.value = n;
    showTotal();
  }));
  modal.querySelector('#dqpAll').addEventListener('click', () => { qtyEl.value = units.length; selectOldest(); });
  const doAdd = () => {
    let chosen;
    if (boxes.length) {
      const ids = new Set(boxes.filter(b => b.checked).map(b => Number(b.dataset.id)));
      chosen = units.filter(u => ids.has(u.id));
    } else {
      chosen = units.slice(0, clamp(qtyEl.value));
    }
    if (!chosen.length) { showToast('اختار جهاز واحد على الأقل', 'warning'); return; }
    if (addUnitsToCart(chosen, key)) closeDeviceQtyPicker();
  };
  modal.querySelector('#dqpAdd').addEventListener('click', doAdd);
  qtyEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
  modal.addEventListener('click', (e) => { if (e.target === modal) closeDeviceQtyPicker(); });
  selectOldest();
  setTimeout(() => { qtyEl.focus(); qtyEl.select(); }, 30);
}

function closeDeviceQtyPicker() {
  document.getElementById('deviceQtyPicker')?.remove();
  deviceQtyPickerKey = null;
}
window.openDeviceQtyPicker = openDeviceQtyPicker;
window.closeDeviceQtyPicker = closeDeviceQtyPicker;

// مسح ملصق الصنف (9xxxxxx): جهاز واحد من الصنف (من غير IMEI الأول، الأقدم دخولاً)
async function handleSkuCodeScan(code) {
  try {
    const res = await fetch(`elos-db://inventory-group-units?code=${encodeURIComponent(code)}`);
    const data = await res.json();
    if (!res.ok) { showToast(data.error || 'كود الصنف مش موجود', 'warning'); return true; }
    const inCart = new Set(cart.map(c => c.id));
    let units = (data.units || []).filter(u => !inCart.has(u.id));
    if (typeof filterToMainWarehouse === 'function' && typeof posMainWarehouses !== 'undefined') {
      units = filterToMainWarehouse(units, posMainWarehouses.devicesId);
    }
    if (!units.length) { showToast('خلص المخزون من الصنف ده', 'warning'); return true; }
    const sorted = fifoSort(units);
    const u = sorted.find(x => !String(x.imei1 || '').trim()) || sorted[0];
    const unit = { ...u, sku_key: u.sku_key || data.sku_key };
    const key = deviceGroupKey(unit);
    addUnitsToCart([unit], key);
  } catch (e) {
    showToast('فشل البحث بكود الصنف', 'error');
  }
  return true;
}

function addToCart(device) {
  // 🏢 مخزون فرع تاني = عرض بس
  if (blockForeignAdd(device)) return false;

  // Check if already in cart
  if (cart.some(c => c.id === device.id)) {
    showToast('الجهاز موجود بالفعل في السلة', 'warning');
    return false;
  }

  // حارس السعر صفر عند الإضافة (checkout بيرفض برضه — بس نمسكها بدري أحسن):
  // 0.00 بالأخضر كان شكله سعر حقيقي وممكن يعدي لحد الدفع
  if (!(posUnitPrice(device, 'device') > 0)) {
    showToast('⚠️ الجهاز بدون سعر — حدّد سعر البيع من صفحة المخزون الأول', 'warning', 3500);
    return false;
  }

  // 🔢 وضع الكمية: أي إضافة (كارت/مسح IMEI/بحث) بتنضم لسطر الصنف بتاعها
  if (posQtyModeEnabled()) return addUnitsToCart([device], deviceGroupKey(device)) > 0;

  // (بناء العنصر في buildDeviceCartItem — البيع بالكمية بيستخدمه كمان)
  cart.push(buildDeviceCartItem(device));
  
  // Remove from pool
  pool = pool.filter(d => d.id !== device.id);

  // Play sound
  SoundFX.play('add');

  // Visual feedback - animate the card flying to cart
  animateAddToCart(device.id);

  // Update UI
  renderCards();
  renderCart();
  updateKPIs();

  showToast(`تمت إضافة ${escapeHtml(device.model) || 'الجهاز'} للسلة${deviceLeftSuffix(device)}`, 'success', 2000);

  // كيبورد أولًا: جهّز للسكان/البحث التالي فورًا
  focusSearch();
  return true;
}

// Visual animation when adding to cart
function animateAddToCart(deviceId) {
  const card = document.querySelector(`.card[data-id="${deviceId}"]`);
  const cartIcon = document.getElementById('btnOpenCart') || document.getElementById('cartCount');

  if (!card || !cartIcon) return;

  // Create flying element
  const flyingEl = document.createElement('div');
  flyingEl.className = 'flying-to-cart';
  flyingEl.innerHTML = '🛒';
  flyingEl.style.cssText = `
    position: fixed;
    font-size: 24px;
    z-index: 10000;
    pointer-events: none;
    transition: all 0.5s cubic-bezier(0.25, 0.46, 0.45, 0.94);
  `;

  // Get positions
  const cardRect = card.getBoundingClientRect();
  const cartRect = cartIcon.getBoundingClientRect();

  // Start position (center of card)
  flyingEl.style.left = (cardRect.left + cardRect.width / 2) + 'px';
  flyingEl.style.top = (cardRect.top + cardRect.height / 2) + 'px';
  flyingEl.style.transform = 'scale(1)';
  flyingEl.style.opacity = '1';

  document.body.appendChild(flyingEl);

  // Animate to cart
  requestAnimationFrame(() => {
    flyingEl.style.left = (cartRect.left + cartRect.width / 2) + 'px';
    flyingEl.style.top = (cartRect.top + cartRect.height / 2) + 'px';
    flyingEl.style.transform = 'scale(0.3)';
    flyingEl.style.opacity = '0';
  });

  // Bounce effect on cart icon
  setTimeout(() => {
    cartIcon.style.transform = 'scale(1.3)';
    setTimeout(() => {
      cartIcon.style.transform = 'scale(1)';
    }, 150);
  }, 400);

  // Remove flying element
  setTimeout(() => flyingEl.remove(), 600);

  // Pulse effect on card before removal
  card.style.transform = 'scale(0.95)';
  card.style.opacity = '0.5';
}

// Last removed item for undo
let lastRemovedItem = null;
let undoTimeout = null;

function removeFromCart(id, skipUndo = false) {
  const item = cart.find(c => c.id === id);
  if (!item) return;
  
  // Save for undo
  if (!skipUndo) {
    lastRemovedItem = { ...item };
    showUndoToast(item.label);
  }
  
  cart = cart.filter(c => c.id !== id);
  
  // Play sound
  SoundFX.play('remove');
  
  // Reload search to show removed item
  search();
  
  // Update UI
  renderCart();
  updateKPIs();
  
  if (!skipUndo) {
    showToast('تم إزالة الجهاز من السلة', 'info', 2000);
  }
}

function showUndoToast(itemLabel) {
  // Remove existing undo toast
  const existingToast = document.querySelector('.undo-toast');
  if (existingToast) existingToast.remove();
  clearTimeout(undoTimeout);
  
  const toast = document.createElement('div');
  toast.className = 'undo-toast';
  toast.innerHTML = `
    <span>تم إزالة ${itemLabel}</span>
    <button onclick="undoRemove()">↩️ تراجع</button>
  `;
  document.body.appendChild(toast);
  
  // Auto remove after 5 seconds
  undoTimeout = setTimeout(() => {
    toast.remove();
    lastRemovedItem = null;
  }, 5000);
}

window.undoRemove = function() {
  if (!lastRemovedItem) return;
  
  // Add back to cart
  cart.push(lastRemovedItem);
  
  // Remove from pool if exists
  pool = pool.filter(d => d.id !== lastRemovedItem.id);
  
  // Clear undo
  const toast = document.querySelector('.undo-toast');
  if (toast) toast.remove();
  clearTimeout(undoTimeout);
  lastRemovedItem = null;
  
  // Update UI
  renderCards();
  renderCart();
  updateKPIs();
  
  SoundFX.play('add');
  showToast('تم استعادة الجهاز', 'success', 2000);
};

async function clearCart() {
  if (cart.length === 0) return;

  // 🧾 P4: السلة دي فاتورة معلّقة مسحوبة — المسح = ترجع للقايمة (مش تضيع)
  if (window.PosHeld && window.PosHeld.isActive()) {
    const a = window.PosHeld.active();
    const ok = await showConfirm(`السلة دي فاتورة معلّقة ${a.number} — ترجّعها للقايمة؟`, 'رجّعها', 'إلغاء', 'warning');
    if (ok) await window.PosHeld.returnActive({ skipSync: true });
    return;
  }

  // ✅ استخدام showConfirm بدلاً من confirm
  const confirmed = await showConfirm('هل أنت متأكد من مسح السلة؟', 'مسح', 'إلغاء', 'warning');
  if (!confirmed) return;

  // الـ Undo هنا (بعد التأكيد) مش عند المستدعي — عشان زر مسح و F3 وأي مسار
  // جديد ياخدوا Ctrl+Z تلقائيًا، وما يتسجلش undo لو المستخدم لغى التأكيد
  UndoManager.push('clear-cart', [...cart], 'مسح السلة');

  cart = [];
  SoundFX.play('remove');

  // ✅ إعادة تحميل البيانات حسب التاب النشط
  if (currentStore === 'accessories') {
    searchAccessories();
  } else if (currentStore === 'repair_parts') {
    searchRepairParts();
  } else {
    search();
  }

  // Update UI
  renderCart();
  updateKPIs();

  showToast('تم مسح السلة', 'info');
  focusSearch();
}

function renderCart() {
  PerfMonitor.start('renderCart');
  // Calculate counts
  const deviceCount = cart.filter(c => c.type !== 'accessory').length;
  const accessoryCount = cart.filter(c => c.type === 'accessory').reduce((sum, c) => sum + c.qty, 0);
  const totalItems = deviceCount + accessoryCount;

  // ✅ إبلاغ الـ main process بعدد السلة (لمنع الإغلاق وعرض تحذير)
  try {
    var _ab = (window.authBridge || (window.parent && window.parent.authBridge));
    if (_ab && _ab.updateCartCount) _ab.updateCartCount(cart.length);
  } catch(e) {}
  
  // Update cart counts
  if (cartCount) cartCount.textContent = totalItems;
  if (cartModalCount) cartModalCount.textContent = totalItems;
  
  // Update device/accessory badges
  const cartDevicesCount = document.getElementById('cartDevicesCount');
  const cartAccessoriesCount = document.getElementById('cartAccessoriesCount');
  if (cartDevicesCount) cartDevicesCount.textContent = `📱 ${deviceCount}`;
  if (cartAccessoriesCount) cartAccessoriesCount.textContent = `🎧 ${accessoryCount}`;
  
  // Update held invoices badge
  updateHeldBadge();
  
  // Update open cart button state
  if (btnOpenCart) {
    btnOpenCart.disabled = cart.length === 0;
  }
  
  // Render mini view in sidebar
  renderCartMini();
  
  // Render full view in modal
  renderCartFull();

  updateSummary();
  // ✅ تحويل أيقونات lucide المحقونة في السلة (أزرار المسح)
  if (window.lucide && window.lucide.createIcons) { try { window.lucide.createIcons(); } catch (_) {} }
  PerfMonitor.end('renderCart');
}

// Update held invoices badge
function updateHeldBadge() {
  // P4: العدد من السيرفر (pos-held.js) — open في فرعي + طلبات الشراء
  if (window.PosHeld) { window.PosHeld.renderBadge(); return; }
  const heldBadge = document.getElementById('heldBadge');
  if (heldBadge) heldBadge.style.display = 'none';
}

function renderCartMini() {
  PerfMonitor.start('renderCartMini');
  const cartItemsMini = document.getElementById('cartItemsMini');
  const cartEmpty = document.getElementById('cartEmpty');

  // Empty state
  if (cart.length === 0) {
    if (cartEmpty) cartEmpty.style.display = 'flex';
    if (cartItemsMini) cartItemsMini.style.display = 'none';
    PerfMonitor.end('renderCartMini');
    return;
  }

  if (cartEmpty) cartEmpty.style.display = 'none';
  if (cartItemsMini) cartItemsMini.style.display = 'flex';

  if (!cartItemsMini) {
    PerfMonitor.end('renderCartMini');
    return;
  }

  // ✅ PATCH 1: Use DocumentFragment instead of innerHTML
  const fragment = document.createDocumentFragment();
  
  const _qtySeen = new Set();
  cart.forEach((item, index) => {
    // 🔢 أجهزة الصنف الواحد = سطر واحد
    if (item.qtyGroup) {
      if (!_qtySeen.has(item.qtyGroup)) { _qtySeen.add(item.qtyGroup); fragment.appendChild(renderDeviceGroupMini(item.qtyGroup)); }
      return;
    }
    const itemTotal = item.price - (item.discount || 0);
    const isAccessory = item.type === 'accessory';
    const isRepairPart = item.type === 'repair_part';
    const isQtyItem = isAccessory || isRepairPart; // أصناف تُباع بالكمية
    const icon = isAccessory ? '🎧' : (isRepairPart ? '🔧' : (item.brandIcon || '📱'));

    // Condition label for devices
    const conditionLabel = !isQtyItem ? getConditionLabel(item.condition) : '';

    // Create element instead of string concatenation
    const div = document.createElement('div');
    div.className = `cart-item-mini ${isAccessory ? 'accessory-item' : ''}`;
    div.style.animation = `slideInRight 0.3s ease ${index * 0.05}s both`;

    // ✅ ستيبر الكمية: زود/قلّل بدل ما تمسح الصنف وتضيفه من الأول
    const qtyFn = isAccessory ? 'changeAccessoryQty' : 'changeRepairPartQty';
    const categoryLabel = item.category || (isAccessory ? 'إكسسوار' : 'قطعة غيار');

    // Build HTML string for innerHTML (still needed for complex structure)
    // 📦 تاج «متبقي كذا» جوه الصف نفسه — العملاء طلبوا يشوفوا المتبقي في
    //    المخزن من غير ما يستنّوا التوست (اللي بيختفي بعد ثانيتين)
    const leftTag = cartStockLeftTag(item);
    const detailsHtml = isQtyItem
      ? `<span class="cart-qty-stepper">
           <button class="cart-qty-btn" onclick="event.stopPropagation(); ${qtyFn}(${item.id}, -1)" title="تقليل الكمية">−</button>
           <span class="cart-qty-val">${item.qty}</span>
           <button class="cart-qty-btn" onclick="event.stopPropagation(); ${qtyFn}(${item.id}, 1)" title="زيادة الكمية">+</button>
         </span>
         ${leftTag}
         <span class="cart-item-mini-detail-tag">${categoryLabel}</span>`
      : `${item.storage ? `<span class="cart-item-mini-detail-tag">${escapeHtml(item.storage)}</span>` : ''}
         ${item.color ? `<span class="cart-item-mini-detail-tag">${escapeHtml(item.color)}</span>` : ''}
         ${conditionLabel ? `<span class="cart-item-mini-detail-tag">${conditionLabel}</span>` : ''}
         ${leftTag}`;
    // 💰 عرض خانة السعر بيتحسب من عدد الأرقام — كانت ثابتة 85px وعلى الشاشات
    //    الصغيرة بتتضغط فسعر زي 35000 كان بيظهر «35» بس
    const priceChars = Math.max(4, String(item.price ?? 0).length + 1);

    div.innerHTML = `
      <button class="cart-item-mini-remove" data-id="${item.id}" onclick="${isAccessory ? `removeAccessoryFromCart(${item.id})` : `removeFromCart(${item.id})`}" title="حذف من السلة">✕</button>
      <div class="cart-item-mini-info">
        <div class="cart-item-mini-main">
          <span class="cart-item-mini-brand">${icon}</span>
          <div class="cart-item-mini-name">${escapeHtml(item.label)}</div>
        </div>
        <div class="cart-item-mini-details">${detailsHtml}</div>
      </div>
      <div class="price-adjuster">
        <button class="price-adj-btn minus" onclick="event.stopPropagation(); adjustCartPrice(${item.id}, -10, '${isAccessory ? 'accessory' : 'device'}')" title="-10">−</button>
        <div class="price-adj-display">
          <input type="number"
                 class="price-adj-input"
                 style="width: calc(${priceChars}ch + 14px)"
                 value="${item.price}"
                 min="0"
                 step="1"
                 data-id="${item.id}"
                 data-type="${isAccessory ? 'accessory' : 'device'}"
                 onchange="updateCartItemPrice(${item.id}, this.value, '${isAccessory ? 'accessory' : 'device'}')"
                 onclick="event.stopPropagation(); this.select();" />
          <span class="price-adj-currency">ج.م</span>
        </div>
        <button class="price-adj-btn plus" onclick="event.stopPropagation(); adjustCartPrice(${item.id}, 10, '${isAccessory ? 'accessory' : 'device'}')" title="+10">+</button>
      </div>
    `;
    
    fragment.appendChild(div);
  });
  
  // Clear and append fragment in one operation
  cartItemsMini.innerHTML = '';
  cartItemsMini.appendChild(fragment);
  PerfMonitor.end('renderCartMini');
}

// ✅ دالة تحديث سعر العنصر في السلة
function updateCartItemPrice(itemId, newPrice, itemType) {
  const price = parseFloat(newPrice) || 0;

  const itemIndex = cart.findIndex(c => c.id === itemId);
  if (itemIndex === -1) return;

  // 🔒 التحقق من حد التخفيض المسموح
  const check = _checkPriceLimit(cart[itemIndex].ask, price);
  if (!check.allowed) {
    showToast(`⚠️ الحد الأقصى للتخفيض ${check.maxPercent}% — أقل سعر مسموح: ${fmt(check.minPrice)} ج.م`, 'error', 3000);
    renderCart(); // إعادة رسم الكارت بالسعر الأصلي
    return;
  }

  const oldPrice = cart[itemIndex].price;
  cart[itemIndex].price = price;
  cart[itemIndex].priceOverridden = true; // تعديل يدوي — لا يُعاد تسعيره عند تبديل وضع الجملة/القطاعي

  // ✅ تحديث unitPrice لقطع الغيار والإكسسوارات (عشان يتسجل السعر الجديد في البيع)
  const qty = cart[itemIndex].qty || 1;
  if (qty > 0) {
    cart[itemIndex].unitPrice = price / qty;
  }

  // حساب الفرق
  const priceDiff = price - oldPrice;

  // تحديث الـ UI
  renderCart();
  updateKPIs();

  // إشعار بالتغيير
  if (priceDiff !== 0) {
    const direction = priceDiff > 0 ? 'زيادة' : 'تخفيض';
    showToast(`تم ${direction} السعر بـ ${Math.abs(priceDiff).toFixed(0)} ج.م`, priceDiff > 0 ? 'success' : 'info', 1500);
    SoundFX.play('click');
  }
}

// ✅ دالة تعديل السعر بالزيادة أو النقصان
function adjustCartPrice(itemId, amount, itemType) {
  const itemIndex = cart.findIndex(c => c.id === itemId);
  if (itemIndex === -1) return;

  const newPrice = Math.max(0, cart[itemIndex].price + amount);

  // 🔒 التحقق من حد التخفيض المسموح
  const check = _checkPriceLimit(cart[itemIndex].ask, newPrice);
  if (!check.allowed) {
    showToast(`⚠️ الحد الأقصى للتخفيض ${check.maxPercent}% — أقل سعر مسموح: ${fmt(check.minPrice)} ج.م`, 'error', 3000);
    return;
  }

  cart[itemIndex].price = newPrice;
  cart[itemIndex].priceOverridden = true; // تعديل يدوي — لا يُعاد تسعيره عند تبديل وضع الجملة/القطاعي

  // ✅ تحديث unitPrice لقطع الغيار والإكسسوارات
  const qty = cart[itemIndex].qty || 1;
  if (qty > 0) {
    cart[itemIndex].unitPrice = newPrice / qty;
  }

  // تحديث الـ UI
  renderCart();
  updateKPIs();

  // صوت
  SoundFX.play('click');
}

// ═══════════════════════════════════════════════════════════════
// 🏷️ تبديل وضع التسعير (قطاعي ⇄ جملة)
//    يعيد تسعير أصناف العربة غير المعدّلة يدوياً من السعر المناسب،
//    ويحدّث مؤشر الوضع في الواجهة.
// ═══════════════════════════════════════════════════════════════
function setPriceMode(mode) {
  const next = mode === 'wholesale' ? 'wholesale' : 'retail';
  if (next === posPriceMode) { updatePriceModeUI(); return; }
  posPriceMode = next;
  try { localStorage.setItem('posPriceMode', posPriceMode); } catch (_) {}

  // إعادة تسعير الأصناف غير المعدّلة يدوياً
  let repriced = 0;
  cart.forEach(item => {
    if (item.priceOverridden) return;
    const retail = Number(item.retailPrice || 0);
    const wholesale = Number(item.wholesalePrice || 0);
    const unit = (posPriceMode === 'wholesale' && wholesale > 0) ? wholesale : retail;
    // لو مفيش سعر مرجعي موجب (صنف من سلة محفوظة قديمة) — نسيب سعره كما هو بدل ما نصفّره
    if (!(unit > 0)) return;
    const qty = item.qty || 1;
    item.ask = unit;
    if (item.type === 'device') {
      item.price = unit;
    } else {
      item.unitPrice = unit;
      item.price = unit * qty;
    }
    repriced++;
  });

  updatePriceModeUI();
  if (typeof renderCart === 'function') renderCart();
  if (typeof updateKPIs === 'function') updateKPIs();
  refreshCurrentGrid(); // تحديث أسعار الكروت المعروضة لتعكس الوضع الجديد

  // ⭐ الجملة برّه برنامج الولاء — تبديل الوضع بيخفي/يرجّع بلوك النقاط في مودال الدفع
  if (posPriceMode === 'wholesale') {
    resetLoyaltyRedeemUI();
  } else if (loyaltyState.clientId) {
    loadLoyaltyForClient(loyaltyState.clientId);
  }

  const label = posPriceMode === 'wholesale' ? 'الجملة' : 'القطاعي';
  if (typeof showToast === 'function') showToast(`💱 وضع البيع: سعر ${label}`, posPriceMode === 'wholesale' ? 'warning' : 'success', 1800);
  if (window.SoundFX) SoundFX.play('click');
}

function togglePriceMode() {
  setPriceMode(posPriceMode === 'wholesale' ? 'retail' : 'wholesale');
}

// شيبس الخصم السريع في مودال البيع (5% / 10% / بدون)
function setQuickDiscount(pct) {
  const discPctEl = document.getElementById('checkoutDiscPct');
  const discValEl = document.getElementById('checkoutDiscVal');
  if (discPctEl) discPctEl.value = pct > 0 ? pct : '';
  if (discValEl) discValEl.value = '';
  updateCheckoutTotals();
  if (pct > 0) showToast(`تم تطبيق خصم ${pct}%`, 'success', 1500);
}
window.setQuickDiscount = setQuickDiscount;

// إعادة رسم الجريد المعروض حالياً (حسب المتجر النشط) ليعكس وضع التسعير
function refreshCurrentGrid() {
  try {
    if (currentStore === 'accessories') renderAccessoryCards(accessoriesPool || []);
    else if (currentStore === 'repair_parts') renderRepairPartCards(repairPartsPool || []);
    else if (typeof renderCards === 'function') renderCards();
  } catch (_) {}
}

// تحديث مظهر زر/بانر وضع التسعير — الألوان كلها من CSS
// (.price-mode-toggle / .wholesale) عشان الثيمين يشتغلوا صح؛ الـ inline
// styles القديمة كانت بتتغلب على أي CSS وتكسر اللايت مود
function updatePriceModeUI() {
  const btn = document.getElementById('priceModeToggle');
  const isW = posPriceMode === 'wholesale';
  if (btn) {
    btn.classList.toggle('wholesale', isW);
    const lbl = btn.querySelector('.price-mode-label');
    if (lbl) lbl.textContent = isW ? 'جملة' : 'قطاعي';
    btn.title = isW ? 'وضع البيع: سعر الجملة — اضغط للتحويل للقطاعي' : 'وضع البيع: سعر القطاعي — اضغط للتحويل للجملة';
  }
  document.body.classList.toggle('pos-wholesale-mode', isW);
}

// Helper function to get condition label
function getConditionLabel(condition) {
  const labels = {
    'new': 'جديد',
    'like_new': 'ممتاز',
    'used': 'مستعمل',
    'faulty': 'معطل'
  };
  return labels[condition] || '';
}

// Remove accessory from cart
function removeAccessoryFromCart(accId) {
  const index = cart.findIndex(c => c.id === accId && c.type === 'accessory');
  if (index >= 0) {
    cart.splice(index, 1);
    SoundFX.play('remove');
    renderCart();
    
    // If on accessories tab, refresh the cards
    if (currentStore === 'accessories') {
      renderAccessoryCards(accessoriesPool);
    }
  }
}

function renderCartFull() {
  PerfMonitor.start('renderCartFull');
  if (!cartBox) {
    PerfMonitor.end('renderCartFull');
    return;
  }
  
  // Empty state
  if (cart.length === 0) {
    cartBox.innerHTML = `
      <div class="cart-empty">
        <div class="cart-empty-icon">🛒</div>
        <div>السلة فارغة</div>
        <div style="font-size:11px; margin-top:8px;">اضغط على جهاز لإضافته</div>
      </div>
    `;
    return;
  }
  
  // Condition labels
  const conditionLabels = {
    new: 'جديد',
    like_new: 'كالجديد',
    used: 'مستعمل',
    faulty: 'عاطل'
  };
  
  // Render cart items
  const fragment = document.createDocumentFragment();
  
  const _qtySeenFull = new Set();
  cart.forEach((item, index) => {
    // 🔢 أجهزة الصنف الواحد = سطر واحد
    if (item.qtyGroup) {
      if (!_qtySeenFull.has(item.qtyGroup)) { _qtySeenFull.add(item.qtyGroup); fragment.appendChild(renderDeviceGroupFull(item.qtyGroup)); }
      return;
    }
    const div = document.createElement('div');
    div.className = 'cart-item';
    div.draggable = true;
    div.dataset.index = index;
    
    // Calculate item total (price - discount)
    const itemTotal = item.price - (item.discount || 0);
    const profit = itemTotal - item.cost;
    const profitClass = profit >= 0 ? '' : 'negative';
    
    // Accessories HTML
    const accessoriesHtml = (item.accessories || []).map(acc =>
      `<span class="accessory-tag" data-id="${item.id}" data-acc="${escapeHtml(acc).replace(/"/g, '&quot;')}">
        ${escapeHtml(acc)}
        <span class="remove-acc">✕</span>
      </span>`
    ).join('');
    
    div.innerHTML = `
      <div class="cart-item-header">
        <span class="cart-item-name">
          <span class="cart-item-brand">${item.brandIcon || '📱'}</span>
          ${escapeHtml(item.label)}
          <span class="cart-item-condition ${item.condition || ''}">${conditionLabels[item.condition] || ''}</span>
        </span>
        <button class="cart-item-remove" data-id="${item.id}">✕</button>
      </div>

      <div class="cart-item-details">
        ${item.storage ? `<span class="cart-item-detail">💾 ${escapeHtml(item.storage)}</span>` : ''}
        ${item.color ? `<span class="cart-item-detail">🎨 ${escapeHtml(item.color)}</span>` : ''}
      </div>

      ${item.imei1 ? `<span class="cart-item-imei">${posSerialWord() === 'IMEI' ? '📱' : '🔢'} ${posSerialWord()}: ${escapeHtml(item.imei1)}</span>` : ''}
      
      <div class="cart-item-price">
        <input type="number"
               value="${item.price}"
               min="0"
               step="0.01"
               data-id="${item.id}"
               data-field="price"
               class="cart-price-input"
               ${_canEditPrices() ? '' : 'readonly style="opacity:0.7;cursor:not-allowed;"'} />
        <span class="cart-item-total">${fmt(itemTotal)} ج.م</span>
      </div>
      
      <div class="cart-item-discount-row">
        <span style="font-size: 10px; color: var(--warning);">🏷️</span>
        <input type="number" 
               value="${item.discount || ''}" 
               min="0" 
               step="0.01"
               placeholder="خصم"
               data-id="${item.id}"
               data-field="discount"
               class="cart-discount-input" />
        <select data-id="${item.id}" data-field="discountReason" class="cart-discount-reason">
          <option value="" ${!item.discountReason ? 'selected' : ''}>سبب الخصم</option>
          <option value="عميل مميز" ${item.discountReason === 'عميل مميز' ? 'selected' : ''}>عميل مميز</option>
          <option value="عيب بسيط" ${item.discountReason === 'عيب بسيط' ? 'selected' : ''}>عيب بسيط</option>
          <option value="تصفية" ${item.discountReason === 'تصفية' ? 'selected' : ''}>تصفية</option>
          <option value="تفاوض" ${item.discountReason === 'تفاوض' ? 'selected' : ''}>تفاوض</option>
          <option value="أخرى" ${item.discountReason === 'أخرى' ? 'selected' : ''}>أخرى</option>
        </select>
      </div>
      
      <div class="cart-item-notes">
        <input type="text" 
               value="${item.notes || ''}" 
               placeholder="📝 ملاحظات (مثل: العميل طلب شاحن إضافي)"
               data-id="${item.id}"
               data-field="notes"
               class="cart-notes-input" />
      </div>
      
      <div class="cart-item-accessories">
        ${accessoriesHtml}
        <button class="add-accessory-btn" data-id="${item.id}">➕ ملحق</button>
      </div>
      
      <!-- Profit display hidden as per user request -->
      <div class="cart-item-profit ${profitClass}" style="display: none;">
        ${profit >= 0 ? '📈' : '📉'} الربح: ${fmt(profit)} ج.م
      </div>
      ${profit < 0 && item.cost > 0 ? `<div class="below-cost-warning" style="color:#ef4444;font-size:11px;font-weight:600;padding:4px 8px;margin-top:4px;background:rgba(239,68,68,0.1);border-radius:6px;display:flex;align-items:center;gap:4px;">⚠️ بيع بأقل من التكلفة! التكلفة: ${fmt(item.unitCost || item.cost)} ج.م — خسارة: ${fmt(Math.abs(profit))} ج.م</div>` : ''}
    `;
    
    // Drag and drop events
    div.addEventListener('dragstart', handleDragStart);
    div.addEventListener('dragend', handleDragEnd);
    div.addEventListener('dragover', handleDragOver);
    div.addEventListener('drop', handleDrop);
    div.addEventListener('dragleave', handleDragLeave);
    
    fragment.appendChild(div);
  });
  
  cartBox.innerHTML = '';
  cartBox.appendChild(fragment);

  // تسجيل Event Delegation مرة واحدة فقط (بدل كل render)
  initCartEventDelegation();
  PerfMonitor.end('renderCartFull');
}

// Drag and Drop handlers
let draggedItem = null;

function handleDragStart(e) {
  draggedItem = this;
  this.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}

function handleDragEnd(e) {
  this.classList.remove('dragging');
  document.querySelectorAll('.cart-item').forEach(item => {
    item.classList.remove('drag-over');
  });
}

function handleDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  this.classList.add('drag-over');
}

function handleDragLeave(e) {
  this.classList.remove('drag-over');
}

function handleDrop(e) {
  e.preventDefault();
  if (draggedItem !== this) {
    const fromIndex = parseInt(draggedItem.dataset.index);
    const toIndex = parseInt(this.dataset.index);
    
    // Reorder cart array
    const [movedItem] = cart.splice(fromIndex, 1);
    cart.splice(toIndex, 0, movedItem);
    
    renderCart();
    SoundFX.play('add');
  }
  this.classList.remove('drag-over');
}

function handleCartClick(e) {
  const removeBtn = e.target.closest('.cart-item-remove');
  if (removeBtn) {
    const id = Number(removeBtn.dataset.id);
    removeFromCart(id);
    return;
  }
  
  // Add accessory button
  const addAccBtn = e.target.closest('.add-accessory-btn');
  if (addAccBtn) {
    const id = Number(addAccBtn.dataset.id);
    showAccessoryPrompt(id);
    return;
  }
  
  // Remove accessory
  const removeAcc = e.target.closest('.remove-acc');
  if (removeAcc) {
    const tag = removeAcc.closest('.accessory-tag');
    const id = Number(tag.dataset.id);
    const acc = tag.dataset.acc;
    removeAccessory(id, acc);
    return;
  }
}

// Debounced version for summary updates (prevents rapid recalculations)
const debouncedUpdateSummary = debounce(updateSummary, 150);
const debouncedUpdateKPIs = debounce(updateKPIs, 150);

function handleCartInput(e) {
  const input = e.target.closest('.cart-price-input, .cart-discount-input, .cart-notes-input');
  if (input) {
    const id = Number(input.dataset.id);
    const field = input.dataset.field;

    // 🔒 منع تعديل السعر لو مفيش صلاحية
    if (field === 'price' && !_canEditPrices()) {
      e.preventDefault();
      return;
    }

    const value = field === 'notes' ? input.value : (Number(input.value) || 0);

    const item = cart.find(c => c.id === id);
    if (item) {
      // 🔒 التحقق من حد التخفيض المسموح
      if (field === 'price') {
        const check = _checkPriceLimit(item.ask, value);
        if (!check.allowed) {
          if (typeof showToast === 'function') {
            showToast(`⚠️ الحد الأقصى للتخفيض ${check.maxPercent}% — أقل سعر مسموح: ${fmt(check.minPrice)} ج.م`, 'error', 3000);
          }
          input.value = item.price; // رجّع السعر القديم
          return;
        }
      }

      item[field] = value;
      if (field === 'price') {
        item.priceOverridden = true; // تعديل يدوي — لا يُعاد تسعيره عند تبديل وضع الجملة/القطاعي
        const q = item.qty || 1;
        if (q > 0) item.unitPrice = value / q;
      }

      // Update total display immediately for visual feedback
      if (field === 'price' || field === 'discount') {
        const itemTotal = item.price - (item.discount || 0);
        const cartItem = input.closest('.cart-item');
        const totalSpan = cartItem.querySelector('.cart-item-total');
        if (totalSpan) totalSpan.textContent = fmt(itemTotal) + ' ج.م';

        // ⚠️ تنبيه البيع بأقل من التكلفة
        const unitCost = item.unitCost || item.cost || 0;
        let warnEl = cartItem.querySelector('.below-cost-warning');
        if (unitCost > 0 && itemTotal < unitCost) {
          if (!warnEl) {
            warnEl = document.createElement('div');
            warnEl.className = 'below-cost-warning';
            warnEl.style.cssText = 'color:#ef4444;font-size:11px;font-weight:600;padding:4px 8px;margin-top:4px;background:rgba(239,68,68,0.1);border-radius:6px;display:flex;align-items:center;gap:4px;';
            cartItem.appendChild(warnEl);
          }
          const loss = unitCost - itemTotal;
          warnEl.innerHTML = `⚠️ بيع بأقل من التكلفة! التكلفة: ${fmt(unitCost)} ج.م — خسارة: ${fmt(loss)} ج.م`;
          warnEl.style.display = 'flex';
        } else if (warnEl) {
          warnEl.style.display = 'none';
        }
      }

      // Debounced updates for performance
      debouncedUpdateSummary();
      debouncedUpdateKPIs();

      // ✅ v1.2.7: تحديث مودال إتمام البيع إذا كان مفتوحاً
      const checkoutModal = document.getElementById('checkoutModal');
      if (checkoutModal && checkoutModal.classList.contains('show')) {
        renderUnifiedCartItems();
        updateCheckoutTotals();
      }
    }
  }
}

function handleCartChange(e) {
  const select = e.target.closest('.cart-discount-reason');
  if (select) {
    const id = Number(select.dataset.id);
    const item = cart.find(c => c.id === id);
    if (item) {
      item.discountReason = select.value;
    }
  }
}

// Accessory functions
function showAccessoryPrompt(id) {
  const accessoryOptions = [
    'شاحن', 'سماعة', 'جراب', 'اسكرينة', 'كابل', 'باور بانك', 'حامل سيارة', 'أخرى'
  ];
  
  const accessory = prompt(
    'اختر أو اكتب الملحق:\n\n' + 
    accessoryOptions.map((a, i) => `${i + 1}. ${a}`).join('\n') +
    '\n\nأو اكتب اسم الملحق مباشرة:'
  );
  
  if (!accessory) return;
  
  // Check if number was entered
  const num = parseInt(accessory);
  const finalAccessory = (num >= 1 && num <= accessoryOptions.length) 
    ? accessoryOptions[num - 1] 
    : accessory.trim();
  
  if (finalAccessory) {
    addAccessory(id, finalAccessory);
  }
}

function addAccessory(id, accessory) {
  const item = cart.find(c => c.id === id);
  if (!item) return;
  
  if (!item.accessories) item.accessories = [];
  
  // Avoid duplicates
  if (!item.accessories.includes(accessory)) {
    item.accessories.push(accessory);
    renderCart();
    SoundFX.play('add');
    showToast(`تمت إضافة ${accessory}`, 'success', 1500);
  } else {
    showToast('الملحق موجود بالفعل', 'warning');
  }
}

function removeAccessory(id, accessory) {
  const item = cart.find(c => c.id === id);
  if (!item || !item.accessories) return;
  
  item.accessories = item.accessories.filter(a => a !== accessory);
  renderCart();
  SoundFX.play('remove');
}

// ═══════════════════════════════════════════════════════════════
// 💰 SUMMARY & DISCOUNT
// ═══════════════════════════════════════════════════════════════

// Optimized: Single-pass calculation for all cart totals
function calculateCartTotals() {
  const pct = Number(discPct?.value || 0);
  const val = Number(discVal?.value || 0);

  // ✅ FIX (#7): اضبط خصم كل صنف في حدود [0, السعر] قبل أي حساب — يمنع سطر بقيمة سالبة.
  // ده الـ chokepoint اللي بيتنادى مع كل تغيير في السلة، فكل القراءات بعده بتبقى مضبوطة.
  cart.forEach(item => {
    const price = Number(item.price) || 0;
    let d = Number(item.discount) || 0;
    if (d < 0) d = 0;
    if (d > price) d = price;
    item.discount = d;
  });

  // Single reduce for all calculations - O(n) instead of O(3n)
  const totals = cart.reduce((acc, item) => {
    acc.subtotal += item.price || 0;
    acc.totalCost += item.cost || 0;
    acc.itemDiscounts += item.discount || 0;
    return acc;
  }, { subtotal: 0, totalCost: 0, itemDiscounts: 0 });

  const afterItemDiscounts = totals.subtotal - totals.itemDiscounts;

  // Calculate global discount — ✅ FIX (#7): واحد بس (نسبة أو ثابت)، مش الاتنين، بسقف 50%
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = afterItemDiscounts * (pct / 100);
  else if (val > 0) globalDiscount = val;
  const _maxGD = afterItemDiscounts * (MAX_DISCOUNT_PERCENT / 100);
  if (globalDiscount > _maxGD) globalDiscount = _maxGD;
  if (globalDiscount < 0) globalDiscount = 0;

  const totalDiscount = totals.itemDiscounts + globalDiscount;
  const net = Math.max(0, totals.subtotal - totalDiscount);
  // 🧾 الضريبة فوق الصافي — الربح من غيرها (مش فلوس المحل)
  const vat = posVatOn(net);
  const total = net + vat;
  const profit = net - totals.totalCost;

  return {
    subtotal: totals.subtotal,
    totalCost: totals.totalCost,
    itemDiscounts: totals.itemDiscounts,
    globalDiscount,
    totalDiscount,
    vat,
    vatRate: posVatConfig().rate,
    total,
    profit
  };
}

// ═══════════════════════════════════════════════════════════════
// 🧾 ضريبة القيمة المضافة (إعدادات vatEnabled / vatRate) — بتتحسب على
//    الصافي بعد الخصم (بدون الرسوم الإضافية) وبتتضاف **فوق** السعر.
//    الضريبة لكل صنف بتتقرّب لأقرب قرش وبتتبعت للسيرفر داخل السعر مع
//    `vat_amount` لوحدها — السيرفر بيتحقق منها بنفس النسبة.
// ═══════════════════════════════════════════════════════════════
function posVatConfig() {
  try {
    const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
    const enabled = s.vatEnabled === true || s.vatEnabled === 'true';
    const r = Number(s.vatRate);
    return { enabled, rate: enabled ? ((isFinite(r) && r > 0) ? r : 14) : 0 };
  } catch (e) { return { enabled: false, rate: 0 }; }
}
function posVatOn(net) {
  const c = posVatConfig();
  if (!c.enabled || !(net > 0)) return 0;
  return elosDp() === 3 ? Math.round(net * c.rate * 10) / 1000 : Math.round(net * c.rate) / 100;
}

function updateSummary() {
  // Use optimized single-pass calculation
  const { subtotal, totalCost, totalDiscount, vat, vatRate, total, profit } = calculateCartTotals();

  // Batch DOM updates using requestAnimationFrame for better performance
  requestAnimationFrame(() => {
    // Update display in sidebar
    if (sSubtotal) sSubtotal.textContent = fmt(subtotal);
    if (sDiscount) sDiscount.textContent = fmt(totalDiscount);
    if (sTotal) sTotal.textContent = fmt(total);

    // 🧾 صف الضريبة — بيظهر بس لما الإعداد شغّال وفيه ضريبة
    const vatRow = DOMCache.byId('vatRow');
    if (vatRow) {
      vatRow.style.display = vat > 0 ? 'flex' : 'none';
      const sVat = DOMCache.byId('sVat');
      const sVatRate = DOMCache.byId('sVatRate');
      if (sVat) sVat.textContent = fmt(vat);
      if (sVatRate) sVatRate.textContent = String(vatRate);
    }

    // Update profit display (using cached element)
    const sProfit = DOMCache.byId('sProfit');
    if (sProfit) {
      sProfit.textContent = fmt(profit);
      sProfit.style.color = profit >= 0 ? 'var(--cyan)' : 'var(--danger)';
    }

    // Show/hide discount row (using cached element)
    const discountRow = DOMCache.byId('discountRow');
    if (discountRow) {
      discountRow.style.display = totalDiscount > 0 ? 'flex' : 'none';
    }

    // Update display in modal
    if (sSubtotalModal) sSubtotalModal.textContent = fmt(subtotal);
    if (sDiscountModal) sDiscountModal.textContent = fmt(totalDiscount);
    if (sTotalModal) sTotalModal.textContent = fmt(total);

    // Enable/disable buttons with dynamic tooltip
    const isCartEmpty = cart.length === 0;
    if (btnCheckout) btnCheckout.disabled = isCartEmpty;
    if (btnOpenCart) {
      btnOpenCart.disabled = isCartEmpty;
      // Update tooltip based on cart state
      btnOpenCart.title = isCartEmpty
        ? 'السلة فارغة - أضف منتجات أولاً (F2)'
        : `إتمام البيع - ${cart.length} عنصر (F2)`;
    }

    // Update checkout button amount (using cached element)
    const checkoutAmount = DOMCache.byId('checkoutAmount');
    if (checkoutAmount) {
      checkoutAmount.textContent = fmt(total) + ' ج.م';
    }

    // Update payment summary
    updatePaymentSummary(total);
  }); // End of requestAnimationFrame
}

// Split payment management
function updatePaymentSummary(total) {
  const paymentSummary = document.getElementById('paymentSummary');
  const paymentStatus = document.getElementById('paymentStatus');
  
  if (!paymentSummary || !paymentStatus) return;
  
  const payments = document.querySelectorAll('.split-payment-row');
  let totalPaid = 0;
  
  payments.forEach(row => {
    const amountInput = row.querySelector('.payment-amount');
    if (amountInput) {
      totalPaid += Number(amountInput.value) || 0;
    }
  });
  
  if (totalPaid > 0 || payments.length > 1) {
    paymentSummary.style.display = 'block';
    const remaining = total - totalPaid;
    
    if (remaining > 0) {
      paymentStatus.innerHTML = `<span class="remaining">متبقي: ${fmt(remaining)} ج.م</span>`;
    } else if (remaining < 0) {
      paymentStatus.innerHTML = `<span class="remaining">زيادة: ${fmt(Math.abs(remaining))} ج.م</span>`;
    } else {
      paymentStatus.innerHTML = `<span class="complete">✅ المبلغ مكتمل</span>`;
    }
  } else {
    paymentSummary.style.display = 'none';
  }
}

// Discount input handlers (debounced to prevent rapid recalculations)
discPct?.addEventListener('input', () => {
  discVal.value = ''; // Clear fixed discount when using percentage
  debouncedUpdateSummary();
});

discVal?.addEventListener('input', () => {
  discPct.value = ''; // Clear percentage when using fixed discount
  debouncedUpdateSummary();
});

// ═══════════════════════════════════════════════════════════════
// ✅ CHECKOUT
// ═══════════════════════════════════════════════════════════════

async function checkout() {
  if (cart.length === 0) {
    showToast('السلة فارغة', 'warning');
    return;
  }

  // ✅ التحقق من أن كل عنصر له سعر بيع
  const zeroPriceItems = cart.filter(item => !item.price || item.price <= 0);
  if (zeroPriceItems.length > 0) {
    const names = zeroPriceItems.map(item => item.model || item.name || 'منتج').join('، ');
    showToast(`⚠️ لا يمكن البيع بسعر صفر: ${names}`, 'error');
    return;
  }

  if (isLoading) return;
  if (!ensurePosSellerChosen()) return;
  // 🧾 P4: فحص بدري للفاتورة المحجوزة — الآجل/التقسيط/الاستبدال مش في المسار الذرّي (قرار 3).
  //    (الدفع الجزئي والضريبة بيتفحصوا تاني جوّه قبل pos-checkout)
  if (window.PosHeld && window.PosHeld.isActive() && !window.PosHeld.active().converted) {
    const _early = window.PosHeld.atomicEligibility({
      method: checkoutPaymentMethod,
      tradein: !!document.getElementById('tradeinToggleCheckbox')?.checked,
    });
    if (!_early.ok) { await window.PosHeld.convertActive(_early.label); return; }
  }
  posCheckoutSellerName = posSelectedSeller()?.name || '';
  posCheckoutInvoiceNote = posInvoiceNoteText();
  isLoading = true;
  // ✅ FIX (#5): تعطيل زر البيع أثناء المعالجة — حماية إضافية بصرية وفعلية ضد الإرسال المزدوج
  if (btnCheckout) btnCheckout.disabled = true;

  // ✅ FIX: Safety timeout — لو الـ checkout اتعلق أكتر من 60 ثانية، فك الـ lock
  const checkoutSafetyTimer = setTimeout(() => {
    if (isLoading) {
      Logger.warn('[CHECKOUT] Safety timeout: resetting isLoading after 60s');
      isLoading = false;
      UILoader.hide('checkout');
    }
  }, 60000);

  // Show loading overlay
  UILoader.show('جاري إتمام عملية البيع...', 'checkout');

  try {
    // ✅ DEBUG: Log payment method at start
    console.log('[CHECKOUT] Starting checkout with paymentMethod:', checkoutPaymentMethod);

    // Get values from unified checkout modal
    // 🔴 لما الطرف مورد، خانات «اسم العميل» بتكون **مخفية ومفضّية** (ده
    //    مقصود عشان مايتبعتش عميل ومورد مع بعض). فكان بيتسجّل اسم فاضي،
    //    وكل شاشات العرض (الفاتورة · الطباعة · الواتساب · قايمة الفواتير)
    //    بترجع للافتراضي «عميل نقدي» — والمحل باع لمورد باسمه.
    //    الاسم بيتكتب في نفس العمود عشان كل المسارات دي تشتغل من غير تعديل.
    const customerName = (posPartyType === 'supplier' && selectedSupplierName)
      ? selectedSupplierName
      : (document.getElementById('checkoutName')?.value.trim() || '');
    const customerPhone = document.getElementById('checkoutPhone')?.value.trim() || '';

    // Get paid now amount for deferred/installment payment
    let paidNowAmount = 0;
    if (checkoutPaymentMethod === 'installment') {
      paidNowAmount = Number(document.getElementById('installmentDownPayment')?.value || 0);
    } else {
      paidNowAmount = Number(document.getElementById('checkoutPaidNow')?.value || 0);
    }
    console.log('[CHECKOUT] paidNowAmount:', paidNowAmount, 'method:', checkoutPaymentMethod);

    // Collect payment methods
    const paymentMethods = [];

    // Check if using unified checkout split payment
    if (typeof checkoutPaymentMethod !== 'undefined' && checkoutPaymentMethod === 'split') {
      // Get values from unified split inputs
      const splitCash = Number(document.getElementById('splitCash')?.value || 0);
      const splitCard = Number(document.getElementById('splitCard')?.value || 0);
      const splitTransfer = Number(document.getElementById('splitTransfer')?.value || 0);
      
      // Get wallet IDs for split payment
      const splitCashWalletId = document.getElementById('splitCashWalletSelect')?.value 
        ? parseInt(document.getElementById('splitCashWalletSelect').value) : null;
      const splitCardWalletId = document.getElementById('splitCardWalletSelect')?.value 
        ? parseInt(document.getElementById('splitCardWalletSelect').value) : null;
      const splitTransferWalletId = document.getElementById('splitTransferWalletSelect')?.value 
        ? parseInt(document.getElementById('splitTransferWalletSelect').value) : null;

      if (splitCash > 0) {
        paymentMethods.push({ 
          method: 'cash', 
          amount: splitCash,
          wallet_id: splitCashWalletId
        });
      }
      if (splitCard > 0) {
        paymentMethods.push({ 
          method: 'mobile_wallet', 
          amount: splitCard,
          wallet_id: splitCardWalletId
        });
      }
      if (splitTransfer > 0) {
        paymentMethods.push({
          method: 'bank',
          amount: splitTransfer,
          wallet_id: splitTransferWalletId
        });
      }

      // ═══════════════════════════════════════════════════════════════
      // 🔒 PHASE 1 VALIDATION: Split Payment Total Validation
      // ═══════════════════════════════════════════════════════════════
      const splitTotal = splitCash + splitCard + splitTransfer;
      const subtotalForValidation = sum(cart, 'price');
      const itemDiscountsForValidation = cart.reduce((t, item) => t + (item.discount || 0), 0);
      const pctForValidation = Number(document.getElementById('checkoutDiscPct')?.value || 0);
      const valForValidation = Number(document.getElementById('checkoutDiscVal')?.value || 0);
      let globalDiscountForValidation = 0;
      if (pctForValidation > 0) globalDiscountForValidation = (subtotalForValidation - itemDiscountsForValidation) * (pctForValidation / 100);
      else if (valForValidation > 0) globalDiscountForValidation = valForValidation;
      const _maxGDV = (subtotalForValidation - itemDiscountsForValidation) * (MAX_DISCOUNT_PERCENT / 100);
      if (globalDiscountForValidation > _maxGDV) globalDiscountForValidation = _maxGDV;
      // ⭐ خصم نقاط الولاء لازم يدخل في إجمالي التحقق (بعد سقف الخصم اليدوي — النقاط
      //    معفية منه زي checkout بالظبط)، وإلا الدفع المقسم مع نقاط بيترفض دايماً
      //    لأن شاشة التقسيم بتعرض الإجمالي بعد خصم النقاط والتحقق هنا كان من غيره
      const loyaltyValForValidation = getLoyaltyRedeemPoints() * (loyaltyState.pointValue || 0);
      globalDiscountForValidation += loyaltyValForValidation;
      // ✅ FIX (#7): شمل الاستبدال والرسوم الإضافية في إجمالي التحقق عشان يطابق المبلغ الفعلي المسجّل
      const tradeinForValidation = document.getElementById('tradeinToggleCheckbox')?.checked ? Number(document.getElementById('tradeinDeviceValue')?.value || 0) : 0;
      const extraFeesForValidation = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);
      // 🧾 الضريبة على الصافي بعد الخصم (الاستبدال والرسوم برّه الوعاء)
      const vatForValidation = posVatOn(subtotalForValidation - itemDiscountsForValidation - globalDiscountForValidation);
      const grandTotalForValidation = Math.max(0, subtotalForValidation - itemDiscountsForValidation - globalDiscountForValidation - tradeinForValidation + extraFeesForValidation + vatForValidation);

      // Validate split total matches grandTotal (tolerance 0.01)
      if (Math.abs(splitTotal - grandTotalForValidation) > elosEps()) {
        const diff = grandTotalForValidation - splitTotal;
        if (diff > 0) {
          showToast(`⚠️ مجموع الدفع المقسم أقل من الإجمالي بـ ${fmt(diff)} ج.م`, 'error');
        } else {
          showToast(`⚠️ مجموع الدفع المقسم يزيد عن الإجمالي بـ ${fmt(Math.abs(diff))} ج.م`, 'error');
        }
        isLoading = false;
        UILoader.hide('checkout');
        return;
      }
    } else {
      // ✅ FIX Bug#1: Single payment method - الـ wallet_id لازم يتبعت دايماً
      // ملغيين الـ fallback للـ .split-payment-row القديمة لأنها كانت بتبعت بدون wallet_id
      // وده كان بيخلي الـ sale يتسجل في محفظة غلط
    }

    const subtotal = sum(cart, 'price');

    // Calculate individual item discounts
    const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);

    // Calculate global discount from unified checkout modal
    let globalDiscount = 0;
    let pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
    const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
    const afterItemDiscounts = subtotal - itemDiscounts;

    // Security: Enforce maximum discount percentage
    if (pct > MAX_DISCOUNT_PERCENT) {
      pct = MAX_DISCOUNT_PERCENT;
      document.getElementById('checkoutDiscPct').value = MAX_DISCOUNT_PERCENT;
      showToast(`الحد الأقصى للخصم هو ${MAX_DISCOUNT_PERCENT}%`, 'warning');
    }

    // ✅ FIX (#7): امنع جمع النسبة + المبلغ الثابت معاً (كان بيستخدم +=) — واحد بس، الأولوية للنسبة
    if (pct > 0) {
      globalDiscount = afterItemDiscounts * (pct / 100);
    } else if (val > 0) {
      globalDiscount = val;
    }
    // ✅ FIX (#7): سقف الخصم الكلي (حتى الثابت) بحد أقصى MAX_DISCOUNT_PERCENT من قيمة الأصناف
    const maxGlobalDiscount = afterItemDiscounts * (MAX_DISCOUNT_PERCENT / 100);
    if (globalDiscount > maxGlobalDiscount) {
      globalDiscount = maxGlobalDiscount;
      showToast(`الحد الأقصى للخصم هو ${MAX_DISCOUNT_PERCENT}% من قيمة الأصناف`, 'warning');
    }
    if (globalDiscount < 0) globalDiscount = 0;

    // ⭐ خصم نقاط الولاء — بيتضاف لمجمّع الخصم العام عشان يتوزع على الأصناف
    //    بنفس آلية التوزيع النسبي الموجودة. معفي من MAX_DISCOUNT_PERCENT لأن
    //    ده سقف الخصم اليدوي للكاشير — سقف النقاط بيتحقق سيرفر-سايد.
    const loyaltyRedeemPoints = getLoyaltyRedeemPoints();
    const loyaltyRedeemValue = loyaltyRedeemPoints > 0 ? loyaltyRedeemPoints * loyaltyState.pointValue : 0;
    if (loyaltyRedeemValue > 0) globalDiscount += loyaltyRedeemValue;

    // ⚠️ منع البيع بالخسارة: فحص openCheckoutModal المبكر بيشوف خصم الصنف بس،
    //    لكن السيرفر بيحسب بنصيب الصنف من الخصم العام (شامل النقاط) كمان —
    //    من غير الفحص ده الصفقة كانت بتعدي المودال وبعدين كل الإرسالات بترفض
    if (globalDiscount > 0) {
      const _lossPolicy = (JSON.parse(localStorage.getItem('appSettings') || '{}')).lossSalePolicy || 'allow_warn';
      if (_lossPolicy === 'block') {
        const _baseForShares = subtotal - itemDiscounts;
        const _blocked = cart.filter(item => {
          const unitCost = item.unitCost || item.cost || 0;
          if (!(unitCost > 0)) return false;
          const itemNet = (item.price || 0) - (item.discount || 0);
          const share = _baseForShares > 0 ? elosRound(globalDiscount * (itemNet / _baseForShares)) : 0;
          return itemNet - share < unitCost;
        });
        if (_blocked.length > 0) {
          showToast(`⛔ الخصم (شامل خصم النقاط) هينزل ${_blocked.length} صنف تحت التكلفة والبيع بالخسارة ممنوع في الإعدادات — قلّل الخصم أو النقاط`, 'error', 6000);
          isLoading = false;
          UILoader.hide('checkout');
          return;
        }
      }
    }

    const totalDiscount = itemDiscounts + globalDiscount;

    // Trade-in value (قيمة الاستبدال)
    const tradeinCheckbox = document.getElementById('tradeinToggleCheckbox');
    const tradeinValue = tradeinCheckbox?.checked ? Number(document.getElementById('tradeinDeviceValue')?.value || 0) : 0;

    // ✅ قراءة الرسوم الإضافية (شحن/توصيل)
    const checkoutExtraFees = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);

    // 🧾 الضريبة على الصافي بعد الخصم — نفس updateCheckoutTotals وتوزيع الدفع على الأصناف
    //    (cartTotalAfterDiscount). كانت ناقصة هنا فإجمالي الدفع كان من غير ضريبة، وتوزيع
    //    المدفوع بيقارنه بإجمالي شامل الضريبة → أي عميل كاش بيبان «دافع ناقص» ويترفض
    //    برسالة «البيع فيه مبلغ غير مدفوع» إلا لو مربوط بعميل مسجّل.
    const checkoutVat = posVatOn(subtotal - totalDiscount);
    // حساب المبلغ الفعلي بعد الخصم والاستبدال + الرسوم الإضافية + الضريبة
    const netAmount = subtotal - totalDiscount + checkoutVat - tradeinValue + checkoutExtraFees;

    // 🔄 معالجة حالة الاستبدال - لما العميل له فلوس (قيمة الاستبدال أعلى)
    const customerDueAmount = netAmount < 0 ? Math.abs(netAmount) : 0; // المبلغ المستحق للعميل
    const total = netAmount < 0 ? 0 : Math.max(MIN_SALE_PRICE, netAmount);

    // 💰 قيمة البيع الفعلية للتسجيل في المحفظة (قبل خصم الاستبدال)
    // في حالة الاستبدال: قيمة الجهاز المباع - الخصومات (من غير الاستبدال) + الرسوم الإضافية
    const saleValueForLedger = subtotal - totalDiscount + checkoutVat + checkoutExtraFees;   // شامل الضريبة (العميل دفعها)

    // إذا العميل له فلوس من الاستبدال، يجب اختيار محفظة للدفع منها
    if (customerDueAmount > 0) {
      // التحقق من اختيار محفظة للدفع للعميل
      const refundWalletSelect = document.getElementById('tradeinRefundWallet');
      if (!refundWalletSelect || !refundWalletSelect.value) {
        showToast('⚠️ يجب اختيار المحفظة لدفع الفرق للعميل', 'warning');
        isLoading = false;
        UILoader.hide('checkout');
        // إظهار خيارات المحفظة
        showTradeInRefundWalletModal(customerDueAmount);
        return;
      }
    }

    // Security: Prevent zero or too low price sales (فقط لو مش استبدال العميل له فلوس)
    if (customerDueAmount === 0 && total < MIN_SALE_PRICE && subtotal > 0) {
      showToast('لا يمكن البيع بسعر أقل من ' + MIN_SALE_PRICE + ' ج.م', 'error');
      isLoading = false;
      return;
    }

    // Get selected payment method from unified checkout
    const selectedMethod = (typeof checkoutPaymentMethod !== 'undefined' && checkoutPaymentMethod !== 'split' && checkoutPaymentMethod !== 'deferred' && checkoutPaymentMethod !== 'installment')
      ? checkoutPaymentMethod
      : checkoutPaymentMethod === 'installment' ? 'installment' : 'cash';

    // Calculate actual paid amount
    // 🔧 لو العميل له فلوس من الاستبدال، المدفوع الفعلي = قيمة المبيع (مش 0)
    // لأن قيمة الجهاز المباع بتتسجل كمبيعات، وفرق الاستبدال بيتسجل كسحب منفصل
    let actualPaid = customerDueAmount > 0 ? saleValueForLedger : total;

    // ✅ NEW: Check if deferred payment method is selected
    const isDeferredPaymentMethod = checkoutPaymentMethod === 'deferred' || checkoutPaymentMethod === 'installment';

    if (isDeferredPaymentMethod) {
      // ✅ طريقة الدفع "آجل" أو "تقسيط" - استخدام المدفوع الآن (المقدم)
      actualPaid = paidNowAmount; // paidNowAmount already set correctly above for both deferred and installment

      // ✅ CRITICAL: مسح كل طرق الدفع السابقة
      paymentMethods.length = 0;

      if (paidNowAmount > 0) {
        // ✅ v1.2.7: دفع جزئي آجل - استخدام المحفظة المختارة من القائمة المنسدلة
        let walletId = deferredWalletId;
        let walletType = 'cash';

        // إذا لم يتم اختيار محفظة، استخدم الافتراضية
        if (!walletId) {
          const defaultWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);
          if (defaultWallet) {
            walletId = defaultWallet.id;
          }
        }

        // تحديد نوع المحفظة من ID
        if (walletId) {
          const selectedWallet = paymentWallets.find(w => w.id === walletId);
          if (selectedWallet) {
            walletType = selectedWallet.type;
          }
        }

        paymentMethods.push({ method: walletType, amount: paidNowAmount, wallet_id: walletId });
      }
      // إذا paidNowAmount === 0، لا يتم إضافة أي طريقة دفع = لا يتم إدخال شيء في cash_ledger
    } else if (paidNowAmount > 0 && paymentMethods.length === 0) {
      // Legacy: paidNowAmount without deferred method
      actualPaid = paidNowAmount;
      paymentMethods.push({ method: selectedMethod, amount: paidNowAmount });
    } else {
      // Use payment methods total
      const totalFromMethods = paymentMethods.reduce((sum, p) => sum + p.amount, 0);
      if (totalFromMethods > 0) {
        actualPaid = totalFromMethods;
      }
    }

    // Calculate remaining
    const remaining = total - actualPaid;

    // ✅ Debug log for deferred payment
    console.log('🔴🔴🔴 [CHECKOUT] Payment Method Debug:', {
      checkoutPaymentMethod,
      isDeferredPaymentMethod,
      paidNowAmount,
      total,
      actualPaid,
      remaining,
      paymentMethodsCount: paymentMethods.length,
      paymentMethods: JSON.stringify(paymentMethods)
    });

    // ✅ CRITICAL: Verify deferred is working
    if (isDeferredPaymentMethod) {
      console.log('🟢🟢🟢 DEFERRED MODE ACTIVE - actualPaid should be:', paidNowAmount, 'paymentMethods should be empty:', paymentMethods.length === 0);
    }

    // Check if saving new client is requested
    const saveNewClientCheckbox = document.getElementById('saveNewClientCheckbox');
    const shouldSaveNewClient = saveNewClientCheckbox?.checked && !selectedClientId && (customerName || customerPhone);

    // If saving new client, create them first
    console.log('🔵 [NEW CLIENT]', { shouldSaveNewClient, selectedClientId, customerName, customerPhone, checkboxChecked: saveNewClientCheckbox?.checked });
    if (shouldSaveNewClient) {
      try {
        const newClientRes = await fetch('elos-db://clients-add', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: customerName || 'عميل جديد',
            phone: customerPhone || '',
            address: '',
            notes: 'تم إضافته من نقطة البيع',
            client_type: 'sales'
          })
        });

        const newClientData = await newClientRes.json();
        if (newClientRes.ok && newClientData.id) {
          selectedClientId = newClientData.id;

          // Add to local clients list
          clientsList.push({
            id: newClientData.id,
            name: customerName,
            phone: customerPhone,
            balance: 0
          });

          Logger.log('[CHECKOUT] New client saved, ID:', selectedClientId);
          showToast(`تم حفظ العميل "${customerName}" بنجاح`, 'success');
        } else {
          Logger.error('Failed to save new client:', newClientData.error || 'unknown');
          showToast(newClientData.error || 'فشل حفظ العميل الجديد', 'warning');
        }
      } catch (e) {
        Logger.error('Error saving new client:', e);
        showToast('فشل حفظ العميل الجديد، سيتم المتابعة كعميل نقدي', 'warning');
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 🔒 PHASE 1 VALIDATION: Deferred Payment Requires Client
    // ═══════════════════════════════════════════════════════════════
    // Check both: explicit deferred method OR remaining > 0 (implicit deferred)
    const isDeferredPayment = checkoutPaymentMethod === 'deferred' || remaining > 0;
    console.log('🔐 [DEFERRED CHECK]', { isDeferredPayment, selectedClientId, checkoutPaymentMethod, remaining, shouldSaveNewClient });
    // 🔴 المورد طرف متتبّع — الباقي بيتقيّد على دفتره فمش «بيع شبح».
    //    (السيرفر بيسمح بيه أصلاً؛ ده الحارس المقابل في الواجهة.)
    if (isDeferredPayment && !selectedClientId && !selectedSupplierId) {
      // لو الـ user علّم "حفظ كعميل جديد" وكتب اسم بس التسجيل فشل
      if (shouldSaveNewClient || (customerName && !selectedClientId)) {
        showToast('⚠️ فشل حفظ العميل الجديد. تأكد من البيانات وأعد المحاولة', 'error');
      } else {
        showToast('⚠️ يجب اختيار عميل مسجل للبيع بالآجل', 'error');
      }
      isLoading = false;
      UILoader.hide('checkout');
      return;
    }

    // If no payment entered, use selected payment method from unified checkout
    // ✅ CRITICAL: Skip this for full deferred payment (actualPaid === 0)
    // 🔄 حالة "العميل له فلوس" (قيمة الاستبدال ≥ الفاتورة): مفيش أي كاش داخل —
    //    القيد القديم كان بيسجل دخل كاش وهمي بقيمة المبيع كله في اللدجر
    if (paymentMethods.length === 0 && !isDeferredPaymentMethod && customerDueAmount === 0) {
      const paymentAmount = total;

      // Get wallet_id for single payment method
      const walletSelect = document.getElementById('checkoutWalletSelect');
      let walletId = walletSelect?.value ? parseInt(walletSelect.value) : null;

      // ✅ FIX: التحقق إن الـ wallet_id فعلاً من نوع الدفع المختار
      // لو الـ dropdown فيه قيمة قديمة من نوع مختلف — نتجاهلها
      if (walletId && selectedMethod) {
        const walletTypeMap = { cash: 'cash', mobile_wallet: 'mobile_wallet', bank: 'bank' };
        const expectedType = walletTypeMap[selectedMethod] || 'cash';
        const walletInfo = paymentWallets.find(w => w.id === walletId);
        if (walletInfo && walletInfo.type !== expectedType) {
          console.warn(`[CHECKOUT] ⚠️ wallet_id ${walletId} (${walletInfo.type}) doesn't match selectedMethod (${selectedMethod}). Resetting.`);
          walletId = null; // الـ backend هيستخدم ensureWalletId
        }
      }

      paymentMethods.push({
        method: selectedMethod,
        amount: paymentAmount,
        wallet_id: walletId
      });
      actualPaid = paymentAmount;
    }

    // 🔄 الاستبدال = تحصيل عيني: بيتسجل كطريقة دفع ضمن الفاتورة عشان "المدفوع"
    // يطلع بكامل قيمة الفاتورة (كاش + جهاز الزبون) ومفيش "متبقي" وهمي في العرض
    // والتقارير. الباك اند بيتجاهل trade_in في اللدجر — الدرج بياخد الكاش الفعلي بس.
    if (tradeinValue > 0) {
      paymentMethods.push({ method: 'trade_in', amount: tradeinValue });
      actualPaid += tradeinValue;
    }
    
    // Confirm
    const deviceCount = cart.filter(c => !c.type || c.type === 'device').length;
    const accessoryCount = cart.filter(c => c.type === 'accessory').reduce((sum, c) => sum + c.qty, 0);
    const repairPartCount = cart.filter(c => c.type === 'repair_part').reduce((sum, c) => sum + c.qty, 0);

    let confirmMsg = `تأكيد البيع:\n\nالإجمالي: ${fmt(total)} ج.م\n`;
    if (deviceCount > 0) confirmMsg += `عدد الأجهزة: ${deviceCount}\n`;
    if (accessoryCount > 0) confirmMsg += `عدد الإكسسوارات: ${accessoryCount}\n`;
    if (repairPartCount > 0) confirmMsg += `عدد قطع الغيار: ${repairPartCount}\n`;
    
    if (totalDiscount > 0) {
      confirmMsg += `الخصم: ${fmt(totalDiscount)} ج.م\n`;
    }

    if (tradeinValue > 0) {
      confirmMsg += `🔄 قيمة الاستبدال: ${fmt(tradeinValue)} ج.م\n`;
    }

    if (remaining > 0 || isDeferredPaymentMethod) {
      confirmMsg += `\n⏳ طريقة الدفع: آجل`;
      confirmMsg += `\n💰 المدفوع الآن: ${fmt(actualPaid)} ج.م`;
      confirmMsg += `\n⚠️ المتبقي على العميل: ${fmt(remaining)} ج.م\n`;
    }
    
    if (paymentMethods.length > 1) {
      confirmMsg += `\nطرق الدفع:\n`;
      paymentMethods.forEach(p => {
        const methodNames = {
          cash: 'كاش سائل',
          mobile_wallet: 'محفظة إلكترونية',
          bank: 'حساب بنكي',
          deferred: 'آجل', DEFERRED: 'آجل', credit: 'آجل'
        };
        confirmMsg += `- ${methodNames[p.method] || p.method}: ${fmt(p.amount)} ج.م\n`;
      });
    }
    
    // Confirmation is already handled by the unified checkout modal
    // No need for additional confirm dialog
    
    // Separate devices, accessories, and repair parts
    const deviceItems = cart.filter(c => !c.type || c.type === 'device');
    const accessoryItems = cart.filter(c => c.type === 'accessory');
    const repairPartItems = cart.filter(c => c.type === 'repair_part');

    // Process each device
    let successCount = 0;
    const errors = [];
    // ✅ FIX (#1): تتبّع الأصناف الفاشلة بالـ id (مش بالـ label) — أصناف بنفس الاسم
    // كانت بتتلخبط في المطابقة فيحصل بيع مزدوج أو حذف الصنف الغلط.
    const failedIds = new Set();

    // Determine primary payment method
    // ✅ للبيع الآجل الكامل (بدون دفع) نستخدم 'deferred' كطريقة دفع
    const primaryMethod = isDeferredPaymentMethod && paymentMethods.length === 0
      ? (checkoutPaymentMethod === 'installment' ? 'installment' : 'deferred')
      : (paymentMethods.length > 1 ? 'mixed' : (paymentMethods.length === 1 ? paymentMethods[0].method : 'cash'));

    // Generate unique invoice number using the new unified system
    let invoiceNumber;
    try {
      const invoiceRes = await fetch('elos-db://invoice-number/sale');
      const invoiceData = await invoiceRes.json();
      if (invoiceData.success) {
        invoiceNumber = invoiceData.invoiceNumber;
      } else {
        // Fallback to old format if API fails
        invoiceNumber = `SAL-${Date.now()}`;
      }
    } catch (e) {
      Logger.error('Failed to get invoice number:', e);
      invoiceNumber = `SAL-${Date.now()}`;
    }

    // 🔄 TRADE-IN: معالجة جهاز الاستبدال (إن وجد)
    const tradeinData = getTradeInData();
    if (tradeinData) {
      // التحقق من صحة بيانات الاستبدال
      const tradeinValidation = validateTradeIn();
      if (!tradeinValidation.valid) {
        showToast(tradeinValidation.message, 'error');
        isLoading = false;
        return;
      }
      // 📎 صور بطاقة البائع — فحص الحدود قبل ما الجهاز يتسجل
      const tradeinPhotos = window.ElosPurchasePhotos ? ElosPurchasePhotos.get('tradein') : [];
      const tradeinPhotoErr = tradeinPhotos.length ? ElosPurchasePhotos.check(tradeinPhotos) : null;
      if (tradeinPhotoErr) {
        showToast(tradeinPhotoErr, 'error');
        isLoading = false;
        return;
      }

      // إضافة جهاز الاستبدال للمخزون
      try {
        const tradeinRes = await fetch('elos-db://trade-in-device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            customer_name: customerName || 'زبون استبدال',
            customer_phone: customerPhone || '',
            type: tradeinData.type,
            model: tradeinData.model,
            imei: tradeinData.imei,
            storage: tradeinData.storage,
            ram: tradeinData.ram || '',
            battery: tradeinData.battery || '',
            battery_cycles: tradeinData.battery_cycles || '', // 🔁 M187
            color: tradeinData.color,
            condition: tradeinData.condition,
            tradein_value: tradeinData.value,
            expected_price: tradeinData.expectedPrice,
            notes: tradeinData.notes,
            related_sale_id: invoiceNumber,
            // 📎 صور بطاقة البائع (اختياري)
            ...(tradeinPhotos.length ? { attachments: tradeinPhotos } : {})
          })
        });

        if (!tradeinRes.ok) {
          const errorText = await tradeinRes.text();
          throw new Error(errorText);
        }

        const tradeinResult = await tradeinRes.json();
        Logger.log('✅ Trade-in device added:', tradeinResult);

      } catch (tradeinError) {
        Logger.error('Trade-in error:', tradeinError);
        showToast('فشل إضافة جهاز الاستبدال: ' + tradeinError.message, 'error');
        isLoading = false;
        return;
      }
    }

    // ✅ FIX #3: توزيع الدفع بنسبة السعر بدلاً من التقسيم المتساوي
    // حساب إجمالي السلة (بعد الخصومات)
    const allItems = [...deviceItems, ...accessoryItems, ...repairPartItems];
    const cartTotalAfterItemDiscount = allItems.reduce((sum, item) => {
      return sum + (item.price || 0) - (item.discount || 0);
    }, 0);
    // ✅ دالة لحساب نصيب كل عنصر من الرسوم الإضافية بنسبته
    const extraFeesAmount = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);

    // ✅ FIX: دالة لحساب نصيب كل عنصر من الخصم العام بنسبته
    const calculateItemGlobalDiscount = (item) => {
      if (globalDiscount <= 0 || cartTotalAfterItemDiscount <= 0) return 0;
      const itemPriceAfterItemDiscount = (item.price || 0) - (item.discount || 0);
      const ratio = itemPriceAfterItemDiscount / cartTotalAfterItemDiscount;
      return elosRound(globalDiscount * ratio); // تقريب لأقرب قرشين
    };
    // 🧾 ضريبة كل صنف على صافيه بعد خصمه ونصيبه من الخصم العام.
    //    ضريبة الفاتورة بتتحسب مرة واحدة على الصافي الكلي (زي الملخص المعروض)، وفرق
    //    تقريب القروش بين مجموع الأصناف والفاتورة بيتحط على أكبر صنف — عشان
    //    المعروض = المرسل = المطبوع (مراجعة Codex #10)
    const _rawItemVat = (item) => posVatOn((item.price || 0) - (item.discount || 0) - calculateItemGlobalDiscount(item));
    const _itemVatMap = new Map(allItems.map(item => [item, _rawItemVat(item)]));
    const invoiceVatTotal = posVatOn(cartTotalAfterItemDiscount - globalDiscount);
    //    الفرق بيتوزّع قرش قرش على الأصناف الأكبر ضريبة بالدور — كل صنف بيتحرّك قرش
    //    واحد لكل لفة (السيرفر بيقبل فرق لحد 5 قروش)، ومفيش صنف بينزل تحت الصفر.
    const _cents = (v) => Math.round((Number(v) || 0) * 100);
    let _gapCents = _cents(invoiceVatTotal) - [..._itemVatMap.values()].reduce((a, v) => a + _cents(v), 0);
    if (_gapCents !== 0 && allItems.length) {
      const order = [...allItems].sort((a, b) => _itemVatMap.get(b) - _itemVatMap.get(a));
      const step = _gapCents > 0 ? 1 : -1;
      for (let round = 0; _gapCents !== 0 && round < 1000; round++) {
        let moved = false;
        for (const it of order) {
          if (_gapCents === 0) break;
          const cur = _cents(_itemVatMap.get(it));
          if (step < 0 && cur <= 0) continue;
          _itemVatMap.set(it, (cur + step) / 100); _gapCents -= step; moved = true;
        }
        if (!moved) break;
      }
    }
    const calculateItemVat = (item) => (_itemVatMap.has(item) ? _itemVatMap.get(item) : _rawItemVat(item));
    const cartVatTotal = allItems.reduce((sum, item) => sum + calculateItemVat(item), 0);
    const cartTotalAfterDiscount = cartTotalAfterItemDiscount - globalDiscount + extraFeesAmount + cartVatTotal;
    const calculateItemExtraFees = (item) => {
      if (extraFeesAmount <= 0 || cartTotalAfterItemDiscount <= 0) return 0;
      const itemPriceAfterItemDiscount = (item.price || 0) - (item.discount || 0);
      const ratio = itemPriceAfterItemDiscount / cartTotalAfterItemDiscount;
      return elosRound(extraFeesAmount * ratio);
    };

    // دالة لحساب نصيب كل عنصر من الدفع بنسبة سعره
    const calculateItemPayment = (itemTotal, index, itemsArray) => {
      console.log('🟡 calculateItemPayment called with actualPaid:', actualPaid, 'cartTotalAfterDiscount:', cartTotalAfterDiscount);
      if (cartTotalAfterDiscount <= 0) return 0;
      if (actualPaid >= cartTotalAfterDiscount) return itemTotal; // دفع كامل

      // حساب النسبة
      const ratio = itemTotal / cartTotalAfterDiscount;
      let itemPayment = actualPaid * ratio;

      // للعنصر الأخير: نعطيه الباقي لتجنب مشاكل التقريب
      if (index === itemsArray.length - 1) {
        const previousPayments = itemsArray.slice(0, index).reduce((sum, it) => {
          // ✅ FIX: حساب السعر الفعلي بعد خصم العنصر + نصيبه من الخصم العام + الرسوم الإضافية
          const itDiscount = (it.discount || 0);
          const itGlobalDiscount = calculateItemGlobalDiscount(it);
          const itExtraFees = calculateItemExtraFees(it);
          const itTotal = (it.price || 0) - itDiscount - itGlobalDiscount + itExtraFees;
          return sum + Math.floor(actualPaid * (itTotal / cartTotalAfterDiscount) * elosScale()) / elosScale();
        }, 0);
        itemPayment = actualPaid - previousPayments;
      } else {
        // تقريب لأقرب قرشين
        itemPayment = Math.floor(itemPayment * elosScale()) / elosScale();
      }

      return Math.max(0, itemPayment);
    };

    // ═══ مسار atomic اختياري (all-or-nothing) — خلف فلاج localStorage.elos_atomic_checkout='1' ═══
    // يبيع السلة كلها في طلب واحد؛ لو أي صنف فشل، كل حاجة بترجع. الحالات المعقّدة (آجل/أقساط/استبدال)
    // بتفضل على المسار القديم لأنها محتاجة منطق إضافي.
    let atomicHandled = false;
    // 🧾 P4: فاتورة معلّقة محجوزة في السلة → المسار الذرّي **إجباري** (بغض النظر عن الفلاج)
    //    لأن sell/accessory-sale المنفصلين مابيعرفوش held_invoice_id (التصميم §6.3). الحالات
    //    اللي pos-checkout مابيدعمهاش → «حوّلها لسلة عادية» (قرار 3).
    let _heldBody = null;
    const _heldActive = !!(window.PosHeld && window.PosHeld.isActive() && !window.PosHeld.active().converted);
    if (_heldActive) {
      const _elig = window.PosHeld.atomicEligibility({
        method: checkoutPaymentMethod, remaining, tradeinValue, tradein: !!tradeinData, vat: checkoutVat,
      });
      if (!_elig.ok) {
        isLoading = false;
        UILoader.hide('checkout');
        await window.PosHeld.convertActive(_elig.label);
        return;
      }
      // كل تعديل من الكاشير (سعر/خصم/حذف/إضافة) بيتسجّل على الراوتات الأول — pos-checkout
      // بيرفض أي سلة مختلفة عن الفاتورة (held_items_mismatch)
      _heldBody = await window.PosHeld.beforeAtomicCheckout({
        items: [...deviceItems, ...accessoryItems, ...repairPartItems],
        globalShare: (it) => calculateItemGlobalDiscount(it),
      });
    }
    const _useAtomic = _heldActive || localStorage.getItem('elos_atomic_checkout') === '1';
    if (_useAtomic && !isDeferredPaymentMethod && remaining <= 0.001 && !tradeinData && tradeinValue <= 0) {
      atomicHandled = true;
      const _buildItem = (item, kind, overallIndex) => {
        const totalItemDiscount = (item.discount || 0) + calculateItemGlobalDiscount(item);
        const itemExtraFees = calculateItemExtraFees(item);
        const itemVat = calculateItemVat(item);
        const itemTotal = item.price - totalItemDiscount + itemExtraFees + itemVat;
        const amount_paid = calculateItemPayment(itemTotal, overallIndex, allItems);
        const base = { amount_paid, discount: totalItemDiscount, extra_fees: itemExtraFees, vat_amount: itemVat, payment_method: primaryMethod, payment_methods: paymentMethods, is_wholesale: posPriceMode === 'wholesale' ? 1 : 0 };
        // 🧾 السعر المبعوت شامل الضريبة (السيرفر بيخزّنه كده وبيطرح vat_amount في الإيراد)
        if (kind === 'device') return { kind, id: item.id, price: item.price + itemVat, ...base };
        const qty = item.qty || 1;
        const unit_price = item.unitPrice != null ? item.unitPrice : (item.ask != null ? item.ask : (item.price / qty));
        return { kind: kind === 'accessory' ? 'accessory' : 'repair_part', [kind === 'accessory' ? 'accessory_id' : 'part_id']: item.id, quantity: qty, unit_price, total_price: itemTotal, ...base };
      };
      const atomicItems = [];
      deviceItems.forEach((item, i) => atomicItems.push(_buildItem(item, 'device', i)));
      accessoryItems.forEach((item, i) => atomicItems.push(_buildItem(item, 'accessory', deviceItems.length + i)));
      repairPartItems.forEach((item, i) => atomicItems.push(_buildItem(item, 'repair_part', deviceItems.length + accessoryItems.length + i)));
      try {
        const res = await fetch('elos-db://pos-checkout', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ invoice_number: invoiceNumber, client_id: selectedClientId, supplier_id: selectedSupplierId, customer_name: customerName, customer_phone: customerPhone, items: atomicItems, ...posSellerPayload(), ...posInvoiceNotePayload(), ...(_heldBody || {}) })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || data.message || 'فشل إتمام البيع');
        successCount = deviceItems.length + accessoryItems.length + repairPartItems.length;
        Logger.log('[ATOMIC-CHECKOUT] ✅ all items sold in one transaction');
      } catch (e) {
        Logger.error('[ATOMIC-CHECKOUT] failed (rolled back):', e);
        errors.push(e.message);
        successCount = 0; // مفيش حاجة اتباعت — السلة كلها فاضلة
        failedIds.clear();
        [...deviceItems, ...accessoryItems, ...repairPartItems].forEach(it => failedIds.add(it.id));
      }
    }

    if (!atomicHandled) {
    // Sell devices
    for (let i = 0; i < deviceItems.length; i++) {
      const item = deviceItems[i];
      try {
        // ✅ FIX: حساب الخصم الكامل = خصم العنصر + نصيبه من الخصم العام
        const itemDiscount = item.discount || 0;
        const itemGlobalDiscount = calculateItemGlobalDiscount(item);
        const totalItemDiscount = itemDiscount + itemGlobalDiscount;
        const itemExtraFees = calculateItemExtraFees(item);
        const itemVat = calculateItemVat(item);
        const itemTotal = item.price - totalItemDiscount + itemExtraFees + itemVat;
        const itemPayment = calculateItemPayment(itemTotal, i, allItems);

        // 🔴 DEBUG: Log what we're sending to API
        console.log('🔴🔴🔴 [SELL API] Sending:', {
          item_id: item.id,
          price: item.price,
          amount_paid: itemPayment,
          payment_method: primaryMethod,
          paymentMethods_count: paymentMethods.length,
          isDeferredPaymentMethod
        });

        const res = await fetch('elos-db://sell', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...posSellerPayload(),
            ...posInvoiceNotePayload(),
            id: item.id,
            price: item.price + itemVat, // 🧾 السعر شامل الضريبة (الصافي + vat_amount)
            vat_amount: itemVat,
            amount_paid: itemPayment,
            client_id: selectedClientId,
            supplier_id: selectedSupplierId,
            name: customerName,
            phone: customerPhone,
            discount: totalItemDiscount, // ✅ الخصم الكامل (عنصر + عام)
            extra_fees: calculateItemExtraFees(item), // ✅ نصيب العنصر من الرسوم الإضافية
            discount_reason: item.discountReason || '',
            notes: item.notes || '',
            accessories: item.accessories || [],
            payment_method: primaryMethod,
            payment_methods: paymentMethods,
            invoice_number: invoiceNumber,
            is_wholesale: posPriceMode === 'wholesale' ? 1 : 0
          })
        });

        if (!res.ok) {
          const error = await res.text();
          throw new Error(error);
        }

        successCount++;
      } catch (error) {
        errors.push(`${item.label}: ${error.message}`);
        failedIds.add(item.id);
      }
    }

    // Sell accessories
    for (let i = 0; i < accessoryItems.length; i++) {
      const item = accessoryItems[i];
      try {
        // ✅ FIX: حساب الخصم الكامل = خصم العنصر + نصيبه من الخصم العام
        const itemDiscount = item.discount || 0;
        const itemGlobalDiscount = calculateItemGlobalDiscount(item);
        const totalItemDiscount = itemDiscount + itemGlobalDiscount;
        const itemExtraFees = calculateItemExtraFees(item);
        const itemVat = calculateItemVat(item);
        const itemTotal = item.price - totalItemDiscount + itemExtraFees + itemVat;
        // حساب index في المصفوفة الكاملة (بعد الأجهزة)
        const overallIndex = deviceItems.length + i;
        const itemPayment = calculateItemPayment(itemTotal, overallIndex, allItems);

        const res = await fetch('elos-db://accessory-sale', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...posSellerPayload(),
            ...posInvoiceNotePayload(),
            accessory_id: item.id,
            quantity: item.qty,
            unit_price: item.unitPrice,
            discount: totalItemDiscount, // ✅ الخصم الكامل (عنصر + عام)
            extra_fees: calculateItemExtraFees(item), // ✅ نصيب العنصر من الرسوم الإضافية
            total_price: itemTotal,       // ✅ السعر بعد الخصم الكامل (شامل الرسوم والضريبة)
            vat_amount: itemVat,          // 🧾 داخلة في total_price
            client_id: selectedClientId,
            supplier_id: selectedSupplierId,
            client_name: customerName,
            client_phone: customerPhone,
            payment_method: primaryMethod,
            payment_methods: paymentMethods,  // ✅ إرسال المحافظ المحددة مع wallet_id
            paid_amount: itemPayment,
            notes: item.notes || '',
            invoice_number: invoiceNumber,
            is_wholesale: posPriceMode === 'wholesale' ? 1 : 0
          })
        });

        if (!res.ok) {
          const error = await res.text();
          throw new Error(error);
        }

        successCount++;
      } catch (error) {
        errors.push(`${item.label}: ${error.message}`);
        failedIds.add(item.id);
      }
    }

    // Sell repair parts
    for (let i = 0; i < repairPartItems.length; i++) {
      const item = repairPartItems[i];
      try {
        // ✅ FIX: حساب الخصم الكامل = خصم العنصر + نصيبه من الخصم العام
        const itemDiscount = item.discount || 0;
        const itemGlobalDiscount = calculateItemGlobalDiscount(item);
        const totalItemDiscount = itemDiscount + itemGlobalDiscount;
        const itemExtraFees = calculateItemExtraFees(item);
        const itemVat = calculateItemVat(item);
        const itemTotal = item.price - totalItemDiscount + itemExtraFees + itemVat;

        // حساب index في المصفوفة الكاملة (بعد الأجهزة والإكسسوارات)
        const overallIndex = deviceItems.length + accessoryItems.length + i;
        const itemPayment = calculateItemPayment(itemTotal, overallIndex, allItems);

        const res = await fetch('elos-db://repair-part-sale', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            ...posSellerPayload(),
            ...posInvoiceNotePayload(),
            part_id: item.id,
            quantity: item.qty,
            unit_price: item.unitPrice,
            discount: totalItemDiscount, // ✅ الخصم الكامل (عنصر + عام)
            extra_fees: calculateItemExtraFees(item), // ✅ نصيب العنصر من الرسوم الإضافية
            total_price: itemTotal,       // ✅ السعر بعد الخصم الكامل (شامل الرسوم والضريبة)
            vat_amount: itemVat,          // 🧾 داخلة في total_price
            client_id: selectedClientId,
            supplier_id: selectedSupplierId,
            client_name: customerName,
            client_phone: customerPhone,
            payment_method: primaryMethod,
            payment_methods: paymentMethods,  // ✅ إرسال المحافظ المحددة مع wallet_id
            paid_amount: itemPayment,
            notes: item.notes || '',
            invoice_number: invoiceNumber,
            is_wholesale: posPriceMode === 'wholesale' ? 1 : 0
          })
        });

        if (!res.ok) {
          const error = await res.text();
          throw new Error(error);
        }

        successCount++;
      } catch (error) {
        errors.push(`${item.label}: ${error.message}`);
        failedIds.add(item.id);
      }
    }
    } // ← نهاية if (!atomicHandled)

    // Show result
    const totalItemsSold = deviceItems.length + accessoryItems.length + repairPartItems.length;
    if (successCount === totalItemsSold) {
      SoundFX.play('success');

      // ✅ حفظ بيانات الفاتورة للطباعة بعد البيع
      const _lastInvoiceNumber = invoiceNumber;
      const _lastCart = JSON.parse(JSON.stringify(cart));
      const _lastPaymentMethod = checkoutPaymentMethod || primaryMethod || 'cash';
      const _lastSplitMethods = paymentMethods.length > 1 ? paymentMethods : null;
      const _lastTotal = total;
      const _lastCustomerName = customerName;
      const _lastCustomerPhone = customerPhone;
      const _lastDiscount = totalDiscount;
      const _lastRemaining = remaining;
      const _lastPaidAmount = paidNowAmount;
      // 💳 رصيد العميل قبل البيعة دي (من الكاش المحلي — لسه ما اتحدّثش بالبيعة)
      const _lastClientPrevBalance = posSelectedClientPrevBalance();

      // ⭐ تسجيل استبدال النقاط بعد نجاح البيع (الخصم اتطبق على الفاتورة أصلاً).
      //    السيرفر بيتحقق من الرصيد والسقف ويقلّم العدد لو لزم.
      if (loyaltyRedeemPoints > 0 && selectedClientId) {
        await commitLoyaltyRedeem(invoiceNumber, selectedClientId, loyaltyRedeemPoints);
      }

      let successMsg = 'تم البيع بنجاح! ';
      if (deviceItems.length > 0) successMsg += `(${deviceItems.length} جهاز)`;
      if (accessoryItems.length > 0) successMsg += ` (${accessoryItems.reduce((s, a) => s + a.qty, 0)} إكسسوار)`;
      if (repairPartItems.length > 0) successMsg += ` (${repairPartItems.reduce((s, p) => s + p.qty, 0)} قطعة غيار)`;

      showToast(successMsg, 'success', 4000);
      
      // Show deferred payment message if applicable
      if (remaining > 0) {
        showToast(`تم تسجيل ${fmt(remaining)} ج.م على حساب العميل`, 'warning', 5000);
      }

      // Show trade-in success message
      if (tradeinValue > 0) {
        const tradeinType = document.getElementById('tradeinDeviceType')?.value || '';
        const tradeinModel = document.getElementById('tradeinDeviceModel')?.value || '';
        showToast(`🔄 تم إضافة جهاز الاستبدال ${tradeinType} ${tradeinModel} للمخزون`, 'success', 4000);
      }

      // 🔄 معالجة دفع فرق الاستبدال للعميل (لما قيمة الاستبدال أعلى)
      if (customerDueAmount > 0) {
        const refundWalletType = document.getElementById('tradeinRefundWalletType')?.value || 'cash';
        const refundWalletSelect = document.getElementById('tradeinRefundWallet');
        const refundWalletId = refundWalletSelect?.value ? parseInt(refundWalletSelect.value) : null;
        
        try {
          // ✅ تسجيل فوري في cash_ledger عشان الموبايل يحس
          let tradeInSavedToDb = false;
          try {
            const res = await fetch('elos-db://cash-ledger', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ kind: 'out', amount: customerDueAmount, ref: 'trade_in_refund', wallet_type: refundWalletType, wallet_id: refundWalletId, note: `فرق استبدال - ${customerName || 'عميل'} - فاتورة ${invoiceNumber}` })
            });
            const result = JSON.parse(await res.text());
            if (result.ok) { tradeInSavedToDb = true; SmartCache.invalidate(); }
          } catch (e) { console.warn('[POS] Failed to record trade-in refund in cash_ledger:', e); }

          // تسجيل السحب من المحفظة في localStorage
          const transactions = getShiftTransactions();
          transactions.push({
            id: Date.now(),
            type: 'withdraw',
            wallet: refundWalletType, // للتوافق العكسي
            wallet_id: refundWalletId, // المحفظة المحددة
            amount: customerDueAmount,
            category: 'فرق استبدال',
            description: `دفع فرق استبدال للعميل ${customerName || 'نقدي'} - فاتورة ${invoiceNumber}`,
            created_at: new Date().toISOString(),
            savedToDb: tradeInSavedToDb,
          });
          saveShiftTransactions(transactions);

          const walletNamesMap = { cash: 'الكاش', mobile_wallet: 'المحفظة الإلكترونية', bank: 'الحساب البنكي' };
          const walletName = refundWalletId && paymentWallets.find(w => w.id === refundWalletId)?.name 
            || walletNamesMap[refundWalletType];
          showToast(`💰 تم دفع ${fmt(customerDueAmount)} ج.م للعميل من ${walletName}`, 'success', 5000);

          // تحديث عرض الدرج
          if (typeof loadCashDrawerData === 'function') {
            loadCashDrawerData();
          }
        } catch (refundErr) {
          Logger.error('Trade-in refund error:', refundErr);
          showToast(`⚠️ تم البيع لكن فشل تسجيل دفع الفرق ${fmt(customerDueAmount)} ج.م`, 'warning');
        }
      }

      // 📋 إنشاء خطة الأقساط لو طريقة الدفع تقسيط
      if (checkoutPaymentMethod === 'installment' && selectedClientId) {
        try {
          // أول sale ID (للأجهزة)
          const firstSaleId = deviceItems.length > 0 ? deviceItems[0].id : null;
          await createInstallmentPlan(firstSaleId, invoiceNumber);
        } catch (installErr) {
          Logger.error('Installment plan creation error:', installErr);
          showToast('⚠️ تم البيع لكن فشل إنشاء خطة الأقساط', 'warning');
        }
      }

      // Security: Removed localStorage storage of customer data for privacy

      // 🧾 P4: الفاتورة المعلّقة اتقفلت جوّه pos-checkout (أو mark-paid-manually لو اتحوّلت لسلة عادية)
      if (window.PosHeld && window.PosHeld.isActive()) await window.PosHeld.afterCheckoutSuccess(invoiceNumber);

      // Clear cart
      cart = [];
      if (cName) cName.value = '';
      if (cPhone) cPhone.value = '';
      if (discPct) discPct.value = '';
      if (discVal) discVal.value = '';
      
      // Reset client selection
      const cClientSelect = document.getElementById('cClientSelect');
      if (cClientSelect) cClientSelect.value = '';
      selectedClientId = null;
      // 🧑‍💼 البائع بيفضى — الفاتورة الجاية ماتروحش بالغلط لنفس البياع
      const _sellerSel = document.getElementById('checkoutSellerSelect');
      if (_sellerSel) { _sellerSel.value = ''; _sellerSel.disabled = false; }
      // 📝 ملاحظة الفاتورة بتفضى — ماتتطبعش على الفاتورة الجاية
      const _noteEl = document.getElementById('checkoutInvoiceNote');
      if (_noteEl) _noteEl.value = '';
      // 🔴 لو الطرف مااترجعش لـ«عميل»، البيعة اللي بعدها كانت هتروح لنفس
      //    المورد من غير ما الكاشير ياخد باله.
      try { setPosPartyType('client'); } catch (_) { selectedSupplierId = null; }
      const clientBalanceInfo = document.getElementById('clientBalanceInfo');
      if (clientBalanceInfo) clientBalanceInfo.style.display = 'none';
      
      // Reset paid now amount
      const paidNowInput = document.getElementById('paidNowAmount');
      if (paidNowInput) paidNowInput.value = '';
      const remainingDisplay = document.getElementById('remainingAmountDisplay');
      if (remainingDisplay) remainingDisplay.style.display = 'none';

      // Reset trade-in fields
      const tradeinToggle = document.getElementById('tradeinToggleCheckbox');
      if (tradeinToggle) tradeinToggle.checked = false;
      const tradeinContent = document.getElementById('tradeinContent');
      if (tradeinContent) tradeinContent.style.display = 'none';
      if (typeof clearTradeInFields === 'function') clearTradeInFields();

      // Reset payment rows
      const splitPayments = document.getElementById('splitPayments');
      if (splitPayments) {
        splitPayments.innerHTML = `
          <div class="split-payment-row" data-index="0">
            <select class="payment-method-select">
              <option value="cash">💵 كاش سائل</option>
              <option value="mobile_wallet">📱 محفظة إلكترونية</option>
              <option value="bank">🏦 حساب بنكي</option>
            </select>
            <input type="number" class="payment-amount" placeholder="المبلغ" min="0" step="0.01" />
          </div>
        `;
        splitPayments.querySelector('.payment-amount')?.addEventListener('input', updateSummary);
      }
      
      // Close and reset checkout modal
      closeCheckoutModal();
      resetCheckoutModal();

      // ✅ مسح الـ cache لإعادة تحميل البيانات الجديدة
      SmartCache.invalidate();

      // ✅ إخطار الصفحات الأخرى بالتحديث
      localStorage.setItem('pos_data_updated', Date.now().toString());

      // Refresh
      await search();
      await searchAccessories(); // تحديث قائمة الإكسسوارات أيضاً
      await loadRepairPartsCount(); // تحديث قطع الغيار أيضاً
      if (currentStore === 'repair_parts') await searchRepairParts(); // ✅ FIX: تحديث القائمة المعروضة
      renderCart();
      updateKPIs();

      // Update cash drawer preview - delay للتأكد من حفظ البيانات في الـ DB
      await new Promise(resolve => setTimeout(resolve, 300));
      await loadTodayCashPreview();

      // 🎯 تحديث شريط تقدم التارجت (لو البائع عنده تارجت)
      loadPosTargetBar();

      // Reload clients to update balances
      await loadClients();

      // 🔧 تحديث إضافي بعد ثانية للتأكد (احتياطي)
      setTimeout(() => loadTodayCashPreview(), 1000);

      // ✅ عرض مودال "طباعة الفاتورة" بعد نجاح البيع
      showPostSalePrintDialog(_lastInvoiceNumber, _lastCart, _lastTotal, _lastPaymentMethod, _lastSplitMethods, _lastCustomerName, _lastCustomerPhone, _lastDiscount, _lastRemaining, _lastPaidAmount, _lastClientPrevBalance);

      // 💬 واتساب تلقائي: inbound_first → تسجيل انتظار كلمة العميل | outbound+autoSend → طابور إرسال
      maybeAutoSendInvoiceWhatsApp(_lastInvoiceNumber, _lastCart, _lastTotal, _lastCustomerName, _lastCustomerPhone, _lastDiscount, _lastRemaining, _lastPaidAmount, _lastPaymentMethod, _lastSplitMethods, _lastClientPrevBalance);

    } else if (successCount > 0) {
      SoundFX.play('success');
      if (errors.length > 0) Logger.error('Checkout errors:', errors);

      // ✅ FIX: تنظيف الـ Cache بعد البيع الجزئي لأن بيانات اتغيرت فعلاً
      SmartCache.invalidate();
      localStorage.setItem('pos_data_updated', Date.now().toString());

      // ⭐ فشل جزئي: الأصناف اللي نجحت اتسجلت بحصتها من خصم النقاط، فبنسجل
      //    الاستبدال بالنقاط اللي تغطي المسجّل فعلاً بس (نسبة قيمة الأصناف
      //    الناجحة)، ونصفّر خانة النقاط عشان إعادة المحاولة متديش خصم تاني.
      if (loyaltyRedeemPoints > 0 && selectedClientId && loyaltyState.pointValue > 0) {
        try {
          const totalBase = sum(cart, 'price') - cart.reduce((t, i) => t + (i.discount || 0), 0);
          const failedBase = cart.filter(i => failedIds.has(i.id))
            .reduce((t, i) => t + (i.price || 0) - (i.discount || 0), 0);
          const okShare = totalBase > 0 ? Math.max(0, Math.min(1, (totalBase - failedBase) / totalBase)) : 0;
          const pointsToCommit = Math.floor(loyaltyRedeemPoints * okShare);
          if (pointsToCommit > 0) {
            await commitLoyaltyRedeem(invoiceNumber, selectedClientId, pointsToCommit);
          }
        } catch (e) {
          Logger.warn('[LOYALTY] partial-sale redeem failed:', e);
        }
        resetLoyaltyRedeemUI();
      }

      // ✅ FIX (#1): احتفظ بالأصناف الفاشلة بالـ id (مش بالـ label) — يمنع بقاء الصنف المُباع
      // في السلة (بيع مزدوج) أو حذف الصنف الخطأ عند تشابه الأسماء.
      cart = cart.filter(item => failedIds.has(item.id));
      await search();
      await searchAccessories();
      await loadRepairPartsCount();
      if (currentStore === 'repair_parts') await searchRepairParts(); // ✅ FIX: تحديث القائمة المعروضة
      renderCart();
      updateSummary();
      updateKPIs();

      // ✅ لوحة موحّدة للفشل الجزئي بدل toasts متراكمة + زر إعادة محاولة
      showPartialSalePanel(successCount, totalItemsSold, errors);

      // تحديث عرض درج الكاش
      await new Promise(resolve => setTimeout(resolve, 300));
      await loadTodayCashPreview();

    } else {
      SoundFX.play('error');
      showToast('فشل البيع: ' + errors[0], 'error', 5000);
    }
    
  } catch (error) {
    Logger.error('Checkout error:', error);
    SoundFX.play('error');
    showToast('خطأ: ' + translateError(error.message), 'error');
  } finally {
    clearTimeout(checkoutSafetyTimer);
    isLoading = false;
    // إعادة تفعيل الزر (updateCartUI هيضبط حالته حسب محتوى السلة بعد كده)
    if (btnCheckout) btnCheckout.disabled = (cart.length === 0);
    UILoader.hide('checkout');
  }
}

// ═══════════════════════════════════════════════════════════════
// ⏸️ HOLD & LOAD INVOICES
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// ⏸️ تعليق الفاتورة — بيسأل عن اسم العميل الأول
// ───────────────────────────────────────────────────────────────
// خانات cName/cPhone القديمة اتشالت من الصفحة زمان والكود فضل بينده
// عليها (دايمًا null) — فكل فاتورة معلقة كانت بتتحفظ «بدون اسم» ومفيش
// طريقة تعرف بتاعة مين. دلوقتي بنسأل صراحة مع إمكانية التخطي.
// ═══════════════════════════════════════════════════════════════
function askHoldInvoiceName() {
  return new Promise((resolve) => {
    const old = document.getElementById('holdNameModal');
    if (old) old.remove();

    const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
    const bg = isDark ? '#1e293b' : '#fff';
    const text = isDark ? '#f1f5f9' : '#1e293b';
    const muted = isDark ? '#94a3b8' : '#64748b';
    const border = isDark ? '#475569' : '#e2e8f0';
    const inputBg = isDark ? '#0f172a' : '#f8fafc';

    const modal = document.createElement('div');
    modal.id = 'holdNameModal';
    modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:3200;display:flex;align-items:center;justify-content:center;padding:20px;';
    modal.innerHTML = `
      <div style="background:${bg};border-radius:16px;width:380px;max-width:92vw;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4);">
        <div style="background:linear-gradient(135deg,#f59e0b,#d97706);padding:18px 20px;text-align:center;color:#fff;">
          <div style="font-size:32px;line-height:1;margin-bottom:6px;">⏸️</div>
          <div style="font-size:17px;font-weight:800;">تعليق الفاتورة</div>
          <div style="font-size:12px;opacity:0.9;margin-top:3px;">اكتب اسم العميل عشان تلاقيها بسهولة</div>
        </div>
        <div style="padding:18px 20px;">
          <label style="display:block;font-size:12px;color:${muted};font-weight:700;margin-bottom:5px;">👤 اسم العميل</label>
          <input id="holdNameInput" type="text" placeholder="مثال: أحمد محمد" autocomplete="off"
                 style="width:100%;padding:12px;border-radius:10px;border:1px solid ${border};background:${inputBg};color:${text};font-size:15px;font-weight:600;margin-bottom:12px;" />
          <label style="display:block;font-size:12px;color:${muted};font-weight:700;margin-bottom:5px;">📞 رقم التليفون (اختياري)</label>
          <input id="holdPhoneInput" type="tel" placeholder="01xxxxxxxxx" autocomplete="off"
                 style="width:100%;padding:12px;border-radius:10px;border:1px solid ${border};background:${inputBg};color:${text};font-size:15px;font-weight:600;" />
          <div style="display:flex;gap:10px;margin-top:18px;">
            <button id="holdSkipBtn" style="flex:1;padding:12px;border:1px solid ${border};background:transparent;color:${muted};border-radius:10px;cursor:pointer;font-size:13px;font-weight:700;">تخطي</button>
            <button id="holdConfirmBtn" style="flex:2;padding:12px;border:none;background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">⏸️ تعليق</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(modal);

    const finish = (result) => {
      document.removeEventListener('keydown', onKey, true);
      modal.remove();
      resolve(result);
    };
    // Enter = تعليق بالاسم، Esc = إلغاء تمامًا (مش تخطي — عشان مايعلقش بالغلط)
    function onKey(e) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); document.getElementById('holdConfirmBtn').click(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
    }
    document.addEventListener('keydown', onKey, true);

    document.getElementById('holdConfirmBtn').onclick = () => finish({
      name: document.getElementById('holdNameInput').value.trim(),
      phone: document.getElementById('holdPhoneInput').value.trim()
    });
    document.getElementById('holdSkipBtn').onclick = () => finish({ name: '', phone: '' });
    modal.onclick = (e) => { if (e.target === modal) finish(null); };

    setTimeout(() => document.getElementById('holdNameInput')?.focus(), 60);
  });
}

// صفوف الدفع المقسّم الافتراضية (بعد التعليق/البيع)
function resetSplitPaymentRows() {
  const splitPayments = document.getElementById('splitPayments');
  if (!splitPayments) return;
  splitPayments.innerHTML = `
      <div class="split-payment-row" data-index="0">
        <select class="payment-method-select">
          <option value="cash">💵 كاش سائل</option>
          <option value="mobile_wallet">📱 محفظة إلكترونية</option>
          <option value="bank">🏦 حساب بنكي</option>
        </select>
        <input type="number" class="payment-amount" placeholder="المبلغ" min="0" step="0.01" />
      </div>
    `;
  splitPayments.querySelector('.payment-amount')?.addEventListener('input', updateSummary);
}

// استرجاع اقتراح الدفع (suggested_payment) لصفوف الدفع المقسّم — بتتنادى من pos-held.js
function restoreHeldPaymentRows(paymentMethods) {
  const splitPayments = document.getElementById('splitPayments');
  if (!splitPayments || !Array.isArray(paymentMethods) || paymentMethods.length === 0) return;
  splitPayments.innerHTML = '';
  paymentMethods.forEach((pm, index) => {
    const row = document.createElement('div');
    row.className = 'split-payment-row';
    row.dataset.index = index;
    row.innerHTML = `
        <select class="payment-method-select">
          <option value="cash" ${pm.method === 'cash' ? 'selected' : ''}>💵 كاش سائل</option>
          <option value="mobile_wallet" ${pm.method === 'mobile_wallet' ? 'selected' : ''}>📱 محفظة إلكترونية</option>
          <option value="bank" ${pm.method === 'bank' ? 'selected' : ''}>🏦 حساب بنكي</option>
        </select>
        <input type="number" class="payment-amount" placeholder="المبلغ" min="0" step="0.01" value="${Number(pm.amount) || ''}" />
        ${index > 0 ? '<button class="remove-split" onclick="removeSplitPaymentRow(this)">✕</button>' : ''}
      `;
    splitPayments.appendChild(row);
    row.querySelector('.payment-amount')?.addEventListener('input', updateSummary);
  });
}
window.restoreHeldPaymentRows = restoreHeldPaymentRows;

async function holdInvoice() {
  if (cart.length === 0) {
    showToast('السلة فارغة', 'warning');
    return;
  }

  // 🧾 P4: السلة دي فاتورة معلّقة مسحوبة → F4 = «رجّعها» (بعد تسجيل التعديلات)
  if (window.PosHeld && window.PosHeld.isActive()) {
    await window.PosHeld.returnActive();
    return;
  }

  // اسأل عن اسم العميل — null معناها المستخدم لغى العملية كلها
  const who = await askHoldInvoiceName();
  if (who === null) return;

  // Collect payment methods
  const paymentMethods = [];
  const paymentRows = document.querySelectorAll('.split-payment-row');
  paymentRows.forEach(row => {
    const method = row.querySelector('.payment-method-select')?.value || 'cash';
    const amount = Number(row.querySelector('.payment-amount')?.value) || 0;
    if (amount > 0) {
      paymentMethods.push({ method, amount });
    }
  });

  // P4: التعليق = POST held-invoices (بيحجز الأجهزة/الكميات) — لو اترفض السلة بتفضل زي ما هي
  let saved;
  UILoader.show('جاري تعليق الفاتورة...', 'hold');
  try {
    saved = await HeldInvoices.save(cart, who.name, who.phone, paymentMethods);
  } catch (e) {
    SoundFX.play('error');
    showToast('ماقدرتش أعلّق الفاتورة: ' + (window.PosHeldCore ? PosHeldCore.errorText(e) : e.message), 'error', 5000);
    return;
  } finally {
    UILoader.hide('hold');
  }

  // Clear cart
  cart = [];
  if (cName) cName.value = '';
  if (cPhone) cPhone.value = '';
  if (discPct) discPct.value = '';
  if (discVal) discVal.value = '';

  // Reset payment rows
  resetSplitPaymentRows();

  // Refresh
  search();
  renderCart();
  updateKPIs();

  SoundFX.play('success');
  showToast(`تم تعليق الفاتورة ${saved && saved.number ? saved.number : ''}`, 'success');
}

// F5 / زرار «معلّقة»: اللوحة الجانبية (بتاعتي / من البائعين / شراء) — renderer/pos-held.js
function showHeldInvoices(tab) {
  if (!window.PosHeld) { showToast('لوحة الفواتير المعلّقة مش متحمّلة', 'error'); return; }
  window.PosHeld.openDrawer(typeof tab === 'string' ? tab : undefined);
}

window.loadHeldInvoice = function(id) {
  return HeldInvoices.load(id);
};

window.deleteHeldInvoice = function(id) {
  return HeldInvoices.remove(id);
};

// ═══════════════════════════════════════════════════════════════
// 🖨️ THERMAL PRINTER RECEIPT SYSTEM
// Compatible with XPrinter S200N and similar thermal printers
// Supports 58mm and 80mm paper widths
// ═══════════════════════════════════════════════════════════════

/**
 * الحصول على إعدادات الطابعة
 */
function getPrinterSettings() {
  const saved = localStorage.getItem('appSettings');
  const settings = saved ? JSON.parse(saved) : {};

  return {
    companyName: settings.companyName || ElosBrand.fallback(),
    companyLogo: settings.companyLogo || '', // Base64 logo
    companyPhone: settings.companyPhone || '',
    companyAddress: settings.companyAddress || '',
    paperWidth: settings.printerPaperWidth || '80', // 58 or 80 mm
    showLogo: settings.printerShowLogo !== false,
    footerMessage: settings.printerFooterMessage || 'شكراً لتعاملكم معنا',
    showItemDetails: settings.printerShowDetails !== false,
    fontSize: settings.printerFontSize || 'normal', // small, normal, large
    currency: settings.currency || 'ج.م'
  };
}

/**
 * إنشاء رقم فاتورة فريد
 */
function generateInvoiceNumber() {
  const now = new Date();
  const year = now.getFullYear().toString().slice(-2);
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
  return `${year}${month}${day}-${random}`;
}

/**
 * حساب ارتفاع الفاتورة بناءً على المحتوى
 */
function calculateReceiptHeight(itemCount, hasDiscount, hasCustomer, hasPaymentInfo) {
  // Base height for header, footer, totals
  let height = 120; // mm base

  // Add height per item (approximately 8mm per item)
  height += itemCount * 10;

  // Additional sections
  if (hasCustomer) height += 15;
  if (hasDiscount) height += 10;
  if (hasPaymentInfo) height += 15;

  return Math.max(height, 80); // minimum 80mm
}

// متغير لحفظ HTML الفاتورة للطباعة
let currentPrintHTML = '';

/**
 * توليد باركود Code128 كـ SVG
 * متوافق مع الطابعات الحرارية
 */
function generateBarcodeSVG(text) {
  // Use unified BarcodeService if available
  if (typeof BarcodeService !== 'undefined') {
    return BarcodeService.generateCode128SVG(text, 200, 35);
  }
  
  // Fallback implementation (should not be reached if barcode-service.js is loaded)
  Logger.warn('[BARCODE] Using fallback generateBarcodeSVG - barcode-service.js not loaded');
  // Code128B character set encoding
  const CODE128B = {
    ' ': '11011001100', '!': '11001101100', '"': '11001100110', '#': '10010011000',
    '$': '10010001100', '%': '10001001100', '&': '10011001000', "'": '10011000100',
    '(': '10001100100', ')': '11001001000', '*': '11001000100', '+': '11000100100',
    ',': '10110011100', '-': '10011011100', '.': '10011001110', '/': '10111001100',
    '0': '10011101100', '1': '11001011100', '2': '11001001110', '3': '11011100100',
    '4': '11001110100', '5': '11101101110', '6': '11101001100', '7': '11100101100',
    '8': '11100100110', '9': '11101100100', ':': '11100110100', ';': '11100110010',
    '<': '11011011000', '=': '11011000110', '>': '11000110110', '?': '10100011000',
    '@': '10001011000', 'A': '10001000110', 'B': '10110001000', 'C': '10001101000',
    'D': '10001100010', 'E': '11010001000', 'F': '11000101000', 'G': '11000100010',
    'H': '10110111000', 'I': '10110001110', 'J': '10001101110', 'K': '10111011000',
    'L': '10111000110', 'M': '10001110110', 'N': '11101110110', 'O': '11010001110',
    'P': '11000101110', 'Q': '11011101000', 'R': '11011100010', 'S': '11011101110',
    'T': '11101011000', 'U': '11101000110', 'V': '11100010110', 'W': '11101101000',
    'X': '11101100010', 'Y': '11100011010', 'Z': '11101111010', '[': '11001000010',
    '\\': '11110001010', ']': '10100110000', '^': '10100001100', '_': '10010110000',
    '`': '10010000110', 'a': '10000101100', 'b': '10000100110', 'c': '10110010000',
    'd': '10110000100', 'e': '10011010000', 'f': '10011000010', 'g': '10000110100',
    'h': '10000110010', 'i': '11000010010', 'j': '11001010000', 'k': '11110111010',
    'l': '11000010100', 'm': '10001111010', 'n': '10100111100', 'o': '10010111100',
    'p': '10010011110', 'q': '10111100100', 'r': '10011110100', 's': '10011110010',
    't': '11110100100', 'u': '11110010100', 'v': '11110010010', 'w': '11011011110',
    'x': '11011110110', 'y': '11110110110', 'z': '10101111000', '{': '10100011110',
    '|': '10001011110', '}': '10111101000', '~': '10111100010'
  };

  const START_B = '11010010000';
  const STOP = '1100011101011';
  const upperText = text.toUpperCase();
  let pattern = START_B;
  let checksum = 104;

  for (let i = 0; i < upperText.length; i++) {
    const char = upperText[i];
    const code = CODE128B[char];
    if (code) {
      pattern += code;
      const charValue = char.charCodeAt(0) - 32;
      checksum += charValue * (i + 1);
    }
  }

  const checksumChar = String.fromCharCode((checksum % 103) + 32);
  if (CODE128B[checksumChar]) {
    pattern += CODE128B[checksumChar];
  }

  pattern += STOP;

  const barWidth = 1.5;
  const height = 35;
  const width = pattern.length * barWidth;

  let svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '">';
  svg += '<rect width="100%" height="100%" fill="white"/>';

  let x = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '1') {
      svg += '<rect x="' + x + '" y="0" width="' + barWidth + '" height="' + height + '" fill="black"/>';
    }
    x += barWidth;
  }

  svg += '</svg>';
  return svg;
}

/**
 * 🧾 سطر مواصفات الجهاز في الفاتورة — مصدر واحد للجهاز المباع وجهاز الاستبدال
 * كانت الفاتورة بتطبع السعة واللون والحالة بس، والعميل مايعرفش الرام ولا
 * نسبة البطارية ولا الكرتونة — وهي بيانات بيسأل عليها بعد البيع.
 * @param {Object} d كارت السلة أو أي أوبجكت فيه مواصفات الجهاز
 */
// 📱 سطر مواصفات الجهاز اتنقل لـ`receipt-builder.js` (بيتحمّل قبل الملف ده)
//    عشان صفحة التقارير تستخدم **نفس** السطر — كانت عندها نسخة بلا رام.
const deviceSpecLine = window.deviceSpecLine;

/**
 * طباعة الفاتورة - متوافق مع الطابعات الحرارية
 * Thermal Printer Optimized Receipt
 */
function printReceipt(invoiceData = null) {
  Logger.log('[PRINT] printReceipt called', { cartLength: cart.length, invoiceData });

  if (cart.length === 0) {
    showToast('السلة فارغة', 'warning');
    return;
  }

  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const invoiceNumber = invoiceData?.invoiceNumber || generateInvoiceNumber();

  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);

  let globalDiscount = 0;
  // ✅ FIX: استخدام حقول الخصم من checkout modal الجديد + الحقول القديمة كـ fallback
  const checkoutDiscPctEl = document.getElementById('checkoutDiscPct');
  const checkoutDiscValEl = document.getElementById('checkoutDiscVal');
  const pct = Number(checkoutDiscPctEl?.value || discPct?.value || 0);
  const val = Number(checkoutDiscValEl?.value || discVal?.value || 0);
  const afterItemDiscounts = subtotal - itemDiscounts;

  if (pct > 0) globalDiscount = afterItemDiscounts * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()

  // ⭐ خصم نقاط الولاء — نفس حساب checkout بالظبط. من غيره الفاتورة المطبوعة
  //    قبل تأكيد البيع كانت بتطلع بالسعر الكامل متجاهلة النقاط المدخلة
  const printLoyaltyPts = getLoyaltyRedeemPoints();
  if (printLoyaltyPts > 0) globalDiscount += printLoyaltyPts * loyaltyState.pointValue;

  const totalDiscount = itemDiscounts + globalDiscount;

  // 🔄 Trade-in (الاستبدال)
  const tradeinCheckbox = document.getElementById('tradeinToggleCheckbox');
  const tradeinValue = tradeinCheckbox?.checked ? Number(document.getElementById('tradeinDeviceValue')?.value || 0) : 0;
  const tradeinType = document.getElementById('tradeinDeviceType')?.value || '';
  const tradeinModel = document.getElementById('tradeinDeviceModel')?.value || '';
  const tradeinImei = document.getElementById('tradeinDeviceImei')?.value || '';
  const tradeinStorage = document.getElementById('tradeinDeviceStorage')?.value || '';
  const tradeinColor = document.getElementById('tradeinDeviceColor')?.value || '';
  const tradeinCondition = document.getElementById('tradeinDeviceCondition')?.value || '';

  // 🚚 Extra fees (رسوم إضافية)
  const extraFeesAmount = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);
  const extraFeesLabel = document.getElementById('checkoutExtraFeesLabel')?.value?.trim() || 'رسوم إضافية';

  // 🧾 الضريبة على الصافي بعد الخصم (الاستبدال والرسوم برّه الوعاء)
  const vatAmount = posVatOn(subtotal - totalDiscount);
  // حساب الإجمالي مع الاستبدال + الرسوم الإضافية + الضريبة
  const netAmount = subtotal - totalDiscount - tradeinValue + extraFeesAmount + vatAmount;
  const customerDueAmount = netAmount < 0 ? Math.abs(netAmount) : 0; // فلوس للعميل
  const total = customerDueAmount > 0 ? 0 : Math.max(0, netAmount);

  // Calculate remaining from checkout modal if not provided in invoiceData
  let remaining = invoiceData?.remaining || 0;
  let paidAmount = total; // Default: fully paid

  // Check if deferred payment is active in checkout modal
  const deferredCheckbox = document.getElementById('deferredToggleCheckbox');
  const paidNowInput = document.getElementById('checkoutPaidNow');

  if (!invoiceData && deferredCheckbox?.checked && paidNowInput) {
    const paidNow = Number(paidNowInput.value || 0);
    paidAmount = paidNow;
    remaining = total - paidNow;
  }

  // Translate payment method to Arabic
  const paymentMethodMap = {
    'cash': 'كاش سائل',
    'mobile_wallet': 'محفظة إلكترونية',
    'bank': 'حساب بنكي',
    'split': 'دفع مقسم',
    'نقدي': 'كاش سائل',
    'deferred': 'آجل',
    'DEFERRED': 'آجل',
    'credit': 'آجل',
    'trade_in': '🔄 استبدال (جهاز الزبون)'
  };
  // Use checkoutPaymentMethod (the actual selected method from checkout modal)
  const rawMethod = invoiceData?.paymentMethod || checkoutPaymentMethod || 'cash';
  let paymentMethod = paymentMethodMap[rawMethod] || rawMethod;

  // ✅ Build split payment details for receipt
  let receiptSplitMethods = invoiceData?.paymentMethodsList || null;
  if (!receiptSplitMethods && rawMethod === 'split') {
    receiptSplitMethods = [];
    const _sc = Number(document.getElementById('splitCash')?.value || 0);
    const _sw = Number(document.getElementById('splitCard')?.value || 0);
    const _sb = Number(document.getElementById('splitTransfer')?.value || 0);
    if (_sc > 0) receiptSplitMethods.push({ method: 'cash', amount: _sc });
    if (_sw > 0) receiptSplitMethods.push({ method: 'mobile_wallet', amount: _sw });
    if (_sb > 0) receiptSplitMethods.push({ method: 'bank', amount: _sb });
  }

  // If deferred payment, show appropriate label
  const isReceiptDeferred = ['deferred','DEFERRED','credit'].includes(rawMethod);
  if (isReceiptDeferred) {
    if (remaining > 0) {
      paymentMethod = 'آجل (دفع جزئي)';
    } else {
      paymentMethod = 'آجل';
    }
  } else if (remaining > 0) {
    paymentMethod = 'بالآجل (دفع جزئي)';
  }

  const customerName = cName?.value || document.getElementById('checkoutName')?.value || '';
  const customerPhone = cPhone?.value || document.getElementById('checkoutPhone')?.value || '';

  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '72mm';
  const pageSize = settings.printerPaperWidth || '80';

  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  // 🔢 أجهزة الصنف الواحد سطر واحد في الفاتورة (البيع بالكمية)
  const devices = collapseDeviceGroupsForPrint(cart.filter(item => !item.type || item.type === 'device'));
  const accessories = cart.filter(item => item.type === 'accessory');
  const repairParts = cart.filter(item => item.type === 'repair_part');

  // ═══════════════════════════════════════════════════════════════
  // بناء الأصناف - للطابعة الحرارية (خط أسود وكبير)
  // ═══════════════════════════════════════════════════════════════
  let itemsPreview = '';
  let itemsPrint = '';

  devices.forEach((item) => {
    const itemTotal = item.price - (item.discount || 0);
    const details = [item.storage, item.color, item.condition].filter(Boolean).join(' - ');

    // Preview
    itemsPreview += `
      <div style="padding: 8px 0; border-bottom: 1px solid #ddd;">
        <div style="display: flex; justify-content: space-between; margin-bottom: 4px;">
          <span style="font-weight: 700; font-size: 13px; color: #000;">${item.label || item.model || posDeviceWord()}</span>
          <span style="font-weight: 700; font-size: 13px; color: #000;">${fmt(itemTotal)}</span>
        </div>
        ${details ? `<div style="font-size: 11px; color: #000; font-weight: 600;">${details}</div>` : ''}
        ${item.imei1 ? `<div style="font-size: 10px; color: #000; font-family: monospace;">${posSerialWord()}: ${escapeHtml(item.imei1)}</div>` : ''}
        ${(item.discount || 0) > 0 ? `<div style="font-size: 10px; color: #000;">خصم: ${fmt(item.discount)}</div>` : ''}
      </div>`;

    // Print - كل النصوص سوداء وبولد
    itemsPrint += `
      <div class="item">
        <div class="item-header">
          <span>${item.label || item.model || posDeviceWord()}</span>
          <span>${fmt(itemTotal)}</span>
        </div>
        ${details ? `<div class="item-details">${details}</div>` : ''}
        ${item.imei1 ? `<div class="item-imei">${posSerialWord()}: ${escapeHtml(item.imei1)}</div>` : ''}
        ${(item.discount || 0) > 0 ? `<div class="item-discount">خصم: ${fmt(item.discount)}</div>` : ''}
      </div>`;
  });

  if (accessories.length > 0) {
    itemsPreview += `<div style="font-size: 11px; color: #000; font-weight: 700; padding: 8px 0 4px; border-bottom: 1px dashed #000;">الإكسسوارات</div>`;
    itemsPrint += `<div class="acc-divider">الإكسسوارات</div>`;

    accessories.forEach((item) => {
      const itemTotal = item.price - (item.discount || 0);
      const qty = item.qty || 1;
      const unitPrice = item.unitPrice || (qty > 1 ? item.price / qty : item.price);
      const qtyLine = qty > 1 ? `${qty} × ${fmt(unitPrice)}` : '';

      itemsPreview += `
        <div style="padding: 6px 0; font-size: 12px; font-weight: 600; color: #000;">
          <div style="display: flex; justify-content: space-between;">
            <span>${item.label || 'إكسسوار'}</span>
            <span>${fmt(itemTotal)}</span>
          </div>
          ${qtyLine ? `<div style="font-size: 10px; color: #000; font-weight: 600;">${qtyLine}</div>` : ''}
        </div>`;

      itemsPrint += `
        <div class="acc-item">
          <div style="display: flex; justify-content: space-between;">
            <span>${item.label || 'إكسسوار'}</span>
            <span>${fmt(itemTotal)}</span>
          </div>
          ${qtyLine ? `<div style="font-size: 10px;">${qtyLine}</div>` : ''}
        </div>`;
    });
  }

  // ✅ FIX: إضافة قطع الغيار للفاتورة
  if (repairParts.length > 0) {
    itemsPreview += `<div style="font-size: 11px; color: #000; font-weight: 700; padding: 8px 0 4px; border-bottom: 1px dashed #000;">قطع الغيار</div>`;
    itemsPrint += `<div class="acc-divider">قطع الغيار</div>`;

    repairParts.forEach((item) => {
      const qty = item.qty || 1;
      const unitPrice = item.unitPrice || (qty > 1 ? item.price / qty : item.price);
      const originalPrice = unitPrice * qty;
      const itemDiscount = item.discount || 0;
      const itemTotal = item.price - itemDiscount;
      const qtyLine = qty > 1 ? `${qty} × ${fmt(unitPrice)}` : '';

      // عرض السعر الأصلي والخصم إن وجد
      let priceDisplay = fmt(itemTotal);
      let discountLine = '';
      if (itemDiscount > 0) {
        discountLine = `<div style="font-size: 10px; color: #000;">السعر: ${fmt(originalPrice)} - خصم: ${fmt(itemDiscount)}</div>`;
      }

      itemsPreview += `
        <div style="padding: 6px 0; font-size: 12px; font-weight: 600; color: #000;">
          <div style="display: flex; justify-content: space-between;">
            <span>${item.label || 'قطعة غيار'}</span>
            <span>${priceDisplay}</span>
          </div>
          ${qtyLine ? `<div style="font-size: 10px; color: #000; font-weight: 600;">${qtyLine}</div>` : ''}
          ${discountLine}
        </div>`;

      itemsPrint += `
        <div class="acc-item">
          <div style="display: flex; justify-content: space-between;">
            <span>${item.label || 'قطعة غيار'}</span>
            <span>${priceDisplay}</span>
          </div>
          ${qtyLine ? `<div style="font-size: 10px;">${qtyLine}</div>` : ''}
          ${itemDiscount > 0 ? `<div class="item-discount">السعر: ${fmt(originalPrice)} - خصم: ${fmt(itemDiscount)}</div>` : ''}
        </div>`;
    });
  }

  // ═══════════════════════════════════════════════════════════════
  // المعاينة - متوافق مع الطابعة الحرارية
  // ═══════════════════════════════════════════════════════════════
  const companyPhone = settings.companyPhone || '';
  const companyAddress = settings.companyAddress || '';

  const previewHTML = `
    <div dir="rtl" style="font-family: Arial, Tahoma, sans-serif; max-width: 100%; padding: 16px; background: #fff; color: #000;">

      <!-- Header -->
      <div style="text-align: center; padding-bottom: 12px; border-bottom: 2px solid #000;">
        ${settings.companyLogo ? `<img src="${settings.companyLogo}" style="width: 45px; height: 45px; object-fit: contain; margin-bottom: 6px;" />` : ''}
        <div style="font-size: 18px; font-weight: 700; letter-spacing: 1px;">${settings.companyName || ElosBrand.fallback()}</div>
        ${companyPhone ? `<div style="font-size: 11px; font-weight: 600; margin-top: 4px;">📞 ${companyPhone}</div>` : ''}
        ${companyAddress ? `<div style="font-size: 10px; font-weight: 600; margin-top: 2px;">📍 ${companyAddress}</div>` : ''}
      </div>

      <!-- Invoice Info -->
      <div style="display: flex; justify-content: space-between; padding: 10px 0; font-size: 11px; color: #000; font-weight: 600; border-bottom: 1px solid #000;">
        <div>
          <div style="font-weight: 700; font-size: 12px;">#${invoiceNumber}</div>
          <div>${dateStr} - ${timeStr}</div>
        </div>
        ${customerName || customerPhone ? `
          <div style="text-align: left;">
            ${customerName ? `<div style="font-weight: 700;">${customerName}</div>` : ''}
            ${customerPhone ? `<div style="direction: ltr;">${customerPhone}</div>` : ''}
          </div>
        ` : ''}
      </div>

      <!-- Items -->
      <div style="padding: 8px 0;">
        ${itemsPreview}
      </div>

      <!-- Summary -->
      ${cart.length > 1 || totalDiscount > 0 || extraFeesAmount > 0 ? `
        <div style="border-top: 1px solid #000; padding-top: 8px; font-size: 12px; color: #000; font-weight: 600;">
          ${cart.length > 1 ? `<div style="display: flex; justify-content: space-between; padding: 4px 0;"><span>المجموع (${cart.length} صنف)</span><span>${fmt(subtotal)}</span></div>` : ''}
          ${totalDiscount > 0 ? `<div style="display: flex; justify-content: space-between; padding: 4px 0;"><span>خصم</span><span>- ${fmt(totalDiscount)}</span></div>` : ''}
          ${extraFeesAmount > 0 ? `<div style="display: flex; justify-content: space-between; padding: 4px 0;"><span>${extraFeesLabel}</span><span>+ ${fmt(extraFeesAmount)}</span></div>` : ''}
        </div>
      ` : ''}

      <!-- 🔄 Trade-in Section (الاستبدال) - متوافق مع الطابعة الحرارية -->
      ${tradeinValue > 0 ? `
        <div style="border: 2px solid #000; margin: 12px 0; padding: 10px;">
          <div style="font-weight: 900; font-size: 12px; color: #000; margin-bottom: 8px; text-align: center; border-bottom: 1px dashed #000; padding-bottom: 6px;">
            *** جهاز استبدال ***
          </div>
          <div style="font-size: 11px; color: #000; font-weight: 700;">
            <div style="display: flex; justify-content: space-between; padding: 3px 0;">
              <span>النوع/الموديل:</span>
              <span>${tradeinType} ${tradeinModel}</span>
            </div>
            ${tradeinStorage ? `<div style="display: flex; justify-content: space-between; padding: 3px 0;"><span>السعة:</span><span>${tradeinStorage}</span></div>` : ''}
            ${tradeinColor ? `<div style="display: flex; justify-content: space-between; padding: 3px 0;"><span>اللون:</span><span>${tradeinColor}</span></div>` : ''}
            ${tradeinImei ? `<div style="display: flex; justify-content: space-between; padding: 3px 0;"><span>IMEI:</span><span style="font-family: monospace;">${tradeinImei}</span></div>` : ''}
            ${tradeinCondition ? `<div style="display: flex; justify-content: space-between; padding: 3px 0;"><span>الحالة:</span><span>${tradeinCondition}</span></div>` : ''}
            <div style="display: flex; justify-content: space-between; padding: 6px 0; margin-top: 6px; border-top: 2px solid #000; font-size: 13px; font-weight: 900; color: #000;">
              <span>قيمة الاستبدال:</span>
              <span>- ${fmt(tradeinValue)} ج.م</span>
            </div>
          </div>
        </div>
      ` : ''}

      <!-- Total -->
      <div style="background: #000; color: #fff; margin: 12px -16px; padding: 14px 16px; text-align: center;">
        <div style="font-size: 11px; letter-spacing: 2px; margin-bottom: 4px;">${customerDueAmount > 0 ? 'مستحق للعميل' : 'الإجمالي'}</div>
        <div style="font-size: 22px; font-weight: 700;">${fmt(customerDueAmount > 0 ? customerDueAmount : total)} ج.م</div>
      </div>

      <!-- Payment -->
      ${receiptSplitMethods && receiptSplitMethods.length > 1 ? `
        <div style="font-size: 12px; padding: 8px 0; font-weight: 600; color: #000;">
          <div style="margin-bottom: 4px; font-weight: 700;">طريقة الدفع: دفع مقسم</div>
          ${receiptSplitMethods.map(pm => `
            <div style="display: flex; justify-content: space-between; padding: 2px 0; font-size: 11px;">
              <span>${paymentMethodMap[pm.method] || pm.method}</span>
              <span>${fmt(Number(pm.amount || 0))} ج.م</span>
            </div>
          `).join('')}
        </div>
      ` : `
        <div style="display: flex; justify-content: space-between; font-size: 12px; padding: 8px 0; font-weight: 600; color: #000;">
          <span>طريقة الدفع:</span>
          <span>${paymentMethod}</span>
        </div>
      `}

      <!-- مستحق للعميل من الاستبدال - متوافق مع الطابعة الحرارية -->
      ${customerDueAmount > 0 ? `
        <div style="background: #000; margin: 0 -16px; padding: 12px 16px; display: flex; justify-content: space-between; font-size: 14px; font-weight: 900; color: #fff;">
          <span>*** تم دفعه للعميل ***</span>
          <span>${fmt(customerDueAmount)} ج.م</span>
        </div>
      ` : ''}

      ${remaining > 0 ? `
        <div style="background: #eee; margin: 0 -16px; padding: 10px 16px; display: flex; justify-content: space-between; font-size: 13px; font-weight: 900; color: #000; border-bottom: 1px solid #000;">
          <span>المدفوع الآن</span>
          <span>${fmt(paidAmount)} ج.م</span>
        </div>
        <div style="background: #000; margin: 0 -16px; padding: 12px 16px; display: flex; justify-content: space-between; font-size: 14px; font-weight: 900; color: #fff;">
          <span>المتبقي على العميل</span>
          <span>${fmt(remaining)} ج.م</span>
        </div>
      ` : ''}

      <!-- Footer -->
      <div style="text-align: center; padding-top: 12px; margin-top: 8px; border-top: 2px solid #000;">
        <div style="font-size: 11px; color: #000; font-weight: 600; margin-bottom: 10px;">${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}</div>
        <div>${generateBarcodeSVG(invoiceNumber.replace(/[^A-Z0-9]/gi, '').slice(-12))}</div>
        <div style="font-family: monospace; font-size: 10px; color: #000; font-weight: 600; margin-top: 4px;">${invoiceNumber}</div>
        ${window.ElosShopContacts ? ElosShopContacts.thermal(settings) : ''}
        ${ElosBrand.html(`<div style="margin-top: 10px; padding-top: 8px; border-top: 1px dashed #000; font-size: 9px; font-weight: 600; color: #000; letter-spacing: 0.5px;">
          <div>ELOS ACCOUNTING SYSTEM</div>
          <div>01031372078</div>
        </div>`)}
      </div>
    </div>
  `;

  // ═══════════════════════════════════════════════════════════════
  // HTML للطباعة - تصميم احترافي للطابعات الحرارية 80mm/58mm
  // ═══════════════════════════════════════════════════════════════

  // بناء سطر الدفع
  let paymentSection = '';
  if (receiptSplitMethods && receiptSplitMethods.length > 1) {
    paymentSection = `<tr><td colspan="2" style="padding:3px 0;font-size:10px;border-top:1px dashed #000;">
      <div style="font-weight:800;margin-bottom:2px;">طريقة الدفع: دفع مقسم</div>
      ${receiptSplitMethods.map(pm => `<div style="display:flex;justify-content:space-between;"><span>${paymentMethodMap[pm.method] || pm.method}</span><span>${fmt(Number(pm.amount || 0))}</span></div>`).join('')}
    </td></tr>`;
  } else {
    paymentSection = `<tr><td style="padding:3px 0;font-size:10px;border-top:1px dashed #000;">طريقة الدفع</td><td style="padding:3px 0;font-size:10px;text-align:left;border-top:1px dashed #000;">${paymentMethod}</td></tr>`;
  }

  // بناء الأصناف كـ table rows
  let itemRows = '';
  devices.forEach(item => {
    const itemTotal = item.price - (item.discount || 0);
    const details = [item.storage, item.color, item.condition].filter(Boolean).join(' · ');
    itemRows += `<tr><td style="padding:4px 0;border-bottom:1px dotted #ccc;font-size:10px;">
      <div style="font-weight:700;">${item.label || item.model || 'جهاز'}</div>
      ${details ? `<div style="font-size:8px;color:#444;">${details}</div>` : ''}
      ${item.imei1 ? `<div style="font-size:8px;font-family:monospace;color:#444;">${posSerialWord()}: ${escapeHtml(item.imei1)}</div>` : ''}
    </td><td style="padding:4px 0;border-bottom:1px dotted #ccc;text-align:left;font-weight:700;font-size:10px;white-space:nowrap;vertical-align:top;">${fmt(itemTotal)}</td></tr>`;
  });

  if (accessories.length > 0) {
    itemRows += `<tr><td colspan="2" style="padding:3px 0;font-size:9px;font-weight:700;border-bottom:1px dashed #000;">الإكسسوارات</td></tr>`;
    accessories.forEach(item => {
      const itemTotal = item.price - (item.discount || 0);
      const qty = item.qty || 1;
      const unitPrice = item.unitPrice || (qty > 1 ? item.price / qty : item.price);
      itemRows += `<tr><td style="padding:2px 0;font-size:10px;">${item.label || 'إكسسوار'}${qty > 1 ? ` <span style="font-size:8px;">(${qty}×${fmt(unitPrice)})</span>` : ''}</td><td style="padding:2px 0;text-align:left;font-weight:700;font-size:10px;">${fmt(itemTotal)}</td></tr>`;
    });
  }

  if (repairParts.length > 0) {
    itemRows += `<tr><td colspan="2" style="padding:3px 0;font-size:9px;font-weight:700;border-bottom:1px dashed #000;">قطع الغيار</td></tr>`;
    repairParts.forEach(item => {
      const qty = item.qty || 1;
      const unitPrice = item.unitPrice || (qty > 1 ? item.price / qty : item.price);
      const itemDiscount = item.discount || 0;
      const itemTotal = item.price - itemDiscount;
      itemRows += `<tr><td style="padding:2px 0;font-size:10px;">${item.label || 'قطعة غيار'}${qty > 1 ? ` <span style="font-size:8px;">(${qty}×${fmt(unitPrice)})</span>` : ''}</td><td style="padding:2px 0;text-align:left;font-weight:700;font-size:10px;">${fmt(itemTotal)}</td></tr>`;
    });
  }

  // ═══════════════════════════════════════════════════════════════
  // استخدام الدالة المشتركة لبناء HTML الفاتورة
  // ═══════════════════════════════════════════════════════════════
  const receiptItems = [...devices.map(d => ({
    name: d.baseLabel || d.label || d.model || 'جهاز',
    price: d.price,
    qty: d.qty || 1,
    type: 'device',
    // 🧾 مواصفات الجهاز كاملة في الفاتورة (كانت السعة واللون والحالة بس)
    details: deviceSpecLine(d),
    imei: d.imei1 || '',
    discount: d.discount || 0
  })), ...accessories.map(a => ({
    name: a.label || 'إكسسوار',
    price: a.price,
    qty: a.qty || 1,
    type: 'accessory',
    details: '',
    imei: '',
    discount: a.discount || 0
  })), ...repairParts.map(r => ({
    name: r.label || 'قطعة غيار',
    price: r.price,
    qty: r.qty || 1,
    type: 'repair_part',
    details: '',
    imei: '',
    discount: r.discount || 0
  }))];

  currentPrintHTML = buildReceiptHTML({
    invoiceNumber,
    dateStr,
    timeStr,
    customerName,
    customerPhone,
    items: receiptItems,
    subtotal,
    totalDiscount,
    extraFeesAmount,
    extraFeesLabel,
    vatAmount,
    vatRate: posVatConfig().rate,
    total,
    paymentMethod: checkoutPaymentMethod || 'cash',
    splitMethods: receiptSplitMethods,
    remaining,
    paidAmount,
    tradeinValue,
    // 🔄 مواصفات جهاز الاستبدال كاملة (كانت النوع والموديل والسعة واللون بس)
    tradeinInfo: [
      `${tradeinType} ${tradeinModel}`.trim(),
      deviceSpecLine({
        storage: tradeinStorage,
        ram: document.getElementById('tradeinDeviceRam')?.value || '',
        color: tradeinColor,
        condition: tradeinCondition,
        battery_health: document.getElementById('tradeinDeviceBattery')?.value || null,
        battery_cycles: document.getElementById('tradeinDeviceCycles')?.value || null
      })
    ].filter(Boolean).join('<br>'),
    tradeinImei,
    customerDueAmount,
    // 🧑‍💼 البائع = اللي اتختار في شاشة الدفع، وإلا المستخدم الحالي على الجهاز ده
    sellerName: posCheckoutSellerName || ((typeof window.elosCurrentSellerName === 'function') ? window.elosCurrentSellerName() : ''),
    // 💳 رصيد العميل السابق → «إجمالي المستحق عليك» في آخر الفاتورة
    clientPrevBalance: invoiceData?.clientPrevBalance != null ? invoiceData.clientPrevBalance : posSelectedClientPrevBalance(),
    // 📝 معاينة قبل البيع = المكتوب دلوقتي؛ إعادة طباعة بيعة قديمة = ملاحظتها هي
    invoiceNote: invoiceData ? (invoiceData.invoiceNote || '') : posInvoiceNoteText(),
    waInboundNote: waReceiptInboundNote()
  });

  showPrintPreview(currentPrintHTML);
}

// عرض نافذة المعاينة
function showPrintPreview(previewHTML) {
  // حذف أي modal قديم
  let existingModal = document.getElementById('dynamicPrintModal');
  if (existingModal) existingModal.remove();

  // إنشاء modal جديد
  const modal = document.createElement('div');
  modal.id = 'dynamicPrintModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.6);z-index:2500;display:flex;justify-content:center;align-items:center;padding:20px;';

  // 📄 معاينة A4 محتاجة عرض أكبر (الورقة 210مم) — بنعرضها مصغّرة داخل إطار
  const isA4Prev = !!(window.isA4InvoiceHTML && window.isA4InvoiceHTML(previewHTML));

  modal.innerHTML = '<div style="background:#fff;border-radius:12px;max-width:' + (isA4Prev ? '620px' : '420px') + ';width:100%;max-height:' + (isA4Prev ? '94vh' : '85vh') + ';display:flex;flex-direction:column;box-shadow:0 25px 80px rgba(0,0,0,0.6);overflow:hidden;">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;padding:14px 18px;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:white;">' +
    '<span style="font-weight:bold;font-size:16px;">🖨️ معاينة الفاتورة</span>' +
    '<button id="closePrintPreviewBtn" style="background:rgba(255,255,255,0.2);border:none;font-size:20px;cursor:pointer;color:white;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;">&times;</button>' +
    '</div>' +
    '<div id="previewContentArea" style="flex:1;overflow-y:auto;background:#fff;max-height:' + (isA4Prev ? '76vh' : '60vh') + ';"></div>' +
    '<div style="display:flex;gap:12px;padding:14px 18px;background:#f1f5f9;border-top:1px solid #e2e8f0;">' +
    '<button id="cancelPrintBtn" style="flex:1;padding:14px;border:none;background:linear-gradient(135deg,#ef4444,#dc2626);color:#fff;border-radius:10px;cursor:pointer;font-size:15px;font-weight:bold;">إلغاء</button>' +
    '<button id="confirmPrintBtn" style="flex:2;padding:14px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border-radius:10px;cursor:pointer;font-size:15px;font-weight:bold;">🖨️ طباعة الآن</button>' +
    '</div>' +
    '</div>';

  document.body.appendChild(modal);

  // استخدام iframe لعزل CSS المعاينة عن الصفحة الرئيسية
  const previewArea = document.getElementById('previewContentArea');

  // 📄 معاينة A4: ورقة كاملة مصغّرة (مسار مستقل عن الحراري)
  if (isA4Prev) {
    window.mountA4Preview(previewArea, previewHTML);
    document.getElementById('closePrintPreviewBtn').onclick = closePrintPreview;
    document.getElementById('cancelPrintBtn').onclick = closePrintPreview;
    document.getElementById('confirmPrintBtn').onclick = executePrint;
    modal.onclick = function(e) { if (e.target === modal) closePrintPreview(); };
    Logger.log('[PRINT] Preview modal created and shown (A4)');
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'width:100%;border:none;background:#fff;';
  previewArea.appendChild(iframe);

  // كتابة المحتوى في الـ iframe
  const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
  iframeDoc.open();
  iframeDoc.write(previewHTML);
  iframeDoc.close();

  // ضبط ارتفاع الـ iframe بعد تحميل المحتوى
  iframe.onload = function() {
    try {
      const height = iframeDoc.body.scrollHeight;
      iframe.style.height = Math.min(height + 20, 500) + 'px';
    } catch(e) {
      iframe.style.height = '500px';
    }
  };
  // تفعيل الـ onload يدوياً
  setTimeout(function() {
    try {
      const height = iframeDoc.body.scrollHeight;
      iframe.style.height = Math.min(height + 20, 500) + 'px';
    } catch(e) {
      iframe.style.height = '500px';
    }
  }, 100);

  // Event listeners
  document.getElementById('closePrintPreviewBtn').onclick = closePrintPreview;
  document.getElementById('cancelPrintBtn').onclick = closePrintPreview;
  document.getElementById('confirmPrintBtn').onclick = executePrint;

  // إغلاق عند الضغط خارج النافذة
  modal.onclick = function(e) {
    if (e.target === modal) closePrintPreview();
  };

  Logger.log('[PRINT] Preview modal created and shown');
}

// إغلاق نافذة المعاينة
function closePrintPreview() {
  const modal = document.getElementById('dynamicPrintModal');
  if (modal) modal.remove();
  currentPrintHTML = '';
}

// تنفيذ الطباعة
function executePrint() {
  if (!currentPrintHTML) {
    showToast('لا توجد فاتورة للطباعة', 'error');
    return;
  }

  // 📄 فاتورة A4: مسارها الخاص في receipt-builder.js (مقاس الصفحة جوه الـ HTML،
  // من غير تعويض إزاحة الحراري ولا حقن 80mm).
  if (window.isA4InvoiceHTML && window.isA4InvoiceHTML(currentPrintHTML)) {
    const _a4html = currentPrintHTML;
    closePrintPreview();
    printReceiptHTML(_a4html, '🖨️ تم إرسال الفاتورة للطابعة');
    return;
  }

  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');

  // ✅ الحصول على printBridge من أي سياق
  const _pb = window.printBridge || (window.parent && window.parent.printBridge) || (window.top && window.top.printBridge) || null;
  console.log('[PRINT] 🔍 Debug: silentMode=', settings.printerSilentMode, 'printBridge=', !!_pb, 'deviceName=', settings.printerDeviceName);

  // ✅ طباعة مباشرة بدون نافذة الويندوز
  if (settings.printerSilentMode && _pb) {
    Logger.log('[PRINT] 🚀 Silent printing to:', settings.printerDeviceName || 'default printer');
    try {
      var _posHtml = (typeof window.applySilentOffsetCompensation === 'function')
        ? window.applySilentOffsetCompensation(currentPrintHTML)
        : currentPrintHTML;
      _pb.printSilent({
        htmlContent: _posHtml,
        deviceName: settings.printerDeviceName || undefined,
        paperWidth: settings.printerPaperWidth || '80'
      });
      showToast('🖨️ تم إرسال الفاتورة للطابعة', 'success');
      closePrintPreview();
    } catch (e) {
      Logger.error('[PRINT] Silent print error:', e);
      showToast('خطأ في الطباعة المباشرة - سيتم فتح نافذة الطباعة', 'warning');
      fallbackPrint();
    }
    return;
  }

  // Fallback: طباعة عادية عبر iframe
  fallbackPrint();
}

// ✅ لوحة موحّدة لعرض الفشل الجزئي (بدل toasts متراكمة) + زر إعادة المحاولة
function showPartialSalePanel(successCount, total, errors) {
  const old = document.getElementById('partialSaleModal');
  if (old) old.remove();

  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const bg = isDark ? '#1e293b' : '#ffffff';
  const text = isDark ? '#f1f5f9' : '#1e293b';
  const muted = isDark ? '#94a3b8' : '#64748b';

  const failedList = (errors || []).map(e =>
    `<div style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.2);border-radius:8px;font-size:13px;color:${text};">
       <span style="color:#ef4444;flex-shrink:0;line-height:1.6;">●</span>
       <span style="line-height:1.6;">${escapeHtml(e)}</span>
     </div>`).join('');

  const modal = document.createElement('div');
  modal.id = 'partialSaleModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.55);z-index:4000;display:flex;align-items:center;justify-content:center;padding:20px;';
  modal.innerHTML = `
    <div style="background:${bg};border-radius:16px;width:430px;max-width:92vw;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4);">
      <div style="background:#f59e0b;padding:18px 20px;text-align:center;color:#3a2a05;">
        <div style="font-size:34px;line-height:1;margin-bottom:6px;">⚠️</div>
        <div style="font-size:17px;font-weight:800;">تم بيع جزء من الفاتورة</div>
        <div style="font-size:13px;margin-top:3px;font-weight:600;">تم بيع ${successCount} من ${total} عنصر</div>
      </div>
      <div style="padding:18px 20px;">
        <div style="color:${muted};font-size:13px;margin-bottom:10px;">الأصناف اللي ماتباعتش (لسه موجودة في السلة):</div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:230px;overflow-y:auto;">${failedList}</div>
        <div style="display:flex;gap:10px;margin-top:18px;">
          <button id="partialRetryBtn" style="flex:2;padding:13px;border:none;background:var(--brand);color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">إعادة المحاولة</button>
          <button id="partialCloseBtn" style="flex:1;padding:13px;border:1px solid ${isDark ? '#475569' : '#e2e8f0'};background:transparent;color:${text};border-radius:10px;cursor:pointer;font-size:13px;font-weight:600;">إغلاق</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(modal);

  const close = () => { modal.remove(); const q = document.getElementById('q'); if (q) try { q.focus(); } catch (_) {} };
  document.getElementById('partialCloseBtn').onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
  document.getElementById('partialRetryBtn').onclick = () => {
    modal.remove();
    // الأصناف الفاشلة لسه في السلة → نعيد فتح شاشة الدفع للمحاولة من جديد
    if (typeof openCheckoutModal === 'function') openCheckoutModal();
  };
}

// ✅ مودال طباعة بعد البيع - لو العميل نسي يطبع قبل التأكيد
function showPostSalePrintDialog(invoiceNum, savedCart, savedTotal, payMethod, splitMethods, custName, custPhone, discount, remaining, paidAmount, clientPrevBalance) {
  // حذف أي مودال قديم
  const old = document.getElementById('postSalePrintModal');
  if (old) old.remove();

  const modal = document.createElement('div');
  modal.id = 'postSalePrintModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:3000;display:flex;justify-content:center;align-items:center;padding:20px;';

  const itemCount = savedCart.length;
  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const bg = isDark ? '#1e293b' : '#fff';
  const text = isDark ? '#f1f5f9' : '#1e293b';
  const muted = isDark ? '#94a3b8' : '#64748b';

  modal.innerHTML = `
    <div style="background:${bg};border-radius:16px;width:340px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4);">
      <div style="background:linear-gradient(135deg,#10b981,#059669);padding:20px;text-align:center;color:#fff;">
        <div style="font-size:40px;margin-bottom:8px;">✅</div>
        <div style="font-size:18px;font-weight:800;">تم البيع بنجاح!</div>
        <div style="font-size:13px;opacity:0.9;margin-top:4px;">${invoiceNum} • ${itemCount} صنف • ${fmt(savedTotal)} ج.م</div>
      </div>
      <div style="padding:20px;text-align:center;">
        <div style="color:${muted};font-size:13px;margin-bottom:16px;">هل تريد طباعة الفاتورة؟</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="postSalePrintBtn" style="flex:1 1 45%;padding:14px;border:none;background:#2563eb;color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">
            🖨️ طباعة الفاتورة
          </button>
          <button id="postSaleWhatsappBtn" style="flex:1 1 45%;padding:14px;border:none;background:#25D366;color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">
            📱 إرسال واتساب
          </button>
          <button id="postSaleCloseBtn" style="flex:1 1 100%;padding:12px;border:1px solid ${isDark ? '#475569' : '#e2e8f0'};background:transparent;color:${text};border-radius:10px;cursor:pointer;font-size:13px;font-weight:600;">
            إغلاق
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // ✅ FIX (#11): إغلاق يرجّع الفوكس لخانة البحث/المسح → البيعة الجاية من غير ماوس
  const closeModal = () => {
    modal.remove();
    document.removeEventListener('keydown', onPostSaleKey);
    const q = document.getElementById('q');
    if (q) { try { q.focus(); q.select(); } catch (_) {} }
  };
  // ✅ FIX (#11): دعم الكيبورد — Enter = طباعة، Esc = إغلاق
  function onPostSaleKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    else if (e.key === 'Enter') { e.preventDefault(); document.getElementById('postSalePrintBtn')?.click(); }
  }
  document.addEventListener('keydown', onPostSaleKey);
  document.getElementById('postSaleCloseBtn').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
  // فوكس على زر الطباعة (الإجراء الافتراضي) عشان Enter يطبع فوراً
  setTimeout(() => { try { document.getElementById('postSalePrintBtn')?.focus(); } catch (_) {} }, 50);

  // ✅ طباعة - نعيد بناء الفاتورة من البيانات المحفوظة
  document.getElementById('postSalePrintBtn').onclick = () => {
    closeModal();
    const html = buildSavedSaleReceiptHTML(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance);
    printReceiptHTML(html, '🖨️ تم إرسال الفاتورة للطابعة');
  };

  // ✅ إرسال الفاتورة واتساب
  document.getElementById('postSaleWhatsappBtn').onclick = () => {
    sendInvoiceWhatsApp(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance);
    closeModal();
  };

  // إغلاق تلقائي بعد 30 ثانية
  setTimeout(() => { if (document.getElementById('postSalePrintModal')) closeModal(); }, 30000);
}

// ═══════════════════════════════════════════════════════════════
// 💬 خدمة واتساب (Baileys في الـ main) — إرسال أوتوماتيكي من رقم المحل.
// الحالة بتتحدث بالبث من الـ main؛ لو الخدمة مش مفعّلة بنرجع لمسار wa.me اليدوي.
// ═══════════════════════════════════════════════════════════════
let _waServiceStatus = null;
// الإرسال بقى عبر elos-db://wa-* عشان يشتغل على السيرفر والأجهزة الفرعية (الكاشير):
// في وضع الكاشير الطلب بيتوجّه للسيرفر تلقائياً، فالفاتورة تدخل طابور السيرفر
// والسيرفر بجلسة واتساب الواحدة هو اللي يبعت.
(function initWaServiceStatus() {
  waEnsureStatus(); // تحديث أولي للكاش
})();
// بيجيب حالة الخدمة لحظيًا من السيرفر
async function waEnsureStatus() {
  try {
    const res = await fetch('elos-db://wa-status');
    if (res.ok) { _waServiceStatus = await res.json(); }
  } catch (_) {}
  return _waServiceStatus;
}
function waServiceReady() {
  const s = _waServiceStatus;
  return !!(s && s.enabled && s.riskAccepted);
}
// 🚫 الرقم متصل والعميل له رقم بس الخدمة مقفولة → رسالة بالسبب بدل ما wa.me
//    يفتح كروم في صمت (المستخدم شايف «متصل» ومش فاهم ليه المتصفح فتح).
//    من غير رقم عميل، أو الخدمة مش متصلة أصلاً → wa.me زي الأول.
//    (نفس window.elosWABlockReason في shared.js — نقطة البيع مابتحمّلش shared.js)
function waBlockReason(st, phone) {
  if (!phone || !st || !(st.connected || st.status === 'connected')) return null;
  if (!st.enabled) return 'رقم واتساب متصل بس الخدمة مش متفعّلة — علّم «تفعيل خدمة واتساب» من الإعدادات ← واتساب';
  if (!st.riskAccepted) return 'رقم واتساب متصل بس لسه ماوافقتش على تنبيه الخدمة — فعّلها من الإعدادات ← واتساب';
  return null;
}
// إضافة فاتورة لطابور واتساب على السيرفر
async function waEnqueue(payload) {
  const post = async (body) => {
    const res = await fetch('elos-db://wa-enqueue', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return res.ok ? await res.json() : { success: false, error: 'HTTP ' + res.status };
  };
  const r = await post(payload);
  // 🔁 السيرفر رفض التكرار (الإرسال التلقائي سبق الزرار). الزرار اليدوي (mode
  //    outbound) على فاتورة اتبعتت فعلاً → نسأل؛ في الطابور → نقول بس.
  //    handled = الرسالة اتقالت هنا، فالمستدعي مايطلّعش توست تاني.
  if (r && r.code === 'duplicate') {
    if (r.status === 'sent' && payload.mode === 'outbound') {
      const again = typeof showConfirm === 'function'
        ? await showConfirm('💬 الفاتورة دي اتبعتت للعميل على واتساب بالفعل — تبعتها تاني؟', 'ابعتها تاني', 'لأ', 'info')
        : window.confirm('الفاتورة اتبعتت بالفعل — تبعتها تاني؟');
      if (again) return post({ ...payload, force: true });
      return { success: false, handled: true };
    }
    if (payload.mode === 'outbound') showToast('💬 ' + r.error, 'info', 3500);
    return { success: false, handled: true };
  }
  return r;
}
// سطر "ابعت كلمة فاتورة" على الإيصال المطبوع (وضع inbound-first فقط)
function waReceiptInboundNote() {
  const s = _waServiceStatus;
  if (!waServiceReady() || s.mode !== 'inbound_first') return '';
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  // عرض رقم المحل بصيغة محلية — نشيل مفتاح الدولة (20 مصر / 966 سعودية) ونحط 0
  const shopNumber = s.number ? '0' + String(s.number).replace(/^(20|966)/, '') : (settings.companyPhone || '');
  if (!shopNumber) return '';
  return `ابعت كلمة "${s.keyword || 'فاتورة'}" واتساب على ${shopNumber} — تصلك فاتورتك PDF فوراً`;
}

// إعادة بناء HTML الفاتورة من بيانات البيع المحفوظة (للطباعة/الواتساب بعد البيع)
function buildSavedSaleReceiptHTML(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance) {
  const now = new Date();
  const receiptItems = savedCart.map(d => ({
    name: d.label || d.model || (d.type === 'accessory' ? 'إكسسوار' : d.type === 'repair_part' ? 'قطعة غيار' : posDeviceWord()),
    price: d.price, qty: d.qty || 1, type: d.type || 'device',
    details: deviceSpecLine(d), // نفس سطر المواصفات بتاع الطباعة الأساسية
    imei: d.imei1 || '', discount: d.discount || 0
  }));
  const subtotal = savedCart.reduce((s, i) => s + (i.price || 0), 0);
  return buildReceiptHTML({
    invoiceNumber: invoiceNum,
    dateStr: now.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    customerName: custName || '',
    customerPhone: custPhone || '',
    items: receiptItems,
    subtotal: subtotal,
    totalDiscount: discount || 0,
    total: savedTotal,
    paymentMethod: payMethod || 'cash',
    splitMethods: splitMethods,
    remaining: remaining || 0,
    paidAmount: paidAmount || savedTotal,
    clientPrevBalance: clientPrevBalance || 0,
    // 📝 ملاحظة الفاتورة اللي لسه اتباعت (اتمسكت وقت بدء البيع)
    invoiceNote: posCheckoutInvoiceNote || '',
    waInboundNote: waReceiptInboundNote()
  });
}

// 💬 بعد نجاح البيع: inbound_first → تسجيل الفاتورة في انتظار كلمة العميل (بدون أي إرسال)،
// outbound + autoSend → دخول طابور الإرسال مباشرة. صامت تماماً — مفيش إزعاج للكاشير.
async function maybeAutoSendInvoiceWhatsApp(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance) {
  try {
    if (!custPhone) return;
    const s = await waEnsureStatus(); // حالة لحظية
    if (!(s && s.enabled && s.riskAccepted)) return;
    const inbound = s.mode === 'inbound_first';
    if (!inbound && !s.autoSend) return;
    const msg = buildInvoiceWaMessage(invoiceNum, savedCart, savedTotal, custName, discount, remaining, payMethod, splitMethods, clientPrevBalance);
    const html = buildSavedSaleReceiptHTML(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance);
    waEnqueue({
      ref: invoiceNum, phone: custPhone, customerName: custName,
      text: msg, html: html // mode: من إعداد الخدمة (inbound_first → انتظار كلمة العميل)
    }).then(r => {
      if (r && r.success) {
        showToast(inbound ? '💬 الفاتورة جاهزة — هتتبعت أول ما العميل يبعت كلمة "' + (s.keyword || 'فاتورة') + '"' : '💬 الفاتورة دخلت طابور الإرسال واتساب', 'info', 3500);
      }
    }).catch(() => {});
  } catch (e) { Logger.error('[WhatsApp] auto-send error:', e); }
}

// 🧵 «جهاز» في نصوص الفاتورة/الواتساب حسب نشاط المحل (window.rbT في receipt-builder.js)
function posDeviceWord() {
  return typeof window.rbT === 'function' ? window.rbT('جهاز', { sewing: 'ماكينة' }) : 'جهاز';
}
function posSerialWord() {
  return typeof window.rbT === 'function' ? window.rbT('IMEI', { sewing: 'مسلسل' }) : 'IMEI';
}

// بناء نص رسالة الفاتورة (مشترك بين مسار الخدمة ومسار wa.me)
function buildInvoiceWaMessage(invoiceNum, savedCart, savedTotal, custName, discount, remaining, payMethod, splitMethods, clientPrevBalance) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const shop = settings.companyName || 'ELOS';
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn') + ' ' + now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  const lines = (savedCart || []).map(d => {
    const name = d.label || d.model || (d.type === 'accessory' ? 'إكسسوار' : d.type === 'repair_part' ? 'قطعة غيار' : posDeviceWord());
    const qty = d.qty && d.qty > 1 ? ` ×${d.qty}` : '';
    return `• ${name}${qty} — ${fmt(d.price)} ج.م`;
  }).join('\n');

  const methodNamesAr = {
    cash: 'كاش 💵', transfer: 'تحويل/محفظة 📱', card: 'بطاقة 💳',
    bank: 'تحويل بنكي 🏦', mobile_wallet: 'محفظة إلكترونية 📱',
    deferred: 'آجل ⏳', credit: 'آجل ⏳', installment: 'تقسيط 📋',
    mixed: 'دفع مقسّم 💰'
  };
  const payLabel = (splitMethods && splitMethods.length > 1)
    ? 'دفع مقسّم 💰'
    : (methodNamesAr[payMethod] || 'كاش 💵');

  const rem = Number(remaining || 0);
  const paid = rem > 0 ? Math.max(0, savedTotal - rem) : savedTotal;

  let msg = `🧾 *${shop}*\nفاتورة #${invoiceNum}\n${dateStr}\n`;
  if (custName) msg += `العميل: ${custName}\n`;
  msg += `━━━━━━━━━━\n${lines}\n━━━━━━━━━━\n`;
  if (discount > 0) msg += `الخصم: ${fmt(discount)} ج.م\n`;
  msg += `*الإجمالي: ${fmt(savedTotal)} ج.م*\n`;
  msg += `طريقة الدفع: ${payLabel}\n`;
  msg += `المدفوع: ${fmt(paid)} ج.م\n`;
  if (rem > 0) msg += `*المتبقي: ${fmt(rem)} ج.م*\n`;
  // 💳 تذكير بالرصيد السابق — نفس إعداد الطباعة printerShowClientBalance
  const prevBal = Math.max(0, Number(clientPrevBalance) || 0);
  if (prevBal > 0.005 && settings.printerShowClientBalance !== false && settings.printerShowClientBalance !== 'false') {
    msg += `━━━━━━━━━━\nرصيد سابق عليك: ${fmt(prevBal)} ج.م\n`;
    if (rem > 0) msg += `متبقي هذه الفاتورة: ${fmt(rem)} ج.م\n`;
    msg += `*إجمالي المستحق عليك: ${fmt(prevBal + rem)} ج.م*\n`;
  }
  const closing = (waServiceReady() && _waServiceStatus.footerText) ? _waServiceStatus.footerText : 'شكراً لتعاملكم معنا 🙏';
  msg += `\n${closing}`;

  // استبدال رمز العملة حسب الإعدادات
  try { var _curMsg = (settings.currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') msg = msg.replace(/ج\.م/g, _curMsg); } catch (e) {}
  return msg;
}

// ✅ إرسال ملخص الفاتورة على واتساب — الخدمة الأوتوماتيكية لو مفعّلة، وإلا wa.me اليدوي
async function sendInvoiceWhatsApp(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance) {
  // 💬 مسار الخدمة (Baileys عبر السيرفر): نص + PDF مرفق، يشتغل على كل الأجهزة
  const _st = await waEnsureStatus(); // حالة لحظية من السيرفر
  const _ready = !!(_st && _st.enabled && _st.riskAccepted);
  if (_ready && custPhone) {
    try {
      const msg = buildInvoiceWaMessage(invoiceNum, savedCart, savedTotal, custName, discount, remaining, payMethod, splitMethods, clientPrevBalance);
      const html = buildSavedSaleReceiptHTML(invoiceNum, savedCart, savedTotal, custName, custPhone, discount, remaining, paidAmount, payMethod, splitMethods, clientPrevBalance);
      // الزرار اليدوي = نية إرسال صريحة → outbound مباشر حتى في وضع inbound_first
      const r = await waEnqueue({
        ref: invoiceNum, phone: custPhone, customerName: custName,
        text: msg, html: html, mode: 'outbound'
      });
      if (r && r.success) showToast(`💬 الفاتورة دخلت طابور الإرسال واتساب (نص + ${_st.invoiceFormat === 'image' ? 'صورة' : 'PDF'})`, 'success', 3500);
      else if (!(r && r.handled)) showToast('⚠️ ' + ((r && r.error) || 'تعذر إدخال الفاتورة للطابور'), 'warning');
      return;
    } catch (e) { Logger.error('[WhatsApp] service path failed, falling back to wa.me:', e); }
  }
  const _blocked = waBlockReason(_st, custPhone);
  if (_blocked) { showToast('⚠️ ' + _blocked, 'warning', 6000); return; }
  // مسار wa.me اليدوي (fallback)
  try {
    const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
    const shop = settings.companyName || 'ELOS';
    const now = new Date();
    const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn') + ' ' + now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

    const lines = (savedCart || []).map(d => {
      const name = d.label || d.model || (d.type === 'accessory' ? 'إكسسوار' : d.type === 'repair_part' ? 'قطعة غيار' : posDeviceWord());
      const qty = d.qty && d.qty > 1 ? ` ×${d.qty}` : '';
      return `• ${name}${qty} — ${fmt(d.price)} ج.م`;
    }).join('\n');

    // طريقة الدفع بالعربي
    const methodNamesAr = {
      cash: 'كاش 💵', transfer: 'تحويل/محفظة 📱', card: 'بطاقة 💳',
      bank: 'تحويل بنكي 🏦', mobile_wallet: 'محفظة إلكترونية 📱',
      deferred: 'آجل ⏳', credit: 'آجل ⏳', installment: 'تقسيط 📋',
      mixed: 'دفع مقسّم 💰'
    };
    const payLabel = (splitMethods && splitMethods.length > 1)
      ? 'دفع مقسّم 💰'
      : (methodNamesAr[payMethod] || 'كاش 💵');

    // ✅ المدفوع الفعلي = الإجمالي − المتبقي (يضبط البيع الكامل والآجل)
    const rem = Number(remaining || 0);
    const paid = rem > 0 ? Math.max(0, savedTotal - rem) : savedTotal;

    let msg = `🧾 *${shop}*\nفاتورة #${invoiceNum}\n${dateStr}\n`;
    if (custName) msg += `العميل: ${custName}\n`;
    msg += `━━━━━━━━━━\n${lines}\n━━━━━━━━━━\n`;
    if (discount > 0) msg += `الخصم: ${fmt(discount)} ج.م\n`;
    msg += `*الإجمالي: ${fmt(savedTotal)} ج.م*\n`;
    msg += `طريقة الدفع: ${payLabel}\n`;
    msg += `المدفوع: ${fmt(paid)} ج.م\n`;
    if (rem > 0) msg += `*المتبقي: ${fmt(rem)} ج.م*\n`;
    const prevBal = Math.max(0, Number(clientPrevBalance) || 0);
    if (prevBal > 0.005 && settings.printerShowClientBalance !== false && settings.printerShowClientBalance !== 'false') {
      msg += `رصيد سابق عليك: ${fmt(prevBal)} ج.م\n*إجمالي المستحق عليك: ${fmt(prevBal + rem)} ج.م*\n`;
    }
    msg += `\nشكراً لتعاملكم معنا 🙏`;

    // تطبيع رقم الهاتف — كود الدولة حسب العملة (SAR→966 السعودية، غير كده→20 مصر)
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
    let phone = window.waFormatPhone(custPhone);

    // استبدال رمز العملة في نص رسالة الواتساب حسب العملة المختارة (نص مبني بالكود مش DOM)
    try { var _curMsg = (JSON.parse(localStorage.getItem('appSettings') || '{}').currency || '').trim(); if (_curMsg && _curMsg !== 'ج.م') msg = msg.replace(/ج\.م/g, _curMsg); } catch (e) {}

    const url = phone
      ? `https://wa.me/${phone}?text=${encodeURIComponent(window.ElosCountry ? window.ElosCountry.relabel(msg) : msg)}`
      : `https://wa.me/?text=${encodeURIComponent(window.ElosCountry ? window.ElosCountry.relabel(msg) : msg)}`;

    // الـ main process بيسمع 'open-external:' ويفتح واتساب (روابط wa.me فقط)
    console.log('open-external:' + url);
    showToast('📱 جارٍ فتح واتساب...', 'info', 2000);
  } catch (e) {
    Logger.error('[WhatsApp] error:', e);
    showToast('تعذّر فتح واتساب', 'error');
  }
}

// ✅ إرسال فاتورة من نافذة "فواتير نقطة البيع" على واتساب
async function sendInvoiceWhatsAppFromHistory(index) {
  const inv = (typeof salesHistoryData !== 'undefined') ? salesHistoryData[index] : null;
  if (!inv) { showToast('الفاتورة غير موجودة', 'error'); return; }

  // تحويل أصناف الفاتورة لصيغة الرسالة (label + price + qty)
  const items = (inv.items || []).map(it => ({
    label: it.item_type === 'device'
      ? `${it.type || ''} ${it.model || ''}`.trim()
      : (it.name || (it.item_type === 'repair_part' ? 'قطعة غيار' : 'إكسسوار')),
    type: it.item_type,
    price: Number(it.sell_price || 0),
    qty: it.quantity || 1
  }));

  const discount = Number(inv.total_discount || 0);
  const extra = Number(inv.total_extra_fees || 0);
  const net = Math.max(0, Number(inv.total_amount || 0) - discount + extra);
  const paid = Number(inv.total_paid || 0);
  const remaining = Math.max(0, net - paid);
  const splitMethods = Array.isArray(inv.payment_methods) ? inv.payment_methods : null;

  // 💳 رصيد العميل الحالي (ناقص متبقي الفاتورة دي) — نفس منطق إعادة الطباعة
  const clientPrevBalance = await fetchClientReprintBalance(inv.client_id, remaining);
  sendInvoiceWhatsApp(
    inv.invoice_number, items, net,
    inv.customer_name, inv.customer_phone,
    discount, remaining, paid,
    inv.payment_method, splitMethods, clientPrevBalance
  );
}

// ✅ مودال طباعة إيصال شراء بعد التأكيد
function showPostPurchasePrintDialog(purchaseData) {
  const old = document.getElementById('postPurchasePrintModal');
  if (old) old.remove();

  const modal = document.createElement('div');
  modal.id = 'postPurchasePrintModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:3000;display:flex;justify-content:center;align-items:center;padding:20px;';

  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const bg = isDark ? '#1e293b' : '#fff';
  const text = isDark ? '#f1f5f9' : '#1e293b';
  const muted = isDark ? '#94a3b8' : '#64748b';

  const conditionMap = { 'new': 'جديد', 'like_new': 'كالجديد', 'used': 'مستعمل', 'faulty': 'عاطل' };
  const methodMap = { 'cash': 'كاش', 'transfer': 'تحويل', 'bank': 'تحويل بنكي' };

  modal.innerHTML = `
    <div style="background:${bg};border-radius:16px;width:340px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4);">
      <div style="background:linear-gradient(135deg,#8b5cf6,#6d28d9);padding:20px;text-align:center;color:#fff;">
        <div style="font-size:40px;margin-bottom:8px;">📦</div>
        <div style="font-size:18px;font-weight:800;">تم الشراء بنجاح!</div>
        <div style="font-size:13px;opacity:0.9;margin-top:4px;">${purchaseData.type} ${purchaseData.model} • ${fmt(purchaseData.cost)} ج.م</div>
      </div>
      <div style="padding:20px;text-align:center;">
        <div style="color:${muted};font-size:13px;margin-bottom:16px;">هل تريد طباعة إيصال الشراء؟</div>
        <div style="display:flex;gap:10px;">
          <button id="postPurchasePrintBtn" style="flex:2;padding:14px;border:none;background:linear-gradient(135deg,#8b5cf6,#6d28d9);color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">
            🖨️ طباعة الإيصال
          </button>
          <button id="postPurchaseCloseBtn" style="flex:1;padding:14px;border:1px solid ${isDark ? '#475569' : '#e2e8f0'};background:transparent;color:${text};border-radius:10px;cursor:pointer;font-size:13px;font-weight:600;">
            إغلاق
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const closeModal = () => { modal.remove(); };
  document.getElementById('postPurchaseCloseBtn').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };

  document.getElementById('postPurchasePrintBtn').onclick = () => {
    closeModal();
    const now = new Date();
    const deviceDetails = [purchaseData.storage, purchaseData.ram, purchaseData.color, conditionMap[purchaseData.condition] || purchaseData.condition].filter(Boolean).join(' - ');
    const receiptHTML = buildPurchaseReceiptHTML({
      invoiceNumber: `PUR-${Date.now().toString().slice(-8)}`,
      dateStr: now.toLocaleDateString('ar-EG-u-nu-latn'),
      timeStr: now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
      sellerName: purchaseData.customerName,
      sellerPhone: purchaseData.customerPhone,
      deviceName: `${purchaseData.type} ${purchaseData.model}`,
      deviceDetails: deviceDetails,
      deviceImei: purchaseData.imei || '',
      cost: purchaseData.cost,
      paymentMethod: methodMap[purchaseData.method] || purchaseData.method
    });

    const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
    const _pb = window.printBridge || (window.parent && window.parent.printBridge) || null;
    if (settings.printerSilentMode && _pb) {
      _pb.printSilent({ htmlContent: receiptHTML, deviceName: settings.printerDeviceName || undefined });
      showToast('🖨️ تم إرسال الإيصال للطابعة', 'success');
    } else {
      const w = window.open('', '_blank', 'width=350,height=700');
      if (w) {
        w.document.write(receiptHTML + '<script>setTimeout(()=>{window.print();setTimeout(()=>window.close(),500)},300)<\/script>');
        w.document.close();
      }
    }
  };

  setTimeout(() => { if (document.getElementById('postPurchasePrintModal')) closeModal(); }, 30000);
}

// ✅ حفظ قائمة الطابعات في localStorage عشان صفحة الإعدادات تقدر تستخدمها
if (window.printBridge && window.printBridge.getPrinters) {
  window.printBridge.getPrinters().then(printers => {
    if (printers && printers.length > 0) {
      localStorage.setItem('_cachedPrinters', JSON.stringify(printers));
      Logger.log('[PRINT] Cached', printers.length, 'printers for settings page');
    }
  }).catch(() => {});
}

// ✅ استقبال أخطاء الطباعة المباشرة
if (window.printBridge && window.printBridge.onPrintError) {
  window.printBridge.onPrintError((data) => {
    Logger.error('[PRINT] Silent print error:', data.error);
    showToast('❌ فشلت الطباعة: ' + (data.error || 'خطأ غير معروف'), 'error');
  });
}

// طباعة عبر iframe (الطريقة القديمة)
function fallbackPrint() {
  Logger.log('[PRINT] Executing print via iframe...');

  let printFrame = document.getElementById('printFrame');
  if (!printFrame) {
    printFrame = document.createElement('iframe');
    printFrame.id = 'printFrame';
    printFrame.style.cssText = 'position: absolute; top: -9999px; left: -9999px; width: 0; height: 0; border: none;';
    document.body.appendChild(printFrame);
  }

  const doc = printFrame.contentWindow.document;
  doc.open();
  doc.write(currentPrintHTML);
  doc.close();

  setTimeout(() => {
    try {
      printFrame.contentWindow.focus();
      printFrame.contentWindow.print();
      setTimeout(() => closePrintPreview(), 1000);
    } catch (e) {
      Logger.error('[PRINT] Error:', e);
      showToast('خطأ في الطباعة', 'error');
    }
  }, 300);
}

/**
 * طباعة نسخة مختصرة (للطابعات الصغيرة 58mm)
 */
function printReceiptCompact() {
  // حفظ الإعداد الأصلي
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const originalWidth = settings.printerPaperWidth;

  // تعيين مؤقت لـ 58mm
  settings.printerPaperWidth = '58';
  localStorage.setItem('appSettings', JSON.stringify(settings));

  // طباعة
  printReceipt();

  // استعادة الإعداد الأصلي
  if (originalWidth) {
    settings.printerPaperWidth = originalWidth;
  } else {
    delete settings.printerPaperWidth;
  }
  localStorage.setItem('appSettings', JSON.stringify(settings));
}

// ═══════════════════════════════════════════════════════════════
// ⌨️ EVENT LISTENERS
// ═══════════════════════════════════════════════════════════════

// Search handlers (زر بحث اتشال — البحث لايف بـ debounce أصلًا)
q?.addEventListener('input', debouncedSearch);
cond?.addEventListener('change', smartSearch);
document.getElementById('accCategory')?.addEventListener('change', searchAccessories);
document.getElementById('repairPartCategory')?.addEventListener('change', searchRepairParts);

// Enter في البحث = إضافة أول نتيجة ظاهرة للسلة (كيبورد أولًا).
// القرار متأجل setTimeout لأن keydown بييجي قبل keypress بتاع السكانر:
// لو السكانر استهلك الكود (processBarcode بيسجل _scannerConsumedAt ويمسح
// الخانة) منضيفش تاني — الإضافة حصلت في مسار الباركود.
q?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  setTimeout(() => {
    if (Date.now() - (window._scannerConsumedAt || 0) < 300) return;
    const term = (q.value || '').trim();
    if (term) {
      const firstCard = document.querySelector('#cards .card');
      if (firstCard) {
        // كارت الإكسسوار/القطعة مالوش onclick على جسمه — الإضافة من زرار «+»؛
        // من غير ده Enter (أو سكانر بطيء بيكتب في البحث) كان بيدوس على الكارت وخلاص
        const plus = [...firstCard.querySelectorAll('.qty-btn')].find(b => b.textContent.trim() === '+' && !b.disabled);
        if (plus) plus.click(); else firstCard.click();
        return;
      }
    }
    smartSearch();
  }, 50);
});

// Cart action handlers
btnClear?.addEventListener('click', clearCart);
btnHold?.addEventListener('click', holdInvoice);
btnLoadHeld?.addEventListener('click', () => showHeldInvoices());
btnPrint?.addEventListener('click', printReceipt);
btnPrintModal?.addEventListener('click', printReceipt);

// Open checkout modal directly (unified checkout experience)
btnOpenCart?.addEventListener('click', openCheckoutModal);

// Close cart modal
document.getElementById('closeCartModal')?.addEventListener('click', closeCartModal);
document.getElementById('closeCartModalBtn')?.addEventListener('click', closeCartModal);

function closeCartModal() {
  if (cartModal) {
    cartModal.style.display = 'none';
  }
}

// Close modal on outside click
cartModal?.addEventListener('click', (e) => {
  if (e.target === cartModal) {
    closeCartModal();
  }
});

// Split payment handlers
document.getElementById('addSplitPayment')?.addEventListener('click', addSplitPaymentRow);

function addSplitPaymentRow() {
  const container = document.getElementById('splitPayments');
  if (!container) return;
  
  const index = container.children.length;
  const row = document.createElement('div');
  row.className = 'split-payment-row';
  row.dataset.index = index;
  row.innerHTML = `
    <select class="payment-method-select">
      <option value="cash">💵 كاش سائل</option>
      <option value="mobile_wallet">📱 محفظة إلكترونية</option>
      <option value="bank">🏦 حساب بنكي</option>
    </select>
    <input type="number" class="payment-amount" placeholder="المبلغ" min="0" step="0.01" />
    <button class="remove-split" onclick="removeSplitPaymentRow(this)">✕</button>
  `;
  
  container.appendChild(row);
  
  // Add input listener
  row.querySelector('.payment-amount')?.addEventListener('input', updateSummary);
  
  SoundFX.play('add');
}

window.removeSplitPaymentRow = function(btn) {
  const row = btn.closest('.split-payment-row');
  if (row) {
    row.remove();
    updateSummary();
    SoundFX.play('remove');
  }
};

// Add listeners to initial payment inputs
document.querySelectorAll('.payment-amount').forEach(input => {
  input.addEventListener('input', updateSummary);
});

// ═══════════════════════════════════════════════════════════════
// ⌨️ KEYBOARD SHORTCUTS - Enhanced
// ═══════════════════════════════════════════════════════════════
document.addEventListener('keydown', (e) => {
  // Don't trigger if in input (except for specific shortcuts)
  const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  const checkoutModalOpen = document.getElementById('checkoutModal')?.classList.contains('show');

  // Ctrl/Cmd + Enter = Checkout (works anywhere)
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    if (checkoutModalOpen) {
      confirmCheckout();
    } else {
      checkout();
    }
    return;
  }

  // Ctrl + D = Apply quick discount (10%)
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'd') {
    e.preventDefault();
    if (checkoutModalOpen) {
      const discPct = document.getElementById('checkoutDiscPct');
      if (discPct) {
        discPct.value = 10;
        // نفس سلوك الإدخال اليدوي: نسبة تلغي القيمة الثابتة (كانا بيتجمعوا غلط)
        const discVal = document.getElementById('checkoutDiscVal');
        if (discVal) discVal.value = '';
        updateCheckoutTotals();
        showToast('تم تطبيق خصم 10%', 'success');
      }
    }
    return;
  }

  // Ctrl + Shift + D = Clear discount
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && shortcutKey(e) === 'd') {
    e.preventDefault();
    if (checkoutModalOpen) {
      document.getElementById('checkoutDiscPct').value = '';
      document.getElementById('checkoutDiscVal').value = '';
      updateCheckoutTotals();
      showToast('تم إلغاء الخصم', 'info');
    }
    return;
  }

  // Ctrl + Shift + P = إظهار/إخفاء الأرباح في نقطة البيع
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && shortcutKey(e) === 'p') {
    e.preventDefault();
    togglePosProfitVisibility();
    return;
  }

  // F6 = Toggle between Devices and Accessories
  if (e.key === 'F6') {
    e.preventDefault();
    const newStore = currentStore === 'devices' ? 'accessories' : 'devices';
    switchStore(newStore);
    showToast(`تم التبديل إلى ${newStore === 'devices' ? 'الأجهزة' : 'الإكسسوارات'}`, 'info');
    return;
  }

  // F7 = Print receipt
  if (e.key === 'F7') {
    e.preventDefault();
    printReceipt();
    return;
  }

  // F8 = Open cash drawer
  if (e.key === 'F8') {
    e.preventDefault();
    openCashDrawerModal();
    return;
  }

  // أرقام 1-5 = تبديل طريقة الدفع داخل مودال البيع
  // (بره خانات الإدخال مباشرة، أو Alt+رقم أثناء الكتابة عشان ميتعارضش مع كتابة الأرقام)
  if (checkoutModalOpen && /^[1-5]$/.test(e.key) && (e.altKey || !isInput)) {
    const btn = document.querySelectorAll('.unified-payment-methods .payment-method-btn')[Number(e.key) - 1];
    if (btn) {
      e.preventDefault();
      btn.click();
      return;
    }
  }

  // F2 = إتمام البيع — فوق حارس isInput عمدًا: الكاشير فوكسه دايم في خانة
  // البحث، وشرط !checkoutModalOpen يمنع إعادة الفتح من جوة المودال
  if (e.key === 'F2') {
    e.preventDefault();
    if (cart.length > 0 && !checkoutModalOpen) {
      openCheckoutModal();
      VisualFeedback.showShortcutFeedback('F2', 'إتمام البيع');
    }
    return;
  }

  // Ctrl + B — سياقي: جوة مودال الدفع = فوكس المبلغ المستلم، برة = مودال الباركود
  // (كان متربط مرتين: هنا + ليسنر مدمج في pos.html بيفتح الباركود دايمًا)
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'b') {
    e.preventDefault();
    if (checkoutModalOpen) {
      const cashInput = document.getElementById('checkoutCashReceived');
      if (cashInput) {
        cashInput.focus();
        cashInput.select();
      }
    } else if (typeof openBarcodePrintModal === 'function') {
      openBarcodePrintModal();
    }
    return;
  }

  if (isInput) return;

  // ═══════════════════════════════════════
  // 🆕 NEW UX SHORTCUTS
  // ═══════════════════════════════════════

  // Ctrl + Z = Undo last action
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'z') {
    e.preventDefault();
    UndoManager.undo();
    return;
  }

  // Ctrl + / = Show help/shortcuts
  if ((e.ctrlKey || e.metaKey) && e.key === '/') {
    e.preventDefault();
    HelpSystem.showModal();
    return;
  }

  // Ctrl + = or Ctrl + + = Increase font size
  if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
    e.preventDefault();
    FontSizeControl.increase();
    return;
  }

  // Ctrl + - = Decrease font size
  if ((e.ctrlKey || e.metaKey) && e.key === '-') {
    e.preventDefault();
    FontSizeControl.decrease();
    return;
  }

  // ═══════════════════════════════════════

  // F1 = Focus search
  if (e.key === 'F1' || ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'f')) {
    e.preventDefault();
    q?.focus();
    q?.select();
    VisualFeedback.showShortcutFeedback('F1', 'البحث');
  }

  // F3 = Clear cart (الـ Undo بيتسجل جوة clearCart نفسها بعد التأكيد)
  if (e.key === 'F3') {
    e.preventDefault();
    clearCart();
    VisualFeedback.showShortcutFeedback('F3', 'مسح السلة');
  }

  // F4 = Hold invoice
  if (e.key === 'F4') {
    e.preventDefault();
    holdInvoice();
  }

  // F5 = Load held invoices
  if (e.key === 'F5') {
    e.preventDefault();
    showHeldInvoices('mine');
  }

  // Escape = Clear search or close modal
  if (e.key === 'Escape') {
    // Close checkout modal if open
    if (checkoutModalOpen) {
      closeCheckoutModal();
      return;
    }
    // Close cart modal if open
    if (cartModal?.style.display === 'flex') {
      closeCartModal();
      return;
    }
    if (q) q.value = '';
    search();
  }

  // + = Quick add last item again
  if (e.key === '+' || e.key === '=') {
    if (cart.length > 0) {
      showToast('آخر عنصر: ' + cart[cart.length - 1].name, 'info');
    }
  }

  // F9 = Open shift close modal
  if (e.key === 'F9') {
    e.preventDefault();
    if (typeof openCloseShiftModal === 'function') openCloseShiftModal();
  }

  // Ctrl + H = Show held invoices
  if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 'h') {
    e.preventDefault();
    showHeldInvoices();
  }

  // Delete = Remove last item from cart
  if (e.key === 'Delete' && cart.length > 0) {
    e.preventDefault();
    const lastItem = cart[cart.length - 1];
    if (lastItem.type === 'accessory') {
      removeAccessoryFromCart(lastItem.id);
    } else {
      removeFromCart(lastItem.id);
    }
  }

  // Page Up/Down = Navigate through product cards
  if (e.key === 'PageDown' || e.key === 'PageUp') {
    const cardsContainer = document.getElementById('cards');
    if (cardsContainer) {
      const scrollAmount = e.key === 'PageDown' ? 300 : -300;
      cardsContainer.scrollBy({ top: scrollAmount, behavior: 'smooth' });
    }
  }
});

// (showKeyboardShortcutsHelp اتشالت — كانت نسخة تانية غير قابلة للوصول من
//  مساعدة الاختصارات وبقوايم قديمة؛ المصدر الوحيد دلوقتي HelpSystem.showModal)

// ═══════════════════════════════════════════════════════════════
// 💰 CASH DRAWER SYSTEM
// ═══════════════════════════════════════════════════════════════

// Cash drawer state
let currentCashData = null;

// ✅ v1.2.3: دالة للحصول على مفتاح وقت التقفيل الخاص بالمستخدم
function getLastClosingTimeKey() {
  const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const userId = currentUser?.id || 'unknown';
  return `pos_last_closing_time_user_${userId}`;
}

// 🔄 مزامنة وقت آخر تقفيل من قاعدة البيانات
// يتم استدعاؤها عند بدء التشغيل لضمان تطابق localStorage مع DB
// 🔄 Per-User: يجلب آخر تقفيل للمستخدم الحالي فقط
async function syncLastClosingTime() {
  try {
    // 🔄 Per-User: إضافة user_id للفلترة
    const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const userId = currentUser?.id;
    const closingTimeKey = getLastClosingTimeKey();

    let url = 'elos-db://shift-closings?limit=1';
    if (userId) {
      url += `&user_id=${userId}`;
    }

    const res = await fetch(url);
    if (res.ok) {
      const closings = await res.json();
      if (closings && closings.length > 0 && closings[0].closed_at) {
        let dbClosingTime = closings[0].closed_at;
        // ✅ PATCH 3: Use SessionCache
        const localClosingTime = SessionCache.get(closingTimeKey, false);

        // 🔧 تنظيف صيغة الوقت من DB (إزالة T و Z إن وجدوا)
        // DB format: 'YYYY-MM-DD HH:MM:SS' (local time)
        dbClosingTime = dbClosingTime.replace('T', ' ').replace('Z', '').slice(0, 19);

        // مقارنة التواريخ - نحول لـ timestamp للمقارنة الدقيقة
        const parseDateTime = (str) => {
          if (!str) return 0;
          // تحويل 'YYYY-MM-DD HH:MM:SS' لـ Date object
          const normalized = str.replace(' ', 'T');
          return new Date(normalized).getTime() || 0;
        };

        // القاعدة هي المرجع في الاتجاهين: وقت محلي **أحدث** من آخر تقفيلة حقيقية
        // (ساعة الجهاز سابقة بساعة، أو تقفيلة اتلغت) كان بيخفي حركات الدرج للأبد —
        // الشرط القديم «لو DB أحدث بس» ماكانش بيصلحه. SessionCache.set (مش
        // localStorage مباشرة) عشان النسخة اللي في الذاكرة تتحدث هي كمان.
        if (!localClosingTime || parseDateTime(dbClosingTime) !== parseDateTime(localClosingTime)) {
          SessionCache.set(closingTimeKey, dbClosingTime, false);
          Logger.log('[SYNC] ✅ Updated last closing time from DB:', dbClosingTime, userId ? `(user: ${userId})` : '');
        } else {
          Logger.log('[SYNC] localStorage is up-to-date:', localClosingTime);
        }
      } else {
        Logger.log('[SYNC] No closing records found in DB', userId ? `for user ${userId}` : '');
      }
    }
  } catch (e) {
    Logger.error('[SYNC] Failed to sync last closing time:', e);
  }
}

/**
 * التحقق من تاريخ آخر تقفيل ومسح الحركات القديمة
 * إذا كان آخر تقفيل من يوم سابق، يتم مسح الحركات المؤقتة لتجنب الحساب المزدوج
 */
function checkAndCleanOldShiftTransactions() {
  try {
    const closingTimeKey = getLastClosingTimeKey();
    const lastClosingTime = SessionCache.get(closingTimeKey, false);

    // تاريخ اليوم
    const today = new Date();
    const todayDateOnly = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    if (!lastClosingTime) {
      // ✅ FIX: حتى لو مفيش تقفيل سابق، لازم نحذر المستخدم
      return {
        shouldWarn: true,
        isUrgent: true,
        message: `⚠️ لم يتم تقفيل اليومية من قبل! يرجى تقفيل اليومية من درج الكاش.`
      };
    }

    // تحويل آخر تقفيل لـ Date object
    let closingDateStr = lastClosingTime;
    if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
      closingDateStr = closingDateStr.replace(' ', 'T');
    }
    const closingDate = new Date(closingDateStr);

    // مقارنة التواريخ (بدون الوقت)
    const closingDateOnly = new Date(closingDate.getFullYear(), closingDate.getMonth(), closingDate.getDate());

    // إذا كان آخر تقفيل من يوم سابق
    if (closingDateOnly < todayDateOnly) {
      const oldTransactions = getShiftTransactions();
      const daysDiff = Math.floor((todayDateOnly - closingDateOnly) / (1000 * 60 * 60 * 24));
      let dateText = 'أمس';
      if (daysDiff > 1) {
        dateText = `منذ ${daysDiff} أيام`;
      }

      // ✅ FIX: لا نمسح الحركات المؤقتة! نسيبها لحد ما المستخدم يقفل
      // الحركات دي (إيداعات/سحوبات) لازم تتسجل في التقفيل
      if (oldTransactions.length > 0) {
        Logger.log('[SHIFT-CLEAN] ⚠️ Found old shift transactions from previous day:', oldTransactions.length, '- NOT clearing them');

        return {
          shouldWarn: true,
          isUrgent: true,
          message: `⚠️ تنبيه: آخر تقفيل كان ${dateText}. يوجد ${oldTransactions.length} حركة (إيداعات/سحوبات) لم تُقفَل بعد. يرجى تقفيل اليومية حالاً من درج الكاش.`
        };
      } else {
        return {
          shouldWarn: true,
          isUrgent: true,
          message: `⚠️ تنبيه: آخر تقفيل كان ${dateText}. يرجى تقفيل اليومية من درج الكاش.`
        };
      }
    }

    return { shouldWarn: false, isUrgent: false, message: null };
  } catch (e) {
    Logger.error('[SHIFT-CLEAN] Error checking old transactions:', e);
    return { shouldWarn: false, isUrgent: false, message: null };
  }
}

// ✅ بانر تحذير عدم تقفيل اليومية
function showShiftWarningBanner(message, isUrgent) {
  const banner = document.getElementById('shiftWarningBanner');
  const text = document.getElementById('shiftWarningText');
  if (!banner || !text) return;

  text.textContent = message;

  // لون مختلف حسب الأهمية
  const inner = banner.querySelector('div');
  if (inner && !isUrgent) {
    inner.style.background = 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)';
    inner.style.boxShadow = '0 4px 20px rgba(245,158,11,0.4)';
  }

  banner.style.display = 'block';
}

// (attachVerificationButtonListener اتشالت — زر مودال المطابقة المنفصل مبقاش
//  موجود، والمطابقة بقت خطوة inline جوه قسم تقفيل الشفت)

// Open cash drawer modal
document.getElementById('btnOpenCashDrawer')?.addEventListener('click', openCashDrawerModal);

// 🔓 فتح الدرج المعدني الحقيقي — الزرار جوه مودال درج الكاش فبيرث صلاحياته.
// بيبعت أمر kick لطابعة الإيصالات عن طريق printBridge (متاح في Electron بس —
// في المتصفح/وضع الفحص بنطلّع رسالة بدل ما الزرار يموت بصمت).
async function kickPhysicalDrawer() {
  const btn = document.getElementById('btnKickPhysicalDrawer');
  // نقطة البيع بتشتغل جوه iframe في الشل — printBridge بيتعرّض على النافذة
  // الرئيسية بس، فلازم ندوّر في parent/top زي باقي مسارات الطباعة في الملف
  // (ده اللي كان مطلّع «متاح من التطبيق المكتبي بس» جوه البرنامج نفسه).
  let pb = null;
  for (const w of [window, window.parent, window.top]) {
    try {
      if (w && w.printBridge && typeof w.printBridge.openCashDrawer === 'function') { pb = w.printBridge; break; }
    } catch (e) {}
  }
  if (!pb) {
    showToast('فتح الدرج المعدني متاح من التطبيق المكتبي بس', 'warning');
    return;
  }
  if (btn) { btn.disabled = true; btn.style.opacity = '0.6'; }
  try {
    const res = await pb.openCashDrawer();
    if (res?.success) {
      // اسم الطابعة في الرسالة — لو الدرج مافتحش يبقى غالباً الأمر راح لطابعة غلط
      // (تتغير من الإعدادات ← الطابعة ← درج الكاش)
      showToast('اتبعت أمر فتح الدرج 🔓' + (res.printerName ? ' ← ' + res.printerName : ''), 'success');
    } else {
      showToast(res?.error || 'تعذّر فتح الدرج — اتأكد من طابعة الإيصالات', 'error');
    }
  } catch (e) {
    showToast('تعذّر فتح الدرج: ' + (e?.message || e), 'error');
  } finally {
    // مهلة قصيرة ضد التكرار العصبي — الدرج بياخد ثانية يفتح أصلاً
    setTimeout(() => { if (btn) { btn.disabled = false; btn.style.opacity = ''; } }, 1500);
  }
}
document.getElementById('btnKickPhysicalDrawer')?.addEventListener('click', kickPhysicalDrawer);

// 🔒 فحص صلاحية تعديل الأسعار أثناء البيع
function _canEditPrices() {
  const u = window.currentUser || (() => { try { return JSON.parse(localStorage.getItem('currentUser')); } catch(e) { return null; } })();
  if (!u || u.role === 'admin') return true;
  const caps = u.permissions && u.permissions.capabilities ? u.permissions.capabilities : {};
  // الافتراضي: مسموح (true) إلا لو اتغير صريح لـ false
  return caps.canEditPrices !== false;
}

// ✅ الحد الأقصى للتخفيض (0 = بدون حد)
function _getMaxDiscountPercent() {
  const u = window.currentUser || (() => { try { return JSON.parse(localStorage.getItem('currentUser')); } catch(e) { return null; } })();
  if (!u || u.role === 'admin') return 0; // admin = بلا حد
  const caps = u.permissions && u.permissions.capabilities ? u.permissions.capabilities : {};
  return Number(caps.maxDiscountPercent) || 0;
}

// ✅ التحقق من أن السعر الجديد ضمن الحد المسموح
// يرجع { allowed, minPrice, maxPercent }
function _checkPriceLimit(originalPrice, newPrice) {
  const maxPct = _getMaxDiscountPercent();
  if (maxPct <= 0 || !originalPrice || originalPrice <= 0) return { allowed: true };

  const minAllowed = Math.round(originalPrice * (1 - maxPct / 100));
  if (newPrice < minAllowed) {
    return { allowed: false, minPrice: minAllowed, maxPercent: maxPct };
  }
  return { allowed: true };
}

// 🔒 Admin Auth Override لدرج الكاش
let _adminDrawerOverride = false;

function _getCashDrawerBlocked() {
  const u = window.currentUser || (() => { try { return JSON.parse(localStorage.getItem('currentUser')); } catch(e) { return null; } })();
  if (!u || u.role === 'admin') return false;
  const caps = u.permissions && u.permissions.capabilities ? u.permissions.capabilities : {};
  return caps.canViewCashDrawer === false;
}

function showAdminAuthForDrawer() {
  const modal = document.getElementById('adminAuthModal');
  if (!modal) return;
  modal.style.display = 'flex';
  const errEl = document.getElementById('adminAuthError');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
  document.getElementById('adminAuthUsername').value = '';
  document.getElementById('adminAuthPassword').value = '';
  setTimeout(() => document.getElementById('adminAuthUsername')?.focus(), 100);
}

function closeAdminAuthModal() {
  const modal = document.getElementById('adminAuthModal');
  if (modal) modal.style.display = 'none';
}

async function verifyAdminAuth() {
  const username = document.getElementById('adminAuthUsername')?.value?.trim();
  const password = document.getElementById('adminAuthPassword')?.value;
  const errEl = document.getElementById('adminAuthError');
  const btn = document.getElementById('adminAuthSubmitBtn');

  if (!username || !password) {
    if (errEl) { errEl.textContent = 'أدخل اسم المستخدم وكلمة المرور'; errEl.style.display = 'block'; }
    return;
  }

  if (btn) { btn.disabled = true; btn.textContent = 'جاري التحقق...'; }

  try {
    const res = await fetch('elos-db://auth/verify-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();

    if (data.success && data.isAdmin) {
      closeAdminAuthModal();
      _adminDrawerOverride = true;
      openCashDrawerModal();
    } else {
      if (errEl) { errEl.textContent = data.error || 'بيانات غير صحيحة أو المستخدم ليس مديراً'; errEl.style.display = 'block'; }
    }
  } catch (e) {
    if (errEl) { errEl.textContent = 'خطأ في الاتصال'; errEl.style.display = 'block'; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'تأكيد'; }
  }
}

// Enter key في modal الأدمن
document.addEventListener('keydown', (e) => {
  const modal = document.getElementById('adminAuthModal');
  if (modal && modal.style.display === 'flex') {
    if (e.key === 'Enter') { e.preventDefault(); verifyAdminAuth(); }
    if (e.key === 'Escape') { e.preventDefault(); closeAdminAuthModal(); }
  }
});

async function openCashDrawerModal() {
  // 🔒 فحص صلاحية الوصول لدرج الكاش - مع إمكانية فتح بباسورد المدير
  if (_getCashDrawerBlocked() && !_adminDrawerOverride) {
    showAdminAuthForDrawer();
    return;
  }
  _adminDrawerOverride = false; // reset بعد الاستخدام

  console.log('[CASH-DRAWER] Opening cash drawer modal...');
  const modal = document.getElementById('cashDrawerModal');
  if (!modal) {
    console.error('[CASH-DRAWER] Modal not found');
    return;
  }

  // إغلاق أي مودالات مفتوحة أولاً
  ModalSystem.closeAll('cashDrawerModal');

  // ✅ v1.2.4: عرض اسم المستخدم الحالي في header الدرج
  const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const drawerUserEl = document.getElementById('drawerCurrentUser');
  if (drawerUserEl && currentUser?.username) {
    drawerUserEl.textContent = `(${currentUser.username})`;
    console.log('[CASH-DRAWER] 👤 Displaying user:', currentUser.username);
  }

  // ✅ v1.2.7: تعيين المحفظة الافتراضية دائماً على "كاش سائل" عند فتح الدرج
  currentWalletTxWallet = 'cash';

  // 🆕 Bug 2: كل فتح للدرج يبدأ بمطابقة جديدة — نصفّر حالة المطابقة عشان عدّ فعلي قديم
  // (من جلسة اتلغى تقفيلها) ميتبعتش كـ actual_cash في تقفيلة لاحقة.
  resetVerificationState();

  modal.style.display = 'flex';
  await loadCashDrawerData();
  console.log('[CASH-DRAWER] Data loaded, currentCashData exists:', !!currentCashData);

  // استعادة حالة طي قسم الحركات
  restoreTransactionsCollapseState();

  // قسم التقفيل يرجع مطوي كل مرة — الفتح قرار واعٍ من زر الهيدر
  document.getElementById('closeCashSection')?.classList.add('collapsed');

  // تجهيز خطوة المطابقة بالمتوقع المحدّث
  resetCashVerifyStep();
}

// إعادة تعيين حالة المطابقة
function resetVerificationState() {
  cashVerificationData = {
    verified: false,
    actualCash: 0,
    difference: 0
  };

  // Reset UI (خانات خطوة المطابقة الجديدة)
  if (typeof resetCashVerifyStep === 'function') resetCashVerifyStep();

  const finalDesc = document.getElementById('closingFinalDesc');
  if (finalDesc) {
    finalDesc.textContent = 'اطبع تقرير الشفت الحالي على الطابعة الحرارية';
  }

  const notesInput = document.getElementById('closeCashNotes');
  if (notesInput) {
    notesInput.value = '';
  }
}

// Load cash drawer data
async function loadCashDrawerData() {
  PerfMonitor.start('loadCashDrawerData');
  try {
    // ✅ v1.2.3: الحصول على معلومات المستخدم الحالي للفلترة
    const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const userId = currentUser?.id;

    // 🔄 مزامنة وقت آخر تقفيل من DB أولاً (للتأكد من التحديث)
    await syncLastClosingTime();

    // ✅ التحقق من تاريخ آخر تقفيل وتحذير المستخدم
    const checkResult = checkAndCleanOldShiftTransactions();
    if (checkResult.shouldWarn && checkResult.message) {
      Logger.warn('[SHIFT-CLEAN]', checkResult.message);
      // ✅ FIX: عرض بانر تحذيري ثابت (بدل toast صغير بيختفي)
      setTimeout(() => {
        showShiftWarningBanner(checkResult.message, checkResult.isUrgent);
      }, 500);
    }

    // 🔧 استخدام التاريخ المحلي بدل UTC
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // ✅ v1.2.4: Get last closing time FIRST to determine date range
    // 🔧 FIX: نجيب المبيعات من آخر تقفيل مش من بداية اليوم
    const closingTimeKey = getLastClosingTimeKey();
    const lastClosingTime = SessionCache.get(closingTimeKey, false) || null;

    // تحديد تاريخ البداية للجلب
    let fromDate = today;
    if (lastClosingTime) {
      // استخراج التاريخ من وقت آخر تقفيل
      let closingDateStr = lastClosingTime;
      if (closingDateStr.includes('T')) {
        fromDate = closingDateStr.split('T')[0];
      } else if (closingDateStr.includes(' ')) {
        fromDate = closingDateStr.split(' ')[0];
      } else {
        fromDate = closingDateStr.substring(0, 10);
      }
      Logger.log('[CASH-DRAWER] Fetching from last closing date:', fromDate);
    } else {
      // لو مفيش تقفيل سابق، نجيب من 30 يوم للخلف (أو من أول السنة)
      const thirtyDaysAgo = new Date(now);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      fromDate = `${thirtyDaysAgo.getFullYear()}-${String(thirtyDaysAgo.getMonth() + 1).padStart(2, '0')}-${String(thirtyDaysAgo.getDate()).padStart(2, '0')}`;
      Logger.log('[CASH-DRAWER] No previous closing, fetching from:', fromDate);
    }

    // ✅ PATCH 2: Batch fetches with Promise.all + per-shift cache
    // ✅ v1.2.4: Cache key يعتمد على user_id و lastClosingTime
    const cacheKey = userId
      ? `cash_drawer_${lastClosingTime || 'no_closing'}_user_${userId}`
      : `cash_drawer_${lastClosingTime || 'no_closing'}`;
    const cached = SmartCache.get(cacheKey);
    if (cached) {
      Logger.log('[CASH-DRAWER] Using cached data for shift starting:', lastClosingTime || 'no previous closing', 'user:', userId);
      // Use cached data but still update UI
      Object.assign(currentCashData || {}, cached);
      renderCashSalesList(cached.sales || []);
      PerfMonitor.end('loadCashDrawerData');
      return cached;
    }

    // ✅ v1.2.3: إضافة user_id للفلترة - كل مستخدم يرى مبيعاته فقط
    const userFilter = userId ? `&user_id=${userId}` : '';

    // ✅ v1.2.4: Batch both fetches - من تاريخ آخر تقفيل لليوم
    // ✅ FIX: include_returned=true لأن المرتجعات بتتحسب في cashTotal ثم بتتخصم من الـ API balance
    const [salesRes, accessoryRes] = await Promise.all([
      fetch(`elos-db://sales?from=${fromDate}&to=${today}${userFilter}&include_returned=true`),
      // ✅ FIX: include_returned=true عشان المرتجعات تتحسب في المبيعات ثم تتخصم من returnsTotalCash
      fetch(`elos-db://accessory-movements?type=sale&include_returned=true&from=${fromDate}&to=${today}${userFilter}`)
    ]);

    if (!salesRes.ok) throw new Error('فشل تحميل بيانات الأجهزة');
    const deviceSales = await salesRes.json();

    let accessorySales = [];
    if (accessoryRes.ok) {
      const accessoryData = await accessoryRes.json();
      accessorySales = Array.isArray(accessoryData) ? accessoryData : (accessoryData.movements || []);
      Logger.log('[CASH-DRAWER] Accessory sales loaded:', accessorySales.length);
    }

    // ✅ v1.2.4: lastClosingTime تم جلبه مسبقاً في بداية الدالة
    // Filter completed AND returned device sales after last closing
    // ✅ نحسب المرتجعة لأن المرتجعات تُخصم بشكل منفصل من المحفظة المختارة
    let completedDeviceSales = deviceSales.filter(s => s.status === 'completed' || s.status === 'returned');

    // Filter accessory sales after last closing
    let filteredAccessorySales = [...accessorySales];

    if (lastClosingTime) {
      // 🔧 Fix: معالجة صيغة التاريخ من DB (بدون T) لتكون local time
      let closingDateStr = lastClosingTime;
      if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
        // الوقت من DB هو local time، نحوله لصيغة يفهمها JS كـ local
        closingDateStr = closingDateStr.replace(' ', 'T');
      }
      const closingTimestamp = new Date(closingDateStr).getTime();
      Logger.log('[SHIFT] Last closing time:', lastClosingTime, '| Parsed:', closingDateStr, '| Timestamp:', closingTimestamp);

      completedDeviceSales = completedDeviceSales.filter(s => {
        let saleDateTime = s.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        const saleTimestamp = new Date(saleDateTime).getTime();
        return saleTimestamp > closingTimestamp;
      });

      filteredAccessorySales = filteredAccessorySales.filter(s => {
        let saleDateTime = s.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        const saleTimestamp = new Date(saleDateTime).getTime();
        return saleTimestamp > closingTimestamp;
      });

      Logger.log('[SHIFT] Filtered device sales:', completedDeviceSales.length);
      Logger.log('[SHIFT] Filtered accessory sales:', filteredAccessorySales.length);
    }

    // Calculate totals - use paid_now instead of sell_price
    // ✅ دعم الدفع المقسم (payment_methods)
    let cashTotal = 0;
    let cardTotal = 0;
    let transferTotal = 0;

    // دالة مساعدة لتوزيع المبلغ حسب طرق الدفع
    // ✅ CRITICAL FIX: نستخدم totalPaid (المبلغ الفعلي للعنصر) ونوزعه بنسب payment_methods
    // لأن payment_methods فيها المبلغ الكلي للفاتورة مش نصيب العنصر
    const distributePayment = (paymentMethodsJson, fallbackMethod, totalPaid) => {
      // إذا كان هناك payment_methods (دفع مقسم)
      if (paymentMethodsJson) {
        try {
          const methods = JSON.parse(paymentMethodsJson);
          if (Array.isArray(methods) && methods.length > 0) {
            // ✅ FIX: حساب المجموع الكلي لـ payment_methods
            const pmTotal = methods.reduce((sum, pm) => sum + Number(pm.amount || 0), 0);

            if (pmTotal > 0) {
              let distributedSoFar = 0;
              methods.forEach((pm, index) => {
                const pmOriginal = Number(pm.amount || 0);
                if (pmOriginal <= 0) return;

                // ✅ حساب نصيب هذه المحفظة من totalPaid (مبلغ العنصر الواحد)
                let amount;
                if (index === methods.length - 1) {
                  amount = elosRound((totalPaid - distributedSoFar));
                } else {
                  const ratio = pmOriginal / pmTotal;
                  amount = elosRound(totalPaid * ratio);
                }
                distributedSoFar += amount;

                const method = pm.method || 'cash';
                switch (method) {
                  case 'cash':
                    cashTotal += amount;
                    break;
                  case 'mobile_wallet':
                  case 'card':
                    cardTotal += amount;
                    break;
                  case 'bank':
                  case 'transfer':
                    transferTotal += amount;
                    break;
                  case 'trade_in':
                    // 🔄 تحصيل عيني (جهاز استبدال) — مش كاش في الدرج، ميدخلش التقفيل
                    break;
                  default:
                    cashTotal += amount;
                }
              });
              return; // تم التوزيع من payment_methods
            }
          }
        } catch (e) {
          Logger.warn('Failed to parse payment_methods:', e);
        }
      }

      // Fallback: استخدام payment_method الأساسي
      const method = fallbackMethod || 'cash';
      switch (method) {
        case 'cash':
          cashTotal += totalPaid;
          break;
        case 'mobile_wallet':
        case 'card':
          cardTotal += totalPaid;
          break;
        case 'bank':
        case 'transfer':
          transferTotal += totalPaid;
          break;
        default:
          cashTotal += totalPaid;
      }
    };

    // حساب مبيعات الأجهزة
    // ✅ FIX: البيع الآجل بدفعة مقدّمة — نحسب المقدّم (paid_now) فقط بدل ما نتجاهل البيعة بالكامل.
    // الدفعة المقدّمة محفوظة في sale.payment_methods بمحفظتها الحقيقية فـ distributePayment بيوزّعها صح.
    // (للآجل الكامل paid_now=0 → بيتجاهل تلقائياً) — متسق مع دالة التقفيل الأساسية.
    completedDeviceSales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit' || Number(sale.remaining || 0) > 0;
      const paidAmount = isDeferred
        ? Number(sale.paid_now || 0)  // للآجل: المقدّم فقط
        : Number(sale.paid_now != null ? sale.paid_now : (sale.sell_price || 0));
      if (paidAmount === 0) return;
      distributePayment(sale.payment_methods, sale.payment_method, paidAmount);
    });

    // حساب مبيعات الإكسسوارات (نفس منطق الآجل)
    filteredAccessorySales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit' || Number(sale.remaining || 0) > 0;
      const paidAmount = isDeferred
        ? Number(sale.paid_amount || 0)  // للآجل: المقدّم فقط
        : Number(sale.paid_amount != null ? sale.paid_amount : (sale.total_price || 0));
      if (paidAmount === 0) return;
      distributePayment(sale.payment_methods, sale.payment_method, paidAmount);
    });

    const total = cashTotal + cardTotal + transferTotal;

    // تحويل مبيعات الإكسسوارات لنفس شكل مبيعات الأجهزة للعرض
    const accessorySalesForDisplay = filteredAccessorySales.map(s => ({
      id: s.id,
      type: '🎧',
      model: s.accessory_name || 'إكسسوار',
      customer_name: s.client_name || '',
      created_at: s.created_at,
      sell_price: Math.abs(s.total_price || 0),
      // ✅ FIX: استخدام != null بدل || عشان 0 قيمة صالحة (آجل كامل)
      paid_now: Math.abs(s.paid_amount != null ? s.paid_amount : (s.total_price || 0)),
      payment_method: s.payment_method || 'cash',
      isAccessory: true
    }));

    // دمج المبيعات للعرض
    const allSales = [...completedDeviceSales, ...accessorySalesForDisplay];
    // ترتيب حسب الوقت
    allSales.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // ✅ FIX: عدم حساب المرتجعات في عدد المبيعات
    const totalSalesCount = completedDeviceSales.filter(s => s.status !== 'returned').length + filteredAccessorySales.filter(s => s.status !== 'returned').length;

    // 🆕 حساب الإيداعات والسحوبات لكل محفظة
    const shiftTx = getShiftTransactions();

    // إيداعات وسحوبات لكل محفظة
    const walletDeposits = { cash: 0, mobile_wallet: 0, bank: 0 };
    const walletWithdraws = { cash: 0, mobile_wallet: 0, bank: 0 };

    // للإحصائيات: إيداعات وسحوبات حقيقية (بدون التحويلات)
    let realDepositsTotal = 0;
    let realWithdrawsTotal = 0;

    shiftTx.forEach(tx => {
      const wallet = tx.wallet || 'cash'; // default to cash for backward compatibility
      const isTransfer = tx.category === 'تحويل' || tx.transfer_id;

      if (tx.type === 'wallet_transfer') {
        // 🔧 تحويل بين محافظ الدرج - نقل داخلي
        // ✅ FIX: التحويلات دايماً محسوبة في cash_ledger (API) — مش محتاجين نحسبها محلياً أبداً
        // (الـ confirmWalletTransfer بيسجل في DB أولاً، ولو فشل مش بيكمل)
        // التحويلات لا تؤثر على الإجمالي الكلي
      } else if (tx.type === 'client_payment') {
        // ✅ FIX: تحصيلات العملاء - لا تضاف لـ walletDeposits (عشان الـ API بيحسبها)
        // بس نضيفها للـ fallback في حالة فشل الـ API
        if (!isTransfer) {
          realDepositsTotal += Number(tx.amount || 0);
        }
      } else if (tx.type === 'deposit') {
        // ⚠️ نتجاهل الحركات المحفوظة في DB عشان منحسبهاش مرتين
        if (!tx.savedToDb) {
          walletDeposits[wallet] = (walletDeposits[wallet] || 0) + Number(tx.amount || 0);
        }
        // التحويلات مش بتتحسب في الإحصائيات لأنها مش بتزود الرصيد الكلي
        if (!isTransfer) {
          realDepositsTotal += Number(tx.amount || 0);
        }
      } else if (tx.type === 'withdraw') {
        // ⚠️ نتجاهل الحركات المحفوظة في DB عشان منحسبهاش مرتين
        if (!tx.savedToDb) {
          walletWithdraws[wallet] = (walletWithdraws[wallet] || 0) + Number(tx.amount || 0);
        }
        // التحويلات مش بتتحسب في الإحصائيات لأنها مش بتنقص الرصيد الكلي
        if (!isTransfer) {
          realWithdrawsTotal += Number(tx.amount || 0);
        }
      }
    });

    // ✅ FIX: الـ API هو المصدر الوحيد للأرصدة — الـ fallback بيستخدم المبيعات فقط (بدون localStorage)
    // ده بيمنع double-counting بين الـ API والـ localStorage
    let netCash = cashTotal;      // مبيعات كاش فقط (fallback)
    let netMobile = cardTotal;    // مبيعات محفظة فقط (fallback)
    let netBank = transferTotal;  // مبيعات بنك فقط (fallback)
    let grandTotal = netCash + netMobile + netBank;

    try {
      let walletUrl = 'elos-db://drawer-wallets-balance';
      const walletParams = [];
      if (lastClosingTime) {
        walletParams.push(`after=${encodeURIComponent(lastClosingTime)}`);
      }
      if (userId) {
        walletParams.push(`user_id=${userId}`);
      }
      if (walletParams.length > 0) {
        walletUrl += '?' + walletParams.join('&');
      }

      const walletRes = await fetch(walletUrl);
      if (walletRes.ok) {
        const walletData = await walletRes.json();
        if (walletData.wallets && Array.isArray(walletData.wallets)) {
          // استخدام الأرصدة الفعلية من الـ API
          netCash = walletData.cash || 0;
          netMobile = walletData.mobile_wallet || 0;
          netBank = walletData.bank || 0;
          grandTotal = netCash + netMobile + netBank;
          Logger.log('[CASH-DRAWER] ✅ Using actual wallet balances from API:', { netCash, netMobile, netBank, grandTotal });
        }
      }
    } catch (walletErr) {
      Logger.warn('[CASH-DRAWER] Failed to fetch wallet balances, using calculated values:', walletErr);
    }

    // Store current data (without profit)
    currentCashData = {
      sales: allSales,
      deviceSales: completedDeviceSales,
      accessorySales: filteredAccessorySales,
      cashTotal: netCash,
      mobileTotal: netMobile,
      bankTotal: netBank,
      expectedCash: netCash, // ✅ للتوافق مع مطابقة الدرج
      // Original sales totals (before deposits/withdraws)
      salesCashTotal: cashTotal,
      salesMobileTotal: cardTotal,
      salesBankTotal: transferTotal,
      // Deposits & Withdraws per wallet
      walletDeposits,
      walletWithdraws,
      total: grandTotal
    };

    // Update summary cards - new wallet design (with null checks)
    const salesCountEl = document.getElementById('drawerSalesCount');
    if (salesCountEl) salesCountEl.textContent = totalSalesCount;

    // Update wallet cards (with null checks)
    const cashTotalEl = document.getElementById('drawerCashTotal');
    const mobileTotalEl = document.getElementById('drawerMobileTotal');
    const bankTotalEl = document.getElementById('drawerBankTotal');
    const grandTotalEl = document.getElementById('drawerGrandTotal');

    if (cashTotalEl) cashTotalEl.textContent = fmt(netCash);
    if (mobileTotalEl) mobileTotalEl.textContent = fmt(netMobile);
    if (bankTotalEl) bankTotalEl.textContent = fmt(netBank);
    if (grandTotalEl) grandTotalEl.textContent = fmt(grandTotal);

    // Update in/out stats for each wallet
    const cashInEl = document.getElementById('drawerCashIn');
    const cashOutEl = document.getElementById('drawerCashOut');
    const mobileInEl = document.getElementById('drawerMobileIn');
    const mobileOutEl = document.getElementById('drawerMobileOut');
    const bankInEl = document.getElementById('drawerBankIn');
    const bankOutEl = document.getElementById('drawerBankOut');

    if (cashInEl) cashInEl.textContent = fmt(cashTotal + walletDeposits.cash);
    if (cashOutEl) cashOutEl.textContent = fmt(walletWithdraws.cash);
    if (mobileInEl) mobileInEl.textContent = fmt(cardTotal + walletDeposits.mobile_wallet);
    if (mobileOutEl) mobileOutEl.textContent = fmt(walletWithdraws.mobile_wallet);
    if (bankInEl) bankInEl.textContent = fmt(transferTotal + walletDeposits.bank);
    if (bankOutEl) bankOutEl.textContent = fmt(walletWithdraws.bank);

    // Update stats cards - نستخدم الإيداعات والسحوبات الحقيقية (بدون التحويلات)
    const depositsEl = document.getElementById('drawerDepositsTotal');
    const withdrawsEl = document.getElementById('drawerWithdrawsTotal');
    if (depositsEl) depositsEl.textContent = fmt(realDepositsTotal);
    if (withdrawsEl) withdrawsEl.textContent = fmt(realWithdrawsTotal);

    // Hide profit display
    const profitElement = document.getElementById('drawerProfit');
    if (profitElement) {
      profitElement.parentElement.style.display = 'none';
    }

    // Update preview in button - يعرض رصيد الكاش السائل فقط
    document.getElementById('todaySalesCount').textContent = totalSalesCount;
    document.getElementById('todayTotalPreview').textContent = fmt(netCash);

    // Render sales list
    renderCashSalesList(allSales);

    // ✅ PATCH 2: Cache result for today
    SmartCache.set(cacheKey, currentCashData, CACHE_DURATION);

    PerfMonitor.end('loadCashDrawerData');
    return currentCashData;

  } catch (error) {
    Logger.error('Error loading cash data:', error);
    showToast('خطأ في تحميل بيانات الكاش', 'error');
    PerfMonitor.end('loadCashDrawerData');
    return null;
  }
}

// Render sales list
function renderCashSalesList(sales) {
  PerfMonitor.start('renderCashSalesList');
  const salesList = document.getElementById('drawerSalesList');
  if (!salesList) {
    PerfMonitor.end('renderCashSalesList');
    return;
  }
  
  if (sales.length === 0) {
    salesList.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--muted);">لا توجد مبيعات اليوم بعد</div>';
    PerfMonitor.end('renderCashSalesList');
    return;
  }
  
  // ✅ PATCH 1: Use DocumentFragment + virtualization for long lists
  const fragment = document.createDocumentFragment();
  const shouldVirtualize = sales.length > VIRTUAL_LIST_THRESHOLD;
  const itemsToRender = shouldVirtualize ? sales.slice(0, VIRTUAL_LIST_WINDOW) : sales;
  
  // Pre-parse dates to avoid repeated parsing in loop
  const salesWithParsedDates = itemsToRender.map(sale => ({
    ...sale,
    parsedTime: sale.created_at ? new Date(sale.created_at).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : ''
  }));
  
  salesWithParsedDates.forEach(sale => {
    const methodIcons = {
      cash: '💵',
      card: '💳',
      transfer: '🏦',
      deferred: '⏳', DEFERRED: '⏳', credit: '⏳'
    };
    const methodNames = {
      cash: 'نقدي',
      card: 'بطاقة',
      transfer: 'تحويل',
      deferred: 'آجل', DEFERRED: 'آجل', credit: 'آجل'
    };
    const method = sale.payment_method || 'cash';
    const time = sale.parsedTime;
    
    const div = document.createElement('div');
    div.className = 'cash-sale-item';
    div.innerHTML = `
      <div class="cash-sale-info">
        <div class="cash-sale-model">${escapeHtml(sale.type || '')} ${escapeHtml(sale.model || 'جهاز')}</div>
        <div class="cash-sale-details">
          ${escapeHtml(sale.customer_name || sale.client_name || 'عميل')} • ${time}
          ${sale.storage ? ` • ${escapeHtml(sale.storage)}` : ''}
        </div>
      </div>
      <div class="cash-sale-amount">
        <div class="cash-sale-price">${fmt(sale.sell_price || sale.price || 0)}</div>
        <div class="cash-sale-method">${methodIcons[method] || '💵'} ${methodNames[method] || 'نقدي'}</div>
      </div>
    `;
    fragment.appendChild(div);
  });
  
  // Clear and append in one operation
  salesList.innerHTML = '';
  salesList.appendChild(fragment);
  
  // Show "load more" indicator if virtualized
  if (shouldVirtualize && sales.length > VIRTUAL_LIST_WINDOW) {
    const loadMoreDiv = document.createElement('div');
    loadMoreDiv.style.cssText = 'text-align: center; padding: 12px; color: var(--muted); font-size: 12px;';
    loadMoreDiv.textContent = `عرض ${VIRTUAL_LIST_WINDOW} من ${sales.length} عملية`;
    salesList.appendChild(loadMoreDiv);
  }
  
  PerfMonitor.end('renderCashSalesList');
}

// Close cash drawer modal
document.getElementById('closeCashDrawerModal')?.addEventListener('click', closeCashDrawerModal);
document.getElementById('closeCashDrawerBtn')?.addEventListener('click', closeCashDrawerModal);

function closeCashDrawerModal() {
  const modal = document.getElementById('cashDrawerModal');
  if (modal) modal.style.display = 'none';
}

// Update cash difference
document.getElementById('actualCashAmount')?.addEventListener('input', updateCashDifference);

function updateCashDifference() {
  if (!currentCashData) return;

  // استخدم expectedCash (الرصيد المتوقع الصحيح)
  const expectedCash = currentCashData.expectedCash || currentCashData.cashTotal || 0;
  const actualCash = Number(document.getElementById('actualCashAmount')?.value || 0);
  const difference = actualCash - expectedCash;
  
  const diffElement = document.getElementById('cashDifference');
  if (diffElement) {
    if (!document.getElementById('actualCashAmount')?.value) {
      diffElement.className = 'cash-difference';
      diffElement.innerHTML = `<span>أدخل المبلغ الفعلي</span>`;
    } else if (difference > 0) {
      diffElement.className = 'cash-difference positive';
      diffElement.innerHTML = `<span>+ ${fmt(difference)} زيادة</span>`;
    } else if (difference < 0) {
      diffElement.className = 'cash-difference negative';
      diffElement.innerHTML = `<span>- ${fmt(Math.abs(difference))} نقص</span>`;
    } else {
      diffElement.className = 'cash-difference zero';
      diffElement.innerHTML = `<span>✅ مطابق</span>`;
    }
  }
}

// Print cash report (الزر الداخلي في خطوة التأكيد)
document.getElementById('btnPrintCashReport')?.addEventListener('click', printCashReport);

// ═══════════════════════════════════════════════════════════════
// ⌨️ تمرير اختصارات الـ SPA شل من الصفحة للأب
// ───────────────────────────────────────────────────────────────
// نقطة البيع بتشتغل جوه iframe، واختصارات الشل (Ctrl+R للتحديث، Ctrl+K
// للبحث، Alt+أسهم للتنقل...) متسجلة على مستند app.html. أحداث الكيبورد
// جوه الـ iframe مابتطلعش للأب، فالاختصارات دي كانت بتشتغل بس لما الفوكس
// يكون على الشل. بعد ما بقى الفوكس دايمًا في خانة البحث (شغل الكيبورد
// أولًا) الاختصارات دي وقعت خالص — فبنوصّلها للأب بنفسنا.
//
// أمان اللوب: الأب بيوقف تمريره للـ iframe لما يكون الـ iframe هو
// activeElement (وده الحاصل هنا) — فمفيش ارتداد.
// ═══════════════════════════════════════════════════════════════
const SHELL_NAV_LETTERS = ['h', 'p', 'i', 's', 'b', 'c', 'r'];

function isShellOwnedShortcut(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  // المفتاح الفيزيائي — كان e.key فالتمرير للشل كان بيقع مع الكيبورد العربي
  const k = shortcutKey(e);

  // ⚠️ متبعتش: F5 (معلقة) و Ctrl+F (البحث) و Escape — دول بتوع نقطة البيع
  if (ctrl && !e.altKey && !e.shiftKey && (k === 'r' || k === 'k' || k === 'n')) return true;
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return true;
  if (e.altKey && !ctrl && SHELL_NAV_LETTERS.includes(k)) return true;
  if (e.altKey && k === '/') return true;
  return false;
}

document.addEventListener('keydown', (e) => {
  if (window.parent === window) return; // مش جوه iframe (وضع standalone)
  if (!isShellOwnedShortcut(e)) return;
  try {
    const parentDoc = window.parent.document;
    if (!parentDoc) return;
    e.preventDefault();
    parentDoc.dispatchEvent(new KeyboardEvent('keydown', {
      key: e.key, code: e.code, keyCode: e.keyCode, which: e.which,
      ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
      bubbles: true, cancelable: true
    }));
  } catch (_) { /* cross-origin — نسيبها للسلوك الافتراضي */ }
});

// ⌨️ Enter = تأكيد في مودالات الدرج (إيداع/سحب/مصروف/تحويل/سحب من الخزينة).
// الكاشير كان لازم يسيب الكيبورد ويدوس بالماوس بعد ما يكتب المبلغ.
// (المودالات دي بالاسم عمدًا — مودالات العرض زي سجل الحركات مش المفروض
//  Enter يعمل فيها حاجة، وزر التأكيد = أول .cash-tx-btn مش .cancel)
const CASH_TX_ENTER_MODALS = [
  'cashDepositModal', 'cashWithdrawModal', 'walletTransactionModal',
  'walletTransferModal', 'safeToDrawerModal', 'receiveClientModal'
];

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  // Enter جوه textarea = سطر جديد، مش تأكيد
  if (document.activeElement?.tagName === 'TEXTAREA') return;

  const modalId = CASH_TX_ENTER_MODALS.find(id =>
    document.getElementById(id)?.classList.contains('show')
  );
  if (!modalId) return;

  const confirmBtn = document.querySelector(`#${modalId} .cash-tx-footer .cash-tx-btn:not(.cancel)`);
  if (confirmBtn && !confirmBtn.disabled) {
    e.preventDefault();
    e.stopPropagation();
    confirmBtn.click();
  }
});

// طي/فتح قسم تقفيل الشفت (عملية آخر اليوم — مطوية افتراضيًا)
function toggleClosingSection(forceOpen) {
  const section = document.getElementById('closeCashSection');
  if (!section) return;
  if (forceOpen === true) section.classList.remove('collapsed');
  else section.classList.toggle('collapsed');

  // عند الفتح: حدّث «المتوقع» — ممكن تكون حصلت حركات بعد ما الدرج فتح
  if (!section.classList.contains('collapsed')) {
    const expectedEl = document.getElementById('verifyExpectedCash');
    if (expectedEl) expectedEl.textContent = fmt(getExpectedCashForVerify()) + ' ج.م';
    updateVerificationDifference();
  }
}
window.toggleClosingSection = toggleClosingSection;

// زر الهيدر: بيفتح قسم التقفيل ويمرّر إليه للمراجعة — التنفيذ من زر القسم نفسه.
// (كان بينفّذ التقفيل على طول من غير ما الكاشير يشوف ملخص المحافظ ولا يكتب ملاحظات)
document.getElementById('btnFinalClose')?.addEventListener('click', () => {
  const section = document.getElementById('closeCashSection');
  if (!section) return;
  toggleClosingSection(true);
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// التنفيذ الفعلي بعد المراجعة (executeShiftClose نفسها بتعرض مودال تأكيد)
document.getElementById('btnExecuteShiftClose')?.addEventListener('click', executeShiftClose);

/**
 * طباعة تقرير الكاش الحالي (بدون تقفيل)
 * متوافق مع الطابعة الحرارية
 */
function printCashReport() {
  if (!currentCashData) {
    showToast('لا توجد بيانات للطباعة', 'warning');
    return;
  }

  // استخدام نفس دالة طباعة تقرير الشفت (بدون بيانات المطابقة)
  printShiftReport(null, currentCashData);
}

// Confirm close cash and start new day
// Old close cash handler removed - new handler is in the cash drawer system section below

// Load today's cash data on startup
// 🔄 جزء الاستبدال من "المدفوع" مش كاش داخل الدرج (تحصيل عيني بجهاز الزبون).
// أي حساب بيقيس الفلوس المتوقعة لازم يخصمه — بالتناسب زي distributePayment
// بالظبط، لأن paid_now بتاع الصنف الواحد نصيب من إجمالي الفاتورة.
function cashPaidPortion(paidAmount, paymentMethodsRaw) {
  const paid = Number(paidAmount || 0);
  if (!paid) return 0;
  let pm = paymentMethodsRaw;
  if (typeof pm === 'string') {
    try { pm = JSON.parse(pm); } catch (_) { return paid; }
  }
  if (!Array.isArray(pm) || pm.length === 0) return paid;
  const pmTotal = pm.reduce((s, x) => s + Number(x.amount || 0), 0);
  if (pmTotal <= 0) return paid;
  const tradein = pm.filter(x => x && x.method === 'trade_in')
    .reduce((s, x) => s + Number(x.amount || 0), 0);
  if (tradein <= 0) return paid;
  return Math.max(0, elosRound(paid * (1 - tradein / pmTotal)));
}

async function loadTodayCashPreview() {
  // 🔒 لو مفيش صلاحية درج الكاش - إخفاء البيانات ومنع التحميل
  const _u = window.currentUser || (() => { try { return JSON.parse(localStorage.getItem('currentUser')); } catch(e) { return null; } })();
  if (_u && _u.role !== 'admin') {
    const _caps = _u.permissions && _u.permissions.capabilities ? _u.permissions.capabilities : {};
    if (_caps.canViewCashDrawer === false) {
      const countEl = document.getElementById('todaySalesCount');
      const totalEl = document.getElementById('todayTotalPreview');
      if (countEl) countEl.textContent = '--';
      if (totalEl) totalEl.textContent = '--';
      return;
    }
  }

  try {
    // 🔄 مزامنة وقت آخر تقفيل من DB أولاً
    await syncLastClosingTime();

    // 🔧 استخدام التاريخ المحلي بدل UTC
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    // 🔧 Fix: إضافة timestamp لمنع الـ caching وضمان تحديث البيانات فورياً
    const timestamp = Date.now();

    // ✅ v1.2.4: Get current user for per-user filtering
    const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const userId = currentUser?.id;
    const userFilter = userId ? `&user_id=${userId}` : '';
    // 🔍 DEBUG: Log user info
    console.log('[CASH-PREVIEW] 🔐 User:', userId, currentUser?.username, 'Filter:', userFilter);

    // ✅ v1.2.4: Get last closing time FIRST to determine date range
    const closingTimeKey = getLastClosingTimeKey();
    const lastClosingTime = SessionCache.get(closingTimeKey, false) || null;

    // تحديد تاريخ البداية للجلب
    let fromDate = today;
    if (lastClosingTime) {
      // استخراج التاريخ من وقت آخر تقفيل
      let closingDateStr = lastClosingTime;
      if (closingDateStr.includes('T')) {
        fromDate = closingDateStr.split('T')[0];
      } else if (closingDateStr.includes(' ')) {
        fromDate = closingDateStr.split(' ')[0];
      } else {
        fromDate = closingDateStr.substring(0, 10);
      }
    } else {
      // لو مفيش تقفيل سابق، نجيب من 30 يوم للخلف
      const thirtyDaysAgo = new Date(now);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      fromDate = `${thirtyDaysAgo.getFullYear()}-${String(thirtyDaysAgo.getMonth() + 1).padStart(2, '0')}-${String(thirtyDaysAgo.getDate()).padStart(2, '0')}`;
    }

    // ✅ v1.2.4: جلب مبيعات الأجهزة من آخر تقفيل لليوم (مع فلتر المستخدم)
    const salesRes = await fetch(`elos-db://sales?from=${fromDate}&to=${today}${userFilter}&_t=${timestamp}`, {
      cache: 'no-store'
    });

    // ✅ v1.2.4: جلب مبيعات الإكسسوارات من آخر تقفيل لليوم (مع فلتر المستخدم)
    const accRes = await fetch(`elos-db://accessory-movements?type=sale&from=${fromDate}&to=${today}${userFilter}&_t=${timestamp}`, {
      cache: 'no-store'
    });

    // ✅ FIX: جلب مبيعات قطع الغيار
    const rpRes = await fetch(`elos-db://repair-parts-pos-sales?from=${fromDate}&to=${today}&_t=${timestamp}`, {
      cache: 'no-store'
    });

    let deviceSales = [];
    let accessorySales = [];
    let repairPartsSales = [];

    if (salesRes.ok) {
      deviceSales = await salesRes.json();
    }

    if (accRes.ok) {
      const accData = await accRes.json();
      accessorySales = Array.isArray(accData) ? accData : (accData.movements || []);
    }

    if (rpRes.ok) {
      const rpData = await rpRes.json();
      repairPartsSales = Array.isArray(rpData) ? rpData : (rpData.sales || []);
    }

    // Filter completed AND returned device sales
    // ✅ نحسب المرتجعة لأن المرتجعات تُخصم بشكل منفصل
    let completedDeviceSales = deviceSales.filter(s => s.status === 'completed' || s.status === 'returned');
    let filteredAccessorySales = [...accessorySales];

    if (lastClosingTime) {
      // 🔧 Fix: معالجة صيغة التاريخ من DB (بدون T) لتكون local time
      let closingDateStr = lastClosingTime;
      if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
        closingDateStr = closingDateStr.replace(' ', 'T');
      }
      const closingTimestamp = new Date(closingDateStr).getTime();

      completedDeviceSales = completedDeviceSales.filter(s => {
        let saleDateTime = s.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        const saleTimestamp = new Date(saleDateTime).getTime();
        return saleTimestamp > closingTimestamp;
      });

      filteredAccessorySales = filteredAccessorySales.filter(s => {
        let saleDateTime = s.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        const saleTimestamp = new Date(saleDateTime).getTime();
        return saleTimestamp > closingTimestamp;
      });

      // ✅ FIX: فلترة مبيعات قطع الغيار بعد آخر تقفيل
      repairPartsSales = repairPartsSales.filter(s => {
        let saleDateTime = s.created_at;
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        return new Date(saleDateTime).getTime() > closingTimestamp;
      });
    }

    // حساب الإجمالي (أجهزة + إكسسوارات + قطع غيار)
    let total = 0;

    // ✅ FIX: للآجل نحسب المقدّم (paid_now/paid_amount) فقط، مش السعر الكامل (كان || بيقع على sell_price لما المدفوع=0)
    // 🔄 و cashPaidPortion بتخصم جزء الاستبدال (مش فلوس داخلة الدرج)
    completedDeviceSales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit' || Number(sale.remaining || 0) > 0;
      const paid = isDeferred
        ? Number(sale.paid_now || 0)
        : Number(sale.paid_now != null ? sale.paid_now : (sale.sell_price || 0));
      total += cashPaidPortion(paid, sale.payment_methods);
    });

    filteredAccessorySales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit' || Number(sale.remaining || 0) > 0;
      const paid = Math.abs(isDeferred
        ? Number(sale.paid_amount || 0)
        : Number(sale.paid_amount != null ? sale.paid_amount : (sale.total_price || 0)));
      total += cashPaidPortion(paid, sale.payment_methods);
    });

    // ✅ FIX: إضافة مبيعات قطع الغيار للإجمالي (نفس منطق الآجل)
    repairPartsSales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit' || Number(sale.remaining || 0) > 0;
      const paid = isDeferred
        ? Number(sale.paid_amount || 0)
        : Number(sale.paid_amount != null ? sale.paid_amount : (sale.total_price || 0));
      total += cashPaidPortion(paid, sale.payment_methods);
    });

    // 🆕 إضافة الإيداعات وخصم السحوبات من localStorage
    const shiftTx = getShiftTransactions();
    let depositsTotal = 0;
    let withdrawsTotal = 0;

    if (lastClosingTime) {
      // 🔧 Fix: معالجة صيغة التاريخ
      let closingDateStr = lastClosingTime;
      if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
        closingDateStr = closingDateStr.replace(' ', 'T');
      }
      const closingTimestamp = new Date(closingDateStr).getTime();
      shiftTx.forEach(tx => {
        let txDateTime = tx.created_at;
        if (txDateTime && !txDateTime.includes('T') && !txDateTime.includes('Z')) {
          txDateTime = txDateTime.replace(' ', 'T');
        }
        const txTime = new Date(txDateTime).getTime();
        if (txTime <= closingTimestamp) return;

        // لا نحسب التحويلات (لأنها نقل بين المحافظ - مجموعها صفر)
        if (tx.category === 'تحويل' || tx.transfer_id) return;

        if (tx.type === 'deposit' || tx.type === 'client_payment') {
          depositsTotal += Number(tx.amount || 0);
        } else if (tx.type === 'withdraw' || tx.type === 'supplier_payment') {
          withdrawsTotal += Number(tx.amount || 0);
        }
      });
    } else {
      shiftTx.forEach(tx => {
        if (tx.category === 'تحويل' || tx.transfer_id) return;

        if (tx.type === 'deposit' || tx.type === 'client_payment') {
          depositsTotal += Number(tx.amount || 0);
        } else if (tx.type === 'withdraw' || tx.type === 'supplier_payment') {
          withdrawsTotal += Number(tx.amount || 0);
        }
      });
    }

    let totalCount = completedDeviceSales.length + filteredAccessorySales.length + repairPartsSales.length;

    // ✅ جلب أرصدة المحافظ الفعلية من الـ API (بدلاً من الحساب اليدوي)
    // ✅ v1.2.5: Per-User Filter
    let grandTotal = total + depositsTotal - withdrawsTotal; // fallback
    try {
      let walletUrl = 'elos-db://drawer-wallets-balance';
      const walletParams = [];
      if (lastClosingTime) {
        walletParams.push(`after=${encodeURIComponent(lastClosingTime)}`);
      }
      if (userId) {
        walletParams.push(`user_id=${userId}`);
      }
      if (walletParams.length > 0) {
        walletUrl += '?' + walletParams.join('&');
      }
      const walletRes = await fetch(walletUrl);
      if (walletRes.ok) {
        const walletData = await walletRes.json();
        if (walletData.wallets && Array.isArray(walletData.wallets)) {
          // عرض رصيد الكاش السائل فقط في زر الدرج
          const cashWallet = walletData.wallets.find(w => w.type === 'cash');
          grandTotal = cashWallet ? Number(cashWallet.balance || 0) : walletData.wallets.reduce((sum, w) => sum + Number(w.balance || 0), 0);
          Logger.log('[CASH-PREVIEW] Using cash wallet balance for preview:', grandTotal);
        }
        // ✅ استخدام عدد الحركات الفعلي من الـ API
        if (walletData.transactions_count !== undefined) {
          totalCount = walletData.transactions_count;
        }
      }
    } catch (e) {
      Logger.warn('[CASH-PREVIEW] Failed to fetch wallet balances, using calculated total:', e);
    }

    // تحديث العناصر في الـ DOM
    const countEl = document.getElementById('todaySalesCount');
    const totalEl = document.getElementById('todayTotalPreview');

    if (countEl) countEl.textContent = totalCount;
    if (totalEl) totalEl.textContent = fmt(grandTotal);

    Logger.log(`[CASH-PREVIEW] ✅ Updated: ${totalCount} transactions, ${fmt(grandTotal)} EGP`);

    // 🔧 دمج الأجهزة والإكسسوارات لعرضها في آخر المبيعات
    const accessorySalesForPreview = filteredAccessorySales.map(s => ({
      ...s,
      model: s.accessory_name || 'إكسسوار',
      type: '🎧',
      paid_now: s.paid_amount || s.total_price || 0
    }));
    const allSalesForPreview = [...completedDeviceSales, ...accessorySalesForPreview];
    // ترتيب حسب التاريخ
    allSalesForPreview.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    // Update shift stats (recent sales preview removed)
    updateShiftStats(completedDeviceSales);
    updateSalesTarget(total);

  } catch (error) {
    Logger.error('Error loading cash preview:', error);
  }
}

// Update sales target progress
function updateSalesTarget(currentTotal) {
  // Get target from localStorage or use default
  const target = Number(localStorage.getItem('pos_sales_target') || 20000);
  
  const percentage = Math.min(100, (currentTotal / target) * 100);
  
  // Update display
  const currentSalesTotal = document.getElementById('currentSalesTotal');
  const salesTarget = document.getElementById('salesTarget');
  const targetProgressBar = document.getElementById('targetProgressBar');
  const targetPercentage = document.getElementById('targetPercentage');
  
  if (currentSalesTotal) currentSalesTotal.textContent = fmt(currentTotal);
  if (salesTarget) salesTarget.textContent = fmt(target);
  if (targetProgressBar) targetProgressBar.style.width = percentage + '%';
  if (targetPercentage) {
    targetPercentage.textContent = Math.round(percentage) + '%';
    
    // Change color based on progress
    if (percentage >= 100) {
      targetPercentage.style.color = 'var(--success)';
    } else if (percentage >= 70) {
      targetPercentage.style.color = 'var(--brand)';
    } else if (percentage >= 40) {
      targetPercentage.style.color = 'var(--warning)';
    } else {
      targetPercentage.style.color = 'var(--danger)';
    }
  }
}

// Update recent sales preview - REMOVED: replaced with button to open sales history modal

// ═══════════════════════════════════════════════════════════════
// 📋 SALES HISTORY MODAL - سجل الفواتير
// ═══════════════════════════════════════════════════════════════

let currentSaleDetails = null;
let salesHistoryData = [];

// ═══════════════════════════════════════════════════════════════
// 📋 SALES HISTORY MODAL - فواتير نقطة البيع (تصميم جديد)
// ═══════════════════════════════════════════════════════════════

// فتح modal سجل المبيعات
function openSalesHistoryModal() {
  // 🔒 فحص صلاحية الوصول لفواتير نقطة البيع
  const _u = window.currentUser || (() => { try { return JSON.parse(localStorage.getItem('currentUser')); } catch(e) { return null; } })();
  if (_u && _u.role !== 'admin') {
    const _caps = _u.permissions && _u.permissions.capabilities ? _u.permissions.capabilities : {};
    if (_caps.canViewPosInvoices === false) { return; }
  }

  console.log('[SALES-HISTORY] Attempting to open modal...');

  const modal = document.getElementById('salesHistoryModal');
  if (!modal) {
    console.error('[SALES-HISTORY] ❌ Modal element not found in DOM');
    showToast('خطأ: نافذة الفواتير غير متاحة', 'error');
    return;
  }

  console.log('[SALES-HISTORY] ✅ Modal found, opening...');

  // إغلاق أي مودالات مفتوحة أولاً
  try {
    ModalSystem.closeAll('salesHistoryModal');
  } catch (e) {
    console.warn('[SALES-HISTORY] ModalSystem.closeAll error:', e);
  }

  // تحديد تاريخ اليوم كافتراضي (✅ استخدام التوقيت المحلي بدلاً من UTC)
  const _now = new Date();
  const today = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
  const dateInput = document.getElementById('salesHistoryDate');
  if (dateInput) {
    dateInput.value = today;
    console.log('[SALES-HISTORY] ✅ Date input set to:', today);
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Date input not found');
  }

  // عرض المودال - نفس طريقة درج الكاش تماماً
  modal.classList.add('show');
  console.log('[SALES-HISTORY] ✅ Modal opened with show class');
  
  // تحميل البيانات
  setTimeout(() => {
    loadSalesHistory('today');
  }, 100);
}

// إغلاق modal سجل المبيعات
function closeSalesHistoryModal() {
  const modal = document.getElementById('salesHistoryModal');
  if (modal) {
    modal.classList.remove('show');
    console.log('[SALES-HISTORY] ✅ Modal closed');
  }
}

// تحميل سجل المبيعات - فواتير كاملة
async function loadSalesHistory(period = null) {
  const listContainer = document.getElementById('salesHistoryList');
  const countEl = document.getElementById('salesHistoryCount');
  const totalEl = document.getElementById('salesHistoryTotal');

  // تحديد التاريخ (✅ استخدام التوقيت المحلي بدلاً من UTC)
  let fromDate, toDate;
  const today = new Date();
  const _localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

  if (period === 'today') {
    fromDate = toDate = _localDate(today);
    document.getElementById('salesHistoryDate').value = fromDate;
  } else if (period === 'yesterday') {
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    fromDate = toDate = _localDate(yesterday);
    document.getElementById('salesHistoryDate').value = fromDate;
  } else if (period === 'week') {
    const weekAgo = new Date(today);
    weekAgo.setDate(weekAgo.getDate() - 7);
    fromDate = _localDate(weekAgo);
    toDate = _localDate(today);
  } else {
    fromDate = toDate = document.getElementById('salesHistoryDate').value;
  }

  if (!fromDate) {
    showToast('اختر تاريخ أولاً', 'warning');
    return;
  }

  listContainer.innerHTML = '<div style="text-align:center;padding:40px;color:#94a3b8;"><span style="font-size:32px;">⏳</span><p>جاري التحميل...</p></div>';

  PerfMonitor.start('loadSalesHistory');
  try {
    // ✅ PATCH 2: Batch fetches with Promise.all (+ repair parts)
    const [salesRes, accRes, repairPartsRes] = await Promise.all([
      fetch(`elos-db://sales?from=${fromDate}&to=${toDate}&include_returned=true`),
      fetch(`elos-db://accessory-movements?type=sales_and_returns&from=${fromDate}&to=${toDate}`),
      fetch(`elos-db://repair-parts-pos-sales?from=${fromDate}&to=${toDate}`)
    ]);

    let deviceSales = [];
    if (salesRes.ok) {
      deviceSales = await salesRes.json();
      // ✅ إظهار المبيعات المكتملة والمرتجعة (استبعاد الملغية فقط)
      deviceSales = deviceSales.filter(s => s.status === 'completed' || s.status === 'returned');
    }

    let accessorySales = [];
    if (accRes.ok) {
      const accData = await accRes.json();
      accessorySales = Array.isArray(accData) ? accData : (accData.movements || []);
      // استبعاد أي مرتجعات أو عمليات غير بيع
      accessorySales = accessorySales.filter(s =>
        s.type === 'sale' &&
        !s.notes?.includes('مرتجع') &&
        !s.reference_type?.includes('return')
      );
    }

    // ✅ مبيعات قطع الغيار
    let repairPartsSales = [];
    if (repairPartsRes.ok) {
      const rpData = await repairPartsRes.json();
      repairPartsSales = Array.isArray(rpData) ? rpData : (rpData.sales || []);
    }

    // تجميع المبيعات حسب invoice_number أو إنشاء فاتورة لكل عملية
    const invoicesMap = new Map();

    // إضافة مبيعات الأجهزة
    deviceSales.forEach(sale => {
      const invNum = sale.invoice_number || `DEV-${sale.id}`;
      if (!invoicesMap.has(invNum)) {
        // ✅ Parse payment_methods for split payment display
        let parsedPaymentMethods = null;
        if (sale.payment_methods) {
          try {
            parsedPaymentMethods = typeof sale.payment_methods === 'string'
              ? JSON.parse(sale.payment_methods)
              : sale.payment_methods;
          } catch(e) { /* ignore */ }
        }
        invoicesMap.set(invNum, {
          invoice_number: invNum,
          customer_name: sale.customer_name || sale.client_name || 'عميل نقدي',
          customer_phone: sale.customer_phone || sale.client_phone || '',
          seller_name: sale.seller_name || sale.username || '',
          invoice_note: sale.invoice_note || '',
          payment_method: sale.payment_method || 'cash',
          payment_methods: parsedPaymentMethods,
          created_at: sale.created_at,
          // 💳 عشان إعادة الطباعة تجيب رصيد العميل الحالي
          client_id: sale.client_id || null,
          items: [],
          total_amount: 0,
          total_paid: 0,
          total_discount: 0,
          total_extra_fees: 0,
          total_vat: 0,
          status: sale.status || 'completed' // ✅ حالة الفاتورة
        });
      }
      const inv = invoicesMap.get(invNum);
      if (!inv.client_id && sale.client_id) inv.client_id = sale.client_id;
      const saleDiscount = Number(sale.discount || 0);
      const saleExtraFees = Number(sale.extra_fees || 0);
      inv.items.push({
        item_type: 'device',
        type: sale.type,
        model: sale.model,
        storage: sale.storage,
        color: sale.color,
        imei1: sale.imei1,
        sku_key: sale.sku_key,
        sell_price: sale.sell_price,
        // 🐛 إعادة الطباعة كانت بتقرا price/unit_price بس → سعر الجهاز كان بيطلع 0.00
        price: Number(sale.sell_price || 0),
        vat_amount: Number(sale.vat_amount || 0),
        discount: saleDiscount,
        extra_fees: saleExtraFees,
        quantity: 1,
        status: sale.status // ✅ حالة العنصر
      });
      inv.total_amount += Number(sale.sell_price || 0);
      inv.total_paid += Number(sale.paid_now || sale.sell_price || 0);
      inv.total_discount += saleDiscount;
      inv.total_extra_fees += saleExtraFees;
      inv.total_vat += Number(sale.vat_amount || 0);   // 🧾 داخلة في الإجمالي — للعرض
      // ✅ تحديث حالة الفاتورة إذا أي عنصر مرتجع
      if (sale.status === 'returned') {
        inv.status = inv.items.every(i => i.status === 'returned') ? 'returned' : 'partially_returned';
      }
    });

    // إضافة مبيعات الإكسسوارات
    accessorySales.forEach(sale => {
      const invNum = sale.invoice_number || `ACC-${sale.id}`;
      if (!invoicesMap.has(invNum)) {
        let parsedPaymentMethods = null;
        if (sale.payment_methods) {
          try {
            parsedPaymentMethods = typeof sale.payment_methods === 'string'
              ? JSON.parse(sale.payment_methods)
              : sale.payment_methods;
          } catch(e) { /* ignore */ }
        }
        invoicesMap.set(invNum, {
          invoice_number: invNum,
          customer_name: sale.client_name || 'عميل نقدي',
          customer_phone: sale.client_phone || '',
          seller_name: sale.seller_name || sale.username || '',
          invoice_note: sale.invoice_note || '',
          payment_method: sale.payment_method || 'cash',
          payment_methods: parsedPaymentMethods,
          created_at: sale.created_at,
          items: [],
          total_amount: 0,
          total_paid: 0,
          total_discount: 0,
          total_extra_fees: 0,
          total_vat: 0
        });
      }
      const inv = invoicesMap.get(invNum);
      const saleDiscount = Number(sale.discount || 0);
      const saleExtraFees = Number(sale.extra_fees || 0);
      const accQty = Math.abs(sale.quantity || 1);
      // ✅ FIX: استخدام السعر الأصلي (unit_price * الكمية) بدلاً من total_price المخصوم
      const accOriginalTotal = Number(sale.unit_price || 0) * accQty;
      inv.items.push({
        item_type: 'accessory',
        name: sale.accessory_name || 'إكسسوار',
        sell_price: accOriginalTotal,
        unit_price: Number(sale.unit_price || 0),
        discount: saleDiscount,
        extra_fees: saleExtraFees,
        quantity: accQty
      });
      inv.total_amount += accOriginalTotal;
      inv.total_paid += Math.abs(Number(sale.paid_amount || sale.total_price || 0));
      inv.total_discount += saleDiscount;
      inv.total_extra_fees += saleExtraFees;
      inv.total_vat += Number(sale.vat_amount || 0);   // 🧾 داخلة في الإجمالي — للعرض
    });

    // ✅ إضافة مبيعات قطع الغيار
    repairPartsSales.forEach(sale => {
      const invNum = sale.invoice_number || `RP-${sale.id}`;
      if (!invoicesMap.has(invNum)) {
        let parsedPaymentMethods = null;
        if (sale.payment_methods) {
          try {
            parsedPaymentMethods = typeof sale.payment_methods === 'string'
              ? JSON.parse(sale.payment_methods)
              : sale.payment_methods;
          } catch(e) { /* ignore */ }
        }
        invoicesMap.set(invNum, {
          invoice_number: invNum,
          customer_name: sale.client_name || 'عميل نقدي',
          customer_phone: sale.client_phone || '',
          seller_name: sale.seller_name || sale.username || '',
          invoice_note: sale.invoice_note || '',
          payment_method: sale.payment_method || 'cash',
          payment_methods: parsedPaymentMethods,
          created_at: sale.created_at,
          items: [],
          total_amount: 0,
          total_paid: 0,
          total_discount: 0,
          total_extra_fees: 0,
          total_vat: 0,
          status: sale.status || 'completed'
        });
      }
      const inv = invoicesMap.get(invNum);
      const saleDiscount = Number(sale.discount || 0);
      const saleExtraFees = Number(sale.extra_fees || 0);
      const rpQty = Math.abs(sale.quantity || 1);
      // ✅ FIX: استخدام السعر الأصلي (unit_price * الكمية) بدلاً من total_price المخصوم
      const rpOriginalTotal = Number(sale.unit_price || 0) * rpQty;
      inv.items.push({
        item_type: 'repair_part',
        name: sale.part_name || sale.name || 'قطعة غيار',
        category: sale.part_category || sale.category || '',
        sku: sale.part_sku || sale.sku || '',
        sell_price: rpOriginalTotal,
        unit_price: Number(sale.unit_price || 0),
        discount: saleDiscount,
        extra_fees: saleExtraFees,
        quantity: rpQty,
        status: sale.status || 'completed'
      });
      inv.total_amount += rpOriginalTotal;
      inv.total_paid += Math.abs(Number(sale.paid_amount || sale.total_price || 0));
      inv.total_discount += saleDiscount;
      inv.total_extra_fees += saleExtraFees;
      inv.total_vat += Number(sale.vat_amount || 0);   // 🧾 داخلة في الإجمالي — للعرض
      // ✅ تحديث حالة الفاتورة إذا أي عنصر مرتجع
      if (sale.status === 'returned') {
        inv.status = inv.items.every(i => i.status === 'returned') ? 'returned' : 'partially_returned';
      }
    });

    // تحويل لمصفوفة وترتيب
    const invoices = Array.from(invoicesMap.values());
    invoices.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    salesHistoryData = invoices;

    // حساب الإجمالي (بدون المرتجعات)
    const total = invoices.reduce((sum, inv) => {
      if (inv.status === 'returned') return sum; // ✅ استبعاد المرتجعات من الإجمالي
      return sum + Number(inv.total_paid || 0);
    }, 0);

    countEl.textContent = invoices.length + ' فاتورة';
    totalEl.textContent = fmt(total);

    if (invoices.length === 0) {
      listContainer.innerHTML = '<div style="text-align:center;padding:40px;color:var(--ds-text-muted, #94a3b8);"><span style="font-size:48px;">📭</span><p>لا توجد فواتير في هذا التاريخ</p></div>';
      return;
    }

    // الألوان بقت كلاسات CSS بالتوكنز (.sh-invoice-card وأخواتها) —
    // الحساب في JS كان بيثبّت ألوان الثيم وقت الرندر

    // عرض الفواتير
    listContainer.innerHTML = invoices.map((invoice, index) => {
      const itemsCount = (invoice.items || []).length;
      const devicesCount = (invoice.items || []).filter(i => i.item_type === 'device').length;
      const accessoriesCount = (invoice.items || []).filter(i => i.item_type === 'accessory').reduce((sum, i) => sum + (i.quantity || 1), 0);
      const repairPartsCount = (invoice.items || []).filter(i => i.item_type === 'repair_part').reduce((sum, i) => sum + (i.quantity || 1), 0);

      // تنسيق التاريخ والوقت
      let invoiceDateTime = invoice.created_at;
      if (invoiceDateTime && !invoiceDateTime.includes('T')) {
        invoiceDateTime = invoiceDateTime.replace(' ', 'T');
      }
      const dateObj = new Date(invoiceDateTime);
      const dateStr = dateObj.toLocaleDateString('ar-EG-u-nu-latn');
      const timeStr = dateObj.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

      // أيقونة طريقة الدفع (+ علامة الاستبدال لو جزء من التحصيل جهاز زبون)
      const methodIcons = { cash: '💵', mobile_wallet: '📱', bank: '🏦', mixed: '💰', deferred: '⏳', DEFERRED: '⏳', credit: '⏳' };
      const hasTradein = Array.isArray(invoice.payment_methods) && invoice.payment_methods.some(pm => pm && pm.method === 'trade_in');
      const methodIcon = (methodIcons[invoice.payment_method] || '💵') + (hasTradein ? ' 🔄' : '');

      // ملخص الأصناف
      let itemsSummary = '';
      if (devicesCount > 0) itemsSummary += `📱 ${devicesCount} جهاز`;
      if (accessoriesCount > 0) itemsSummary += (itemsSummary ? ' • ' : '') + `🎧 ${accessoriesCount} إكسسوار`;
      if (repairPartsCount > 0) itemsSummary += (itemsSummary ? ' • ' : '') + `🔧 ${repairPartsCount} قطعة غيار`;

      // عرض أول صنفين
      const firstItems = (invoice.items || []).slice(0, 2).map(item => {
        if (item.item_type === 'device') {
          return `${item.type || ''} ${item.model || 'جهاز'}`.trim();
        } else if (item.item_type === 'repair_part') {
          return item.name || 'قطعة غيار';
        } else {
          return item.name || 'إكسسوار';
        }
      }).join('، ');

      const moreItems = itemsCount > 2 ? ` +${itemsCount - 2} أخرى` : '';

      // ✅ علامة المرتجع
      const isReturned = invoice.status === 'returned';
      const isPartiallyReturned = invoice.status === 'partially_returned';
      const returnBadge = isReturned
        ? '<span style="display:inline-block;background:#fef3c7;color:#d97706;font-size:10px;font-weight:700;padding:2px 8px;border-radius:6px;margin-right:6px;">🔄 مرتجع</span>'
        : isPartiallyReturned
        ? '<span style="display:inline-block;background:#fef3c7;color:#d97706;font-size:10px;font-weight:700;padding:2px 8px;border-radius:6px;margin-right:6px;">🔄 مرتجع جزئي</span>'
        : '';
      return `
        <div class="sh-invoice-card${isReturned ? ' returned' : ''}" onclick="showInvoiceDetails(${index})">

          <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px;">
            <div>
              <div class="sh-text-main" style="font-weight:700;font-size:16px;margin-bottom:4px;">
                🧾 فاتورة ${invoice.invoice_number} ${returnBadge}
              </div>
              <div class="sh-text-sub" style="font-size:13px;">👤 ${escapeHtml(invoice.customer_name || 'عميل نقدي')}</div>
              ${invoice.seller_name ? `<div class="sh-text-sub" style="font-size:12px;">🧑‍💼 ${escapeHtml(invoice.seller_name)}</div>` : ''}
            </div>
            <div style="text-align:left;">
              <div style="font-weight:800;color:${isReturned ? '#d97706' : 'var(--success)'};font-size:18px;">${isReturned ? '<s>' : ''}${fmt(invoice.total_paid || 0)} ج.م${isReturned ? '</s>' : ''}</div>
              <div class="sh-text-sub" style="font-size:11px;">${methodIcon} ${timeStr}</div>
              ${Number(invoice.total_vat || 0) > 0 ? `<div class="sh-text-sub" style="font-size:11px;">🧾 منها ضريبة ${fmt(invoice.total_vat)} ج.م</div>` : ''}
            </div>
          </div>

          <div class="sh-items-box">
            <div class="sh-text-sub" style="font-size:12px;margin-bottom:4px;">${itemsSummary}</div>
            <div class="sh-text-main" style="font-size:13px;font-weight:500;">${firstItems}${moreItems}</div>
          </div>

          <div class="sh-card-footer">
            <div class="sh-text-sub" style="font-size:12px;">
              📅 ${dateStr} | ${itemsCount} صنف
            </div>
            <div style="display:flex;gap:8px;">
              <button class="sh-btn sh-btn--details" onclick="event.stopPropagation();showInvoiceDetails(${index})">
                📋 تفاصيل
              </button>
              <button class="sh-btn sh-btn--print" onclick="event.stopPropagation();reprintInvoiceByIndex(${index})">
                🖨️ طباعة
              </button>
              ${(isReturned || isPartiallyReturned) ? `
              <button class="sh-btn sh-btn--return" onclick="event.stopPropagation();reprintReturnByIndex(${index})" title="طباعة/إرسال فاتورة المرتجع">
                🔄 المرتجع
              </button>` : ''}
              <button class="sh-btn sh-btn--whatsapp" onclick="event.stopPropagation();sendInvoiceWhatsAppFromHistory(${index})">
                📱 واتساب
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    PerfMonitor.end('loadSalesHistory');
  } catch (error) {
    Logger.error('Error loading sales history:', error);
    listContainer.innerHTML = '<div style="text-align:center;padding:40px;color:#ef4444;"><span style="font-size:48px;">❌</span><p>خطأ في تحميل البيانات</p></div>';
    PerfMonitor.end('loadSalesHistory');
  }
}

// عرض تفاصيل الفاتورة الكاملة - ✅ تعريف global فوري
// ═══════════════════════════════════════════════════════════════
// 🧑‍💼 تغيير «البائع» على فاتورة اتعملت (المدير بس) — POST invoice-seller
//   التارجت محسوب من الصفوف فبيتنقل لوحده، والعمولة بتتعكس من القديم
//   وتتسجل للجديد على السيرفر.
// ═══════════════════════════════════════════════════════════════
function posCanChangeSeller(invoice) {
  if (!invoice || !invoice.invoice_number) return false;
  let u = window.currentUser;
  if (!u) { try { u = JSON.parse(localStorage.getItem('currentUser') || '{}'); } catch (_) { u = {}; } }
  return u && (u.role === 'admin' || u.role === 'manager');
}

window.changeInvoiceSeller = async function(index) {
  const invoice = salesHistoryData[index];
  if (!posCanChangeSeller(invoice)) return;
  let rows = [];
  try {
    const res = await fetch('elos-db://employees-basic');
    const list = res.ok ? await res.json() : [];
    rows = Array.isArray(list) ? list : (list.employees || list.data || []);
  } catch (_) {}
  if (!rows.length) { showToast('مفيش موظفين نشطين — ضيفهم من صفحة الموظفين', 'warning'); return; }

  document.getElementById('posSellerEditModal')?.remove();
  const modal = document.createElement('div');
  modal.id = 'posSellerEditModal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:100000;display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = `
    <div style="background:var(--bg-secondary, var(--card));border-radius:14px;padding:20px;width:92%;max-width:380px;border:1px solid var(--border);">
      <h3 style="margin:0 0 6px;font-size:16px;">🧑‍💼 تغيير البائع</h3>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px;">فاتورة ${escapeHtml(invoice.invoice_number)} — التارجت والعمولة هيتنقلوا للبائع الجديد.</div>
      <select id="posSellerEditSelect" style="width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);font-size:14px;">
        <option value="">— اختار البائع —</option>
        ${rows.map(e => `<option value="${Number(e.id)}">${escapeHtml(e.name || '')}</option>`).join('')}
      </select>
      <div style="display:flex;gap:8px;margin-top:14px;">
        <button type="button" id="posSellerEditSave" class="btn btn-primary" style="flex:1;">حفظ</button>
        <button type="button" class="btn btn-secondary" onclick="document.getElementById('posSellerEditModal').remove()">رجوع</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  document.getElementById('posSellerEditSave').onclick = async () => {
    const sel = document.getElementById('posSellerEditSelect');
    if (!sel.value) { showToast('اختار البائع', 'error'); return; }
    try {
      const res = await fetch('elos-db://invoice-seller', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ invoice_number: invoice.invoice_number, seller_employee_id: Number(sel.value) })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'فشل تغيير البائع');
      invoice.seller_name = data.seller_name;
      (invoice.items || []).forEach(it => { it.seller_name = data.seller_name; });
      modal.remove();
      showToast(`✅ البائع بقى ${data.seller_name}`, 'success');
      window.showInvoiceDetails(index);
    } catch (e) {
      showToast(e.message || 'فشل تغيير البائع', 'error');
    }
  };
};

window.showInvoiceDetails = function(index) {
  console.log('[INVOICE-DETAILS] Opening details for index:', index);
  const invoice = salesHistoryData[index];
  if (!invoice) {
    console.error('[INVOICE-DETAILS] Invoice not found at index:', index);
    return;
  }
  console.log('[INVOICE-DETAILS] Invoice found:', invoice.invoice_number);

  currentSaleDetails = invoice;

  const modal = document.getElementById('saleDetailsModal');
  const numberEl = document.getElementById('saleDetailsNumber');
  const contentEl = document.getElementById('saleDetailsContent');

  console.log('[INVOICE-DETAILS] Modal element:', modal ? 'found' : 'NOT FOUND');
  if (!modal) {
    showToast('خطأ: مودال التفاصيل غير موجود', 'error');
    return;
  }

  // رقم الفاتورة
  numberEl.textContent = invoice.invoice_number;

  // تنسيق التاريخ والوقت
  let invoiceDateTime = invoice.created_at;
  if (invoiceDateTime && !invoiceDateTime.includes('T')) {
    invoiceDateTime = invoiceDateTime.replace(' ', 'T');
  }
  const dateObj = new Date(invoiceDateTime);
  const dateStr = dateObj.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = dateObj.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  // طريقة الدفع
  const methodNames = { cash: 'كاش سائل', mobile_wallet: 'محفظة إلكترونية', bank: 'حساب بنكي', mixed: 'متعدد', deferred: 'آجل', DEFERRED: 'آجل', credit: 'آجل' };
  const methodIcons = { cash: '💵', mobile_wallet: '📱', bank: '🏦', mixed: '💰', deferred: '⏳', DEFERRED: '⏳', credit: '⏳' };
  const paymentMethod = invoice.payment_method || 'cash';
  const splitMethods = invoice.payment_methods; // ✅ طرق الدفع المقسمة

  // بناء محتوى التفاصيل - متوافق مع الوضع الغامق والفاتح
  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const bgCard = isDark ? '#1e293b' : '#f8fafc';
  const bgItem = isDark ? '#334155' : '#f1f5f9';
  const textPrimary = isDark ? '#f1f5f9' : '#1e293b';
  const textSecondary = isDark ? '#94a3b8' : '#64748b';
  const borderColor = isDark ? '#475569' : '#e2e8f0';

  let detailsHTML = '<div style="direction:rtl;">';

  // معلومات عامة
  detailsHTML += `
    <div style="background:${bgCard};border-radius:10px;padding:14px;margin-bottom:16px;border:1px solid ${borderColor};">
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <div><span style="color:${textSecondary};font-size:12px;">📅 التاريخ</span><div style="font-weight:600;color:${textPrimary};">${dateStr}</div></div>
        <div><span style="color:${textSecondary};font-size:12px;">⏰ الوقت</span><div style="font-weight:600;color:${textPrimary};">${timeStr}</div></div>
        <div><span style="color:${textSecondary};font-size:12px;">💳 طريقة الدفع</span><div style="font-weight:600;color:${textPrimary};">${splitMethods && splitMethods.length > 1 ? '💰 دفع مقسم' : `${methodIcons[paymentMethod] || '💵'} ${methodNames[paymentMethod] || paymentMethod}`}</div></div>
        <div><span style="color:${textSecondary};font-size:12px;">👤 العميل</span><div style="font-weight:600;color:${textPrimary};">${invoice.customer_name || 'عميل نقدي'}</div></div>
        ${(invoice.seller_name || posCanChangeSeller(invoice)) ? `<div><span style="color:${textSecondary};font-size:12px;">🧑‍💼 البائع</span><div style="font-weight:600;color:${textPrimary};display:flex;align-items:center;gap:6px;">${escapeHtml(invoice.seller_name || '—')}${posCanChangeSeller(invoice) ? ` <button type="button" onclick="changeInvoiceSeller(${index})" title="تغيير البائع (التارجت والعمولة بيتنقلوا)" style="cursor:pointer;font-size:11px;padding:2px 8px;border-radius:6px;border:1px solid var(--border);background:transparent;color:var(--accent);">✏️ تغيير</button>` : ''}</div></div>` : ''}
      </div>
      ${splitMethods && splitMethods.length > 1 ? `
        <div style="margin-top:10px;padding-top:10px;border-top:1px solid ${borderColor};">
          <div style="font-size:12px;color:${textSecondary};margin-bottom:6px;">تفاصيل الدفع:</div>
          ${splitMethods.map(pm => {
            const pmName = methodNames[pm.method] || pm.method;
            const pmIcon = methodIcons[pm.method] || '💵';
            return `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:13px;">
              <span style="color:${textPrimary};">${pmIcon} ${pmName}</span>
              <span style="font-weight:600;color:#10b981;">${fmt(Number(pm.amount || 0))} ج.م</span>
            </div>`;
          }).join('')}
        </div>
      ` : ''}
    </div>
  `;

  // قائمة الأصناف
  const items = invoice.items || [];
  if (items.length > 0) {
    detailsHTML += `
      <div style="background:${bgCard};border:1px solid ${borderColor};border-radius:10px;padding:14px;margin-bottom:16px;">
        <div style="font-weight:700;margin-bottom:12px;color:${textPrimary};border-bottom:1px solid ${borderColor};padding-bottom:8px;">
          🛒 الأصناف (${items.length})
        </div>
        <div style="display:flex;flex-direction:column;gap:10px;">
    `;

    items.forEach((item, i) => {
      const icon = item.item_type === 'device' ? '📱' : (item.item_type === 'repair_part' ? '🔧' : '🎧');
      const name = item.item_type === 'device'
        ? `${item.type || ''} ${item.model || 'جهاز'}`.trim()
        : (item.item_type === 'repair_part' ? (item.name || 'قطعة غيار') : (item.name || 'إكسسوار'));
      const qty = item.quantity || 1;
      const totalPrice = Number(item.sell_price || item.unit_price || 0);
      const unitPrice = item.unit_price ? Number(item.unit_price) : (qty > 1 ? totalPrice / qty : totalPrice);

      detailsHTML += `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:10px;background:${bgItem};border-radius:8px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <span style="font-size:20px;">${icon}</span>
            <div>
              <div style="font-weight:600;color:${textPrimary};">${name}</div>
              ${qty > 1 ? `<div style="font-size:11px;color:${textSecondary};">الكمية: ${qty} × ${fmt(unitPrice)}</div>` : ''}
              ${item.imei1 ? `<div style="font-size:10px;color:${textSecondary};font-family:monospace;">${escapeHtml(item.imei1)}</div>` : ''}
            </div>
          </div>
          <div style="font-weight:700;color:#10b981;">${fmt(totalPrice)} ج.م</div>
        </div>
      `;
    });

    detailsHTML += '</div></div>';
  }

  // الحسابات - مع الخصم والرسوم الإضافية
  const totalAmount = Number(invoice.total_amount || 0);
  const totalDiscount = Number(invoice.total_discount || 0);
  const totalExtraFees = Number(invoice.total_extra_fees || 0);
  const totalPaid = Number(invoice.total_paid || 0);
  const netTotal = totalAmount - totalDiscount + totalExtraFees;
  const remaining = netTotal - totalPaid;

  // 🔄 جزء الاستبدال من المدفوع (تحصيل عيني بجهاز الزبون — متسجل كطريقة دفع)
  const tradeinPaid = Array.isArray(invoice.payment_methods)
    ? invoice.payment_methods.filter(pm => pm && pm.method === 'trade_in')
        .reduce((s, pm) => s + Number(pm.amount || 0), 0)
    : 0;

  const calcBg = isDark ? 'linear-gradient(135deg,#1e293b,#0f172a)' : 'linear-gradient(135deg,#e2e8f0,#cbd5e1)';
  const calcText = isDark ? '#fff' : '#1e293b';
  const calcMuted = isDark ? '#94a3b8' : '#64748b';
  const calcBorder = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)';
  const calcBorder2 = isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.15)';

  detailsHTML += `
    <div style="background:${calcBg};color:${calcText};border-radius:10px;padding:16px;">
      <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
        <span style="color:${calcMuted};">إجمالي الفاتورة</span>
        <span style="font-weight:700;">${fmt(totalAmount)} ج.م</span>
      </div>
      ${Number(invoice.total_vat || 0) > 0 ? `
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
          <span style="color:${calcMuted};">🧾 منها ضريبة القيمة المضافة${Number(invoice.vat_rate) > 0 ? ` (${Number(invoice.vat_rate)}%)` : ''}</span>
          <span style="font-weight:600;color:${calcMuted};">${fmt(Number(invoice.total_vat))} ج.م</span>
        </div>
      ` : ''}
      ${totalDiscount > 0 ? `
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
          <span style="color:#f87171;">🏷️ الخصم</span>
          <span style="font-weight:700;color:#f87171;">- ${fmt(totalDiscount)} ج.م</span>
        </div>
      ` : ''}
      ${totalExtraFees > 0 ? `
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
          <span style="color:#f59e0b;">🚚 رسوم إضافية</span>
          <span style="font-weight:700;color:#f59e0b;">+ ${fmt(totalExtraFees)} ج.م</span>
        </div>
      ` : ''}
      ${totalDiscount > 0 || totalExtraFees > 0 ? `
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;padding-top:8px;border-top:1px solid ${calcBorder};">
          <span style="color:${calcMuted};">الصافي</span>
          <span style="font-weight:700;">${fmt(netTotal)} ج.م</span>
        </div>
      ` : ''}
      ${tradeinPaid > 0 ? `
        <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
          <span style="color:#818cf8;">🔄 منها استبدال (جهاز الزبون)</span>
          <span style="font-weight:700;color:#818cf8;">${fmt(tradeinPaid)} ج.م</span>
        </div>
      ` : ''}
      ${(() => {
        const isDeferred = ['deferred','DEFERRED','credit'].includes(paymentMethod);
        if (isDeferred) {
          // فاتورة آجل - المتبقي = الإجمالي - المدفوع فعلاً
          // ملاحظة: totalPaid هنا = مجموع paid_now من الداتابيز
          const deferredPaid = totalPaid;
          const deferredRemaining = netTotal - deferredPaid;
          if (deferredPaid > 0 && deferredRemaining > 0) {
            // آجل جزئي - تم دفع جزء
            return `
              <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                <span style="color:${calcMuted};">المدفوع مقدماً</span>
                <span style="font-weight:700;color:#4ade80;">${fmt(deferredPaid)} ج.م</span>
              </div>
              <div style="display:flex;justify-content:space-between;padding-top:8px;border-top:1px solid ${calcBorder2};">
                <span style="color:#f59e0b;">⏳ المتبقي (آجل)</span>
                <span style="font-weight:700;color:#f59e0b;">${fmt(deferredRemaining)} ج.م</span>
              </div>
            `;
          } else {
            // آجل بالكامل (سواء paid_now = 0 أو = المبلغ كله بسبب بيانات قديمة)
            return `
              <div style="display:flex;justify-content:space-between;padding-top:8px;border-top:1px solid ${calcBorder2};">
                <span style="color:#f59e0b;">⏳ آجل</span>
                <span style="font-weight:700;color:#f59e0b;">${fmt(netTotal)} ج.م</span>
              </div>
            `;
          }
        } else if (remaining > 0) {
          // عادي - فيه متبقي
          return `
            <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
              <span style="color:${calcMuted};">المدفوع</span>
              <span style="font-weight:700;color:#4ade80;">${fmt(totalPaid)} ج.م</span>
            </div>
            <div style="display:flex;justify-content:space-between;padding-top:8px;border-top:1px solid ${calcBorder2};">
              <span style="color:#fbbf24;">⚠️ المتبقي</span>
              <span style="font-weight:700;color:#fbbf24;">${fmt(remaining)} ج.م</span>
            </div>
          `;
        } else {
          // مدفوع بالكامل
          return `
            <div style="display:flex;justify-content:space-between;padding-top:8px;border-top:1px solid ${calcBorder2};">
              <span style="color:#059669;">✅ مدفوع بالكامل</span>
              <span style="font-weight:700;color:#059669;">${fmt(totalPaid)} ج.م</span>
            </div>
          `;
        }
      })()}
    </div>
  `;

  detailsHTML += '</div>';

  contentEl.innerHTML = detailsHTML;
  // فتح المودال مباشرة بـ inline style للتأكد من الظهور
  modal.style.display = 'flex';
  modal.style.opacity = '1';
  modal.style.visibility = 'visible';
  modal.classList.add('show');
  console.log('[INVOICE-DETAILS] ✅ Modal opened with inline styles');
}

// 💳 رصيد العميل لإعادة الطباعة: بنجيب رصيده **الحالي** من السيرفر وبنطرح
//    متبقي الفاتورة دي (لو لسه آجل) عشان «إجمالي المستحق عليك» = رصيده الحالي فعلاً.
async function fetchClientReprintBalance(clientId, invoiceRemaining) {
  try {
    if (!clientId) return 0;
    const r = await fetch(`elos-db://clients?id=${encodeURIComponent(clientId)}`);
    if (!r.ok) return 0;
    const c = await r.json();
    const bal = Number(c?.balance || 0);
    return Math.max(0, bal - (Number(invoiceRemaining) || 0));
  } catch (e) { return 0; }
}

// إعادة طباعة فاتورة من السجل
async function reprintInvoice(invoiceNumber) {
  try {
    showToast('جاري تحميل الفاتورة...', 'info');

    const res = await fetch(`elos-db://invoice/${invoiceNumber}`);
    if (!res.ok) throw new Error(await res.text());

    const invoice = await res.json();

    // بناء بيانات الطباعة — نفس حسابات إعادة الطباعة الموحدة (رسوم + استبدال + آجل)
    const calc = buildReprintCalcs(invoice);
    const printData = {
      invoiceNumber: invoice.invoice_number,
      date: invoice.created_at,
      customer: invoice.customer_name || 'عميل نقدي',
      customerPhone: invoice.customer_phone || '',
      items: (invoice.items || []).map(item => ({
        name: item.item_type === 'device'
          ? `${item.type || ''} ${item.model || 'جهاز'}`.trim()
          : (item.item_type === 'repair_part' ? (item.name || 'قطعة غيار') : (item.name || 'إكسسوار')),
        type: item.item_type,
        quantity: item.quantity || 1,
        price: item.unit_price || item.price || item.sell_price || 0,
        // 🧾 نفس سطر المواصفات بتاع الطباعة الأصلية (كان فاضي في إعادة الطباعة)
        details: item.item_type === 'device' ? deviceSpecLine(item) : '',
        imei: item.imei1,
        sku_key: item.sku_key
      })),
      subtotal: calc.totalAmount,
      discount: calc.discount,
      extraFees: calc.extraFees,
      tradeinValue: calc.tradeinPaid,
      total: calc.displayTotal,
      paidAmount: calc.totalPaid - calc.tradeinPaid,
      remaining: calc.remaining,
      paymentMethod: invoice.payment_method,
      paymentMethodsList: calc.pmList,
      invoiceNote: invoice.invoice_note || '',
      clientPrevBalance: await fetchClientReprintBalance(
        invoice.client_id || (invoice.items || []).find(i => i.client_id)?.client_id, calc.remaining)
    };

    // استدعاء دالة الطباعة
    if (typeof printInvoice === 'function') {
      await printInvoice(printData);
    } else {
      showToast('دالة الطباعة غير متوفرة', 'error');
    }

  } catch (error) {
    Logger.error('Error reprinting invoice:', error);
    showToast('خطأ في طباعة الفاتورة', 'error');
  }
}

// 🔄 إعادة طباعة فاتورة المرتجع من سجل الفواتير — لو الكاشير فوّت نافذة
// الطباعة اللي بتطلع بعد المرتجع. بنجيب الفاتورة كاملة من الراوت (فيها
// refund_amount و return_reason و returned_quantity) لأن قايمة السجل
// المختصرة مفيهاش الحقول دي.
window.reprintReturnByIndex = async function(index) {
  const listInvoice = salesHistoryData[index];
  if (!listInvoice) return;

  try {
    showToast('جاري تحميل بيانات المرتجع...', 'info', 1500);
    const res = await fetch(`elos-db://invoice/${encodeURIComponent(listInvoice.invoice_number)}`);
    if (!res.ok) throw new Error(await res.text());
    const invoice = await res.json();

    const returnedItems = (invoice.items || []).filter(it =>
      it.status === 'returned' || Number(it.refund_amount || 0) > 0
    );

    if (returnedItems.length === 0) {
      showToast('مفيش أصناف مرتجعة في الفاتورة دي', 'warning');
      return;
    }

    const reason = (returnedItems.find(it => it.return_reason)?.return_reason) || '';
    const payload = {
      isReprint: true, // إعادة طباعة — العنوان مش «تم المرتجع بنجاح»
      invoiceNumber: invoice.invoice_number,
      customerName: invoice.customer_name || '',
      customerPhone: invoice.customer_phone || '',
      reason,
      totalRefund: returnedItems.reduce((s, it) => s + Number(it.refund_amount || 0), 0),
      items: returnedItems.map(it => ({
        name: it.item_type === 'device'
          ? `${it.type || ''} ${it.model || 'جهاز'}`.trim()
          : (it.item_name || it.model || (it.item_type === 'repair_part' ? 'قطعة غيار' : 'إكسسوار')),
        price: Number(it.refund_amount || 0),
        qty: Number(it.returned_quantity || it.quantity || 1),
        type: it.item_type || 'device'
      }))
    };

    showPostReturnDialog(payload);
  } catch (e) {
    Logger.error('[RETURN-REPRINT] failed:', e);
    showToast('تعذر تحميل بيانات المرتجع', 'error');
  }
};

// حسابات موحدة لإعادة الطباعة — كانت بتتجاهل الرسوم الإضافية والاستبدال
// فالفاتورة المعاد طباعتها كانت أرقامها ناقصة عن المطبوعة وقت البيع
function buildReprintCalcs(invoice) {
  const totalAmount = Number(invoice.total_amount || 0);
  const totalPaid = Number(invoice.total_paid || 0);
  const totalDiscount = Number(invoice.total_discount || 0);
  const extraFees = Number(invoice.total_extra_fees || 0);

  // جزء الاستبدال من المدفوع (متسجل كطريقة دفع trade_in)
  let pmList = invoice.payment_methods;
  if (typeof pmList === 'string') {
    try { pmList = JSON.parse(pmList); } catch (_) { pmList = null; }
  }
  const tradeinPaid = Array.isArray(pmList)
    ? pmList.filter(pm => pm && pm.method === 'trade_in').reduce((s, pm) => s + Number(pm.amount || 0), 0)
    : 0;

  // فولباك الخصم القديم (داتا قبل حفظ الخصم): بس لفواتير عادية من غير
  // رسوم/استبدال/آجل — كان بيفبرك خصم لأي فاتورة فيها متبقي أو رسوم
  const pmLower = String(invoice.payment_method || '').toLowerCase();
  const isDeferred = pmLower === 'deferred' || pmLower === 'credit';
  let discount = totalDiscount;
  if (discount === 0 && extraFees === 0 && tradeinPaid === 0 && !isDeferred && totalAmount - totalPaid > 0) {
    discount = totalAmount - totalPaid;
  }

  const netTotal = totalAmount - discount + extraFees;
  const displayTotal = Math.max(0, netTotal - tradeinPaid);
  const remaining = Math.max(0, netTotal - totalPaid);

  return { totalAmount, totalPaid, discount, extraFees, tradeinPaid, netTotal, displayTotal, remaining, pmList };
}

// طباعة فاتورة من الـ index - ✅ تعريف global فوري
window.reprintInvoiceByIndex = async function(index) {
  const invoice = salesHistoryData[index];
  if (!invoice) return;

  const calc = buildReprintCalcs(invoice);

  const printData = {
    invoiceNumber: invoice.invoice_number,
    date: invoice.created_at,
    customer: invoice.customer_name || '',
    customerPhone: invoice.customer_phone || '',
    items: (invoice.items || []).map(item => ({
      name: item.item_type === 'device'
        ? `${item.type || ''} ${item.model || 'جهاز'}`.trim()
        : (item.item_type === 'repair_part' ? (item.name || 'قطعة غيار') : (item.name || 'إكسسوار')),
      type: item.item_type,
      quantity: item.quantity || 1,
      // 🧾 السعر المخزّن شامل الضريبة — الفاتورة بتعرض الصافي والضريبة سطر لوحده
      price: item.unit_price
        ? (item.unit_price - (Number(item.vat_amount) || 0) / (item.quantity || 1))
        : ((Number(item.price) || 0) - (Number(item.vat_amount) || 0)) / (item.quantity || 1),
      imei: item.imei1,
      sku_key: item.sku_key
    })),
    subtotal: calc.totalAmount - (Number(invoice.total_vat) || 0),
    vatAmount: Number(invoice.total_vat) || 0,
    vatRate: Number(invoice.vat_rate) || 0,
    discount: calc.discount,
    extraFees: calc.extraFees,
    tradeinValue: calc.tradeinPaid,
    total: calc.displayTotal,
    paidAmount: calc.totalPaid - calc.tradeinPaid,
    remaining: calc.remaining,
    paymentMethod: invoice.payment_method,
    paymentMethodsList: calc.pmList, // ✅ إرسال طرق الدفع المقسمة
    // 🧑‍💼 اللي باع فعلاً (متسجّل على الفاتورة) — مش اللي بيعيد الطباعة
    sellerName: invoice.seller_name || '',
    // 📝 ملاحظة الفاتورة المتسجّلة عليها (مش المكتوبة في شاشة الدفع دلوقتي)
    invoiceNote: invoice.invoice_note || '',
    // 💳 رصيد العميل الحالي (ناقص متبقي الفاتورة دي) → «إجمالي المستحق عليك»
    clientPrevBalance: await fetchClientReprintBalance(invoice.client_id, calc.remaining)
  };

  if (typeof printInvoice === 'function') {
    printInvoice(printData);
  } else {
    showToast('دالة الطباعة غير متوفرة', 'error');
  }
}

// ✅ buildReceiptHTML + buildPurchaseReceiptHTML → receipt-builder.js (مشترك لكل الصفحات)

// 🔢 إعادة الطباعة في وضع الكمية: أجهزة نفس الصنف بنفس السعر = سطر واحد
//    (العدد، والـIMEIs متجمّعة) — زي الفاتورة الأصلية وقت البيع
function collapseReprintDevices(items) {
  const out = [];
  const seen = new Map();
  (items || []).forEach(it => {
    if ((it.type || 'device') !== 'device') { out.push(it); return; }
    const key = `${it.sku_key || it.name}|${it.details || ''}|${Number(it.price) || 0}`;
    const m = seen.get(key);
    if (!m) { const c = { ...it, quantity: it.quantity || 1, _imeis: it.imei ? [it.imei] : [] }; seen.set(key, c); out.push(c); return; }
    m.quantity += (it.quantity || 1);
    if (it.imei) m._imeis.push(it.imei);
  });
  out.forEach(c => { if (c._imeis) { c.imei = c._imeis.join('، '); delete c._imeis; } });
  return out;
}

function printInvoice(data) {
  const invoiceDate = data.date ? new Date(data.date) : new Date();

  const srcItems = (typeof posQtyModeEnabled === 'function' && posQtyModeEnabled())
    ? collapseReprintDevices(data.items || []) : (data.items || []);
  // تحويل البيانات لصيغة buildReceiptHTML
  const items = srcItems.map(item => ({
    name: item.name || 'صنف',
    price: (item.price || 0) * (item.quantity || 1),
    qty: item.quantity || 1,
    type: item.type || 'device',
    details: item.details || '',
    imei: item.imei || '',
    discount: 0
  }));

  const methodMap = { 'cash': 'كاش سائل', 'mobile_wallet': 'محفظة إلكترونية', 'bank': 'حساب بنكي', 'mixed': 'دفع مقسم', 'deferred': 'آجل' };

  currentPrintHTML = buildReceiptHTML({
    invoiceNumber: data.invoiceNumber || '',
    dateStr: invoiceDate.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: invoiceDate.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    customerName: data.customer || '',
    customerPhone: data.customerPhone || '',
    items: items,
    subtotal: data.subtotal || 0,
    totalDiscount: data.discount || 0,
    // ✅ الرسوم الإضافية والاستبدال والمتبقي — كانوا بيضيعوا في إعادة الطباعة
    extraFeesAmount: data.extraFees || 0,
    vatAmount: data.vatAmount || 0,
    vatRate: data.vatRate || 0,
    tradeinValue: data.tradeinValue || 0,
    total: data.total || 0,
    paidAmount: data.paidAmount,
    remaining: data.remaining || 0,
    paymentMethod: data.paymentMethod || 'cash',
    splitMethods: data.paymentMethodsList || null,
    sellerName: data.sellerName || '',
    clientPrevBalance: data.clientPrevBalance || 0,
    invoiceNote: data.invoiceNote || ''
  });

  showPrintPreview(currentPrintHTML);
}

// عرض تفاصيل الفاتورة (للتوافق مع الكود القديم)
async function showSaleDetails(index) {
  // استخدام الدالة الجديدة
  showInvoiceDetails(index);
}

// إغلاق modal تفاصيل الفاتورة - ✅ تعريف global فوري
window.closeSaleDetailsModal = function() {
  const modal = document.getElementById('saleDetailsModal');
  if (modal) {
    modal.classList.remove('show');
    modal.style.display = 'none';
    modal.style.opacity = '';
    modal.style.visibility = '';
  }
  currentSaleDetails = null;
  console.log('[SALES-HISTORY] ✅ Modal closed');
}

// إعادة طباعة الفاتورة من التفاصيل
function reprintSaleInvoice() {
  if (!currentSaleDetails) return;
  const index = salesHistoryData.indexOf(currentSaleDetails);
  if (index >= 0) {
    reprintInvoiceByIndex(index);
  }
  closeSaleDetailsModal();
}

// إعادة طباعة فاتورة من السجل
function reprintSaleFromHistory(index) {
  const sale = salesHistoryData[index];
  if (!sale) return;

  // تحويل بيانات البيع لشكل السلة
  const cartItem = {
    id: sale.id,
    type: sale.saleType === 'accessory' ? 'accessory' : 'device',
    label: sale.model ? `${sale.type || ''} ${sale.model}`.trim() : sale.model,
    brand: sale.type,
    model: sale.model,
    storage: sale.storage,
    color: sale.color,
    condition: sale.condition,
    imei1: sale.imei1,
    imei2: sale.imei2,
    price: Number(sale.sell_price || sale.paid_now || 0),
    discount: 0,
    qty: sale.quantity || 1
  };

  // حفظ السلة الحالية مؤقتاً
  const originalCart = [...cart];

  // وضع البيع في السلة مؤقتاً
  cart = [cartItem];

  // بيانات الفاتورة
  const invoiceData = {
    invoiceNumber: sale.invoice_number || `INV-${sale.id || index + 1}`,
    paymentMethod: sale.payment_method || 'cash',
    remaining: Number(sale.sell_price || 0) - Number(sale.paid_now || sale.sell_price || 0),
    customerName: sale.customer_name || sale.client_name || '',
    customerPhone: sale.customer_phone || '',
    invoiceNote: sale.invoice_note || ''
  };

  // تحديث حقول العميل مؤقتاً
  const origCName = cName?.value;
  const origCPhone = cPhone?.value;
  if (cName) cName.value = invoiceData.customerName;
  if (cPhone) cPhone.value = invoiceData.customerPhone;

  // طباعة
  printReceipt(invoiceData);

  // استعادة السلة الأصلية
  cart = originalCart;
  if (cName) cName.value = origCName || '';
  if (cPhone) cPhone.value = origCPhone || '';

  showToast('✅ تم إرسال الفاتورة للطباعة', 'success');
}

// ═══════════════════════════════════════════════════════════════
// 🎯 EVENT LISTENERS FOR SALES HISTORY MODAL
// ═══════════════════════════════════════════════════════════════

// إغلاق modals عند الضغط خارجها
document.getElementById('salesHistoryModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeSalesHistoryModal();
});

// إعداد event listeners لنافذة فواتير نقطة البيع
function setupSalesHistoryEventListeners() {
  // زر الإغلاق في الهيدر
  const btnCloseHeader = document.getElementById('btnCloseSalesHistory');
  if (btnCloseHeader) {
    btnCloseHeader.addEventListener('click', closeSalesHistoryModal);
    console.log('[SALES-HISTORY] ✅ Close header button listener attached');
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Close header button not found');
  }

  // زر الإغلاق في الفوتر
  const btnCloseFooter = document.getElementById('btnCloseSalesHistoryFooter');
  if (btnCloseFooter) {
    btnCloseFooter.addEventListener('click', closeSalesHistoryModal);
    console.log('[SALES-HISTORY] ✅ Close footer button listener attached');
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Close footer button not found');
  }

  // زر البحث
  const btnSearch = document.getElementById('btnSearchSalesHistory');
  if (btnSearch) {
    btnSearch.addEventListener('click', () => loadSalesHistory());
    console.log('[SALES-HISTORY] ✅ Search button listener attached');
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Search button not found');
  }

  // زر اليوم
  const btnToday = document.getElementById('btnTodaySales');
  if (btnToday) {
    btnToday.addEventListener('click', () => loadSalesHistory('today'));
    console.log('[SALES-HISTORY] ✅ Today button listener attached');
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Today button not found');
  }

  // زر أمس
  const btnYesterday = document.getElementById('btnYesterdaySales');
  if (btnYesterday) {
    btnYesterday.addEventListener('click', () => loadSalesHistory('yesterday'));
    console.log('[SALES-HISTORY] ✅ Yesterday button listener attached');
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Yesterday button not found');
  }

  // زر آخر 7 أيام
  const btnWeek = document.getElementById('btnWeekSales');
  if (btnWeek) {
    btnWeek.addEventListener('click', () => loadSalesHistory('week'));
    console.log('[SALES-HISTORY] ✅ Week button listener attached');
  } else {
    console.warn('[SALES-HISTORY] ⚠️ Week button not found');
  }

  console.log('[SALES-HISTORY] ✅ All event listeners setup completed');
}

document.getElementById('saleDetailsModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeSaleDetailsModal();
});

// Update shift statistics
function updateShiftStats(sales) {
  let cashCount = 0;
  let cardCount = 0;
  let transferCount = 0;
  let totalAmount = 0;
  
  sales.forEach(sale => {
    const method = sale.payment_method || 'cash';
    const amount = Number(sale.paid_now || sale.sell_price || 0);
    
    totalAmount += amount;
    
    switch (method) {
      case 'cash':
        cashCount++;
        break;
      case 'mobile_wallet':
      case 'card': // للتوافق مع البيانات القديمة
        cardCount++;
        break;
      case 'bank':
      case 'transfer': // للتوافق مع البيانات القديمة
        transferCount++;
        break;
      default:
        cashCount++;
    }
  });
  
  const avgSale = sales.length > 0 ? totalAmount / sales.length : 0;
  
  // Update display
  const statCashCount = document.getElementById('statCashCount');
  const statCardCount = document.getElementById('statCardCount');
  const statTransferCount = document.getElementById('statTransferCount');
  const statAvgSale = document.getElementById('statAvgSale');
  
  if (statCashCount) statCashCount.textContent = cashCount;
  if (statCardCount) statCardCount.textContent = cardCount;
  if (statTransferCount) statTransferCount.textContent = transferCount;
  if (statAvgSale) statAvgSale.textContent = fmt(avgSale);
}

// ═══════════════════════════════════════════════════════════════
// 👥 CLIENT MANAGEMENT & DEFERRED PAYMENT
// ═══════════════════════════════════════════════════════════════

// Load clients list
async function loadClients() {
  try {
    clientsList = await API.clients.getAll();
    
    // Populate select
    const select = document.getElementById('cClientSelect');
    if (select) {
      select.innerHTML = '<option value="">-- اختر عميل مسجل --</option>';
      clientsList.forEach(client => {
        const option = document.createElement('option');
        option.value = client.id;
        option.textContent = `${client.name} ${client.phone ? '(' + client.phone + ')' : ''} ${client.balance > 0 ? '- عليه: ' + fmt(client.balance) + ' ج.م' : ''}`;
        option.dataset.balance = client.balance || 0;
        option.dataset.name = client.name;
        option.dataset.phone = client.phone || '';
        select.appendChild(option);
      });
    }
    
    Logger.log('👥 Clients loaded:', clientsList.length);
  } catch (error) {
    Logger.error('Error loading clients:', error);
  }
}

// Handle client selection
document.getElementById('cClientSelect')?.addEventListener('change', function() {
  const selectedOption = this.options[this.selectedIndex];
  const clientId = this.value;
  
  selectedClientId = clientId ? Number(clientId) : null;
  
  const balanceInfo = document.getElementById('clientBalanceInfo');
  const balanceDisplay = document.getElementById('clientCurrentBalance');
  const cName = document.getElementById('cName');
  const cPhone = document.getElementById('cPhone');
  
  if (clientId && selectedOption) {
    // Fill name and phone
    cName.value = selectedOption.dataset.name || '';
    cPhone.value = selectedOption.dataset.phone || '';
    
    // Show balance
    const balance = Number(selectedOption.dataset.balance || 0);
    if (balanceInfo && balanceDisplay) {
      balanceInfo.style.display = 'block';
      balanceDisplay.textContent = fmt(balance) + ' ج.م';
      
      // Change color based on balance
      if (balance > 0) {
        balanceInfo.style.background = 'rgba(239, 68, 68, 0.1)';
        balanceInfo.style.borderColor = 'rgba(239, 68, 68, 0.3)';
        balanceDisplay.style.color = 'var(--danger)';
        balanceInfo.querySelector('span').style.color = 'var(--danger)';
        balanceInfo.querySelector('span').textContent = '⚠️ عليه مديونية';
      } else {
        balanceInfo.style.background = 'rgba(16, 185, 129, 0.1)';
        balanceInfo.style.borderColor = 'rgba(16, 185, 129, 0.3)';
        balanceDisplay.style.color = 'var(--success)';
        balanceInfo.querySelector('span').style.color = 'var(--success)';
        balanceInfo.querySelector('span').textContent = '✅ لا يوجد مديونية';
      }
    }
  } else {
    selectedClientId = null;
    if (balanceInfo) balanceInfo.style.display = 'none';
  }
  
  // Update remaining amount display
  updateRemainingAmount();
});

// Update remaining amount calculation
function updateRemainingAmount() {
  const paidNowInput = document.getElementById('paidNowAmount');
  const remainingDisplay = document.getElementById('remainingAmountDisplay');
  const remainingAmountSpan = document.getElementById('remainingAmount');
  const clientWarning = document.getElementById('clientRequiredWarning');
  
  if (!paidNowInput || !remainingDisplay || !remainingAmountSpan) return;
  
  // Calculate total
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);
  
  let globalDiscount = 0;
  const pct = Number(document.getElementById('discPct')?.value || 0);
  const val = Number(document.getElementById('discVal')?.value || 0);
  const afterItemDiscounts = subtotal - itemDiscounts;
  
  if (pct > 0) globalDiscount = afterItemDiscounts * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()
  
  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount + posVatOn(subtotal - itemDiscounts - globalDiscount));
  const paidNow = Number(paidNowInput.value || 0);
  const remaining = total - paidNow;
  
  if (paidNow > 0 && remaining > 0) {
    remainingDisplay.style.display = 'block';
    remainingAmountSpan.textContent = fmt(remaining) + ' ج.م';
    
    // Show warning if no client selected
    if (clientWarning) {
      clientWarning.style.display = selectedClientId ? 'none' : 'block';
    }
  } else {
    remainingDisplay.style.display = 'none';
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔗 NAVIGATION BUTTON BY ROLE
// ═══════════════════════════════════════════════════════════════

function updateNavButtonByRole() {
  const navBtn = document.getElementById('navHomeBtn');
  if (!navBtn) return;

  // التحقق من صلاحية المستخدم
  const user = window.currentUser;

  if (user && user.role === 'cashier') {
    // الكاشير يروح للعملاء
    navBtn.href = './clients.html';
    navBtn.innerHTML = '<span>👥</span> العملاء';
  } else {
    // المدير أو أي دور آخر يروح للرئيسية
    navBtn.href = './app.html#home';
    navBtn.innerHTML = '<span>🏠</span> الرئيسية';
  }

  // إظهار الزر
  navBtn.style.opacity = '1';
}

// ═══════════════════════════════════════════════════════════════
// 👤 USER CARD & EXIT BUTTON
// ═══════════════════════════════════════════════════════════════

function updateUserCard() {
  // محاولة الحصول على المستخدم من localStorage مباشرة (الأحدث دائماً)
  let user = null;

  try {
    const userJson = localStorage.getItem('currentUser');
    if (userJson) {
      user = JSON.parse(userJson);
      window.currentUser = user; // تحديث window بأحدث بيانات
    }
  } catch (e) {
    Logger.error('[POS] Failed to parse currentUser:', e);
  }

  // fallback لـ window.currentUser
  if (!user) {
    user = window.currentUser;
  }

  if (!user) {
    Logger.warn('[POS] No user found for user card');
    return;
  }

  Logger.log('[POS] 👤 User Card Update:', user.username, 'Role:', user.role);

  const userAvatar = document.getElementById('userAvatar');
  const userName = document.getElementById('userName');
  const userRole = document.getElementById('userRole');
  const exitBtn = document.getElementById('exitAppBtn');

  if (userAvatar && userName && userRole) {
    // استخراج أول حرفين من اسم المستخدم
    const initials = user.username ? user.username.substring(0, 2).toUpperCase() : '--';
    userAvatar.textContent = initials;
    userName.textContent = user.username || 'مستخدم';

    // ترجمة الدور للعربية
    const roleNames = {
      'admin': 'مدير النظام',
      'manager': 'مدير',
      'cashier': 'كاشير',
      'accountant': 'محاسب'
    };
    userRole.textContent = roleNames[user.role] || user.role || '--';
  }

  // إظهار زر الخروج للكاشير فقط
  if (exitBtn) {
    if (user.role === 'cashier') {
      exitBtn.style.display = 'flex';
    } else {
      exitBtn.style.display = 'none';
    }
  }
}

// دالة الخروج من البرنامج
async function exitApplication() {
  // ✅ التحقق من وجود منتجات في السلة
  if (typeof cart !== 'undefined' && cart.length > 0) {
    showToast(`⚠️ لا يمكن الخروج! يوجد ${cart.length} منتج في السلة. أتمم البيع أو أفرغ السلة أولاً.`, 'error', 5000);

    // تأثير اهتزاز على السلة للفت الانتباه
    const cartSection = document.querySelector('.cart-section, .pos-cart, #cartContainer');
    if (cartSection) {
      cartSection.style.animation = 'shake 0.5s ease-in-out';
      setTimeout(() => cartSection.style.animation = '', 500);
    }
    return;
  }

  const confirmed = await showConfirm('هل أنت متأكد من الخروج من البرنامج؟', 'تأكيد الخروج');
  if (confirmed) {
    // إغلاق التطبيق
    if (window.electronAPI && window.electronAPI.quitApp) {
      window.electronAPI.quitApp();
    } else if (window.close) {
      window.close();
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZATION
// ═══════════════════════════════════════════════════════════════

(function init() {
  Logger.log('🎯 POS System v3.0 - Multi-Store Support');
  Logger.log('⚡ Initializing...');

  // ═══════════════════════════════════════════════════════════════
  // 🚀 المرحلة 1: التهيئة الفورية (بدون انتظار) - أقل من 50ms
  // ═══════════════════════════════════════════════════════════════

  // ✅ تحديث زر التنقل حسب صلاحيات المستخدم
  updateNavButtonByRole();

  // 🏢 فرع الجهاز + أسماء الفروع — لازم تسبق أول بحث عشان الحارس
  //    والشارة يشتغلوا من أول لقطة (بتحمّل بالتوازي، مش بتوقّف حاجة)
  loadBranchContext();

  // ⚙️ إعدادات العرض من قاعدة البيانات (المصدر الحقيقي) — كاش
  //    localStorage ممكن يبقى فاضي على جهاز جديد أو بعد استعادة
  hydratePosDisplaySettings();

  // 🆕 إعداد event listeners لنافذة فواتير نقطة البيع
  setupSalesHistoryEventListeners();

  // Initialize barcode scanner
  initBarcodeScanner();
  Logger.log('📷 Barcode scanner ready');

  // Initialize inventory tabs
  initInventoryTabs();
  Logger.log('📦 Inventory tabs initialized');

  // 🏷️ أزرار فلاتر الشركات المخصصة (مش بنستنى التحميل — مش شرط لعرض الأجهزة)
  refreshPosCustomBrandFilters();

  // Render cart (من localStorage إن وجد)
  renderCart();

  // Setup deferred payment listeners
  const paidNowInput = document.getElementById('paidNowAmount');
  if (paidNowInput) {
    paidNowInput.addEventListener('input', updateRemainingAmount);
    paidNowInput.addEventListener('click', function() { this.focus(); });
    paidNowInput.addEventListener('focus', function() { this.select(); });
  }

  // Also update remaining when discounts change
  const discPctInput = document.getElementById('discPct');
  const discValInput = document.getElementById('discVal');
  if (discPctInput) discPctInput.addEventListener('input', updateRemainingAmount);
  if (discValInput) discValInput.addEventListener('input', updateRemainingAmount);

  // إظهار/إخفاء الأرباح حسب الدور + حالة زر التوجل المحفوظة
  applyProfitVisibility();

  // ⌨️ كيبورد أولًا: فوكس تلقائي على البحث — السكانر يشتغل من غير كليك.
  // تأخير بسيط لأن الصفحة جوة iframe والـ SPA shell ممكن يسحب الفوكس عند التحميل
  setTimeout(() => focusSearch(), 150);

  // (عدد الفواتير المعلّقة بيتعرض من pos-held.js بعد أول تحميل من السيرفر)

  Logger.log('✅ UI ready - loading data in background...');
  Logger.log('⌨️ Shortcuts: F1=Search, F2=Checkout, F3=Clear, F4=Hold, F5=Held, Ctrl+Enter=Checkout');

  // ═══════════════════════════════════════════════════════════════
  // 🔄 المرحلة 2: تحميل البيانات في الخلفية (بدون blocking)
  // ═══════════════════════════════════════════════════════════════

  // استخدام requestIdleCallback للتحميل في وقت الفراغ
  const loadDataInBackground = async () => {
    const startTime = performance.now();

    await loadPosMainWarehouses();

    // تحميل الأجهزة أولاً (الأهم)
    search().then(() => {
      Logger.log('📱 Devices loaded');
    }).catch(err => Logger.error('Search failed:', err));

    // تحميل باقي البيانات بالتوازي
    Promise.allSettled([
      loadAccessoriesCount(),
      loadRepairPartsCount(),
      loadClients(),
      loadTodayCashPreview(),
      syncLastClosingTime(),
      Promise.resolve() /* تحويلات الأموال بقت قسم مستقل */
    ]).then(results => {
      const loadTime = (performance.now() - startTime).toFixed(0);
      Logger.log(`⚡ Background loading completed in ${loadTime}ms`);

      if (results[0].status === 'rejected') Logger.error('Accessories count failed:', results[0].reason);
      if (results[1].status === 'rejected') Logger.error('Clients failed:', results[1].reason);
      if (results[2].status === 'rejected') Logger.error('Cash preview failed:', results[2].reason);
      if (results[3].status === 'rejected') Logger.error('Sync closing time failed:', results[3].reason);
      if (results[5].status === 'rejected') Logger.error('Transfer commission rates failed:', results[5].reason);
    });
  };

  // تأخير التحميل قليلاً للسماح بعرض الواجهة أولاً
  if ('requestIdleCallback' in window) {
    requestIdleCallback(loadDataInBackground, { timeout: 100 });
  } else {
    setTimeout(loadDataInBackground, 10);
  }
})();

// ═══════════════════════════════════════════════════════════════
// 🏪 MULTI-STORE SYSTEM - Tabs & Accessories
// ═══════════════════════════════════════════════════════════════

// Initialize inventory tabs
// تبديل المخزن برمجيًا (F6 وغيره) — كليك على التاب نفسه عشان كل لوجيك
// initInventoryTabs (فلاتر/بليسهولدر/تحميل) يتنفذ من مصدر واحد
function switchStore(store) {
  document.querySelector(`.inventory-tab[data-store="${store}"]`)?.click();
}

function initInventoryTabs() {
  const tabs = document.querySelectorAll('.inventory-tab');
  const quickFilters = document.querySelector('.quick-filters');

  tabs.forEach(tab => {
    tab.addEventListener('click', async () => {
      // مودال اختيار القطعة بتاع الأجهزة مالوش لازمة في تبويب تاني
      if (typeof closeDeviceGroupPicker === 'function') closeDeviceGroupPicker();

      // Update active state
      tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');

      // Get store type
      currentStore = tab.dataset.store;

      // Update UI based on store
      const accCategory = document.getElementById('accCategory');
      const repairPartCategory = document.getElementById('repairPartCategory');

      // Helper: show/hide transfer panel and product UI
      const transferPanel = document.getElementById('transferPanel');
      const cardsGrid = document.getElementById('cards');
      const searchContainer = document.querySelector('.search-container');
      const kpisSection = document.querySelector('.kpis');
      const emptyState = document.getElementById('empty');

      {
        // واجهة المنتجات (التحويلات بقت قسم مستقل — اتشال الفرع بتاعها)
        if (cardsGrid) cardsGrid.style.display = '';
        if (searchContainer) searchContainer.style.display = '';
        if (kpisSection) kpisSection.style.display = '';

        if (currentStore === 'accessories') {
          // Hide device-specific filters
          if (quickFilters) quickFilters.style.display = 'none';
          // Switch dropdowns: hide condition, show accessory category
          if (cond) cond.style.display = 'none';
          if (accCategory) accCategory.style.display = '';
          if (repairPartCategory) repairPartCategory.style.display = 'none';
          // Update search placeholder
          if (q) q.placeholder = '🔍 ابحث في الإكسسوارات...';
          // Load accessories
          await searchAccessories();
        } else if (currentStore === 'repair_parts') {
          // Hide device-specific filters
          if (quickFilters) quickFilters.style.display = 'none';
          // Switch dropdowns: hide condition, show repair parts category
          if (cond) cond.style.display = 'none';
          if (accCategory) accCategory.style.display = 'none';
          if (repairPartCategory) repairPartCategory.style.display = '';
          // Update search placeholder
          if (q) q.placeholder = '🔍 ابحث في قطع الغيار...';
          // Load repair parts
          await searchRepairParts();
        } else {
          // Show device filters
          if (quickFilters) quickFilters.style.display = 'flex';
          // Switch dropdowns: show condition, hide categories
          if (cond) cond.style.display = '';
          if (accCategory) accCategory.style.display = 'none';
          if (repairPartCategory) repairPartCategory.style.display = 'none';
          // Update search placeholder
          if (q) q.placeholder = '🔍 ابحث بالموديل أو IMEI...';
          // Load devices
          await search();
        }
      }

      SoundFX.play('scan');
    });
  });
}

// Load accessories count for tab badge (lightweight - count only)
async function loadAccessoriesCount() {
  try {
    await loadPosMainWarehouses();
    // ✅ استخدام count_only للسرعة - بدل ما يجيب كل الإكسسوارات يجيب رقم واحد بس
    let url = 'elos-db://accessories?count_only=true';
    if (posMainWarehouses.accessoriesId) {
      url += `&warehouse_id=${posMainWarehouses.accessoriesId}`;
    }
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const countEl = document.getElementById('accessoriesCount');
      if (countEl) countEl.textContent = data.count || 0;
    }
  } catch (error) {
    Logger.error('Error loading accessories count:', error);
  }
}

// Search accessories (server-side filtering for speed)
async function searchAccessories() {
  if (isLoading) return;
  isLoading = true;

  // Loading states
  UILoader.inputLoading(q, true);
  UILoader.buttonLoading(btnFind, true);
  showSearchLoading();

  const searchTerm = (q?.value || '').trim();
  const categoryFilter = document.getElementById('accCategory')?.value || '';

  try {
    await loadPosMainWarehouses();

    // ✅ بناء URL مع search parameters - الفلترة من السيرفر مباشرة
    let url = 'elos-db://accessories';
    const params = new URLSearchParams();
    if (searchTerm) {
      params.set('search', searchTerm);
      // ✅ عند البحث: نجيب من كل المخازن (رئيسية + تخزينية)
    } else {
      // ✅ بدون بحث = أول تحميل → نجيب أول 200 بس عشان السرعة من المخزن الرئيسي
      params.set('limit', '200');
      if (posMainWarehouses.accessoriesId) params.set('warehouse_id', posMainWarehouses.accessoriesId);
    }
    const queryStr = params.toString();
    if (queryStr) url += '?' + queryStr;

    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();

    // Handle both array and {accessories: [...]} response
    let accessories = Array.isArray(data) ? data : (data.accessories || []);

    // Filter only in-stock items (safety check - server already filters)
    accessories = accessories.filter(a => (a.quantity || 0) > 0);

    // ✅ تحديث فئات الدروب داون من البيانات الحقيقية (مره واحده عند أول تحميل)
    const accCategoryEl = document.getElementById('accCategory');
    if (accCategoryEl && accCategoryEl.options.length <= 1) {
      const categories = [...new Set(accessories.map(a => a.category).filter(Boolean))].sort();
      categories.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        accCategoryEl.appendChild(opt);
      });
    }

    // Filter by category (client-side - lightweight since data is already filtered)
    if (categoryFilter) {
      accessories = accessories.filter(a =>
        (a.category || '').toLowerCase() === categoryFilter.toLowerCase()
      );
    }

    // Sort by sales_count (most sold first)
    accessories.sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0));

    accessoriesPool = accessories;

    // Update KPIs — مع بحث/فلتر العدّاد يعكس النتيجة مش المخزن كله
    updateAccessoriesKPIs(accessories, { filtered: !!(searchTerm || categoryFilter) });

    // Render cards
    renderAccessoryCards(accessories);

  } catch (error) {
    Logger.error('Search accessories error:', error);
    showToast('خطأ في تحميل الإكسسوارات', 'error');
  } finally {
    hideSearchLoading();
    UILoader.inputLoading(q, false);
    UILoader.buttonLoading(btnFind, false);
    isLoading = false;
  }
}

// Update KPIs for accessories (✅ يجيب الإحصائيات الحقيقية من السيرفر)
// 🔎 مع بحث أو فلتر فئة: «متاح للبيع» = مجموع كميات النتيجة (الموظفين اشتكوا
//    إن الرقم ثابت على المخزن كله مهما بحثوا — 2026-09-22). من غير فلتر: المخزن كله.
async function updateAccessoriesKPIs(accessories, opts) {
  if (opts && opts.filtered) {
    const totalItems = accessories.reduce((sum, a) => sum + (a.quantity || 0), 0);
    const avgPrice = accessories.length ? accessories.reduce((sum, a) => sum + (a.sell_price || a.sale_price || 0), 0) / accessories.length : 0;
    if (kAvail) { kAvail.textContent = totalItems; kAvail.title = `نتيجة البحث/الفلتر: ${accessories.length} صنف`; }
    if (kAvgAsk) kAvgAsk.textContent = fmt(avgPrice);
    const countEl = document.getElementById('accessoriesCount');
    if (countEl) countEl.textContent = accessories.length;
    return;
  }
  if (kAvail) kAvail.title = '';
  try {
    let statsUrl = 'elos-db://accessories?action=pos-stats';
    if (posMainWarehouses.accessoriesId) statsUrl += `&warehouse_id=${posMainWarehouses.accessoriesId}`;
    const statsRes = await fetch(statsUrl);
    if (statsRes.ok) {
      const stats = await statsRes.json();
      if (kAvail) kAvail.textContent = stats.totalQty || 0;
      if (kAvgAsk) kAvgAsk.textContent = fmt(stats.avgPrice || 0);
      const countEl = document.getElementById('accessoriesCount');
      if (countEl) countEl.textContent = stats.itemCount || 0;
      return;
    }
  } catch (e) {
    Logger.error('Error loading accessories stats:', e);
  }
  // Fallback
  const totalItems = accessories.reduce((sum, a) => sum + (a.quantity || 0), 0);
  const avgPrice = accessories.length > 0
    ? accessories.reduce((sum, a) => sum + (a.sell_price || a.sale_price || 0), 0) / accessories.length
    : 0;
  if (kAvail) kAvail.textContent = totalItems;
  if (kAvgAsk) kAvgAsk.textContent = fmt(avgPrice);
  const countEl = document.getElementById('accessoriesCount');
  if (countEl) countEl.textContent = accessories.length;
}

// ✅ Helper: create single accessory card HTML
function createAccessoryCardHTML(acc) {
  const stock = acc.quantity || 0;
  const sellPrice = posUnitPrice(acc, 'accessory');
  const priceLabel = (posPriceMode === 'wholesale' && Number(acc.wholesale_price) > 0) ? 'سعر الجملة' : 'سعر البيع';
  const inCart = cart.find(c => c.id === acc.id && c.type === 'accessory');
  const inCartQty = inCart ? inCart.qty : 0;
  const availableQty = stock - inCartQty;
  // ✅ الكارت ديناميكي: يعرض المتبقّي الفعلي (المخزون − اللي في السلة)
  const stockClass = availableQty <= 3 ? (availableQty <= 0 ? 'out' : 'low') : '';
  const stockText = stock === 0 ? 'نفذ' : `متبقي ${availableQty}`;
  // لو كل الكمية المتاحة دخلت السلة → نخفي الكارت تماماً (يرجع لو اتشال من السلة)
  const hideCard = inCartQty > 0 && availableQty <= 0;

  return `
    <div class="card accessory fade-in" data-id="${acc.id}"${hideCard ? ' style="display:none"' : ''}>
      <div class="card-content">
        <div class="card-header">
          <div class="card-title">${escapeHtml(acc.name) || 'إكسسوار'}${foreignBranchChip(acc)}</div>
          <span class="card-badge badge-accessory">${escapeHtml(acc.category) || 'عام'}</span>
        </div>
        <div class="card-details">
          ${acc.code ? `<span class="card-detail">🏷️ ${escapeHtml(acc.code)}</span>` : ''}
          ${acc.barcode ? `<span class="card-detail">📊 ${escapeHtml(acc.barcode)}</span>` : ''}
          ${acc.supplier_name ? `<span class="card-detail">🏪 ${escapeHtml(acc.supplier_name)}</span>` : ''}
          ${acc.warehouse_name ? `<span class="card-detail">📦 ${escapeHtml(acc.warehouse_name)}</span>` : ''}
        </div>
        <div class="card-price">
          <span class="price-label">${priceLabel}</span>
          <span class="price-value">${fmt(sellPrice)}</span>
        </div>
        <div class="qty-controls">
          <button class="qty-btn" onclick="event.stopPropagation(); changeAccessoryQty(${acc.id}, -1)" ${inCartQty <= 0 ? 'disabled' : ''}>−</button>
          <input type="number" class="qty-input" id="qty-${acc.id}" value="${inCartQty}" min="0" max="${stock}"
                 onclick="event.stopPropagation(); this.select();"
                 onchange="event.stopPropagation(); posQtyTyped('accessory', ${acc.id}, this)"
                 onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
          <button class="qty-btn" onclick="event.stopPropagation(); changeAccessoryQty(${acc.id}, 1)" ${availableQty <= 0 ? 'disabled' : ''}>+</button>
          <span class="stock-info ${stockClass}">${stockText}</span>
        </div>
      </div>
    </div>
  `;
}

// ✅ Track visible count for accessories lazy loading
let accessoriesVisibleCount = 0;

// ✅ Load more accessories (lazy loading)
function loadMoreAccessories() {
  if (!cards) return;
  const nextBatch = accessoriesPool.slice(accessoriesVisibleCount, accessoriesVisibleCount + MAX_VISIBLE_CARDS);

  const loadMoreBtn = cards.querySelector('.load-more-btn');
  if (loadMoreBtn) loadMoreBtn.remove();

  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = nextBatch.map(acc => createAccessoryCardHTML(acc)).join('');
  while (tempDiv.firstChild) {
    cards.appendChild(tempDiv.firstChild);
  }
  accessoriesVisibleCount += nextBatch.length;

  if (accessoriesVisibleCount < accessoriesPool.length) {
    const newBtn = document.createElement('button');
    newBtn.className = 'load-more-btn';
    newBtn.style.cssText = `width:100%;padding:16px 24px;margin-top:12px;background:linear-gradient(135deg,var(--brand) 0%,var(--purple) 100%);border:none;border-radius:12px;color:white;font-size:14px;font-weight:700;cursor:pointer;transition:all .3s ease;display:flex;align-items:center;justify-content:center;gap:8px;`;
    newBtn.innerHTML = `<span>🎧</span> تحميل المزيد (${accessoriesPool.length - accessoriesVisibleCount} إكسسوار إضافي)`;
    newBtn.onclick = () => loadMoreAccessories();
    cards.appendChild(newBtn);
  }
}

// ✅ Update single accessory card (without re-rendering ALL cards)
function updateAccessoryCard(accId) {
  const acc = accessoriesPool.find(a => a.id === accId);
  if (!acc) return;
  const cardEl = cards?.querySelector(`.card.accessory[data-id="${accId}"]`);
  if (!cardEl) return;

  const stock = acc.quantity || 0;
  const inCart = cart.find(c => c.id === accId && c.type === 'accessory');
  const inCartQty = inCart ? inCart.qty : 0;
  const availableQty = stock - inCartQty;
  const stockClass = availableQty <= 3 ? (availableQty <= 0 ? 'out' : 'low') : '';
  const stockText = stock === 0 ? 'نفذ' : `متبقي ${availableQty}`;

  // ✅ إخفاء/إظهار الكارت ديناميكياً حسب المتبقّي
  cardEl.style.display = (inCartQty > 0 && availableQty <= 0) ? 'none' : '';

  const qtyInput = cardEl.querySelector('.qty-input');
  if (qtyInput) qtyInput.value = inCartQty;

  const btns = cardEl.querySelectorAll('.qty-btn');
  if (btns[0]) btns[0].disabled = inCartQty <= 0;
  if (btns[1]) btns[1].disabled = availableQty <= 0;

  const stockInfo = cardEl.querySelector('.stock-info');
  if (stockInfo) {
    stockInfo.textContent = stockText;
    stockInfo.className = `stock-info ${stockClass}`;
  }
}

// Render accessory cards (✅ OPTIMIZED: show first batch only + "Load More")
function renderAccessoryCards(accessories) {
  if (!cards) return;
  
  if (accessories.length === 0) {
    cards.innerHTML = '';
    if (empty) {
      empty.querySelector('.empty-icon').textContent = '🎧';
      empty.querySelector('.empty-text').textContent = 'لا توجد إكسسوارات متاحة';
      empty.style.display = 'block';
    }
    return;
  }
  
  if (empty) empty.style.display = 'none';

  // ✅ عرض أول دفعة فقط (MAX_VISIBLE_CARDS = 100)
  const visibleAccessories = accessories.slice(0, MAX_VISIBLE_CARDS);
  accessoriesVisibleCount = visibleAccessories.length;

  cards.innerHTML = visibleAccessories.map(acc => createAccessoryCardHTML(acc)).join('');

  // ✅ زر "تحميل المزيد" لو فيه أصناف أكتر
  if (accessories.length > MAX_VISIBLE_CARDS) {
    const loadMoreBtn = document.createElement('button');
    loadMoreBtn.className = 'load-more-btn';
    loadMoreBtn.style.cssText = `width:100%;padding:16px 24px;margin-top:12px;background:linear-gradient(135deg,var(--brand) 0%,var(--purple) 100%);border:none;border-radius:12px;color:white;font-size:14px;font-weight:700;cursor:pointer;transition:all .3s ease;display:flex;align-items:center;justify-content:center;gap:8px;`;
    loadMoreBtn.innerHTML = `<span>🎧</span> تحميل المزيد (${accessories.length - MAX_VISIBLE_CARDS} إكسسوار إضافي)`;
    loadMoreBtn.onclick = () => loadMoreAccessories();
    cards.appendChild(loadMoreBtn);
  }

  initCardsEventDelegation();
}

// Change accessory quantity in cart
// `absolute` (اختياري) = الكمية النهائية المطلوبة بدل الفرق. اتضافت عشان
// الكاشير يكتب الكمية بإيده: صنف بيتباع منه 100 قطعة مكانش ينفع غير 100 ضغطة.

// ═══════════════════════════════════════════════════════════════
// ⌨️ كتابة الكمية في الكارت
// ═══════════════════════════════════════════════════════════════
// صنف بيتباع منه 100 قطعة مكانش ينفع غير بـ100 ضغطة على «+».
// الخانة كانت `readonly` — بقت تتكتب، والقيمة بتتقصّ على المخزون بنفس
// منطق الأزرار (نفس الدالة، مش مسار تاني يمكن ينحرف عنها).
function posQtyTyped(kind, id, el) {
  if (!el) return;
  const raw = String(el.value == null ? '' : el.value).trim();
  const val = raw === '' ? 0 : Math.floor(Number(raw));
  if (!Number.isFinite(val) || val < 0) { el.value = 0; return; }
  // الحارس بتاع فرع تاني بيشتغل على الزيادة — بنمرّر delta موجب لما
  // الكمية بتزيد عشان الكتابة ماتعديش من وراه.
  const cur = (cart.find(c => c.id === id && c.type === kind) || {}).qty || 0;
  const delta = val > cur ? 1 : -1;
  if (kind === 'accessory') changeAccessoryQty(id, delta, val);
  else changeRepairPartQty(id, delta, val);
}
window.posQtyTyped = posQtyTyped;

function changeAccessoryQty(accId, delta, absolute) {
  const acc = accessoriesPool.find(a => a.id === accId);
  if (!acc) return;
  // 🏢 مخزون فرع تاني = عرض بس. الرفض على الزيادة بس — لو حاجة زلقت
  //    للسلة بأي طريقة يفضل ينفع يشيلها.
  if (delta > 0 && blockForeignAdd(acc)) return;

  // Get prices (handle different field names) — السعر حسب وضع التسعير (قطاعي/جملة)
  const sellPrice = posUnitPrice(acc, 'accessory');
  const costPrice = acc.purchase_price || acc.cost_price || 0;

  const existingIndex = cart.findIndex(c => c.id === accId && c.type === 'accessory');
  const currentQty = existingIndex >= 0 ? cart[existingIndex].qty : 0;
  const wanted = absolute != null ? Math.floor(Number(absolute) || 0) : currentQty + delta;
  const newQty = Math.max(0, Math.min(acc.quantity, wanted));
  // 🔴 الكتابة بتتقصّ على المخزون زي الأزرار بالظبط — بس **بنقول** إنها
  //    اتقصّت. من غير الرسالة الكاشير يكتب 500 ويشوف 281 ومايعرفش ليه.
  if (absolute != null && wanted > newQty) {
    showToast(`المتاح ${acc.quantity} بس من ${acc.name} — اتسجّل ${newQty}`, 'warning', 2600);
  }

  if (newQty === 0 && existingIndex >= 0) {
    // Remove from cart
    cart.splice(existingIndex, 1);
    SoundFX.play('remove');
  } else if (newQty > 0) {
    if (existingIndex >= 0) {
      // Update quantity — نحافظ على سعر الوحدة الحالي (قد يكون معدّلاً يدوياً)
      const unit = cart[existingIndex].unitPrice != null ? cart[existingIndex].unitPrice : sellPrice;
      cart[existingIndex].qty = newQty;
      cart[existingIndex].price = unit * newQty;
      cart[existingIndex].cost = costPrice * newQty;
    } else {
      // Add to cart
      cart.push({
        id: acc.id,
        type: 'accessory',
        label: acc.name,
        category: acc.category,
        ask: sellPrice,
        price: sellPrice * newQty,
        retailPrice: Number(acc.sell_price || acc.sale_price || 0),
        wholesalePrice: Number(acc.wholesale_price || 0),
        priceOverridden: false,
        cost: costPrice * newQty,
        qty: newQty,
        unitPrice: sellPrice,
        unitCost: costPrice,
        maxStock: acc.quantity
      });
    }
    SoundFX.play('add');
  }
  
  // Update displays
  renderCart();
  // ✅ تحديث card واحد فقط بدل إعادة رسم الـ 3,000 كلهم
  updateAccessoryCard(accId);

  // Show feedback — 📦 بنعرض المتبقي في المخزن بعد اللي في السلة عشان البائع
  //    يعرف فوراً هو فاضل منه كام من غير ما يبص على الكارت
  if (delta > 0 && newQty > currentQty) {
    showToast(`تمت إضافة ${acc.name}${stockLeftSuffix(acc.quantity, newQty)}`, 'success', 2000);
  }
  return newQty > currentQty;
}

// نص «متبقي كذا» اللي بيتحط في إشعار الإضافة.
// stock = رصيد المخزن، inCart = الكمية اللي في السلة دلوقتي.
// نص «متبقي كذا من نفس الموديل» للأجهزة — بيتحسب من نفس تجميع الكروت
// (posGroupDevices): الوحدات اللي لسه في المخزن من نفس الموديل بعد اللي في
// السلة. لو التجميع مقفول كل جهاز كارت لوحده فالنص مالوش معنى وبيرجع فاضي.
function deviceLeftSuffix(device) {
  try {
    if (!posGroupDevicesEnabled() || !device) return '';
    const key = deviceGroupKey(device);
    const left = deviceGroupUnits(key).filter(u => !cart.some(c => c.id === u.id && c.type !== 'accessory' && c.type !== 'repair_part')).length;
    if (left === 0) return ' — ⚠️ آخر قطعة من الموديل ده';
    if (left <= 3) return ` — ⚠️ متبقي ${left} بس من نفس الموديل`;
    return ` — متبقي ${left} من نفس الموديل`;
  } catch (e) { return ''; }
}

function stockLeftSuffix(stock, inCart) {
  const total = Number(stock) || 0;
  const left = Math.max(0, total - (Number(inCart) || 0));
  if (left === 0) return ' — ⚠️ آخر كمية في المخزن';
  if (left <= 3) return ` — ⚠️ متبقي ${left} بس`;
  return ` — متبقي ${left}`;
}

// 💳 رصيد العميل المختار (اللي عليه) قبل البيعة الحالية — بيتطبع في آخر
//    الفاتورة كتذكير «إجمالي المستحق عليك». صفر لو مفيش عميل أو مش مديون.
function posSelectedClientPrevBalance() {
  try {
    if (!selectedClientId) return 0;
    const c = (clientsList || []).find(x => Number(x.id) === Number(selectedClientId))
      || (clientsListForPOS || []).find(x => Number(x.id) === Number(selectedClientId));
    return Math.max(0, Number(c?.balance) || 0);
  } catch (e) { return 0; }
}

// 📦 تاج «متبقي كذا» اللي بيتحط جوه صف السلة (renderCartMini) — بيتحسب من
//    رصيد الـpool الحي (لو الصنف لسه فيه) وإلا من maxStock اللي اتسجل وقت الإضافة.
//    للأجهزة: عدد الوحدات اللي لسه في المخزن من نفس الموديل (لما التجميع شغّال بس).
function cartStockLeftTag(item) {
  try {
    let left;
    let label;
    if (item.type === 'accessory') {
      const acc = accessoriesPool.find(a => a.id === item.id);
      const total = acc ? (Number(acc.quantity) || 0) : (Number(item.maxStock) || 0);
      left = Math.max(0, total - (Number(item.qty) || 0));
      label = left === 0 ? 'آخر كمية' : `متبقي ${left}`;
    } else if (item.type === 'repair_part') {
      const part = repairPartsPool.find(p => p.id === item.id);
      const total = part ? sellablePartStock(part) : (Number(item.maxStock) || 0);
      left = Math.max(0, total - (Number(item.qty) || 0));
      label = left === 0 ? 'آخر كمية' : `متبقي ${left}`;
    } else {
      if (!posGroupDevicesEnabled()) return '';
      const device = pool.find(d => d.id === item.id);
      if (!device) return '';
      left = deviceGroupUnits(deviceGroupKey(device))
        .filter(u => !cart.some(c => c.id === u.id && c.type !== 'accessory' && c.type !== 'repair_part')).length;
      label = left === 0 ? 'آخر قطعة من الموديل' : `متبقي ${left} من الموديل`;
    }
    const cls = left === 0 ? ' is-out' : (left <= 3 ? ' is-low' : '');
    return `<span class="cart-item-mini-detail-tag cart-left-tag${cls}" title="المتبقي في المخزن بعد اللي في السلة">📦 ${label}</span>`;
  } catch (e) {
    return '';
  }
}

// Update devices count
function updateDevicesCount(count) {
  const countEl = document.getElementById('devicesCount');
  if (countEl) countEl.textContent = count;
}

// ═══════════════════════════════════════════════════════════════
// 🔧 REPAIR PARTS - قطع الغيار
// ═══════════════════════════════════════════════════════════════

// Load repair parts count for tab badge (lightweight - count only)
async function loadRepairPartsCount() {
  try {
    await loadPosMainWarehouses();
    // ✅ استخدام count_only للسرعة - بدل ما يجيب كل الـ 2000+ صنف يجيب رقم واحد بس
    let url = 'elos-db://repair-parts?count_only=true';
    if (posMainWarehouses.repairPartsId) {
      url += `&warehouse_id=${posMainWarehouses.repairPartsId}`;
    }
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const countEl = document.getElementById('repairPartsCount');
      if (countEl) countEl.textContent = data.count || 0;
    }
  } catch (error) {
    Logger.error('Error loading repair parts count:', error);
  }
}

// Search repair parts (server-side filtering for speed)
async function searchRepairParts() {
  if (isLoading) return;
  isLoading = true;

  // Loading states
  UILoader.inputLoading(q, true);
  UILoader.buttonLoading(btnFind, true);
  showSearchLoading();

  const searchTerm = (q?.value || '').trim();
  const categoryFilter = document.getElementById('repairPartCategory')?.value || '';

  try {
    await loadPosMainWarehouses();

    // ✅ بناء URL مع search parameters - الفلترة من السيرفر مباشرة
    let url = 'elos-db://repair-parts';
    const params = new URLSearchParams();
    if (searchTerm) {
      params.set('search', searchTerm);
      // ✅ عند البحث: نجيب من كل المخازن (رئيسية + تخزينية)
      params.set('all', 'true');
    } else {
      // ✅ بدون بحث = أول تحميل → نجيب أول 200 بس عشان السرعة من المخزن الرئيسي
      params.set('limit', '200');
      if (posMainWarehouses.repairPartsId) params.set('warehouse_id', posMainWarehouses.repairPartsId);
    }
    const queryStr = params.toString();
    if (queryStr) url += '?' + queryStr;

    const res = await fetch(url);
    if (!res.ok) throw new Error(await res.text());

    const data = await res.json();
    let parts = Array.isArray(data) ? data : (data.parts || []);

    // Filter only in-stock items — المتاح للبيع (المخزون − المحجوز لتذاكر)
    parts = parts.filter(p => sellablePartStock(p) > 0);

    // ✅ تحديث فئات الدروب داون من البيانات الحقيقية (مره واحده عند أول تحميل)
    const rpCategoryEl = document.getElementById('repairPartCategory');
    if (rpCategoryEl && rpCategoryEl.options.length <= 1) {
      const categories = [...new Set(parts.map(p => p.category).filter(Boolean))].sort();
      categories.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        rpCategoryEl.appendChild(opt);
      });
    }

    // Filter by category (client-side - lightweight since data is already filtered)
    if (categoryFilter) {
      parts = parts.filter(p =>
        (p.category || '').toLowerCase() === categoryFilter.toLowerCase()
      );
    }

    // Sort by sales_count (most sold first)
    parts.sort((a, b) => (b.sales_count || 0) - (a.sales_count || 0));

    repairPartsPool = parts;

    // Update KPIs — مع بحث/فلتر العدّاد يعكس النتيجة مش المخزن كله
    updateRepairPartsKPIs(parts, { filtered: !!(searchTerm || categoryFilter) });

    // Render cards
    renderRepairPartCards(parts);

  } catch (error) {
    Logger.error('Search repair parts error:', error);
    showToast('خطأ في تحميل قطع الغيار', 'error');
  } finally {
    hideSearchLoading();
    UILoader.inputLoading(q, false);
    UILoader.buttonLoading(btnFind, false);
    isLoading = false;
  }
}

// Update KPIs for repair parts (✅ يجيب الإحصائيات الحقيقية من السيرفر)
// 🔎 مع بحث أو فلتر فئة: «متاح للبيع» = مجموع المتاح للبيع في النتيجة (نفس إصلاح الإكسسوارات)
async function updateRepairPartsKPIs(parts, opts) {
  if (opts && opts.filtered) {
    const totalItems = parts.reduce((sum, p) => sum + (typeof sellablePartStock === 'function' ? sellablePartStock(p) : (p.qty || p.quantity || 0)), 0);
    const avgPrice = parts.length ? parts.reduce((sum, p) => sum + (p.sell_price || 0), 0) / parts.length : 0;
    if (kAvail) { kAvail.textContent = totalItems; kAvail.title = `نتيجة البحث/الفلتر: ${parts.length} صنف`; }
    if (kAvgAsk) kAvgAsk.textContent = fmt(avgPrice);
    const countEl = document.getElementById('repairPartsCount');
    if (countEl) countEl.textContent = parts.length;
    return;
  }
  if (kAvail) kAvail.title = '';
  try {
    let statsUrl = 'elos-db://repair-parts?stats=true';
    if (posMainWarehouses.repairPartsId) statsUrl += `&warehouse_id=${posMainWarehouses.repairPartsId}`;
    const statsRes = await fetch(statsUrl);
    if (statsRes.ok) {
      const stats = await statsRes.json();
      if (kAvail) kAvail.textContent = stats.totalQty || 0;
      if (kAvgAsk) kAvgAsk.textContent = fmt(stats.avgPrice || 0);
      const countEl = document.getElementById('repairPartsCount');
      if (countEl) countEl.textContent = stats.itemCount || 0;
      return;
    }
  } catch (e) {
    Logger.error('Error loading repair parts stats:', e);
  }
  // Fallback
  const totalItems = parts.reduce((sum, p) => sum + (p.qty || p.quantity || 0), 0);
  const avgPrice = parts.length > 0
    ? parts.reduce((sum, p) => sum + (p.sell_price || 0), 0) / parts.length
    : 0;
  if (kAvail) kAvail.textContent = totalItems;
  if (kAvgAsk) kAvgAsk.textContent = fmt(avgPrice);
  const countEl = document.getElementById('repairPartsCount');
  if (countEl) countEl.textContent = parts.length;
}

// 🔒 المتاح للبيع من قطعة غيار = المخزون − المحجوز لتذاكر الصيانة.
//    الحجز مابينقصش `qty` (بيتخصم عند الاستهلاك)، فالاعتماد على `qty` كان
//    بيخلّي نقطة البيع تبيع قطعة الفني حاجزها لتذكرة شغال عليها. السيرفر
//    بيرفض برضه — ده بس عشان الكاشير يشوف الحقيقة قبل ما يحاول.
function sellablePartStock(part) {
  return (part.qty ?? part.quantity ?? 0) - (Number(part.reserved_qty) || 0);
}

// ✅ Helper: create single repair part card HTML
function createRepairPartCardHTML(part) {
  const stock = sellablePartStock(part);
  const reservedQty = Number(part.reserved_qty) || 0;
  const sellPrice = posUnitPrice(part, 'repair_part');
  const priceLabel = (posPriceMode === 'wholesale' && Number(part.wholesale_price) > 0) ? 'سعر الجملة' : 'سعر البيع';
  const inCart = cart.find(c => c.id === part.id && c.type === 'repair_part');
  const inCartQty = inCart ? inCart.qty : 0;
  const availableQty = stock - inCartQty;
  // ✅ الكارت ديناميكي: يعرض المتبقّي الفعلي (المتاح للبيع − اللي في السلة)
  const stockClass = availableQty <= (part.min_qty || 3) ? (availableQty <= 0 ? 'out' : 'low') : '';
  const stockText = (stock <= 0 ? 'نفذ' : `متبقي ${availableQty}`) + (reservedQty > 0 ? ` · 🔒 ${reservedQty} محجوز` : '');
  const hideCard = inCartQty > 0 && availableQty <= 0;

  return `
    <div class="card repair-part fade-in" data-id="${part.id}"${hideCard ? ' style="display:none"' : ''}>
      <div class="card-content">
        <div class="card-header">
          <div class="card-title">${escapeHtml(part.name) || 'قطعة غيار'}${foreignBranchChip(part)}</div>
          <span class="card-badge badge-repair-part">${escapeHtml(part.category) || 'عام'}</span>
        </div>
        <div class="card-details">
          ${part.sku ? `<span class="card-detail">🏷️ ${escapeHtml(part.sku)}</span>` : ''}
          ${part.barcode ? `<span class="card-detail">📊 ${escapeHtml(part.barcode)}</span>` : ''}
          ${part.notes ? `<span class="card-detail">📝 ${escapeHtml(part.notes)}</span>` : ''}
          ${part.warehouse_name ? `<span class="card-detail">📦 ${escapeHtml(part.warehouse_name)}</span>` : ''}
        </div>
        <div class="card-price">
          <span class="price-label">${priceLabel}</span>
          <span class="price-value">${fmt(sellPrice)}</span>
        </div>
        <div class="qty-controls">
          <button class="qty-btn" onclick="event.stopPropagation(); changeRepairPartQty(${part.id}, -1)" ${inCartQty <= 0 ? 'disabled' : ''}>−</button>
          <input type="number" class="qty-input" id="qty-rp-${part.id}" value="${inCartQty}" min="0" max="${stock}"
                 onclick="event.stopPropagation(); this.select();"
                 onchange="event.stopPropagation(); posQtyTyped('repair_part', ${part.id}, this)"
                 onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur();}">
          <button class="qty-btn" onclick="event.stopPropagation(); changeRepairPartQty(${part.id}, 1)" ${availableQty <= 0 ? 'disabled' : ''}>+</button>
          <span class="stock-info ${stockClass}">${stockText}</span>
        </div>
      </div>
    </div>
  `;
}

// ✅ Track visible count for repair parts lazy loading
let repairPartsVisibleCount = 0;

// Render repair part cards (✅ OPTIMIZED: show first batch only + "Load More")
function renderRepairPartCards(parts) {
  if (!cards) return;

  if (parts.length === 0) {
    cards.innerHTML = '';
    if (empty) {
      empty.querySelector('.empty-icon').innerHTML = '<i data-lucide="wrench" style="width:64px;height:64px;color:var(--text-muted);"></i>';
      empty.querySelector('.empty-text').textContent = 'لا توجد قطع غيار متاحة';
      empty.style.display = 'block';
      lucide?.createIcons();
    }
    return;
  }

  if (empty) empty.style.display = 'none';

  // ✅ عرض أول دفعة فقط (MAX_VISIBLE_CARDS = 100)
  const visibleParts = parts.slice(0, MAX_VISIBLE_CARDS);
  repairPartsVisibleCount = visibleParts.length;

  cards.innerHTML = visibleParts.map(part => createRepairPartCardHTML(part)).join('');

  // ✅ زر "تحميل المزيد" لو فيه أصناف أكتر
  if (parts.length > MAX_VISIBLE_CARDS) {
    const loadMoreBtn = document.createElement('button');
    loadMoreBtn.className = 'load-more-btn';
    loadMoreBtn.style.cssText = `width:100%;padding:16px 24px;margin-top:12px;background:linear-gradient(135deg,var(--brand) 0%,var(--purple) 100%);border:none;border-radius:12px;color:white;font-size:14px;font-weight:700;cursor:pointer;transition:all .3s ease;display:flex;align-items:center;justify-content:center;gap:8px;`;
    loadMoreBtn.innerHTML = `<span>🔧</span> تحميل المزيد (${parts.length - MAX_VISIBLE_CARDS} قطعة إضافية)`;
    loadMoreBtn.onclick = () => loadMoreRepairParts();
    cards.appendChild(loadMoreBtn);
  }

  initCardsEventDelegation();
}

// ✅ Load more repair parts (lazy loading)
function loadMoreRepairParts() {
  if (!cards) return;
  const nextBatch = repairPartsPool.slice(repairPartsVisibleCount, repairPartsVisibleCount + MAX_VISIBLE_CARDS);

  // Remove old load more button
  const loadMoreBtn = cards.querySelector('.load-more-btn');
  if (loadMoreBtn) loadMoreBtn.remove();

  // Append new cards
  const tempDiv = document.createElement('div');
  tempDiv.innerHTML = nextBatch.map(part => createRepairPartCardHTML(part)).join('');
  while (tempDiv.firstChild) {
    cards.appendChild(tempDiv.firstChild);
  }
  repairPartsVisibleCount += nextBatch.length;

  // Add new load more button if needed
  if (repairPartsVisibleCount < repairPartsPool.length) {
    const newBtn = document.createElement('button');
    newBtn.className = 'load-more-btn';
    newBtn.style.cssText = `width:100%;padding:16px 24px;margin-top:12px;background:linear-gradient(135deg,var(--brand) 0%,var(--purple) 100%);border:none;border-radius:12px;color:white;font-size:14px;font-weight:700;cursor:pointer;transition:all .3s ease;display:flex;align-items:center;justify-content:center;gap:8px;`;
    newBtn.innerHTML = `<span>🔧</span> تحميل المزيد (${repairPartsPool.length - repairPartsVisibleCount} قطعة إضافية)`;
    newBtn.onclick = () => loadMoreRepairParts();
    cards.appendChild(newBtn);
  }
}

// ✅ Update single repair part card (without re-rendering ALL cards)
function updateRepairPartCard(partId) {
  const part = repairPartsPool.find(p => p.id === partId);
  if (!part) return;
  const cardEl = cards?.querySelector(`.card.repair-part[data-id="${partId}"]`);
  if (!cardEl) return; // Card not visible (not loaded yet)

  const stock = sellablePartStock(part);
  const reservedQty = Number(part.reserved_qty) || 0;
  const inCart = cart.find(c => c.id === partId && c.type === 'repair_part');
  const inCartQty = inCart ? inCart.qty : 0;
  const availableQty = stock - inCartQty;
  const stockClass = availableQty <= (part.min_qty || 3) ? (availableQty <= 0 ? 'out' : 'low') : '';
  const stockText = (stock <= 0 ? 'نفذ' : `متبقي ${availableQty}`) + (reservedQty > 0 ? ` · 🔒 ${reservedQty} محجوز` : '');

  // ✅ إخفاء/إظهار الكارت ديناميكياً حسب المتبقّي
  cardEl.style.display = (inCartQty > 0 && availableQty <= 0) ? 'none' : '';

  // Update qty input
  const qtyInput = cardEl.querySelector('.qty-input');
  if (qtyInput) qtyInput.value = inCartQty;

  // Update buttons disabled state
  const btns = cardEl.querySelectorAll('.qty-btn');
  if (btns[0]) btns[0].disabled = inCartQty <= 0;
  if (btns[1]) btns[1].disabled = availableQty <= 0;

  // Update stock info
  const stockInfo = cardEl.querySelector('.stock-info');
  if (stockInfo) {
    stockInfo.textContent = stockText;
    stockInfo.className = `stock-info ${stockClass}`;
  }
}

// Change repair part quantity in cart
// نفس فكرة الإكسسوار — `absolute` = كمية نهائية مكتوبة بإيد المستخدم
function changeRepairPartQty(partId, delta, absolute) {
  const part = repairPartsPool.find(p => p.id === partId);
  if (!part) return;
  // 🏢 مخزون فرع تاني = عرض بس (الرفض على الزيادة بس — زي الإكسسوار)
  if (delta > 0 && blockForeignAdd(part)) return;

  const sellPrice = posUnitPrice(part, 'repair_part');
  const costPrice = part.unit_cost || 0;
  const stock = sellablePartStock(part);

  const existingIndex = cart.findIndex(c => c.id === partId && c.type === 'repair_part');
  const currentQty = existingIndex >= 0 ? cart[existingIndex].qty : 0;
  const wantedRp = absolute != null ? Math.floor(Number(absolute) || 0) : currentQty + delta;
  const newQty = Math.max(0, Math.min(stock, wantedRp));
  if (absolute != null && wantedRp > newQty) {
    showToast(`المتاح للبيع ${stock} بس من ${part.name} — اتسجّل ${newQty}`, 'warning', 2600);
  }

  if (newQty === 0 && existingIndex >= 0) {
    // Remove from cart
    cart.splice(existingIndex, 1);
    SoundFX.play('remove');
  } else if (newQty > 0) {
    if (existingIndex >= 0) {
      // Update quantity — نحافظ على سعر الوحدة الحالي (قد يكون معدّلاً يدوياً)
      const unit = cart[existingIndex].unitPrice != null ? cart[existingIndex].unitPrice : sellPrice;
      cart[existingIndex].qty = newQty;
      cart[existingIndex].price = unit * newQty;
      cart[existingIndex].cost = costPrice * newQty;
    } else {
      // Add to cart
      cart.push({
        id: part.id,
        type: 'repair_part',
        label: part.name,
        category: part.category,
        sku: part.sku,
        ask: sellPrice,
        price: sellPrice * newQty,
        retailPrice: Number(part.sell_price || 0),
        wholesalePrice: Number(part.wholesale_price || 0),
        priceOverridden: false,
        cost: costPrice * newQty,
        qty: newQty,
        unitPrice: sellPrice,
        unitCost: costPrice,
        maxStock: stock,
        discount: 0
      });
    }
    SoundFX.play('add');
  }

  // Update displays
  renderCart();
  // ✅ تحديث card واحد فقط بدل إعادة رسم الـ 12,000 كلهم
  updateRepairPartCard(partId);

  // Show feedback — مع المتبقي في المخزن (زي الإكسسوار)
  if (delta > 0 && newQty > currentQty) {
    showToast(`تمت إضافة ${part.name}${stockLeftSuffix(stock, newQty)}`, 'success', 2000);
  }
  return newQty > currentQty;
}

// ═══════════════════════════════════════════════════════════════
// 💰 CASH DRAWER - DEPOSIT / WITHDRAW SYSTEM
// ═══════════════════════════════════════════════════════════════
// Note: السحب والإيداع يتسجلوا مؤقتاً في localStorage
// وبعد تقفيل الشفت بيتسجلوا في الخزينة

// Local storage key for shift transactions - PER USER
// ✅ v1.2.3: دعم درج كاش منفصل لكل مستخدم
function getShiftTxKey() {
  const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const userId = currentUser?.id || 'unknown';
  return `pos_shift_transactions_user_${userId}`;
}

// Get current shift transactions from localStorage
// ✅ PATCH 3: Use SessionCache for in-memory caching
function getShiftTransactions() {
  try {
    const SHIFT_TX_KEY = getShiftTxKey();
    const cached = SessionCache.get(SHIFT_TX_KEY);
    if (cached !== null) {
      return cached;
    }
    // Fallback to localStorage if not in cache
    const value = localStorage.getItem(SHIFT_TX_KEY);
    if (value !== null) {
      const parsed = JSON.parse(value);
      SessionCache._cache.set(SHIFT_TX_KEY, parsed); // Cache it
      return parsed;
    }
    return [];
  } catch {
    return [];
  }
}

// Save shift transactions to localStorage
// ✅ FIX: كتابة فورية لـ localStorage (مش deferred) — الـ shift transactions مهمة جداً ومنقدرش نخسرها
function saveShiftTransactions(transactions) {
  const SHIFT_TX_KEY = getShiftTxKey();
  SessionCache._cache.set(SHIFT_TX_KEY, transactions);
  try {
    localStorage.setItem(SHIFT_TX_KEY, JSON.stringify(transactions));
  } catch (e) {
    Logger.error('Failed to save shift transactions to localStorage:', e);
  }
}

// Clear shift transactions (after closing)
function clearShiftTransactions() {
  const SHIFT_TX_KEY = getShiftTxKey();
  SessionCache.clear(SHIFT_TX_KEY);
}

// Quick Amount Helpers
function setQuickAmount(inputId, amount) {
  const input = document.getElementById(inputId);
  if (input) {
    input.value = amount;
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function addQuickAmount(inputId, amount) {
  const input = document.getElementById(inputId);
  if (input) {
    const currentValue = Number(input.value) || 0;
    input.value = currentValue + amount;
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

// Open Deposit Modal
function openCashDepositModal() {
  // إغلاق أي مودالات مفتوحة أولاً (ما عدا cash drawer)
  ModalSystem.closeAll('cashDepositModal');

  document.getElementById('cashDepositModal').classList.add('show');
  document.getElementById('depositAmount').value = '';
  document.getElementById('depositCategory').value = 'ربح صافي'; // القيمة الافتراضية الجديدة
  document.getElementById('depositDescription').value = '';
  setTimeout(() => document.getElementById('depositAmount').focus(), 100);
}

// Close Deposit Modal
function closeCashDepositModal() {
  document.getElementById('cashDepositModal').classList.remove('show');
}

// Confirm Deposit - يحفظ مؤقتاً في localStorage
async function confirmCashDeposit() {
  const amount = Number(document.getElementById('depositAmount').value || 0);
  const category = document.getElementById('depositCategory').value;
  const description = document.getElementById('depositDescription').value.trim();
  
  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('depositAmount').focus();
    return;
  }
  
  // ✅ FIX: تحديد المحفظة الافتراضية للكاش
  const defaultCashWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);
  const depositWalletId = defaultCashWallet?.id || null;

  // ✅ تسجيل فوري في cash_ledger مع wallet_type و wallet_id
  let savedToDb = false;
  try {
    const res = await fetch('elos-db://cash-ledger', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'in', amount, ref: 'deposit', wallet_type: 'cash', wallet_id: depositWalletId, note: description || category })
    });
    const result = JSON.parse(await res.text());
    if (result.ok) { savedToDb = true; SmartCache.invalidate(); }
  } catch (e) { console.warn('[POS] Failed to record deposit in cash_ledger:', e); }

  // Save to localStorage
  const transactions = getShiftTransactions();
  transactions.push({
    id: Date.now(),
    type: 'deposit',
    wallet: 'cash',
    wallet_id: depositWalletId,
    amount: amount,
    category: category,
    description: description || category,
    created_at: new Date().toISOString(),
    savedToDb: savedToDb,
  });
  saveShiftTransactions(transactions);

  // Close modal
  closeCashDepositModal();

  // Refresh cash drawer display
  await loadCashDrawerData();

  // Show success
  SoundFX.play('success');
  showToast(`✅ تم إضافة إيداع ${fmt(amount)} ج.م (سيُسجل في الخزينة عند التقفيل)`, 'success', 4000);
}

// ═══════════════════════════════════════
// 🤝 سلفة موظف من درج الكاش
// (متاحة من مودال المصروف العام + مودال سحب المحفظة)
// ═══════════════════════════════════════
let _drawerEmployeesCache = null; // كاش لقائمة الموظفين النشطين

async function loadDrawerEmployeesInto(selectId) {
  const select = document.getElementById(selectId);
  if (!select) return;
  try {
    if (!_drawerEmployeesCache) {
      // employees-basic (أسماء بس) مش employees الكامل — الكامل admin-only
      // لأنه بيرجّع المرتبات والعمولات، وده كان بيخلي القائمة فاضية للكاشير
      const res = await fetch('elos-db://employees-basic');
      const data = await res.json();
      if (!res.ok || !Array.isArray(data)) {
        // مانكاشش الخطأ — نسيب المحاولة الجاية تعيد التحميل
        Logger.error('[POS] employees-basic failed:', data?.error || res.status);
        select.innerHTML = '<option value="">تعذّر تحميل الموظفين</option>';
        return;
      }
      _drawerEmployeesCache = data;
    }
    if (_drawerEmployeesCache.length === 0) {
      select.innerHTML = '<option value="">لا يوجد موظفين نشطين</option>';
      return;
    }
    select.innerHTML = '<option value="">-- اختر الموظف --</option>' +
      _drawerEmployeesCache.map(e => `<option value="${e.id}">${escapeHtml(e.name)}</option>`).join('');
  } catch (err) {
    Logger.error('[POS] Failed to load employees for advance:', err);
    select.innerHTML = '<option value="">تعذّر تحميل الموظفين</option>';
  }
}

// إظهار/إخفاء اختيار الموظف حسب النوع المختار (يخدم المودالين)
function _toggleAdvanceEmployeeGroup(categorySelectId, groupId, employeeSelectId) {
  const category = document.getElementById(categorySelectId)?.value;
  const group = document.getElementById(groupId);
  if (!group) return;
  if (category === 'سلفة موظف') {
    group.style.display = '';
    loadDrawerEmployeesInto(employeeSelectId); // تحميل lazy (بكاش)
  } else {
    group.style.display = 'none';
  }
}

function onWithdrawCategoryChange() {
  _toggleAdvanceEmployeeGroup('withdrawCategory', 'withdrawEmployeeGroup', 'withdrawEmployee');
}

// ═══════════════════════════════════════
// 🎯 شريط تقدم التارجت الشهري للبائع
// (قيمة مبيعات فقط — مفيش أي أرقام أرباح، فآمن مع توجل إخفاء الأرباح)
// ═══════════════════════════════════════
async function loadPosTargetBar() {
  const bar = document.getElementById('posTargetBar');
  if (!bar) return;
  try {
    const res = await fetch('elos-db://my-sales-target');
    if (!res.ok) { bar.style.display = 'none'; return; }
    const t = await res.json();
    if (!(t.target > 0)) { bar.style.display = 'none'; return; }
    const pct = Math.max(0, Math.min(100, t.pct || 0));
    document.getElementById('posTargetText').textContent =
      `${fmt(t.achieved)} / ${fmt(t.target)} ج.م (${t.pct}%)${t.pct >= 100 ? ' 🏆' : ''}`;
    const fill = document.getElementById('posTargetFill');
    fill.style.width = pct + '%';
    // فوق 100% → الشريط دهبي احتفالي
    fill.style.background = t.pct >= 100
      ? 'linear-gradient(90deg,#f59e0b,#fbbf24)'
      : 'linear-gradient(90deg,#3b82f6,#10b981)';
    bar.style.display = '';
  } catch (e) {
    bar.style.display = 'none';
  }
}
document.addEventListener('DOMContentLoaded', () => { setTimeout(loadPosTargetBar, 800); });

function onWalletTxCategoryChange() {
  _toggleAdvanceEmployeeGroup('walletTxCategory', 'walletTxEmployeeGroup', 'walletTxEmployee');
}

// 🤝 القلب المشترك لصرف السلفة من الدرج (المودالين بيستخدموه)
// السيرفر بيسجل employee_advances (تتخصم من المرتب) + cash_ledger (خروج الفلوس من الدرج)
// في معاملة واحدة — والسحب بيترحّل للخزنة عادي مع تقفيل الشفت.
// بيرجّع true لو الصرف تم (عشان الكولر يقفل المودال ويحدّث العرض).
// 🔐 مودال بيانات المدير لتجاوز كاب مسحوبات الموظف — بيرجع {username, password} أو null.
// التحقق الفعلي سيرفر-سايد مع طلب الصرف نفسه (نفس نمط employees.js promptAdminAuth).
function promptCapAdminAuth(title, subtitle) {
  return new Promise((resolve) => {
    document.getElementById('capAdminAuthOverlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'capAdminAuthOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;backdrop-filter:blur(4px);';
    const inpStyle = 'width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-family:inherit;';
    overlay.innerHTML = `
      <div style="background:var(--card,#1e293b);border:1px solid var(--border,#334155);border-radius:16px;max-width:400px;width:90%;box-shadow:0 20px 60px rgba(0,0,0,0.5);">
        <div style="padding:20px 24px 8px;text-align:center;">
          <div style="font-size:36px;margin-bottom:6px;">🔐</div>
          <h3 style="font-size:15px;font-weight:700;color:var(--text-primary,#f1f5f9);margin:0;">${title || 'تصريح المدير مطلوب'}</h3>
          <p style="font-size:12px;color:var(--text-secondary,#94a3b8);margin:6px 0 0;">${subtitle || ''}</p>
        </div>
        <div style="padding:8px 24px;display:grid;gap:10px;">
          <input id="posCapAdminUser" placeholder="اسم مستخدم المدير" style="${inpStyle}" autocomplete="off">
          <input id="posCapAdminPass" type="password" placeholder="كلمة المرور" style="${inpStyle}" autocomplete="off">
        </div>
        <div style="padding:14px 24px 20px;display:flex;gap:10px;">
          <button id="posCapAdminCancel" style="flex:1;padding:12px;border-radius:10px;border:1px solid var(--border,#334155);background:var(--bg-secondary,#151921);color:var(--text-primary,#f1f5f9);font-size:14px;font-weight:600;cursor:pointer;font-family:inherit;">إلغاء</button>
          <button id="posCapAdminOk" style="flex:1;padding:12px;border-radius:10px;border:none;background:linear-gradient(135deg,#f59e0b,#d97706);color:#fff;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;">🔓 تجاوز الحد</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const done = (val) => { overlay.remove(); resolve(val); };
    overlay.addEventListener('click', e => { if (e.target === overlay) done(null); });
    overlay.querySelector('#posCapAdminCancel').onclick = () => done(null);
    overlay.querySelector('#posCapAdminOk').onclick = () => {
      const username = document.getElementById('posCapAdminUser').value.trim();
      const password = document.getElementById('posCapAdminPass').value;
      if (!username || !password) { showToast('أدخل اسم المستخدم وكلمة المرور', 'error'); return; }
      done({ username, password });
    };
    overlay.querySelector('#posCapAdminPass').addEventListener('keydown', e => { if (e.key === 'Enter') overlay.querySelector('#posCapAdminOk').click(); });
    setTimeout(() => document.getElementById('posCapAdminUser')?.focus(), 50);
  });
}

async function disburseEmployeeAdvanceFromDrawer({ empId, empName, amount, description, walletId, walletType = 'cash', skipBalanceCheck = false }) {
  // فحص رصيد المحفظة (لو الكولر مش فاحص قبل كده)
  if (!skipBalanceCheck && walletId) {
    try {
      const balRes = await fetch(`elos-db://check-wallet-balance?wallet_id=${walletId}&amount=${amount}`);
      const balData = await balRes.json();
      if (!balData.sufficient) {
        const confirmed = await showConfirm(
          `رصيد المحفظة الفعلي: ${fmt(balData.balance)} ج.م\nمبلغ السلفة: ${fmt(amount)} ج.م\nعجز: ${fmt(balData.shortfall)} ج.م\n\nمتأكد من الصرف؟`,
          'صرف برضو', 'إلغاء', 'warning'
        );
        if (!confirmed) return false;
      }
    } catch (e) {
      Logger.warn('[ADVANCE] Failed to check wallet balance:', e);
    }
  }

  // تأكيد صريح — سلفة مش مصروف عادي (بتتخصم من مرتب الموظف)
  const ok = await showConfirm(
    `صرف سلفة ${fmt(amount)} ج.م للموظف "${empName}"؟\n\nهتتسجل على الموظف وتتخصم من مرتبه.`,
    'صرف السلفة', 'إلغاء', 'warning'
  );
  if (!ok) return false;

  let advanceId = null;
  try {
    const advPayload = { employee_id: empId, amount, note: description, wallet_id: walletId, wallet_type: walletType };
    const res = await fetch('elos-db://drawer-employee-advance', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(advPayload)
    });
    let result = JSON.parse(await res.text());

    // 💵 كاب المسحوبات: الموظف استنفد راتب الشهر — نطلب بيانات admin للتجاوز
    // (التحقق سيرفر-سايد مع إعادة الطلب — مفيش ثقة في فلاج من الواجهة)
    if (!result.ok && result.code === 'SALARY_EXHAUSTED') {
      const creds = await promptCapAdminAuth(
        `المتاح لـ ${empName} من راتب الشهر: ${fmt(result.available || 0)} ج.م فقط`,
        `المطلوب صرفه ${fmt(amount)} ج.م — أدخل بيانات المدير للتجاوز`
      );
      if (!creds) {
        showToast('⚠️ اتلغت السلفة — الموظف استنفد راتب الشهر', 'warning', 4000);
        return false;
      }
      const res2 = await fetch('elos-db://drawer-employee-advance', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...advPayload, admin_override: true, admin_username: creds.username, admin_password: creds.password })
      });
      result = JSON.parse(await res2.text());
    }

    if (!result.ok) {
      showToast(`❌ ${result.error || 'فشل صرف السلفة'}`, 'error', 4000);
      return false;
    }
    advanceId = result.id;
    SmartCache.invalidate();
  } catch (e) {
    Logger.error('[ADVANCE] Failed to record drawer advance:', e);
    showToast('❌ فشل صرف السلفة — تأكد من الاتصال وحاول تاني', 'error', 4000);
    return false;
  }

  // تسجيل في حركات الشفت (localStorage) — بنفس شكل السحب العادي عشان
  // تظهر في قائمة المسحوبات وتترحّل للخزنة بفئتها عند التقفيل
  const transactions = getShiftTransactions();
  transactions.push({
    id: Date.now(),
    type: 'withdraw',
    wallet: walletType,
    wallet_id: walletId,
    amount: amount,
    category: 'سلفة موظف',
    description: `${empName}${description ? ' — ' + description : ''}`,
    reference_type: 'advance',
    reference_id: advanceId,
    created_at: new Date().toISOString(),
    savedToDb: true, // السيرفر سجّلها في cash_ledger جوه المعاملة
  });
  saveShiftTransactions(transactions);

  SoundFX.play('success');
  showToast(`✅ تم صرف سلفة ${fmt(amount)} ج.م للموظف ${empName} (هتتخصم من مرتبه)`, 'success', 4500);
  return true;
}

// Open Withdraw Modal
function openCashWithdrawModal() {
  // إغلاق أي مودالات مفتوحة أولاً (ما عدا cash drawer)
  ModalSystem.closeAll('cashWithdrawModal');

  document.getElementById('cashWithdrawModal').classList.add('show');
  document.getElementById('withdrawAmount').value = '';
  document.getElementById('withdrawCategory').value = 'أكل ومشروبات'; // الخيار الأول في القائمة الجديدة
  document.getElementById('withdrawDescription').value = '';
  // 🤝 إخفاء اختيار الموظف (الافتراضي مش سلفة) + ربط الـlistener مرة واحدة
  const catSelect = document.getElementById('withdrawCategory');
  if (catSelect && !catSelect._advanceListenerBound) {
    catSelect.addEventListener('change', onWithdrawCategoryChange);
    catSelect._advanceListenerBound = true;
  }
  onWithdrawCategoryChange();
  setTimeout(() => document.getElementById('withdrawAmount').focus(), 100);
}

// Close Withdraw Modal
function closeCashWithdrawModal() {
  document.getElementById('cashWithdrawModal').classList.remove('show');
}

// Confirm Withdraw - يحفظ في localStorage + cash_ledger
async function confirmCashWithdraw() {
  const amount = Number(document.getElementById('withdrawAmount').value || 0);
  const category = document.getElementById('withdrawCategory').value;
  const description = document.getElementById('withdrawDescription').value.trim();

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('withdrawAmount').focus();
    return;
  }

  // 🤝 سلفة موظف → مسار خاص: employee_advances + cash_ledger في معاملة واحدة
  if (category === 'سلفة موظف') {
    const empSelect = document.getElementById('withdrawEmployee');
    const empId = Number(empSelect?.value || 0);
    if (!empId) {
      showToast('اختار الموظف اللي هياخد السلفة', 'error');
      empSelect?.focus();
      return;
    }
    await confirmDrawerEmployeeAdvance(empId, amount, description);
    return;
  }

  // ✅ FIX: فحص الرصيد الحقيقي من الـ API (مش من الـ cache)
  const defaultCashWalletCheck = paymentWallets.find(w => w.type === 'cash' && w.is_default);
  const checkWalletId = defaultCashWalletCheck?.id;
  if (checkWalletId) {
    try {
      const balRes = await fetch(`elos-db://check-wallet-balance?wallet_id=${checkWalletId}&amount=${amount}`);
      const balData = await balRes.json();
      if (!balData.sufficient) {
        const confirmed = await showConfirm(
          `رصيد المحفظة الفعلي: ${fmt(balData.balance)} ج.م\nمبلغ السحب: ${fmt(amount)} ج.م\nعجز: ${fmt(balData.shortfall)} ج.م\n\nمتأكد من السحب؟`,
          'سحب برضو', 'إلغاء', 'warning'
        );
        if (!confirmed) return;
      }
    } catch (e) {
      Logger.warn('[WITHDRAW] Failed to check wallet balance:', e);
    }
  }

  // ✅ FIX: تحديد المحفظة الافتراضية للكاش
  const defaultCashWalletW = paymentWallets.find(w => w.type === 'cash' && w.is_default);
  const withdrawWalletId = defaultCashWalletW?.id || null;

  // ✅ تسجيل فوري في cash_ledger مع wallet_type و wallet_id
  let savedToDb = false;
  try {
    const ref = category === 'مصروف' ? 'expense' : 'withdraw';
    const res = await fetch('elos-db://cash-ledger', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'out', amount, ref, category, wallet_type: 'cash', wallet_id: withdrawWalletId, note: description || category })
    });
    const result = JSON.parse(await res.text());
    if (result.ok) { savedToDb = true; SmartCache.invalidate(); }
  } catch (e) { console.warn('[POS] Failed to record withdraw in cash_ledger:', e); }

  // Save to localStorage
  const transactions = getShiftTransactions();
  transactions.push({
    id: Date.now(),
    type: 'withdraw',
    wallet: 'cash',
    wallet_id: withdrawWalletId,
    amount: amount,
    category: category,
    description: description || category,
    created_at: new Date().toISOString(),
    savedToDb: savedToDb,
  });
  saveShiftTransactions(transactions);
  
  // Close modal
  closeCashWithdrawModal();

  // Refresh cash drawer display
  await loadCashDrawerData();

  // Show success
  SoundFX.play('success');
  showToast(`✅ تم تسجيل سحب ${fmt(amount)} ج.م (سيُسجل في الخزينة عند التقفيل)`, 'success', 4000);
}

// 🤝 صرف سلفة من مودال المصروف العام (تسجيل مصروف) — بيستخدم القلب المشترك
async function confirmDrawerEmployeeAdvance(empId, amount, description) {
  const empSelect = document.getElementById('withdrawEmployee');
  const empName = empSelect?.options[empSelect.selectedIndex]?.text || '';
  const defaultCashWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);

  const done = await disburseEmployeeAdvanceFromDrawer({
    empId,
    empName,
    amount,
    description,
    walletId: defaultCashWallet?.id || null,
    walletType: 'cash'
  });
  if (!done) return;

  closeCashWithdrawModal();
  await loadCashDrawerData();
}

// ═══════════════════════════════════════════════════════════════
// 🆕 WALLET-SPECIFIC DEPOSIT/WITHDRAW FUNCTIONS
// ═══════════════════════════════════════════════════════════════

// Current transaction state
let currentWalletTxType = 'deposit'; // 'deposit' or 'withdraw'
let currentWalletTxWallet = 'cash'; // 'cash', 'mobile_wallet', 'bank'

// Wallet names for display
const walletNames = {
  'cash': { name: 'كاش سائل', icon: '💵', color: '#10b981' },
  'mobile_wallet': { name: 'محفظة إلكترونية', icon: '📱', color: '#8b5cf6' },
  'bank': { name: 'حساب بنكي', icon: '🏦', color: '#3b82f6' }
};

// Open Wallet Deposit Modal (by type - للتوافق العكسي)
function openWalletDepositModal(walletType) {
  // البحث عن المحفظة الافتراضية لهذا النوع
  const defaultWallet = paymentWallets.find(w => w.type === walletType && w.is_default);
  if (defaultWallet) {
    openWalletDepositModalById(defaultWallet.id);
  } else {
    // Fallback للكود القديم
    currentWalletTxType = 'deposit';
    currentWalletTxWallet = walletType;
    const wallet = walletNames[walletType];
    const modal = document.getElementById('walletTransactionModal');
    const header = document.getElementById('walletTxHeader');
    document.getElementById('walletTxIcon').textContent = '📥';
    document.getElementById('walletTxTitle').textContent = `إيداع في ${wallet.name}`;
    document.getElementById('walletIndicatorIcon').textContent = wallet.icon;
    document.getElementById('walletIndicatorName').textContent = wallet.name;
    header.style.background = `linear-gradient(135deg, ${wallet.color} 0%, ${wallet.color}dd 100%)`;
    document.getElementById('walletTxBanner').className = 'cash-tx-info-banner success';
    document.getElementById('walletTxBannerIcon').textContent = '💡';
    document.getElementById('walletTxBannerText').textContent = `المبلغ سيُضاف إلى ${wallet.name}`;
    const confirmBtn = document.getElementById('walletTxConfirmBtn');
    confirmBtn.className = 'cash-tx-btn confirm-deposit';
    document.getElementById('walletTxConfirmText').textContent = 'تأكيد الإيداع';
    const categorySelect = document.getElementById('walletTxCategory');
    categorySelect.innerHTML = `
      <option value="إيداع">📥 إيداع عادي</option>
      <option value="ربح صافي">💵 ربح صافي</option>
      <option value="تحصيل">💳 تحصيل دين</option>
      <option value="أخرى">📝 أخرى</option>
    `;
    // إخفاء قائمة الموظف (مودال مشترك مع السحب — ممكن تكون فاضلة ظاهرة)
    onWalletTxCategoryChange();
    document.getElementById('walletTxAmount').value = '';
    document.getElementById('walletTxDescription').value = '';
    // المسار القديم بالنوع مش بالـ id → الرصيد مش متعرف، الاستدعاء بيخفي عرضه
    setupWalletTxBalanceUI(null);
    modal.classList.add('show');
    setTimeout(() => document.getElementById('walletTxAmount').focus(), 100);
  }
}

// ═══════════════════════════════════════════════════════════════
// 💼 رصيد المحفظة داخل مودال الإيداع/السحب — كان مخفي تمامًا، فالكاشير
//    ما كانش يعرف إن الرصيد مش كافي غير بعد ما يدوس تأكيد
// ═══════════════════════════════════════════════════════════════
let _walletTxBalance = 0;

// بيرجّع null لو الرصيد مش متعرف (المسار القديم بيبعت نوع مش id) —
// عرض 0.00 في الحالة دي أسوأ من إخفاء الرصيد أصلًا
function getWalletBalanceById(walletId) {
  const id = parseInt(walletId);
  if (!Number.isFinite(id)) return null;
  if (currentCashData?.walletsMap?.[id]) return Number(currentCashData.walletsMap[id].balance || 0);
  const w = paymentWallets.find(x => x.id === id);
  if (!w) return null;
  const balances = (typeof getCurrentWalletBalances === 'function') ? getCurrentWalletBalances() : {};
  return Number(balances[w.type] || 0);
}

// تجهيز عرض الرصيد عند فتح المودال (بيتنادى من الإيداع والسحب)
function setupWalletTxBalanceUI(walletId) {
  const bal = getWalletBalanceById(walletId);
  _walletTxBalance = bal == null ? null : bal;

  const balEl = document.getElementById('walletIndicatorBalance');
  if (balEl) balEl.textContent = bal == null ? '' : `${fmt(bal)} ج.م`;

  // زر «الكل» يظهر في السحب بس (سحب الرصيد كله) ولما الرصيد معروف
  const allBtn = document.getElementById('walletTxAllBtn');
  if (allBtn) allBtn.style.display = (currentWalletTxType === 'withdraw' && bal != null) ? '' : 'none';

  const amountEl = document.getElementById('walletTxAmount');
  if (amountEl && !amountEl._afterHintBound) {
    amountEl.addEventListener('input', updateWalletTxAfterHint);
    amountEl._afterHintBound = true;
  }
  updateWalletTxAfterHint();
}

function updateWalletTxAfterHint() {
  const hint = document.getElementById('walletTxAfterHint');
  if (!hint) return;
  const amount = Number(document.getElementById('walletTxAmount')?.value || 0);
  if (_walletTxBalance == null || !amount) {
    hint.textContent = '';
    hint.classList.remove('is-short');
    return;
  }
  const after = currentWalletTxType === 'withdraw'
    ? _walletTxBalance - amount
    : _walletTxBalance + amount;
  const isShort = currentWalletTxType === 'withdraw' && after < 0;
  hint.textContent = isShort
    ? `⚠️ الرصيد مش كافي — العجز ${fmt(Math.abs(after))} ج.م`
    : `الرصيد بعد العملية: ${fmt(after)} ج.م`;
  hint.classList.toggle('is-short', isShort);
}

// سحب الرصيد كله
function setWalletTxAllAmount() {
  const amountEl = document.getElementById('walletTxAmount');
  if (!amountEl) return;
  amountEl.value = _walletTxBalance > 0 ? _walletTxBalance : '';
  updateWalletTxAfterHint();
  amountEl.focus();
}
window.setWalletTxAllAmount = setWalletTxAllAmount;

// Open Wallet Deposit Modal (by ID - للمحافظ الجديدة)
async function openWalletDepositModalById(walletId) {
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  const wallet = paymentWallets.find(w => w.id === walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }
  
  currentWalletTxType = 'deposit';
  currentWalletTxWallet = wallet.id; // حفظ ID بدلاً من type
  
  const walletIcon = wallet.type === 'cash' ? '💵' : wallet.type === 'mobile_wallet' ? '📱' : '🏦';
  const walletColor = wallet.type === 'cash' ? '#10b981' : wallet.type === 'mobile_wallet' ? '#8b5cf6' : '#3b82f6';
  
  const modal = document.getElementById('walletTransactionModal');
  const header = document.getElementById('walletTxHeader');
  
  document.getElementById('walletTxIcon').textContent = '📥';
  document.getElementById('walletTxTitle').textContent = `إيداع في ${wallet.name}`;
  document.getElementById('walletIndicatorIcon').textContent = walletIcon;
  document.getElementById('walletIndicatorName').textContent = wallet.name;
  header.style.background = `linear-gradient(135deg, ${walletColor} 0%, ${walletColor}dd 100%)`;
  document.getElementById('walletTxBanner').className = 'cash-tx-info-banner success';
  document.getElementById('walletTxBannerIcon').textContent = '💡';
  document.getElementById('walletTxBannerText').textContent = `المبلغ سيُضاف إلى ${wallet.name}`;
  const confirmBtn = document.getElementById('walletTxConfirmBtn');
  confirmBtn.className = 'cash-tx-btn confirm-deposit';
  document.getElementById('walletTxConfirmText').textContent = 'تأكيد الإيداع';
  const categorySelect = document.getElementById('walletTxCategory');
  categorySelect.innerHTML = `
    <option value="إيداع">📥 إيداع عادي</option>
    <option value="ربح صافي">💵 ربح صافي</option>
    <option value="تحصيل">💳 تحصيل دين</option>
    <option value="أخرى">📝 أخرى</option>
  `;
  // إخفاء قائمة الموظف (مودال مشترك مع السحب — ممكن تكون فاضلة ظاهرة)
  onWalletTxCategoryChange();
  document.getElementById('walletTxAmount').value = '';
  document.getElementById('walletTxDescription').value = '';
  setupWalletTxBalanceUI(wallet.id);
  modal.classList.add('show');
  setTimeout(() => document.getElementById('walletTxAmount').focus(), 100);
}

// Open Wallet Withdraw Modal (by type - للتوافق العكسي)
function openWalletWithdrawModal(walletType) {
  // البحث عن المحفظة الافتراضية لهذا النوع
  const defaultWallet = paymentWallets.find(w => w.type === walletType && w.is_default);
  if (defaultWallet) {
    openWalletWithdrawModalById(defaultWallet.id);
  } else {
    // Fallback للكود القديم
    currentWalletTxType = 'withdraw';
    currentWalletTxWallet = walletType;
    const wallet = walletNames[walletType];
    const modal = document.getElementById('walletTransactionModal');
    const header = document.getElementById('walletTxHeader');
    document.getElementById('walletTxIcon').textContent = '📤';
    document.getElementById('walletTxTitle').textContent = `سحب من ${wallet.name}`;
    document.getElementById('walletIndicatorIcon').textContent = wallet.icon;
    document.getElementById('walletIndicatorName').textContent = wallet.name;
    header.style.background = 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
    document.getElementById('walletTxBanner').className = 'cash-tx-info-banner warning';
    document.getElementById('walletTxBannerIcon').textContent = '📊';
    document.getElementById('walletTxBannerText').textContent = `المبلغ سيُخصم من ${wallet.name}`;
    const confirmBtn = document.getElementById('walletTxConfirmBtn');
    confirmBtn.className = 'cash-tx-btn confirm-withdraw';
    document.getElementById('walletTxConfirmText').textContent = 'تأكيد السحب';
    const categorySelect = document.getElementById('walletTxCategory');
    categorySelect.innerHTML = `
      <option value="سحب">📤 سحب عادي</option>
      <option value="مصروف">💸 مصروف</option>
      <option value="سلفة موظف">🤝 سلفة موظف (تُخصم من مرتبه)</option>
      <option value="سحب شخصي">👤 سحب شخصي</option>
      <option value="أخرى">📝 أخرى</option>
    `;
    if (!categorySelect._advanceListenerBound) {
      categorySelect.addEventListener('change', onWalletTxCategoryChange);
      categorySelect._advanceListenerBound = true;
    }
    onWalletTxCategoryChange();
    document.getElementById('walletTxAmount').value = '';
    document.getElementById('walletTxDescription').value = '';
    // المسار القديم بالنوع مش بالـ id → الرصيد مش متعرف، الاستدعاء بيخفي عرضه
    setupWalletTxBalanceUI(null);
    modal.classList.add('show');
    setTimeout(() => document.getElementById('walletTxAmount').focus(), 100);
  }
}

// Open Wallet Withdraw Modal (by ID - للمحافظ الجديدة)
async function openWalletWithdrawModalById(walletId) {
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  const wallet = paymentWallets.find(w => w.id === walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }
  
  currentWalletTxType = 'withdraw';
  currentWalletTxWallet = wallet.id; // حفظ ID بدلاً من type
  
  const walletIcon = wallet.type === 'cash' ? '💵' : wallet.type === 'mobile_wallet' ? '📱' : '🏦';
  
  const modal = document.getElementById('walletTransactionModal');
  const header = document.getElementById('walletTxHeader');
  
  document.getElementById('walletTxIcon').textContent = '📤';
  document.getElementById('walletTxTitle').textContent = `سحب من ${wallet.name}`;
  document.getElementById('walletIndicatorIcon').textContent = walletIcon;
  document.getElementById('walletIndicatorName').textContent = wallet.name;
  header.style.background = 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
  document.getElementById('walletTxBanner').className = 'cash-tx-info-banner warning';
  document.getElementById('walletTxBannerIcon').textContent = '📊';
  document.getElementById('walletTxBannerText').textContent = `المبلغ سيُخصم من ${wallet.name}`;
  const confirmBtn = document.getElementById('walletTxConfirmBtn');
  confirmBtn.className = 'cash-tx-btn confirm-withdraw';
  document.getElementById('walletTxConfirmText').textContent = 'تأكيد السحب';
  const categorySelect = document.getElementById('walletTxCategory');
  categorySelect.innerHTML = `
    <option value="سحب">📤 سحب عادي</option>
    <option value="مصروف">💸 مصروف</option>
    <option value="سلفة موظف">🤝 سلفة موظف (تُخصم من مرتبه)</option>
    <option value="سحب شخصي">👤 سحب شخصي</option>
    <option value="أخرى">📝 أخرى</option>
  `;
  // 🤝 ربط listener إظهار قائمة الموظفين (مرة واحدة) + إخفاؤها (الافتراضي مش سلفة)
  if (!categorySelect._advanceListenerBound) {
    categorySelect.addEventListener('change', onWalletTxCategoryChange);
    categorySelect._advanceListenerBound = true;
  }
  onWalletTxCategoryChange();
  document.getElementById('walletTxAmount').value = '';
  document.getElementById('walletTxDescription').value = '';
  setupWalletTxBalanceUI(wallet.id);
  modal.classList.add('show');
  setTimeout(() => document.getElementById('walletTxAmount').focus(), 100);
}

// Close Wallet Transaction Modal
function closeWalletTransactionModal() {
  document.getElementById('walletTransactionModal').classList.remove('show');
}

// Confirm Wallet Transaction
async function confirmWalletTransaction() {
  const amount = Number(document.getElementById('walletTxAmount').value || 0);
  const category = document.getElementById('walletTxCategory').value;
  const description = document.getElementById('walletTxDescription').value.trim();

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('walletTxAmount').focus();
    return;
  }

  // ✅ FIX: فحص الرصيد الحقيقي من الـ API قبل السحب
  if (currentWalletTxType === 'withdraw') {
    const txWalletId = typeof currentWalletTxWallet === 'number' || !isNaN(parseInt(currentWalletTxWallet))
      ? parseInt(currentWalletTxWallet) : null;

    if (txWalletId) {
      try {
        const balRes = await fetch(`elos-db://check-wallet-balance?wallet_id=${txWalletId}&amount=${amount}`);
        const balData = await balRes.json();
        if (!balData.sufficient) {
          const walletDisplayName = document.getElementById('walletIndicatorName')?.textContent || 'المحفظة';
          const confirmed = await showConfirm(
            `رصيد ${walletDisplayName}: ${fmt(balData.balance)} ج.م\nمبلغ السحب: ${fmt(amount)} ج.م\nعجز: ${fmt(balData.shortfall)} ج.م\n\nمتأكد من السحب؟`,
            'سحب برضو', 'إلغاء', 'warning'
          );
          if (!confirmed) return;
        }
      } catch (e) {
        Logger.warn('[WALLET-TX] Failed to check wallet balance:', e);
      }
    }
  }

  // ✅ تحديد wallet_id و wallet_type
  let walletId = null;
  let walletType = currentWalletTxWallet;
  let wallet = null;
  
  // إذا كان currentWalletTxWallet رقم (ID)، استخدمه مباشرة
  if (typeof currentWalletTxWallet === 'number' || !isNaN(parseInt(currentWalletTxWallet))) {
    walletId = parseInt(currentWalletTxWallet);
    wallet = paymentWallets.find(w => w.id === walletId);
    if (wallet) {
      walletType = wallet.type;
    } else {
      // Fallback للتوافق العكسي
      wallet = walletNames[walletType] || { name: 'محفظة', icon: '💵' };
    }
  } else {
    // للتوافق العكسي: البحث عن المحفظة الافتراضية لهذا النوع
    const defaultWallet = paymentWallets.find(w => w.type === currentWalletTxWallet && w.is_default);
    if (defaultWallet) {
      walletId = defaultWallet.id;
      wallet = defaultWallet;
    } else {
      wallet = walletNames[currentWalletTxWallet] || { name: 'محفظة', icon: '💵' };
    }
  }

  // 🤝 سلفة موظف → مسار خاص: employee_advances + cash_ledger في معاملة واحدة عند السيرفر
  if (currentWalletTxType === 'withdraw' && category === 'سلفة موظف') {
    const empSelect = document.getElementById('walletTxEmployee');
    const empId = Number(empSelect?.value || 0);
    if (!empId) {
      showToast('اختار الموظف اللي هياخد السلفة', 'error');
      empSelect?.focus();
      return;
    }
    const empName = empSelect?.options[empSelect.selectedIndex]?.text || '';
    const done = await disburseEmployeeAdvanceFromDrawer({
      empId,
      empName,
      amount,
      description,
      walletId,
      walletType,
      skipBalanceCheck: true // فحص الرصيد اتعمل فوق خلاص
    });
    if (!done) return;
    closeWalletTransactionModal();
    await loadCashDrawerData();
    return;
  }

  // ✅ تسجيل فوري في cash_ledger عشان الموبايل يحس بالتغيير والإشعارات تشتغل
  let savedToDb = false;
  if (currentWalletTxType === 'withdraw' || currentWalletTxType === 'deposit') {
    try {
      const kind = currentWalletTxType === 'withdraw' ? 'out' : 'in';
      const ref = currentWalletTxType === 'withdraw' ? (category === 'مصروف' ? 'expense' : 'withdraw') : 'deposit';
      const res = await fetch('elos-db://cash-ledger', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind,
          amount,
          ref,
          category,
          wallet_type: walletType,
          wallet_id: walletId,
          note: description || `${category} - ${wallet.name}`,
        })
      });
      const result = JSON.parse(await res.text());
      if (result.ok) {
        savedToDb = true;
        SmartCache.invalidate(); // تنظيف الكاش عشان الرصيد يتحدث صح
      }
    } catch (e) {
      console.warn('[POS] Failed to record wallet tx in cash_ledger:', e);
    }
  }

  // Save to localStorage with wallet info (savedToDb يمنع الحساب المزدوج)
  const transactions = getShiftTransactions();
  const txTimestamp = new Date().toISOString();
  const txDescription = description || `${category} - ${wallet.name}`;
  transactions.push({
    id: Date.now(),
    type: currentWalletTxType,
    wallet: walletType, // للتوافق العكسي
    wallet_id: walletId, // ✅ المحفظة المحددة
    amount: amount,
    category: category,
    description: txDescription,
    created_at: txTimestamp,
    savedToDb: savedToDb, // ✅ عشان منحسبهاش مرتين في رصيد الدرج
  });
  saveShiftTransactions(transactions);

  // Close modal
  closeWalletTransactionModal();

  // Refresh cash drawer display
  await loadCashDrawerData();

  // Show success
  SoundFX.play('success');
  const action = currentWalletTxType === 'deposit' ? 'إيداع' : 'سحب';
  showToast(`✅ تم ${action} ${fmt(amount)} ج.م في ${wallet.name}`, 'success', 4000);
}

// ═══════════════════════════════════════════════════════════════
// 📋 WALLET HISTORY MODAL - سجل معاملات المحفظة
// ═══════════════════════════════════════════════════════════════

// Open Wallet History Modal (by wallet ID)
async function openWalletHistoryModal(walletId, walletName) {
  try {
    // جلب معاملات المحفظة من cash_ledger - فقط للمستخدم الحالي والشيفت الحالي
    const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const userId = currentUser.id;

    // ✅ FIX: فلترة بعد آخر تقفيل (الشيفت الحالي فقط)
    const closingTimeKey = getLastClosingTimeKey();
    const lastClosingTime = SessionCache.get(closingTimeKey, false) || null;
    let url = `elos-db://cash-ledger?wallet_id=${walletId}&user_id=${userId}&limit=50`;
    if (lastClosingTime) {
      url += `&after=${encodeURIComponent(lastClosingTime)}`;
    }

    const res = await fetch(url);
    if (!res.ok) throw new Error('فشل تحميل سجل المعاملات');

    // ✅ معاملات من الداتابيز
    const dbTransactions = await res.json();

    // ✅ إثراء مبيعات الأجهزة القديمة (اللي note بتاعتها sale#ID بدون تفاصيل)
    // نستخدم بيانات المبيعات المحمّلة فعلاً في currentCashData
    const deviceSalesMap = {};
    if (currentCashData && currentCashData.deviceSales) {
      currentCashData.deviceSales.forEach(s => { deviceSalesMap[s.id] = s; });
    }
    dbTransactions.forEach(tx => {
      if (tx.ref === 'sale' && tx.note) {
        const m = tx.note.match(/^sale#(\d+)/);
        if (m) {
          const sale = deviceSalesMap[Number(m[1])];
          if (sale) {
            const devLabel = [sale.type || sale.device_type, sale.model || sale.device_model, sale.storage || sale.device_storage, sale.color || sale.device_color].filter(Boolean).join(' - ');
            if (devLabel) {
              tx.note = `بيع ${devLabel} - فاتورة#${m[1]}`;
            }
          }
        }
      }
    });

    // ✅ FIX: دمج معاملات localStorage (الإيداعات والسحوبات اليدوية) مع معاملات DB
    const shiftTx = getShiftTransactions();
    const localTxForWallet = shiftTx.filter(tx => {
      if (tx.type === 'wallet_transfer') return false; // التحويلات تظهر بشكل مختلف
      // ✅ منع التكرار: المتسجل في cash_ledger جاي ضمن dbTransactions بالفعل
      //    (السجل هنا بيجيب كل صفوف المحفظة من الدفتر بما فيها المصروف)
      if ((tx.type === 'withdraw' || tx.type === 'deposit') && tx.savedToDb) return false;
      return tx.wallet_id === walletId || tx.wallet_id === String(walletId);
    }).map(tx => ({
      kind: tx.type === 'deposit' || tx.type === 'client_payment' ? 'in' : 'out',
      amount: tx.amount,
      note: tx.description || tx.category || (tx.type === 'deposit' ? 'إيداع' : 'سحب'),
      ref: tx.type,
      created_at: tx.created_at,
      _isLocal: true
    }));

    // دمج وترتيب حسب التاريخ (الأحدث أولاً)
    const transactions = [...dbTransactions, ...localTxForWallet]
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // إنشاء المودال
    let modalEl = document.getElementById('walletHistoryModal');
    if (!modalEl) {
      modalEl = document.createElement('div');
      modalEl.id = 'walletHistoryModal';
      modalEl.className = 'drawer-modal-overlay';
      document.body.appendChild(modalEl);
    }

    // محتوى المودال
    modalEl.innerHTML = `
      <div class="drawer-modal-container" style="max-width: 600px;">
        <div class="drawer-modal-header" style="background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);">
          <div class="drawer-header-right">
            <div class="drawer-header-icon">📋</div>
            <div class="drawer-header-info">
              <h2 style="margin: 0; font-size: 18px;">سجل معاملات ${escapeHtml(walletName)}</h2>
              <span style="font-size: 12px; opacity: 0.9;">${transactions.length} معاملة</span>
            </div>
          </div>
          <button onclick="closeWalletHistoryModal()" style="background: rgba(255,255,255,0.2); border: none; color: white; width: 36px; height: 36px; border-radius: 50%; cursor: pointer; font-size: 20px;">×</button>
        </div>
        <div style="max-height: 400px; overflow-y: auto; padding: 16px;">
          ${transactions.length === 0 ?
            '<div style="text-align: center; padding: 40px; color: var(--muted);">لا توجد معاملات</div>' :
            transactions.map(tx => {
              const isIn = tx.kind === 'in';
              const color = isIn ? '#10b981' : '#ef4444';
              const sign = isIn ? '+' : '-';
              const time = tx.created_at ? new Date(tx.created_at).toLocaleString('ar-EG-u-nu-latn', {
                day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
              }) : '';

              // تحديد الأيقونة والعنوان حسب نوع المعاملة
              let txIcon = isIn ? '📥' : '📤';
              let txLabel = tx.note || tx.ref || (isIn ? 'إيداع' : 'سحب');
              if (tx.ref === 'sale' && tx.note && tx.note.startsWith('sale#')) {
                txIcon = '📱'; txLabel = 'بيع جهاز - فاتورة' + tx.note.replace('sale', '');
              } else if (tx.ref === 'sale' && tx.note && tx.note.startsWith('بيع')) {
                txIcon = '📱';
              } else if (tx.ref && tx.ref.startsWith('accessory_sale_')) {
                txIcon = '🛒';
              } else if (tx.ref && tx.ref.startsWith('repair_part_sale_')) {
                txIcon = '🔧';
              } else if (tx.ref === 'return' || tx.ref === 'accessory_return' || tx.ref === 'repair_part_return' || tx.ref === 'cancel') {
                txIcon = '↩️'; txLabel = (tx.ref === 'cancel' ? 'إلغاء' : 'مرتجع') + ' - ' + (tx.note || '');
              } else if (tx.ref === 'deposit' || tx.type === 'deposit') {
                txIcon = '💰';
              } else if (tx.ref === 'withdraw' || tx.type === 'withdraw') {
                txIcon = '💸';
              }

              return `
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 12px; border-bottom: 1px solid var(--line); gap: 10px;">
                  <div style="display: flex; align-items: center; gap: 10px; flex: 1;">
                    <span style="font-size: 20px;">${txIcon}</span>
                    <div>
                      <div style="font-weight: 600; font-size: 13px;">${escapeHtml(txLabel)}</div>
                      <div style="font-size: 11px; color: var(--muted);">${time}</div>
                    </div>
                  </div>
                  <div style="font-weight: 700; font-size: 14px; color: ${color};">
                    ${sign}${fmt(tx.amount)}
                  </div>
                </div>
              `;
            }).join('')
          }
        </div>
        <div style="padding: 16px; border-top: 1px solid var(--line);">
          <button onclick="closeWalletHistoryModal()" style="width: 100%; padding: 12px; background: var(--line); color: var(--ink); border: none; border-radius: 8px; cursor: pointer; font-weight: 600;">
            إغلاق
          </button>
        </div>
      </div>
    `;

    modalEl.style.display = 'flex';
    modalEl.style.zIndex = '10001';

  } catch (error) {
    console.error('Error loading wallet history:', error);
    showToast('خطأ في تحميل سجل المعاملات', 'error');
  }
}

// Close Wallet History Modal
function closeWalletHistoryModal() {
  const modal = document.getElementById('walletHistoryModal');
  if (modal) modal.style.display = 'none';
}

// ═══════════════════════════════════════════════════════════════
// 🆕 WALLET TRANSFER FUNCTIONS
// ═══════════════════════════════════════════════════════════════

// Open Wallet Transfer Modal (by wallet ID)
async function openWalletTransferModal(fromWalletId = null) {
  const modal = document.getElementById('walletTransferModal');
  
  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }
  
  // تحديث dropdowns للمحافظ
  const fromSelect = document.getElementById('transferFromWallet');
  const toSelect = document.getElementById('transferToWallet');
  
  if (fromSelect && toSelect) {
    // ملء قائمة المحافظ
    fromSelect.innerHTML = '';
    toSelect.innerHTML = '';
    
    paymentWallets.forEach(wallet => {
      const icon = wallet.type === 'cash' ? '💵' : wallet.type === 'mobile_wallet' ? '📱' : '🏦';
      const optionFrom = document.createElement('option');
      optionFrom.value = wallet.id;
      optionFrom.textContent = `${icon} ${wallet.name}${wallet.is_default ? ' (افتراضي)' : ''}`;
      if (fromWalletId && wallet.id === fromWalletId) {
        optionFrom.selected = true;
      }
      fromSelect.appendChild(optionFrom);
      
      const optionTo = document.createElement('option');
      optionTo.value = wallet.id;
      optionTo.textContent = `${icon} ${wallet.name}${wallet.is_default ? ' (افتراضي)' : ''}`;
      toSelect.appendChild(optionTo);
    });
    
    // تحديد القيم الافتراضية
    if (!fromWalletId) {
      const defaultCash = paymentWallets.find(w => w.type === 'cash' && w.is_default);
      const defaultMobile = paymentWallets.find(w => w.type === 'mobile_wallet' && w.is_default);
      if (defaultCash) fromSelect.value = defaultCash.id;
      if (defaultMobile) toSelect.value = defaultMobile.id;
    }
  }

  // Reset form
  document.getElementById('transferAmount').value = '';
  document.getElementById('transferReason').value = '';

  // تحميل البيانات دائماً للتأكد من وجود أرصدة محدثة
  try {
    await loadCashDrawerData();
  } catch (err) {
    console.error('[TRANSFER] Error loading cash drawer data:', err);
  }

  // Update balances
  updateTransferBalances();

  // Show modal
  modal.classList.add('show');
  setTimeout(() => document.getElementById('transferAmount').focus(), 100);
}

// Close Wallet Transfer Modal
function closeWalletTransferModal() {
  document.getElementById('walletTransferModal').classList.remove('show');
}

// Update Transfer Balances Display
function updateTransferBalances() {
  const fromWalletId = parseInt(document.getElementById('transferFromWallet').value);
  const toWalletId = parseInt(document.getElementById('transferToWallet').value);

  // ✅ FIX: الحصول على الأرصدة — نحاول walletsMap أولاً، ثم per-type كـ fallback
  let fromBalance = 0;
  let toBalance = 0;

  if (currentCashData && currentCashData.walletsMap) {
    if (currentCashData.walletsMap[fromWalletId]) {
      fromBalance = currentCashData.walletsMap[fromWalletId].balance || 0;
    }
    if (currentCashData.walletsMap[toWalletId]) {
      toBalance = currentCashData.walletsMap[toWalletId].balance || 0;
    }
  } else {
    // ✅ FIX: Fallback محسن — لو عندك أكتر من محفظة من نفس النوع، الرصيد per-type مش دقيق
    // نحاول نجيب الرصيد من الـ API مباشرة
    const balances = getCurrentWalletBalances();
    const fromWallet = paymentWallets.find(w => w.id === fromWalletId);
    const toWallet = paymentWallets.find(w => w.id === toWalletId);
    // تحذير: لو فيه أكتر من محفظة من نفس النوع، الرصيد هيكون تقريبي
    if (fromWallet) fromBalance = balances[fromWallet.type] || 0;
    if (toWallet) toBalance = balances[toWallet.type] || 0;
  }

  document.getElementById('transferFromBalance').textContent = fmt(fromBalance);
  document.getElementById('transferToBalance').textContent = fmt(toBalance);

  // نخزّن رصيد المصدر عشان التحذير اللايف أثناء كتابة المبلغ
  _transferFromBalance = fromBalance;
  updateTransferAfterHint();
}

// تحذير لايف لو مبلغ التحويل أكبر من رصيد المحفظة المصدر
let _transferFromBalance = 0;
function updateTransferAfterHint() {
  const hint = document.getElementById('transferAfterHint');
  if (!hint) return;
  const amount = Number(document.getElementById('transferAmount')?.value || 0);
  if (!amount) {
    hint.textContent = '';
    hint.classList.remove('is-short');
    return;
  }
  const after = _transferFromBalance - amount;
  const isShort = after < 0;
  hint.textContent = isShort
    ? `⚠️ رصيد المحفظة المصدر مش كافي — العجز ${fmt(Math.abs(after))} ج.م`
    : `رصيد المصدر بعد التحويل: ${fmt(after)} ج.م`;
  hint.classList.toggle('is-short', isShort);
}
window.updateTransferAfterHint = updateTransferAfterHint;

// Get Current Wallet Balances (للتوافق العكسي)
function getCurrentWalletBalances() {
  // Use currentCashData if available
  if (currentCashData) {
    return {
      cash: currentCashData.cashTotal || 0,
      mobile_wallet: currentCashData.mobileTotal || 0,
      bank: currentCashData.bankTotal || 0
    };
  }
  return { cash: 0, mobile_wallet: 0, bank: 0 };
}

// Set Transfer All Amount
function setTransferAllAmount() {
  const fromWalletId = parseInt(document.getElementById('transferFromWallet').value);
  let maxAmount = 0;
  
  if (currentCashData && currentCashData.walletsMap && currentCashData.walletsMap[fromWalletId]) {
    maxAmount = currentCashData.walletsMap[fromWalletId].balance || 0;
  } else {
    // Fallback للتوافق العكسي
    const fromWallet = paymentWallets.find(w => w.id === fromWalletId);
    if (fromWallet) {
      const balances = getCurrentWalletBalances();
      maxAmount = balances[fromWallet.type] || 0;
    }
  }
  
  const amountEl = document.getElementById('transferAmount');
  amountEl.value = maxAmount > 0 ? maxAmount : '';
  // مش بيطلق input تلقائيًا لما بنحط القيمة بالكود — التحذير اللايف محتاجه
  amountEl.dispatchEvent(new Event('input', { bubbles: true }));
}

// Confirm Wallet Transfer
async function confirmWalletTransfer() {
  const fromWalletId = parseInt(document.getElementById('transferFromWallet').value);
  const toWalletId = parseInt(document.getElementById('transferToWallet').value);
  const amount = Number(document.getElementById('transferAmount').value || 0);
  const reason = document.getElementById('transferReason').value.trim();

  // Validation
  if (fromWalletId === toWalletId) {
    showToast('يجب اختيار محفظتين مختلفتين', 'error');
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('transferAmount').focus();
    return;
  }

  // ✅ الحصول على معلومات المحافظ
  const fromWallet = paymentWallets.find(w => w.id === fromWalletId);
  const toWallet = paymentWallets.find(w => w.id === toWalletId);
  
  if (!fromWallet || !toWallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }

  // Check balance
  let fromBalance = 0;
  if (currentCashData && currentCashData.walletsMap && currentCashData.walletsMap[fromWalletId]) {
    fromBalance = currentCashData.walletsMap[fromWalletId].balance || 0;
  } else {
    const balances = getCurrentWalletBalances();
    fromBalance = balances[fromWallet.type] || 0;
  }
  
  if (amount > fromBalance) {
    showToast(`الرصيد غير كافي في ${fromWallet.name}`, 'error');
    return;
  }

  const timestamp = new Date().toISOString();
  const transferId = Date.now();

  // 🔧 التحويل بين محافظ الدرج = نقل داخلي
  // ✅ V3: تسجيل في cash_ledger عشان التقفيل يرحلها صح للخزينة

  // تسجيل التحويل في cash_ledger عبر API (atomic: لو أي خطوة فشلت نعمل rollback)
  try {
    console.log('[WALLET TRANSFER] Saving to DB: from=' + fromWalletId + ' to=' + toWalletId + ' amount=' + amount);

    // OUT: خروج من المحفظة المصدر
    const outBody = JSON.stringify({ kind: 'out', amount, wallet_type: fromWallet.type, wallet_id: fromWalletId, ref: 'wallet_transfer', note: 'تحويل إلى ' + toWallet.name + (reason ? ': ' + reason : '') });
    const outRes = await fetch('elos-db://cash-ledger', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: outBody });
    if (!outRes.ok) {
      const outErr = await outRes.text();
      throw new Error('فشل خصم المبلغ من ' + fromWallet.name + ': ' + outErr);
    }
    const outData = JSON.parse(await outRes.text());
    console.log('[WALLET TRANSFER] OUT:', outRes.status, outData);

    // IN: دخول للمحفظة المستهدفة
    const inBody = JSON.stringify({ kind: 'in', amount, wallet_type: toWallet.type, wallet_id: toWalletId, ref: 'wallet_transfer', note: 'تحويل من ' + fromWallet.name + (reason ? ': ' + reason : '') });
    const inRes = await fetch('elos-db://cash-ledger', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: inBody });
    if (!inRes.ok) {
      // ⚠️ ROLLBACK: الـ OUT نجح بس الـ IN فشل — نرجع الفلوس للمحفظة المصدر
      console.error('[WALLET TRANSFER] IN failed, rolling back OUT...');
      try {
        const rollbackBody = JSON.stringify({ kind: 'in', amount, wallet_type: fromWallet.type, wallet_id: fromWalletId, ref: 'wallet_transfer_rollback', note: 'استرجاع تحويل فاشل من ' + toWallet.name });
        await fetch('elos-db://cash-ledger', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: rollbackBody });
        console.log('[WALLET TRANSFER] Rollback successful');
      } catch (rollbackErr) {
        console.error('[WALLET TRANSFER] CRITICAL: Rollback failed!', rollbackErr);
      }
      const inErr = await inRes.text();
      throw new Error('فشل إضافة المبلغ إلى ' + toWallet.name + ': ' + inErr);
    }
    const inData = await inRes.text();
    console.log('[WALLET TRANSFER] IN:', inRes.status, inData);
  } catch (e) {
    console.error('[WALLET TRANSFER] DB Error:', e.message);
    showToast('فشل التحويل: ' + e.message, 'error');
    SmartCache.invalidate();
    await loadCashDrawerData();
    return; // لا نكمل لو فشل
  }

  // Save in localStorage too (for shift display)
  const transactions = getShiftTransactions();

  transactions.push({
    id: transferId,
    type: 'wallet_transfer',
    fromWallet: fromWallet.type,
    toWallet: toWallet.type,
    fromWalletId: fromWalletId,
    toWalletId: toWalletId,
    amount: amount,
    category: 'تحويل',
    description: `تحويل من ${fromWallet.name} إلى ${toWallet.name}${reason ? ': ' + reason : ''}`,
    created_at: timestamp,
    savedToDb: true  // ✅ FIX: منع الحساب المزدوج — التحويل محسوب أصلاً في cash_ledger
  });

  saveShiftTransactions(transactions);

  // Close modal
  closeWalletTransferModal();

  // Refresh cash drawer display
  SmartCache.invalidate();
  await loadCashDrawerData();

  // Show success
  SoundFX.play('success');
  showToast(`✅ تم تحويل ${fmt(amount)} ج.م من ${fromWallet.name} إلى ${toWallet.name}`, 'success', 5000);
}

// Event listeners for transfer wallet selects
document.getElementById('transferFromWallet')?.addEventListener('change', updateTransferBalances);
document.getElementById('transferToWallet')?.addEventListener('change', updateTransferBalances);

// ═══════════════════════════════════════════════════════════════
// 🏦 SAFE TO DRAWER - سحب من الخزينة لدرج الكاش
// ═══════════════════════════════════════════════════════════════

async function openSafeToDrawerModal() {
  const modal = document.getElementById('safeToDrawerModal');
  if (!modal) return;

  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }

  // ملء dropdown المحافظ
  const walletSelect = document.getElementById('safeToDrawerWallet');
  if (walletSelect) {
    walletSelect.innerHTML = '';
    paymentWallets.filter(w => w.is_active !== 0).forEach(wallet => {
      const icon = wallet.type === 'cash' ? '💵' : wallet.type === 'mobile_wallet' ? '📱' : '🏦';
      const opt = document.createElement('option');
      opt.value = wallet.id;
      opt.textContent = `${icon} ${wallet.name}${wallet.is_default ? ' (افتراضي)' : ''}`;
      walletSelect.appendChild(opt);
    });
    // اختيار الكاش الافتراضي
    const defaultCash = paymentWallets.find(w => w.type === 'cash' && w.is_default);
    if (defaultCash) walletSelect.value = defaultCash.id;
  }

  // جلب أرصدة محافظ الخزينة (لكل محفظة على حدة)
  try {
    const res = await fetch('elos-db://safe-balance');
    if (res.ok) {
      const data = await res.json();
      // تخزين أرصدة المحافظ لاستخدامها عند تغيير المحفظة المختارة
      window._safeWalletBalances = {};
      if (Array.isArray(data.wallets)) {
        data.wallets.forEach(w => {
          window._safeWalletBalances[w.id] = w.balance;
        });
      }
      // عرض رصيد المحفظة المختارة حالياً
      updateSafeToDrawerBalance();
    }
  } catch (e) {
    console.error('[SAFE-TO-DRAWER] Error loading safe balance:', e);
  }

  // تحديث الرصيد المعروض عند تغيير المحفظة المختارة
  if (walletSelect) {
    walletSelect.addEventListener('change', updateSafeToDrawerBalance);
  }

  // إظهار/إخفاء حقل باسورد المدير حسب الصلاحية
  const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const isAdmin = currentUser?.role === 'admin';
  const adminAuthSection = document.getElementById('safeToDrawerAdminAuth');
  if (adminAuthSection) {
    adminAuthSection.style.display = isAdmin ? 'none' : 'block';
  }

  // Reset form
  document.getElementById('safeToDrawerAmount').value = '';
  document.getElementById('safeToDrawerReason').value = '';
  document.getElementById('safeToDrawerAdminPassword').value = '';

  // Show modal
  modal.classList.add('show');
  setTimeout(() => document.getElementById('safeToDrawerAmount').focus(), 100);
}

function updateSafeToDrawerBalance() {
  const walletSelect = document.getElementById('safeToDrawerWallet');
  const balanceEl = document.getElementById('safeToDrawerSafeBalance');
  if (!walletSelect || !balanceEl) return;

  const selectedWalletId = parseInt(walletSelect.value);
  const balances = window._safeWalletBalances || {};
  const walletBalance = balances[selectedWalletId] || 0;

  balanceEl.textContent = fmt(walletBalance) + ' ج.م';

  // تلوين الرصيد: أخضر إذا موجب، أحمر إذا صفر أو سالب
  balanceEl.style.color = walletBalance > 0 ? '#10b981' : '#ef4444';
}

function closeSafeToDrawerModal() {
  document.getElementById('safeToDrawerModal')?.classList.remove('show');
}

async function confirmSafeToDrawer() {
  const walletId = parseInt(document.getElementById('safeToDrawerWallet').value);
  const amount = Number(document.getElementById('safeToDrawerAmount').value || 0);
  const reason = document.getElementById('safeToDrawerReason').value.trim();
  const adminPassword = document.getElementById('safeToDrawerAdminPassword').value;

  // Validation
  if (!walletId) {
    showToast('الرجاء اختيار المحفظة', 'error');
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('safeToDrawerAmount').focus();
    return;
  }

  // التحقق من باسورد المدير للكاشير
  const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
  const isAdmin = currentUser?.role === 'admin';
  if (!isAdmin && !adminPassword) {
    showToast('الرجاء إدخال باسورد المدير', 'error');
    document.getElementById('safeToDrawerAdminPassword').focus();
    return;
  }

  const wallet = paymentWallets.find(w => w.id === walletId);
  if (!wallet) {
    showToast('المحفظة غير موجودة', 'error');
    return;
  }

  try {
    const res = await fetch('elos-db://safe-to-drawer-transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: amount,
        wallet_type: wallet.type,
        wallet_id: walletId,
        admin_password: isAdmin ? null : adminPassword,
        // ⚠️ «الخزنة» هنا **مقصودة**: النص ده بيتخزّن في `reason` في
        //    الداتابيز. توحيده لـ«الخزينة» بيخلط صفوف قديمة بجديدة في
        //    نفس العمود. التوحيد اتعمل على **النصوص المعروضة** بس.
        reason: reason || `سحب من الخزنة لدرج الكاش (${wallet.name})`
      })
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(errorText);
    }

    // Close modal
    closeSafeToDrawerModal();

    // Refresh cash drawer display
    await loadCashDrawerData();

    // Show success
    SoundFX.play('success');
    showToast(`✅ تم سحب ${fmt(amount)} ج.م من الخزينة إلى ${wallet.name}`, 'success', 5000);

  } catch (error) {
    Logger.error('Safe to drawer transfer error:', error);
    showToast('فشل السحب: ' + translateError(error.message), 'error');
  }
}

// (تم نقل تحويلات الأموال إلى قسم التحويلات المستقل — transfers.html/transfers.js)

// ═══════════════════════════════════════════════════════════════
// 🆕 DRAWER HISTORY MODAL - سجل حركات الدرج
// ═══════════════════════════════════════════════════════════════

let currentHistoryFilter = 'all';

function openDrawerHistoryModal() {
  const modal = document.getElementById('drawerHistoryModal');
  if (!modal) return;

  currentHistoryFilter = 'all';
  // Reset active tab
  document.querySelectorAll('.history-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.filter === 'all');
  });

  renderDrawerHistory('all');
  modal.classList.add('show');
}

function closeDrawerHistoryModal() {
  const modal = document.getElementById('drawerHistoryModal');
  if (modal) modal.classList.remove('show');
}

function filterDrawerHistory(filter) {
  currentHistoryFilter = filter;

  // Update active tab
  document.querySelectorAll('.history-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.filter === filter);
  });

  renderDrawerHistory(filter);
}

function renderDrawerHistory(filter = 'all') {
  const listEl = document.getElementById('drawerHistoryList');
  if (!listEl) return;

  // جمع كل الحركات من مصادر مختلفة
  let allTransactions = [];

  // 1. إضافة حركات الشفت (إيداعات وسحوبات يدوية)
  // ✅ منع التكرار: الحركة اللي اتسجلت في cash_ledger بتظهر من الدفتر تحت،
  //    فبنتجاهل نسخة الـlocalStorage — نفس اتفاقية قائمة "حركات اليوم".
  //    استثناء "مصروف": الدفتر بيتجاهل ref='expense' فبتظهر من هنا بس.
  const shiftTx = getShiftTransactions();
  shiftTx.forEach(tx => {
    if ((tx.type === 'withdraw' || tx.type === 'deposit') && tx.savedToDb && tx.category !== 'مصروف') {
      return;
    }
    // التحويل بين المحافظ بيتسجل في الدفتر سطر خروج + سطر دخول
    if (tx.type === 'wallet_transfer') return;
    // دفع المورد بيتسجل في الدفتر بـ ref = supplier_payment_<id>
    if (tx.type === 'supplier_payment') return;
    allTransactions.push({
      ...tx,
      source: 'shift'
    });
  });

  // 2. إضافة المبيعات من currentCashData (إذا متوفرة)
  // ⚠️ نستبعد البيع الآجل لأنه لا يدخل فلوس فعلية للدرج
  if (currentCashData && currentCashData.sales) {
    currentCashData.sales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit';

      // ✅ البيع الآجل لا يظهر في سجل الدرج - الفلوس الفعلية في cash_ledger
      if (isDeferred) return;

      const paidAmount = Number(sale.paid_now || 0);
      // تجاهل المبيعات بدون مبلغ مدفوع
      if (paidAmount === 0) return;

      allTransactions.push({
        type: 'sale',
        amount: paidAmount,
        wallet: pm === 'cash' ? 'cash' :
                pm === 'mobile_wallet' ? 'mobile_wallet' :
                pm === 'bank' || pm === 'transfer' ? 'bank' : 'cash',
        category: 'مبيعات',
        description: `${sale.type || ''} ${sale.model || 'جهاز'} - ${sale.customer_name || sale.client_name || 'عميل'}`.trim(),
        created_at: sale.created_at,
        source: 'sales'
      });
    });
  }

  // 3. إضافة حركات من ledger (مشتريات POS، تحصيلات، إلخ)
  if (currentCashData && currentCashData.ledgerTransactions) {
    currentCashData.ledgerTransactions.forEach(tx => {
      // تجاهل المبيعات (معروضة من sales)
      if (tx.ref === 'sale' || tx.ref === 'accessory_sale' || (tx.ref && tx.ref.startsWith('accessory_sale_'))) {
        return;
      }

      // ✅ "مصروف" بيظهر من حركات الشفت فوق (نفس اتفاقية "حركات اليوم")
      if (tx.ref === 'expense') return;

      let txType = tx.kind === 'in' ? 'deposit' : 'withdraw';
      let category = tx.note || tx.ref || '';

      // تحديد النوع حسب ref
      let isMoneyTransfer = false;
      if (tx.ref === 'pos_purchase') {
        category = 'شراء جهاز (POS)';
      } else if (tx.ref === 'safe_withdraw') {
        // ⚠️ قيمة متخزّنة (شوف الملاحظة فوق) — مش نص معروض
        category = 'سحب من الخزنة';
        txType = 'deposit'; // يدخل للدرج
      } else if (tx.ref === 'return') {
        category = 'مرتجع مبيعات';
      } else if (tx.ref && tx.ref.startsWith('client_payment_')) {
        category = 'تحصيل من عميل';
      } else if (tx.ref && tx.ref.startsWith('supplier_payment_')) {
        // نسخة الـlocalStorage اتجاهلت فوق — دي النسخة الرسمية من الدفتر
        txType = 'supplier_payment';
        category = 'دفع لمورد';
      } else if (tx.ref === 'wallet_transfer' || tx.ref === 'wallet_transfer_rollback') {
        // التحويل بين المحافظ (سطر خروج + سطر دخول من الدفتر) — نسخة
        // الـlocalStorage اتجاهلت فوق. بنعلّمه «تحويل» عشان يظهر في تاب
        // التحويلات بعنوانه الصح بدل ما يتحسب سحب/إيداع عادي
        category = 'تحويل';
      } else if (tx.ref && tx.ref.startsWith('money_transfer_out_')) {
        category = 'تحويلات - خروج';
        txType = 'money_transfer';
        isMoneyTransfer = true;
      } else if (tx.ref && tx.ref.startsWith('money_transfer_in_')) {
        category = 'تحويلات - دخول';
        txType = 'money_transfer';
        isMoneyTransfer = true;
      } else if (tx.ref && tx.ref.startsWith('money_transfer_commission_')) {
        category = 'تحويلات - عمولة';
        txType = 'money_transfer';
        isMoneyTransfer = true;
      }

      allTransactions.push({
        type: txType,
        amount: Number(tx.amount || 0),
        wallet: tx.wallet_type || 'cash',
        category: category,
        description: tx.note || '',
        created_at: tx.created_at,
        source: 'ledger',
        isMoneyTransfer: isMoneyTransfer
      });
    });
  }

  // ✅ v1.2.3: Per-User closing time
  const closingTimeKey = getLastClosingTimeKey();
  const lastClosingTime = localStorage.getItem(closingTimeKey) || null;

  // Filter by last closing time
  let transactions = allTransactions.filter(tx => {
    if (lastClosingTime) {
      let closingDateStr = lastClosingTime;
      if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
        closingDateStr = closingDateStr.replace(' ', 'T');
      }
      let txDateTime = tx.created_at;
      if (txDateTime && !txDateTime.includes('T') && !txDateTime.includes('Z')) {
        txDateTime = txDateTime.replace(' ', 'T');
      }
      const txTime = new Date(txDateTime).getTime();
      if (txTime <= new Date(closingDateStr).getTime()) {
        return false;
      }
    }
    return true;
  });

  // Apply type filter
  if (filter === 'transfers') {
    transactions = transactions.filter(tx => tx.category === 'تحويل' || tx.transfer_id || tx.isMoneyTransfer);
  } else if (filter === 'deposits') {
    transactions = transactions.filter(tx =>
      (tx.type === 'deposit' || tx.type === 'sale' || tx.type === 'client_payment') &&
      tx.category !== 'تحويل' && !tx.transfer_id && !tx.isMoneyTransfer
    );
  } else if (filter === 'withdraws') {
    transactions = transactions.filter(tx =>
      (tx.type === 'withdraw' || tx.type === 'supplier_payment') &&
      tx.category !== 'تحويل' && !tx.transfer_id && !tx.isMoneyTransfer
    );
  }

  // Sort by time (newest first)
  transactions.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  // ✅ حساب إجماليات الحركات المعروضة وتحديث البطاقات
  let totalIn = 0, totalOut = 0;
  transactions.forEach(tx => {
    // التحويل الداخلي بين المحافظ صافيه صفر — مش داخل ولا خارج حقيقي
    if (tx.category === 'تحويل' || tx.transfer_id) return;
    if (tx.type === 'sale' || tx.type === 'deposit' || tx.type === 'client_payment') {
      totalIn += Number(tx.amount || 0);
    } else if (tx.type === 'withdraw' || tx.type === 'supplier_payment') {
      totalOut += Number(tx.amount || 0);
    }
    // money_transfer: العمولة = in، الخروج/الدخول يُحسبان حسب الـ ref
    if (tx.type === 'money_transfer') {
      if (tx.category === 'تحويلات - عمولة' || tx.category === 'تحويلات - دخول') {
        totalIn += Number(tx.amount || 0);
      } else if (tx.category === 'تحويلات - خروج') {
        totalOut += Number(tx.amount || 0);
      }
    }
  });
  const net = totalIn - totalOut;
  const summaryInEl = document.getElementById('histSummaryIn');
  const summaryOutEl = document.getElementById('histSummaryOut');
  const summaryNetEl = document.getElementById('histSummaryNet');
  const summaryCountEl = document.getElementById('histSummaryCount');
  if (summaryInEl) summaryInEl.textContent = fmt(totalIn);
  if (summaryOutEl) summaryOutEl.textContent = fmt(totalOut);
  if (summaryNetEl) {
    summaryNetEl.textContent = (net >= 0 ? '+' : '') + fmt(net);
    summaryNetEl.style.color = net >= 0 ? '#10b981' : '#ef4444';
  }
  if (summaryCountEl) summaryCountEl.textContent = transactions.length;

  if (transactions.length === 0) {
    listEl.innerHTML = `
      <div class="history-empty">
        <div class="history-empty-icon">📭</div>
        <div>لا توجد حركات${filter !== 'all' ? ' من هذا النوع' : ''}</div>
      </div>
    `;
    return;
  }

  const walletLabels = {
    cash: '💵 كاش',
    mobile_wallet: '📱 محفظة',
    bank: '🏦 بنك'
  };

  listEl.innerHTML = transactions.map(tx => {
    let icon, iconClass, title, amountClass;
    const wallet = walletLabels[tx.wallet] || walletLabels.cash;
    const time = tx.created_at ? new Date(tx.created_at).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '';

    if (tx.type === 'sale') {
      // مبيعات
      icon = '🧾';
      iconClass = 'sale';
      title = `مبيعات (${wallet})`;
      amountClass = 'positive';
    } else if (tx.type === 'money_transfer') {
      // تحويل رصيد (فودافون كاش، إلخ)
      icon = '💱';
      iconClass = 'transfer';
      title = tx.category + ` (${wallet})`;
      amountClass = tx.category === 'تحويلات - خروج' ? 'negative' : 'positive';
    } else if (tx.category === 'تحويل' || tx.transfer_id) {
      // تحويل بين محافظ
      icon = '🔄';
      iconClass = 'transfer';
      title = tx.type === 'withdraw' ? `تحويل من ${wallet}` : `تحويل إلى ${wallet}`;
      amountClass = 'neutral';
    } else if (tx.type === 'deposit' || tx.type === 'client_payment') {
      // إيداع
      icon = '📥';
      iconClass = 'deposit';
      title = tx.type === 'client_payment' ? `تحصيل من عميل (${wallet})` : `إيداع (${wallet})`;
      amountClass = 'positive';
    } else {
      // سحب
      icon = '📤';
      iconClass = 'withdraw';
      title = tx.type === 'supplier_payment' ? `دفع لمورد (${wallet})` : `سحب (${wallet})`;
      amountClass = 'negative';
    }

    const desc = tx.description || tx.category || '-';

    return `
      <div class="history-item">
        <div class="history-item-icon ${iconClass}">${icon}</div>
        <div class="history-item-info">
          <div class="history-item-title">${escapeHtml(title)}</div>
          <div class="history-item-desc">${escapeHtml(desc)}</div>
        </div>
        <div class="history-item-amount">
          <div class="amount ${amountClass}">${(tx.type === 'withdraw' || tx.type === 'supplier_payment' || (tx.type === 'money_transfer' && tx.category === 'تحويلات - خروج')) ? '-' : '+'}${fmt(tx.amount)}</div>
          <div class="time">${time}</div>
        </div>
      </div>
    `;
  }).join('');
}

// Close modal when clicking outside
document.getElementById('drawerHistoryModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeDrawerHistoryModal();
});

// ═══════════════════════════════════════════════════════════════
// 🆕 COLLAPSIBLE TRANSACTIONS SECTION
// ═══════════════════════════════════════════════════════════════

function toggleTransactionsSection() {
  const section = document.getElementById('transactionsSection');
  if (!section) return;

  section.classList.toggle('collapsed');

  // حفظ الحالة في localStorage
  const isCollapsed = section.classList.contains('collapsed');
  localStorage.setItem('drawer_transactions_collapsed', isCollapsed ? '1' : '0');
}

// استعادة حالة الطي عند فتح الـ modal
function restoreTransactionsCollapseState() {
  const section = document.getElementById('transactionsSection');
  if (!section) return;

  const isCollapsed = localStorage.getItem('drawer_transactions_collapsed') === '1';
  if (isCollapsed) {
    section.classList.add('collapsed');
  } else {
    section.classList.remove('collapsed');
  }
}

// Filter Cash Transactions
function filterCashTransactions(filter) {
  // Update active tab - يدعم كل من التصميم القديم والجديد
  document.querySelectorAll('.cash-tab-btn, .drawer-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });

  // Render filtered transactions
  renderCashTransactionsList(filter);
}

// ═══════════════════════════════════════════════════════════════
// ✏️ تعديل فاتورة = **زوج** قيود، والدرج كان بيعرض نصه
// ───────────────────────────────────────────────────────────────
// تعديل البيعة بيكتب قيدين في نفس اللحظة:
//    out  `sale_edit_reversal`  بقيمة الفاتورة **القديمة** كاملة
//    in   `sale`                بقيمة الفاتورة **الجديدة** كاملة
// الصافي = فرق التعديل، والرصيد بيطلع صح لأنه بيتحسب من الدفتر كله.
//
// 🔴 بس العرض كان بيستبعد `ref='sale'` (لأن المبيعات بتتحسب من جدول
//    `sales`) ومابيستبعدش العاكس — فالنص السالب بس هو اللي بيبان.
//    عميل خفّض فاتورتين بـ300 و500 شاف في درجه «سحب 43,600» وسطرين
//    بقيمة الفاتورتين كاملة، والرصيد بيقول -800. رعب من غير سبب.
//
// الدالة دي بتلمّ الزوج في حركة واحدة بفرقها الحقيقي.
//
// ⚠️ المطابقة بالفاتورة **وبنفس لحظة الإنشاء**: القيدين بيتكتبوا في
//    transaction واحد فتوقيتهم متطابق، والقيد الأصلي للبيعة (لو التعديل
//    في نفس اليوم) توقيته مختلف — فمستحيل يتلخبطوا.
// ═══════════════════════════════════════════════════════════════
function pairSaleEditAdjustments(ledgerTx) {
  const out = [];
  if (!Array.isArray(ledgerTx)) return out;
  const invOf = (note) => {
    const m = String(note || '').match(/فاتورة#(\d+)/);
    return m ? m[1] : null;
  };
  const readds = ledgerTx.filter(t => t && t.ref === 'sale' && t.kind === 'in');
  ledgerTx.forEach(rev => {
    if (!rev || rev.ref !== 'sale_edit_reversal') return;
    const inv = invOf(rev.note);
    const mate = readds.find(t => invOf(t.note) === inv && t.created_at === rev.created_at);
    const oldAmount = Number(rev.amount) || 0;
    const newAmount = mate ? (Number(mate.amount) || 0) : 0;   // بلا قيد جديد = البيعة بقت آجل
    out.push({
      saleId: inv,
      oldAmount,
      newAmount,
      delta: newAmount - oldAmount,          // سالب = فلوس رجعت للعميل
      created_at: rev.created_at,
      wallet_id: rev.wallet_id,
      wallet_type: rev.wallet_type || 'cash',
      label: String(rev.note || '').replace(/^عكس:\s*/, '').replace(/\s*\(تعديل بواسطة.*$/, '').trim(),
    });
  });
  return out;
}

// Render Cash Transactions List
function renderCashTransactionsList(filter = 'all') {
  const listEl = document.getElementById('drawerTransactionsList');
  if (!listEl) return;
  
  // Combine sales and shift transactions
  let allTransactions = [];
  
  // Add sales from currentCashData
  // ⚠️ نستبعد البيع الآجل (deferred) لأنه لا يدخل فلوس فعلية للدرج
  // ⚠️ البيع الآجل ممكن يكون: 'deferred', 'DEFERRED', 'credit' أو أي صيغة
  if (currentCashData && currentCashData.sales) {
    currentCashData.sales.forEach(sale => {
      const pm = (sale.payment_method || 'cash').toLowerCase();
      const isDeferred = pm === 'deferred' || pm === 'credit';

      // ✅ البيع الآجل الكامل: لا يدخل فلوس → لا يظهر في الدرج
      // ⚠️ paid_now في بعض الفواتير القديمة = sell_price حتى لو آجل
      if (isDeferred) {
        // لا نعرض البيع الآجل في حركات الدرج نهائياً
        // الفلوس الفعلية اللي دخلت مسجلة في cash_ledger وبتظهر من هناك
        return;
      }

      // 🔄 الكاش الفعلي الداخل بس — جزء الاستبدال تحصيل عيني مش بيدخل الدرج
      const paidAmount = cashPaidPortion(Number(sale.paid_now || 0), sale.payment_methods);
      // إذا كان المبلغ المدفوع = 0، لا نعرضه في حركات الدرج
      if (paidAmount === 0) {
        return;
      }
      allTransactions.push({
        type: 'sale',
        amount: paidAmount,
        title: `${sale.type || ''} ${sale.model || 'جهاز'}`.trim(),
        description: sale.customer_name || sale.client_name || 'عميل',
        created_at: sale.created_at,
        method: sale.payment_method || 'cash',
        isDeferred: false
      });
    });
  }
  
  // Add deposits and withdraws from localStorage
  // ⚠️ نستبعد دفعات الموردين والعملاء من العرض (تظهر في أماكنها المخصصة)
  const shiftTx = getShiftTransactions();
  shiftTx.forEach(tx => {
    // تجاهل دفعات الموردين والعملاء - هذه تظهر في أقسامها المخصصة
    if (tx.type === 'supplier_payment' || tx.type === 'client_payment') {
      return;
    }
    // ✅ منع التكرار في العرض: الحركة المتسجلة في cash_ledger بتظهر من الدفتر
    //    (كانت بتظهر مرتين: مرة "سحب/إيداع" من هنا ومرة "مسحوبات/إيداع" من الدفتر).
    //    استثناء "مصروف": الدفتر بيتجاهل ref='expense' فبتظهر من هنا بس.
    if ((tx.type === 'withdraw' || tx.type === 'deposit') && tx.savedToDb && tx.category !== 'مصروف') {
      return;
    }
    // ✅ التحويل بين المحافظ بيتسجل دايماً في cash_ledger (سطر خروج + سطر دخول
    //    بيظهروا من الدفتر) — سطر الـlocalStorage كان بيخليه يظهر 3 مرات
    if (tx.type === 'wallet_transfer') {
      return;
    }
    allTransactions.push({
      type: tx.type,
      amount: tx.amount,
      title: tx.category,
      description: tx.description,
      created_at: tx.created_at
    });
  });

  // Add ledger transactions from database (POS purchases, etc.)
  // ⚠️ نتجاهل عمليات الخزينة الرئيسية لأنها ليست عمليات درج الكاش
  if (currentCashData && currentCashData.ledgerTransactions) {
    // العمليات التي نتجاهلها - عمليات الخزينة الرئيسية:
    const ignoredRefs = [
      'sale', 'accessory_sale',           // مبيعات - معروضة من جدول sales
      'purchase', 'device_purchase',       // شراء أجهزة من موردين
      'accessory_purchase', 'accessory_invoice', // شراء إكسسوارات من موردين
      'supplier_payment',                  // سداد موردين
      'expense', 'safe_expense',           // مصروفات الخزينة
      'capital_withdrawal',                // سحب رأس مال
      'loan_payment',                      // سداد قرض
      'partner_withdrawal'                 // سحب شريك
    ];

    currentCashData.ledgerTransactions.forEach(tx => {
      // تجاهل عمليات البيع - أصلاً معروضة من المبيعات
      if (ignoredRefs.includes(tx.ref)) {
        return;
      }

      // ✏️ القيد العاكس بيتعرض مضموماً لقيده المقابل تحت (بفرق التعديل)
      if (tx.ref === 'sale_edit_reversal') {
        return;
      }

      // تجاهل مبيعات الإكسسوارات (ref = accessory_sale_123)
      if (tx.ref && tx.ref.startsWith('accessory_sale_')) {
        return;
      }

      // تجاهل سداد الموردين والشركاء - عمليات خزنة
      if (tx.ref && (tx.ref.startsWith('supplier_payment_') || tx.ref.startsWith('partner_'))) {
        return;
      }

      // ✅ تجاهل عمليات الخزينة الأخرى (kind='out')
      if (tx.kind === 'out' && tx.ref && [
        'device_purchase', 'purchase', 'accessory_purchase', 'accessory_invoice',
        'supplier_payment', 'expense', 'safe_expense', 'capital_withdrawal',
        'loan_payment', 'partner_withdrawal'
      ].includes(tx.ref)) {
        return;
      }

      // ✅ تجاهل مرتجعات التوريد (purchase returns) - هذه تذهب للخزنة الرئيسية وليس درج الكاش
      // مرتجعات التوريد تكون kind='in' (فلوس داخلة من المورد)
      // ⚠️ لا نتجاهل 'return' أو 'accessory_return' لأنها مرتجعات مبيعات للعميل (kind='out')
      if (tx.kind === 'in' && tx.ref && (
          tx.ref === 'purchase_return_settlement' ||
          tx.ref === 'invoice_return' ||
          tx.ref === 'quick_return' ||
          tx.ref.includes('purchase_return')
      )) {
        return;
      }

      const isWithdraw = tx.kind === 'out';

      // تسميات المحافظ
      const walletLabels = {
        'cash': 'كاش',
        'mobile_wallet': 'محفظة',
        'bank': 'بنك'
      };
      const walletLabel = tx.wallet_type && tx.wallet_type !== 'cash' ? ` (${walletLabels[tx.wallet_type] || tx.wallet_type})` : '';

      // تحديد نوع العملية والعنوان والأيقونة والوصف
      let txType = isWithdraw ? 'withdraw' : 'deposit';
      let title = isWithdraw ? 'مسحوبات' : 'إيداع';
      let icon = isWithdraw ? '📤' : '📥';
      let description = '';

      if (tx.ref === 'pos_purchase') {
        txType = 'withdraw';
        title = 'شراء جهاز (POS)' + walletLabel;
        icon = '📱';
        description = tx.note || 'شراء جهاز من نقطة البيع';
      } else if (tx.ref === 'safe_withdraw') {
        txType = 'deposit';
        title = 'تحويل من الخزينة' + walletLabel;
        icon = '🏦';
        description = tx.note || 'تحويل رصيد من الخزينة الرئيسية لدرج الكاش';
      } else if (tx.ref === 'drawer_transfer') {
        txType = 'deposit';
        title = 'تحويل للدرج' + walletLabel;
        icon = '💰';
        description = tx.note || 'تحويل رصيد للدرج';
      } else if (tx.ref === 'return') {
        txType = 'withdraw';
        title = 'مرتجع مبيعات' + walletLabel;
        icon = '↩️';
        description = tx.note || 'مرتجع مبيعات جهاز للعميل';
      } else if (tx.ref === 'accessory_return') {
        txType = 'withdraw';
        title = 'مرتجع إكسسوار' + walletLabel;
        icon = '↩️';
        description = tx.note || 'مرتجع إكسسوار للعميل';
      } else if (tx.ref === 'repair_part_return') {
        txType = 'withdraw';
        title = 'مرتجع قطعة غيار' + walletLabel;
        icon = '↩️';
        description = tx.note || 'مرتجع قطعة غيار للعميل';
      } else if (tx.ref === 'client_payment' || (tx.ref && tx.ref.startsWith('client_payment_'))) {
        txType = 'deposit';
        title = 'تحصيل من عميل' + walletLabel;
        icon = '💵';
        description = tx.note || 'تحصيل دفعة من عميل';
      } else if (tx.ref === 'expense') {
        txType = 'withdraw';
        title = 'مصروفات' + walletLabel;
        icon = '💸';
        description = tx.note || 'مصروفات';
      } else if (tx.ref && tx.ref.startsWith('repair_part_sale_')) {
        txType = 'sale';
        title = 'بيع قطعة غيار' + walletLabel;
        icon = '🔧';
        description = tx.note || 'بيع قطعة غيار';
      } else if (tx.ref && tx.ref.startsWith('money_transfer_out_')) {
        txType = 'withdraw';
        title = 'تحويلات - خروج' + walletLabel;
        icon = '💱';
        description = tx.note || 'سحب لخدمة تحويل رصيد';
      } else if (tx.ref && tx.ref.startsWith('money_transfer_in_')) {
        txType = 'deposit';
        title = 'تحويلات - دخول' + walletLabel;
        icon = '💱';
        description = tx.note || 'إيداع من خدمة تحويل رصيد';
      } else if (tx.ref && tx.ref.startsWith('money_transfer_commission_')) {
        txType = 'deposit';
        title = 'تحويلات - عمولة' + walletLabel;
        icon = '💱';
        description = tx.note || 'عمولة خدمة تحويل رصيد';
      } else if (tx.ref === 'wallet_transfer') {
        txType = isWithdraw ? 'withdraw' : 'deposit';
        title = 'تحويل بين محافظ' + walletLabel;
        icon = '🔄';
        description = tx.note || 'تحويل رصيد بين المحافظ';
      } else {
        // حركات غير معروفة - نعرض الملاحظة أو وصف عام
        // ✅ لو الحركة ليها تصنيف (سحب عادي/سحب شخصي/إيداع...) نستخدمه كعنوان
        //    بدل "مسحوبات" العامة — ده صف السحب/الإيداع اليدوي من المحفظة
        if (tx.category) title = tx.category + walletLabel;
        description = tx.note || (isWithdraw ? 'سحب من الدرج' : 'إيداع في الدرج');
      }

      allTransactions.push({
        type: txType,
        amount: Number(tx.amount || 0),
        title: title,
        description: description,
        created_at: tx.created_at,
        icon: icon,
        isLedger: true // علامة إنها من الداتابيز
      });
    });
  }

  // Sort by date (newest first) - memoize if same data
  // ✏️ تعديلات الفواتير — حركة واحدة بفرقها الحقيقي بدل زوج القيود
  //    (السطر بيقول الفرق **والقيمتين** عشان اللي بيراجع مايحتاجش يفتح الفاتورة)
  pairSaleEditAdjustments((currentCashData && currentCashData.ledgerTransactions) || []).forEach(adj => {
    if (Math.abs(adj.delta) < 0.005) return;          // تعديل مالمسّش الفلوس
    const down = adj.delta < 0;
    allTransactions.push({
      type: down ? 'withdraw' : 'deposit',
      amount: Math.abs(adj.delta),
      title: (down ? 'تخفيض فاتورة' : 'زيادة فاتورة') + (adj.saleId ? ` #${adj.saleId}` : ''),
      description: `${adj.label} — ${fmt(adj.oldAmount)} ← ${fmt(adj.newAmount)} ج.م`,
      created_at: adj.created_at,
      method: adj.wallet_type,
    });
  });

  allTransactions.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  
  // Filter
  if (filter !== 'all') {
    if (filter === 'sales') {
      allTransactions = allTransactions.filter(tx => tx.type === 'sale');
    } else if (filter === 'deposits') {
      allTransactions = allTransactions.filter(tx => tx.type === 'deposit' || tx.type === 'client_payment');
    } else if (filter === 'withdraws') {
      allTransactions = allTransactions.filter(tx => tx.type === 'withdraw' || tx.type === 'supplier_payment');
    }
  }
  
  if (allTransactions.length === 0) {
    listEl.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--muted);">لا توجد حركات</div>';
    PerfMonitor.end('renderCashTransactionsList');
    return;
  }
  
  PerfMonitor.start('renderCashTransactionsList');
  
  // ✅ PATCH 1: Use DocumentFragment + virtualization + pre-parse dates
  const fragment = document.createDocumentFragment();
  const shouldVirtualize = allTransactions.length > VIRTUAL_LIST_THRESHOLD;
  const itemsToRender = shouldVirtualize ? allTransactions.slice(0, VIRTUAL_LIST_WINDOW) : allTransactions;
  
  // Pre-parse dates to avoid repeated parsing
  const transactionsWithParsedDates = itemsToRender.map(tx => ({
    ...tx,
    parsedTime: tx.created_at ? new Date(tx.created_at).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : ''
  }));
  
  transactionsWithParsedDates.forEach(tx => {
    const time = tx.parsedTime;
    
    let iconClass = 'sale';
    let icon = tx.icon || '🧾';
    let itemClass = 'sale-item';
    let valueClass = 'positive';
    let sign = '+';

    if (tx.type === 'deposit' || tx.type === 'client_payment') {
      iconClass = 'deposit';
      icon = tx.icon || (tx.type === 'client_payment' ? '💰' : '📥');
      itemClass = 'deposit-item';
      valueClass = 'positive';
      sign = '+';
    } else if (tx.type === 'withdraw' || tx.type === 'supplier_payment') {
      iconClass = 'withdraw';
      icon = tx.icon || (tx.type === 'supplier_payment' ? '💸' : '📤');
      itemClass = 'withdraw-item';
      valueClass = 'negative';
      sign = '-';
    }
    
    const div = document.createElement('div');
    div.className = `cash-tx-item ${itemClass}`;
    div.innerHTML = `
      <div class="cash-tx-item-icon ${iconClass}">${icon}</div>
      <div class="cash-tx-item-info">
        <div class="cash-tx-item-title">${tx.title}</div>
        <div class="cash-tx-item-desc">${tx.description}</div>
      </div>
      <div class="cash-tx-item-amount">
        <div class="cash-tx-item-value ${valueClass}">${sign}${fmt(tx.amount)}</div>
        <div class="cash-tx-item-time">${time}</div>
      </div>
    `;
    fragment.appendChild(div);
  });
  
  // Clear and append in one operation
  listEl.innerHTML = '';
  listEl.appendChild(fragment);
  
  // Show "load more" indicator if virtualized
  if (shouldVirtualize && allTransactions.length > VIRTUAL_LIST_WINDOW) {
    const loadMoreDiv = document.createElement('div');
    loadMoreDiv.style.cssText = 'text-align: center; padding: 12px; color: var(--muted); font-size: 12px;';
    loadMoreDiv.textContent = `عرض ${VIRTUAL_LIST_WINDOW} من ${allTransactions.length} عملية`;
    listEl.appendChild(loadMoreDiv);
  }
  
  PerfMonitor.end('renderCashTransactionsList');
}

// Override loadCashDrawerData to include local transactions + accessories
const originalLoadCashDrawerData = loadCashDrawerData;
loadCashDrawerData = async function() {
  UILoader.show('جاري تحميل بيانات الدرج...', 'cash');
  try {
    // 🔧 استخدام التاريخ المحلي بدل UTC
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    // ✅ v1.2.4: Get current user for per-user filtering
    const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const userId = currentUser?.id;
    const userFilter = userId ? `&user_id=${userId}` : '';
    // 🔍 DEBUG: Log user info for troubleshooting
    console.log('[CASH-DRAWER] 🔐 Current User:', {
      fromWindow: window.currentUser,
      fromLocalStorage: localStorage.getItem('currentUser'),
      userId: userId,
      username: currentUser?.username,
      userFilter: userFilter
    });

    // ✅ v1.2.4: Get last closing time FIRST to determine date range
    const closingTimeKeyOverride = getLastClosingTimeKey();
    const lastClosingTime = SessionCache.get(closingTimeKeyOverride, false) || null;

    // تحديد تاريخ البداية للجلب
    let fromDate = today;
    if (lastClosingTime) {
      // استخراج التاريخ من وقت آخر تقفيل
      let closingDateStr = lastClosingTime;
      if (closingDateStr.includes('T')) {
        fromDate = closingDateStr.split('T')[0];
      } else if (closingDateStr.includes(' ')) {
        fromDate = closingDateStr.split(' ')[0];
      } else {
        fromDate = closingDateStr.substring(0, 10);
      }
    } else {
      // لو مفيش تقفيل سابق، نجيب من 30 يوم للخلف
      const thirtyDaysAgo = new Date(now);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      fromDate = `${thirtyDaysAgo.getFullYear()}-${String(thirtyDaysAgo.getMonth() + 1).padStart(2, '0')}-${String(thirtyDaysAgo.getDate()).padStart(2, '0')}`;
    }

    // ✅ v1.2.4: Load device sales from last closing date to today (with user filter)
    // ✅ FIX: include_returned=true لأن المرتجعات بتتحسب في salesCash ثم تتخصم بشكل منفصل من returnsTotalCash
    const salesURL = `elos-db://sales?from=${fromDate}&to=${today}${userFilter}&include_returned=true`;
    console.log('[CASH-DRAWER] 🔍 Fetching sales from:', salesURL);
    const salesRes = await fetch(salesURL);
    if (!salesRes.ok) throw new Error('فشل تحميل المبيعات');
    const deviceSales = await salesRes.json();

    // 🔍 DEBUG v1.2.5: Log returned sales with their user_ids
    console.log('[CASH-DRAWER] 🔍 Sales received:', deviceSales.length);
    if (deviceSales.length > 0) {
      const salesInfo = deviceSales.map(s => ({
        id: s.id,
        user_id: s.user_id,
        username: s.username,
        amount: s.sell_price
      }));
      console.log('[CASH-DRAWER] 🔍 Sales details:', salesInfo);
    }

    // ✅ v1.2.4: Load accessory sales from last closing date to today (with user filter)
    // ✅ FIX: نضيف include_returned=true عشان نشوف المبيعات المرتجعة
    // لأن cash_ledger فيه البيعة الأصلية (kind='in') + المرتجع (kind='out') ولازم الفرونتند يكون متسق
    const accessoryRes = await fetch(`elos-db://accessory-movements?type=sale&include_returned=true&from=${fromDate}&to=${today}${userFilter}`);
    let accessorySales = [];
    if (accessoryRes.ok) {
      const accessoryData = await accessoryRes.json();
      accessorySales = Array.isArray(accessoryData) ? accessoryData : (accessoryData.movements || []);
      Logger.log('[CASH-DRAWER] Accessory sales loaded:', accessorySales.length);
    }

    // ✅ FIX: جلب مبيعات قطع الغيار لحساب الربح
    const rpSalesRes = await fetch(`elos-db://repair-parts-pos-sales?from=${fromDate}&to=${today}`);
    let repairPartsPosSales = [];
    if (rpSalesRes.ok) {
      const rpData = await rpSalesRes.json();
      repairPartsPosSales = Array.isArray(rpData) ? rpData : (rpData.sales || []);
      Logger.log('[CASH-DRAWER] Repair parts POS sales loaded:', repairPartsPosSales.length);
    }

    Logger.log('[CASH-DRAWER] 📊 Data loaded:', {
      deviceSales: deviceSales.length,
      accessorySales: accessorySales.length,
      fromDate: fromDate,
      lastClosingTime: lastClosingTime || 'NO CLOSING TIME (showing all sales from ' + fromDate + ')'
    });

    // Filter completed AND returned device sales after last closing
    // ✅ نحسب المرتجعة لأن المرتجعات تُخصم بشكل منفصل من المحفظة المختارة
    let completedDeviceSales = deviceSales.filter(s => s.status === 'completed' || s.status === 'returned');
    let filteredAccessorySales = [...accessorySales];

    if (lastClosingTime) {
      // 🔧 Fix: معالجة صيغة التاريخ من DB (بدون T) لتكون local time
      let closingDateStr = lastClosingTime;
      if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
        closingDateStr = closingDateStr.replace(' ', 'T');
      }
      const closingTimestamp = new Date(closingDateStr).getTime();

      completedDeviceSales = completedDeviceSales.filter(s => {
        let saleDateTime = s.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        return new Date(saleDateTime).getTime() > closingTimestamp;
      });

      filteredAccessorySales = filteredAccessorySales.filter(s => {
        let saleDateTime = s.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
          saleDateTime = saleDateTime.replace(' ', 'T');
        }
        return new Date(saleDateTime).getTime() > closingTimestamp;
      });
    }

    // Calculate sales totals by payment method
    let salesCash = 0;
    let salesCard = 0;
    let salesTransfer = 0;

    // Device sales
    completedDeviceSales.forEach(sale => {
      // ✅ FIX: للبيع الآجل نستخدم paid_now فقط (لا نستخدم sell_price كـ fallback)
      // إذا كان البيع آجل (deferred) أو له remaining > 0، نستخدم paid_now فقط
      const isDeferred = sale.payment_method === 'deferred' || Number(sale.remaining || 0) > 0;
      // 🐛 FIX (عجز وهمي): لا نقع على sell_price لما paid_now=0 صريحة (بيع غير مدفوع اتسجّل cash).
      // نستخدم paid_now لو موجودة (حتى لو 0)؛ الـ fallback لـ sell_price فقط لو paid_now = null (بيانات قديمة).
      const paidAmount = isDeferred
        ? Number(sale.paid_now || 0)  // للآجل: فقط المدفوع فعلياً
        : Number(sale.paid_now != null ? sale.paid_now : (sale.sell_price || 0));

      // تجاهل البيع الآجل الكامل (لم يدفع شيء)
      if (paidAmount === 0) return;

      const method = sale.payment_method || 'cash';

      switch (method) {
        case 'cash':
          salesCash += paidAmount;
          break;
        case 'mobile_wallet':
        case 'card': // للتوافق مع البيانات القديمة
          salesCard += paidAmount;
          break;
        case 'bank':
        case 'transfer': // للتوافق مع البيانات القديمة
          salesTransfer += paidAmount;
          break;
        case 'mixed':
          // ✅ للبيع المقسم: توزيع المبلغ حسب المحافظ المختلفة
          if (paidAmount > 0 && sale.payment_methods) {
            try {
              const methods = typeof sale.payment_methods === 'string'
                ? JSON.parse(sale.payment_methods)
                : sale.payment_methods;
              const pmTotal = methods.reduce((sum, pm) => sum + Number(pm.amount || 0), 0);
              if (pmTotal > 0) {
                let distributedSoFar = 0;
                methods.forEach((pm, index) => {
                  const pmOriginal = Number(pm.amount || 0);
                  if (pmOriginal <= 0) return;
                  let amt;
                  if (index === methods.length - 1) {
                    amt = elosRound((paidAmount - distributedSoFar));
                  } else {
                    amt = elosRound(paidAmount * (pmOriginal / pmTotal));
                  }
                  distributedSoFar += amt;
                  if (pm.method === 'cash') salesCash += amt;
                  else if (pm.method === 'mobile_wallet' || pm.method === 'card') salesCard += amt;
                  else if (pm.method === 'bank' || pm.method === 'transfer') salesTransfer += amt;
                  else if (pm.method !== 'trade_in') salesCash += amt; // 🔄 الاستبدال تحصيل عيني — مش كاش
                });
              } else {
                salesCash += paidAmount;
              }
            } catch (e) {
              salesCash += paidAmount;
            }
          } else {
            salesCash += paidAmount;
          }
          break;
        case 'deferred':
          // ✅ للبيع الآجل: إضافة المدفوع للمحفظة المناسبة
          // إذا دفع جزء، يتم تسجيله حسب المحفظة المستخدمة
          if (paidAmount > 0 && sale.payment_methods) {
            try {
              const methods = typeof sale.payment_methods === 'string'
                ? JSON.parse(sale.payment_methods)
                : sale.payment_methods;
              methods.forEach(pm => {
                const amt = Number(pm.amount || 0);
                if (pm.method === 'cash') salesCash += amt;
                else if (pm.method === 'mobile_wallet' || pm.method === 'card') salesCard += amt;
                else if (pm.method === 'bank' || pm.method === 'transfer') salesTransfer += amt;
                else if (pm.method !== 'trade_in') salesCash += amt; // 🔄 الاستبدال تحصيل عيني — مش كاش
              });
            } catch (e) {
              // fallback: add to cash
              salesCash += paidAmount;
            }
          }
          break;
        default:
          salesCash += paidAmount;
      }
    });

    // Accessory sales
    filteredAccessorySales.forEach(sale => {
      // ✅ FIX: للبيع الآجل نستخدم paid_amount فقط (لا نستخدم total_price كـ fallback)
      const isDeferred = sale.payment_method === 'deferred' || Number(sale.remaining || 0) > 0;
      // 🐛 FIX (عجز وهمي): نفس منطق الأجهزة — لا نقع على total_price لما paid_amount=0 صريحة.
      const paidAmount = isDeferred
        ? Number(sale.paid_amount || 0)  // للآجل: فقط المدفوع فعلياً
        : Number(sale.paid_amount != null ? sale.paid_amount : (sale.total_price || 0));

      // تجاهل البيع الآجل الكامل (لم يدفع شيء)
      if (paidAmount === 0) return;

      const method = sale.payment_method || 'cash';

      switch (method) {
        case 'cash':
          salesCash += paidAmount;
          break;
        case 'mobile_wallet':
        case 'card': // للتوافق مع البيانات القديمة
          salesCard += paidAmount;
          break;
        case 'bank':
        case 'transfer': // للتوافق مع البيانات القديمة
          salesTransfer += paidAmount;
          break;
        case 'mixed':
          // ✅ للبيع المقسم: توزيع المبلغ حسب المحافظ المختلفة
          if (paidAmount > 0 && sale.payment_methods) {
            try {
              const methods = typeof sale.payment_methods === 'string'
                ? JSON.parse(sale.payment_methods)
                : sale.payment_methods;
              const pmTotal = methods.reduce((sum, pm) => sum + Number(pm.amount || 0), 0);
              if (pmTotal > 0) {
                let distributedSoFar = 0;
                methods.forEach((pm, index) => {
                  const pmOriginal = Number(pm.amount || 0);
                  if (pmOriginal <= 0) return;
                  let amt;
                  if (index === methods.length - 1) {
                    amt = elosRound((paidAmount - distributedSoFar));
                  } else {
                    amt = elosRound(paidAmount * (pmOriginal / pmTotal));
                  }
                  distributedSoFar += amt;
                  if (pm.method === 'cash') salesCash += amt;
                  else if (pm.method === 'mobile_wallet' || pm.method === 'card') salesCard += amt;
                  else if (pm.method === 'bank' || pm.method === 'transfer') salesTransfer += amt;
                  else if (pm.method !== 'trade_in') salesCash += amt; // 🔄 الاستبدال تحصيل عيني — مش كاش
                });
              } else {
                salesCash += paidAmount;
              }
            } catch (e) {
              salesCash += paidAmount;
            }
          } else {
            salesCash += paidAmount;
          }
          break;
        case 'deferred':
          // ✅ للبيع الآجل: إضافة المدفوع للمحفظة المناسبة
          if (paidAmount > 0 && sale.payment_methods) {
            try {
              const methods = typeof sale.payment_methods === 'string'
                ? JSON.parse(sale.payment_methods)
                : sale.payment_methods;
              methods.forEach(pm => {
                const amt = Number(pm.amount || 0);
                if (pm.method === 'cash') salesCash += amt;
                else if (pm.method === 'mobile_wallet' || pm.method === 'card') salesCard += amt;
                else if (pm.method === 'bank' || pm.method === 'transfer') salesTransfer += amt;
                else if (pm.method !== 'trade_in') salesCash += amt; // 🔄 الاستبدال تحصيل عيني — مش كاش
              });
            } catch (e) {
              salesCash += paidAmount;
            }
          }
          break;
        default:
          salesCash += paidAmount;
      }
    });

    // Calculate profit (for admin only)
    let profitTotal = 0;
    // Device sales profit: sell_price - discount - purchase_cost
    // ✅ FIX: المرتجعات لا تُحسب في الربح - الصفقة ألغيت فلا ربح ولا خسارة
    completedDeviceSales.forEach(sale => {
      if (sale.status === 'returned') return; // مرتجع → تجاهل تماماً
      const sellPrice = Number(sale.sell_price || 0);
      const discount = Number(sale.discount || 0);
      const buyPrice = Number(sale.purchase_cost || 0);
      profitTotal += sellPrice - discount - buyPrice;
    });
    // Accessory sales profit: total_price (after discount) - cost
    // ✅ FIX: المرتجعات لا تُحسب في الربح
    filteredAccessorySales.forEach(sale => {
      if (sale.status === 'returned') return; // مرتجع → تجاهل تماماً
      const quantity = Math.abs(Number(sale.quantity || 1));
      const discount = Number(sale.discount || 0);
      const costPrice = Number(sale.purchase_price || 0);
      // ✅ FIX: استخدام total_price (بعد الخصم) بدل unit_price (قبل الخصم)
      const revenue = Number(sale.total_price || 0) || ((Number(sale.unit_price || 0) * quantity) - discount);
      profitTotal += revenue - (costPrice * quantity);
    });

    // ✅ FIX: ربح قطع الغيار من POS
    if (repairPartsPosSales && repairPartsPosSales.length > 0) {
      // فلتر حسب وقت آخر تقفيل
      let filteredRpSales = [...repairPartsPosSales];
      if (lastClosingTime) {
        let closingDateStr = lastClosingTime;
        if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
          closingDateStr = closingDateStr.replace(' ', 'T');
        }
        const closingTimestamp = new Date(closingDateStr).getTime();
        filteredRpSales = filteredRpSales.filter(s => {
          let saleDateTime = s.created_at;
          if (saleDateTime && !saleDateTime.includes('T') && !saleDateTime.includes('Z')) {
            saleDateTime = saleDateTime.replace(' ', 'T');
          }
          return new Date(saleDateTime).getTime() > closingTimestamp;
        });
      }
      filteredRpSales.forEach(sale => {
        if (sale.status === 'returned') return;
        const rpRevenue = Number(sale.total_price || 0);
        const rpQty = Math.abs(Number(sale.quantity || 1));
        const rpCost = Number(sale.cost_price || 0) * rpQty;
        profitTotal += rpRevenue - rpCost;
      });
    }

    // ✅ FIX: مبيعات قطع الغيار من الـ ledger
    let repairPartsSalesCash = 0;
    let repairPartsSalesMobile = 0;
    let repairPartsSalesBank = 0;
    let repairPartsSalesCount = 0;

    // Get deposits and withdraws from localStorage
    const shiftTx = getShiftTransactions();
    // 🔧 إيداعات وسحوبات مفصلة حسب المحفظة
    let depositsTotalCash = 0;
    let depositsTotalMobile = 0;
    let depositsTotalBank = 0;
    let withdrawsTotalCash = 0;
    let withdrawsTotalMobile = 0;
    let withdrawsTotalBank = 0;
    let depositsCount = 0;
    let withdrawsCount = 0;

    // 🔧 مرتجعات مفصلة (منفصلة عن السحوبات اليدوية)
    let returnsTotalCash = 0;
    let returnsTotalMobile = 0;
    let returnsTotalBank = 0;
    let returnsCount = 0;

    // تحصيلات العملاء مفصلة حسب المحفظة (تُضاف للمبيعات)
    let clientPaymentsCash = 0;
    let clientPaymentsMobile = 0;
    let clientPaymentsBank = 0;

    // 🆕 إيداعات وسحوبات حسب المحفظة (للتحويلات والعمليات اليدوية)
    // ✅ دعم wallet_id للمحافظ الجديدة
    let walletDeposits = { cash: 0, mobile_wallet: 0, bank: 0 }; // للتوافق العكسي
    let walletWithdraws = { cash: 0, mobile_wallet: 0, bank: 0 }; // للتوافق العكسي
    let walletDepositsById = {}; // ✅ للمحافظ الجديدة
    let walletWithdrawsById = {}; // ✅ للمحافظ الجديدة

    // Filter by last closing time
    shiftTx.forEach(tx => {
      if (lastClosingTime) {
        // 🔧 Fix: معالجة صيغة التاريخ
        let closingDateStr = lastClosingTime;
        if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
          closingDateStr = closingDateStr.replace(' ', 'T');
        }
        let txDateTime = tx.created_at;
        if (txDateTime && !txDateTime.includes('T') && !txDateTime.includes('Z')) {
          txDateTime = txDateTime.replace(' ', 'T');
        }
        const txTime = new Date(txDateTime).getTime();
        if (txTime <= new Date(closingDateStr).getTime()) {
          return; // Skip transactions before last closing
        }
      }

      const wallet = tx.wallet || 'cash';

      if (tx.type === 'wallet_transfer') {
        // 🔧 تحويل بين محافظ الدرج - نقل داخلي
        // ✅ FIX: التحويلات دايماً محسوبة في cash_ledger (API) — لا نحسبها محلياً أبداً
        // (الـ confirmWalletTransfer بيسجل في DB أولاً عبر cash-ledger API)
        // التحويلات لا تؤثر على الإجمالي - مجرد نقل داخلي
      } else if (tx.type === 'client_payment') {
        // ✅ FIX v2: تحصيلات العملاء بقت تتقرا من cash_ledger مباشرة (راجع loop تحت).
        // أي entry هنا = ليجاسي من إصدار قديم (قبل ما نوقف الكتابة في shiftTx) — نتجاهله
        // عشان منعدش نفس التحصيل مرتين. لو من غير ده، الحساب يبقى ضعف الواقع.
      } else if (tx.type === 'deposit') {
        // 🔧 إيداع حسب المحفظة - مفصل
        // ⚠️ نتجاهل الحركات المحفوظة في DB عشان منحسبهاش مرتين
        // (هتتحسب تاني من cash_ledger query تحت)
        if (!tx.savedToDb) {
          const amount = Number(tx.amount || 0);

          // ✅ دعم wallet_id للمحافظ الجديدة
          if (tx.wallet_id) {
            walletDepositsById[tx.wallet_id] = (walletDepositsById[tx.wallet_id] || 0) + amount;
          }

          // للتوافق العكسي
          walletDeposits[wallet] = (walletDeposits[wallet] || 0) + amount;

          // ✅ FIX: depositsTotalCash/Mobile/Bank و depositsCount لازم يتعدوا برضو جوا
          // الـ savedToDb check عشان منعدش الإيداع مرتين (مرة هنا ومرة من cash_ledger)
          if (tx.category !== 'تحويل' && !tx.transfer_id) {
            if (wallet === 'mobile_wallet') {
              depositsTotalMobile += amount;
            } else if (wallet === 'bank') {
              depositsTotalBank += amount;
            } else {
              depositsTotalCash += amount;
            }
          }
          depositsCount++;
        }
      } else if (tx.type === 'withdraw' || tx.type === 'supplier_payment') {
        // 🔧 سحب حسب المحفظة - مفصل
        // ⚠️ نتجاهل الحركات المحفوظة في DB عشان منحسبهاش مرتين
        // (هتتحسب تاني من cash_ledger query تحت)
        if (!tx.savedToDb) {
          const amount = Number(tx.amount || 0);

          // ✅ FIX: تسجيل السحب بالـ wallet_id (زي الإيداع بالظبط)
          if (tx.wallet_id) {
            walletWithdrawsById[tx.wallet_id] = (walletWithdrawsById[tx.wallet_id] || 0) + amount;
          }

          // للتوافق العكسي
          walletWithdraws[wallet] = (walletWithdraws[wallet] || 0) + amount;

          // ✅ FIX: withdrawsTotalCash/Mobile/Bank و withdrawsCount لازم يتعدوا برضو جوا
          // الـ savedToDb check عشان منعدش السحب مرتين
          if (tx.category !== 'تحويل' && !tx.transfer_id) {
            if (wallet === 'mobile_wallet') {
              withdrawsTotalMobile += amount;
            } else if (wallet === 'bank') {
              withdrawsTotalBank += amount;
            } else {
              withdrawsTotalCash += amount;
            }
          }
          withdrawsCount++;
        }
      }
    });

    // ✅ FIX: تحصيلات العملاء تُحسب منفصلة عن المبيعات
    // كانت تُضاف للمبيعات وده غلط محاسبياً - التحصيلات بند مختلف
    // salesCash += clientPaymentsCash; // ❌ REMOVED - was causing double-counting
    // salesCard += clientPaymentsMobile; // ❌ REMOVED
    // salesTransfer += clientPaymentsBank; // ❌ REMOVED

    // ✅ v1.2.4: Get cash_ledger transactions from last closing date to today (with user filter)
    const ledgerRes = await fetch(`elos-db://cash-ledger?from=${fromDate}&to=${today}${userFilter}`);
    let ledgerTransactions = [];
    if (ledgerRes.ok) {
      ledgerTransactions = await ledgerRes.json();
      Logger.log('[CASH-DRAWER] Ledger transactions loaded:', ledgerTransactions.length);
    }

    // Filter ledger transactions after last closing
    let filteredLedgerTx = [...ledgerTransactions];
    if (lastClosingTime) {
      // 🔧 Fix: معالجة صيغة التاريخ من DB (بدون T) لتكون local time
      let closingDateStr = lastClosingTime;
      if (closingDateStr && !closingDateStr.includes('T') && !closingDateStr.includes('Z')) {
        closingDateStr = closingDateStr.replace(' ', 'T');
      }
      const closingTimestamp = new Date(closingDateStr).getTime();
      filteredLedgerTx = filteredLedgerTx.filter(tx => {
        let txDateTime = tx.created_at;
        // 🔧 Fix: معالجة صيغة التاريخ - كلاهما local time
        if (txDateTime && !txDateTime.includes('T') && !txDateTime.includes('Z')) {
          txDateTime = txDateTime.replace(' ', 'T');
        }
        return new Date(txDateTime).getTime() > closingTimestamp;
      });
    }

    // Add ledger deposits and withdrawals to totals
    // ⚠️ نفرق بين أنواع العمليات:
    // - sale: بيع جهاز (لا نحسبه هنا - أصلاً محسوب من جدول sales)
    // - accessory_sale: بيع إكسسوار (لا نحسبه - محسوب من accessory_movements)
    // - pos_purchase: شراء جهاز (يتسجل كمشتريات)
    // - safe_withdraw: سحب من الخزينة (لا يتسجل تاني - أصلاً في الخزينة)
    // - return/accessory_return/repair_part_return: مرتجعات
    let posPurchasesTotal = 0;
    let posPurchasesCount = 0;
    // مشتريات POS مفصلة حسب نوع المحفظة
    let posPurchasesCash = 0;
    let posPurchasesMobile = 0;
    let posPurchasesBank = 0;
    // سحب من الخزينة مفصل حسب نوع المحفظة (لا يتسجل في التقفيل - أصلاً في الخزينة)
    let safeWithdrawsTotal = 0;
    let safeWithdrawsCash = 0;
    let safeWithdrawsMobile = 0;
    let safeWithdrawsBank = 0;

    // العمليات التي لا نحسبها (لأنها محسوبة من مصادر أخرى)
    const ignoredRefs = ['sale', 'accessory_sale'];

    // 💱 تتبع عمولات التحويلات
    let transferCommissionsTotal = 0;
    let transferCount = 0;
    // 💱 تحويلات خارجة من الدرج (عادية أو آجلة) - تخصم من المتوقع وتظهر في تفاصيل الشفت والخزينة
    let transfersOutCash = 0;
    let transfersOutMobile = 0;
    let transfersOutBank = 0;
    let transfersOutCount = 0;
    // 💱 تحويلات واردة للدرج (الطرف الآخر من التحويل) - لتسجيل الدخول في المحفظة الهدف بالخزينة
    let transfersInCash = 0;
    let transfersInMobile = 0;
    let transfersInBank = 0;

    // ✏️ تعديلات الفواتير: القيد العاكس بقيمة الفاتورة كاملة كان بيتعدّ
    //    سحباً، وقيده المقابل (`ref='sale'`) مستبعد — فتخفيض بـ500 كان
    //    بيطلع في «سحب» بـ10,800. بنعدّ **الفرق** بدل القيمة الكاملة.
    //
    //    ⚠️ وبشرط إن البيعة **مش** في مبيعات اليوم: لو التعديل في نفس يوم
    //    البيع، جدول `sales` بيرجّع القيمة الجديدة أصلاً فعدّ الفرق كمان
    //    بيخصمه مرتين. التعديل على فاتورة يوم فات هو اللي بيحرّك درج
    //    النهاردة فعلاً.
    const _todaySaleIds = new Set(
      ((currentCashData && currentCashData.sales) || []).map(x => String(x.id))
    );
    pairSaleEditAdjustments(filteredLedgerTx).forEach(adj => {
      if (_todaySaleIds.has(String(adj.saleId))) return;
      if (Math.abs(adj.delta) < 0.005) return;
      // 🔴 **عدّادات العرض بس.** ممنوع نلمس `walletWithdrawsById` /
      //    `walletDepositsById` ولا `walletWithdraws` / `walletDeposits`:
      //    دول بيتضافوا فوق رصيد السيرفر
      //    (`balance = API.balance + deposits - withdraws`) لأنهم مخصصين
      //    للحركات اليدوية اللي **لسه مش في الدفتر** (`!tx.savedToDb`).
      //    والتعديل ده **موجود في الدفتر أصلاً** — فحطّه هناك بيخصمه مرتين
      //    والرصيد يطلع ضعف الحقيقة (اتمسك بعد ما درج -800 بان -1,600).
      const amt = Math.abs(adj.delta);
      if (adj.delta < 0) {
        if (adj.wallet_type === 'mobile_wallet') withdrawsTotalMobile += amt;
        else if (adj.wallet_type === 'bank') withdrawsTotalBank += amt;
        else withdrawsTotalCash += amt;
        withdrawsCount++;
      } else {
        if (adj.wallet_type === 'mobile_wallet') depositsTotalMobile += amt;
        else if (adj.wallet_type === 'bank') depositsTotalBank += amt;
        else depositsTotalCash += amt;
        depositsCount++;
      }
    });

    filteredLedgerTx.forEach(tx => {
      // تجاهل عمليات البيع لأنها محسوبة من جداول sales و accessory_movements
      if (ignoredRefs.includes(tx.ref)) {
        return;
      }

      // ✏️ القيد العاكس اتحسب فوق بفرقه — عدّه هنا كمان بقيمته الكاملة
      //    هو **العطل نفسه** اللي بنصلّحه.
      if (tx.ref === 'sale_edit_reversal') {
        return;
      }

      // ✅ تجاهل مبيعات الإكسسوارات (ref = accessory_sale_123)
      // لأنها أصلاً محسوبة من accessory_movements
      if (tx.ref && tx.ref.startsWith('accessory_sale_')) {
        return;
      }

      // ✅ تجاهل عمليات الموردين - هذه عمليات خزنة وليست عمليات POS
      // سداد الموردين يتم من صفحة الموردين ويسجل في الخزينة مباشرة
      if (tx.ref && tx.ref.startsWith('supplier_payment_')) {
        return;
      }

      // ✅ تجاهل مشتريات الأجهزة والإكسسوارات من الموردين (صفحات المشتريات)
      // هذه تختلف عن pos_purchase اللي هي شراء من نقطة البيع مباشرة
      if (tx.ref === 'device_purchase' || tx.ref === 'purchase' ||
          tx.ref === 'accessory_purchase' || tx.ref === 'accessory_invoice') {
        return;
      }

      // ✅ تجاهل مرتجعات التوريد (purchase returns) - هذه تذهب للخزنة الرئيسية وليس درج الكاش
      // مرتجعات التوريد تكون kind='in' (فلوس داخلة من المورد)
      // أما مرتجعات المبيعات (return, accessory_return) تكون kind='out' (فلوس خارجة للعميل) - هذه يجب حسابها
      if (tx.kind === 'in' && tx.ref && (
          tx.ref === 'purchase_return_settlement' ||
          tx.ref === 'invoice_return' ||
          tx.ref === 'quick_return' ||
          tx.ref.includes('purchase_return')
      )) {
        return;
      }

      // 💱 تتبع عمولات التحويلات - نتبعها ونخرج (return) عشان لا تتحسب كإيداع يدوي
      if (tx.ref && tx.ref.startsWith('money_transfer_commission_')) {
        transferCommissionsTotal += Number(tx.amount || 0);
        transferCount++;
        return; // ✅ FIX: العمولة تُسجل منفصلة في الخزينة عند التقفيل، لا نحسبها كإيداع
      }

      // ✅ تتبع حركات التحويلات الواردة (money_transfer_in) - ليست إيداعات حقيقية
      // لكن نحتاج نتتبعها عشان نعرف المحفظة الهدف لتسجيلها في الخزينة عند التقفيل
      // التحويل من كاش → إلكتروني: الـ out يُسجل خروج من الكاش، والـ in يُسجل دخول في الإلكتروني
      if (tx.ref && tx.ref.startsWith('money_transfer_in_')) {
        const amount = Number(tx.amount || 0);
        const walletType = tx.wallet_type || 'cash';
        if (walletType === 'mobile_wallet') {
          transfersInMobile += amount;
        } else if (walletType === 'bank') {
          transfersInBank += amount;
        } else {
          transfersInCash += amount;
        }
        return;
      }

      if (tx.kind === 'in') {
        // سحب من الخزينة لدرج الكاش - لا نحسبه كإيداع
        if (tx.ref === 'safe_withdraw') {
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          safeWithdrawsTotal += amount;
          // تفصيل حسب نوع المحفظة
          if (walletType === 'mobile_wallet') {
            safeWithdrawsMobile += amount;
          } else if (walletType === 'bank') {
            safeWithdrawsBank += amount;
          } else {
            safeWithdrawsCash += amount;
          }
        } else if (tx.ref && tx.ref.startsWith('repair_part_sale_')) {
          // ✅ FIX: مبيعات قطع الغيار - نحسبها كمبيعات وليس إيداعات
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          repairPartsSalesCount++;
          if (walletType === 'mobile_wallet') {
            repairPartsSalesMobile += amount;
          } else if (walletType === 'bank') {
            repairPartsSalesBank += amount;
          } else {
            repairPartsSalesCash += amount;
          }
        } else if (tx.ref && tx.ref.startsWith('client_payment_')) {
          // ✅ FIX v2: تحصيلات POS تتسجل في cash_ledger فقط (مش في shiftTx — راجع pos.js:17908).
          // كنا بنتجاهلها هنا، نتيجة: clientPaymentsTotal بيفضل صفر → التقفيل يفشل بـ "الدرج فارغ".
          // نحسبها هنا كمصدر وحيد. (التكرار من shiftTx اللي ليجاسي بيتفلتر تحت في shiftTx loop.)
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          if (walletType === 'mobile_wallet') {
            clientPaymentsMobile += amount;
          } else if (walletType === 'bank') {
            clientPaymentsBank += amount;
          } else {
            clientPaymentsCash += amount;
          }
        } else {
          // إيداعات يدوية حسب نوع المحفظة
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          if (walletType === 'mobile_wallet') {
            depositsTotalMobile += amount;
          } else if (walletType === 'bank') {
            depositsTotalBank += amount;
          } else {
            depositsTotalCash += amount;
          }
          depositsCount++;
        }
      } else if (tx.kind === 'out') {
        // ✅ تجاهل عمليات الخزينة الرئيسية (ليست من درج الكاش)
        // هذه العمليات تتم من صفحات أخرى وتسجل في الخزينة مباشرة
        const safeOnlyRefs = [
          'device_purchase',      // شراء جهاز من مورد
          'purchase',             // مشتريات عامة
          'accessory_purchase',   // شراء إكسسوار من مورد
          'accessory_invoice',    // فاتورة إكسسوارات
          'supplier_payment',     // دفع لمورد
          'expense',              // مصروفات من الخزينة
          'safe_expense',         // مصروفات الخزينة
          'capital_withdrawal',   // سحب رأس مال
          'loan_payment',         // سداد قرض
          'partner_withdrawal'    // سحب شريك
        ];

        // تجاهل عمليات الخزينة
        if (safeOnlyRefs.includes(tx.ref)) {
          return;
        }

        // تجاهل أيضاً لو ref يبدأ بـ supplier_ أو partner_
        if (tx.ref && (tx.ref.startsWith('supplier_') || tx.ref.startsWith('partner_'))) {
          return;
        }

        // ✅ تحويلات المحافظ (عادية أو آجلة): نخصمها من المتوقع في الدرج ونظهرها في تفاصيل الشفت والخزينة (ليست مصروفاً)
        if (tx.ref && tx.ref.startsWith('money_transfer_out_')) {
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          if (walletType === 'mobile_wallet') {
            transfersOutMobile += amount;
          } else if (walletType === 'bank') {
            transfersOutBank += amount;
          } else {
            transfersOutCash += amount;
          }
          transfersOutCount++;
          return;
        }

        // شراء POS - نحسبه منفصل (شراء من نقطة البيع مباشرة)
        if (tx.ref === 'pos_purchase') {
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          posPurchasesTotal += amount;
          posPurchasesCount++;
          // تفصيل حسب نوع المحفظة
          if (walletType === 'mobile_wallet') {
            posPurchasesMobile += amount;
          } else if (walletType === 'bank') {
            posPurchasesBank += amount;
          } else {
            posPurchasesCash += amount;
          }
        } else if (tx.ref === 'return' || tx.ref === 'accessory_return' || tx.ref === 'repair_part_return') {
          // 🔧 المرتجعات - نسجلها منفصلة عن السحوبات اليدوية لوضوح التقارير
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          if (walletType === 'mobile_wallet') {
            returnsTotalMobile += amount;
          } else if (walletType === 'bank') {
            returnsTotalBank += amount;
          } else {
            returnsTotalCash += amount;
          }
          returnsCount++;
          return;
        } else {
          // مسحوبات يدوية من درج الكاش فقط
          // مثل: مصروفات، سحب شخصي، إلخ
          const amount = Number(tx.amount || 0);
          const walletType = tx.wallet_type || 'cash';
          if (walletType === 'mobile_wallet') {
            withdrawsTotalMobile += amount;
          } else if (walletType === 'bank') {
            withdrawsTotalBank += amount;
          } else {
            withdrawsTotalCash += amount;
          }
          withdrawsCount++;
        }
      }
    });

    // 🔧 حساب الإجماليات للعرض (بعد معالجة كل الحركات)
    const depositsTotal = depositsTotalCash + depositsTotalMobile + depositsTotalBank;
    const withdrawsTotal = withdrawsTotalCash + withdrawsTotalMobile + withdrawsTotalBank;
    const returnsTotal = returnsTotalCash + returnsTotalMobile + returnsTotalBank;
    const transfersOutTotal = transfersOutCash + transfersOutMobile + transfersOutBank;
    const transfersInTotal = transfersInCash + transfersInMobile + transfersInBank;

    // Merge all sales for display
    const accessorySalesForDisplay = filteredAccessorySales.map(s => ({
      id: s.id,
      type: '🎧',
      model: s.accessory_name || 'إكسسوار',
      customer_name: s.client_name || '',
      created_at: s.created_at,
      sell_price: Math.abs(s.total_price || 0),
      paid_now: Math.abs(s.paid_amount || s.total_price || 0),
      payment_method: s.payment_method || 'cash',
      isAccessory: true
    }));

    const allSales = [...completedDeviceSales, ...accessorySalesForDisplay];
    allSales.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // ✅ FIX: إضافة مبيعات قطع الغيار للمبيعات الإجمالية
    salesCash += repairPartsSalesCash;
    salesCard += repairPartsSalesMobile;
    salesTransfer += repairPartsSalesBank;

    // ✅ FIX: عدم حساب المرتجعات في عدد المبيعات
    const activeAccessorySales = filteredAccessorySales.filter(s => s.status !== 'returned');
    const totalSalesCount = completedDeviceSales.filter(s => s.status !== 'returned').length + activeAccessorySales.length + repairPartsSalesCount;

    // ✅ إجماليات تحصيلات العملاء
    const clientPaymentsTotal = clientPaymentsCash + clientPaymentsMobile + clientPaymentsBank;

    // Calculate actual drawer balance (الكاش السائل فقط)
    // رصيد الدرج = مبيعات نقدي + تحصيلات عملاء كاش + إيداعات كاش + سحب كاش من الخزينة + عمولات تحويلات + تحويلات واردة (كاش)
    //             - سحوبات كاش - مشتريات POS كاش - مرتجعات كاش - تحويلات كاش خارجة
    // ✅ FIX: إضافة clientPaymentsCash (تحصيلات العملاء بتدخل الكاش)
    // ✅ FIX: إضافة transfersInCash (فلوس دخلت الكاش من عمليات التحويل - العميل بيديك كاش)
    // ✅ FIX: إضافة transferCommissionsTotal (عمولات التحويلات بتدخل الكاش)
    const expectedCash = salesCash + clientPaymentsCash + walletDeposits.cash + safeWithdrawsCash + transferCommissionsTotal + transfersInCash - walletWithdraws.cash - posPurchasesCash - returnsTotalCash - transfersOutCash;
    const salesTotal = salesCash + salesCard + salesTransfer;

    // إجمالي المسحوبات للعرض (يدوية + مشتريات POS - بدون مرتجعات لأنها منفصلة)
    const totalWithdrawsForDisplay = withdrawsTotal + posPurchasesTotal;
    const totalWithdrawsCountForDisplay = withdrawsCount + posPurchasesCount;

    // Store current data
    currentCashData = {
      sales: allSales,
      deviceSales: completedDeviceSales,
      accessorySales: filteredAccessorySales,
      ledgerTransactions: filteredLedgerTx, // عمليات من الداتابيز
      salesCount: totalSalesCount,
      salesCash,
      salesCard,
      salesTransfer,
      salesTotal,
      depositsCount,
      depositsTotal,
      // 🔧 إيداعات مفصلة حسب المحفظة
      depositsTotalCash,
      depositsTotalMobile,
      depositsTotalBank,
      withdrawsCount: totalWithdrawsCountForDisplay, // للعرض
      withdrawsTotal: totalWithdrawsForDisplay, // للعرض
      // 🔧 سحوبات مفصلة حسب المحفظة
      withdrawsTotalCash,
      withdrawsTotalMobile,
      withdrawsTotalBank,
      // بيانات منفصلة للتقفيل
      manualWithdrawsCount: withdrawsCount, // مسحوبات يدوية فقط
      manualWithdrawsTotal: withdrawsTotal, // مسحوبات يدوية فقط
      posPurchasesCount, // مشتريات POS
      posPurchasesTotal, // مشتريات POS
      // مشتريات POS مفصلة حسب المحفظة
      posPurchasesCash,
      posPurchasesMobile,
      posPurchasesBank,
      // 🔧 مرتجعات (منفصلة عن السحوبات اليدوية)
      returnsCount,
      returnsTotal,
      returnsTotalCash,
      returnsTotalMobile,
      returnsTotalBank,
      // سحب من الخزينة (لا يتسجل في التقفيل - أصلاً في الخزينة)
      safeWithdrawsTotal,
      safeWithdrawsCash,
      safeWithdrawsMobile,
      safeWithdrawsBank,
      // 🔧 أرصدة المحافظ الفعلية (تشمل التحويلات)
      walletDeposits,
      walletWithdraws,
      // ✅ تحصيلات العملاء (منفصلة عن المبيعات) - بند مستقل في الخزينة
      clientPaymentsCash,
      clientPaymentsMobile,
      clientPaymentsBank,
      clientPaymentsTotal,
      // أرصدة المحافظ الفعلية في الدرج (تشمل كل التحويلات والعمولات والتحصيلات)
      // ✅ FIX: إضافة clientPayments و transfersIn و transferCommissions وطرح transfersOut
      // لأن التحويلات الداخلية تنقل الفلوس بين المحافظ جوا الدرج
      finalCash: salesCash + clientPaymentsCash + walletDeposits.cash + safeWithdrawsCash + transferCommissionsTotal + transfersInCash - walletWithdraws.cash - posPurchasesCash - returnsTotalCash - transfersOutCash,
      finalMobile: salesCard + clientPaymentsMobile + walletDeposits.mobile_wallet + safeWithdrawsMobile + transfersInMobile - walletWithdraws.mobile_wallet - posPurchasesMobile - returnsTotalMobile - transfersOutMobile,
      finalBank: salesTransfer + clientPaymentsBank + walletDeposits.bank + safeWithdrawsBank + transfersInBank - walletWithdraws.bank - posPurchasesBank - returnsTotalBank - transfersOutBank,
      expectedCash,
      total: expectedCash, // الرصيد الفعلي المتوقع في الدرج
      // 💱 عمولات التحويلات
      transferCommissionsTotal,
      transferCount,
      profitTotal: profitTotal + transferCommissionsTotal, // صافي الربح (للمدير فقط) + عمولات التحويلات
      // 💱 تحويلات خارجة من الدرج (عادية أو آجلة) - للتقفيل وتفاصيل الشفت والخزينة
      transfersOutTotal,
      transfersOutCash,
      transfersOutMobile,
      transfersOutBank,
      transfersOutCount,
      // 💱 تحويلات واردة (الطرف الآخر) - لتسجيل الدخول في المحفظة الهدف بالخزينة
      transfersInTotal,
      transfersInCash,
      transfersInMobile,
      transfersInBank
    };

    // Update summary cards
    document.getElementById('drawerSalesCount').textContent = totalSalesCount;
    // ⚠️ drawerCashTotal يتم تحديثه لاحقاً بعد جلب أرصدة المحافظ الفعلية
    document.getElementById('drawerDepositsTotal').textContent = fmt(depositsTotal);
    document.getElementById('drawerWithdrawsTotal').textContent = fmt(totalWithdrawsForDisplay);
    document.getElementById('drawerGrandTotal').textContent = fmt(expectedCash);

    // Update wallet cards (التصميم الجديد)
    const drawerMobileTotal = document.getElementById('drawerMobileTotal');
    const drawerBankTotal = document.getElementById('drawerBankTotal');
    const drawerCashIn = document.getElementById('drawerCashIn');
    const drawerCashOut = document.getElementById('drawerCashOut');
    const drawerMobileIn = document.getElementById('drawerMobileIn');
    const drawerBankIn = document.getElementById('drawerBankIn');
    const drawerProfitTotal = document.getElementById('drawerProfitTotal');
    const expectedCashDisplay = document.getElementById('expectedCashDisplay');
    const drawerCurrentDate = document.getElementById('drawerCurrentDate');

    // جلب أرصدة المحافظ الفعلية من الـ API (تشمل السحب من الخزينة والشراء)
    // ✅ v1.2.5: Per-User Filter
    let walletBalances = { cash: expectedCash, mobile_wallet: salesCard, bank: salesTransfer };
    try {
      let walletUrl = 'elos-db://drawer-wallets-balance';
      const walletParams = [];
      if (lastClosingTime) {
        walletParams.push(`after=${encodeURIComponent(lastClosingTime)}`);
      }
      if (userId) {
        walletParams.push(`user_id=${userId}`);
      }
      if (walletParams.length > 0) {
        walletUrl += '?' + walletParams.join('&');
      }
      console.log('[CASH-DRAWER] 🔍 Fetching wallet balances from:', walletUrl);
      const walletRes = await fetch(walletUrl);
      if (walletRes.ok) {
        const walletData = await walletRes.json();
        // ✅ دعم البيانات الجديدة (wallets array) والقديمة (cash, mobile_wallet, bank)
        if (walletData.wallets && Array.isArray(walletData.wallets)) {
          // البيانات الجديدة: مصفوفة من المحافظ
          walletBalances = walletData;
          Logger.log('[CASH-DRAWER] Wallet balances (new format):', walletData.wallets.length, 'wallets');
        } else {
          // البيانات القديمة: للتوافق العكسي
          walletBalances = {
            wallets: [],
            cash: walletData.cash || 0,
            mobile_wallet: walletData.mobile_wallet || 0,
            bank: walletData.bank || 0
          };
        }
        // 🔍 DEBUG v1.2.5: Log wallet balances details
        console.log('[CASH-DRAWER] 🔍 Wallet balances from API:', JSON.stringify(walletBalances, null, 2));
        if (walletBalances.wallets) {
          walletBalances.wallets.forEach(w => {
            console.log(`[CASH-DRAWER] 🔍 Wallet ${w.id} (${w.name}): ${w.balance}`);
          });
        }
      }
    } catch (e) {
      Logger.error('[CASH-DRAWER] Failed to load wallet balances:', e);
      walletBalances = { wallets: [], cash: 0, mobile_wallet: 0, bank: 0 };
    }

    // ✅ حساب أرصدة المحافظ الفعلية
    const walletsMap = {};
    if (walletBalances.wallets && Array.isArray(walletBalances.wallets)) {
      walletBalances.wallets.forEach(w => {
        const deposits = walletDepositsById[w.id] || 0;
        const withdraws = walletWithdrawsById[w.id] || 0;
        walletsMap[w.id] = {
          ...w,
          balance: Number(w.balance || 0) + deposits - withdraws
        };
        Logger.log(`[WALLETS-MAP] ${w.name}: API.sales=${w.sales}, API.balance=${w.balance}, final.balance=${walletsMap[w.id].balance}`);
      });
    }
    
    // ✅ حساب الأرصدة المجمعة حسب النوع من walletsMap (المصدر الموثوق)
    let actualCashBalance = 0;
    let actualMobileBalance = 0;
    let actualBankBalance = 0;

    Object.values(walletsMap).forEach(w => {
      if (w.type === 'cash') actualCashBalance += w.balance;
      else if (w.type === 'mobile_wallet') actualMobileBalance += w.balance;
      else if (w.type === 'bank') actualBankBalance += w.balance;
    });

    // fallback لو مفيش محافظ
    if (Object.keys(walletsMap).length === 0) {
      actualCashBalance = walletBalances.cash ?? expectedCash;
      actualMobileBalance = walletBalances.mobile_wallet ?? 0;
      actualBankBalance = walletBalances.bank ?? 0;
    }

    const totalDrawerBalance = actualCashBalance + actualMobileBalance + actualBankBalance;
    
    // ✅ حفظ بيانات المحافظ الفعلية
    currentCashData.walletsMap = walletsMap;
    currentCashData.allWallets = Object.values(walletsMap);

    Logger.log('[CASH-DRAWER] Wallet adjustments from localStorage:', {
      deposits: walletDeposits,
      withdraws: walletWithdraws,
      finalBalances: { cash: actualCashBalance, mobile: actualMobileBalance, bank: actualBankBalance }
    });

    // ✅ إضافة أرصدة المحافظ الفعلية إلى currentCashData للاستخدام في التحويلات
    if (!currentCashData) {
      currentCashData = {};
    }
    currentCashData.cashTotal = actualCashBalance;
    currentCashData.expectedCash = actualCashBalance; // ✅ للتوافق مع مطابقة الدرج
    currentCashData.mobileTotal = actualMobileBalance;
    currentCashData.bankTotal = actualBankBalance;
    currentCashData.totalDrawerBalance = totalDrawerBalance;
    currentCashData.walletDeposits = walletDeposits;
    currentCashData.walletWithdraws = walletWithdraws;

    // ✅ تحديث عرض المحافظ الفعلية
    await updateDrawerWalletsDisplay(walletsMap, actualCashBalance, actualMobileBalance, actualBankBalance);
    
    // تحديث رصيد بطاقة الكاش السائل (للتوافق العكسي) - مع التحقق من وجود العناصر
    const drawerCashTotalEl = document.getElementById('drawerCashTotal');
    if (drawerCashTotalEl) drawerCashTotalEl.textContent = fmt(actualCashBalance);
    if (drawerMobileTotal) drawerMobileTotal.textContent = fmt(actualMobileBalance);
    if (drawerBankTotal) drawerBankTotal.textContent = fmt(actualBankBalance);
    if (drawerCashIn) drawerCashIn.textContent = fmt(salesCash + safeWithdrawsTotal);
    if (drawerCashOut) drawerCashOut.textContent = fmt(totalWithdrawsForDisplay);
    if (drawerMobileIn) drawerMobileIn.textContent = fmt(salesCard);
    if (drawerBankIn) drawerBankIn.textContent = fmt(salesTransfer);
    // بطاقة ربح درج الكاش: القيمة تُحدَّث دائماً، والإظهار يخضع لزر التوجل + الدور
    const profitCard = document.getElementById('profitCard');
    if (profitCard) {
      const drawerProfitTotal = document.getElementById('drawerProfitTotal');
      if (drawerProfitTotal) {
        drawerProfitTotal.textContent = fmt(profitTotal + transferCommissionsTotal);
      }
      profitCard.style.display = posShouldShowProfit() ? 'flex' : 'none';
    }
    if (expectedCashDisplay) expectedCashDisplay.textContent = fmt(actualCashBalance) + ' ج.م';

    // تحديث الرصيد الإجمالي (مجموع كل المحافظ)
    const drawerGrandTotalEl = document.getElementById('drawerGrandTotal');
    if (drawerGrandTotalEl) drawerGrandTotalEl.textContent = fmt(totalDrawerBalance);
    if (drawerCurrentDate) {
      const today = new Date();
      const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' };
      drawerCurrentDate.textContent = today.toLocaleDateString('ar-EG-u-nu-latn', options);
    }

    // Update preview in button - يعرض عدد كل الحركات (مبيعات + إيداعات + سحوبات + ...)
    // ✅ حساب العدد الكلي بنفس منهج renderCashTransactionsList
    let totalTransactionsCount = totalSalesCount; // مبيعات أجهزة + إكسسوارات + قطع غيار
    // + عمليات من localStorage (إيداعات، سحوبات، تحويلات بين المحافظ)
    const countShiftTx = getShiftTransactions();
    countShiftTx.forEach(tx => {
      if (tx.type === 'supplier_payment' || tx.type === 'client_payment') return;
      totalTransactionsCount++;
    });
    // + عمليات من الداتابيز (تحويلات من الخزينة، مرتجعات، مشتريات POS، عمولات)
    const countIgnoredRefs = ['sale', 'accessory_sale', 'purchase', 'device_purchase', 'accessory_purchase', 'accessory_invoice', 'supplier_payment', 'expense', 'safe_expense', 'capital_withdrawal', 'loan_payment', 'partner_withdrawal'];
    if (currentCashData && currentCashData.ledgerTransactions) {
      currentCashData.ledgerTransactions.forEach(tx => {
        if (countIgnoredRefs.includes(tx.ref)) return;
        if (tx.ref && tx.ref.startsWith('accessory_sale_')) return;
        if (tx.ref && tx.ref.startsWith('supplier_payment_')) return;
        if (tx.ref && tx.ref.startsWith('partner_')) return;
        if (tx.ref && tx.ref.startsWith('repair_part_sale_')) return; // محسوبة في totalSalesCount
        if (tx.kind === 'in' && tx.ref && (tx.ref === 'purchase_return_settlement' || tx.ref === 'invoice_return' || tx.ref === 'quick_return' || (tx.ref && tx.ref.includes('purchase_return')))) return;
        totalTransactionsCount++;
      });
    }
    const todaySalesCountEl = document.getElementById('todaySalesCount');
    if (todaySalesCountEl) todaySalesCountEl.textContent = totalTransactionsCount;
    const todayTotalPreviewEl = document.getElementById('todayTotalPreview');
    if (todayTotalPreviewEl) todayTotalPreviewEl.textContent = fmt(actualCashBalance);

    // ═══════════════════════════════════════════════════════════════
    // تحديث ملخص التقفيل (الـ UI الجديد)
    // ═══════════════════════════════════════════════════════════════

    // حساب فائض السحب من الخزينة = الرصيد الفعلي - المبيعات - الإيداعات - العمولات
    // ✅ نستخدم الأرصدة الفعلية (بعد التحويلات الداخلية) لتوزيع الفائض على المحفظة الصحيحة
    const currentFinalCash = currentCashData?.finalCash ?? (salesCash + (walletDeposits?.cash || 0) + safeWithdrawsCash + transferCommissionsTotal + transfersInCash - (walletWithdraws?.cash || 0) - posPurchasesCash - returnsTotalCash - transfersOutCash);
    const currentFinalMobile = currentCashData?.finalMobile ?? (salesCard + (walletDeposits?.mobile_wallet || 0) + safeWithdrawsMobile + transfersInMobile - (walletWithdraws?.mobile_wallet || 0) - posPurchasesMobile - returnsTotalMobile - transfersOutMobile);
    const currentFinalBank = currentCashData?.finalBank ?? (salesTransfer + (walletDeposits?.bank || 0) + safeWithdrawsBank + transfersInBank - (walletWithdraws?.bank || 0) - posPurchasesBank - returnsTotalBank - transfersOutBank);
    // ✅ FIX: إضافة المرتجعات عشان متتحسبش مرتين (مرة في finalCash ومرة في استعلام المبيعات)
    const safeWithdrawsSurplusCash = Math.max(0, currentFinalCash + returnsTotalCash - salesCash - clientPaymentsCash - (walletDeposits?.cash || depositsTotalCash || 0) - transferCommissionsTotal);
    const safeWithdrawsSurplusMobile = Math.max(0, currentFinalMobile + returnsTotalMobile - salesCard - clientPaymentsMobile - (walletDeposits?.mobile_wallet || depositsTotalMobile || 0));
    const safeWithdrawsSurplusBank = Math.max(0, currentFinalBank + returnsTotalBank - salesTransfer - clientPaymentsBank - (walletDeposits?.bank || depositsTotalBank || 0));

    // ✅ تحديث ملخص المحافظ الفعلية للتقفيل
    await updateClosingWalletsSummary(walletsMap, {
      salesCash, salesCard, salesTransfer,
      walletDeposits, walletWithdraws, walletDepositsById, walletWithdrawsById,
      safeWithdrawsSurplusCash, safeWithdrawsSurplusMobile, safeWithdrawsSurplusBank,
      posPurchasesCash, posPurchasesMobile, posPurchasesBank
    });

    // Render transactions list
    renderCashTransactionsList('all');

    return currentCashData;

  } catch (error) {
    Logger.error('Error loading cash data:', error);
    showToast('خطأ في تحميل بيانات الكاش', 'error');
    return null;
  } finally {
    UILoader.hide('cash');
  }
};

// ═══════════════════════════════════════════════════════════════
// 🔐 SHIFT CLOSING - تقفيل الشفت وتسجيل في الخزينة
// ═══════════════════════════════════════════════════════════════

/**
 * عرض مودال تأكيد تقفيل الشفت - تصميم أنيق بدون confirm()
 */
function showShiftConfirmModal(data) {
  return new Promise((resolve) => {
    // إزالة أي مودال سابق
    const existing = document.getElementById('shiftConfirmModal');
    if (existing) existing.remove();

    // 🔧 حساب صافي المبلغ للخزنة - استخدام الأرصدة الفعلية من المحافظ
    // نجمع أرصدة جميع المحافظ من walletsMap (الرصيد الفعلي من قاعدة البيانات)
    let netToSafe = 0;
    if (data.walletsMap) {
      Object.values(data.walletsMap).forEach(wallet => {
        netToSafe += Number(wallet.balance || 0);
      });
    } else {
      // Fallback للتوافق العكسي
      netToSafe = (data.finalCash ?? data.salesCash) +
                  (data.finalMobile ?? data.salesCard) +
                  (data.finalBank ?? data.salesTransfer);
    }

    // نتيجة المطابقة (لو الكاشير عدّ الكاش) — أهم سطر في التأكيد
    const v = cashVerificationData || {};
    const diff = v.verified ? Number(v.difference || 0) : 0;
    const verifyRow = !v.verified
      ? `<div class="sc-row sc-row--muted">
           <span>🔍 مطابقة الكاش</span>
           <span>لم تتم — مش هيتسجل عجز أو زيادة</span>
         </div>`
      : diff === 0
        ? `<div class="sc-row sc-row--ok">
             <span>✅ مطابقة الكاش</span>
             <span>مطابق تمامًا</span>
           </div>`
        : `<div class="sc-row ${diff > 0 ? 'sc-row--ok' : 'sc-row--bad'}">
             <span>${diff > 0 ? '📈 زيادة في الكاش' : '📉 عجز في الكاش'}</span>
             <span class="sc-num">${diff > 0 ? '+' : '-'}${fmt(Math.abs(diff))} ج.م</span>
           </div>
           <div class="sc-note">هيتسجل في الخزينة باسم «${diff > 0 ? 'زيادة كاش' : 'عجز كاش'}» مربوط بالتقفيلة</div>`;

    const modal = document.createElement('div');
    modal.id = 'shiftConfirmModal';
    modal.className = 'shift-confirm-overlay';

    modal.innerHTML = `
      <div class="shift-confirm-box">
        <div class="sc-header">
          <span class="sc-header-icon">🔐</span>
          <span class="sc-header-title">تأكيد تقفيل الشفت</span>
        </div>

        <div class="sc-body">
          <div class="sc-block">
            <div class="sc-row">
              <span>🧾 المبيعات</span>
              <span class="sc-num">${data.salesCount} عملية</span>
            </div>
            <div class="sc-submeta">
              <span>نقدي ${fmt(data.salesCash)}</span>
              <span>محفظة ${fmt(data.salesCard)}</span>
              <span>بنكي ${fmt(data.salesTransfer)}</span>
            </div>
          </div>

          <div class="sc-block">
            <div class="sc-row"><span>📥 إيداعات يدوية</span><span class="sc-num sc-pos">${fmt(data.depositsTotal)}</span></div>
            <div class="sc-row"><span>📤 مسحوبات</span><span class="sc-num sc-neg">${fmt(data.withdrawsTotal)}</span></div>
            ${data.safeWithdrawsTotal > 0 ? `<div class="sc-row"><span>🏦 سحب من الخزينة</span><span class="sc-num">${fmt(data.safeWithdrawsTotal)}</span></div>` : ''}
            ${data.returnsTotal > 0 ? `<div class="sc-row"><span>🔄 مرتجعات</span><span class="sc-num sc-neg">-${fmt(data.returnsTotal)}</span></div>` : ''}
          </div>

          <div class="sc-block">${verifyRow}</div>

          <div class="sc-total">
            <span class="sc-total-label">💼 صافي المبلغ للخزنة</span>
            <span class="sc-total-value">${fmt(netToSafe)} ج.م</span>
          </div>
        </div>

        <div class="sc-footer">
          <button id="previewShiftReport" class="sc-btn sc-btn--ghost">👁️ معاينة الطباعة</button>
          <div class="sc-actions">
            <button id="cancelShiftClose" class="sc-btn sc-btn--cancel">إلغاء</button>
            <button id="confirmShiftClose" class="sc-btn sc-btn--confirm">✅ تأكيد التقفيل</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    // Event listeners
    document.getElementById('cancelShiftClose').onclick = () => {
      modal.remove();
      resolve(false);
    };

    document.getElementById('confirmShiftClose').onclick = () => {
      modal.remove();
      resolve(true);
    };

    // 👁️ معاينة التقرير قبل التقفيل — يفتح معاينة حرارية فوق مودال التأكيد (لا يقفله)
    const previewBtn = document.getElementById('previewShiftReport');
    if (previewBtn) {
      previewBtn.onclick = () => {
        // shiftResult اصطناعي عشان التقرير يطلع بصيغة "تقفيل" ويعرض المحول للخزنة = الصافي الحالي
        printShiftReport({ total_to_safe: netToSafe }, data, true);
      };
    }

    // Close on backdrop click
    modal.onclick = (e) => {
      if (e.target === modal) {
        modal.remove();
        resolve(false);
      }
    };
  });
}

// ═══════════════════════════════════════════════════════════════
// ⚠️ VIOLATIONS & ALERTS SYSTEM - نظام الإشعارات للمخالفات
// ═══════════════════════════════════════════════════════════════

/**
 * التحقق من المخالفات وعرض الإشعارات
 * @param {Object} cashData - بيانات الدرج
 * @returns {Array} قائمة بالمخالفات المكتشفة
 */
function checkViolations(cashData) {
  const violations = [];
  const THRESHOLD_LARGE_WITHDRAW = 5000; // حد السحب الكبير
  const THRESHOLD_MULTIPLE_WITHDRAW = 3; // عدد السحوبات المتعددة
  const THRESHOLD_SUSPICIOUS_RATIO = 0.5; // نسبة السحوبات من المبيعات (50%)

  // 1. التحقق من سحوبات كبيرة
  if (cashData.withdrawsTotal > THRESHOLD_LARGE_WITHDRAW) {
    violations.push({
      type: 'large_withdraw',
      severity: 'warning',
      icon: '⚠️',
      title: 'سحوبات كبيرة',
      message: `تم تسجيل سحوبات بقيمة ${fmt(cashData.withdrawsTotal)} ج.م (أكثر من ${fmt(THRESHOLD_LARGE_WITHDRAW)} ج.م)`,
      action: 'review_withdraws'
    });
  }

  // 2. التحقق من سحوبات متعددة
  if (cashData.withdrawsCount >= THRESHOLD_MULTIPLE_WITHDRAW) {
    violations.push({
      type: 'multiple_withdraws',
      severity: 'info',
      icon: '📋',
      title: 'سحوبات متعددة',
      message: `تم تسجيل ${cashData.withdrawsCount} عملية سحب اليوم`,
      action: 'review_withdraws'
    });
  }

  // 3. التحقق من نسبة السحوبات للمبيعات (مشبوهة)
  if (cashData.salesTotal > 0) {
    const withdrawRatio = cashData.withdrawsTotal / cashData.salesTotal;
    if (withdrawRatio > THRESHOLD_SUSPICIOUS_RATIO) {
      violations.push({
        type: 'suspicious_ratio',
        severity: 'warning',
        icon: '🔍',
        title: 'نسبة سحوبات عالية',
        message: `السحوبات تمثل ${(withdrawRatio * 100).toFixed(1)}% من المبيعات (${fmt(cashData.withdrawsTotal)} من ${fmt(cashData.salesTotal)})`,
        action: 'review_withdraws'
      });
    }
  }

  // 4. التحقق من عدم وجود مبيعات مع سحوبات كبيرة
  if (cashData.salesCount === 0 && cashData.withdrawsTotal > 0) {
    violations.push({
      type: 'withdraws_without_sales',
      severity: 'warning',
      icon: '⚠️',
      title: 'سحوبات بدون مبيعات',
      message: `تم تسجيل سحوبات بقيمة ${fmt(cashData.withdrawsTotal)} ج.م بدون أي مبيعات اليوم`,
      action: 'review_withdraws'
    });
  }

  // 5. التحقق من إيداعات كبيرة غير عادية
  if (cashData.depositsTotal > cashData.salesTotal * 2 && cashData.salesTotal > 0) {
    violations.push({
      type: 'large_deposits',
      severity: 'info',
      icon: '💰',
      title: 'إيداعات كبيرة',
      message: `تم تسجيل إيداعات بقيمة ${fmt(cashData.depositsTotal)} ج.م (أكثر من ضعف المبيعات)`,
      action: 'review_deposits'
    });
  }

  return violations;
}

/**
 * عرض إشعارات المخالفات
 * @param {Array} violations - قائمة المخالفات
 */
function showViolationAlerts(violations) {
  if (!violations || violations.length === 0) return;

  violations.forEach((violation, index) => {
    // تأخير بسيط بين الإشعارات لتجنب الفوضى
    setTimeout(() => {
      showToast(
        `<strong>${violation.title}</strong><br>${violation.message}`,
        violation.severity,
        6000
      );
    }, index * 1000);
  });
}

// ═══════════════════════════════════════════════════════════════
// 🔍 CASH VERIFICATION - مطابقة العد الفعلي للكاش السائل
// ───────────────────────────────────────────────────────────────
// خطوة جوه قسم تقفيل الشفت (مش مودال منفصل). الباك اند جاهز من الأصل:
// لو cash_verified=true بيسجّل الفرق في الخزينة — عجز كمصروف «عجز كاش»
// وزيادة كإيداع «زيادة كاش» مربوطين برقم التقفيلة. لو المطابقة اتساب
// فاضية بيتثبّت الفرق على صفر (مفيش تسجيل) — وده اختيار المستخدم.
// ═══════════════════════════════════════════════════════════════

let cashVerificationData = {
  verified: false,
  actualCash: 0,
  difference: 0
};

// الكاش السائل المتوقع (المطابقة على الكاش بس — المحافظ الإلكترونية والبنك
// أرصدتهم من النظام ومالهاش عد يدوي)
function getExpectedCashForVerify() {
  return Number(currentCashData?.cashTotal ?? currentCashData?.expectedCash ?? 0);
}

// تجهيز خطوة المطابقة عند فتح الدرج
function resetCashVerifyStep() {
  const expectedEl = document.getElementById('verifyExpectedCash');
  if (expectedEl) expectedEl.textContent = fmt(getExpectedCashForVerify()) + ' ج.م';

  const actualEl = document.getElementById('verifyActualCash');
  if (actualEl) actualEl.value = '';

  const reasonEl = document.getElementById('verifyReason');
  if (reasonEl) reasonEl.value = '';

  const diffBox = document.getElementById('verifyDifferenceBox');
  if (diffBox) diffBox.style.display = 'none';

  const reasonGroup = document.getElementById('verifyReasonGroup');
  if (reasonGroup) reasonGroup.style.display = 'none';
}

// تحديث الفرق لايف أثناء كتابة العدّ
function updateVerificationDifference() {
  const actualInput = document.getElementById('verifyActualCash');
  const diffBox = document.getElementById('verifyDifferenceBox');
  const diffValue = document.getElementById('verifyDifferenceValue');
  const diffLabel = document.getElementById('verifyDifferenceLabel');
  const reasonGroup = document.getElementById('verifyReasonGroup');
  if (!actualInput || !diffBox) return;

  // فاضية = مفيش مطابقة (اختياري)
  if (actualInput.value === '') {
    diffBox.style.display = 'none';
    if (reasonGroup) reasonGroup.style.display = 'none';
    return;
  }

  const expectedCash = getExpectedCashForVerify();
  const difference = elosRound((Number(actualInput.value || 0) - expectedCash));

  diffBox.style.display = 'flex';
  diffBox.classList.remove('is-match', 'is-surplus', 'is-shortage');

  if (difference === 0) {
    diffBox.classList.add('is-match');
    diffLabel.textContent = '✅ مطابق تمامًا';
    diffValue.textContent = '';
  } else if (difference > 0) {
    diffBox.classList.add('is-surplus');
    diffLabel.textContent = '📈 زيادة في الكاش';
    diffValue.textContent = '+' + fmt(difference) + ' ج.م';
  } else {
    diffBox.classList.add('is-shortage');
    diffLabel.textContent = '📉 عجز في الكاش';
    diffValue.textContent = '-' + fmt(Math.abs(difference)) + ' ج.م';
  }

  // سبب الفرق إجباري — عجز/زيادة من غير تفسير بيضيع في التقارير
  if (reasonGroup) reasonGroup.style.display = difference === 0 ? 'none' : 'block';
}
window.updateVerificationDifference = updateVerificationDifference;

// بيقرأ حالة المطابقة وقت التقفيل — بيرجّع null لو فيه مشكلة تمنع التقفيل
function collectCashVerification() {
  const actualInput = document.getElementById('verifyActualCash');
  const raw = actualInput ? actualInput.value : '';

  // مفيش عدّ → تقفيل من غير مطابقة (الباك اند بيثبّت الفرق على صفر)
  if (raw === '') {
    cashVerificationData = { verified: false, actualCash: 0, difference: 0 };
    return { ok: true, reason: '' };
  }

  const actualCash = Number(raw || 0);
  const difference = elosRound((actualCash - getExpectedCashForVerify()));
  const reason = (document.getElementById('verifyReason')?.value || '').trim();

  if (difference !== 0 && !reason) {
    showToast('⚠️ اكتب سبب الفرق قبل التقفيل', 'error');
    document.getElementById('verifyReason')?.focus();
    return { ok: false };
  }

  cashVerificationData = { verified: true, actualCash, difference };
  return { ok: true, reason };
}

// تنفيذ التقفيل الفعلي
async function executeShiftClose() {
  // ✅ FIX: تحديث البيانات قبل التقفيل لضمان عدم استخدام بيانات stale
  SmartCache.invalidate();
  await loadCashDrawerData();

  if (!currentCashData) {
    showToast('لا توجد بيانات للتقفيل', 'warning');
    return;
  }

  // Allow closing even with zero sales (for deposits/withdraws/safe transfers/client payments only)
  if (currentCashData.salesCount === 0 &&
      (currentCashData.clientPaymentsTotal || 0) === 0 &&
      currentCashData.depositsCount === 0 &&
      currentCashData.withdrawsCount === 0 &&
      (currentCashData.safeWithdrawsTotal || 0) === 0) {
    showToast('لا توجد حركات لتقفيلها', 'warning');
    return;
  }

  // ✅ التحقق من المخالفات قبل التقفيل
  const violations = checkViolations(currentCashData);
  if (violations.length > 0) {
    // عرض إشعارات المخالفات
    showViolationAlerts(violations);
  }

  // 🔍 المطابقة: بتحدد هل الفرق هيتسجل عجز/زيادة ولا التقفيل يعدي من غير تسجيل
  const verify = collectCashVerification();
  if (!verify.ok) return;

  let notes = document.getElementById('closeCashNotes')?.value || '';
  // سبب الفرق بيتحفظ مع ملاحظات التقفيلة عشان يفضل موثّق في التقارير
  if (verify.reason) {
    notes = (notes ? notes + '\n' : '') + `سبب فرق الكاش: ${verify.reason}`;
  }

  // 🧾 P4: فواتير معلّقة مفتوحة → إلغاء/سيبها لكل واحدة، واللي مع الكاشير ترجع للقايمة
  if (window.PosHeld) {
    const _heldOk = await window.PosHeld.beforeShiftClose();
    if (!_heldOk) return;
  }

  // عرض مودال التأكيد المخصص (بيعرض نتيجة المطابقة لو اتعملت)
  const confirmed = await showShiftConfirmModal(currentCashData);
  if (!confirmed) return;

  UILoader.show('جاري تقفيل الشفت...', 'shift');

  try {
    // Get detailed transactions from localStorage
    const shiftTransactions = getShiftTransactions();
    const deposits = shiftTransactions.filter(tx => tx.type === 'deposit');
    const withdraws = shiftTransactions.filter(tx => tx.type === 'withdraw');

    // Call API to close shift and record to safe
    // 🔧 نرسل الأرصدة الفعلية بعد التحويلات (finalCash, finalMobile, finalBank)
    const res = await fetch('elos-db://shift-close', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        shift_date: new Date().toISOString().split('T')[0],
        closed_by: window.currentUser?.username || 'system',

        // Sales - المبيعات الفعلية فقط (بدون تحويلات الخزينة)
        sales_count: currentCashData.salesCount,
        sales_cash: currentCashData.salesCash,
        sales_card: currentCashData.salesCard,
        sales_transfer: currentCashData.salesTransfer,

        // Deposits (إيداعات = ربح صافي) - تفاصيل كاملة
        deposits_count: currentCashData.depositsCount,
        deposits_total: currentCashData.depositsTotal,
        // إيداعات مفصلة حسب المحفظة لحساب expectedCash بدقة
        deposits_total_cash: currentCashData.depositsTotalCash || 0,
        deposits_total_mobile: currentCashData.depositsTotalMobile || 0,
        deposits_total_bank: currentCashData.depositsTotalBank || 0,
        deposits_details: deposits.map(d => ({
          amount: d.amount,
          category: d.category,
          description: d.description
        })),

        // Withdraws (مسحوبات = مصروفات) - تفاصيل كاملة
        withdraws_count: currentCashData.manualWithdrawsCount || 0,
        withdraws_total: currentCashData.manualWithdrawsTotal || 0,
        // سحوبات مفصلة حسب المحفظة لحساب expectedCash بدقة
        withdraws_total_cash: currentCashData.withdrawsTotalCash || 0,
        withdraws_total_mobile: currentCashData.withdrawsTotalMobile || 0,
        withdraws_total_bank: currentCashData.withdrawsTotalBank || 0,
        withdraws_details: withdraws.map(w => ({
          amount: w.amount,
          category: w.category,
          description: w.description
        })),

        // Returns (مرتجعات - منفصلة عن السحوبات)
        returns_count: currentCashData.returnsCount || 0,
        returns_total: currentCashData.returnsTotal || 0,
        returns_total_cash: currentCashData.returnsTotalCash || 0,
        returns_total_mobile: currentCashData.returnsTotalMobile || 0,
        returns_total_bank: currentCashData.returnsTotalBank || 0,

        // POS Purchases (مشتريات أجهزة من POS - تتسجل منفصلة حسب المحفظة)
        pos_purchases_count: currentCashData.posPurchasesCount || 0,
        pos_purchases_total: currentCashData.posPurchasesTotal || 0,
        pos_purchases_cash: currentCashData.posPurchasesCash || 0,
        pos_purchases_mobile: currentCashData.posPurchasesMobile || 0,
        pos_purchases_bank: currentCashData.posPurchasesBank || 0,

        // سحب من الخزينة (لا يتسجل - أصلاً في الخزينة) - مفصل حسب المحفظة للتوثيق
        safe_withdraws_total: currentCashData.safeWithdrawsTotal || 0,
        safe_withdraws_cash: currentCashData.safeWithdrawsCash || 0,
        safe_withdraws_mobile: currentCashData.safeWithdrawsMobile || 0,
        safe_withdraws_bank: currentCashData.safeWithdrawsBank || 0,

        // 💱 تحويلات خارجة من الدرج (عادية أو آجلة) - تظهر في تفاصيل الشفت وحركات الخزينة
        transfers_out_count: currentCashData.transfersOutCount || 0,
        transfers_out_total: currentCashData.transfersOutTotal || 0,
        transfers_out_cash: currentCashData.transfersOutCash || 0,
        transfers_out_mobile: currentCashData.transfersOutMobile || 0,
        transfers_out_bank: currentCashData.transfersOutBank || 0,

        // 💱 تحويلات واردة (الطرف الآخر من التحويل) - لتسجيل الدخول في المحفظة الهدف بالخزينة
        transfers_in_total: currentCashData.transfersInTotal || 0,
        transfers_in_cash: currentCashData.transfersInCash || 0,
        transfers_in_mobile: currentCashData.transfersInMobile || 0,
        transfers_in_bank: currentCashData.transfersInBank || 0,

        // 💱 عمولات التحويلات - لحسابها في expectedCash
        transfer_commissions_total: currentCashData.transferCommissionsTotal || 0,

        // 💰 تحصيلات العملاء (بند منفصل عن المبيعات)
        client_payments_cash: currentCashData.clientPaymentsCash || 0,
        client_payments_mobile: currentCashData.clientPaymentsMobile || 0,
        client_payments_bank: currentCashData.clientPaymentsBank || 0,
        client_payments_total: currentCashData.clientPaymentsTotal || 0,

        // 💰 أرصدة المحافظ الفعلية في الدرج (لتوزيع الفائض بشكل صحيح على المحافظ)
        final_cash: currentCashData.finalCash || 0,
        final_mobile: currentCashData.finalMobile || 0,
        final_bank: currentCashData.finalBank || 0,

        // ✅ FIX: actual_cash = رصيد الكاش السائل فقط (مش كل المحافظ)
        // لأن expectedCash في الباك إند يحسب الكاش السائل فقط
        // 🆕 Bug 2: لو الكاشير عمل "مطابقة درج" (عدّ فعلي للكاش) نبعت العدّ الحقيقي +
        //   نعلّم cash_verified=true → الباك إند يسجّل الفرق كـ زيادة/عجز حقيقي.
        //   من غير مطابقة نبعت رصيد الدرج المحسوب و cash_verified=false → الباك إند
        //   يثبّت الفرق على صفر (منمنع الزيادة/العجز الوهمي الناتج عن اختلاف النوافذ).
        cash_verified: !!(cashVerificationData && cashVerificationData.verified),
        actual_cash: (cashVerificationData && cashVerificationData.verified)
          ? (cashVerificationData.actualCash || 0)
          : (currentCashData.cashTotal || currentCashData.expectedCash || 0),

        notes: notes
      })
    });
    
    if (!res.ok) {
      const error = await res.text();
      throw new Error(error || 'فشل تقفيل الشفت');
    }
    
    const result = await res.json();

    // 🔔 تقفيل الشفت بيرحّل الدرج للخزنة — ده أكبر حركة فلوس في اليوم.
    // الاتجاه كان واحد: POS بيسمع لـwallets_updated بس ماكانش بيبعت، فصفحة
    // الخزينة (لو مفتوحة في تاب تاني) تفضل عارضة رصيد ما قبل التقفيل.
    try {
      if (typeof notifyWalletsChanged === 'function') notifyWalletsChanged();
      else localStorage.setItem('wallets_updated', String(Date.now()));
    } catch (_) {}

    // ⚠️ حفظ نسخة من البيانات قبل المسح للطباعة
    const shiftDataForPrint = { ...currentCashData };

    // Clear local shift transactions
    clearShiftTransactions();

    // 🆕 Bug 2: صفّر حالة المطابقة بعد التقفيل عشان الشفت الجديد يبدأ من غير "verified"
    // (لو مصفّرناهاش، شفت جديد يتقفل من غير مطابقة كان هيبعت عدّ فعلي قديم = فرق وهمي).
    resetVerificationState();

    // Save last closing time - بنفس صيغة DB (local time بدون Z)
    // 🕐 وقت السيرفر (closed_at) هو المرجع: حركات الدرج بتتختم بساعة القاعدة، وساعة
    //    JS ممكن تسبقها بساعة (توقيت صيفي) فالحركات بعد التقفيل كانت بتختفي من الدرج.
    //    ساعة الجهاز fallback بس لو السيرفر قديم ومابيرجعش closed_at.
    const now = new Date();
    const localTimeString = (result && result.closed_at) ? String(result.closed_at).replace('T', ' ').replace('Z', '').slice(0, 19) : now.getFullYear() + '-' +
      String(now.getMonth() + 1).padStart(2, '0') + '-' +
      String(now.getDate()).padStart(2, '0') + ' ' +
      String(now.getHours()).padStart(2, '0') + ':' +
      String(now.getMinutes()).padStart(2, '0') + ':' +
      String(now.getSeconds()).padStart(2, '0');
    // ✅ PATCH 3: Use SessionCache
    // ✅ v1.2.3: Per-User closing time
    const closingTimeKeyShift = getLastClosingTimeKey();
    SessionCache.set(closingTimeKeyShift, localTimeString, false);
    Logger.log('[SHIFT-CLOSE] Saved closing time:', localTimeString, 'key:', closingTimeKeyShift);

    // Clear inputs (use optional chaining for elements that may not exist)
    const notesInput = document.getElementById('closeCashNotes');
    if (notesInput) notesInput.value = '';

    // Close modal
    closeCashDrawerModal();

    // Reload cash data (will show empty for new shift)
    await loadCashDrawerData();
    await loadTodayCashPreview();

    SoundFX.play('success');
    showToast(`✅ تم تقفيل الشفت وتسجيل ${fmt(result.total_to_safe)} ج.م في الخزينة!`, 'success', 5000);

    // طباعة تقرير الشفت بعد التقفيل - باستخدام البيانات المحفوظة
    printShiftReport(result, shiftDataForPrint);

  } catch (error) {
    Logger.error('Error closing shift:', error);
    showToast('خطأ في تقفيل الشفت: ' + translateError(error.message), 'error');
  } finally {
    UILoader.hide('shift');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🖨️ SHIFT REPORT PRINTING - طباعة تقرير تقفيل الشفت
// ═══════════════════════════════════════════════════════════════

let currentShiftReportHTML = '';

/**
 * طباعة تقرير تقفيل الشفت على الطابعة الحرارية
 * @param {Object} shiftResult - نتيجة التقفيل من الـ API
 * @param {Number} actualCash - المبلغ الفعلي في الدرج
 * @param {Number} difference - الفرق بين المتوقع والفعلي
 * @param {Object} savedData - بيانات الشفت المحفوظة (اختياري)
 */
function printShiftReport(shiftResult, savedData = null, previewOnly = false) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');

  // إعدادات الورق
  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '76mm';
  const pageSize = settings.printerPaperWidth || '80';

  // أحجام الخط
  const fontSizes = {
    small: { title: '16px', header: '13px', normal: '11px', small: '10px' },
    normal: { title: '18px', header: '14px', normal: '12px', small: '11px' },
    large: { title: '20px', header: '16px', normal: '14px', small: '12px' },
    xlarge: { title: '24px', header: '19px', normal: '17px', small: '14px' }
  };
  const fonts = fontSizes[settings.printerFontSize] || fontSizes.normal;

  // التاريخ والوقت
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  // تحديد نوع التقرير - تقفيل شفت أم تقرير كاش عادي
  const isClosingReport = shiftResult !== null;
  const reportPrefix = isClosingReport ? 'SH' : 'CR';
  const reportTitle = isClosingReport ? 'تقرير تقفيل الشفت' : 'تقرير درج الكاش';
  const reportNumber = reportPrefix + '-' + now.getFullYear() + (now.getMonth()+1).toString().padStart(2,'0') + now.getDate().toString().padStart(2,'0') + '-' + now.getHours().toString().padStart(2,'0') + now.getMinutes().toString().padStart(2,'0');

  // بيانات الشفت - استخدم البيانات المحفوظة إن وجدت
  const data = savedData || currentCashData || {};
  const userName = window.currentUser?.username || 'النظام';
  const footerText = isClosingReport ? 'تم التقفيل بواسطة: ' + userName : 'المستخدم: ' + userName;

  // ═══════════════════════════════════════════════════════════════
  // بناء محتوى المعاينة
  // ═══════════════════════════════════════════════════════════════
  let previewHTML = '<div dir="rtl" style="font-family: Arial, Tahoma, sans-serif; max-width: 100%; margin: 0 auto; padding: 12px; background: #fff; color: #000; line-height: 1.5;">';

  // Header
  previewHTML += '<div style="text-align:center;padding-bottom:10px;border-bottom:3px double #000;margin-bottom:10px;">';
  if (settings.companyLogo) {
    previewHTML += '<img src="' + settings.companyLogo + '" style="max-width:60px;max-height:60px;margin-bottom:5px;display:block;margin-left:auto;margin-right:auto;" />';
  }
  previewHTML += '<div style="font-size:' + fonts.title + ';font-weight:900;color:#000;">' + (settings.companyName || ElosBrand.fallback()) + '</div>';
  previewHTML += '</div>';

  // عنوان التقرير
  previewHTML += '<div style="text-align:center;background:#000;color:#fff;padding:10px;font-weight:900;margin:8px 0;font-size:' + fonts.header + ';">☆ ' + reportTitle + ' ☆</div>';

  // معلومات التقرير
  previewHTML += '<div style="background:#f0f0f0;padding:8px;margin-bottom:10px;border:2px solid #000;">';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:800;font-size:' + fonts.normal + ';"><span>رقم التقرير:</span><span>' + reportNumber + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';"><span>التاريخ:</span><span>' + dateStr + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';"><span>الوقت:</span><span>' + timeStr + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;font-size:' + fonts.small + ';"><span>المستخدم:</span><span>' + userName + '</span></div>';
  previewHTML += '</div>';

  // ملخص المبيعات
  previewHTML += '<div style="border:2px solid #000;margin-bottom:10px;">';
  previewHTML += '<div style="background:#000;color:#fff;padding:6px;font-weight:900;text-align:center;font-size:' + fonts.normal + ';">☆ ملخص المبيعات ☆</div>';
  previewHTML += '<div style="padding:8px;">';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:800;padding:4px 0;border-bottom:1px dashed #000;"><span>عدد العمليات:</span><span>' + (data.salesCount || 0) + ' عملية</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>نقدي:</span><span>' + fmt(data.salesCash || 0) + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>بطاقة:</span><span>' + fmt(data.salesCard || 0) + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>تحويل:</span><span>' + fmt(data.salesTransfer || 0) + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:900;padding:6px 0;border-top:2px solid #000;margin-top:5px;"><span>إجمالي المبيعات:</span><span>' + fmt(data.salesTotal || 0) + '</span></div>';
  previewHTML += '</div></div>';

  // تحصيلات العملاء (لو فيه)
  if ((data.clientPaymentsTotal || 0) > 0) {
    previewHTML += '<div style="border:2px solid #000;margin-bottom:10px;">';
    previewHTML += '<div style="background:#000;color:#fff;padding:6px;font-weight:900;text-align:center;font-size:' + fonts.normal + ';">☆ تحصيلات العملاء ☆</div>';
    previewHTML += '<div style="padding:8px;">';
    if ((data.clientPaymentsCash || 0) > 0) previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>نقدي:</span><span>' + fmt(data.clientPaymentsCash) + '</span></div>';
    if ((data.clientPaymentsMobile || 0) > 0) previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>محفظة:</span><span>' + fmt(data.clientPaymentsMobile) + '</span></div>';
    if ((data.clientPaymentsBank || 0) > 0) previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>تحويل:</span><span>' + fmt(data.clientPaymentsBank) + '</span></div>';
    previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:900;padding:6px 0;border-top:2px solid #000;margin-top:5px;color:#006400;"><span>إجمالي التحصيلات:</span><span>' + fmt(data.clientPaymentsTotal) + '</span></div>';
    previewHTML += '</div></div>';
  }

  // الإيداعات والمسحوبات
  previewHTML += '<div style="border:2px solid #000;margin-bottom:10px;">';
  previewHTML += '<div style="background:#000;color:#fff;padding:6px;font-weight:900;text-align:center;font-size:' + fonts.normal + ';">☆ الحركات المالية ☆</div>';
  previewHTML += '<div style="padding:8px;">';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;color:#006400;"><span>الإيداعات (' + (data.depositsCount || 0) + '):</span><span>+' + fmt(data.depositsTotal || 0) + '</span></div>';
  previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;color:#8B0000;"><span>المسحوبات (' + (data.withdrawsCount || 0) + '):</span><span>-' + fmt(data.withdrawsTotal || 0) + '</span></div>';
  previewHTML += '</div></div>';

  // 💱 عمولات التحويلات
  if ((data.transferCount || 0) > 0) {
    previewHTML += '<div style="border:2px solid #000;margin-bottom:10px;">';
    previewHTML += '<div style="background:#000;color:#fff;padding:6px;font-weight:900;text-align:center;font-size:' + fonts.normal + ';">☆ عمولات التحويلات ☆</div>';
    previewHTML += '<div style="padding:8px;">';
    previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:700;padding:4px 0;"><span>عدد التحويلات:</span><span>' + (data.transferCount || 0) + '</span></div>';
    previewHTML += '<div style="display:flex;justify-content:space-between;font-weight:900;padding:4px 0;border-top:1px dashed #000;color:#006400;"><span>إجمالي العمولات:</span><span>' + fmt(data.transferCommissionsTotal || 0) + '</span></div>';
    previewHTML += '</div></div>';
  }

  // المبلغ المحول للخزنة - يظهر فقط في حالة التقفيل
  if (isClosingReport) {
    previewHTML += '<div style="background:#000;color:#fff;padding:12px;text-align:center;margin:10px 0;border:3px solid #000;">';
    previewHTML += '<div style="font-size:' + fonts.header + ';font-weight:900;">☆ المحول للخزنة ☆</div>';
    previewHTML += '<div style="font-size:22px;font-weight:900;margin-top:5px;">' + fmt(shiftResult?.total_to_safe || 0) + ' ' + (settings.currency || 'ج.م') + '</div>';
    previewHTML += '</div>';
  } else {
    // في حالة التقرير العادي - إجمالي الدرج
    previewHTML += '<div style="background:#000;color:#fff;padding:12px;text-align:center;margin:10px 0;border:3px solid #000;">';
    previewHTML += '<div style="font-size:' + fonts.header + ';font-weight:900;">☆ إجمالي الدرج ☆</div>';
    previewHTML += '<div style="font-size:22px;font-weight:900;margin-top:5px;">' + fmt(data.total || data.expectedCash || 0) + ' ' + (settings.currency || 'ج.م') + '</div>';
    previewHTML += '</div>';
  }

  // Footer
  previewHTML += '<div style="text-align:center;padding:12px 0;border-top:3px double #000;margin-top:12px;">';
  previewHTML += '<div style="font-size:' + fonts.small + ';font-weight:700;color:#666;">' + footerText + '</div>';

  // باركود
  previewHTML += '<div style="margin-top:10px;text-align:center;display:flex;flex-direction:column;align-items:center;">';
  previewHTML += '<div style="max-width:200px;width:100%;">' + generateBarcodeSVG(reportNumber.replace(/[^A-Z0-9]/gi, '').slice(-12)) + '</div>';
  previewHTML += '<div style="font-family:monospace;font-size:10px;font-weight:700;letter-spacing:1px;margin-top:4px;">' + reportNumber + '</div>';
  previewHTML += '</div>';

  // توقيع ELOS (بيختفي مع إضافة white_label)
  if (!ElosBrand.hidden()) {
    previewHTML += '<div style="margin-top:15px;text-align:center;padding-top:8px;">';
    previewHTML += '<div style="color:#000;font-size:10px;">═══════════════════════</div>';
    previewHTML += '<div style="font-size:14px;font-weight:900;color:#000;margin:5px 0;letter-spacing:3px;">◆ ELOS ◆</div>';
    previewHTML += '<div style="font-size:9px;font-weight:600;color:#333;">Powered by ELOS System</div>';
    previewHTML += '<div style="font-size:8px;color:#666;margin-top:3px;">www.elos-system.com</div>';
    previewHTML += '</div>';
  }
  previewHTML += '</div>';

  previewHTML += '</div>';

  // ═══════════════════════════════════════════════════════════════
  // بناء HTML الطباعة
  // ═══════════════════════════════════════════════════════════════
  currentShiftReportHTML = '<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>تقرير الشفت</title>';
  currentShiftReportHTML += '<style>';
  currentShiftReportHTML += '* { margin:0; padding:0; box-sizing:border-box; }';
  // مفيش size في @page عمداً — نسيب كروميوم يرتّب على عرض صفحة الطباعة الفعلي (يمنع الانزياح/القص)
  currentShiftReportHTML += '@page { margin:0; }';
  // هامش أفقي متساوٍ — دلوقتي الطابعة بتمركز الصفحة (عرض الصفحة = عرض الورق) فمحتاجين هامش متماثل
  // فقط عشان نبعد المحتوى عن المنطقة غير القابلة للطباعة (~4مم كل جنب على ورق 80مم)
  currentShiftReportHTML += 'body { font-family:Arial,Tahoma,sans-serif; width:' + paperWidth + '; max-width:' + paperWidth + '; margin:0 auto; padding:2mm 6mm; background:#fff; color:#000; font-size:' + fonts.normal + '; line-height:1.3; font-weight:700; -webkit-print-color-adjust:exact; print-color-adjust:exact; }';
  // عند الطباعة الفعلية: املأ عرض الطابعة بالكامل بدل توسيط بلوك ثابت العرض (يمنع انزياح/قص التقرير)
  currentShiftReportHTML += '@media print { body { width:100%; max-width:100%; margin:0; } }';

  // Header styles
  currentShiftReportHTML += '.header { text-align:center; padding-bottom:2mm; border-bottom:0.8mm double #000; margin-bottom:2mm; }';
  currentShiftReportHTML += '.logo { max-width:18mm; max-height:18mm; margin-bottom:1mm; display:block; margin-left:auto; margin-right:auto; }';
  currentShiftReportHTML += '.shop-name { font-size:' + fonts.title + '; font-weight:900; color:#000; }';

  // Title & boxes
  currentShiftReportHTML += '.title-box { background:#000; color:#fff; padding:2.5mm; text-align:center; font-weight:900; font-size:' + fonts.header + '; margin:2mm 0; }';
  currentShiftReportHTML += '.info-box { border:0.4mm solid #000; padding:2mm; margin-bottom:2mm; }';
  currentShiftReportHTML += '.info-row { display:flex; justify-content:space-between; font-weight:700; font-size:' + fonts.small + '; padding:0.5mm 0; }';
  currentShiftReportHTML += '.info-row.bold { font-weight:900; font-size:' + fonts.normal + '; }';

  // Section styles
  currentShiftReportHTML += '.section-box { border:0.4mm solid #000; margin-bottom:2mm; }';
  currentShiftReportHTML += '.section-header { background:#000; color:#fff; padding:1.5mm; font-weight:900; text-align:center; font-size:' + fonts.normal + '; }';
  currentShiftReportHTML += '.section-content { padding:2mm; }';
  currentShiftReportHTML += '.row { display:flex; justify-content:space-between; font-weight:700; font-size:' + fonts.small + '; padding:1mm 0; }';
  currentShiftReportHTML += '.row.border-top { border-top:0.4mm solid #000; margin-top:1mm; padding-top:2mm; }';
  currentShiftReportHTML += '.row.bold { font-weight:900; font-size:' + fonts.normal + '; }';
  currentShiftReportHTML += '.row.green { color:#000; }';
  currentShiftReportHTML += '.row.red { color:#000; }';

  // Total box
  currentShiftReportHTML += '.total-box { background:#000; color:#fff; padding:4mm 2mm; text-align:center; margin:2mm 0; }';
  currentShiftReportHTML += '.total-label { font-size:' + fonts.header + '; font-weight:900; }';
  currentShiftReportHTML += '.total-amount { font-size:' + fonts.title + '; font-weight:900; margin-top:1mm; }';

  // Footer
  currentShiftReportHTML += '.footer { text-align:center; padding-top:2mm; border-top:0.8mm double #000; margin-top:2mm; }';
  currentShiftReportHTML += '.footer-info { font-size:' + fonts.small + '; font-weight:700; color:#000; }';
  currentShiftReportHTML += '.barcode { margin-top:2mm; text-align:center; }';
  currentShiftReportHTML += '.barcode svg { max-width:90%; height:auto; }';
  currentShiftReportHTML += '.barcode-num { font-family:monospace; font-size:9px; font-weight:700; margin-top:1mm; }';
  currentShiftReportHTML += '.elos-signature { margin-top:3mm; text-align:center; }';
  currentShiftReportHTML += '.sig-line { font-size:8px; }';
  currentShiftReportHTML += '.sig-logo { font-size:11px; font-weight:900; margin:1mm 0; letter-spacing:2px; }';
  currentShiftReportHTML += '.sig-text { font-size:7px; font-weight:600; color:#333; }';
  currentShiftReportHTML += '.sig-website { font-size:6px; color:#666; margin-top:0.5mm; }';

  currentShiftReportHTML += '</style></head><body>';

  // Header
  currentShiftReportHTML += '<div class="header">';
  if (settings.companyLogo) currentShiftReportHTML += '<img src="' + settings.companyLogo + '" class="logo" />';
  currentShiftReportHTML += '<div class="shop-name">' + (settings.companyName || ElosBrand.fallback()) + '</div>';
  currentShiftReportHTML += '</div>';

  // عنوان التقرير
  currentShiftReportHTML += '<div class="title-box">☆ ' + reportTitle + ' ☆</div>';

  // معلومات التقرير
  currentShiftReportHTML += '<div class="info-box">';
  currentShiftReportHTML += '<div class="info-row bold"><span>رقم التقرير:</span><span>' + reportNumber + '</span></div>';
  currentShiftReportHTML += '<div class="info-row"><span>التاريخ:</span><span>' + dateStr + '</span></div>';
  currentShiftReportHTML += '<div class="info-row"><span>الوقت:</span><span>' + timeStr + '</span></div>';
  currentShiftReportHTML += '<div class="info-row"><span>المستخدم:</span><span>' + userName + '</span></div>';
  currentShiftReportHTML += '</div>';

  // ملخص المبيعات
  currentShiftReportHTML += '<div class="section-box">';
  currentShiftReportHTML += '<div class="section-header">☆ ملخص المبيعات ☆</div>';
  currentShiftReportHTML += '<div class="section-content">';
  currentShiftReportHTML += '<div class="row bold border-top" style="border:none;margin:0;padding-top:0;"><span>عدد العمليات:</span><span>' + (data.salesCount || 0) + ' عملية</span></div>';
  currentShiftReportHTML += '<div class="row"><span>نقدي:</span><span>' + fmt(data.salesCash || 0) + '</span></div>';
  currentShiftReportHTML += '<div class="row"><span>بطاقة:</span><span>' + fmt(data.salesCard || 0) + '</span></div>';
  currentShiftReportHTML += '<div class="row"><span>تحويل:</span><span>' + fmt(data.salesTransfer || 0) + '</span></div>';
  currentShiftReportHTML += '<div class="row bold border-top"><span>إجمالي المبيعات:</span><span>' + fmt(data.salesTotal || 0) + '</span></div>';
  currentShiftReportHTML += '</div></div>';

  // تحصيلات العملاء (لو فيه)
  if ((data.clientPaymentsTotal || 0) > 0) {
    currentShiftReportHTML += '<div class="section-box">';
    currentShiftReportHTML += '<div class="section-header">☆ تحصيلات العملاء ☆</div>';
    currentShiftReportHTML += '<div class="section-content">';
    if ((data.clientPaymentsCash || 0) > 0) currentShiftReportHTML += '<div class="row"><span>نقدي:</span><span>' + fmt(data.clientPaymentsCash) + '</span></div>';
    if ((data.clientPaymentsMobile || 0) > 0) currentShiftReportHTML += '<div class="row"><span>محفظة:</span><span>' + fmt(data.clientPaymentsMobile) + '</span></div>';
    if ((data.clientPaymentsBank || 0) > 0) currentShiftReportHTML += '<div class="row"><span>تحويل:</span><span>' + fmt(data.clientPaymentsBank) + '</span></div>';
    currentShiftReportHTML += '<div class="row green" style="border-top:2px solid #000;margin-top:5px;"><span>إجمالي التحصيلات:</span><span>' + fmt(data.clientPaymentsTotal) + '</span></div>';
    currentShiftReportHTML += '</div></div>';
  }

  // الحركات المالية
  currentShiftReportHTML += '<div class="section-box">';
  currentShiftReportHTML += '<div class="section-header">☆ الحركات المالية ☆</div>';
  currentShiftReportHTML += '<div class="section-content">';
  currentShiftReportHTML += '<div class="row green"><span>الإيداعات (' + (data.depositsCount || 0) + '):</span><span>+' + fmt(data.depositsTotal || 0) + '</span></div>';
  currentShiftReportHTML += '<div class="row red"><span>المسحوبات (' + (data.withdrawsCount || 0) + '):</span><span>-' + fmt(data.withdrawsTotal || 0) + '</span></div>';
  currentShiftReportHTML += '</div></div>';

  // المحول للخزنة أو إجمالي الدرج
  currentShiftReportHTML += '<div class="total-box">';
  if (isClosingReport) {
    currentShiftReportHTML += '<div class="total-label">☆ المحول للخزنة ☆</div>';
    currentShiftReportHTML += '<div class="total-amount">' + fmt(shiftResult?.total_to_safe || 0) + ' ' + (settings.currency || 'ج.م') + '</div>';
  } else {
    currentShiftReportHTML += '<div class="total-label">☆ إجمالي الدرج ☆</div>';
    currentShiftReportHTML += '<div class="total-amount">' + fmt(data.total || data.expectedCash || 0) + ' ' + (settings.currency || 'ج.م') + '</div>';
  }
  currentShiftReportHTML += '</div>';

  // Footer
  currentShiftReportHTML += '<div class="footer">';
  currentShiftReportHTML += '<div class="footer-info">' + footerText + '</div>';

  // باركود
  currentShiftReportHTML += '<div class="barcode">';
  currentShiftReportHTML += generateBarcodeSVG(reportNumber.replace(/[^A-Z0-9]/gi, '').slice(-12));
  currentShiftReportHTML += '<div class="barcode-num">' + reportNumber + '</div>';
  currentShiftReportHTML += '</div>';

  // توقيع ELOS (بيختفي مع إضافة white_label)
  if (!ElosBrand.hidden()) {
    currentShiftReportHTML += '<div class="elos-signature">';
    currentShiftReportHTML += '<div class="sig-line">═══════════════════════</div>';
    currentShiftReportHTML += '<div class="sig-logo">◆ ELOS ◆</div>';
    currentShiftReportHTML += '<div class="sig-text">Powered by ELOS System</div>';
    currentShiftReportHTML += '<div class="sig-website">www.elos-system.com</div>';
    currentShiftReportHTML += '</div>';
  }

  currentShiftReportHTML += '</div>';
  currentShiftReportHTML += '</body></html>';

  // عرض المعاينة
  if (previewOnly) {
    // معاينة بصرية بمقاس الطابعة الحرارية (قبل التقفيل) — نفس شكل معاينة الفاتورة
    showShiftThermalPreviewModal(currentShiftReportHTML);
  } else {
    showShiftReportPreview(previewHTML, isClosingReport);
  }
}

/**
 * معاينة تقرير الشفت بمقاس الطابعة الحرارية (داخل iframe) مع زر طباعة
 * تُستخدم من مودال تأكيد التقفيل قبل تنفيذ التقفيل
 */
function showShiftThermalPreviewModal(html) {
  const existing = document.getElementById('shiftReportModal');
  if (existing) existing.remove();

  const modal = document.createElement('div');
  modal.id = 'shiftReportModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.6);z-index:2600;display:flex;justify-content:center;align-items:center;padding:20px;';

  modal.innerHTML = '<div style="background:#fff;border-radius:12px;max-width:380px;width:100%;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 25px 80px rgba(0,0,0,0.6);overflow:hidden;">' +
    '<div style="display:flex;justify-content:space-between;align-items:center;padding:14px 18px;background:linear-gradient(135deg,#059669,#047857);color:white;">' +
    '<span style="font-weight:bold;font-size:16px;">🖨️ معاينة تقرير الشفت</span>' +
    '<button id="closeShiftPreviewBtn" style="background:rgba(255,255,255,0.2);border:none;font-size:20px;cursor:pointer;color:white;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;">&times;</button>' +
    '</div>' +
    '<div id="shiftPreviewContentArea" style="flex:1;overflow-y:auto;background:#fff;max-height:60vh;"></div>' +
    '<div style="display:flex;gap:12px;padding:14px 18px;background:#f1f5f9;border-top:1px solid #e2e8f0;">' +
    '<button id="backShiftPreviewBtn" style="flex:1;padding:14px;border:none;background:linear-gradient(135deg,#64748b,#475569);color:#fff;border-radius:10px;cursor:pointer;font-size:15px;font-weight:bold;">رجوع</button>' +
    '<button id="confirmShiftPrintBtn" style="flex:2;padding:14px;border:none;background:linear-gradient(135deg,#10b981,#059669);color:#fff;border-radius:10px;cursor:pointer;font-size:15px;font-weight:bold;">🖨️ طباعة الآن</button>' +
    '</div>' +
    '</div>';

  document.body.appendChild(modal);

  // عرض المحتوى داخل iframe لعزل CSS الطابعة الحرارية
  const previewArea = document.getElementById('shiftPreviewContentArea');
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'width:100%;border:none;background:#fff;';
  previewArea.appendChild(iframe);
  const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
  iframeDoc.open();
  iframeDoc.write(html);
  iframeDoc.close();

  const adjustHeight = function() {
    try {
      iframe.style.height = Math.min(iframeDoc.body.scrollHeight + 20, 500) + 'px';
    } catch (e) {
      iframe.style.height = '500px';
    }
  };
  iframe.onload = adjustHeight;
  setTimeout(adjustHeight, 100);

  // أزرار — "رجوع" يقفل المعاينة فقط ويرجع لمودال التأكيد
  document.getElementById('closeShiftPreviewBtn').onclick = function() { modal.remove(); };
  document.getElementById('backShiftPreviewBtn').onclick = function() { modal.remove(); };
  document.getElementById('confirmShiftPrintBtn').onclick = executeShiftReportPrint;
  modal.onclick = function(e) { if (e.target === modal) modal.remove(); };
}

/**
 * عرض نافذة معاينة تقرير الشفت
 * - تقفيل: toast صغير في الزاوية
 * - تقرير عادي: شاشة معاينة كاملة فيها التقرير
 */
function showShiftReportPreview(previewHTML, isClosingReport = true) {
  // إزالة أي modal سابق
  let existingModal = document.getElementById('shiftReportModal');
  if (existingModal) existingModal.remove();

  if (isClosingReport) {
    // ═══ حالة التقفيل: toast صغير في الزاوية ═══
    const modal = document.createElement('div');
    modal.id = 'shiftReportModal';
    modal.style.cssText = `
      position: fixed;
      bottom: 20px;
      left: 20px;
      background: linear-gradient(135deg, #059669, #047857);
      border-radius: 16px;
      padding: 16px 20px;
      box-shadow: 0 10px 40px rgba(0,0,0,0.3);
      z-index: 99999;
      display: flex;
      align-items: center;
      gap: 16px;
      animation: slideInUp 0.3s ease;
      max-width: 380px;
    `;

    modal.innerHTML = `
      <style>
        @keyframes slideInUp {
          from { transform: translateY(100px); opacity: 0; }
          to { transform: translateY(0); opacity: 1; }
        }
        #shiftReportModal button:hover { transform: scale(1.05); }
      </style>
      <div style="color: white;">
        <div style="font-size: 18px; font-weight: bold; margin-bottom: 4px;">✅ تم تقفيل الشفت بنجاح</div>
        <div style="font-size: 13px; opacity: 0.9;">هل تريد طباعة التقرير؟</div>
      </div>
      <div style="display: flex; gap: 8px;">
        <button id="skipShiftPrintBtn" style="
          padding: 10px 16px;
          border: 2px solid rgba(255,255,255,0.3);
          background: transparent;
          color: white;
          border-radius: 8px;
          cursor: pointer;
          font-size: 14px;
          font-weight: bold;
          transition: all 0.2s;
        ">تخطي</button>
        <button id="printShiftReportBtn" style="
          padding: 10px 16px;
          border: none;
          background: white;
          color: #047857;
          border-radius: 8px;
          cursor: pointer;
          font-size: 14px;
          font-weight: bold;
          transition: all 0.2s;
        ">🖨️ طباعة</button>
      </div>
    `;

    document.body.appendChild(modal);

    document.getElementById('skipShiftPrintBtn').onclick = closeShiftReportPreview;
    document.getElementById('printShiftReportBtn').onclick = executeShiftReportPrint;

    // إغلاق تلقائي بعد 10 ثواني
    setTimeout(() => {
      if (document.getElementById('shiftReportModal')) {
        closeShiftReportPreview();
      }
    }, 10000);

  } else {
    // ═══ حالة التقرير العادي: شاشة معاينة كاملة ═══
    const modal = document.createElement('div');
    modal.id = 'shiftReportModal';
    modal.style.cssText = `
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0, 0, 0, 0.6);
      z-index: 99999;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: fadeIn 0.2s ease;
    `;

    modal.innerHTML = `
      <style>
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
        #reportPreviewContainer::-webkit-scrollbar { width: 6px; }
        #reportPreviewContainer::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.3); border-radius: 3px; }
      </style>
      <div style="
        background: var(--bg-primary, #1a1a2e);
        border-radius: 16px;
        width: 400px;
        max-height: 85vh;
        display: flex;
        flex-direction: column;
        box-shadow: 0 20px 60px rgba(0,0,0,0.5);
        overflow: hidden;
      ">
        <!-- Header -->
        <div style="
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 14px 20px;
          background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);
          color: white;
        ">
          <div style="font-size: 16px; font-weight: 800;">🖨️ معاينة التقرير</div>
          <button id="closeReportPreviewBtn" style="
            background: rgba(255,255,255,0.2);
            border: none;
            color: white;
            width: 32px; height: 32px;
            border-radius: 8px;
            cursor: pointer;
            font-size: 18px;
            display: flex;
            align-items: center;
            justify-content: center;
          ">✕</button>
        </div>

        <!-- محتوى التقرير -->
        <div id="reportPreviewContainer" style="
          flex: 1;
          overflow-y: auto;
          padding: 16px;
          background: white;
        ">
          ${previewHTML}
        </div>

        <!-- أزرار -->
        <div style="
          display: flex;
          gap: 10px;
          padding: 14px 20px;
          background: var(--bg-secondary, #16213e);
          border-top: 1px solid var(--line, #333);
        ">
          <button id="closeReportPreviewBtn2" style="
            flex: 1;
            padding: 12px;
            background: var(--bg-tertiary, #2a2a4a);
            color: var(--text-secondary, #aaa);
            border: 1px solid var(--line, #333);
            border-radius: 10px;
            cursor: pointer;
            font-size: 14px;
            font-weight: 700;
          ">إغلاق</button>
          <button id="printShiftReportBtn" style="
            flex: 2;
            padding: 12px;
            background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);
            color: white;
            border: none;
            border-radius: 10px;
            cursor: pointer;
            font-size: 15px;
            font-weight: 800;
          ">🖨️ طباعة التقرير</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);

    // إغلاق بالضغط على الخلفية
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeShiftReportPreview();
    });

    document.getElementById('closeReportPreviewBtn').onclick = closeShiftReportPreview;
    document.getElementById('closeReportPreviewBtn2').onclick = closeShiftReportPreview;
    document.getElementById('printShiftReportBtn').onclick = executeShiftReportPrint;
  }
}

/**
 * إغلاق نافذة معاينة تقرير الشفت
 */
function closeShiftReportPreview() {
  const modal = document.getElementById('shiftReportModal');
  if (modal) modal.remove();
  currentShiftReportHTML = '';
}

/**
 * تنفيذ طباعة تقرير الشفت
 */
function executeShiftReportPrint() {
  if (!currentShiftReportHTML) {
    showToast('لا يوجد تقرير للطباعة', 'error');
    return;
  }

  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const _pb = window.printBridge || (window.parent && window.parent.printBridge) || null;

  // ✅ طباعة مباشرة
  if (settings.printerSilentMode && _pb) {
    try {
      var _shiftHtml = (typeof window.applySilentOffsetCompensation === 'function')
        ? window.applySilentOffsetCompensation(currentShiftReportHTML)
        : currentShiftReportHTML;
      _pb.printSilent({
        htmlContent: _shiftHtml,
        deviceName: settings.printerDeviceName || undefined,
        paperWidth: settings.printerPaperWidth || '80'
      });
      closeShiftReportPreview();
      showToast('🖨️ تم إرسال تقرير الشفت للطابعة', 'success');
      return;
    } catch (e) {
      Logger.error('[PRINT] Silent shift report error:', e);
    }
  }

  // Fallback
  try {
    const printFrame = document.createElement('iframe');
    printFrame.style.cssText = 'position:absolute;width:0;height:0;border:none;left:-9999px;';
    document.body.appendChild(printFrame);

    printFrame.contentDocument.write(currentShiftReportHTML);
    printFrame.contentDocument.close();

    printFrame.onload = function() {
      setTimeout(() => {
        printFrame.contentWindow.print();
        setTimeout(() => {
          document.body.removeChild(printFrame);
          closeShiftReportPreview();
          showToast('✅ تم إرسال التقرير للطباعة', 'success');
        }, 1000);
      }, 300);
    };
  } catch (error) {
    Logger.error('Error printing shift report:', error);
    showToast('خطأ في الطباعة: ' + translateError(error.message), 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🧾 ENHANCED CHECKOUT MODAL SYSTEM
// ═══════════════════════════════════════════════════════════════

let checkoutPaymentMethod = 'cash';
let deferredWalletId = null; // ✅ v1.2.7: ID المحفظة المختارة للبيع الآجل

// ✅ v1.2.7: تحميل المحافظ في قائمة البيع الآجل
async function loadDeferredWalletSelect() {
  const select = document.getElementById('deferredWalletSelect');
  if (!select) return;

  // تحميل المحافظ إذا لم تكن محملة
  if (paymentWallets.length === 0) {
    await loadPaymentWallets();
  }

  // أيقونات المحافظ
  const walletIcons = {
    cash: '💵',
    mobile_wallet: '📱',
    bank: '🏦'
  };

  // بناء الخيارات
  let options = '<option value="">-- اختر المحفظة --</option>';
  paymentWallets.forEach(wallet => {
    const icon = walletIcons[wallet.type] || '💳';
    const defaultLabel = wallet.is_default ? ' (افتراضي)' : '';
    options += `<option value="${wallet.id}" data-type="${wallet.type}">${icon} ${wallet.name}${defaultLabel}</option>`;
  });

  select.innerHTML = options;

  // اختيار المحفظة الافتراضية (كاش)
  const defaultCashWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);
  if (defaultCashWallet) {
    select.value = defaultCashWallet.id;
    deferredWalletId = defaultCashWallet.id;
  }

  // مراقبة التغيير
  select.onchange = function() {
    deferredWalletId = this.value ? parseInt(this.value) : null;
  };
}

// Open Checkout Modal (called from btnCheckout)
async function openCheckoutModal() {
  if (cart.length === 0) {
    showToast('السلة فارغة', 'warning');
    return;
  }

  // ⚠️ سياسة البيع بأقل من التكلفة (من الإعدادات): تحذير (افتراضي) / بدون تحذير / منع نهائي
  const belowCostItems = cart.filter(item => {
    const unitCost = item.unitCost || item.cost || 0;
    const itemTotal = item.price - (item.discount || 0);
    return unitCost > 0 && itemTotal < unitCost;
  });

  if (belowCostItems.length > 0) {
    const lossPolicy = (JSON.parse(localStorage.getItem('appSettings') || '{}')).lossSalePolicy || 'allow_warn';
    const itemsList = belowCostItems.map(item => {
      const unitCost = item.unitCost || item.cost || 0;
      const itemTotal = item.price - (item.discount || 0);
      const loss = unitCost - itemTotal;
      return `• ${item.label}: التكلفة ${fmt(unitCost)} ← سعر البيع ${fmt(itemTotal)} (خسارة ${fmt(loss)})`;
    }).join('\n');
    const totalLoss = belowCostItems.reduce((sum, item) => {
      const unitCost = item.unitCost || item.cost || 0;
      const itemTotal = item.price - (item.discount || 0);
      return sum + (unitCost - itemTotal);
    }, 0);

    if (lossPolicy === 'block') {
      showToast(`⛔ البيع بالخسارة غير مسموح في الإعدادات — ${belowCostItems.length} صنف سعره أقل من التكلفة (إجمالي الخسارة: ${fmt(totalLoss)} ج.م)`, 'error', 4000);
      return;
    }

    if (lossPolicy !== 'allow_silent') {
      const confirmed = await showConfirm(
        `⚠️ بيع بأقل من سعر التكلفة!\n\n` +
        `${itemsList}\n\n` +
        `إجمالي الخسارة: ${fmt(totalLoss)} ج.م`,
        'متابعة', 'إلغاء', 'danger'
      );
      if (!confirmed) return;
    }
  }

  const modal = document.getElementById('checkoutModal');
  if (!modal) return;

  // إغلاق أي مودالات مفتوحة أولاً
  ModalSystem.closeAll('checkoutModal');

  // 🧑‍💼 قايمة البائعين (لو الإعداد مفعّل) — مش بنستناها عشان المودال يفتح على طول
  preparePosSellerBlock();

  // Refresh clients list from DB before populating dropdown
  try {
    const freshClients = await fetch('elos-db://clients').then(r => r.ok ? r.json() : null);
    if (freshClients && Array.isArray(freshClients)) {
      clientsList = freshClients;
      AppState.clients.list = clientsList;
    }
  } catch (_) {}

  // Populate client dropdown
  populateCheckoutClients();

  // 🔄 فاتورة معلقة اتحمّلت: نقل اسم/تليفون العميل اللي اتكتبوا وقت التعليق
  if (_heldCustomerPending) {
    const nameEl = document.getElementById('checkoutName');
    const phoneEl = document.getElementById('checkoutPhone');
    if (nameEl && _heldCustomerPending.name) nameEl.value = _heldCustomerPending.name;
    if (phoneEl && _heldCustomerPending.phone) phoneEl.value = _heldCustomerPending.phone;
    // input event عشان خيار «حفظ كعميل جديد» يظهر زي ما الكتابة اليدوي بتعمل
    nameEl?.dispatchEvent(new Event('input', { bubbles: true }));
    _heldCustomerPending = null;
  }

  // ✅ v1.2.7: تحميل المحافظ لقائمة البيع الآجل
  await loadDeferredWalletSelect();

  // ✅ FIX: تهيئة wallet dropdown عند فتح المودال — يمنع بقاء قيمة قديمة من اختيار سابق
  checkoutPaymentMethod = 'cash';
  document.querySelectorAll('.payment-method-btn').forEach(btn => {
    btn.classList.remove('active');
    if (btn.dataset.method === 'cash') btn.classList.add('active');
  });
  await updateWalletSelect('cash', 'checkoutWalletSelect');
  const walletSelectGroup = document.getElementById('walletSelectGroup');
  if (walletSelectGroup) walletSelectGroup.style.display = 'block';

  // Render cart items in unified modal
  renderUnifiedCartItems();

  // Update totals
  updateCheckoutTotals();

  // Update header info
  const itemsCount = cart.length;
  const total = cart.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
  document.getElementById('checkoutItemsCount').textContent = `${itemsCount} عنصر`;
  document.getElementById('cartItemsCount').textContent = itemsCount;
  document.getElementById('unifiedHeaderTotal').textContent = fmt(total) + ' ج.م';

  // Show modal
  modal.classList.add('show');

  // Auto-focus on first input
  setTimeout(() => {
    const firstInput = modal.querySelector('input:not([type="hidden"]):not([disabled])');
    if (firstInput) firstInput.focus();
  }, 100);
}

// Render cart items in unified checkout modal
function renderUnifiedCartItems() {
  const container = document.getElementById('unifiedCartItems');
  if (!container) return;

  if (cart.length === 0) {
    container.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--muted);">السلة فارغة</div>';
    return;
  }

  container.innerHTML = cart.map((item, index) => {
    const isAccessory = item.isAccessory || item.type === 'accessory';
    const icon = isAccessory ? '🎧' : '📱';
    const name = item.label || item.name || 'منتج';
    const details = isAccessory ? `الكمية: ${item.qty || 1}` : (item.imei || item.condition || '');
    const price = Number(item.price) || 0;

    return `
      <div class="unified-cart-item" data-index="${index}">
        <div class="cart-item-icon">${icon}</div>
        <div class="cart-item-info">
          <span class="cart-item-name">${name}</span>
          <span class="cart-item-details">${details}</span>
        </div>
        <span class="cart-item-price">${fmt(price)} ج.م</span>
        <button class="cart-item-remove" onclick="removeFromCartUnified(${index})" title="حذف">🗑️</button>
      </div>
    `;
  }).join('');
}

// Remove item from cart in unified modal
function removeFromCartUnified(index) {
  if (index >= 0 && index < cart.length) {
    cart.splice(index, 1);
    renderUnifiedCartItems();
    updateCheckoutTotals();
    updateSummary();
    renderCart();

    // Update header
    const itemsCount = cart.length;
    const total = cart.reduce((sum, item) => sum + (Number(item.price) || 0), 0);
    document.getElementById('checkoutItemsCount').textContent = `${itemsCount} عنصر`;
    document.getElementById('cartItemsCount').textContent = itemsCount;
    document.getElementById('unifiedHeaderTotal').textContent = fmt(total) + ' ج.م';

    if (cart.length === 0) {
      closeCheckoutModal();
      showToast('تم إفراغ السلة', 'info');
    }
  }
}

// Close Checkout Modal
function closeCheckoutModal() {
  document.getElementById('checkoutModal')?.classList.remove('show');
  // ✅ FIX: Reset payment method & state عند الإغلاق لمنع تسريب الحالة للبيع التالي
  checkoutPaymentMethod = 'cash';
  deferredWalletId = null;
}

// Reset Checkout Modal - تنظيف كل البيانات
function resetCheckoutModal() {
  // Reset client selection
  const clientSelect = document.getElementById('checkoutClientSelect');
  if (clientSelect) clientSelect.value = '';
  selectedClientId = null;

  // ⭐ تنظيف حالة نقاط الولاء — منع تسريب الاستبدال للفاتورة اللي بعدها
  resetLoyaltyRedeemUI();

  // Reset client inputs
  const checkoutName = document.getElementById('checkoutName');
  const checkoutPhone = document.getElementById('checkoutPhone');
  if (checkoutName) checkoutName.value = '';
  if (checkoutPhone) checkoutPhone.value = '';

  // Reset client search
  const clientSearchInput = document.getElementById('clientSearchInput');
  if (clientSearchInput) clientSearchInput.value = '';

  // Hide save new client option
  const saveNewClientOption = document.getElementById('saveNewClientOption');
  if (saveNewClientOption) saveNewClientOption.style.display = 'none';
  const saveNewClientCheckbox = document.getElementById('saveNewClientCheckbox');
  if (saveNewClientCheckbox) {
    saveNewClientCheckbox.checked = false;
    // Re-evaluate confirm button when checkbox changes
    saveNewClientCheckbox.onchange = () => updateCheckoutTotals();
  }
  // Re-evaluate when customer name changes (for new client + deferred)
  const checkoutNameInput = document.getElementById('checkoutName');
  if (checkoutNameInput) {
    checkoutNameInput.addEventListener('input', () => updateCheckoutTotals());
  }

  // Hide client balance
  const clientBalance = document.getElementById('checkoutClientBalance');
  if (clientBalance) clientBalance.style.display = 'none';

  // Reset payment method to cash
  checkoutPaymentMethod = 'cash';
  deferredWalletId = null;
  document.querySelectorAll('.payment-method-btn').forEach(btn => {
    btn.classList.remove('active');
    if (btn.dataset.method === 'cash') btn.classList.add('active');
  });

  // ✅ FIX: تحديث الـ wallet dropdown لـ cash عند الـ reset
  updateWalletSelect('cash', 'checkoutWalletSelect');
  const walletSelectGroup = document.getElementById('walletSelectGroup');
  if (walletSelectGroup) walletSelectGroup.style.display = 'block';

  // Hide split payment section
  const splitSection = document.getElementById('splitPaymentSection');
  if (splitSection) splitSection.style.display = 'none';

  // Reset split payment inputs
  const splitCash = document.getElementById('splitCash');
  const splitCard = document.getElementById('splitCard');
  const splitTransfer = document.getElementById('splitTransfer');
  if (splitCash) splitCash.value = '';
  if (splitCard) splitCard.value = '';
  if (splitTransfer) splitTransfer.value = '';

  // Reset cash received
  const cashReceived = document.getElementById('checkoutCashReceived');
  if (cashReceived) cashReceived.value = '';

  // Hide change section
  const changeSection = document.getElementById('checkoutChangeSection');
  if (changeSection) changeSection.style.display = 'none';

  // Reset deferred payment section (NEW)
  const deferredSection = document.getElementById('deferredPaymentSection');
  if (deferredSection) deferredSection.style.display = 'none';
  const paidNow = document.getElementById('checkoutPaidNow');
  if (paidNow) paidNow.value = '';
  const deferredRemaining = document.getElementById('deferredRemainingDisplay');
  if (deferredRemaining) deferredRemaining.textContent = '0.00 ج.م';
  const clientRequired = document.getElementById('checkoutClientRequired');
  if (clientRequired) clientRequired.style.display = 'none';

  // ✅ v1.2.7: Reset deferred wallet selection
  deferredWalletId = null;
  const deferredPaymentMethodSection = document.getElementById('deferredPaymentMethodSection');
  if (deferredPaymentMethodSection) deferredPaymentMethodSection.style.display = 'none';
  const deferredWalletSelect = document.getElementById('deferredWalletSelect');
  if (deferredWalletSelect) deferredWalletSelect.value = '';

  // Re-show cash received input (in case it was hidden for deferred)
  const cashReceivedInput = document.getElementById('checkoutCashReceived');
  if (cashReceivedInput) cashReceivedInput.style.display = 'block';

  // Reset discount
  const discPct = document.getElementById('checkoutDiscPct');
  const discVal = document.getElementById('checkoutDiscVal');
  if (discPct) discPct.value = '';
  if (discVal) discVal.value = '';

  // Reset extra fees
  const extraFeesAmountEl = document.getElementById('checkoutExtraFeesAmount');
  const extraFeesLabelEl = document.getElementById('checkoutExtraFeesLabel');
  if (extraFeesAmountEl) extraFeesAmountEl.value = '';
  if (extraFeesLabelEl) extraFeesLabelEl.value = '';

  // Reset installment
  const installmentSection = document.getElementById('installmentSection');
  if (installmentSection) installmentSection.style.display = 'none';
  const installmentDown = document.getElementById('installmentDownPayment');
  if (installmentDown) installmentDown.value = '';
  const installmentCount = document.getElementById('installmentCount');
  if (installmentCount) installmentCount.value = '3';
  const installmentFreq = document.getElementById('installmentFrequency');
  if (installmentFreq) installmentFreq.value = 'monthly';
  const installmentStart = document.getElementById('installmentStartDate');
  if (installmentStart) installmentStart.value = '';

  // Reset trade-in
  const tradeinCheckbox = document.getElementById('tradeinToggleCheckbox');
  if (tradeinCheckbox) tradeinCheckbox.checked = false;
  const tradeinContent = document.getElementById('tradeinContent');
  if (tradeinContent) tradeinContent.style.display = 'none';
  const tradeinValue = document.getElementById('tradeinDeviceValue');
  if (tradeinValue) tradeinValue.value = '';
  const tradeinType = document.getElementById('tradeinDeviceType');
  if (tradeinType) tradeinType.value = '';
  const tradeinModel = document.getElementById('tradeinDeviceModel');
  if (tradeinModel) tradeinModel.value = '';
  const tradeinImei = document.getElementById('tradeinDeviceImei');
  if (tradeinImei) tradeinImei.value = '';
  const tradeinNotes = document.getElementById('tradeinDeviceNotes');
  if (tradeinNotes) tradeinNotes.value = '';

  Logger.log('[CHECKOUT] Modal reset complete');
}

// Populate checkout clients dropdown with search
function populateCheckoutClients() {
  const select = document.getElementById('checkoutClientSelect');
  const searchInput = document.getElementById('clientSearchInput');
  if (!select) return;

  // Build full clients list
  function buildClientOptions(filter = '') {
    select.innerHTML = '<option value="">-- عميل نقدي / جديد --</option>';

    if (clientsList && clientsList.length > 0) {
      const filterLower = filter.toLowerCase();
      const filtered = filter
        ? clientsList.filter(c =>
            (c.name || '').toLowerCase().includes(filterLower) ||
            (c.phone || '').includes(filter)
          )
        : clientsList;

      // ✅ FIX (#6): اسقف عدد الـ options المبنية (أداء القوائم الكبيرة) — الكاشير بيكتب للتصفية
      const MAX_OPTIONS = 50;
      let toShow = filtered.slice(0, MAX_OPTIONS);
      // اضمن إن العميل المختار ظاهر حتى لو خارج أول 50
      if (selectedClientId && !toShow.some(c => c.id === selectedClientId)) {
        const sel = clientsList.find(c => c.id === selectedClientId);
        if (sel) toShow = [sel, ...toShow];
      }

      toShow.forEach(client => {
        const opt = document.createElement('option');
        opt.value = client.id;
        const balance = Number(client.balance || 0);
        const balanceText = balance > 0 ? ` [رصيد: ${fmt(balance)}]` : '';
        opt.textContent = `${client.name} ${client.phone ? '(' + client.phone + ')' : ''}${balanceText}`;
        select.appendChild(opt);
      });

      // Show count / hint
      if (filtered.length > toShow.length) {
        const moreOpt = document.createElement('option');
        moreOpt.disabled = true;
        moreOpt.textContent = `--- ${filtered.length} نتيجة — اكتب للتصفية (يظهر أول ${MAX_OPTIONS}) ---`;
        select.appendChild(moreOpt);
      } else if (filter && filtered.length !== clientsList.length) {
        const countOpt = document.createElement('option');
        countOpt.disabled = true;
        countOpt.textContent = `--- عُثر على ${filtered.length} من ${clientsList.length} ---`;
        select.insertBefore(countOpt, select.firstChild.nextSibling);
      }
    }
  }

  buildClientOptions();

  // ═══ أوتوكومبليت العميل (بدل القائمة المفتوحة) ═══
  // السيليكت المخفي فاضل مصدر الحقيقة: الاختيار هنا بيكتب فيه وبيطلق onchange
  const suggBox = document.getElementById('checkoutClientSuggestions');
  let ccSugg = [];
  let ccIdx = -1;

  const ccClientLabel = (c) => `${c.name || 'بدون اسم'}${c.phone ? ' (' + c.phone + ')' : ''}`;

  const ccHide = () => {
    if (suggBox) suggBox.style.display = 'none';
    ccIdx = -1;
  };

  const ccApply = (client) => {
    // السيليكت المخفي بيتبني بأول 50 عميل بس — نضمن وجود option للعميل المختار
    if (client && !select.querySelector(`option[value="${client.id}"]`)) {
      const opt = document.createElement('option');
      opt.value = client.id;
      opt.textContent = ccClientLabel(client);
      select.appendChild(opt);
    }
    select.value = client ? String(client.id) : '';
    select.onchange.call(select);
    if (searchInput) searchInput.value = client ? ccClientLabel(client) : '';
    ccHide();
  };

  const ccHighlight = () => {
    if (!suggBox) return;
    suggBox.querySelectorAll('.client-suggestion-item[data-index]').forEach(el => {
      const active = Number(el.dataset.index) === ccIdx;
      el.classList.toggle('active', active);
      if (active) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const ccRender = () => {
    if (!suggBox) return;
    suggBox.innerHTML = '';
    // أول صف ثابت: رجوع لعميل نقدي
    const cashRow = document.createElement('div');
    cashRow.className = 'client-suggestion-item';
    const cashLbl = document.createElement('span');
    cashLbl.className = 'client-name';
    cashLbl.textContent = '💵 عميل نقدي (بدون تسجيل)';
    cashRow.appendChild(cashLbl);
    cashRow.addEventListener('click', () => ccApply(null));
    suggBox.appendChild(cashRow);

    ccSugg.forEach((c, i) => {
      const item = document.createElement('div');
      item.className = 'client-suggestion-item';
      item.dataset.index = i;
      const nm = document.createElement('span');
      nm.className = 'client-name';
      nm.textContent = c.name || 'بدون اسم';
      const ph = document.createElement('span');
      ph.className = 'client-phone';
      ph.textContent = c.phone || '';
      const bal = document.createElement('span');
      bal.className = 'client-balance';
      const b = Number(c.balance || 0);
      if (b > 0) {
        bal.textContent = `عليه ${fmt(b)}`;
        bal.style.color = 'var(--danger)';
      }
      item.append(nm, ph, bal);
      item.addEventListener('click', () => ccApply(c));
      suggBox.appendChild(item);
    });
    suggBox.style.display = 'block';
    // 📍 نفس القصّ اللي في قايمة المورد — الحاوية `overflow-y: auto`
    posPinDropdown(suggBox, document.getElementById('clientSearchInput'));
  };

  if (searchInput) {
    searchInput.oninput = debounce(() => {
      // أي تعديل يدوي بعد الاختيار = إلغاء الربط (نفس سلوك مودال الشراء)
      if (select.value) {
        select.value = '';
        select.onchange.call(select);
      }
      const q = searchInput.value.trim().toLowerCase();
      if (!q) {
        ccHide();
        return;
      }
      // 🔤 نفس تطبيع الموردين — الفلترة دي في المتصفح، فمابتستفيدش من
      //    تطبيع السيرفر وكان لازم تتصلّح هنا كمان.
      const qn = posArNorm(q);
      ccSugg = (clientsList || []).filter(c =>
        posArNorm(c.name || '').includes(qn) ||
        String(c.phone || '').includes(q)
      ).slice(0, 8);
      ccIdx = -1;
      if (ccSugg.length > 0) ccRender();
      else ccHide();
    }, 200);

    // أسهم + Enter + Escape — والفوكس التالي بعد الاختيار على طريقة الدفع (زر التأكيد أقرب)
    searchInput.onkeydown = (e) => {
      const open = suggBox && suggBox.style.display !== 'none' && ccSugg.length > 0;
      if (e.key === 'ArrowDown' && open) {
        e.preventDefault();
        ccIdx = Math.min(ccIdx + 1, ccSugg.length - 1);
        ccHighlight();
      } else if (e.key === 'ArrowUp' && open) {
        e.preventDefault();
        ccIdx = Math.max(ccIdx - 1, 0);
        ccHighlight();
      } else if (e.key === 'Enter' && open) {
        e.preventDefault();
        // Enter بيختار المظلل، ولو مفيش تظليل وفيه نتيجة واحدة بياخدها
        if (ccIdx >= 0) ccApply(ccSugg[ccIdx]);
        else if (ccSugg.length === 1) ccApply(ccSugg[0]);
      } else if (e.key === 'Escape' && open) {
        e.stopPropagation();
        ccHide();
      }
    };

    // إغلاق بالكليك برة (يتسجل مرة واحدة على مستوى الصفحة)
    if (!window._ccOutsideBound) {
      window._ccOutsideBound = true;
      document.addEventListener('click', (e) => {
        if (!e.target.closest('#clientSearchInput') && !e.target.closest('#checkoutClientSuggestions')) {
          const box = document.getElementById('checkoutClientSuggestions');
          if (box) box.style.display = 'none';
        }
      });
    }

    // قيمة الخانة عند فتح المودال: اسم العميل المختار أو فاضية (= عميل نقدي)
    if (selectedClientId) {
      const sel = (clientsList || []).find(c => c.id === selectedClientId);
      searchInput.value = sel ? ccClientLabel(sel) : '';
    } else {
      searchInput.value = '';
    }
  }

  // If client was selected in cart modal, select it here
  if (selectedClientId) {
    select.value = selectedClientId;
    // ⭐ الـonchange مبيضربش لما بنحدد القيمة برمجياً — نحمّل النقاط يدوي
    loadLoyaltyForClient(selectedClientId);
  } else {
    resetLoyaltyRedeemUI();
  }

  // Listen for changes
  select.onchange = function() {
    const clientId = this.value;
    selectedClientId = clientId ? Number(clientId) : null;

    const client = clientsList.find(c => c.id === selectedClientId);
    const saveNewClientOption = document.getElementById('saveNewClientOption');
    const saveNewClientCheckbox = document.getElementById('saveNewClientCheckbox');

    if (client) {
      document.getElementById('checkoutName').value = client.name || '';
      document.getElementById('checkoutPhone').value = client.phone || '';

      // Show balance
      const balance = Number(client.balance || 0);
      const balanceSection = document.getElementById('checkoutClientBalance');
      if (balance > 0) {
        balanceSection.style.display = 'block';
        document.getElementById('checkoutClientBalanceValue').textContent = fmt(balance) + ' ج.م';
      } else {
        balanceSection.style.display = 'none';
      }

      // Hide save new client option for existing clients
      if (saveNewClientOption) saveNewClientOption.style.display = 'none';
      if (saveNewClientCheckbox) saveNewClientCheckbox.checked = false;

      // ✅ جلب معلومات إضافية عن العميل (الحد الائتماني، آخر زيارة، تحذيرات)
      loadClientQuickInfo(client.id);
      // ⭐ رصيد نقاط الولاء + بلوك الاستبدال
      loadLoyaltyForClient(client.id);
    } else {
      document.getElementById('checkoutName').value = '';
      document.getElementById('checkoutPhone').value = '';
      document.getElementById('checkoutClientBalance').style.display = 'none';
      resetLoyaltyRedeemUI();

      // Hide save new client option initially (will show when name/phone entered)
      if (saveNewClientOption) saveNewClientOption.style.display = 'none';
      if (saveNewClientCheckbox) saveNewClientCheckbox.checked = false;
    }

    updateCheckoutRemaining();
  };

  // Show save new client option when typing name or phone
  const nameInput = document.getElementById('checkoutName');
  const phoneInput = document.getElementById('checkoutPhone');
  const saveNewClientOption = document.getElementById('saveNewClientOption');

  function checkShowSaveClientOption() {
    const name = nameInput?.value?.trim() || '';
    const phone = phoneInput?.value?.trim() || '';
    const isNewClient = !select.value; // No existing client selected

    if (isNewClient && (name.length >= 2 || phone.length >= 6)) {
      if (saveNewClientOption) saveNewClientOption.style.display = 'block';
    } else {
      if (saveNewClientOption) saveNewClientOption.style.display = 'none';
    }
  }

  if (nameInput) nameInput.addEventListener('input', checkShowSaveClientOption);
  if (phoneInput) phoneInput.addEventListener('input', checkShowSaveClientOption);
}

// ═══════════════════════════════════════════════════════════════
// 👤 CLIENT QUICK INFO - عرض معلومات سريعة عن العميل
// ═══════════════════════════════════════════════════════════════

async function loadClientQuickInfo(clientId) {
  if (!clientId) {
    hideClientQuickInfo();
    return;
  }

  try {
    const res = await fetch(`elos-db://client-recent?id=${clientId}&limit=5`);
    if (!res.ok) return;

    const data = await res.json();
    showClientQuickInfo(data);
  } catch (e) {
    Logger.error('[POS] Failed to load client quick info:', e);
  }
}

function showClientQuickInfo(data) {
  const { client, transactions, creditWarning } = data;

  // إنشاء أو تحديث عنصر المعلومات السريعة
  let infoEl = document.getElementById('clientQuickInfo');
  if (!infoEl) {
    infoEl = document.createElement('div');
    infoEl.id = 'clientQuickInfo';
    infoEl.className = 'client-quick-info';
    // إضافة بعد قسم الرصيد
    const balanceSection = document.getElementById('checkoutClientBalance');
    if (balanceSection) {
      balanceSection.parentNode.insertBefore(infoEl, balanceSection.nextSibling);
    }
  }

  // بناء المحتوى
  let html = '';

  // تحذير الحد الائتماني
  if (creditWarning) {
    const warningClass = creditWarning.level === 'exceeded' ? 'credit-exceeded' : 'credit-warning';
    html += `
      <div class="client-credit-alert ${warningClass}">
        <span class="alert-icon">${creditWarning.level === 'exceeded' ? '🚫' : '⚠️'}</span>
        <span class="alert-text">${creditWarning.message}</span>
        <span class="alert-detail">(الحد: ${fmt(creditWarning.limit)} ج.م)</span>
      </div>
    `;
  }

  // معلومات إضافية
  const categoryLabels = { regular: '👤 عادي', vip: '⭐ VIP', new: '🆕 جديد' };
  const categoryLabel = categoryLabels[client.category] || categoryLabels.regular;

  html += `
    <div class="client-meta">
      <span class="client-category">${categoryLabel}</span>
      ${client.visit_count ? `<span class="client-visits">📊 ${client.visit_count} زيارة</span>` : ''}
      ${client.last_visit ? `<span class="client-last-visit">🕐 آخر زيارة: ${formatDate(client.last_visit)}</span>` : ''}
    </div>
  `;

  // آخر المعاملات
  if (transactions && transactions.length > 0) {
    html += `
      <div class="client-recent-transactions">
        <div class="recent-header">📜 آخر المعاملات</div>
        <div class="recent-list">
    `;

    transactions.slice(0, 3).forEach(t => {
      const icon = t.type === 'sale' ? '🛒' : '💰';
      const statusClass = t.status === 'completed' ? '' : 'status-' + t.status;
      const date = formatDate(t.created_at);
      html += `
        <div class="recent-item ${statusClass}">
          <span class="item-icon">${icon}</span>
          <span class="item-desc">${t.description || (t.type === 'payment' ? 'دفعة' : 'معاملة')}</span>
          <span class="item-amount">${fmt(t.amount)} ج.م</span>
          <span class="item-date">${date}</span>
        </div>
      `;
    });

    html += `
        </div>
      </div>
    `;
  }

  infoEl.innerHTML = html;
  infoEl.style.display = 'block';

  // إضافة الأنماط إذا لم تكن موجودة
  addClientQuickInfoStyles();
}

function hideClientQuickInfo() {
  const infoEl = document.getElementById('clientQuickInfo');
  if (infoEl) {
    infoEl.style.display = 'none';
  }
}

function formatDate(dateStr) {
  if (!dateStr) return '';

  // SQLite يخزن التاريخ بصيغة 'YYYY-MM-DD HH:MM:SS' بدون timezone
  // نحتاج نتعامل معه كتوقيت محلي وليس UTC
  let date;
  if (typeof dateStr === 'string' && !dateStr.includes('T') && !dateStr.includes('Z')) {
    const [datePart, timePart] = dateStr.split(' ');
    if (timePart) {
      date = new Date(`${datePart}T${timePart}`);
    } else {
      date = new Date(datePart + 'T00:00:00');
    }
  } else {
    date = new Date(dateStr);
  }

  const now = new Date();
  const diffDays = Math.floor((now - date) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) return 'اليوم'; // في حالة فرق التوقيت
  if (diffDays === 0) return 'اليوم';
  if (diffDays === 1) return 'أمس';
  if (diffDays < 7) return `منذ ${diffDays} أيام`;
  if (diffDays < 30) return `منذ ${Math.floor(diffDays / 7)} أسابيع`;

  return date.toLocaleDateString('ar-EG-u-nu-latn', { month: 'short', day: 'numeric' });
}

function addClientQuickInfoStyles() {
  if (document.getElementById('clientQuickInfoStyles')) return;

  const style = document.createElement('style');
  style.id = 'clientQuickInfoStyles';
  style.textContent = `
    .client-quick-info {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      margin-top: 10px;
      font-size: 12px;
    }

    .client-credit-alert {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: 6px;
      margin-bottom: 10px;
      font-weight: 600;
    }

    .client-credit-alert.credit-warning {
      background: rgba(255, 193, 7, 0.15);
      border: 1px solid rgba(255, 193, 7, 0.3);
      color: #ffc107;
    }

    .client-credit-alert.credit-exceeded {
      background: rgba(220, 53, 69, 0.15);
      border: 1px solid rgba(220, 53, 69, 0.3);
      color: #dc3545;
    }

    .alert-detail {
      font-weight: 400;
      opacity: 0.8;
      font-size: 11px;
    }

    .client-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-bottom: 10px;
      color: var(--muted);
    }

    .client-meta span {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    .client-category {
      background: var(--brand-soft);
      color: var(--brand);
      padding: 2px 8px;
      border-radius: 4px;
      font-weight: 600;
    }

    .client-recent-transactions {
      border-top: 1px solid var(--border);
      padding-top: 10px;
    }

    .recent-header {
      font-weight: 600;
      margin-bottom: 8px;
      color: var(--ink);
    }

    .recent-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .recent-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      background: var(--bg-hover);
      border-radius: 4px;
    }

    .recent-item.status-returned {
      opacity: 0.6;
      text-decoration: line-through;
    }

    .recent-item.status-cancelled {
      opacity: 0.5;
      text-decoration: line-through;
    }

    .item-icon {
      flex-shrink: 0;
    }

    .item-desc {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .item-amount {
      font-weight: 600;
      color: var(--ink);
    }

    .item-date {
      color: var(--muted);
      font-size: 11px;
    }
  `;
  document.head.appendChild(style);
}

// Sync data from cart modal
function syncCheckoutFromCart() {
  // Sync customer info
  const cNameVal = document.getElementById('cName')?.value || '';
  const cPhoneVal = document.getElementById('cPhone')?.value || '';
  
  document.getElementById('checkoutName').value = cNameVal;
  document.getElementById('checkoutPhone').value = cPhoneVal;
  
  // Sync discount
  const discPctVal = document.getElementById('discPct')?.value || '';
  const discValVal = document.getElementById('discVal')?.value || '';
  
  document.getElementById('checkoutDiscPct').value = discPctVal;
  document.getElementById('checkoutDiscVal').value = discValVal;
  
  // Sync paid now
  const paidNowVal = document.getElementById('paidNowAmount')?.value || '';
  document.getElementById('checkoutPaidNow').value = paidNowVal;
}

// Update Invoice Preview - Premium Design
function updateInvoicePreview() {
  const itemsEl = document.getElementById('invoiceItems');
  if (!itemsEl) return;

  // Generate unique invoice number
  const invoiceNum = document.getElementById('invoiceNumber');
  if (invoiceNum) {
    const timestamp = Date.now().toString().slice(-6);
    invoiceNum.textContent = `#INV-${timestamp}`;
  }

  // Update date/time
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric' });
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  const dateTimeEl = document.getElementById('invoiceDateTime');
  if (dateTimeEl) dateTimeEl.textContent = `${dateStr} - ${timeStr}`;

  const invoiceDateEl = document.getElementById('invoiceDate');
  if (invoiceDateEl) invoiceDateEl.textContent = dateStr;

  // Render invoice items with premium design
  itemsEl.innerHTML = cart.map(item => {
    const label = item.label || item.model || 'منتج';
    const price = item.price - (item.discount || 0);
    const qty = item.qty || 1;
    const isAccessory = item.type === 'accessory';

    // Build details string
    const details = [];
    if (item.storage) details.push(item.storage);
    if (item.color) details.push(item.color);
    if (item.condition && !isAccessory) {
      const condLabels = { 'new': 'جديد', 'like_new': 'ممتاز', 'used': 'مستعمل', 'faulty': 'معطل' };
      details.push(condLabels[item.condition] || '');
    }
    if (isAccessory && item.category) details.push(item.category);

    return `
      <div class="invoice-item">
        <div class="invoice-item-info">
          <span class="invoice-item-name">${isAccessory ? '🎧' : '📱'} ${label}</span>
          ${details.length > 0 ? `
            <div class="invoice-item-details">
              ${details.map(d => `<span class="invoice-item-detail-tag">${d}</span>`).join('')}
            </div>
          ` : ''}
        </div>
        <span class="invoice-item-qty">${qty}</span>
        <span class="invoice-item-price">${fmt(price)} ج.م</span>
      </div>
    `;
  }).join('');

  // Update customer info if selected
  const customerInfoEl = document.getElementById('invoiceCustomerInfo');
  const clientSelect = document.getElementById('checkoutClientSelect');
  const nameInput = document.getElementById('checkoutName');
  const phoneInput = document.getElementById('checkoutPhone');

  if (customerInfoEl) {
    const hasClientInfo = (clientSelect && clientSelect.value) || (nameInput && nameInput.value) || (phoneInput && phoneInput.value);

    if (hasClientInfo) {
      customerInfoEl.style.display = 'flex';
      const clientName = clientSelect?.options[clientSelect.selectedIndex]?.text || nameInput?.value || 'عميل نقدي';
      const clientPhone = phoneInput?.value || '-';

      document.getElementById('invoiceCustomerName').textContent = clientName;
      document.getElementById('invoiceCustomerPhone').textContent = clientPhone;
    } else {
      customerInfoEl.style.display = 'none';
    }
  }

  // Update item count
  const deviceCount = cart.filter(c => c.type !== 'accessory').length;
  const accessoryCount = cart.filter(c => c.type === 'accessory').reduce((sum, c) => sum + c.qty, 0);
  const totalItems = deviceCount + accessoryCount;

  const itemsCountEl = document.getElementById('checkoutItemsCount');
  if (itemsCountEl) itemsCountEl.textContent = `${totalItems} عنصر في السلة`;

  const deviceCountEl = document.getElementById('checkoutDeviceCount');
  if (deviceCountEl) deviceCountEl.textContent = deviceCount;

  const accCountEl = document.getElementById('checkoutAccessoryCount');
  if (accCountEl) accCountEl.textContent = accessoryCount;

  // Update payment method display
  updateInvoicePaymentMethod();
}

// Update Invoice Payment Method
function updateInvoicePaymentMethod() {
  const methodEl = document.getElementById('invoicePaymentMethod');
  if (!methodEl) return;

  const methods = {
    'cash': { icon: '💵', name: 'كاش سائل' },
    'mobile_wallet': { icon: '📱', name: 'محفظة إلكترونية' },
    'bank': { icon: '🏦', name: 'حساب بنكي' },
    'split': { icon: '➗', name: 'دفع مقسم' }
  };

  const method = methods[checkoutPaymentMethod] || methods.cash;
  methodEl.parentElement.innerHTML = `<span>${method.icon}</span><span>${method.name}</span>`;
}

// Update Checkout Totals
function updateCheckoutTotals() {
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);

  // Global discount
  let pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  const afterItemDiscounts = subtotal - itemDiscounts;

  // Security: Enforce maximum discount percentage
  if (pct > MAX_DISCOUNT_PERCENT) {
    pct = MAX_DISCOUNT_PERCENT;
    document.getElementById('checkoutDiscPct').value = MAX_DISCOUNT_PERCENT;
    showToast(`الحد الأقصى للخصم هو ${MAX_DISCOUNT_PERCENT}%`, 'warning');
  }

  let globalDiscount = 0;
  if (pct > 0) globalDiscount = afterItemDiscounts * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()

  // ⭐ خصم نقاط الولاء — منفصل عن الخصم اليدوي في العرض، ومضاف للإجمالي
  const loyaltyPointsUsed = getLoyaltyRedeemPoints();
  const loyaltyDiscount = loyaltyPointsUsed > 0 ? loyaltyPointsUsed * loyaltyState.pointValue : 0;

  const totalDiscount = itemDiscounts + globalDiscount + loyaltyDiscount;

  // Trade-in value (قيمة الاستبدال)
  const tradeinCheckbox = document.getElementById('tradeinToggleCheckbox');
  const tradeinValue = tradeinCheckbox?.checked ? Number(document.getElementById('tradeinDeviceValue')?.value || 0) : 0;

  // Extra fees (رسوم إضافية - شحن/توصيل)
  const extraFeesAmount = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);
  const extraFeesLabel = document.getElementById('checkoutExtraFeesLabel')?.value?.trim() || 'رسوم إضافية';

  // 🧾 الضريبة على الصافي بعد كل الخصومات (الاستبدال والرسوم برّه الوعاء)
  const vatAmount = posVatOn(subtotal - totalDiscount);
  // الإجمالي بعد الخصم والاستبدال + الرسوم الإضافية + الضريبة
  const netAmount = subtotal - totalDiscount - tradeinValue + extraFeesAmount + vatAmount;
  // لو العميل له فلوس (قيمة الاستبدال أعلى)، الإجمالي = 0
  const total = netAmount < 0 ? 0 : Math.max(MIN_SALE_PRICE, netAmount);

  // 💰 ربح الفاتورة — نفس تعريف `calculateCartTotals()` بالظبط + خصم النقاط.
  //
  // ⚠️ كان قبل كده: `calculateProfit(cart) - globalDiscount - loyaltyDiscount - extraFeesAmount`
  //    وفيه غلطتين اتقاستا على التطبيق الشغال (سلة 8,800 · تكلفة 7,500 · خصم صنف 800):
  //
  //    ١) `calculateProfit()` بترجّع Σ(price − cost) و**بتتجاهل خصم الصنف خالص**،
  //       والمعادلة بعدها كانت بتخصم خصم الفاتورة والنقاط بس. النتيجة إن الشريط
  //       الجانبي كان بيقول 500 وشاشة الدفع بتقول 1,300 لنفس السلة في نفس اللحظة —
  //       فرق = خصم الصنف كامل. والرقم ده هو اللي البائع بياخد قرار البيعة عليه.
  //
  //    ٢) الرسوم الإضافية كانت **بتتخصم** من الربح. الرسوم بتتحصّل من العميل
  //       (داخلة في `netAmount` بعلامة موجب) وبتتدفع للمندوب، يعني بتتشال من
  //       الطرفين → أثرها على الربح **صفر**. خصمها كان بيحوّلها لخسارة.
  //       التعليق القديم كان بيقول «تتحسب كتكلفة مش ربح» — وده اللي الحياد بيحققه.
  //
  //    الاستبدال (`tradeinValue`) بيفضل برّه المعادلة: الجهاز بيدخل المخزون بقيمته
  //    فمش خسارة — نفس سلوك ما قبل التعديل.
  const totalCost = sum(cart, 'cost');
  const profit = subtotal - itemDiscounts - globalDiscount - loyaltyDiscount - totalCost;
  // 🧾 صف الضريبة في ملخص المودال
  const invoiceVatRow = document.getElementById('invoiceVatRow');
  if (invoiceVatRow) {
    invoiceVatRow.style.display = vatAmount > 0 ? 'flex' : 'none';
    const vl = document.getElementById('invoiceVatLabel');
    const va = document.getElementById('invoiceVatAmount');
    if (vl) vl.textContent = `🧾 ضريبة القيمة المضافة (${posVatConfig().rate}%)`;
    if (va) va.textContent = '+' + fmt(vatAmount) + ' ج.م';
  }

  // Update unified footer summary
  const invoiceSubtotal = document.getElementById('invoiceSubtotal');
  if (invoiceSubtotal) invoiceSubtotal.textContent = fmt(subtotal) + ' ج.م';

  // الخصم اليدوي (من غير النقاط — ليها سطرها الخاص تحت)
  const manualDiscount = itemDiscounts + globalDiscount;
  const discountRow = document.getElementById('invoiceDiscountRow');
  const invoiceDiscount = document.getElementById('invoiceDiscount');
  if (manualDiscount > 0) {
    if (discountRow) discountRow.style.display = 'flex';
    if (invoiceDiscount) invoiceDiscount.textContent = '-' + fmt(manualDiscount) + ' ج.م';
  } else {
    if (discountRow) discountRow.style.display = 'none';
  }

  // ⭐ سطر خصم النقاط في الملخص
  const loyaltyRow = document.getElementById('invoiceLoyaltyRow');
  if (loyaltyDiscount > 0) {
    if (loyaltyRow) loyaltyRow.style.display = 'flex';
    const ptsEl = document.getElementById('invoiceLoyaltyPoints');
    const valEl = document.getElementById('invoiceLoyaltyValue');
    if (ptsEl) ptsEl.textContent = loyaltyPointsUsed;
    if (valEl) valEl.textContent = '-' + fmt(loyaltyDiscount) + ' ج.م';
  } else {
    if (loyaltyRow) loyaltyRow.style.display = 'none';
  }

  // Extra fees row (صف الرسوم الإضافية)
  const extraFeesRow = document.getElementById('invoiceExtraFeesRow');
  const invoiceExtraFeesLabel = document.getElementById('invoiceExtraFeesLabel');
  const invoiceExtraFeesAmountEl = document.getElementById('invoiceExtraFeesAmount');
  if (extraFeesAmount > 0) {
    if (extraFeesRow) extraFeesRow.style.display = 'flex';
    if (invoiceExtraFeesLabel) invoiceExtraFeesLabel.textContent = `🚚 ${extraFeesLabel}`;
    if (invoiceExtraFeesAmountEl) invoiceExtraFeesAmountEl.textContent = '+' + fmt(extraFeesAmount) + ' ج.م';
  } else {
    if (extraFeesRow) extraFeesRow.style.display = 'none';
  }

  // Trade-in row (صف الاستبدال)
  const tradeinRow = document.getElementById('invoiceTradeinRow');
  const invoiceTradeinValue = document.getElementById('invoiceTradeinValue');
  if (tradeinValue > 0) {
    if (tradeinRow) tradeinRow.style.display = 'flex';
    if (invoiceTradeinValue) invoiceTradeinValue.textContent = '-' + fmt(tradeinValue) + ' ج.م';
  } else {
    if (tradeinRow) tradeinRow.style.display = 'none';
  }

  // 🔄 حساب المبلغ المستحق للعميل (لو قيمة الاستبدال أعلى)
  // netAmount تم حسابه أعلاه
  const customerDueAmount = netAmount < 0 ? Math.abs(netAmount) : 0;

  // عرض/إخفاء صف المبلغ المستحق للعميل
  let customerDueRow = document.getElementById('customerDueRow');
  if (customerDueAmount > 0) {
    // إنشاء الصف لو مش موجود
    if (!customerDueRow) {
      const tradeinRowEl = document.getElementById('invoiceTradeinRow');
      if (tradeinRowEl) {
        customerDueRow = document.createElement('div');
        customerDueRow.id = 'customerDueRow';
        customerDueRow.className = 'summary-row';
        customerDueRow.style.cssText = 'display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-top: 1px solid rgba(245,158,11,0.3); margin-top: 8px;';
        customerDueRow.innerHTML = `
          <span style="font-weight: 600; color: #f59e0b;">💰 مستحق للعميل:</span>
          <span id="customerDueAmount" style="font-weight: 700; color: #f59e0b; font-size: 16px;"></span>
        `;
        tradeinRowEl.parentNode.insertBefore(customerDueRow, tradeinRowEl.nextSibling);
      }
    }
    if (customerDueRow) {
      customerDueRow.style.display = 'flex';
      const amountEl = document.getElementById('customerDueAmount');
      if (amountEl) amountEl.textContent = fmt(customerDueAmount) + ' ج.م';
    }

    // إظهار اختيار المحفظة للدفع
    showTradeinRefundWalletSelect();
  } else {
    if (customerDueRow) customerDueRow.style.display = 'none';
    hideTradeinRefundWalletSelect();
  }

  // Update grand total
  const checkoutGrandTotal = document.getElementById('checkoutGrandTotal');
  if (checkoutGrandTotal) checkoutGrandTotal.textContent = fmt(total) + ' ج.م';

  // Update header total
  const unifiedHeaderTotal = document.getElementById('unifiedHeaderTotal');
  if (unifiedHeaderTotal) unifiedHeaderTotal.textContent = fmt(total) + ' ج.م';

  // 💵 المبلغ جوة زر التأكيد — الكاشير يشوف اللي هيحصّله وهو بيدوس
  const confirmBtnAmount = document.getElementById('confirmBtnAmount');
  if (confirmBtnAmount) confirmBtnAmount.textContent = total > 0 ? fmt(total) + ' ج.م' : '';

  // المجموع الفرعي يظهر بس لو فيه حاجة غيّرت الرقم (خصم/نقاط/رسوم/استبدال)
  const subtotalRow = document.getElementById('invoiceSubtotalRow');
  if (subtotalRow) {
    const hasModifiers = manualDiscount > 0 || loyaltyDiscount > 0 || extraFeesAmount > 0 || tradeinValue > 0 || vatAmount > 0;
    subtotalRow.style.display = hasModifiers ? 'flex' : 'none';
  }

  // ربح الفاتورة: يخضع لزر التوجل + الدور (مدير/مشرف فقط)
  const profitRow = document.getElementById('invoiceProfitRow');
  if (profitRow) {
    if (posShouldShowProfit()) {
      profitRow.style.display = 'flex';
      const invoiceProfitEl = document.getElementById('invoiceProfit');
      if (invoiceProfitEl) {
        invoiceProfitEl.textContent = fmt(profit) + ' ج.م';
        invoiceProfitEl.style.color = profit >= 0 ? '#10b981' : '#ef4444';
      }
    } else {
      profitRow.style.display = 'none';
    }
  }

  updateCheckoutRemaining();
  updateCashChange();
}

// ═══════════════════════════════════════════════════════════════
// 💰 CASH CHANGE CALCULATOR - حساب الباقي للعميل
// ═══════════════════════════════════════════════════════════════
function updateCashChange() {
  // ✅ حقل "المبلغ المستلم" اتشال من المودال — لو مش موجود نخرج بدون حساب الباقي
  const cashEl = document.getElementById('checkoutCashReceived');
  const changeSection = document.getElementById('checkoutChangeSection');
  if (!cashEl || !changeSection) return;
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  const afterItemDiscounts = subtotal - itemDiscounts;
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = afterItemDiscounts * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()

  // ⭐ خصم نقاط الولاء — عشان «الباقي للعميل» يتحسب على الإجمالي الحقيقي
  const cashLoyaltyPts = getLoyaltyRedeemPoints();
  if (cashLoyaltyPts > 0) globalDiscount += cashLoyaltyPts * loyaltyState.pointValue;

  // Trade-in value
  const tradeinCheckbox = document.getElementById('tradeinToggleCheckbox');
  const tradeinValue = tradeinCheckbox?.checked ? Number(document.getElementById('tradeinDeviceValue')?.value || 0) : 0;

  // Extra fees
  const extraFeesAmount = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);

  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount - tradeinValue + extraFeesAmount + posVatOn(subtotal - itemDiscounts - globalDiscount));

  const cashReceived = Number(cashEl.value || 0);
  const changeValue = document.getElementById('checkoutChangeValue');

  if (cashReceived > 0 && cashReceived >= total) {
    const change = cashReceived - total;
    changeSection.style.display = 'block';
    changeValue.textContent = fmt(change) + ' ج.م';

    // Add animation
    changeValue.style.animation = 'none';
    changeValue.offsetHeight; // Trigger reflow
    changeValue.style.animation = 'pulse 0.5s ease';

    // Play sound for change
    if (change > 0) {
      SoundFX.play('success');
    }
  } else if (cashReceived > 0 && cashReceived < total) {
    // Not enough money
    changeSection.style.display = 'block';
    changeValue.textContent = '❌ ناقص ' + fmt(total - cashReceived) + ' ج.م';
    changeValue.style.color = 'var(--danger)';
  } else {
    changeSection.style.display = 'none';
    changeValue.style.color = 'var(--success)';
  }
}

// Toggle Deferred Payment Section
function toggleDeferredPayment() {
  const content = document.getElementById('deferredPaymentContent');
  const checkbox = document.getElementById('deferredToggleCheckbox');
  const paidNowInput = document.getElementById('checkoutPaidNow');

  // Toggle checkbox state
  if (checkbox) checkbox.checked = !checkbox.checked;
  const isActive = checkbox?.checked || false;

  // Show/hide content
  if (content) {
    content.style.display = isActive ? 'block' : 'none';
  }

  if (isActive) {
    setTimeout(() => paidNowInput?.focus(), 100);
  } else {
    if (paidNowInput) paidNowInput.value = '';
    updateCheckoutRemaining();
  }
}

// Update Remaining Amount
function updateCheckoutRemaining() {
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  const afterItemDiscounts = subtotal - itemDiscounts;
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = afterItemDiscounts * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()
  // ⭐ خصم نقاط الولاء — لازم يدخل هنا كمان وإلا «المتبقي» يظهر أعلى من الحقيقي
  const loyaltyPts = getLoyaltyRedeemPoints();
  if (loyaltyPts > 0) globalDiscount += loyaltyPts * loyaltyState.pointValue;
  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount + posVatOn(subtotal - itemDiscounts - globalDiscount));

  const paidNow = Number(document.getElementById('checkoutPaidNow')?.value || 0);

  // ✅ FIX: إذا كانت طريقة الدفع "آجل"، المتبقي = total - paidNow (حتى لو paidNow = 0)
  const isDeferredMethod = checkoutPaymentMethod === 'deferred';
  const remaining = isDeferredMethod ? total - paidNow : (paidNow > 0 ? total - paidNow : 0);

  const remainingSection = document.getElementById('checkoutRemainingSection');
  const clientRequired = document.getElementById('checkoutClientRequired');
  const deferredDisplay = document.getElementById('deferredRemainingDisplay');

  // Update deferred display - للآجل نعرض المتبقي دائماً
  if (deferredDisplay) {
    const displayRemaining = isDeferredMethod ? Math.max(0, total - paidNow) : (remaining > 0 ? remaining : 0);
    deferredDisplay.textContent = fmt(displayRemaining) + ' ج.م';
    deferredDisplay.style.color = displayRemaining > 0 ? '#dc2626' : 'var(--success)';
    deferredDisplay.style.borderColor = displayRemaining > 0 ? 'rgba(220, 38, 38, 0.3)' : 'rgba(16, 185, 129, 0.3)';
    deferredDisplay.style.background = displayRemaining > 0 ? 'rgba(220, 38, 38, 0.1)' : 'rgba(16, 185, 129, 0.1)';
  }

  // ✅ v1.2.7: إظهار/إخفاء قسم طريقة الدفع للمبلغ المدفوع الآن
  const deferredPaymentMethodSection = document.getElementById('deferredPaymentMethodSection');
  if (deferredPaymentMethodSection && isDeferredMethod) {
    deferredPaymentMethodSection.style.display = paidNow > 0 ? 'block' : 'none';
  }

  // ✅ للبيع الآجل: يجب وجود عميل مسجل
  // Check if "save as new client" is checked with a name
  const saveNewClientCheckbox = document.getElementById('saveNewClientCheckbox');
  const customerNameInput = document.getElementById('checkoutName');
  const willSaveNewClient = saveNewClientCheckbox?.checked && customerNameInput?.value?.trim();

  // 🔴 الطرف المتتبّع = عميل **أو مورد**. الحارس كان بيشوف العميل بس،
  //    فالبيع الآجل للمورد كان الزرار بيفضل مقفول والمستخدم مش عارف ليه:
  //    الشاشة بتقول «لازم عميل» وهو مختار مورد فعلاً.
  const hasTrackedParty = !!selectedClientId || !!selectedSupplierId || !!willSaveNewClient;

  if (isDeferredMethod) {
    if (!hasTrackedParty) {
      if (clientRequired) clientRequired.style.display = 'block';
      const confirmBtn = document.getElementById('confirmCheckoutBtn');
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      if (clientRequired) clientRequired.style.display = 'none';
      const confirmBtn = document.getElementById('confirmCheckoutBtn');
      if (confirmBtn) confirmBtn.disabled = false;
    }
  } else if (remaining > 0) {
    if (remainingSection) remainingSection.style.display = 'block';
    const remainingValue = document.getElementById('checkoutRemainingValue');
    if (remainingValue) remainingValue.textContent = fmt(remaining) + ' ج.م';

    // نفس الحارس للآجل الضمني (فيه باقي من غير ما يختار «آجل» صراحةً)
    if (!hasTrackedParty) {
      if (clientRequired) clientRequired.style.display = 'block';
      const confirmBtn = document.getElementById('confirmCheckoutBtn');
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      if (clientRequired) clientRequired.style.display = 'none';
      const confirmBtn = document.getElementById('confirmCheckoutBtn');
      if (confirmBtn) confirmBtn.disabled = false;
    }
  } else {
    if (remainingSection) remainingSection.style.display = 'none';
    const confirmBtn = document.getElementById('confirmCheckoutBtn');
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔄 TRADE-IN SYSTEM (نظام الاستبدال)
// ═══════════════════════════════════════════════════════════════

// Toggle Trade-in Section
// مزامنة واجهة الاستبدال مع حالة الـ checkbox (من غير قلبها) —
// بتتنادى من onchange بتاع التوجل نفسه ومن toggleTradeIn
// ⌨️ تسلسل الإدخال بـ Enter في قسم الاستبدال — نفس فكرة مودال «شراء جهاز من
// زبون»: السكانر بيبعت Enter تلقائي بعد الكود، فبدل ما الـEnter يضيع أو يعمل
// حاجة مش مقصودة (زي تأكيد البيع)، بينقل للخانة اللي بعدها. الكاشير بيسكان
// الـIMEI ويكمّل من غير ما يلمس الماوس.
let _tradeinFlowWired = false;
function wireTradeInEnterFlow() {
  if (_tradeinFlowWired) return;
  const flow = [
    ['tradeinDeviceType', 'tradeinDeviceModel'],
    ['tradeinDeviceModel', 'tradeinDeviceImei'],
    ['tradeinDeviceImei', 'tradeinDeviceStorage'],
    ['tradeinDeviceStorage', 'tradeinDeviceColor'],
    ['tradeinDeviceColor', 'tradeinDeviceValue'],
    ['tradeinDeviceValue', 'tradeinExpectedPrice']
  ];
  let wired = 0;
  flow.forEach(([fromId, toId]) => {
    const el = document.getElementById(fromId);
    if (!el) return;
    wired++;
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      const next = document.getElementById(toId);
      if (next) { next.focus(); if (next.select) next.select(); }
    });
  });
  if (wired) _tradeinFlowWired = true;
}

// 🧵 الاستبدال مقفول خالص في نشاط الخياطة (قرار 2026-09-29) — الأزرار والكتلة
//    مخفية بـdata-industry-only، والحراسة هنا عشان أي مسار تاني (اختصار/نداء).
function posTradeInEnabled() {
  return !window.ELOS_INDUSTRY || ELOS_INDUSTRY.profile().tradeIn !== false;
}

function syncTradeInUI() {
  const content = document.getElementById('tradeinContent');
  const checkbox = document.getElementById('tradeinToggleCheckbox');
  if (checkbox && checkbox.checked && !posTradeInEnabled()) checkbox.checked = false;
  const isActive = checkbox?.checked || false;

  if (content) {
    content.style.display = isActive ? 'block' : 'none';
  }

  if (isActive) {
    if (window.ElosPurchasePhotos) ElosPurchasePhotos.mount(document.getElementById('tradeinPhotosBox'), 'tradein', { compact: true });
    wireTradeInEnterFlow();
    setTimeout(() => document.getElementById('tradeinDeviceType')?.focus(), 100);
  } else {
    // Clear trade-in fields when disabled
    clearTradeInFields();
  }

  updateCheckoutTotals();
}

// كليك على هيدر الكتلة كلها = قلب الحالة (كليك التوجل نفسه بيتمسك بـ onchange)
function toggleTradeIn() {
  if (!posTradeInEnabled()) return;
  const checkbox = document.getElementById('tradeinToggleCheckbox');
  if (checkbox) checkbox.checked = !checkbox.checked;
  syncTradeInUI();
}

// 🔄 زر «استبدال» في الشريط العلوي: نفس مودال البيع (مفيش منطق متكرر) —
// بس التوجل بيتفعل تلقائيًا والمودال بيتسحب على قسم الاستبدال جاهز للكتابة.
// قسم الاستبدال في آخر المودال والكاشير ماكانش بيوصله من غير سكرول طويل.
async function openTradeInCheckout() {
  if (!posTradeInEnabled()) return;
  if (cart.length === 0) {
    showToast('🔄 ضيف الجهاز اللي هتبيعه للزبون في السلة الأول، وبعدين اضغط استبدال', 'warning', 3500);
    focusSearch();
    return;
  }

  await openCheckoutModal();

  const checkbox = document.getElementById('tradeinToggleCheckbox');
  if (checkbox && !checkbox.checked) {
    checkbox.checked = true;
    syncTradeInUI(); // بيظهر المحتوى وبيركّز على خانة نوع الجهاز
  }

  // السحب بعد ما فوكس openCheckoutModal الافتراضي (100ms) يخلص عشان ميتلغيش
  setTimeout(() => {
    document.querySelector('.unified-tradein-block')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('tradeinDeviceType')?.focus();
  }, 250);
}
window.openTradeInCheckout = openTradeInCheckout;

// Clear Trade-in Fields
function clearTradeInFields() {
  document.getElementById('tradeinDeviceType').value = '';
  document.getElementById('tradeinDeviceModel').value = '';
  document.getElementById('tradeinDeviceImei').value = '';
  document.getElementById('tradeinDeviceStorage').value = '';
  document.getElementById('tradeinDeviceRam').value = '';
  document.getElementById('tradeinDeviceColor').value = '';
  document.getElementById('tradeinDeviceCondition').value = 'used';
  document.getElementById('tradeinDeviceValue').value = '';
  document.getElementById('tradeinExpectedPrice').value = '';
  if (window.ElosAutoPrice) ElosAutoPrice.clear(document.getElementById('tradeinExpectedPrice'));
  document.getElementById('tradeinNotes').value = '';
  if (window.ElosPurchasePhotos) ElosPurchasePhotos.clear('tradein'); // 📎 صور بطاقة البائع

  // Reset RAM/Battery - RAM visible, Battery hidden by default
  const ramField = document.getElementById('tradeinRamField');
  const batteryField = document.getElementById('tradeinBatteryField');
  const batteryInput = document.getElementById('tradeinDeviceBattery');
  if (ramField) ramField.style.display = 'block';
  if (batteryField) batteryField.style.display = 'none';
  if (batteryInput) batteryInput.value = '';
  elosToggleCyclesField('tradeinCyclesField', 'tradeinDeviceCycles', false);

  updateCheckoutTotals();
}

// Toggle RAM/Battery fields in Trade-in based on device type
function toggleTradeinRamBattery() {
  const typeValue = document.getElementById('tradeinDeviceType')?.value.trim() || '';
  const ramField = document.getElementById('tradeinRamField');
  const batteryField = document.getElementById('tradeinBatteryField');
  const ramInput = document.getElementById('tradeinDeviceRam');
  const batteryInput = document.getElementById('tradeinDeviceBattery');

  // Apple: Show battery, Hide RAM
  // Others: Show RAM, Hide battery
  if (typeValue === 'Apple') {
    if (batteryField) batteryField.style.display = 'block';
    if (ramField) ramField.style.display = 'none';
    if (ramInput) ramInput.value = '';
  } else {
    if (batteryField) batteryField.style.display = 'none';
    if (batteryInput) batteryInput.value = '';
    if (ramField) ramField.style.display = 'block';
  }
  // 🔁 دورات الشحن: أبل + مش جديد
  elosToggleCyclesField('tradeinCyclesField', 'tradeinDeviceCycles',
    typeValue === 'Apple' && (document.getElementById('tradeinDeviceCondition')?.value || 'used') !== 'new');
}

// 🔁 دورات الشحن (M187) — الخانة بتظهر لأبل المستعمل بس، ولو اتخفت بتتمسح
//    (نفس قاعدة السيرفر في db/battery-cycles.js). مالهاش افتراضي ولا إجبارية.
function elosToggleCyclesField(fieldId, inputId, show) {
  const field = document.getElementById(fieldId);
  const input = document.getElementById(inputId);
  if (field) field.style.display = show ? 'block' : 'none';
  if (!show && input) input.value = '';
}

// Get Trade-in Data (if enabled)
function getTradeInData() {
  const checkbox = document.getElementById('tradeinToggleCheckbox');
  if (!checkbox?.checked) return null;

  const tradeinValue = Number(document.getElementById('tradeinDeviceValue')?.value || 0);
  if (tradeinValue <= 0) return null;

  return {
    type: document.getElementById('tradeinDeviceType')?.value.trim() || '',
    model: document.getElementById('tradeinDeviceModel')?.value.trim() || '',
    imei: document.getElementById('tradeinDeviceImei')?.value.trim() || '',
    storage: document.getElementById('tradeinDeviceStorage')?.value.trim() || '',
    ram: document.getElementById('tradeinDeviceRam')?.value.trim() || '',
    battery: document.getElementById('tradeinDeviceBattery')?.value || '',
    battery_cycles: document.getElementById('tradeinDeviceCycles')?.value || '',
    color: document.getElementById('tradeinDeviceColor')?.value.trim() || '',
    condition: document.getElementById('tradeinDeviceCondition')?.value || 'used',
    value: tradeinValue,
    // 🏷️ فاضي: التسعير التلقائي لو شغال، وإلا +20% القديمة
    expectedPrice: Number(document.getElementById('tradeinExpectedPrice')?.value || 0)
      || (window.ElosAutoPrice && ElosAutoPrice.suggest('devices', tradeinValue))
      || Math.round(tradeinValue * 1.2),
    notes: document.getElementById('tradeinNotes')?.value.trim() || ''
  };
}

// Validate Trade-in Data
function validateTradeIn() {
  const checkbox = document.getElementById('tradeinToggleCheckbox');
  if (!checkbox?.checked) return { valid: true };

  const type = document.getElementById('tradeinDeviceType')?.value.trim();
  const model = document.getElementById('tradeinDeviceModel')?.value.trim();
  const value = Number(document.getElementById('tradeinDeviceValue')?.value || 0);

  if (!type) {
    return { valid: false, message: 'يجب إدخال نوع جهاز الاستبدال' };
  }
  if (!model) {
    return { valid: false, message: 'يجب إدخال موديل جهاز الاستبدال' };
  }
  if (value <= 0) {
    return { valid: false, message: 'يجب إدخال قيمة جهاز الاستبدال' };
  }

  return { valid: true };
}

// 🔄 إظهار select لاختيار المحفظة (inline في الـ checkout)
async function showTradeinRefundWalletSelect() {
  let walletSelect = document.getElementById('tradeinRefundWalletContainer');
  if (!walletSelect) {
    // إنشاء الـ container
    const customerDueRow = document.getElementById('customerDueRow');
    if (customerDueRow) {
      walletSelect = document.createElement('div');
      walletSelect.id = 'tradeinRefundWalletContainer';
      walletSelect.style.cssText = 'display: flex; flex-direction: column; gap: 8px; background: rgba(245,158,11,0.1); border-radius: 8px; padding: 12px; margin-top: 8px;';
      walletSelect.innerHTML = `
        <label style="font-size: 13px; color: #f59e0b; display: flex; align-items: center; gap: 6px;">
          <span>🏦</span> الدفع من:
        </label>
        <select id="tradeinRefundWalletType" onchange="updateTradeinRefundWalletSelectInline()" style="padding: 8px 12px; border-radius: 8px; border: 1px solid rgba(245,158,11,0.3); background: rgba(30,41,59,0.9); color: var(--text-primary); font-size: 14px; width: 100%;">
          <option value="cash">💵 الكاش السائل</option>
          <option value="mobile_wallet">📱 المحفظة الإلكترونية</option>
          <option value="bank">🏦 الحساب البنكي</option>
        </select>
        <select id="tradeinRefundWallet" style="padding: 8px 12px; border-radius: 8px; border: 1px solid rgba(245,158,11,0.3); background: rgba(30,41,59,0.9); color: var(--text-primary); font-size: 14px; width: 100%; display: none;">
          <option value="">جاري التحميل...</option>
        </select>
      `;
      customerDueRow.parentNode.insertBefore(walletSelect, customerDueRow.nextSibling);
      
      // Load wallets and update select
      await loadPaymentWallets();
      await updateTradeinRefundWalletSelectInline();
    }
  }
  if (walletSelect) walletSelect.style.display = 'flex';
}

// Update trade-in refund wallet select inline
async function updateTradeinRefundWalletSelectInline() {
  const walletType = document.getElementById('tradeinRefundWalletType')?.value || 'cash';
  const walletSelect = document.getElementById('tradeinRefundWallet');
  
  if (!walletSelect) return;
  
  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    walletSelect.style.display = 'block';
    await updateWalletSelect(walletType, 'tradeinRefundWallet');
  } else {
    walletSelect.style.display = 'none';
  }
}

// إخفاء select اختيار المحفظة
function hideTradeinRefundWalletSelect() {
  const walletSelect = document.getElementById('tradeinRefundWalletContainer');
  if (walletSelect) walletSelect.style.display = 'none';
}

// 🔄 إظهار modal لاختيار المحفظة لدفع الفرق للعميل في حالة الاستبدال
function showTradeInRefundWalletModal(amount) {
  // إزالة أي modal سابق
  const existingModal = document.getElementById('tradeinRefundModal');
  if (existingModal) existingModal.remove();

  const modal = document.createElement('div');
  modal.id = 'tradeinRefundModal';
  // `active` = كلاس الكشف بتاع styles/components.css، و`show` بتاع الصفحة.
  // الاتنين مع بعض عشان المودال مايختفيش لو طبقة منهم اتغيّرت.
  modal.className = 'modal-overlay show active';
  modal.innerHTML = `
    <div class="modal-container" style="width: 100%; max-width: 450px;">
      <div class="modal-header" style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);">
        <div style="display: flex; align-items: center; gap: 10px;">
          <span style="font-size: 24px;">💰</span>
          <div>
            <h3 style="margin: 0; font-size: 18px;">دفع فرق الاستبدال للعميل</h3>
            <p style="margin: 4px 0 0; font-size: 12px; opacity: 0.9;">قيمة جهاز الاستبدال أعلى من سعر البيع</p>
          </div>
        </div>
        <button onclick="closeTradeinRefundModal()" style="background: none; border: none; color: white; font-size: 20px; cursor: pointer;">✕</button>
      </div>
      <div class="modal-body" style="padding: 20px;">
        <div style="text-align: center; margin-bottom: 20px;">
          <div style="font-size: 14px; color: #64748b; margin-bottom: 5px;">المبلغ المستحق للعميل</div>
          <div style="font-size: 32px; font-weight: 700; color: #f59e0b;">${fmt(amount)} ج.م</div>
        </div>

        <div style="background: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.3); border-radius: 10px; padding: 12px; margin-bottom: 20px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 18px;">ℹ️</span>
            <span style="font-size: 13px; color: #92400e;">سيتم خصم هذا المبلغ من المحفظة المختارة ودفعه للعميل</span>
          </div>
        </div>

        <label style="font-size: 13px; color: #64748b; margin-bottom: 8px; display: block;">اختر نوع المحفظة:</label>
        <select id="tradeinRefundWalletType" onchange="updateTradeinRefundWalletSelect()" style="width: 100%; padding: 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,0.3); background: rgba(30,41,59,0.8); color: var(--text-primary); font-size: 15px; margin-bottom: 12px;">
          <option value="cash">💵 الكاش السائل</option>
          <option value="mobile_wallet">📱 المحفظة الإلكترونية</option>
          <option value="bank">🏦 الحساب البنكي</option>
        </select>
        
        <label style="font-size: 13px; color: #64748b; margin-bottom: 8px; display: block;">اختر المحفظة المحددة:</label>
        <select id="tradeinRefundWallet" style="width: 100%; padding: 12px; border-radius: 10px; border: 1px solid rgba(148,163,184,0.3); background: rgba(30,41,59,0.8); color: var(--text-primary); font-size: 15px;">
          <option value="">جاري التحميل...</option>
        </select>
      </div>
      <div class="modal-footer" style="display: flex; gap: 10px; padding: 15px 20px; border-top: 1px solid rgba(148,163,184,0.1);">
        <button onclick="closeTradeinRefundModal()" class="btn btn-secondary" style="flex: 1;">
          إلغاء
        </button>
        <button onclick="confirmTradeinRefund()" class="btn btn-primary" style="flex: 2; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%);">
          ✅ تأكيد ومتابعة البيع
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  
  // Load wallets and populate dropdown
  loadPaymentWallets().then(() => {
    updateTradeinRefundWalletSelect();
  });
}

// Update trade-in refund wallet select
async function updateTradeinRefundWalletSelect() {
  const walletType = document.getElementById('tradeinRefundWalletType')?.value || 'cash';
  const walletSelect = document.getElementById('tradeinRefundWallet');
  
  if (!walletSelect) return;
  
  await updateWalletSelect(walletType, 'tradeinRefundWallet');
}

// إغلاق modal اختيار المحفظة للاستبدال
function closeTradeinRefundModal() {
  const modal = document.getElementById('tradeinRefundModal');
  if (modal) modal.remove();
}

// تأكيد اختيار المحفظة ومتابعة البيع
async function confirmTradeinRefund() {
  const walletTypeSelect = document.getElementById('tradeinRefundWalletType');
  const walletSelect = document.getElementById('tradeinRefundWallet');
  
  const walletType = walletTypeSelect?.value || 'cash';
  const walletId = walletSelect?.value ? parseInt(walletSelect.value) : null;
  
  if (!walletTypeSelect?.value) {
    showToast('يجب اختيار نوع المحفظة', 'warning');
    return;
  }
  
  if ((walletType === 'mobile_wallet' || walletType === 'bank') && !walletId) {
    showToast('يجب اختيار المحفظة المحددة', 'warning');
    return;
  }

  // إغلاق الـ modal
  closeTradeinRefundModal();

  // متابعة عملية البيع
  checkout();
}

// Select Payment Method
// ═══════════════════════════════════════════════════════════════
// 📋 INSTALLMENT FUNCTIONS - نظام التقسيط
// ═══════════════════════════════════════════════════════════════
function updateInstallmentPreview() {
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((t, item) => t + (item.discount || 0), 0);
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  const extraFees = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = (subtotal - itemDiscounts) * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()
  // ⭐ خصم نقاط الولاء — معاينة الأقساط لازم تتحسب على الإجمالي بعد النقاط
  const instPrevLoyaltyPts = getLoyaltyRedeemPoints();
  if (instPrevLoyaltyPts > 0) globalDiscount += instPrevLoyaltyPts * loyaltyState.pointValue;
  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount + extraFees + posVatOn(subtotal - itemDiscounts - globalDiscount));

  const downPayment = Number(document.getElementById('installmentDownPayment')?.value || 0);
  const count = parseInt(document.getElementById('installmentCount')?.value || 3);
  const frequency = document.getElementById('installmentFrequency')?.value || 'monthly';

  const remaining = Math.max(0, total - downPayment);
  const installmentAmount = count > 0 ? elosRound((remaining / count)) : 0;

  document.getElementById('installmentRemainingPreview').textContent = fmt(remaining) + ' ج.م';
  document.getElementById('installmentAmountPreview').textContent = fmt(installmentAmount);
  document.getElementById('installmentFreqLabel').textContent = frequency === 'monthly' ? 'شهر' : 'أسبوع';
}
window.updateInstallmentPreview = updateInstallmentPreview;

async function createInstallmentPlan(saleId, invoiceNumber) {
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((t, item) => t + (item.discount || 0), 0);
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  const extraFees = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = (subtotal - itemDiscounts) * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()
  // ⭐ خصم نقاط الولاء — إجمالي خطة القسط لازم يطابق الفاتورة المسجلة فعلاً
  const instPlanLoyaltyPts = getLoyaltyRedeemPoints();
  if (instPlanLoyaltyPts > 0) globalDiscount += instPlanLoyaltyPts * loyaltyState.pointValue;
  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount + extraFees + posVatOn(subtotal - itemDiscounts - globalDiscount));

  const downPayment = Number(document.getElementById('installmentDownPayment')?.value || 0);
  const count = parseInt(document.getElementById('installmentCount')?.value || 3);
  const frequency = document.getElementById('installmentFrequency')?.value || 'monthly';
  const startDate = document.getElementById('installmentStartDate')?.value || '';

  if (!startDate) {
    showToast('حدد تاريخ أول قسط', 'error');
    return;
  }

  const deviceName = cart.map(item => item.name || item.model || '').filter(Boolean).join(', ');

  try {
    const res = await fetch('elos-db://installment-plans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sale_id: saleId,
        sale_type: 'device',
        client_id: selectedClientId,
        total_amount: total,
        down_payment: downPayment,
        installments_count: count,
        frequency,
        start_date: startDate,
        invoice_number: invoiceNumber,
        device_name: deviceName
      })
    });

    const result = await res.json();
    if (!res.ok) throw new Error(result.error || 'فشل إنشاء خطة الأقساط');

    showToast(`✅ ${result.message}`, 'success');
    return result.id;
  } catch (e) {
    console.error('[INSTALLMENT] Error:', e);
    showToast(e.message, 'error');
  }
}

async function selectPaymentMethod(method) {
  checkoutPaymentMethod = method;

  // Update UI - both old and new button styles
  document.querySelectorAll('.payment-method-option, .payment-method-btn').forEach(opt => {
    opt.classList.toggle('active', opt.dataset.method === method);
  });

  const splitSection = document.getElementById('splitPaymentSection');
  const walletSelectGroup = document.getElementById('walletSelectGroup');
  const deferredSection = document.getElementById('deferredPaymentSection');
  const cashReceivedSection = document.getElementById('checkoutCashReceived');
  const changeSection = document.getElementById('checkoutChangeSection');

  if (method === 'split') {
    // Show split section
    splitSection.style.display = 'block';
    walletSelectGroup.style.display = 'none';
    deferredSection.style.display = 'none';
    if (cashReceivedSection) cashReceivedSection.style.display = 'block';

    // Update wallet selects for split payment
    await updateWalletSelect('cash', 'splitCashWalletSelect');
    await updateWalletSelect('mobile_wallet', 'splitCardWalletSelect');
    await updateWalletSelect('bank', 'splitTransferWalletSelect');

    updateSplitTotal();

    // ✅ v1.2.7: إعادة تفعيل زر التأكيد وإخفاء رسالة العميل المطلوب
    const confirmBtn = document.getElementById('confirmCheckoutBtn');
    if (confirmBtn) confirmBtn.disabled = false;
    const clientRequiredEl = document.getElementById('checkoutClientRequired');
    if (clientRequiredEl) clientRequiredEl.style.display = 'none';
  } else if (method === 'deferred') {
    // ✅ Show deferred payment section
    splitSection.style.display = 'none';
    walletSelectGroup.style.display = 'none';
    deferredSection.style.display = 'block';
    document.getElementById('installmentSection').style.display = 'none';
    if (cashReceivedSection) cashReceivedSection.style.display = 'none';
    if (changeSection) changeSection.style.display = 'none';

    updateCheckoutRemaining();

    // 🔴 الطرف المتتبّع = عميل **أو مورد** (الباقي بيتقيّد على دفتره)
    const hasPartyForDeferred = !!selectedClientId || !!selectedSupplierId;
    const clientRequiredEl = document.getElementById('checkoutClientRequired');
    if (clientRequiredEl) {
      clientRequiredEl.style.display = hasPartyForDeferred ? 'none' : 'block';
    }
    // تنبيه فوري: الآجل محتاج طرف — فوكس + تظليل خانة البحث بدل رفض متأخر عند التأكيد
    if (!hasPartyForDeferred) {
      // والفوكس يروح لخانة الطرف المفتوحة دلوقتي، مش لخانة العميل دايماً
      const csi = document.getElementById(
        posPartyType === 'supplier' ? 'supplierSearchInput' : 'clientSearchInput');
      if (csi) {
        csi.focus();
        csi.style.borderColor = 'var(--warning)';
        csi.style.boxShadow = '0 0 0 3px rgba(245, 158, 11, 0.25)';
        setTimeout(() => { csi.style.borderColor = ''; csi.style.boxShadow = ''; }, 2500);
      }
    }
  } else if (method === 'installment') {
    // 📋 Show installment section
    splitSection.style.display = 'none';
    walletSelectGroup.style.display = 'none';
    deferredSection.style.display = 'none';
    document.getElementById('installmentSection').style.display = 'block';
    if (cashReceivedSection) cashReceivedSection.style.display = 'none';
    if (changeSection) changeSection.style.display = 'none';

    // تعيين تاريخ أول قسط = بعد شهر من اليوم
    const nextMonth = new Date();
    nextMonth.setMonth(nextMonth.getMonth() + 1);
    const startDateEl = document.getElementById('installmentStartDate');
    if (startDateEl && !startDateEl.value) {
      startDateEl.value = nextMonth.toISOString().slice(0, 10);
    }

    updateInstallmentPreview();

    // التحقق من وجود عميل
    const clientRequiredEl2 = document.getElementById('installmentClientRequired');
    if (clientRequiredEl2) {
      clientRequiredEl2.style.display = selectedClientId ? 'none' : 'block';
    }
  } else {
    // Hide all special sections
    splitSection.style.display = 'none';
    deferredSection.style.display = 'none';
    document.getElementById('installmentSection').style.display = 'none';
    if (cashReceivedSection) cashReceivedSection.style.display = 'block';

    // Show wallet select for single payment method
    walletSelectGroup.style.display = 'block';
    await updateWalletSelect(method, 'checkoutWalletSelect');

    // ✅ v1.2.7: إعادة تفعيل زر التأكيد وإخفاء رسالة العميل المطلوب
    const confirmBtn = document.getElementById('confirmCheckoutBtn');
    if (confirmBtn) confirmBtn.disabled = false;
    const clientRequiredEl = document.getElementById('checkoutClientRequired');
    if (clientRequiredEl) clientRequiredEl.style.display = 'none';
  }
}

// Update Split Total
function updateSplitTotal() {
  const cash = Number(document.getElementById('splitCash')?.value || 0);
  const card = Number(document.getElementById('splitCard')?.value || 0);
  const transfer = Number(document.getElementById('splitTransfer')?.value || 0);
  const splitTotal = cash + card + transfer;
  
  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = (subtotal - itemDiscounts) * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()
  // ⭐ خصم نقاط الولاء — عشان «المبلغ مطابق» في التقسيم يتقارن بالإجمالي الحقيقي
  const splitLoyaltyPts = getLoyaltyRedeemPoints();
  if (splitLoyaltyPts > 0) globalDiscount += splitLoyaltyPts * loyaltyState.pointValue;
  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount + posVatOn(subtotal - itemDiscounts - globalDiscount));

  const statusEl = document.getElementById('splitTotalStatus');
  const diff = total - splitTotal;
  
  if (diff === 0) {
    statusEl.style.background = 'rgba(16, 185, 129, 0.2)';
    statusEl.style.color = 'var(--success)';
    statusEl.textContent = '✅ المبلغ مطابق';
  } else if (diff > 0) {
    statusEl.style.background = 'rgba(245, 158, 11, 0.2)';
    statusEl.style.color = 'var(--warning)';
    statusEl.textContent = `⚠️ متبقي ${fmt(diff)} ج.م`;
  } else {
    statusEl.style.background = 'rgba(239, 68, 68, 0.2)';
    statusEl.style.color = 'var(--danger)';
    statusEl.textContent = `❌ زيادة ${fmt(Math.abs(diff))} ج.م`;
  }
}

// Print Invoice from Checkout Modal
function printCheckoutInvoice() {
  // استخدام دالة الطباعة الحرارية مع المعاينة
  printReceipt();
}

// ═══════════════════════════════════════════════════════════════
// 🔒 HIGH VALUE SALE WARNING - تحذير للعمليات الكبيرة
// ═══════════════════════════════════════════════════════════════
const HIGH_VALUE_THRESHOLDS = {
  TOTAL_AMOUNT: 15000,      // تنبيه إذا كان الإجمالي أكثر من 15000 ج.م
  DISCOUNT_PERCENT: 30,     // تنبيه إذا كان الخصم أكثر من 30%
  DEFERRED_AMOUNT: 10000    // تنبيه إذا كان المبلغ الآجل أكثر من 10000 ج.م
};

function getHighValueWarnings(saleDetails) {
  const warnings = [];

  // تحذير المبلغ الكبير
  if (saleDetails.total >= HIGH_VALUE_THRESHOLDS.TOTAL_AMOUNT) {
    warnings.push({
      icon: '💰',
      text: `مبلغ كبير: ${fmt(saleDetails.total)} ج.م`,
      type: 'high-value'
    });
  }

  // تحذير الخصم الكبير
  if (saleDetails.discount > 0 && saleDetails.total > 0) {
    const originalTotal = saleDetails.total + saleDetails.discount;
    const discountPercent = (saleDetails.discount / originalTotal) * 100;
    if (discountPercent >= HIGH_VALUE_THRESHOLDS.DISCOUNT_PERCENT) {
      warnings.push({
        icon: '📉',
        text: `خصم كبير: ${Math.round(discountPercent)}% (${fmt(saleDetails.discount)} ج.م)`,
        type: 'high-discount'
      });
    }
  }

  // تحذير المبلغ الآجل الكبير
  if (saleDetails.remaining >= HIGH_VALUE_THRESHOLDS.DEFERRED_AMOUNT) {
    warnings.push({
      icon: '⏳',
      text: `مبلغ آجل كبير: ${fmt(saleDetails.remaining)} ج.م`,
      type: 'high-deferred'
    });
  }

  return warnings;
}

// Show Sale Confirmation Dialog
function showSaleConfirmation(saleDetails) {
  return new Promise((resolve) => {
    // التحقق من التحذيرات
    const warnings = getHighValueWarnings(saleDetails);
    const hasWarnings = warnings.length > 0;

    // Create overlay
    const overlay = document.createElement('div');
    overlay.className = 'sale-confirm-overlay';
    overlay.innerHTML = `
      <div class="sale-confirm-dialog ${hasWarnings ? 'has-warnings' : ''}">
        <div class="sale-confirm-header ${hasWarnings ? 'warning-header' : ''}">
          <span class="confirm-icon">${hasWarnings ? '🚨' : '⚠️'}</span>
          <h3>${hasWarnings ? 'تأكيد عملية بيع مهمة' : 'تأكيد عملية البيع'}</h3>
        </div>
        ${hasWarnings ? `
        <div class="sale-warnings">
          ${warnings.map(w => `
            <div class="warning-item ${w.type}">
              <span class="warning-icon">${w.icon}</span>
              <span class="warning-text">${w.text}</span>
            </div>
          `).join('')}
        </div>
        ` : ''}
        <div class="sale-confirm-body">
          <div class="confirm-row">
            <span class="confirm-label">عدد الأصناف:</span>
            <span class="confirm-value">${saleDetails.itemCount} صنف</span>
          </div>
          <div class="confirm-row total-row">
            <span class="confirm-label">الإجمالي:</span>
            <span class="confirm-value">${fmt(saleDetails.total)} ج.م</span>
          </div>
          ${saleDetails.discount > 0 ? `
          <div class="confirm-row discount-row">
            <span class="confirm-label">الخصم:</span>
            <span class="confirm-value">-${fmt(saleDetails.discount)} ج.م</span>
          </div>` : ''}
          ${saleDetails.clientName ? `
          <div class="confirm-row">
            <span class="confirm-label">العميل:</span>
            <span class="confirm-value">${escapeHtml(saleDetails.clientName)}</span>
          </div>` : ''}
          ${saleDetails.remaining > 0 ? `
          <div class="confirm-row deferred-row">
            <span class="confirm-label">المتبقي (آجل):</span>
            <span class="confirm-value">${fmt(saleDetails.remaining)} ج.م</span>
          </div>` : ''}
          <div class="confirm-row">
            <span class="confirm-label">طريقة الدفع:</span>
            <span class="confirm-value">${saleDetails.paymentMethodText}</span>
          </div>
          ${saleDetails.saveNewClient ? `
          <div class="confirm-row new-client-row">
            <span class="confirm-label">👤 عميل جديد:</span>
            <span class="confirm-value new-client-badge">سيتم حفظه في قائمة العملاء</span>
          </div>` : ''}
        </div>
        <div class="sale-confirm-footer">
          <button class="confirm-btn confirm-cancel" id="saleConfirmCancel">
            <span>❌</span> إلغاء
          </button>
          <button class="confirm-btn confirm-proceed" id="saleConfirmProceed">
            <span>✅</span> تأكيد البيع
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // Animation
    requestAnimationFrame(() => overlay.classList.add('show'));

    // Handle buttons
    document.getElementById('saleConfirmCancel').onclick = () => {
      overlay.classList.remove('show');
      setTimeout(() => overlay.remove(), 200);
      resolve(false);
    };

    document.getElementById('saleConfirmProceed').onclick = () => {
      overlay.classList.remove('show');
      setTimeout(() => overlay.remove(), 200);
      resolve(true);
    };

    // Close on Escape
    const escHandler = (e) => {
      if (e.key === 'Escape') {
        document.removeEventListener('keydown', escHandler);
        overlay.classList.remove('show');
        setTimeout(() => overlay.remove(), 200);
        resolve(false);
      }
    };
    document.addEventListener('keydown', escHandler);
  });
}

// Get payment method text
function getPaymentMethodText(method) {
  const methods = {
    'cash': 'كاش سائل',
    'mobile_wallet': 'محفظة إلكترونية',
    'bank': 'حساب بنكي',
    'split': 'تقسيم',
    'deferred': 'آجل'
  };
  return methods[method] || 'كاش سائل';
}

// Confirm Checkout
async function confirmCheckout() {
  if (cart.length === 0) {
    showToast('السلة فارغة', 'warning');
    return;
  }
  if (!ensurePosSellerChosen()) return;

  // Get values from unified checkout modal — نفس منطق البيع: المورد اسمه
  // بيتكتب في خانة الاسم عشان المعاينة والطباعة يوروه مش «عميل نقدي».
  const customerName = (posPartyType === 'supplier' && selectedSupplierName)
    ? selectedSupplierName
    : (document.getElementById('checkoutName')?.value.trim() || '');
  const customerPhone = document.getElementById('checkoutPhone')?.value.trim() || '';
  const paidNow = Number(document.getElementById('checkoutPaidNow')?.value || 0);

  const subtotal = sum(cart, 'price');
  const itemDiscounts = cart.reduce((total, item) => total + (item.discount || 0), 0);
  const pct = Number(document.getElementById('checkoutDiscPct')?.value || 0);
  const val = Number(document.getElementById('checkoutDiscVal')?.value || 0);
  let globalDiscount = 0;
  if (pct > 0) globalDiscount = (subtotal - itemDiscounts) * (pct / 100);
  else if (val > 0) globalDiscount = val; // ✅ واحد بس (نسبة أو قيمة) — نفس منطق checkout()

  // ⭐ خصم نقاط الولاء — لازم يدخل هنا زي checkout() بالظبط، وإلا الإجمالي
  //    المستخدم في التحقق (الدفع المقسم/المتبقي/مودال التأكيد) يطلع أعلى من الحقيقي
  const confirmLoyaltyPts = getLoyaltyRedeemPoints();
  if (confirmLoyaltyPts > 0) globalDiscount += confirmLoyaltyPts * loyaltyState.pointValue;

  // Extra fees
  const extraFeesAmount = Number(document.getElementById('checkoutExtraFeesAmount')?.value || 0);
  const extraFeesLabel = document.getElementById('checkoutExtraFeesLabel')?.value?.trim() || '';

  const total = Math.max(0, subtotal - itemDiscounts - globalDiscount + extraFeesAmount + posVatOn(subtotal - itemDiscounts - globalDiscount));

  // Calculate actual paid
  let actualPaid = total;

  if (checkoutPaymentMethod === 'split') {
    const cash = Number(document.getElementById('splitCash')?.value || 0);
    const card = Number(document.getElementById('splitCard')?.value || 0);
    const transfer = Number(document.getElementById('splitTransfer')?.value || 0);
    actualPaid = cash + card + transfer;
  } else if (checkoutPaymentMethod === 'deferred') {
    // ✅ للبيع الآجل: المدفوع = paidNow (يمكن أن يكون 0 للآجل الكامل)
    actualPaid = paidNow;
  } else if (checkoutPaymentMethod === 'installment') {
    // 📋 للتقسيط: المدفوع = المقدم
    actualPaid = Number(document.getElementById('installmentDownPayment')?.value || 0);
  } else if (paidNow > 0) {
    actualPaid = paidNow;
  }

  const remaining = total - actualPaid;

  // Validate deferred payment - must have client
  // ✅ تحقق من اختيار طريقة آجل أو وجود متبقي
  const isDeferredSale = checkoutPaymentMethod === 'deferred' || checkoutPaymentMethod === 'installment' || remaining > 0;

  // Check if saving new client
  // ⚠️ لازم تتحسب قبل فحص الآجل: العميل الجديد بيتسجل فعليًا في أول خطوة من إتمام
  // البيع، فمينفعش نرفض الآجل ليه — كان بيجبر المستخدم يقفل الشاشة ويسجله يدوي الأول
  const saveNewClientCheckbox = document.getElementById('saveNewClientCheckbox');
  const willSaveNewClient = saveNewClientCheckbox?.checked && !selectedClientId && (customerName || customerPhone);

  // 🔴 رابع (وآخر) حارس بيسأل «فيه عميل؟» — والمفروض «فيه طرف؟».
  //    ده اللي كان بيرفض البيعة **بعد** ما الزرار يشتغل: أوحش من الرفض
  //    المبكّر، لأن المستخدم بيفتكر إن كل حاجة تمام لحد ما يدوس.
  if (isDeferredSale && !selectedClientId && !selectedSupplierId && !willSaveNewClient) {
    showToast('يجب اختيار عميل أو مورد مسجل للبيع بالآجل', 'error');
    const clientRequiredEl = document.getElementById('checkoutClientRequired');
    if (clientRequiredEl) clientRequiredEl.style.display = 'block';
    return;
  }

  // ✅ بيع آجل لعميل جديد: الاسم إجباري — الدين لازم يتسجل على عميل باسم معروف
  //    (المورد بيتختار من قايمة موجودة فمالوش الحالة دي)
  if (isDeferredSale && !selectedClientId && !selectedSupplierId && willSaveNewClient && !customerName) {
    showToast('اكتب اسم العميل الجديد الأول — البيع الآجل لازم يتسجل باسمه', 'error');
    return;
  }

  // Validate split payment total
  if (checkoutPaymentMethod === 'split' && actualPaid < total) {
    showToast('مجموع المبالغ أقل من الإجمالي', 'error');
    return;
  }

  // Show confirmation dialog
  const totalDiscount = itemDiscounts + globalDiscount;
  const saleDetails = {
    itemCount: cart.length,
    total: total,
    discount: totalDiscount,
    clientName: customerName || (selectedClientId ? clientsList.find(c => c.id === selectedClientId)?.name : ''),
    remaining: remaining,
    paymentMethodText: getPaymentMethodText(checkoutPaymentMethod),
    saveNewClient: willSaveNewClient
  };

  // ✅ FIX (#11): تأكيد إضافي فقط لو فيه تحذيرات (بيع بخسارة/آجل/قيمة عالية).
  // البيعة الكاش النظيفة بتعدّي على طول (مودال الدفع نفسه بيعرض كل التفاصيل) → نقرة أقل.
  const _saleWarnings = getHighValueWarnings(saleDetails);
  const confirmed = _saleWarnings.length > 0 ? await showSaleConfirmation(saleDetails) : true;
  if (!confirmed) {
    return;
  }

  // Disable confirm button to prevent double-click
  const confirmBtn = document.getElementById('confirmCheckoutBtn');
  UILoader.buttonLoading(confirmBtn, true);

  try {
    // Call actual checkout function (gets values directly from unified modal)
    // Note: checkout() handles closing the modal on success
    await checkout();

  } catch (error) {
    Logger.error('Checkout error:', error);
    showToast('حدث خطأ أثناء إتمام البيع', 'error');
  } finally {
    UILoader.buttonLoading(confirmBtn, false);
  }
}

// (كود override قديم لزر btnCheckout اتشال — الزر مش موجود في الصفحة،
//  والفتح الفعلي للمودال من btnOpenCart)

// Close modals on ESC
// ✅ FIX: Escape بيقفل المودال الأعلى بس - مش كلهم مرة واحدة
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const allModals = document.querySelectorAll(
      '.cash-tx-modal.show, .drawer-modal-overlay.show, .unified-checkout-modal.show, .checkout-modal.show, ' +
      '.modal[style*="display: flex"], .modal-overlay[style*="display: flex"]'
    );
    if (allModals.length === 0) return;

    // إيجاد المودال الأعلى (z-index) وقفله بس
    let topModal = null;
    let topZ = -1;
    allModals.forEach(modal => {
      const z = parseInt(window.getComputedStyle(modal).zIndex) || 0;
      if (z >= topZ) { topZ = z; topModal = modal; }
    });

    if (topModal) {
      topModal.classList.remove('show');
      topModal.style.display = 'none';
      topModal.style.opacity = '';
      topModal.style.visibility = '';
    }
  }
});

// Close modals on backdrop click
document.getElementById('cashDepositModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeCashDepositModal();
});

document.getElementById('cashWithdrawModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeCashWithdrawModal();
});

document.getElementById('checkoutModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeCheckoutModal();
});

// Initialize close button
document.getElementById('closeCheckoutModal')?.addEventListener('click', closeCheckoutModal);

// ═══════════════════════════════════════════════════════════════
// 💸 PAY SUPPLIER SYSTEM - دفع لمورد من درج الكاش
// ═══════════════════════════════════════════════════════════════

let suppliersListForPOS = [];

// Open Pay Supplier Modal
async function openPaySupplierModal() {
  // إغلاق أي مودالات مفتوحة أولاً
  ModalSystem.closeAll('paySupplierModal');

  // Load suppliers (with caching)
  try {
    suppliersListForPOS = await API.suppliers.getAll();
  } catch (e) {
    Logger.error('Failed to load suppliers:', e);
    suppliersListForPOS = [];
  }

  // Populate dropdown
  const select = document.getElementById('paySupplierSelect');
  select.innerHTML = '<option value="">-- اختر المورد --</option>';
  suppliersListForPOS.forEach(s => {
    const balance = Number(s.balance || 0);
    const balanceText = balance > 0 ? ` (مدين: ${fmt(balance)})` : '';
    const option = document.createElement('option');
    option.value = s.id;
    option.textContent = `${s.name}${balanceText}`;
    select.appendChild(option);
  });

  // Reset form
  document.getElementById('supplierBalanceGroup').style.display = 'none';
  document.getElementById('paySupplierAmount').value = '';
  document.getElementById('paySupplierMethod').value = 'cash';
  document.getElementById('paySupplierNotes').value = '';
  
  // Load payment wallets and update wallet select
  await loadPaymentWallets();
  await updatePaySupplierWalletSelect();

  // Show modal
  document.getElementById('paySupplierModal').classList.add('show');
}

// Update wallet select for pay supplier
async function updatePaySupplierWalletSelect() {
  const method = document.getElementById('paySupplierMethod')?.value || 'cash';
  const walletGroup = document.getElementById('paySupplierWalletGroup');
  const walletSelect = document.getElementById('paySupplierWalletSelect');
  
  if (!walletGroup || !walletSelect) return;
  
  // Map method to wallet type
  let walletType = 'cash';
  if (method === 'vodafone_cash') {
    walletType = 'mobile_wallet';
  } else if (method === 'bank_transfer') {
    walletType = 'bank';
  }
  
  // Show wallet select for mobile_wallet and bank, hide for cash
  if (walletType === 'mobile_wallet' || walletType === 'bank') {
    walletGroup.style.display = 'block';
    await updateWalletSelect(walletType, 'paySupplierWalletSelect');
  } else {
    walletGroup.style.display = 'none';
  }
}

// Close Pay Supplier Modal
function closePaySupplierModal() {
  document.getElementById('paySupplierModal').classList.remove('show');
}

// On Supplier Select Change
function onSupplierSelectChange() {
  const supplierId = document.getElementById('paySupplierSelect').value;
  const balanceGroup = document.getElementById('supplierBalanceGroup');
  const balanceDisplay = document.getElementById('supplierBalanceDisplay');

  if (supplierId) {
    const supplier = suppliersListForPOS.find(s => s.id == supplierId);
    if (supplier) {
      const balance = Number(supplier.balance || 0);
      balanceDisplay.textContent = fmt(balance) + ' ج.م';
      balanceGroup.style.display = 'block';
    }
  } else {
    balanceGroup.style.display = 'none';
  }
}

// Confirm Pay Supplier
// بيانات الدفع للمورد المعلقة (عند الحاجة للسحب من الخزينة)
let pendingSupplierPayment = null;

async function confirmPaySupplier() {
  const supplierId = document.getElementById('paySupplierSelect').value;
  const amount = Number(document.getElementById('paySupplierAmount').value || 0);
  const method = document.getElementById('paySupplierMethod').value;
  const notes = document.getElementById('paySupplierNotes').value.trim();

  if (!supplierId) {
    showToast('الرجاء اختيار المورد', 'error');
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('paySupplierAmount').focus();
    return;
  }

  const supplier = suppliersListForPOS.find(s => s.id == supplierId);

  // ✅ التحقق من رصيد الدرج (للدفع النقدي فقط)
  if (method === 'cash') {
    // ⚠️ لازم نبعت after (آخر تقفيل) عشان نجيب رصيد الدرج فقط مش الخزينة كلها
    let currentDrawerBalance = 0;
    try {
      const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
      const userId = currentUser?.id;
      const closingTimeKey = getLastClosingTimeKey();
      const lastClosingTime = SessionCache.get(closingTimeKey, false) || null;

      let walletUrl = `elos-db://drawer-wallets-balance`;
      const params = [];
      if (lastClosingTime) params.push(`after=${encodeURIComponent(lastClosingTime)}`);
      if (userId) params.push(`user_id=${userId}`);
      if (params.length > 0) walletUrl += '?' + params.join('&');

      const res = await fetch(walletUrl);
      if (res.ok) {
        const data = await res.json();
        currentDrawerBalance = Number(data.cash || 0);
        console.log('[SUPPLIER-PAY] ✅ Drawer cash balance:', currentDrawerBalance);
      }
    } catch (e) {
      Logger.error('Error getting cash balance:', e);
      // Fallback: نستخدم currentCashData
      if (currentCashData && currentCashData.cashTotal) {
        currentDrawerBalance = currentCashData.cashTotal;
      } else {
        currentDrawerBalance = await getCurrentDrawerBalance();
      }
    }

    if (amount > currentDrawerBalance) {
      // حفظ بيانات الدفع المعلقة
      pendingSupplierPayment = {
        supplierId,
        amount,
        method,
        notes,
        supplierName: supplier?.name || 'مورد'
      };

      // فتح مودال السحب من الخزينة
      openSupplierPaymentWithdrawalModal(amount, currentDrawerBalance);
      return;
    }
  }

  // تنفيذ الدفع
  await executeSupplierPayment(supplierId, amount, method, notes, supplier?.name);
}

// جلب رصيد الدرج الحالي
async function getCurrentDrawerBalance() {
  try {
    const res = await fetch('elos-db://cash-balance');
    if (res.ok) {
      const data = await res.json();
      return Number(data.balance) || 0;
    }
  } catch (e) {
    Logger.error('Failed to get drawer balance:', e);
  }
  return 0;
}

// فتح مودال السحب من الخزينة لدفع المورد
async function openSupplierPaymentWithdrawalModal(requiredAmount, currentBalance) {
  const shortage = requiredAmount - currentBalance;

  // تحديث القيم في المودال
  document.getElementById('withdrawalRequiredAmount').textContent = fmt(requiredAmount) + ' ج.م';
  document.getElementById('withdrawalDrawerBalance').textContent = fmt(currentBalance) + ' ج.م';
  document.getElementById('withdrawalShortage').textContent = fmt(shortage) + ' ج.م';

  // تحديث العنوان (دفع المورد دايماً كاش) — ريست لتسميات المودال المشترك
  const drawerBalanceLabel = document.getElementById('withdrawalDrawerBalanceLabel');
  if (drawerBalanceLabel) {
    drawerBalanceLabel.textContent = 'رصيد الكاش السائل الحالي:';
  }
  const warningTitle = document.getElementById('withdrawalWarningTitle');
  if (warningTitle) {
    warningTitle.textContent = '⚠️ رصيد الكاش السائل غير كافي';
  }
  const safeLabel = document.getElementById('withdrawalSafeBalanceLabel');
  if (safeLabel) {
    safeLabel.textContent = 'رصيد الخزينة الرئيسية:';
  }

  // المبلغ المقترح للسحب
  const suggestedAmount = Math.ceil(shortage / 100) * 100;
  document.getElementById('withdrawalAmount').value = suggestedAmount;

  // تحميل رصيد الخزينة (الإجمالي)
  await loadMainSafeBalance();

  // التحقق إذا المستخدم مدير أو كاشير
  const isAdmin = await checkIfAdmin();
  const adminAuthSection = document.getElementById('withdrawalAdminAuth');
  if (isAdmin) {
    adminAuthSection.style.display = 'none';
  } else {
    adminAuthSection.style.display = 'block';
    document.getElementById('withdrawalAdminPassword').value = '';
  }

  // حفظ المتغيرات للاستخدام في تأكيد السحب
  withdrawalRequiredAmount = requiredAmount;
  withdrawalCurrentDrawer = currentBalance;
  withdrawalTargetWallet = 'cash';

  // تغيير معالج التأكيد ليستخدم دفع المورد
  const confirmBtn = document.querySelector('#drawerWithdrawalModal .btn-primary');
  confirmBtn.onclick = confirmSupplierPaymentWithdrawal;

  // إظهار المودال
  document.getElementById('drawerWithdrawalModal').style.display = 'flex';
}

// تأكيد السحب من الخزينة ثم الدفع للمورد
async function confirmSupplierPaymentWithdrawal() {
  const amount = Number(document.getElementById('withdrawalAmount').value || 0);
  const adminPassword = document.getElementById('withdrawalAdminPassword').value;
  const adminAuthSection = document.getElementById('withdrawalAdminAuth');

  // التحقق من المبلغ
  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('withdrawalAmount').focus();
    return;
  }

  const shortage = withdrawalRequiredAmount - withdrawalCurrentDrawer;
  if (amount < shortage) {
    showToast(`المبلغ أقل من النقص المطلوب (${fmt(shortage)} ج.م)`, 'error');
    return;
  }

  // التحقق من باسورد المدير إذا لزم
  const needsAdminAuth = adminAuthSection.style.display !== 'none';
  if (needsAdminAuth && !adminPassword) {
    showToast('الرجاء إدخال باسورد المدير', 'error');
    document.getElementById('withdrawalAdminPassword').focus();
    return;
  }

  try {
    // سحب من الخزينة لدرج الكاش
    const res = await fetch('elos-db://safe-to-drawer-transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: amount,
        wallet_type: 'cash',
        admin_password: needsAdminAuth ? adminPassword : null,
        reason: `سحب لدفع مورد: ${pendingSupplierPayment?.supplierName}`
      })
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(errorText);
    }

    // إغلاق مودال السحب
    closeDrawerWithdrawalModal();

    // إعادة معالج التأكيد للشراء الأصلي
    const confirmBtn = document.querySelector('#drawerWithdrawalModal .btn-primary');
    confirmBtn.onclick = confirmDrawerWithdrawal;

    showToast(`✅ تم إضافة ${fmt(amount)} ج.م للدرج`, 'success', 2000);

    // تنفيذ الدفع للمورد بعد تأخير قصير
    if (pendingSupplierPayment) {
      setTimeout(async () => {
        await executeSupplierPayment(
          pendingSupplierPayment.supplierId,
          pendingSupplierPayment.amount,
          pendingSupplierPayment.method,
          pendingSupplierPayment.notes,
          pendingSupplierPayment.supplierName
        );
        pendingSupplierPayment = null;
      }, 500);
    }

  } catch (error) {
    Logger.error('Supplier payment withdrawal error:', error);
    showToast('فشل السحب: ' + translateError(error.message), 'error');
  }
}

// تنفيذ الدفع للمورد
async function executeSupplierPayment(supplierId, amount, method, notes, supplierName) {
  // Show button loading
  const btn = document.querySelector('#paySupplierModal .btn-primary');
  if (btn) UILoader.buttonLoading(btn, true);

  try {
    // Map method to wallet type
    let walletType = 'cash';
    if (method === 'vodafone_cash') {
      walletType = 'mobile_wallet';
    } else if (method === 'bank_transfer') {
      walletType = 'bank';
    }
    
    // Get wallet_id if method is mobile_wallet or bank
    const walletSelect = document.getElementById('paySupplierWalletSelect');
    const walletId = (walletType === 'mobile_wallet' || walletType === 'bank') && walletSelect?.value 
      ? parseInt(walletSelect.value) : null;
    
    // Send to backend (using unified API)
    await API.suppliers.payment({
      supplier_id: supplierId,
      amount: amount,
      payment_method: method,
      wallet_type: walletType, // للتوافق العكسي
      wallet_id: walletId, // المحفظة المحددة
      notes: notes || `دفعة من نقطة البيع`,
      from_pos: true // علامة أن الدفع من نقطة البيع
    });

    // Clear suppliers cache to get fresh data
    API.clearCache('suppliers');

    // تسجيل في shiftTransactions للدفع النقدي
    if (method === 'cash') {
      const transactions = getShiftTransactions();
      transactions.push({
        id: Date.now(),
        type: 'supplier_payment',
        amount: amount,
        category: 'دفع لمورد',
        description: `دفعة للمورد: ${supplierName || 'مورد'}`,
        supplier_id: supplierId,
        created_at: new Date().toISOString()
      });
      saveShiftTransactions(transactions);
    }

    // Close modal
    closePaySupplierModal();

    // Refresh cash drawer
    await loadCashDrawerData();

    // Show success
    SoundFX.play('success');
    showToast(`✅ تم دفع ${fmt(amount)} ج.م للمورد: ${supplierName}`, 'success', 4000);

  } catch (error) {
    Logger.error('Pay supplier error:', error);
    showToast('فشل في الدفع: ' + translateError(error.message), 'error');
  } finally {
    if (btn) UILoader.buttonLoading(btn, false);
  }
}

// ═══════════════════════════════════════════════════════════════
// 💰 RECEIVE CLIENT PAYMENT - استلام دفعة من عميل
// ═══════════════════════════════════════════════════════════════

let clientsListForPOS = [];

// Open Receive Client Modal
async function openReceiveClientModal() {
  // إغلاق أي مودالات مفتوحة أولاً
  ModalSystem.closeAll('receiveClientModal');

  // Load clients (with caching)
  try {
    clientsListForPOS = await API.clients.getAll();
  } catch (e) {
    Logger.error('Failed to load clients:', e);
    clientsListForPOS = [];
  }

  // Reset form
  document.getElementById('clientBalanceGroup').style.display = 'none';
  document.getElementById('receiveClientSearch').value = '';
  document.getElementById('receiveClientId').value = '';
  document.getElementById('receiveClientAmount').value = '';
  document.getElementById('receiveClientMethod').value = 'cash';
  document.getElementById('receiveClientNotes').value = '';
  document.getElementById('receiveClientAfterHint').textContent = '';
  const suggBox = document.getElementById('receiveClientSuggestions');
  if (suggBox) suggBox.style.display = 'none';

  initReceiveClientAutocomplete();

  // عدد اللي عليهم مديونية — يوجّه الكاشير من غير ما يفتح قايمة
  const withDebt = clientsListForPOS.filter(c => Number(c.balance || 0) > 0).length;
  const hint = document.getElementById('receiveClientHint');
  if (hint) {
    hint.textContent = withDebt > 0
      ? `${withDebt} عميل عليهم مديونية — اكتب حرفين وهيظهروا الأول`
      : 'مفيش عملاء عليهم مديونية حاليًا';
  }

  // Load payment wallets and update wallet select
  await loadPaymentWallets();
  await updateReceiveClientWalletSelect();

  // Show modal
  document.getElementById('receiveClientModal').classList.add('show');
  setTimeout(() => document.getElementById('receiveClientSearch')?.focus(), 120);
}

// ═══ أوتوكومبليت عميل الاستلام — العملاء اللي عليهم مديونية بيطلعوا الأول ═══
let _rcSugg = [];
let _rcIdx = -1;
let _rcTimer = null;
let _rcInitialized = false;
let _rcBalance = 0;

function initReceiveClientAutocomplete() {
  if (_rcInitialized) return;
  const input = document.getElementById('receiveClientSearch');
  const box = document.getElementById('receiveClientSuggestions');
  if (!input || !box) return;
  _rcInitialized = true;

  const hide = () => { box.style.display = 'none'; _rcIdx = -1; };

  const highlight = () => {
    box.querySelectorAll('.client-suggestion-item').forEach((el, i) => {
      el.classList.toggle('active', i === _rcIdx);
      if (i === _rcIdx) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const render = () => {
    box.innerHTML = '';
    _rcSugg.forEach((c, i) => {
      const item = document.createElement('div');
      item.className = 'client-suggestion-item';
      item.dataset.index = i;

      const nm = document.createElement('span');
      nm.className = 'client-name';
      nm.textContent = c.name || 'بدون اسم';

      const ph = document.createElement('span');
      ph.className = 'client-phone';
      ph.textContent = c.phone || '';

      const debt = document.createElement('span');
      debt.className = 'client-debt';
      const b = Number(c.balance || 0);
      if (b > 0) debt.textContent = `عليه ${fmt(b)}`;

      item.append(nm, ph, debt);
      item.addEventListener('click', () => pickReceiveClient(c));
      box.appendChild(item);
    });
    box.style.display = 'block';
  };

  input.addEventListener('input', () => {
    // تعديل النص بعد الاختيار = فك الربط
    if (document.getElementById('receiveClientId').value) {
      document.getElementById('receiveClientId').value = '';
      document.getElementById('clientBalanceGroup').style.display = 'none';
      _rcBalance = 0;
      updateReceiveClientAfterHint();
    }

    const q = input.value.trim().toLowerCase();
    clearTimeout(_rcTimer);
    if (q.length < 1) { hide(); return; }

    _rcTimer = setTimeout(() => {
      _rcSugg = (clientsListForPOS || [])
        .filter(c => (c.name || '').toLowerCase().includes(q) || String(c.phone || '').includes(q))
        // اللي عليهم مديونية الأول (هم سبب فتح الشاشة أصلًا)، وبعدين الأكبر مديونية
        .sort((a, b) => Number(b.balance || 0) - Number(a.balance || 0))
        .slice(0, 8);
      _rcIdx = -1;
      if (_rcSugg.length) render(); else hide();
    }, 180);
  });

  input.addEventListener('keydown', (e) => {
    const open = box.style.display !== 'none' && _rcSugg.length > 0;
    if (!open) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); _rcIdx = Math.min(_rcIdx + 1, _rcSugg.length - 1); highlight(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); _rcIdx = Math.max(_rcIdx - 1, 0); highlight(); }
    else if (e.key === 'Enter') {
      // Enter هنا بيختار العميل — مش بيأكد الاستلام (الحارس العام بيحترم ده)
      e.preventDefault();
      e.stopPropagation();
      if (_rcIdx >= 0) pickReceiveClient(_rcSugg[_rcIdx]);
      else if (_rcSugg.length === 1) pickReceiveClient(_rcSugg[0]);
    }
    else if (e.key === 'Escape') { e.stopPropagation(); hide(); }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#receiveClientSearch') && !e.target.closest('#receiveClientSuggestions')) {
      const b = document.getElementById('receiveClientSuggestions');
      if (b) b.style.display = 'none';
    }
  });
}

function pickReceiveClient(client) {
  document.getElementById('receiveClientId').value = client.id;
  document.getElementById('receiveClientSearch').value =
    `${client.name || ''}${client.phone ? ' (' + client.phone + ')' : ''}`;
  document.getElementById('receiveClientSuggestions').style.display = 'none';
  _rcIdx = -1;

  _rcBalance = Number(client.balance || 0);
  const group = document.getElementById('clientBalanceGroup');
  const display = document.getElementById('clientBalanceDisplay');
  const payAllBtn = document.getElementById('receiveClientPayAllBtn');
  if (display) display.textContent = fmt(_rcBalance) + ' ج.م';
  if (group) group.style.display = _rcBalance > 0 ? 'block' : 'none';
  if (payAllBtn) payAllBtn.style.display = _rcBalance > 0 ? '' : 'none';

  updateReceiveClientAfterHint();
  document.getElementById('receiveClientAmount')?.focus();
}

// سداد كامل المديونية بضغطة
function setReceiveClientFullAmount() {
  const el = document.getElementById('receiveClientAmount');
  if (!el) return;
  el.value = _rcBalance > 0 ? _rcBalance : '';
  updateReceiveClientAfterHint();
  el.focus();
}
window.setReceiveClientFullAmount = setReceiveClientFullAmount;

// المتبقي بعد الدفعة — لايف، وتحذير لو الدفعة أكبر من المديونية
function updateReceiveClientAfterHint() {
  const hint = document.getElementById('receiveClientAfterHint');
  if (!hint) return;
  const amount = Number(document.getElementById('receiveClientAmount')?.value || 0);
  if (!amount || _rcBalance <= 0) {
    hint.textContent = '';
    hint.classList.remove('is-short');
    return;
  }
  const after = elosRound((_rcBalance - amount));
  const over = after < 0;
  hint.textContent = over
    ? `⚠️ المبلغ أكبر من المديونية بـ ${fmt(Math.abs(after))} ج.م`
    : (after === 0 ? '✅ الدفعة دي هتقفل المديونية بالكامل' : `المتبقي بعد الدفعة: ${fmt(after)} ج.م`);
  hint.classList.toggle('is-short', over);
}
window.updateReceiveClientAfterHint = updateReceiveClientAfterHint;

// Update wallet select for receive client payment
async function updateReceiveClientWalletSelect() {
  const method = document.getElementById('receiveClientMethod')?.value || 'cash';
  const walletGroup = document.getElementById('receiveClientWalletGroup');
  const walletSelect = document.getElementById('receiveClientWalletSelect');
  
  if (!walletGroup || !walletSelect) return;
  
  // Show wallet select for mobile_wallet and bank, hide for cash
  if (method === 'mobile_wallet' || method === 'bank') {
    walletGroup.style.display = 'block';
    await updateWalletSelect(method, 'receiveClientWalletSelect');
  } else {
    walletGroup.style.display = 'none';
  }
}

// Close Receive Client Modal
function closeReceiveClientModal() {
  document.getElementById('receiveClientModal').classList.remove('show');
}

// On Client Select Change
// (onClientSelectChange اتشالت — اختيار العميل بقى من الأوتوكومبليت
//  عبر pickReceiveClient اللي بيعرض المديونية ويحدّث المتبقي)

// Confirm Receive Client Payment
async function confirmReceiveClient() {
  const clientId = document.getElementById('receiveClientId').value;
  const amount = Number(document.getElementById('receiveClientAmount').value || 0);
  const method = document.getElementById('receiveClientMethod').value;
  const notes = document.getElementById('receiveClientNotes').value.trim();

  if (!clientId) {
    showToast('الرجاء اختيار العميل', 'error');
    return;
  }

  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('receiveClientAmount').focus();
    return;
  }

  const client = clientsListForPOS.find(c => c.id == clientId);

  // Show button loading
  const btn = document.querySelector('#receiveClientModal .btn-success');
  UILoader.buttonLoading(btn, true);

  try {
    // تحديد نوع المحفظة بناءً على طريقة الدفع
    let walletType = 'cash';
    if (method === 'mobile_wallet' || method === 'instapay') {
      walletType = 'mobile_wallet';
    } else if (method === 'bank') {
      walletType = 'bank';
    }
    
    // Get wallet_id if method is mobile_wallet or bank
    const walletSelect = document.getElementById('receiveClientWalletSelect');
    const walletId = (method === 'mobile_wallet' || method === 'bank') && walletSelect?.value 
      ? parseInt(walletSelect.value) : null;

    // Send to backend (using unified API)
    await API.clients.payment({
      client_id: clientId,
      amount: amount,
      payment_method: method,
      wallet_type: walletType, // للتوافق العكسي
      wallet_id: walletId, // المحفظة المحددة
      notes: notes || `تحصيل من نقطة البيع`,
      from_pos: true // علامة أن الاستلام من نقطة البيع
    });

    // Clear clients cache to get fresh data
    API.clearCache('clients');

    // ⚠️ لا نسجل في shiftTransactions هنا!
    // لأن الـ backend يسجل في cash_ledger وهو المصدر الرئيسي
    // التسجيل المزدوج يسبب ظهور العملية مرتين في سجل الحركات

    // Close modal
    closeReceiveClientModal();

    // Refresh cash drawer
    await loadCashDrawerData();

    // Show success
    SoundFX.play('success');
    showToast(`✅ تم استلام ${fmt(amount)} ج.م من العميل: ${client?.name}`, 'success', 4000);

  } catch (error) {
    Logger.error('Receive client payment error:', error);
    showToast('فشل في الاستلام: ' + translateError(error.message), 'error');
  } finally {
    UILoader.buttonLoading(btn, false);
  }
}

// Close modals on backdrop click
document.getElementById('paySupplierModal')?.addEventListener('click', function(e) {
  if (e.target === this) closePaySupplierModal();
});

document.getElementById('receiveClientModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeReceiveClientModal();
});

// ═══════════════════════════════════════════════════════════════
// 📥 PURCHASE DEVICE FROM CUSTOMER (شراء جهاز من زبون)
// ═══════════════════════════════════════════════════════════════

let purchaseDrawerBalance = 0;
let purchasePendingData = null; // بيانات الشراء المعلقة لحين إتمام السحب

// Open Purchase Modal (شراء من زبون)
async function openPurchaseModal() {
  // إغلاق أي مودالات مفتوحة أولاً
  ModalSystem.closeAll('purchaseModal');

  // Reset form - بيانات الزبون (+ فك أي ربط عميل من فتحة سابقة)
  document.getElementById('purchaseCustomerName').value = '';
  document.getElementById('purchaseCustomerPhone').value = '';
  document.getElementById('purchaseClientId').value = '';
  document.getElementById('purchaseLinkedClientInfo').style.display = 'none';
  const _acDd = document.getElementById('purchaseClientSuggestions');
  if (_acDd) _acDd.style.display = 'none';

  // أوتوكومبليت العملاء (مرة واحدة — الحارس جواها)
  initPurchaseClientAutocomplete();

  // 📎 صور بطاقة البائع (اختياري) — بتتفرّغ مع كل فتحة
  if (window.ElosPurchasePhotos) {
    ElosPurchasePhotos.clear('posBuy');
    ElosPurchasePhotos.mount(document.getElementById('purchasePhotosBox'), 'posBuy');
  }

  // Reset form - بيانات الجهاز
  document.getElementById('purchaseDeviceType').value = '';
  const customTypeField = document.getElementById('purchaseCustomTypeField');
  if (customTypeField) customTypeField.style.display = 'none';
  const customType = document.getElementById('purchaseCustomType');
  if (customType) customType.value = '';

  document.getElementById('purchaseDeviceModel').value = '';
  document.getElementById('purchaseDeviceStorage').value = '';
  document.getElementById('purchaseDeviceRam').value = '';
  document.getElementById('purchaseDeviceColor').value = '';
  document.getElementById('purchaseDeviceCondition').value = 'used';

  // الحقول الجديدة
  const batteryInput = document.getElementById('purchaseDeviceBattery');
  if (batteryInput) batteryInput.value = '';
  const boxSelect = document.getElementById('purchaseDeviceBox');
  if (boxSelect) boxSelect.value = 'without_box';
  document.getElementById('purchaseDeviceImei').value = '';
  const imei2Input = document.getElementById('purchaseDeviceImei2');
  if (imei2Input) imei2Input.value = '';

  // Reset RAM/Battery visibility - RAM visible, Battery hidden by default
  const ramField = document.getElementById('purchaseRamField');
  const batteryField = document.getElementById('purchaseBatteryField');
  if (ramField) ramField.style.display = 'block';
  if (batteryField) batteryField.style.display = 'none';
  elosToggleCyclesField('purchaseCyclesField', 'purchaseDeviceCycles', false);

  // التقييم والدفع
  document.getElementById('purchaseDeviceCost').value = '';
  document.getElementById('purchaseDevicePrice').value = '';
  if (window.ElosAutoPrice) ElosAutoPrice.clear(document.getElementById('purchaseDevicePrice'));
  const purchaseWholesaleEl = document.getElementById('purchaseDeviceWholesale');
  if (purchaseWholesaleEl) purchaseWholesaleEl.value = '';
  document.getElementById('purchasePaymentMethod').value = 'cash';
  document.getElementById('purchaseNotes').value = '';

  // Load drawer balance
  await loadPurchaseDrawerBalance();
  
  // ✅ تحميل المحافظ عند فتح المودال
  await loadPaymentWallets();
  await updatePOSPurchaseWalletsList();

  // Show modal
  document.getElementById('purchaseModal').style.display = 'flex';

  // Focus on customer name
  setTimeout(() => document.getElementById('purchaseCustomerName')?.focus(), 100);
}

// Toggle custom type field visibility
function togglePurchaseCustomType() {
  const typeSelect = document.getElementById('purchaseDeviceType');
  const customField = document.getElementById('purchaseCustomTypeField');

  if (typeSelect && customField) {
    if (typeSelect.value === 'Other') {
      customField.style.display = 'block';
      document.getElementById('purchaseCustomType')?.focus();
    } else {
      customField.style.display = 'none';
    }
  }
}

// Toggle RAM/Battery fields based on device type (Apple vs Others)
function togglePurchaseRamBattery() {
  const typeValue = document.getElementById('purchaseDeviceType')?.value || '';
  const ramField = document.getElementById('purchaseRamField');
  const batteryField = document.getElementById('purchaseBatteryField');
  const ramInput = document.getElementById('purchaseDeviceRam');
  const batteryInput = document.getElementById('purchaseDeviceBattery');

  // Apple: Show battery, Hide RAM
  // Others: Show RAM, Hide battery
  if (typeValue === 'Apple') {
    if (batteryField) batteryField.style.display = 'block';
    if (ramField) ramField.style.display = 'none';
    if (ramInput) ramInput.value = '';
  } else {
    if (batteryField) batteryField.style.display = 'none';
    if (batteryInput) batteryInput.value = '';
    if (ramField) ramField.style.display = 'block';
  }
  // 🔁 دورات الشحن: أبل + مش جديد
  elosToggleCyclesField('purchaseCyclesField', 'purchaseDeviceCycles',
    typeValue === 'Apple' && (document.getElementById('purchaseDeviceCondition')?.value || 'used') !== 'new');
}

// Load drawer balance for purchase (all wallets)
async function loadPurchaseDrawerBalance() {
  try {
    // بعت وقت آخر تقفيل شفت للـ API
    // ✅ PATCH 3: Use SessionCache
    // ✅ v1.2.3: Per-User closing time
    // ✅ v1.2.5: Per-User wallet balance
    const closingTimeKeyPurchase = getLastClosingTimeKey();
    const lastClosingTime = SessionCache.get(closingTimeKeyPurchase, false) || '';
    const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const userId = currentUser?.id;
    let url = 'elos-db://drawer-wallets-balance';
    const params = [];
    if (lastClosingTime) {
      params.push(`after=${encodeURIComponent(lastClosingTime)}`);
    }
    if (userId) {
      params.push(`user_id=${userId}`);
    }
    if (params.length > 0) {
      url += '?' + params.join('&');
    }
    Logger.log('[PURCHASE] Loading drawer balance, lastClosingTime:', lastClosingTime, 'user_id:', userId);
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      Logger.log('[PURCHASE] Drawer wallets response:', data);
      // رصيد الكاش
      purchaseDrawerBalance = Number(data.cash || 0);
      // أرصدة كل المحافظ
      purchaseWalletBalances = {
        cash: Number(data.cash || 0),
        mobile_wallet: Number(data.mobile_wallet || 0),
        bank: Number(data.bank || 0)
      };
      Logger.log('[PURCHASE] Final balances - Cash:', purchaseDrawerBalance, 'All:', purchaseWalletBalances);
    } else {
      Logger.error('[PURCHASE] Failed to fetch drawer balance, status:', res.status);
    }
  } catch (e) {
    Logger.error('[PURCHASE] Failed to load drawer balance:', e);
    purchaseDrawerBalance = 0;
    purchaseWalletBalances = { cash: 0, mobile_wallet: 0, bank: 0 };
  }
  updatePurchasePaymentInfo();
}

// أرصدة المحافظ في الدرج
let purchaseWalletBalances = {
  cash: 0,
  mobile_wallet: 0,
  bank: 0
};

// Update purchase payment info (show wallet balance warning)
function updatePurchasePaymentInfo() {
  const method = document.getElementById('purchasePaymentMethod')?.value;
  const cost = Number(document.getElementById('purchaseDeviceCost')?.value || 0);
  const drawerInfo = document.getElementById('purchaseDrawerInfo');
  const drawerBalanceEl = document.getElementById('purchaseDrawerBalance');
  const warningEl = document.getElementById('purchaseDrawerWarning');

  // تحديد المحفظة حسب طريقة الدفع
  const walletLabels = {
    'cash': '💵 كاش سائل',
    'transfer': '📱 محفظة إلكترونية',
    'bank': '🏦 رصيد بنكي'
  };

  if (method === 'cash' || method === 'transfer' || method === 'bank') {
    drawerInfo.style.display = 'block';

    // تحديد الرصيد المناسب
    let balance = 0;
    let walletKey = 'cash';
    if (method === 'transfer') {
      walletKey = 'mobile_wallet';
      balance = purchaseWalletBalances.mobile_wallet || 0;
    } else if (method === 'bank') {
      walletKey = 'bank';
      balance = purchaseWalletBalances.bank || 0;
    } else {
      balance = purchaseDrawerBalance || 0;
    }

    // تحديث النص
    document.querySelector('#purchaseDrawerInfo > div:first-child > span:first-child').textContent =
      `رصيد ${walletLabels[method] || 'المحفظة'}:`;
    drawerBalanceEl.textContent = fmt(balance) + ' ج.م';

    // Check if wallet has enough
    if (cost > 0 && cost > balance) {
      warningEl.style.display = 'block';
      drawerBalanceEl.style.color = 'var(--danger)';
      // تحديث رسالة التحذير
      warningEl.innerHTML = `
        <div style="font-size: 11px; color: #ef4444;">
          ⚠️ رصيد ${walletLabels[method]} غير كافي! سيتم طلب إذن سحب من الخزينة الرئيسية
        </div>
      `;
    } else {
      warningEl.style.display = 'none';
      drawerBalanceEl.style.color = 'var(--success)';
    }
  } else {
    // offset - لا يحتاج رصيد
    drawerInfo.style.display = 'none';
  }
}

// Close Purchase Modal
function closePurchaseModal() {
  document.getElementById('purchaseModal').style.display = 'none';
  purchasePendingData = null;
  // Reset client link
  unlinkPurchaseClient();
}

// ═══════════════════════════════════════════════════════════════
// 👥 CLIENT SEARCH & LINK - بحث وربط العملاء
// ═══════════════════════════════════════════════════════════════

let purchaseClientsCache = [];

// فتح موديل البحث في العملاء
// (openPurchaseClientSearch/closePurchaseClientSearch اتشالوا — البحث بقى
//  أوتوكومبليت جوة خانتي الاسم/التليفون: initPurchaseClientAutocomplete تحت)

// تحميل العملاء
async function loadPurchaseClientsCache() {
  try {
    const res = await fetch('elos-db://clients');
    Logger.log('[PURCHASE] Clients API response status:', res.status);
    if (res.ok) {
      const data = await res.json();
      Logger.log('[PURCHASE] Clients data received:', data?.length || 0, 'items');
      purchaseClientsCache = Array.isArray(data) ? data : (data.clients || []);
      Logger.log('[PURCHASE] Clients cache loaded:', purchaseClientsCache.length, 'clients');
    } else {
      Logger.error('[PURCHASE] Clients API error:', res.status);
    }
  } catch (e) {
    Logger.error('[PURCHASE] Error loading clients:', e);
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔍 أوتوكومبليت العملاء في مودال الشراء — بديل مودال البحث المنفصل.
// منقول من نمط repairs.js: debounce + أسهم كيبورد + Enter + إغلاق بالكليك برة.
// البناء بـ createElement/addEventListener (مش onclick strings — كانت ثغرة XSS
// لو اسم العميل فيه علامات اقتباس/HTML).
// ═══════════════════════════════════════════════════════════════
let _purchaseAcSuggestions = [];
let _purchaseAcIndex = -1;
let _purchaseAcTimer = null;
let _purchaseAcInitialized = false;

function initPurchaseClientAutocomplete() {
  if (_purchaseAcInitialized) return;
  const nameInput = document.getElementById('purchaseCustomerName');
  const phoneInput = document.getElementById('purchaseCustomerPhone');
  const dropdown = document.getElementById('purchaseClientSuggestions');
  if (!nameInput || !dropdown) return;
  _purchaseAcInitialized = true;

  const hideSuggestions = () => {
    dropdown.style.display = 'none';
    _purchaseAcIndex = -1;
  };

  const onQueryInput = (sourceInput) => {
    // المستخدم بيعدل يدوي → أي ربط سابق يتلغى (زي مودال البحث القديم)
    if (document.getElementById('purchaseClientId').value) unlinkPurchaseClient();
    checkPurchaseClientExists();

    const query = sourceInput.value.trim().toLowerCase();
    if (query.length < 2) {
      hideSuggestions();
      return;
    }

    clearTimeout(_purchaseAcTimer);
    _purchaseAcTimer = setTimeout(async () => {
      if (purchaseClientsCache.length === 0) await loadPurchaseClientsCache();
      _purchaseAcSuggestions = purchaseClientsCache.filter(c =>
        (c.name || '').toLowerCase().includes(query) ||
        String(c.phone || '').includes(query)
      ).slice(0, 10);
      _purchaseAcIndex = -1;

      if (_purchaseAcSuggestions.length === 0) {
        hideSuggestions();
        return;
      }
      renderPurchaseClientSuggestions(dropdown);
      dropdown.style.display = 'block';
    }, 250);
  };

  const onKeyNav = (e) => {
    if (dropdown.style.display === 'none' || _purchaseAcSuggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      _purchaseAcIndex = Math.min(_purchaseAcIndex + 1, _purchaseAcSuggestions.length - 1);
      highlightPurchaseSuggestion(dropdown);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      _purchaseAcIndex = Math.max(_purchaseAcIndex - 1, 0);
      highlightPurchaseSuggestion(dropdown);
    } else if (e.key === 'Enter' && _purchaseAcIndex >= 0) {
      e.preventDefault();
      const c = _purchaseAcSuggestions[_purchaseAcIndex];
      selectPurchaseClient(c.id, c.name || '', c.phone || '');
    } else if (e.key === 'Escape') {
      hideSuggestions();
    }
  };

  nameInput.addEventListener('input', () => onQueryInput(nameInput));
  phoneInput?.addEventListener('input', () => onQueryInput(phoneInput));
  nameInput.addEventListener('keydown', onKeyNav);
  phoneInput?.addEventListener('keydown', onKeyNav);

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#purchaseCustomerName') &&
        !e.target.closest('#purchaseCustomerPhone') &&
        !e.target.closest('#purchaseClientSuggestions')) {
      hideSuggestions();
    }
  });

  // ⌨️ تسلسل الإدخال بـ Enter: الموديل ← IMEI 1 ← IMEI 2 ← سعر الشراء.
  // مهم للسكانر: أغلب الأجهزة بتبعت Enter تلقائي بعد الكود، فبدل ما الـ Enter
  // يضيع (أو يعمل حاجة مش مقصودة) بينقل للخانة اللي بعدها — الكاشير يسكان
  // الـ IMEI الأول والتاني ورا بعض من غير ما يلمس الماوس.
  const purchaseFlow = [
    ['purchaseDeviceModel', 'purchaseDeviceImei'],
    ['purchaseDeviceImei', 'purchaseDeviceImei2'],
    ['purchaseDeviceImei2', 'purchaseDeviceCost']
  ];
  purchaseFlow.forEach(([fromId, toId]) => {
    document.getElementById(fromId)?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      const next = document.getElementById(toId);
      if (next) { next.focus(); if (next.select) next.select(); }
    });
  });
}

function renderPurchaseClientSuggestions(dropdown) {
  dropdown.innerHTML = '';
  _purchaseAcSuggestions.forEach((c, i) => {
    const item = document.createElement('div');
    item.className = 'client-suggestion-item';
    item.dataset.index = i;

    const right = document.createElement('span');
    right.className = 'client-name';
    right.textContent = c.name || 'بدون اسم';

    const phone = document.createElement('span');
    phone.className = 'client-phone';
    phone.textContent = c.phone || '';

    const balance = document.createElement('span');
    balance.className = 'client-balance';
    const bal = Number(c.balance || 0);
    if (bal > 0) {
      balance.textContent = `عليه ${fmt(bal)}`;
      balance.style.color = 'var(--danger)';
    }

    item.append(right, phone, balance);
    item.addEventListener('click', () => selectPurchaseClient(c.id, c.name || '', c.phone || ''));
    dropdown.appendChild(item);
  });
}

function highlightPurchaseSuggestion(dropdown) {
  dropdown.querySelectorAll('.client-suggestion-item').forEach((el, i) => {
    el.classList.toggle('active', i === _purchaseAcIndex);
    if (i === _purchaseAcIndex) el.scrollIntoView({ block: 'nearest' });
  });
}

// اختيار عميل (من الأوتوكومبليت)
function selectPurchaseClient(id, name, phone) {
  document.getElementById('purchaseClientId').value = id;
  document.getElementById('purchaseCustomerName').value = name;
  document.getElementById('purchaseCustomerPhone').value = phone;

  // إظهار معلومات العميل المرتبط
  document.getElementById('purchaseLinkedClientInfo').style.display = 'block';
  document.getElementById('purchaseLinkedClientName').textContent = name;

  // إخفاء خيار الحفظ كعميل جديد + قفل الاقتراحات
  document.getElementById('purchaseSaveAsClientOption').style.display = 'none';
  const dd = document.getElementById('purchaseClientSuggestions');
  if (dd) dd.style.display = 'none';
  _purchaseAcIndex = -1;

  showToast(`✅ تم ربط العميل: ${name}`, 'success');
}

// إلغاء ربط العميل
function unlinkPurchaseClient() {
  document.getElementById('purchaseClientId').value = '';
  document.getElementById('purchaseLinkedClientInfo').style.display = 'none';
  document.getElementById('purchaseLinkedClientName').textContent = '';
  // تفعيل خيار الحفظ كعميل جديد لو فيه بيانات
  checkPurchaseClientExists();
}

// التحقق من وجود العميل وإظهار خيار الحفظ
let purchaseClientCheckTimeout = null;
function checkPurchaseClientExists() {
  // لو فيه عميل مرتبط، لا نعمل شيء
  if (document.getElementById('purchaseClientId').value) return;

  clearTimeout(purchaseClientCheckTimeout);
  purchaseClientCheckTimeout = setTimeout(async () => {
    const name = document.getElementById('purchaseCustomerName').value.trim();
    const phone = document.getElementById('purchaseCustomerPhone').value.trim();

    if (!name && !phone) {
      document.getElementById('purchaseSaveAsClientOption').style.display = 'none';
      return;
    }

    // بحث في الكاش
    const exists = purchaseClientsCache.some(c =>
      (phone && c.phone === phone) ||
      (name && (c.name || '').toLowerCase() === name.toLowerCase())
    );

    if (exists) {
      document.getElementById('purchaseSaveAsClientOption').style.display = 'none';
    } else {
      document.getElementById('purchaseSaveAsClientOption').style.display = 'block';
    }
  }, 300);
}

// ═══════════════════════════════════════════════════════════════
// 🖨️ PRINT PURCHASE RECEIPT - طباعة فاتورة شراء من العميل
// ═══════════════════════════════════════════════════════════════
async function printPurchaseReceipt() {
  // Get form data
  const customerName = document.getElementById('purchaseCustomerName').value.trim();
  const customerPhone = document.getElementById('purchaseCustomerPhone').value.trim();

  let type = document.getElementById('purchaseDeviceType').value.trim();
  if (type === 'Other') {
    type = document.getElementById('purchaseCustomType')?.value.trim() || '';
  }

  const model = document.getElementById('purchaseDeviceModel').value.trim();
  const imei = document.getElementById('purchaseDeviceImei').value.trim();
  const storage = document.getElementById('purchaseDeviceStorage').value.trim();
  const ram = document.getElementById('purchaseDeviceRam').value.trim();
  const color = document.getElementById('purchaseDeviceColor').value.trim();
  const condition = document.getElementById('purchaseDeviceCondition').value;
  const cost = Number(document.getElementById('purchaseDeviceCost').value || 0);
  const method = document.getElementById('purchasePaymentMethod').value;

  // Validations
  if (!customerName) {
    showToast('الرجاء إدخال اسم الزبون أولاً', 'error');
    return;
  }
  if (!type || !model) {
    showToast('الرجاء إدخال بيانات الجهاز أولاً', 'error');
    return;
  }
  if (cost <= 0) {
    showToast('الرجاء إدخال سعر الشراء', 'error');
    return;
  }

  // Get settings
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const companyName = settings.companyName || ElosBrand.fallback();
  const companyLogo = settings.companyLogo || '';
  const paperWidth = settings.printerPaperWidth === '58' ? '54mm' : '72mm';
  const pageSize = settings.printerPaperWidth || '80';

  // Format date/time
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn');
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  // Generate invoice number
  const invoiceNumber = `PUR-${Date.now().toString().slice(-8)}`;

  // Translate condition
  const conditionMap = {
    'new': 'جديد',
    'like_new': 'كالجديد',
    'used': 'مستعمل',
    'faulty': 'عاطل'
  };
  const conditionAr = conditionMap[condition] || condition;

  // Translate payment method
  const methodMap = {
    'cash': 'كاش',
    'transfer': 'تحويل',
    'bank': 'تحويل بنكي'
  };
  const methodAr = methodMap[method] || method;

  // Device details
  const deviceDetails = [storage, ram, color, conditionAr].filter(Boolean).join(' - ');

  // ✅ استخدام التصميم المشترك لإيصال الشراء
  const receiptHTML = buildPurchaseReceiptHTML({
    invoiceNumber,
    dateStr,
    timeStr,
    sellerName: customerName,
    sellerPhone: customerPhone,
    deviceName: `${type} ${model}`,
    deviceDetails,
    deviceImei: imei,
    cost,
    paymentMethod: methodAr
  });

  // ✅ طباعة مباشرة أو عبر نافذة
  const _pb = window.printBridge || (window.parent && window.parent.printBridge) || null;
  if (settings.printerSilentMode && _pb) {
    _pb.printSilent({ htmlContent: receiptHTML, deviceName: settings.printerDeviceName || undefined });
    showToast('🖨️ تم إرسال إيصال الشراء للطابعة', 'success');
  } else {
    const printWindow = window.open('', '_blank', 'width=350,height=700');
    if (!printWindow) { showToast('فشل فتح نافذة الطباعة', 'error'); return; }
    printWindow.document.write(receiptHTML + '<script>setTimeout(()=>{window.print();setTimeout(()=>window.close(),500)},300)<\/script>');
    printWindow.document.close();
    showToast('جاري طباعة إيصال الشراء...', 'info');
  }
}

// Confirm Purchase from Customer
async function confirmPurchaseFromCustomer() {
  const customerName = document.getElementById('purchaseCustomerName').value.trim();
  const customerPhone = document.getElementById('purchaseCustomerPhone').value.trim();
  const clientId = document.getElementById('purchaseClientId')?.value || '';
  const saveAsClient = document.getElementById('purchaseSaveAsClient')?.checked || false;

  // نوع الجهاز (مع دعم "أخرى")
  let type = document.getElementById('purchaseDeviceType').value.trim();
  if (type === 'Other') {
    type = document.getElementById('purchaseCustomType')?.value.trim() || '';
  }

  const model = document.getElementById('purchaseDeviceModel').value.trim();
  const imei = document.getElementById('purchaseDeviceImei').value.trim();
  const imei2 = document.getElementById('purchaseDeviceImei2')?.value.trim() || '';
  const storage = document.getElementById('purchaseDeviceStorage').value.trim();
  const ram = document.getElementById('purchaseDeviceRam').value.trim();
  const color = document.getElementById('purchaseDeviceColor').value.trim();
  const condition = document.getElementById('purchaseDeviceCondition').value;
  const battery = document.getElementById('purchaseDeviceBattery')?.value || '';
  const batteryCycles = document.getElementById('purchaseDeviceCycles')?.value || ''; // 🔁 M187
  const box = document.getElementById('purchaseDeviceBox')?.value || 'without_box';
  const cost = Number(document.getElementById('purchaseDeviceCost').value || 0);
  const price = Number(document.getElementById('purchaseDevicePrice').value || 0);
  const wholesale = Number(document.getElementById('purchaseDeviceWholesale')?.value || 0);
  const ntraTax = Number(document.getElementById('purchaseNtraTax')?.value || 0);
  const method = document.getElementById('purchasePaymentMethod').value;
  const notes = document.getElementById('purchaseNotes').value.trim();

  // Validations
  if (!customerName) {
    showToast('الرجاء إدخال اسم الزبون', 'error');
    document.getElementById('purchaseCustomerName').focus();
    return;
  }
  if (!type) {
    showToast('الرجاء اختيار نوع الجهاز', 'error');
    document.getElementById('purchaseDeviceType').focus();
    return;
  }
  if (!model) {
    showToast('الرجاء إدخال موديل الجهاز', 'error');
    document.getElementById('purchaseDeviceModel').focus();
    return;
  }
  if (cost <= 0) {
    showToast('الرجاء إدخال سعر الشراء', 'error');
    document.getElementById('purchaseDeviceCost').focus();
    return;
  }
  // 📎 افحص حدود الصور قبل أي حاجة (الجهاز بيتسجل في نداء واحد)
  if (window.ElosPurchasePhotos) {
    const photoErr = ElosPurchasePhotos.check(ElosPurchasePhotos.get('posBuy'));
    if (photoErr) { showToast(photoErr, 'error'); return; }
  }

  // ═══════════════════════════════════════════════════════════════
  // 🚫 BLACKLIST CHECK - التحقق من IMEI قبل الشراء
  // ═══════════════════════════════════════════════════════════════
  if (imei && imei.length >= 10) {
    try {
      const checkRes = await fetch(`elos-db://check-imei/${imei}`);
      const checkData = await checkRes.json();

      if (checkData.warnings && checkData.warnings.length > 0) {
        let warningMessages = checkData.warnings.map(w => {
          if (w.type === 'blacklist') {
            return `🚫 تحذير خطير!\n${w.message}\nالسبب: ${w.reason}\nالمالك: ${w.owner || '-'}\nالتواصل: ${w.phone || '-'}`;
          } else if (w.type === 'duplicate') {
            return `⚠️ ${w.message}\n${w.device}`;
          }
          return w.message;
        }).join('\n\n');

        const proceed = await showConfirm(warningMessages + '\n\nهل تريد المتابعة رغم ذلك؟', 'متابعة', 'إلغاء', 'warning');
        if (!proceed) {
          showToast('تم إلغاء الشراء', 'info');
          return;
        }
      }
    } catch (e) {
      Logger.warn('[PURCHASE] Error checking IMEI1:', e);
    }
  }

  // فحص IMEI الثاني إذا كان موجود
  if (imei2 && imei2.length >= 10 && imei2 !== imei) {
    try {
      const checkRes = await fetch(`elos-db://check-imei/${imei2}`);
      const checkData = await checkRes.json();

      if (checkData.warnings && checkData.warnings.length > 0) {
        let warningMessages = checkData.warnings.map(w => {
          if (w.type === 'blacklist') {
            return `🚫 تحذير خطير! (IMEI2)\n${w.message}\nالسبب: ${w.reason}\nالمالك: ${w.owner || '-'}\nالتواصل: ${w.phone || '-'}`;
          } else if (w.type === 'duplicate') {
            return `⚠️ ${w.message} (IMEI2)\n${w.device}`;
          }
          return w.message;
        }).join('\n\n');

        const proceed = await showConfirm(warningMessages + '\n\nهل تريد المتابعة رغم ذلك؟', 'متابعة', 'إلغاء', 'warning');
        if (!proceed) {
          showToast('تم إلغاء الشراء', 'info');
          return;
        }
      }
    } catch (e) {
      Logger.warn('[PURCHASE] Error checking IMEI2:', e);
    }
  }

  // ✅ الحصول على المحفظة المحددة (للمحافظ الإلكترونية والحسابات البنكية)
  const walletSelect = document.getElementById('posPurchaseWalletSelect');
  const walletId = (method === 'transfer' || method === 'bank') && walletSelect?.value 
    ? parseInt(walletSelect.value) : null;
  
  // تحديد رصيد المحفظة المناسبة
  // ⚠️ نستخدم purchaseWalletBalances اللي اتحملت صح (مع after + user_id) من loadPurchaseDrawerBalance()
  // بدل ما نعمل fetch جديد بدون after ونجيب رصيد الخزينة كلها
  let currentWalletBalance = 0;
  let walletType = 'cash';
  if (method === 'cash') {
    currentWalletBalance = purchaseDrawerBalance || 0;
    walletType = 'cash';
  } else if (method === 'transfer') {
    currentWalletBalance = purchaseWalletBalances.mobile_wallet || 0;
    walletType = 'mobile_wallet';
  } else if (method === 'bank') {
    currentWalletBalance = purchaseWalletBalances.bank || 0;
    walletType = 'bank';
  }

  // If insufficient balance, show withdrawal modal (for cash, transfer, bank)
  if ((method === 'cash' || method === 'transfer' || method === 'bank') && cost > currentWalletBalance) {
    // Save pending purchase data
    purchasePendingData = {
      customerName,
      customerPhone,
      clientId,
      saveAsClient,
      type,
      model,
      imei,
      imei2,
      storage,
      ram,
      color,
      condition,
      battery,
      batteryCycles,
      box,
      cost,
      price,
      ntraTax,
      method,
      walletType,
      walletId, // ✅ المحفظة المحددة
      notes
    };
    // Open withdrawal modal with wallet info
    openDrawerWithdrawalModal(cost, currentWalletBalance, walletType);
    return;
  }

  // Proceed with purchase
  await executePurchaseFromCustomer({
    customerName,
    customerPhone,
    clientId,
    saveAsClient,
    type,
    model,
    imei,
    imei2,
    storage,
    ram,
    color,
    condition,
    battery,
    batteryCycles,
    box,
    cost,
    price,
    wholesale,
    ntraTax,
    method,
    walletId, // ✅ المحفظة المحددة
    notes
  });
}

// Execute purchase from customer (actual API call)
async function executePurchaseFromCustomer(data) {
  UILoader.show('جاري تنفيذ عملية الشراء...', 'purchase');

  try {
    // Call API to buy device from customer
    const res = await fetch('elos-db://buy-device-from-customer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_name: data.customerName,
        customer_phone: data.customerPhone,
        client_id: data.clientId || null,
        save_as_client: data.saveAsClient || false,
        type: data.type,
        model: data.model,
        imei: data.imei,
        imei2: data.imei2 || '',
        storage: data.storage,
        ram: data.ram || '',
        color: data.color,
        condition: data.condition,
        battery: data.battery || '',
        battery_cycles: data.batteryCycles || '', // 🔁 M187 — السيرفر بيطبّق قاعدة أبل المستعمل
        box: data.box || 'without_box',
        purchase_cost: data.cost,
        expected_price: data.price || Math.round(data.cost * 1.2),
        wholesale_price: data.wholesale || 0,
        ntra_tax: data.ntraTax || 0,
        payment_method: data.method,
        wallet_type: data.method === 'cash' ? 'cash' : (data.method === 'transfer' ? 'mobile_wallet' : 'bank'), // للتوافق العكسي
        wallet_id: data.walletId || null, // ✅ المحفظة المحددة
        notes: data.notes,
        // 📎 صور بطاقة البائع — من غير صور المفتاح مش بيتبعت (السلوك القديم)
        ...(window.ElosPurchasePhotos && ElosPurchasePhotos.get('posBuy').length ? { attachments: ElosPurchasePhotos.get('posBuy') } : {}),
        // 🧵 خانات الماكينة — {} في الموبايل
        ...(window.ELOS_INDUSTRY ? ELOS_INDUSTRY.readMachineFields('pbuy') : {})
      })
    });

    if (!res.ok) {
      throw new Error(await res.text());
    }

    const result = await res.json();

    // ⚠️ لا نسجل في shiftTransactions هنا!
    // لأن الـ backend يسجل في cash_ledger وهو المصدر الرئيسي
    // التسجيل المزدوج يسبب ظهور العملية مرتين في سجل الحركات

    // Close modal
    closePurchaseModal();
    if (window.ElosPurchasePhotos) ElosPurchasePhotos.clear('posBuy');

    // Invalidate cache and refresh
    SmartCache.invalidate();
    await search();
    await loadCashDrawerData();

    // Notify other pages
    localStorage.setItem('pos_data_updated', Date.now().toString());

    // 🏷️ لو الجهاز اتسجل بشركة جديدة، يبان زرها في الفلاتر على طول
    refreshPosCustomBrandFilters();

    // Show success
    SoundFX.play('success');
    showToast(`✅ تم شراء ${data.type} ${data.model} بنجاح`, 'success', 3000);

    // Reload clients cache if client was created
    if (result.clientCreated) {
      loadPurchaseClientsCache();
    }

    // ✅ مودال طباعة إيصال الشراء
    showPostPurchasePrintDialog(data);

  } catch (error) {
    Logger.error('Purchase from customer error:', error);
    SoundFX.play('error');
    showToast('فشل عملية الشراء: ' + translateError(error.message), 'error');
  } finally {
    UILoader.hide('purchase');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🏦 DRAWER WITHDRAWAL MODAL (إذن سحب من الخزينة الرئيسية)
// ═══════════════════════════════════════════════════════════════

let withdrawalRequiredAmount = 0;
let withdrawalCurrentDrawer = 0;
let withdrawalTargetWallet = 'cash'; // المحفظة المستهدفة للسحب

// Open Drawer Withdrawal Modal
async function openDrawerWithdrawalModal(requiredAmount, currentWalletBalance, walletType = 'cash') {
  withdrawalRequiredAmount = requiredAmount;
  withdrawalCurrentDrawer = currentWalletBalance;
  withdrawalTargetWallet = walletType;

  const shortage = requiredAmount - currentWalletBalance;

  // تسميات المحافظ
  const walletLabels = {
    'cash': '💵 كاش سائل',
    'mobile_wallet': '📱 محفظة إلكترونية',
    'bank': '🏦 رصيد بنكي'
  };

  const walletLabel = walletLabels[walletType] || walletLabels['cash'];

  // Update display values
  document.getElementById('withdrawalRequiredAmount').textContent = fmt(requiredAmount) + ' ج.م';
  document.getElementById('withdrawalDrawerBalance').textContent = fmt(currentWalletBalance) + ' ج.م';
  document.getElementById('withdrawalShortage').textContent = fmt(shortage) + ' ج.م';

  // ✅ تحديث تسميات المودال حسب المحفظة المختارة (مش دايماً "درج الكاش")
  const drawerBalanceLabel = document.getElementById('withdrawalDrawerBalanceLabel');
  if (drawerBalanceLabel) {
    drawerBalanceLabel.textContent = `رصيد ${walletLabel} الحالي:`;
  }
  const warningTitle = document.getElementById('withdrawalWarningTitle');
  if (warningTitle) {
    warningTitle.textContent = `⚠️ رصيد ${walletLabel} غير كافي`;
  }
  // ✅ سطر رصيد الخزينة يوضّح إنه رصيد المحفظة المختارة جوه الخزينة
  const safeLabel = document.getElementById('withdrawalSafeBalanceLabel');
  if (safeLabel) {
    safeLabel.textContent = `رصيد ${walletLabel} في الخزينة:`;
  }

  // Set default withdrawal amount (shortage + some buffer)
  const suggestedAmount = Math.ceil(shortage / 100) * 100; // Round up to nearest 100
  document.getElementById('withdrawalAmount').value = suggestedAmount;

  // ✅ رصيد المحفظة المختارة داخل الخزينة (مش إجمالي الخزينة)
  await loadMainSafeBalance(walletType, purchasePendingData?.walletId || null);

  // Check if current user is admin or cashier
  const isAdmin = await checkIfAdmin();
  const adminAuthSection = document.getElementById('withdrawalAdminAuth');
  if (isAdmin) {
    adminAuthSection.style.display = 'none';
  } else {
    adminAuthSection.style.display = 'block';
    document.getElementById('withdrawalAdminPassword').value = '';
  }

  // Show modal
  document.getElementById('drawerWithdrawalModal').style.display = 'flex';
}

// Close Drawer Withdrawal Modal
function closeDrawerWithdrawalModal() {
  document.getElementById('drawerWithdrawalModal').style.display = 'none';
}

// Load main safe balance
// ✅ بدون باراميتر → الرصيد الإجمالي للخزنة (السلوك القديم لدفع المورد/المرتجع)
// ✅ مع walletType/walletId → رصيد المحفظة المختارة فقط جوه الخزينة (مودال شراء جهاز)
async function loadMainSafeBalance(walletType = null, walletId = null) {
  const safeBalanceEl = document.getElementById('withdrawalSafeBalance');
  try {
    // الإجمالي (لا محفظة محددة)
    if (!walletType && !walletId) {
      const res = await fetch('elos-db://main-safe-balance');
      if (res.ok) {
        const data = await res.json();
        if (safeBalanceEl) safeBalanceEl.textContent = fmt(data.balance || 0) + ' ج.م';
      }
      return;
    }

    // رصيد المحفظة المحددة داخل الخزينة (من /safe-balance اللي بيرجّع أرصدة المحافظ)
    const res = await fetch('elos-db://safe-balance');
    if (res.ok) {
      const data = await res.json();
      const wallets = Array.isArray(data.wallets) ? data.wallets : [];
      let bal;
      if (wallets.length === 0) {
        // توافق عكسي: لو مفيش مصفوفة محافظ نرجع للإجمالي
        bal = Number(data.balance || 0);
      } else if (walletId) {
        const w = wallets.find(w => Number(w.id) === Number(walletId));
        bal = w ? Number(w.balance || 0) : 0;
      } else {
        bal = wallets
          .filter(w => w.type === walletType)
          .reduce((sum, w) => sum + Number(w.balance || 0), 0);
      }
      if (safeBalanceEl) safeBalanceEl.textContent = fmt(bal) + ' ج.م';
    }
  } catch (e) {
    Logger.error('Failed to load safe balance:', e);
    if (safeBalanceEl) safeBalanceEl.textContent = '-- ج.م';
  }
}

// Check if current user is admin
async function checkIfAdmin() {
  try {
    const res = await fetch('elos-db://current-user-role');
    if (res.ok) {
      const data = await res.json();
      return data.role === 'admin';
    }
  } catch (e) {
    Logger.error('Failed to check user role:', e);
  }
  return false;
}

// Confirm Drawer Withdrawal
async function confirmDrawerWithdrawal() {
  const amount = Number(document.getElementById('withdrawalAmount').value || 0);
  const adminPassword = document.getElementById('withdrawalAdminPassword').value;
  const adminAuthSection = document.getElementById('withdrawalAdminAuth');

  // Validate amount
  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('withdrawalAmount').focus();
    return;
  }

  const shortage = withdrawalRequiredAmount - withdrawalCurrentDrawer;
  if (amount < shortage) {
    showToast(`المبلغ أقل من النقص المطلوب (${fmt(shortage)} ج.م)`, 'error');
    return;
  }

  // If admin auth required, check password
  const needsAdminAuth = adminAuthSection.style.display !== 'none';
  if (needsAdminAuth && !adminPassword) {
    showToast('الرجاء إدخال باسورد المدير', 'error');
    document.getElementById('withdrawalAdminPassword').focus();
    return;
  }

  try {
    // تسميات المحافظ للرسالة
    const walletLabels = {
      'cash': 'كاش',
      'mobile_wallet': 'محفظة إلكترونية',
      'bank': 'بنك'
    };
    const walletLabel = walletLabels[withdrawalTargetWallet] || 'كاش';

    // Call API to transfer from safe to drawer wallet
    // ✅ FIX: إرسال wallet_id عشان السحب يتسجل صح في المحفظة المحددة
    const res = await fetch('elos-db://safe-to-drawer-transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: amount,
        wallet_type: withdrawalTargetWallet,
        wallet_id: purchasePendingData?.walletId || null,
        admin_password: needsAdminAuth ? adminPassword : null,
        reason: `سحب لشراء جهاز من زبون (${walletLabel}) - ${purchasePendingData?.type} ${purchasePendingData?.model}`
      })
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(errorText);
    }

    // Close withdrawal modal
    closeDrawerWithdrawalModal();

    // ✅ تحديث رصيد المحفظة الصحيحة (مش دايماً الكاش)
    if (withdrawalTargetWallet === 'mobile_wallet') {
      purchaseWalletBalances.mobile_wallet = (purchaseWalletBalances.mobile_wallet || 0) + amount;
    } else if (withdrawalTargetWallet === 'bank') {
      purchaseWalletBalances.bank = (purchaseWalletBalances.bank || 0) + amount;
    } else {
      purchaseDrawerBalance += amount;
      purchaseWalletBalances.cash = (purchaseWalletBalances.cash || 0) + amount;
    }

    // Now proceed with the pending purchase
    if (purchasePendingData) {
      showToast(`✅ تم إضافة ${fmt(amount)} ج.م للدرج`, 'success', 2000);

      // Small delay then execute purchase
      setTimeout(async () => {
        await executePurchaseFromCustomer(purchasePendingData);
      }, 500);
    }

  } catch (error) {
    Logger.error('Drawer withdrawal error:', error);
    showToast('فشل السحب: ' + translateError(error.message), 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// ↩️ RETURN BY INVOICE (مرتجع بالفاتورة)
// ═══════════════════════════════════════════════════════════════

let allInvoicesForReturn = [];
let selectedInvoiceForReturn = null;
let selectedItemsForReturn = [];
let activeReturnIdempotencyKey = null;
// 💸 المبلغ اللي هيرجع للعميل لو أقل من المحصّل (null = كامل)
let returnCustomRefund = null;

function createReturnIdempotencyKey() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `return-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Open Return Modal
async function openReturnModal() {
  // إغلاق أي مودالات مفتوحة أولاً
  ModalSystem.closeAll('returnModal');

  // Reset state
  selectedInvoiceForReturn = null;
  activeReturnIdempotencyKey = null;
  returnCustomRefund = null;
  
  // ✅ تحميل المحافظ عند فتح المودال
  await loadPaymentWallets();
  await updatePOSReturnWalletsList();
  selectedItemsForReturn = [];

  // Reset UI
  document.getElementById('returnInvoiceSearch').value = '';
  const _rbi = document.getElementById('returnBarcodeInput'); if (_rbi) _rbi.value = '';
  const _rbm = document.getElementById('returnBarcodeMsg'); if (_rbm) _rbm.style.display = 'none';
  document.getElementById('returnInvoicesList').style.display = 'block';  // ✅ إظهار قائمة الفواتير
  document.getElementById('returnInvoiceDetails').style.display = 'none';
  document.getElementById('returnSummary').style.display = 'none';
  document.getElementById('returnReason').value = '';
  for (const k in returnRestockChoice) delete returnRestockChoice[k];
  document.getElementById('returnSelectAll').checked = false;
  updateReturnButton();

  // Show modal
  document.getElementById('returnModal').style.display = 'flex';

  // Load recent invoices
  await loadInvoicesForReturn();
}

// Close Return Modal
function closeReturnModal() {
  document.getElementById('returnModal').style.display = 'none';
  selectedInvoiceForReturn = null;
  selectedItemsForReturn = [];
  activeReturnIdempotencyKey = null;
}

// Load invoices for return
async function loadInvoicesForReturn() {
  const listDiv = document.getElementById('returnInvoicesList');
  if (!listDiv) {
    Logger.error('[RETURN] returnInvoicesList element not found');
    return;
  }

  listDiv.innerHTML = '<div style="padding: 30px; text-align: center; color: var(--muted);">جاري تحميل الفواتير...</div>';

  try {
    // إضافة timestamp لتجنب الـ caching
    const response = await fetch(`elos-db://invoices?_t=${Date.now()}`);
    if (!response.ok) throw new Error('فشل تحميل الفواتير');

    const data = await response.json();
    // التعامل مع كلا الحالتين: array مباشرة أو object به invoices
    allInvoicesForReturn = Array.isArray(data) ? data : (data.invoices || data || []);

    Logger.log('[RETURN] Loaded invoices:', allInvoicesForReturn.length);
    renderInvoicesList(allInvoicesForReturn);
  } catch (e) {
    Logger.error('[RETURN] Failed to load invoices:', e);
    listDiv.innerHTML = '<div style="padding: 30px; text-align: center; color: var(--danger);">❌ فشل تحميل الفواتير</div>';
  }
}

// Render invoices list
function renderInvoicesList(invoices) {
  const listDiv = document.getElementById('returnInvoicesList');
  if (!listDiv) {
    Logger.error('[RETURN] returnInvoicesList element not found in render');
    return;
  }

  // التأكد من أن invoices هو array
  if (!Array.isArray(invoices) || invoices.length === 0) {
    listDiv.innerHTML = '<div style="padding: 30px; text-align: center; color: var(--muted);">لا توجد فواتير</div>';
    return;
  }

  // Show recent invoices (50 max for performance)
  const recentInvoices = invoices.slice(0, 50);

  listDiv.innerHTML = recentInvoices.map(inv => {
    const date = new Date(inv.created_at).toLocaleString('ar-EG-u-nu-latn', {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });
    const total = Number(inv.total_amount || 0) - Number(inv.total_discount || 0) + Number(inv.total_extra_fees || 0);
    const isReturned = inv.status === 'returned';
    const isPartial = inv.status === 'partially_returned';

    let statusBadge = '';
    if (isReturned) statusBadge = '<span style="font-size: 10px; color: var(--danger); margin-right: 6px;">🔄 مرتجعة</span>';
    else if (isPartial) statusBadge = '<span style="font-size: 10px; color: var(--warning); margin-right: 6px;">⚠️ مرتجع جزئي</span>';

    // ✅ FIX: Show edit button for admin only on non-returned invoices
    const _cu = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
    const isAdmin = _cu.role === 'admin' || _cu.role === 'manager';
    const editBtn = (isAdmin && !isReturned) ? `
      <button onclick="event.stopPropagation(); openEditInvoiceModal('${inv.invoice_number}')"
        style="background:rgba(59,130,246,0.1); border:1px solid rgba(59,130,246,0.3); border-radius:6px; padding:4px 8px; cursor:pointer; font-size:11px; color:var(--brand, #3b82f6); margin-right:8px; white-space:nowrap;"
        title="تعديل الفاتورة">✏️ تعديل</button>` : '';

    return `
      <div class="return-invoice-item" onclick="selectInvoiceForReturn('${inv.invoice_number}')"
           style="padding: 12px 14px; border-bottom: 1px solid var(--border); cursor: pointer; transition: all 0.2s; ${isReturned ? 'opacity: 0.5;' : ''}"
           onmouseover="this.style.background='var(--hover)'" onmouseout="this.style.background=''">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <div>
            <div style="font-weight: 600; font-size: 13px; color: var(--text);">
              ${inv.invoice_number} ${statusBadge}
            </div>
            <div style="font-size: 11px; color: var(--muted); margin-top: 2px;">
              👤 ${inv.customer_name || 'عميل نقدي'} • 📅 ${date}
            </div>
            <div style="font-size: 11px; color: var(--muted); margin-top: 2px;">
              ${inv.devices_count > 0 ? `📱 ${inv.devices_count} جهاز` : ''}
              ${inv.accessories_count > 0 ? `🎧 ${inv.accessories_count} إكسسوار` : ''}
              ${inv.repair_parts_count > 0 ? `🔧 ${inv.repair_parts_count} قطعة غيار` : ''}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            ${editBtn}
            <div style="font-weight: 700; color: var(--success);">${fmt(total)} ج.م</div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Search invoices - بحث محلي أولاً، ثم بحث في الـ backend لو مفيش نتائج
let searchInvoiceTimeout;
function searchInvoicesForReturn(query) {
  clearTimeout(searchInvoiceTimeout);

  searchInvoiceTimeout = setTimeout(async () => {
    if (!query.trim()) {
      renderInvoicesList(allInvoicesForReturn);
      return;
    }

    const q = query.toLowerCase();

    // ✅ بحث محلي أولاً (في الفواتير المحملة)
    const filtered = allInvoicesForReturn.filter(inv =>
      inv.invoice_number.toLowerCase().includes(q) ||
      (inv.customer_name || '').toLowerCase().includes(q)
    );

    if (filtered.length > 0) {
      renderInvoicesList(filtered);
      return;
    }

    // ✅ لو مفيش نتائج محلية → بحث في الـ backend (للفواتير القديمة)
    const listDiv = document.getElementById('returnInvoicesList');
    if (listDiv) listDiv.innerHTML = '<div style="padding: 30px; text-align: center; color: var(--muted);">🔍 جاري البحث عن الفاتورة...</div>';

    try {
      const response = await fetch(`elos-db://invoices?search=${encodeURIComponent('%' + query.trim() + '%')}&_t=${Date.now()}`);
      if (!response.ok) throw new Error('فشل البحث');

      const data = await response.json();
      const results = Array.isArray(data) ? data : (data.invoices || data || []);

      if (results.length > 0) {
        // ✅ إضافة النتائج للقائمة المحلية عشان تفضل متاحة
        results.forEach(inv => {
          if (!allInvoicesForReturn.find(a => a.invoice_number === inv.invoice_number)) {
            allInvoicesForReturn.push(inv);
          }
        });
        renderInvoicesList(results);
      } else {
        if (listDiv) listDiv.innerHTML = '<div style="padding: 30px; text-align: center; color: var(--muted);">لم يتم العثور على فاتورة بهذا الرقم</div>';
      }
    } catch (e) {
      Logger.error('[RETURN] Backend search failed:', e);
      renderInvoicesList(filtered); // fallback للنتائج المحلية (فارغة)
    }
  }, 300);
}

// Select invoice for return
async function selectInvoiceForReturn(invoiceNumber) {
  try {
    const response = await fetch(`elos-db://invoice/${invoiceNumber}`);
    if (!response.ok) throw new Error('فشل تحميل الفاتورة');

    const invoice = await response.json();
    selectedInvoiceForReturn = invoice;
    selectedItemsForReturn = [];

    // Hide invoices list, show details
    document.getElementById('returnInvoicesList').style.display = 'none';
    document.getElementById('returnInvoiceDetails').style.display = 'block';

    // ✅ التحقق هل الفاتورة كانت بيع آجل - إظهار/إخفاء قسم المحفظة
    const allItemsDeferred = invoice.items.every(item => {
      const pm = (item.payment_method || 'cash').toLowerCase();
      return pm === 'deferred' || pm === 'credit';
    });
    const returnWalletSection = document.getElementById('returnWalletSection');
    const returnDeferredNotice = document.getElementById('returnDeferredNotice');
    if (returnWalletSection) returnWalletSection.style.display = allItemsDeferred ? 'none' : 'block';
    if (returnDeferredNotice) returnDeferredNotice.style.display = allItemsDeferred ? 'block' : 'none';

    // Render invoice info
    const infoDiv = document.getElementById('returnInvoiceInfo');
    const paymentLabel = allItemsDeferred ? '<span style="color:#f59e0b; font-weight:600;">آجل</span>' : '';
    infoDiv.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
        <span style="font-weight: 700; color: var(--brand);">${invoice.invoice_number}</span>
        <button onclick="goBackToInvoicesList()" style="background: none; border: none; color: var(--muted); cursor: pointer; font-size: 12px;">
          ← رجوع للقائمة
        </button>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: 12px;">
        <div>👤 ${invoice.customer_name || 'عميل نقدي'}</div>
        <div>📅 ${new Date(invoice.created_at).toLocaleString('ar-EG-u-nu-latn')}</div>
        <div>💰 الإجمالي: <strong>${fmt(Number(invoice.total_amount || 0) - Number(invoice.total_discount || 0) + Number(invoice.total_extra_fees || 0))}</strong> ج.م ${paymentLabel}</div>
        <div>📱 ${invoice.devices_count} جهاز • 🎧 ${invoice.accessories_count} إكسسوار${invoice.repair_parts_count > 0 ? ` • 🔧 ${invoice.repair_parts_count} قطعة غيار` : ''}</div>
      </div>
    `;

    // Render invoice items
    renderInvoiceItems(invoice.items);

    // Reset select all
    document.getElementById('returnSelectAll').checked = false;
    updateReturnSummary();

  } catch (e) {
    Logger.error('Failed to load invoice:', e);
    showToast('فشل تحميل الفاتورة', 'error');
  }
}

// 📷 مرتجع بالباركود: الكود → آخر فاتورة بيع فيها الصنف → نفتحها وعلّم السطر.
//    بحث وبس — الإرجاع نفسه بيعدّي على نفس خطوات المرتجع بالفاتورة.
async function returnByBarcode(code) {
  const c = String(code || '').trim();
  const msg = document.getElementById('returnBarcodeMsg');
  const input = document.getElementById('returnBarcodeInput');
  const say = (t) => { if (msg) { msg.textContent = t; msg.style.display = t ? 'block' : 'none'; } };
  say('');
  if (!c) return;
  try {
    const res = await fetch(`elos-db://return-lookup/${encodeURIComponent(c)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { say(data.error || 'تعذّر البحث بالباركود'); return; }
    if (!data.found) {
      const m = data.reason === 'fully_returned'
        ? `⚠️ ${data.error}${data.last_invoice_number ? ' (آخر فاتورة ' + data.last_invoice_number + ')' : ''}`
        : data.reason === 'never_sold' ? '⚠️ الصنف ده عمره ما اتباع — مفيش فاتورة يترجّع منها'
        : '❌ مفيش صنف بالكود ده';
      say(m);
      if (input) { input.focus(); input.select(); }
      return;
    }
    await selectInvoiceForReturn(data.invoice_number);
    if (!selectedInvoiceForReturn || selectedInvoiceForReturn.invoice_number !== data.invoice_number) return;
    // علّم السطر: صف الجرد/الفاتورة اللي sale_id بتاعه + نوعه
    const items = selectedInvoiceForReturn.items || [];
    const idx = items.findIndex(i => i.item_type === data.item_type && Number(i.sale_id) === Number(data.sale_id));
    if (idx >= 0) {
      // الجهاز المجمّع (وضع الكمية) صفوفه بتتعلّم من خانة الجهاز، غير كده الخانة العادية
      const unit = document.querySelector(`.return-group-unit[data-index="${idx}"]`);
      const box = unit || document.querySelector(`.return-item-checkbox[data-index="${idx}"]`);
      if (box && !box.disabled && !box.checked) box.click();
      else if (!box) {
        const grp = document.querySelector('.return-group-checkbox');
        if (grp) showToast('الصنف جوه مجموعة أجهزة — اختار الجهاز من القائمة', 'info');
      }
    }
    showToast(`↩️ ${data.item_name || 'الصنف'} — فاتورة ${data.invoice_number}`, 'success', 2500);
  } catch (e) {
    Logger.error('[RETURN] barcode lookup failed:', e);
    say('تعذّر البحث بالباركود');
  }
}

// Go back to invoices list
function goBackToInvoicesList() {
  document.getElementById('returnInvoicesList').style.display = 'block';
  document.getElementById('returnInvoiceDetails').style.display = 'none';
  selectedInvoiceForReturn = null;
  selectedItemsForReturn = [];
  document.getElementById('returnSelectAll').checked = false;
  // ✅ إعادة إظهار قسم المحفظة وإخفاء تنبيه الآجل
  const returnWalletSection = document.getElementById('returnWalletSection');
  const returnDeferredNotice = document.getElementById('returnDeferredNotice');
  if (returnWalletSection) returnWalletSection.style.display = 'block';
  if (returnDeferredNotice) returnDeferredNotice.style.display = 'none';
  updateReturnButton();
}

// Render invoice items for selection
function renderInvoiceItems(items) {
  const itemsDiv = document.getElementById('returnInvoiceItems');

  if (!items || items.length === 0) {
    itemsDiv.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--muted);">لا توجد عناصر</div>';
    return;
  }

  // 🔢 م5: أجهزة الصنف الواحد في الفاتورة = سطر واحد بالعدد (وضع الكمية)
  const retGroups = buildReturnDeviceGroups(items);

  itemsDiv.innerHTML = items.map((item, index) => {
    if (retGroups.byIndex.has(index)) {
      const g = retGroups.byIndex.get(index);
      return g.indices[0] === index ? renderReturnGroupRow(g) : '';
    }
    const isDevice = item.item_type === 'device';
    const isRepairPart = item.item_type === 'repair_part';
    const isReturned = item.status === 'returned';
    const totalQty = item.quantity || 1;
    const returnedQty = item.returned_quantity || 0;
    const availableQty = totalQty - returnedQty;
    // ✅ v1.2.9-hotfix3: دعم كل أسماء الأعمدة الممكنة للسعر
    // ⚠️ الجهاز: price = sell_price الخام والخصم في حقل منفصل — لازم يتخصم،
    // وإلا المرتجع يرد السعر قبل الخصم (باع بـ2000 بعد خصم 1000 → يرد 3000!).
    // الإكسسوارات وقطع الغيار total_price صافي الخصم أصلاً فمانخصمش تاني.
    const grossPrice = Number(item.price || item.paid_now || item.total_price || item.paid_amount || item.sell_price || 0);
    const totalPrice = isDevice ? Math.max(0, grossPrice - Number(item.discount || 0)) : grossPrice;
    const unitPrice = totalPrice / totalQty;

    // Debug log
    console.log('[RETURN] Item:', item.item_name, 'price:', item.price, 'paid_now:', item.paid_now,
                'total_price:', item.total_price, 'paid_amount:', item.paid_amount,
                'calculated totalPrice:', totalPrice, 'unitPrice:', unitPrice);

    // للإكسسوارات: حساب السعر المتاح للإرجاع
    const availableRefund = unitPrice * availableQty;

    let details = '';
    if (isDevice) {
      details = [item.storage, item.color, item.imei1].filter(Boolean).join(' • ');
    } else {
      // عرض الكمية المتاحة للإرجاع
      if (totalQty > 1) {
        details = returnedQty > 0
          ? `الكمية: ${totalQty} (متاح للإرجاع: ${availableQty})`
          : `الكمية: ${totalQty}`;
      }
    }

    // الإكسسوار تم إرجاعه بالكامل
    const fullyReturned = isReturned || availableQty <= 0;

    return `
      <div class="return-item ${fullyReturned ? 'returned' : ''}"
           data-index="${index}"
           style="padding: 12px 14px; border-bottom: 1px solid var(--border); display: flex; align-items: center; gap: 12px; ${fullyReturned ? 'opacity: 0.5; background: rgba(239,68,68,0.05);' : ''}">
        <input type="checkbox"
               class="return-item-checkbox"
               data-index="${index}"
               ${fullyReturned ? 'disabled' : ''}
               onchange="toggleReturnItem(${index})"
               style="width: 18px; height: 18px; accent-color: var(--brand);">
        <div style="width: 36px; height: 36px; border-radius: 8px; background: ${isDevice ? 'rgba(59,130,246,0.1)' : isRepairPart ? 'rgba(245,158,11,0.1)' : 'rgba(139,92,246,0.1)'}; display: flex; align-items: center; justify-content: center; font-size: 18px;">
          ${isDevice ? '📱' : isRepairPart ? '🔧' : '🎧'}
        </div>
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 600; font-size: 13px; color: var(--text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            ${item.item_name || 'منتج'}
          </div>
          ${details ? `<div style="font-size: 11px; color: var(--muted); margin-top: 2px;">${details}</div>` : ''}
          ${fullyReturned ? '<div style="font-size: 10px; color: var(--danger); margin-top: 2px;">🔄 تم إرجاعه</div>' : ''}
          ${returnedQty > 0 && !fullyReturned ? `<div style="font-size: 10px; color: var(--warning); margin-top: 2px;">🔄 تم إرجاع ${returnedQty} من ${totalQty}</div>` : ''}
        </div>
        ${!isDevice && availableQty > 1 && !fullyReturned ? `
          <div style="display: flex; align-items: center; gap: 6px;">
            <button onclick="adjustReturnQty(${index}, -1)" style="width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-tertiary); cursor: pointer; font-size: 14px;">−</button>
            <input type="number"
                   id="returnQty_${index}"
                   value="1"
                   min="1"
                   max="${availableQty}"
                   data-unit-price="${unitPrice}"
                   data-max-qty="${availableQty}"
                   onchange="updateReturnItemQty(${index})"
                   style="width: 40px; text-align: center; border: 1px solid var(--border); border-radius: 6px; padding: 4px; background: var(--bg-secondary); color: var(--text);">
            <button onclick="adjustReturnQty(${index}, 1)" style="width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-tertiary); cursor: pointer; font-size: 14px;">+</button>
          </div>
        ` : ''}
        <div style="font-weight: 700; color: var(--success); white-space: nowrap; min-width: 70px; text-align: left;">
          ${isDevice || availableQty <= 1 ? fmt(availableRefund) : `<span id="returnPrice_${index}">${fmt(unitPrice)}</span>`} ج.م
        </div>
      </div>
    `;
  }).join('');
}

// تعديل كمية المرتجع بالأزرار +/-
function adjustReturnQty(index, delta) {
  const input = document.getElementById(`returnQty_${index}`);
  if (!input) return;

  const maxQty = parseInt(input.dataset.maxQty) || 1;
  let newQty = parseInt(input.value || 1) + delta;
  newQty = Math.max(1, Math.min(newQty, maxQty));
  input.value = newQty;

  updateReturnItemQty(index);
}

// تحديث كمية وسعر المرتجع
function updateReturnItemQty(index) {
  const input = document.getElementById(`returnQty_${index}`);
  const priceSpan = document.getElementById(`returnPrice_${index}`);
  if (!input) return;

  const maxQty = parseInt(input.dataset.maxQty) || 1;
  const unitPrice = parseFloat(input.dataset.unitPrice) || 0;
  let qty = parseInt(input.value || 1);

  // التأكد من الكمية ضمن الحدود
  qty = Math.max(1, Math.min(qty, maxQty));
  input.value = qty;

  // تحديث السعر المعروض
  if (priceSpan) {
    priceSpan.textContent = fmt(unitPrice * qty);
  }

  // تحديث في selectedItemsForReturn إذا كان محدد
  const existingIndex = selectedItemsForReturn.findIndex(i => i.index === index);
  if (existingIndex >= 0) {
    selectedItemsForReturn[existingIndex].refund_amount = unitPrice * qty;
    selectedItemsForReturn[existingIndex].return_quantity = qty;
    updateReturnSummary();
  }
}

// Toggle return item selection
function toggleReturnItem(index) {
  const item = selectedInvoiceForReturn.items[index];
  if (!item || item.status === 'returned') return;

  // التحقق من الكمية المتاحة للإرجاع
  const totalQty = item.quantity || 1;
  const returnedQty = item.returned_quantity || 0;
  const availableQty = totalQty - returnedQty;
  if (availableQty <= 0) return;

  const existingIndex = selectedItemsForReturn.findIndex(i => i.index === index);

  if (existingIndex >= 0) {
    selectedItemsForReturn.splice(existingIndex, 1);
  } else {
    // للإكسسوارات: جلب الكمية المحددة من الـ input
    const isDevice = item.item_type === 'device';
    const qtyInput = document.getElementById(`returnQty_${index}`);
    const selectedQty = (!isDevice && qtyInput) ? parseInt(qtyInput.value || 1) : (isDevice ? 1 : availableQty);
    // ✅ v1.2.9-hotfix3: دعم كل أسماء الأعمدة الممكنة للسعر
    // ⚠️ الجهاز: price = sell_price الخام والخصم في حقل منفصل — لازم يتخصم،
    // وإلا المرتجع يرد السعر قبل الخصم (باع بـ2000 بعد خصم 1000 → يرد 3000!).
    // الإكسسوارات وقطع الغيار total_price صافي الخصم أصلاً فمانخصمش تاني.
    const grossPrice = Number(item.price || item.paid_now || item.total_price || item.paid_amount || item.sell_price || 0);
    const totalPrice = isDevice ? Math.max(0, grossPrice - Number(item.discount || 0)) : grossPrice;
    const unitPrice = totalPrice / totalQty;
    const refundAmount = unitPrice * selectedQty;

    console.log('[RETURN] Toggle item:', item.item_name, 'totalPrice:', totalPrice, 'unitPrice:', unitPrice, 'refundAmount:', refundAmount);

    selectedItemsForReturn.push({
      index: index,
      sale_id: item.sale_id,
      item_type: item.item_type,
      refund_amount: refundAmount,
      item_name: item.item_name,
      return_quantity: selectedQty  // الكمية المراد إرجاعها
    });
  }

  updateReturnSummary();
}

// Toggle select all items
function toggleSelectAllReturnItems() {
  const selectAll = document.getElementById('returnSelectAll').checked;
  const checkboxes = document.querySelectorAll('.return-item-checkbox:not(:disabled)');

  selectedItemsForReturn = [];

  checkboxes.forEach((cb, i) => {
    cb.checked = selectAll;
  });

  if (selectAll && selectedInvoiceForReturn) {
    selectedInvoiceForReturn.items.forEach((item, index) => {
      const totalQty = item.quantity || 1;
      const returnedQty = item.returned_quantity || 0;
      const availableQty = totalQty - returnedQty;

      if (item.status !== 'returned' && availableQty > 0) {
        const isDevice = item.item_type === 'device';
        const qtyInput = document.getElementById(`returnQty_${index}`);
        const selectedQty = (!isDevice && qtyInput) ? parseInt(qtyInput.value || 1) : (isDevice ? 1 : availableQty);
        // ✅ v1.2.9-hotfix3: دعم كل أسماء الأعمدة الممكنة للسعر
        // ⚠️ الجهاز: السعر خام والخصم منفصل (زي toggleReturnItem فوق)
        const grossPrice = Number(item.price || item.paid_now || item.total_price || item.paid_amount || item.sell_price || 0);
        const totalPrice = isDevice ? Math.max(0, grossPrice - Number(item.discount || 0)) : grossPrice;
        const unitPrice = totalPrice / totalQty;
        const refundAmount = unitPrice * selectedQty;

        selectedItemsForReturn.push({
          index: index,
          sale_id: item.sale_id,
          item_type: item.item_type,
          refund_amount: refundAmount,
          item_name: item.item_name,
          return_quantity: selectedQty
        });
      }
    });
  }

  updateReturnSummary();
}

// Update return summary
// ═══════════════════════════════════════════════════════════════
// 🔢 مرتجع بالكمية (docs/device-qty-plan.md م5) — «على حسب الفاتورة»
//    أجهزة نفس الصنف في الفاتورة (مش مرتجعة) سطر واحد: عدد + (لو فيه IMEIs)
//    قايمة يختار منها. تحت الغطا: عنصر مرتجع لكل جهاز (sale_id) — نفس
//    return-invoice ونفس رسوم المرتجع بالظبط.
// ═══════════════════════════════════════════════════════════════
let returnDeviceGroups = [];

function buildReturnDeviceGroups(items) {
  returnDeviceGroups = [];
  const byIndex = new Map();
  if (typeof posQtyModeEnabled !== 'function' || !posQtyModeEnabled()) return { byIndex, groups: [] };
  const map = new Map();
  items.forEach((it, i) => {
    if (it.item_type !== 'device' || it.status === 'returned' || !it.sku_key) return;
    if (!map.has(it.sku_key)) map.set(it.sku_key, []);
    map.get(it.sku_key).push(i);
  });
  map.forEach((indices, key) => {
    if (indices.length < 2) return;
    const g = { gi: returnDeviceGroups.length, key, indices, hasImei: indices.some(i => String(items[i].imei1 || '').trim()) };
    returnDeviceGroups.push(g);
    indices.forEach(i => byIndex.set(i, g));
  });
  return { byIndex, groups: returnDeviceGroups };
}

// صافي الجهاز = السعر − الخصم (نفس حساب toggleReturnItem)
function returnDeviceUnitRefund(item) {
  const gross = Number(item.price || item.paid_now || item.total_price || item.paid_amount || item.sell_price || 0);
  return Math.max(0, gross - Number(item.discount || 0));
}

function renderReturnGroupRow(g) {
  const items = selectedInvoiceForReturn.items;
  const first = items[g.indices[0]];
  const n = g.indices.length;
  const unit = returnDeviceUnitRefund(first);
  const details = [first.storage, first.ram].filter(Boolean).join(' / ');
  return `
    <div class="return-item return-group" data-group="${g.gi}" style="padding: 12px 14px; border-bottom: 1px solid var(--border);">
      <div style="display: flex; align-items: center; gap: 12px;">
        <input type="checkbox" class="return-item-checkbox return-group-checkbox" data-group="${g.gi}"
               onchange="toggleReturnGroup(${g.gi}, this.checked)" style="width: 18px; height: 18px; accent-color: var(--brand);">
        <div style="width: 36px; height: 36px; border-radius: 8px; background: rgba(59,130,246,0.1); display: flex; align-items: center; justify-content: center; font-size: 18px;">📱</div>
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 700; font-size: 13px; color: var(--text);">${n} × ${escapeHtml(first.item_name || 'جهاز')}</div>
          <div style="font-size: 11px; color: var(--muted); margin-top: 2px;">${escapeHtml(details)}${details ? ' · ' : ''}متاح للإرجاع ${n} · ${fmt(unit)} للجهاز</div>
        </div>
        <div style="display: flex; align-items: center; gap: 6px;">
          <button onclick="stepReturnGroupQty(${g.gi}, -1)" style="width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-tertiary); cursor: pointer;">−</button>
          <input type="number" id="returnGroupQty_${g.gi}" value="0" min="0" max="${n}" onchange="setReturnGroupQty(${g.gi}, this.value)"
                 style="width: 46px; text-align: center; border: 1px solid var(--border); border-radius: 6px; padding: 4px; background: var(--bg-secondary); color: var(--text);">
          <button onclick="stepReturnGroupQty(${g.gi}, 1)" style="width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-tertiary); cursor: pointer;">+</button>
        </div>
        <div id="returnGroupPrice_${g.gi}" style="font-weight: 700; color: var(--success); white-space: nowrap; min-width: 80px; text-align: left;">0 ج.م</div>
      </div>
      ${g.hasImei ? `
      <details style="margin-top: 8px; margin-inline-start: 30px;">
        <summary style="cursor: pointer; font-size: 12px; color: var(--brand);">اختيار الأجهزة اللي هترجع (IMEI)</summary>
        <div style="max-height: 180px; overflow: auto; margin-top: 6px; border: 1px solid var(--border); border-radius: 8px;">
          ${g.indices.map((i, k) => `<label style="display: flex; align-items: center; gap: 8px; padding: 5px 10px; border-bottom: 1px solid var(--border); cursor: pointer; font-size: 12px;">
            <input type="checkbox" class="return-group-unit" data-group="${g.gi}" data-index="${i}" onchange="onReturnGroupUnitChange(${g.gi})">
            <span style="color: var(--muted); width: 18px;">${k + 1}</span>
            <span dir="ltr" style="font-family: monospace;">${escapeHtml(items[i].imei1 || '—')}</span>
            <span style="color: var(--muted);">${escapeHtml(items[i].color || '')}</span>
          </label>`).join('')}
        </div>
      </details>` : ''}
    </div>`;
}

// اختيار أجهزة سطر الصنف: بيشيل اختيار الصنف القديم ويحط الجديد (عنصر لكل جهاز)
function applyReturnGroupSelection(gi, chosenIndices) {
  const g = returnDeviceGroups[gi];
  if (!g) return;
  const inGroup = new Set(g.indices);
  selectedItemsForReturn = selectedItemsForReturn.filter(s => !inGroup.has(s.index));
  chosenIndices.forEach(index => {
    const item = selectedInvoiceForReturn.items[index];
    selectedItemsForReturn.push({
      index, sale_id: item.sale_id, item_type: 'device',
      refund_amount: returnDeviceUnitRefund(item),
      item_name: item.item_name, return_quantity: 1
    });
  });
  updateReturnSummary();
}

function setReturnGroupQty(gi, value) {
  const g = returnDeviceGroups[gi];
  if (!g) return;
  const n = Math.max(0, Math.min(g.indices.length, parseInt(value, 10) || 0));
  // الأجهزة اللي اتعلّمت يدوياً بتفضل، والباقي من أول القايمة
  const current = selectedItemsForReturn.filter(s => g.indices.includes(s.index)).map(s => s.index);
  let chosen = current.slice(0, n);
  for (const i of g.indices) { if (chosen.length >= n) break; if (!chosen.includes(i)) chosen.push(i); }
  applyReturnGroupSelection(gi, chosen);
}

function stepReturnGroupQty(gi, delta) {
  const g = returnDeviceGroups[gi];
  if (!g) return;
  const current = selectedItemsForReturn.filter(s => g.indices.includes(s.index)).length;
  setReturnGroupQty(gi, current + delta);
}

function toggleReturnGroup(gi, checked) {
  const g = returnDeviceGroups[gi];
  if (!g) return;
  if (checked) setReturnGroupQty(gi, Math.max(1, selectedItemsForReturn.filter(s => g.indices.includes(s.index)).length));
  else applyReturnGroupSelection(gi, []);
}

function onReturnGroupUnitChange(gi) {
  const boxes = [...document.querySelectorAll(`.return-group-unit[data-group="${gi}"]`)];
  applyReturnGroupSelection(gi, boxes.filter(b => b.checked).map(b => Number(b.dataset.index)));
}

// واجهة سطور الأصناف بتتبع الاختيار (بما فيه «تحديد الكل»)
function syncReturnGroupsUI() {
  returnDeviceGroups.forEach(g => {
    const chosen = new Set(selectedItemsForReturn.filter(s => g.indices.includes(s.index)).map(s => s.index));
    const qtyEl = document.getElementById(`returnGroupQty_${g.gi}`);
    if (qtyEl) qtyEl.value = chosen.size;
    const cb = document.querySelector(`.return-group-checkbox[data-group="${g.gi}"]`);
    if (cb) cb.checked = chosen.size > 0;
    document.querySelectorAll(`.return-group-unit[data-group="${g.gi}"]`).forEach(b => { b.checked = chosen.has(Number(b.dataset.index)); });
    const priceEl = document.getElementById(`returnGroupPrice_${g.gi}`);
    if (priceEl) {
      const sum = selectedItemsForReturn.filter(s => chosen.has(s.index)).reduce((t, s) => t + s.refund_amount, 0);
      priceEl.textContent = `${fmt(sum)} ج.م`;
    }
  });
}

window.toggleReturnGroup = toggleReturnGroup;
window.setReturnGroupQty = setReturnGroupQty;
window.stepReturnGroupQty = stepReturnGroupQty;
window.onReturnGroupUnitChange = onReturnGroupUnitChange;

function updateReturnSummary() {
  if (returnDeviceGroups.length) syncReturnGroupsUI();
  renderReturnRestockList();
  const summaryDiv = document.getElementById('returnSummary');
  const totalSpan = document.getElementById('returnTotalAmount');
  const countSpan = document.getElementById('returnItemsCount');

  if (selectedItemsForReturn.length === 0) {
    summaryDiv.style.display = 'none';
    returnCustomRefund = null;
  } else {
    const total = selectedItemsForReturn.reduce((sum, item) => sum + item.refund_amount, 0);
    totalSpan.textContent = fmt(total) + ' ج.م';
    countSpan.textContent = selectedItemsForReturn.length;
    summaryDiv.style.display = 'block';
    renderReturnRefundEdit(total);
  }

  updateReturnButton();
}

// ═══ 💸 رسوم المرتجع (تعويض) ═══
function selectedReturnItemsAllDeferred() {
  return selectedItemsForReturn.length > 0 && selectedItemsForReturn.every(selItem => {
    const originalItem = selectedInvoiceForReturn && selectedInvoiceForReturn.items[selItem.index];
    if (!originalItem) return false;
    const pm = (originalItem.payment_method || 'cash').toLowerCase();
    return pm === 'deferred' || pm === 'credit';
  });
}

function renderReturnRefundEdit(fullTotal) {
  const row = document.getElementById('returnRefundEditRow');
  const input = document.getElementById('returnRefundCustom');
  if (!row || !input) return;
  // الآجل: مفيش فلوس بتطلع من الدرج → مفيش تعويض
  if (selectedReturnItemsAllDeferred()) {
    row.style.display = 'none';
    returnCustomRefund = null;
    return;
  }
  row.style.display = 'block';
  if (returnCustomRefund != null && returnCustomRefund > fullTotal) returnCustomRefund = fullTotal;
  if (document.activeElement !== input) {
    input.value = (returnCustomRefund != null ? returnCustomRefund : fullTotal).toFixed(elosDp());
  }
  input.max = fullTotal;
  updateReturnFeeLine(fullTotal);
}

function updateReturnFeeLine(fullTotal) {
  const line = document.getElementById('returnFeeLine');
  const amt = document.getElementById('returnFeeAmount');
  const fee = returnCustomRefund != null ? Math.max(0, fullTotal - returnCustomRefund) : 0;
  if (line) line.style.display = fee > 0.004 ? 'block' : 'none';
  if (amt) amt.textContent = fmt(fee);
  const totalSpan = document.getElementById('returnTotalAmount');
  if (totalSpan) {
    totalSpan.textContent = fee > 0.004
      ? `${fmt(fullTotal - fee)} ج.م (من ${fmt(fullTotal)})`
      : `${fmt(fullTotal)} ج.م`;
  }
}

window.onReturnRefundCustomInput = function () {
  const input = document.getElementById('returnRefundCustom');
  const fullTotal = selectedItemsForReturn.reduce((sum, item) => sum + item.refund_amount, 0);
  let v = parseFloat(input.value);
  if (!Number.isFinite(v) || input.value === '') { returnCustomRefund = null; updateReturnFeeLine(fullTotal); return; }
  v = Math.max(0, Math.min(v, fullTotal));
  returnCustomRefund = Math.abs(v - fullTotal) < 0.004 ? null : v;
  updateReturnFeeLine(fullTotal);
};

// الأصناف بالمبلغ المخصص — التخفيض بيتوزّع على الأصناف بنسبة قيمتها (السيرفر
// بيحسب رسوم كل صف = المحصّل عنه − اللي رجع). آخر صنف بياخد باقي التقريب.
function returnItemsWithCustomRefund() {
  const full = selectedItemsForReturn.reduce((sum, item) => sum + item.refund_amount, 0);
  if (returnCustomRefund == null || full <= 0 || selectedReturnItemsAllDeferred()) {
    return selectedItemsForReturn.map(i => ({ ...i, full_refund: i.refund_amount }));
  }
  const target = Math.max(0, Math.min(returnCustomRefund, full));
  const factor = target / full;
  let used = 0;
  return selectedItemsForReturn.map((i, idx) => {
    const last = idx === selectedItemsForReturn.length - 1;
    const r = last ? elosRound(target - used) : elosRound(i.refund_amount * factor);
    used += r;
    return { ...i, full_refund: i.refund_amount, refund_amount: Math.max(0, r) };
  });
}

// Update confirm button state
function updateReturnButton() {
  const btn = document.getElementById('confirmReturnBtn');
  const hasItems = selectedItemsForReturn.length > 0;

  btn.disabled = !hasItems;
  btn.style.opacity = hasItems ? '1' : '0.5';
}

// بيانات المرتجع المعلقة (عند الحاجة للسحب من الخزينة)
let pendingReturnData = null;

// ═══ 📦 إرجاع للمخزون لكل صنف (يرجع المخزون / تالف يدخل الهالك) ═══
// المفتاح نوع الصنف + sale_id؛ الافتراضي يرجع المخزون (false بس لو اتعلّم تالف)
const returnRestockChoice = {};
function returnItemKey(i) { return `${i.item_type}:${i.sale_id}`; }
function returnItemRestock(i) { return returnRestockChoice[returnItemKey(i)] !== false; }
function setReturnItemRestock(key, restock) {
  if (restock) delete returnRestockChoice[key]; else returnRestockChoice[key] = false;
}
function setAllReturnRestock(restock) {
  selectedItemsForReturn.forEach(i => setReturnItemRestock(returnItemKey(i), restock));
  renderReturnRestockList();
}
function renderReturnRestockList() {
  const box = document.getElementById('returnRestockBox');
  const list = document.getElementById('returnRestockList');
  if (!box || !list) return;
  if (selectedItemsForReturn.length === 0) { box.style.display = 'none'; list.innerHTML = ''; return; }
  box.style.display = 'block';
  list.innerHTML = selectedItemsForReturn.map(i => {
    const key = returnItemKey(i);
    const ok = returnItemRestock(i);
    return `<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 0; border-top: 1px dashed rgba(16, 185, 129, 0.25);">
      <span style="font-size: 12.5px; color: var(--text); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(i.item_name || 'صنف')}${i.return_quantity > 1 ? ' ×' + i.return_quantity : ''}</span>
      <select onchange="setReturnItemRestock('${key}', this.value === 'restock'); renderReturnRestockList();"
              style="padding: 4px 8px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg-secondary); color: ${ok ? 'var(--text)' : 'var(--danger)'}; font-size: 12px;">
        <option value="restock" ${ok ? 'selected' : ''}>📦 يرجع المخزون</option>
        <option value="damaged" ${ok ? '' : 'selected'}>🗑️ تالف (يدخل الهالك)</option>
      </select>
    </div>`;
  }).join('');
}
function returnRestockSummaryText(items) {
  return ['إرجاع للمخزون:'].concat(items.map(i => `  • ${i.item_name || 'صنف'}: ${returnItemRestock(i) ? 'يرجع المخزون' : 'تالف (يدخل الهالك)'}`)).join('\n');
}
window.setReturnItemRestock = setReturnItemRestock;
window.setAllReturnRestock = setAllReturnRestock;
window.renderReturnRestockList = renderReturnRestockList;

// Confirm invoice return
async function confirmInvoiceReturn() {
  if (!selectedInvoiceForReturn || selectedItemsForReturn.length === 0) {
    showToast('الرجاء اختيار عناصر للإرجاع', 'error');
    return;
  }

  const idempotencyKey = activeReturnIdempotencyKey || createReturnIdempotencyKey();
  activeReturnIdempotencyKey = idempotencyKey;

  const reason = document.getElementById('returnReason').value;
  const walletType = document.getElementById('returnWalletType').value || 'cash';

  // ✅ الحصول على المحفظة المحددة
  // FIX: قيمة القائمة تُعتبر فقط لو نوع المحفظة المختار فعلاً محفظة إلكترونية/بنك —
  // كانت بتتلقط قيمة قديمة مخفية بعد الرجوع للكاش → رصيد الخزينة المعروض والخصم على محفظة غلط
  const walletSelect = document.getElementById('posReturnWalletSelect');
  let walletId = null;

  if (walletSelect && walletSelect.value && (walletType === 'mobile_wallet' || walletType === 'bank')) {
    walletId = parseInt(walletSelect.value);
  } else if (walletType === 'cash') {
    // ✅ إذا لم يتم اختيار محفظة، نستخدم محفظة الكاش الافتراضية
    const defaultCashWallet = paymentWallets.find(w => w.type === 'cash' && w.is_default);
    if (defaultCashWallet) {
      walletId = defaultCashWallet.id;
    }
  }

  if (!reason) {
    showToast('الرجاء اختيار سبب المرتجع', 'error');
    return;
  }

  // 💸 الأصناف بعد تطبيق «هيرجع للعميل» (لو اتغيّر)
  const returnItems = returnItemsWithCustomRefund();
  const totalRefund = returnItems.reduce((sum, i) => sum + i.refund_amount, 0);
  const returnFeeTotal = elosRound(returnItems.reduce((sum, i) => sum + (i.full_refund - i.refund_amount), 0));
  // 📦 لكل صنف قراره (يرجع المخزون / تالف). restock العام = true بس لو كلهم راجعين
  const restock = returnItems.every(returnItemRestock);
  const restockText = returnRestockSummaryText(returnItems);
  if (totalRefund <= 0) {
    showToast('المبلغ اللي هيرجع للعميل لازم يكون أكبر من صفر', 'error');
    return;
  }
  const itemsList = selectedItemsForReturn.map(i => i.item_name).join('، ');

  // ✅ التحقق هل كل العناصر المحددة للإرجاع كانت مبيعة آجل
  const allItemsDeferred = selectedItemsForReturn.every(selItem => {
    const originalItem = selectedInvoiceForReturn.items[selItem.index];
    if (!originalItem) return false;
    const pm = (originalItem.payment_method || 'cash').toLowerCase();
    return pm === 'deferred' || pm === 'credit';
  });

  console.log('[RETURN-CHECK] 🔍 allItemsDeferred:', allItemsDeferred);

  // أسماء المحافظ بالعربي
  const walletNames = {
    'cash': 'الكاش السائل',
    'mobile_wallet': 'المحفظة الإلكترونية',
    'bank': 'البنك'
  };

  // ✅ إذا كل العناصر آجل - نتخطى التحقق من المحفظة ونرجع مباشرة
  if (allItemsDeferred) {
    console.log('[RETURN-CHECK] ✅ All items are deferred - skipping wallet check');

    const confirmed = await showConfirm(
      `تأكيد مرتجع من الفاتورة ${selectedInvoiceForReturn.invoice_number}:\n\n` +
      `العناصر: ${itemsList}\n` +
      `المبلغ الأصلي: ${fmt(totalRefund)} ج.م\n` +
      `⚠️ هذه الفاتورة كانت بيع آجل - لن يتم خصم أي مبلغ من الدرج\n` +
      `سيتم إزالة المديونية من حساب العميل فقط\n` +
      restockText,
      'تنفيذ المرتجع',
      'إلغاء',
      'warning',
      true
    );

    if (!confirmed) return;

    // تنفيذ المرتجع بدون محفظة (آجل)
    await executeInvoiceReturn({
      invoiceNumber: selectedInvoiceForReturn.invoice_number,
      items: returnItems.map(i => ({
        sale_id: i.sale_id,
        item_type: i.item_type,
        refund_amount: i.refund_amount,
        return_quantity: i.return_quantity,
        restock: returnItemRestock(i)
      })),
      reason: reason,
      restock: restock,
      totalRefund: totalRefund,
      walletType: walletType,
      walletId: walletId,
      isDeferredReturn: true, // ✅ علامة مرتجع آجل
      idempotencyKey: idempotencyKey,
      receipt: buildReturnReceiptPayload(selectedInvoiceForReturn, returnItems, reason, totalRefund, returnFeeTotal)
    });
    return;
  }

  // ✅ التحقق من رصيد المحفظة المختارة قبل المرتجع (فقط للبيع العادي)
  // 🔧 FIX: نستخدم currentCashData.walletsMap لأنه يشمل التحويلات الداخلية (localStorage)
  // الـ API وحده لا يعرف التحويلات الداخلية بين المحافظ → رصيد غلط → مرتجع بدون تحقق كافي
  let currentWalletBalance = 0;
  try {
    // ✅ أولاً: نستخدم walletsMap (المصدر الموثوق - يشمل API + localStorage)
    if (currentCashData && currentCashData.walletsMap) {
      if (walletId && currentCashData.walletsMap[walletId]) {
        currentWalletBalance = currentCashData.walletsMap[walletId].balance || 0;
        console.log('[RETURN-CHECK] ✅ Using walletsMap balance for wallet', walletId, ':', currentWalletBalance);
      } else {
        // fallback: مجموع أرصدة المحافظ من نفس النوع
        if (walletType === 'cash') currentWalletBalance = currentCashData.cashTotal || 0;
        else if (walletType === 'mobile_wallet') currentWalletBalance = currentCashData.mobileTotal || 0;
        else if (walletType === 'bank') currentWalletBalance = currentCashData.bankTotal || 0;
        console.log('[RETURN-CHECK] ✅ Using currentCashData type balance:', walletType, '=', currentWalletBalance);
      }
    } else {
      // ⚠️ fallback: لو مفيش currentCashData، نجيب من API ونعدل بالتحويلات الداخلية
      const currentUser = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}');
      const userId = currentUser?.id;
      const closingTimeKey = getLastClosingTimeKey();
      const lastClosingTime = SessionCache.get(closingTimeKey, false) || null;

      let walletUrl = `elos-db://drawer-wallets-balance`;
      const params = [];
      if (lastClosingTime) params.push(`after=${encodeURIComponent(lastClosingTime)}`);
      if (userId) params.push(`user_id=${userId}`);
      if (params.length > 0) walletUrl += '?' + params.join('&');

      console.log('[RETURN-CHECK] 🔍 Fetching balance from:', walletUrl);
      const res = await fetch(walletUrl);
      if (res.ok) {
        const data = await res.json();
        console.log('[RETURN-CHECK] 🔍 walletType:', walletType, 'walletId:', walletId);
        console.log('[RETURN-CHECK] 🔍 API response - cash:', data.cash, 'mobile_wallet:', data.mobile_wallet, 'bank:', data.bank);

        // 🔧 FIX: تعديل رصيد API بالتحويلات الداخلية من localStorage
        const shiftTx = getShiftTransactions();
        const localDeposits = {};
        const localWithdraws = {};
        shiftTx.forEach(tx => {
          if (tx.type === 'wallet_transfer') {
            const amount = Number(tx.amount || 0);
            if (tx.fromWallet) localWithdraws[tx.fromWallet] = (localWithdraws[tx.fromWallet] || 0) + amount;
            if (tx.toWallet) localDeposits[tx.toWallet] = (localDeposits[tx.toWallet] || 0) + amount;
          }
        });

        if (walletId) {
          const wallet = data.wallets?.find(w => w.id == walletId);
          if (wallet) {
            // تعديل بالتحويلات الداخلية حسب wallet_id
            let localDep = 0, localWith = 0;
            shiftTx.forEach(tx => {
              if (tx.type === 'wallet_transfer') {
                const amount = Number(tx.amount || 0);
                if (tx.toWalletId == walletId) localDep += amount;
                if (tx.fromWalletId == walletId) localWith += amount;
              }
            });
            currentWalletBalance = Number(wallet.balance || 0) + localDep - localWith;
            console.log('[RETURN-CHECK] ✅ API wallet', walletId, 'adjusted:', wallet.balance, '+', localDep, '-', localWith, '=', currentWalletBalance);
          } else {
            const apiBalance = Number(data[walletType] || 0);
            currentWalletBalance = apiBalance + (localDeposits[walletType] || 0) - (localWithdraws[walletType] || 0);
            console.log('[RETURN-CHECK] ⚠️ Wallet ID', walletId, 'not found, type fallback adjusted:', currentWalletBalance);
          }
        } else {
          const apiBalance = Number(data[walletType] || 0);
          currentWalletBalance = apiBalance + (localDeposits[walletType] || 0) - (localWithdraws[walletType] || 0);
          console.log('[RETURN-CHECK] 📊 No walletId, type fallback adjusted:', walletType, '=', currentWalletBalance);
        }
      }
    }
  } catch (e) {
    Logger.error('Error getting wallet balance:', e);
    if (currentCashData) {
      if (walletType === 'cash') currentWalletBalance = currentCashData.cashTotal || 0;
      else if (walletType === 'mobile_wallet') currentWalletBalance = currentCashData.mobileTotal || 0;
      else if (walletType === 'bank') currentWalletBalance = currentCashData.bankTotal || 0;
    }
  }

  console.log('[RETURN-CHECK] 💰 totalRefund:', totalRefund, 'currentWalletBalance:', currentWalletBalance, 'walletType:', walletType);
  console.log('[RETURN-CHECK] 🔍 Need withdrawal?', totalRefund > currentWalletBalance);

  if (totalRefund > currentWalletBalance) {
    // حفظ بيانات المرتجع المعلقة
    pendingReturnData = {
      invoiceNumber: selectedInvoiceForReturn.invoice_number,
      items: returnItems.map(i => ({
        sale_id: i.sale_id,
        item_type: i.item_type,
        refund_amount: i.refund_amount,
        return_quantity: i.return_quantity,
        restock: returnItemRestock(i)
      })),
      reason: reason,
      restock: restock,
      restockText: restockText,
      totalRefund: totalRefund,
      itemsList: itemsList,
      walletType: walletType,
      walletId: walletId, // ✅ المحفظة المحددة
      idempotencyKey: idempotencyKey,
      receipt: buildReturnReceiptPayload(selectedInvoiceForReturn, returnItems, reason, totalRefund, returnFeeTotal)
    };

    // فتح مودال السحب من الخزينة
    openReturnWithdrawalModal(totalRefund, currentWalletBalance, walletType);
    return;
  }

  // Confirm
  const confirmed = await showConfirm(
    `تأكيد مرتجع من الفاتورة ${selectedInvoiceForReturn.invoice_number}:\n\n` +
    `العناصر: ${itemsList}\n` +
    `المبلغ: ${fmt(totalRefund)} ج.م\n` +
    `الخصم من: ${walletNames[walletType]}\n` +
    restockText,
    'تنفيذ المرتجع',
    'إلغاء',
    'warning',
    true
  );

  if (!confirmed) return;

  // تنفيذ المرتجع
  await executeInvoiceReturn({
    invoiceNumber: selectedInvoiceForReturn.invoice_number,
    items: returnItems.map(i => ({
      sale_id: i.sale_id,
      item_type: i.item_type,
      refund_amount: i.refund_amount,
      return_quantity: i.return_quantity,
      restock: returnItemRestock(i)
    })),
    reason: reason,
    restock: restock,
    totalRefund: totalRefund,
    walletType: walletType,
    walletId: walletId, // ✅ المحفظة المحددة
    idempotencyKey: idempotencyKey,
    receipt: buildReturnReceiptPayload(selectedInvoiceForReturn, returnItems, reason, totalRefund, returnFeeTotal)
  });
}

// فتح مودال السحب من الخزينة للمرتجع
async function openReturnWithdrawalModal(requiredAmount, currentBalance, selectedWalletType) {
  const shortage = requiredAmount - currentBalance;

  // تحديث القيم في المودال
  document.getElementById('withdrawalRequiredAmount').textContent = fmt(requiredAmount) + ' ج.م';
  document.getElementById('withdrawalDrawerBalance').textContent = fmt(currentBalance) + ' ج.م';
  document.getElementById('withdrawalShortage').textContent = fmt(shortage) + ' ج.م';

  // تحديث العنوان حسب نوع المحفظة المختارة — ريست لتسميات المودال المشترك
  const walletNames = {
    'cash': 'الكاش السائل',
    'mobile_wallet': 'المحفظة الإلكترونية',
    'bank': 'الحساب البنكي'
  };
  const walletName = walletNames[selectedWalletType] || 'المحفظة';
  const drawerBalanceLabel = document.getElementById('withdrawalDrawerBalanceLabel');
  if (drawerBalanceLabel) {
    drawerBalanceLabel.textContent = `رصيد ${walletName} الحالي:`;
  }
  const warningTitle = document.getElementById('withdrawalWarningTitle');
  if (warningTitle) {
    warningTitle.textContent = `⚠️ رصيد ${walletName} غير كافي`;
  }
  // ✅ سطر رصيد الخزينة يتبع المحفظة المختارة
  const safeLabel = document.getElementById('withdrawalSafeBalanceLabel');
  if (safeLabel) {
    safeLabel.textContent = `رصيد ${walletName} في الخزينة:`;
  }

  // المبلغ المقترح للسحب
  const suggestedAmount = Math.ceil(shortage / 100) * 100;
  document.getElementById('withdrawalAmount').value = suggestedAmount;

  // ✅ رصيد المحفظة المختارة داخل الخزينة (مش إجمالي الخزينة)
  await loadMainSafeBalance(selectedWalletType, pendingReturnData?.walletId || null);

  // التحقق إذا المستخدم مدير أو كاشير
  const isAdmin = await checkIfAdmin();
  const adminAuthSection = document.getElementById('withdrawalAdminAuth');
  if (isAdmin) {
    adminAuthSection.style.display = 'none';
  } else {
    adminAuthSection.style.display = 'block';
    document.getElementById('withdrawalAdminPassword').value = '';
  }

  // حفظ المتغيرات للاستخدام في تأكيد السحب
  withdrawalRequiredAmount = requiredAmount;
  withdrawalCurrentDrawer = currentBalance;
  // ✅ السحب يتبع المحفظة المختارة (مش متثبّت على الكاش)
  withdrawalTargetWallet = selectedWalletType || 'cash';

  // تغيير معالج التأكيد ليستخدم المرتجع
  // الزر الأول في الـ modal هو زر التأكيد
  const confirmBtn = document.querySelector('#drawerWithdrawalModal button[onclick*="confirmDrawerWithdrawal"]');
  if (confirmBtn) {
    confirmBtn.onclick = confirmReturnWithdrawal;
  }

  // إظهار المودال
  document.getElementById('drawerWithdrawalModal').style.display = 'flex';
}

// تأكيد السحب من الخزينة ثم تنفيذ المرتجع
async function confirmReturnWithdrawal() {
  const amount = Number(document.getElementById('withdrawalAmount').value || 0);
  const adminPassword = document.getElementById('withdrawalAdminPassword').value;
  const adminAuthSection = document.getElementById('withdrawalAdminAuth');

  // التحقق من المبلغ
  if (amount <= 0) {
    showToast('الرجاء إدخال مبلغ صحيح', 'error');
    document.getElementById('withdrawalAmount').focus();
    return;
  }

  const shortage = withdrawalRequiredAmount - withdrawalCurrentDrawer;
  if (amount < shortage) {
    showToast(`المبلغ أقل من النقص المطلوب (${fmt(shortage)} ج.م)`, 'error');
    return;
  }

  // التحقق من باسورد المدير إذا لزم
  const needsAdminAuth = adminAuthSection.style.display !== 'none';
  if (needsAdminAuth && !adminPassword) {
    showToast('الرجاء إدخال باسورد المدير', 'error');
    document.getElementById('withdrawalAdminPassword').focus();
    return;
  }

  try {
    // ✅ سحب من الخزينة للمحفظة المختارة (مش متثبّت على الكاش)
    const walletLabelsForReason = {
      'cash': 'كاش',
      'mobile_wallet': 'محفظة إلكترونية',
      'bank': 'بنك'
    };
    const reasonWalletLabel = walletLabelsForReason[withdrawalTargetWallet] || 'كاش';
    const res = await fetch('elos-db://safe-to-drawer-transfer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: amount,
        wallet_type: withdrawalTargetWallet,
        wallet_id: pendingReturnData?.walletId || null,
        admin_password: needsAdminAuth ? adminPassword : null,
        reason: `سحب لمرتجع فاتورة (${reasonWalletLabel}): ${pendingReturnData?.invoiceNumber}`
      })
    });

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(errorText);
    }

    // 🔧 إعادة معالج التأكيد قبل إغلاق المودال
    const confirmBtn = document.querySelector('#drawerWithdrawalModal .btn-primary');
    if (confirmBtn) {
      confirmBtn.onclick = confirmDrawerWithdrawal;
    }

    // إغلاق مودال السحب
    closeDrawerWithdrawalModal();

    showToast(`✅ تم إضافة ${fmt(amount)} ج.م للدرج`, 'success', 2000);

    // تنفيذ المرتجع بعد تأخير قصير
    if (pendingReturnData) {
      const returnData = { ...pendingReturnData }; // نسخة لتجنب null
      pendingReturnData = null;

      setTimeout(async () => {
        // تأكيد المرتجع
        const confirmed = await showConfirm(
          `تأكيد مرتجع من الفاتورة ${returnData.invoiceNumber}:\n\n` +
          `العناصر: ${returnData.itemsList}\n` +
          `المبلغ: ${fmt(returnData.totalRefund)} ج.م\n` +
          returnData.restockText,
          'تنفيذ المرتجع',
          'إلغاء',
          'warning',
          true
        );

        if (confirmed) {
          await executeInvoiceReturn(returnData);
        }
      }, 500);
    }

  } catch (error) {
    Logger.error('Return withdrawal error:', error);
    showToast('فشل السحب: ' + translateError(error.message), 'error');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🔄 فاتورة المرتجع: طباعة + واتساب — نفس سلوك فاتورة البيع بالظبط،
//    بنفس القالب المشترك (buildReceiptHTML) في وضع docType:'return'.
// ═══════════════════════════════════════════════════════════════

// تجميع بيانات إيصال المرتجع من شاشة المرتجع (بيتنادى وقت التأكيد قبل ما المودال يقفل)
function buildReturnReceiptPayload(invoice, items, reason, totalRefund, returnFee) {
  return {
    invoiceNumber: invoice?.invoice_number || '',
    customerName: invoice?.customer_name || '',
    customerPhone: invoice?.customer_phone || '',
    reason: reason || '',
    totalRefund: Number(totalRefund || 0),
    // 💸 الأصناف بسعرها الكامل وسطر «رسوم مرتجع» بالفرق — الإجمالي = اللي رجع فعلاً
    returnFee: Number(returnFee || 0),
    items: (items || []).map(i => ({
      name: (i.item_name || 'صنف') + (returnItemRestock(i) ? ' (رجع المخزون)' : ' (تالف - هالك)'),
      price: Number(i.full_refund != null ? i.full_refund : (i.refund_amount || 0)),
      qty: i.return_quantity || 1,
      type: i.item_type || 'device'
    }))
  };
}

function buildReturnReceiptHTML(payload) {
  const now = new Date();
  const subtotal = (payload.items || []).reduce((s, i) => s + (Number(i.price) || 0), 0);
  return buildReceiptHTML({
    docType: 'return',
    returnReason: payload.reason ? `سبب المرتجع: ${payload.reason}` : '',
    // 🧾 رقم الاسترداد المحفوظ (Migration 158) لو السيرفر رجّعه — وإلا رقم
    //    الفاتورة الأصلية زي الأول. والمرجع بيتطبع تحته في الحالتين.
    invoiceNumber: payload.returnNumber || payload.invoiceNumber,
    sourceInvoice: payload.returnNumber ? payload.invoiceNumber : '',
    // 🧑‍💼 الكاشير اللي عمل الاسترداد
    sellerName: (typeof window.elosCurrentSellerName === 'function') ? window.elosCurrentSellerName() : '',
    soldDateStr: payload.soldDateStr || '',
    dateStr: now.toLocaleDateString('ar-EG-u-nu-latn'),
    timeStr: now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }),
    customerName: payload.customerName || '',
    customerPhone: payload.customerPhone || '',
    items: (payload.items || []).map(i => ({
      name: i.name, price: i.price, qty: i.qty, type: i.type, discount: 0
    })),
    subtotal: subtotal,
    totalDiscount: Number(payload.returnFee || 0),
    discountLabel: Number(payload.returnFee || 0) > 0 ? 'رسوم مرتجع (تعويض)' : '',
    total: payload.totalRefund,
    paidAmount: payload.totalRefund, // المبلغ اترد بالكامل → مفيش سطر «متبقي»
    remaining: 0,
    paymentMethod: payload.walletType || 'cash'
  });
}

function buildReturnWaMessage(payload) {
  const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
  const shop = settings.companyName || 'ELOS';
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn') + ' ' +
                  now.toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' });

  const lines = (payload.items || []).map(i => {
    const qty = i.qty && i.qty > 1 ? ` ×${i.qty}` : '';
    return `• ${i.name}${qty} — ${fmt(i.price)} ج.م`;
  }).join('\n');

  let msg = `🔄 *${shop}*\nفاتورة مرتجع — أصل الفاتورة #${payload.invoiceNumber}\n${dateStr}\n`;
  if (payload.customerName) msg += `العميل: ${payload.customerName}\n`;
  msg += `━━━━━━━━━━\n${lines}\n━━━━━━━━━━\n`;
  if (payload.reason) msg += `سبب المرتجع: ${payload.reason}\n`;
  msg += payload.isDeferred
    ? `*تم خصم ${fmt(payload.totalRefund)} ج.م من مديونيتك*\n`
    : `*المبلغ المسترد: ${fmt(payload.totalRefund)} ج.م*\n`;
  const closing = (waServiceReady() && _waServiceStatus.footerText)
    ? _waServiceStatus.footerText
    : 'نعتذر عن أي إزعاج 🙏';
  msg += `\n${closing}`;
  return msg;
}

async function sendReturnWhatsApp(payload) {
  const st = await waEnsureStatus();
  const ready = !!(st && st.enabled && st.riskAccepted);
  const phone = payload.customerPhone;

  if (ready && phone) {
    try {
      const r = await waEnqueue({
        ref: `RET-${payload.invoiceNumber}`,
        phone, customerName: payload.customerName,
        text: buildReturnWaMessage(payload),
        html: buildReturnReceiptHTML(payload),
        mode: 'outbound' // الزرار اليدوي = نية إرسال صريحة
      });
      if (r && r.success) showToast('💬 فاتورة المرتجع دخلت طابور الإرسال واتساب', 'success', 3500);
      else if (!(r && r.handled)) showToast('⚠️ ' + ((r && r.error) || 'تعذر إدخال فاتورة المرتجع للطابور'), 'warning');
      return;
    } catch (e) { Logger.error('[WhatsApp] return service path failed:', e); }
  }

  const blocked = waBlockReason(st, phone);
  if (blocked) { showToast('⚠️ ' + blocked, 'warning', 6000); return; }
  // fallback: wa.me اليدوي (نص بس)
  if (!phone) { showToast('مفيش رقم تليفون للعميل في الفاتورة', 'warning'); return; }
  // الصيغة الدولية حسب دولة المحل — الـ replace(/^0/, '20') القديم كان بيبوّظ 00965…
  const clean = window.waFormatPhone(phone);
  window.open(`https://wa.me/${clean}?text=${encodeURIComponent(window.ElosCountry ? window.ElosCountry.relabel(buildReturnWaMessage(payload)) : buildReturnWaMessage(payload))}`, '_blank');
}

// مودال بعد المرتجع — نفس مودال ما بعد البيع (طباعة / واتساب / إغلاق + كيبورد)
function showPostReturnDialog(payload) {
  const old = document.getElementById('postReturnPrintModal');
  if (old) old.remove();

  const modal = document.createElement('div');
  modal.id = 'postReturnPrintModal';
  modal.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:3000;display:flex;justify-content:center;align-items:center;padding:20px;';

  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const bg = isDark ? '#1e293b' : '#fff';
  const text = isDark ? '#f1f5f9' : '#1e293b';
  const muted = isDark ? '#94a3b8' : '#64748b';
  const itemCount = (payload.items || []).length;

  modal.innerHTML = `
    <div style="background:${bg};border-radius:16px;width:340px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4);">
      <div style="background:linear-gradient(135deg,#f97316,#ea580c);padding:20px;text-align:center;color:#fff;">
        <div style="font-size:40px;margin-bottom:8px;">🔄</div>
        <div style="font-size:18px;font-weight:800;">${payload.isReprint ? 'فاتورة مرتجع' : 'تم المرتجع بنجاح!'}</div>
        <div style="font-size:13px;opacity:0.9;margin-top:4px;">${payload.invoiceNumber} • ${itemCount} صنف • ${fmt(payload.totalRefund)} ج.م</div>
      </div>
      <div style="padding:20px;text-align:center;">
        <div style="color:${muted};font-size:13px;margin-bottom:16px;">${payload.isReprint ? 'طباعة أو إرسال فاتورة المرتجع' : 'هل تريد طباعة فاتورة المرتجع؟'}</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="postReturnPrintBtn" style="flex:1 1 45%;padding:14px;border:none;background:#2563eb;color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">
            🖨️ طباعة المرتجع
          </button>
          <button id="postReturnWhatsappBtn" style="flex:1 1 45%;padding:14px;border:none;background:#25D366;color:#fff;border-radius:10px;cursor:pointer;font-size:14px;font-weight:800;">
            📱 إرسال واتساب
          </button>
          <button id="postReturnCloseBtn" style="flex:1 1 100%;padding:12px;border:1px solid ${isDark ? '#475569' : '#e2e8f0'};background:transparent;color:${text};border-radius:10px;cursor:pointer;font-size:13px;font-weight:600;">
            إغلاق
          </button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const closeModal = () => {
    modal.remove();
    document.removeEventListener('keydown', onPostReturnKey);
    focusSearch();
  };
  function onPostReturnKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    else if (e.key === 'Enter') { e.preventDefault(); document.getElementById('postReturnPrintBtn')?.click(); }
  }
  document.addEventListener('keydown', onPostReturnKey);

  document.getElementById('postReturnCloseBtn').onclick = closeModal;
  modal.onclick = (e) => { if (e.target === modal) closeModal(); };
  setTimeout(() => { try { document.getElementById('postReturnPrintBtn')?.focus(); } catch (_) {} }, 50);

  document.getElementById('postReturnPrintBtn').onclick = () => {
    closeModal();
    printReceiptHTML(buildReturnReceiptHTML(payload), '🖨️ تم إرسال فاتورة المرتجع للطابعة');
  };

  document.getElementById('postReturnWhatsappBtn').onclick = () => {
    sendReturnWhatsApp(payload);
    closeModal();
  };

  setTimeout(() => { if (document.getElementById('postReturnPrintModal')) closeModal(); }, 30000);
}

// تنفيذ المرتجع
async function executeInvoiceReturn(data) {
  UILoader.show('جاري تنفيذ المرتجع...', 'return');

  try {
    // Call return invoice API
    const res = await fetch('elos-db://return-invoice', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        invoice_number: data.invoiceNumber,
        idempotency_key: data.idempotencyKey,
        items: data.items,
        reason: data.reason,
        return_all: false,
        restock: data.restock,
        wallet_type: data.walletType || 'cash', // للتوافق العكسي
        wallet_id: data.walletId || null, // ✅ المحفظة المحددة للخصم منها
        is_deferred_return: data.isDeferredReturn || false // ✅ مرتجع آجل - لا يخصم من المحفظة
      })
    });

    if (!res.ok) {
      throw new Error(await res.text());
    }

    const result = await res.json();

    // Close modal
    closeReturnModal();

    // Invalidate cache and refresh
    SmartCache.invalidate();
    await search();
    await searchAccessories();
    await loadCashDrawerData();
    await loadTodayCashPreview();

    // Notify other pages
    localStorage.setItem('pos_data_updated', Date.now().toString());

    // أسماء المحافظ
    const walletNames = {
      'cash': 'الكاش',
      'mobile_wallet': 'المحفظة الإلكترونية',
      'bank': 'البنك'
    };

    // Show success
    SoundFX.play('success');
    if (data.isDeferredReturn) {
      showToast(`✅ تم المرتجع بنجاح - ${result.items_returned || data.items.length} عنصر (مرتجع آجل - تم إزالة المديونية من العميل)`, 'success');
    } else {
      showToast(`✅ تم المرتجع بنجاح - ${result.items_returned || data.items.length} عنصر - ${fmt(result.total_refund || data.totalRefund)} ج.م (من ${walletNames[data.walletType] || 'الكاش'})`, 'success');
    }

    // 🔄 مودال طباعة/واتساب فاتورة المرتجع — نفس سلوك ما بعد البيع
    if (data.receipt) {
      const payload = {
        ...data.receipt,
        walletType: data.walletType,
        isDeferred: !!data.isDeferredReturn,
        // 🧾 رقم الاسترداد المحفوظ — الإيصال بيتطبع بيه، والفاتورة الأصلية
        //    بتتعرض كمرجع تحته (Migration 158).
        returnNumber: result.return_invoice_number || null,
        // المبلغ الفعلي من السيرفر أدق من المحسوب في الواجهة
        totalRefund: Number(result.total_refund || data.receipt.totalRefund || 0)
      };
      // المرتجع الآجل مفيش فلوس بترجع — بيتلغي دين، والإيصال لازم يقول كده
      if (payload.isDeferred) {
        payload.reason = (payload.reason ? payload.reason + ' — ' : '') + 'مرتجع آجل: خصم المبلغ من مديونية العميل (مفيش استرداد نقدي)';
      }
      setTimeout(() => showPostReturnDialog(payload), 400);
    }

  } catch (error) {
    Logger.error('Return error:', error);
    SoundFX.play('error');
    showToast('فشل عملية المرتجع: ' + translateError(error.message), 'error');
  } finally {
    UILoader.hide('return');
  }
}

// ═══════════════════════════════════════════════════════════════
// 🌐 MAKE FUNCTIONS AVAILABLE GLOBALLY
// ═══════════════════════════════════════════════════════════════
// Make payment wallet functions available globally
if (typeof window !== 'undefined') {
  window.selectPaymentMethod = selectPaymentMethod;
  window.updateReceiveClientWalletSelect = updateReceiveClientWalletSelect;
  window.updatePaySupplierWalletSelect = updatePaySupplierWalletSelect;
  window.updateTradeinRefundWalletSelect = updateTradeinRefundWalletSelect;
  window.updateTradeinRefundWalletSelectInline = updateTradeinRefundWalletSelectInline;
  window.confirmTradeinRefund = confirmTradeinRefund;
  window.closeTradeinRefundModal = closeTradeinRefundModal;
  window.openWalletDepositModalById = openWalletDepositModalById;
  window.openWalletWithdrawModalById = openWalletWithdrawModalById;
  window.openWalletTransferModal = openWalletTransferModal;
  window.openWalletHistoryModal = openWalletHistoryModal;
  window.closeWalletHistoryModal = closeWalletHistoryModal;
  window.updateTransferBalances = updateTransferBalances;
  window.setTransferAllAmount = setTransferAllAmount;
  window.confirmWalletTransfer = confirmWalletTransfer;
  window.closeWalletTransferModal = closeWalletTransferModal;
  // (مودال المطابقة المنفصل اتشال — بقت خطوة جوه قسم تقفيل الشفت)
  window.updateVerificationDifference = updateVerificationDifference;
  // ✅ Sales History Modal functions - already defined directly on window above
}

// ═══════════════════════════════════════════════════════════════
// 🔗 HEADER BUTTONS EVENT LISTENERS
// ═══════════════════════════════════════════════════════════════

// Purchase button
document.getElementById('btnPurchase')?.addEventListener('click', openPurchaseModal);

// Return button (header)
document.getElementById('btnReturn')?.addEventListener('click', openReturnModal);

// Quick Return button (sidebar)
document.getElementById('btnQuickReturn')?.addEventListener('click', openReturnModal);

// Close modals on backdrop click
document.getElementById('purchaseModal')?.addEventListener('click', function(e) {
  if (e.target === this) closePurchaseModal();
});

document.getElementById('returnModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeReturnModal();
});

document.getElementById('drawerWithdrawalModal')?.addEventListener('click', function(e) {
  if (e.target === this) closeDrawerWithdrawalModal();
});

// ✅ FIX: Escape handler محذوف - بيتم التعامل معاه من الـ handler الموحد (سطر 15125)

// ═══════════════════════════════════════════════════════════════
// 🔄 SYNC EVENT LISTENERS - v1.2.6 - Real-time updates (Tab-aware)
// ═══════════════════════════════════════════════════════════════

// Helper function to refresh current tab content only
async function refreshCurrentTabContent() {
  if (currentStore === 'accessories') {
    await searchAccessories();
  } else if (currentStore === 'repair_parts') {
    await searchRepairParts();
  } else {
    await search();
  }
}

// Listen for sync updates from other devices
window.addEventListener('elos-sync-update', async (event) => {
  const { tables } = event.detail || {};
  Logger.log('[POS-SYNC] 📥 Sync update received:', tables, '| Current tab:', currentStore);

  if (!tables || !Array.isArray(tables)) return;

  // Invalidate cache first
  SmartCache.invalidate();

  // Only refresh the content for the CURRENT tab to avoid confusion
  const needsDeviceRefresh = tables.includes('devices') || tables.includes('inventory_transactions');
  const needsAccessoryRefresh = tables.includes('accessories') || tables.includes('accessory_movements');
  const needsRepairPartsRefresh = tables.includes('repair_parts') || tables.includes('repair_parts_movements');

  // Refresh only if the current tab's data changed
  if (currentStore === 'devices' && needsDeviceRefresh) {
    Logger.log('[POS-SYNC] 🔄 Refreshing devices (current tab)...');
    await search();
  } else if (currentStore === 'accessories' && needsAccessoryRefresh) {
    Logger.log('[POS-SYNC] 🔄 Refreshing accessories (current tab)...');
    await searchAccessories();
  } else if (currentStore === 'repair_parts' && needsRepairPartsRefresh) {
    Logger.log('[POS-SYNC] 🔄 Refreshing repair parts (current tab)...');
    await searchRepairParts();
  }

  // Update tab badges silently (without changing displayed content)
  if (needsAccessoryRefresh) {
    loadAccessoriesCount();
  }
  if (needsRepairPartsRefresh) {
    loadRepairPartsCount();
  }

  // Update cash drawer if sales changed (but only for current user)
  if (tables.includes('sales')) {
    Logger.log('[POS-SYNC] 🔄 Refreshing cash drawer...');
    await loadCashDrawerData();
    await loadTodayCashPreview();
  }
});

// Listen for manual refresh events
window.addEventListener('elos-refresh-data', async (event) => {
  const { tables } = event.detail || {};
  Logger.log('[POS-SYNC] 🔄 Manual refresh requested:', tables, '| Current tab:', currentStore);

  // Invalidate cache
  SmartCache.invalidate();

  // Refresh current tab content only
  await refreshCurrentTabContent();

  // Update cash drawer if sales changed
  if (!tables || tables.includes('sales')) {
    await loadCashDrawerData();
    await loadTodayCashPreview();
  }
});

// Expose search function globally for sync-client.js
window.refreshPOSData = async function() {
  Logger.log('[POS-SYNC] 🔄 Full POS refresh... | Current tab:', currentStore);
  SmartCache.invalidate();

  // Refresh only current tab content (not all tabs)
  await refreshCurrentTabContent();

  // Update badges for other tabs silently
  loadAccessoriesCount();
  loadRepairPartsCount();

  await loadCashDrawerData();
  await loadTodayCashPreview();
};

// ═══════════════════════════════════════
// 🏷️ تسعير تلقائي بنسبة ربح (js/auto-price.js) — «شراء جهاز من عميل» والاستبدال:
//    سعر البيع الفاضي بيتملا من سعر الشراء/قيمة الاستبدال، وقابل للتعديل
// ═══════════════════════════════════════
(function bindPosDeviceAutoPrice() {
  if (!window.ElosAutoPrice) return;
  const $ = (id) => document.getElementById(id);
  ElosAutoPrice.bind($('purchaseDeviceCost'), $('purchaseDevicePrice'), 'devices');
  ElosAutoPrice.bind($('tradeinDeviceValue'), $('tradeinExpectedPrice'), 'devices');
})();

