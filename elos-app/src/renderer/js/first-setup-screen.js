// first-setup-screen.js — منطق معالج الإعداد الأول
// اتشال من جوه first-setup.html وبيتحمّل في نفس مكانه القديم
// (آخر الـbody) فترتيب التنفيذ زي ما هو، والدوال عامة عشان onclick.

// ═════════════════════════════════════
// 🔄 Fetch Interceptor - Convert elos-db:// to http:// + CLIENT MODE
// ═════════════════════════════════════
(function() {
  // 🔗 DYNAMIC CLIENT MODE DETECTION (يتم قراءتها في كل request)
  function getBaseURL() {
    const isClientMode = localStorage.getItem('elos_mode') === 'client';
    const serverIP = localStorage.getItem('elos_server_ip');
    const serverPort = localStorage.getItem('elos_server_port') || '48572';

    if (isClientMode && serverIP) {
      return `http://${serverIP}:${serverPort}`;
    }
    return 'http://127.0.0.1:48572';
  }

  function isClientModeActive() {
    return localStorage.getItem('elos_mode') === 'client' && localStorage.getItem('elos_server_ip');
  }

  const originalFetch = window.fetch;
  window.fetch = function(url, options) {
    const baseURL = getBaseURL();
    const isClientMode = isClientModeActive();

    if (typeof url === 'string' && url.startsWith('elos-db://')) {
      url = url.replace('elos-db://', baseURL + '/');
      console.log('[FETCH-INTERCEPTOR] 🔄 Converted:', url.substring(0, 70));
    } else if (isClientMode && typeof url === 'string' && url.includes('http://127.0.0.1:48572')) {
      url = url.replace('http://127.0.0.1:48572', baseURL);
    }
    return originalFetch.call(this, url, options);
  };
  console.log('[FETCH-INTERCEPTOR] ✅ Installed');
})();

// ═══════════════════════════════════════════════════════════════
// 🚀 FIRST SETUP WIZARD v2.1
// ═══════════════════════════════════════════════════════════════

let currentStep = 1;
// 5 = أربع خطوات ظاهرة في المؤشر + شاشة «تمام» المخفية
const totalSteps = 5;

// ═══════════════════════════════════════════════════════════════
// 🌌 PARTICLES ANIMATION
// ═══════════════════════════════════════════════════════════════
function minimizeSetupWindow() {
  if (window.authBridge && typeof window.authBridge.minimizeWindow === 'function') {
    window.authBridge.minimizeWindow();
  }
}

function createParticles() {
  const container = document.getElementById('particles');
  // تقليل عدد الـ particles من 30 لـ 8 لتحسين الأداء
  for (let i = 0; i < 8; i++) {
    const particle = document.createElement('div');
    particle.className = 'particle';
    particle.style.left = Math.random() * 100 + '%';
    particle.style.animationDelay = Math.random() * 15 + 's';
    particle.style.animationDuration = (15 + Math.random() * 10) + 's';
    particle.style.opacity = 0.1 + Math.random() * 0.3;
    particle.style.width = (2 + Math.random() * 4) + 'px';
    particle.style.height = particle.style.width;
    container.appendChild(particle);
  }
}

// ═══════════════════════════════════════════════════════════════
// 🎯 NAVIGATION
// ═══════════════════════════════════════════════════════════════
function nextStep() {
  if (!validateStep(currentStep)) return;
  
  if (currentStep < totalSteps) {
    currentStep++;
    updateUI();
    
    if (currentStep === totalSteps - 1) updateSummary();
    // 🔴 الحفظ بيتعمل في finishSetup() بس. كان بيتنادى من الاتنين،
    //    يعني الإعدادات بتتحفظ مرتين و**بريد المحل بيتسجّل مرتين**.
  }
}

function prevStep() {
  if (currentStep > 1) {
    currentStep--;
    updateUI();
  }
}

function updateUI() {
  // Update steps display
  document.querySelectorAll('.wizard-step').forEach(step => {
    step.classList.remove('active');
  });
  document.querySelector(`.wizard-step[data-step="${currentStep}"]`)?.classList.add('active');

  // Update progress indicators
  document.querySelectorAll('.step-item').forEach((item, index) => {
    const stepNum = index + 1;
    item.classList.remove('active', 'completed');
    if (stepNum < currentStep) item.classList.add('completed');
    else if (stepNum === currentStep) item.classList.add('active');
  });

  // Update progress bar
  const progress = ((currentStep - 1) / (totalSteps - 1)) * 100;
  document.getElementById('progressFill').style.width = `${progress}%`;

  // Update step counter
  const stepCounter = document.getElementById('stepCounter');
  if (stepCounter) stepCounter.textContent = `الخطوة ${currentStep} من ${totalSteps}`;

  // Update buttons
  document.getElementById('prevBtn').disabled = currentStep === 1 || currentStep === totalSteps;
  
  const nextBtn = document.getElementById('nextBtn');
  if (currentStep === totalSteps - 1) {
    nextBtn.innerHTML = '<span>حفظ وإنهاء</span><span>✓</span>';
    nextBtn.classList.remove('btn-primary');
    nextBtn.classList.add('btn-success');
  } else if (currentStep === totalSteps) {
    document.getElementById('wizardFooter').style.display = 'none';
  } else {
    nextBtn.innerHTML = '<span>التالي</span><span>←</span>';
    nextBtn.classList.remove('btn-success');
    nextBtn.classList.add('btn-primary');
  }
}

// ═══════════════════════════════════════════════════════════════
// ✅ VALIDATION
// ═══════════════════════════════════════════════════════════════
function validateStep(step) {
  if (step === 1) {
    const companyName = document.getElementById('companyName').value.trim();
    if (!companyName) {
      showToast('⚠️ اكتب اسم المحل', 'warning');
      document.getElementById('companyName').focus();
      return false;
    }
  }
  
  if (step === 3) {
    const username = document.getElementById('adminUsername').value.trim();
    const password = document.getElementById('adminPassword').value;
    const confirmPassword = document.getElementById('adminPasswordConfirm').value;
    
    if (!username) {
      showToast('⚠️ يرجى إدخال اسم المستخدم', 'warning');
      document.getElementById('adminUsername').focus();
      return false;
    }
    
    // 🔑 كلمة مرور المستخدم المحلي = **4 على الأقل** بقصد.
    //    دي بتتكتب على الجهاز في المحل عشرات المرات في اليوم، وأوفلاين،
    //    ومفيش حد بيوصلها من برّه. تعقيدها بيتحوّل لورقة ملزوقة على
    //    الشاشة — يعني أمان أقل مش أكتر.
    //    🔴 اللي **مش** بيتساهل فيها: كلمة مرور **بريد المحل** تحت —
    //       دي أونلاين وبتفتح الاسترجاع والنسخة السحابية، فهي لسه
    //       8 + حرف + رقم.
    //    العيب اللي كان هنا مكانش الرقم — كان إن التلميح بيقول 8
    //    والتحقق بيقبل 4. الاتنين بقوا متطابقين دلوقتي.
    if (password.length < 4) {
      showToast('⚠️ كلمة المرور: 4 خانات على الأقل', 'warning');
      document.getElementById('adminPassword').focus();
      return false;
    }
    
    if (password !== confirmPassword) {
      showToast('⚠️ كلمة المرور غير متطابقة', 'warning');
      document.getElementById('adminPasswordConfirm').focus();
      return false;
    }
  }
  
  return true;
}

// ═══════════════════════════════════════════════════════════════
// 📊 UPDATE SUMMARY
// ═══════════════════════════════════════════════════════════════
function updateSummary() {
  const val = (id, fallback) => {
    const el = document.getElementById(id);
    const v = el && el.value ? el.value.trim() : '';
    return v || fallback;
  };

  document.getElementById('summaryCompanyName').textContent = val('companyName', 'غير محدد');
  document.getElementById('summaryPhone').textContent = val('companyPhone', 'مش مكتوب');
  document.getElementById('summaryAddress').textContent = val('companyAddress', 'مش مكتوب');
  document.getElementById('summaryLogo').textContent =
    document.getElementById('companyLogo').value ? '✓ تم الرفع' : 'لم يتم رفعه';

  const currency = document.querySelector('input[name="currency"]:checked')?.value || 'ج.م';
  const currencyMap = {
    'ج.م': '🇪🇬 جنيه مصري',
    'ر.س': '🇸🇦 ريال سعودي',
    'د.إ': '🇦🇪 درهم إماراتي',
    '$': '🇺🇸 دولار أمريكي',
    '€': '🇪🇺 يورو',
    'د.ك': '🇰🇼 دينار كويتي'
  };
  document.getElementById('summaryCurrency').textContent = currencyMap[currency] || currency;
  document.getElementById('summaryDateFormat').textContent = document.getElementById('dateFormat').value;

  const pick = (name) => document.querySelector('input[name="' + name + '"]:checked')?.value;
  const TYPE_AR = { both: 'بيع وصيانة', sales: 'بيع بس', repairs: 'صيانة بس' };
  document.getElementById('summaryBusinessType').textContent = TYPE_AR[pick('businessType')] || 'بيع وصيانة';
  document.getElementById('summaryBranchMode').textContent =
    pick('branchMode') === 'multi' ? 'أكتر من فرع' : 'فرع واحد';
  document.getElementById('summaryWholesale').textContent =
    pick('wholesaleEnabled') === 'true' ? 'قطاعي وجملة' : 'قطاعي بس';
  document.getElementById('summaryPaper').textContent =
    pick('posInvoicePaper') === 'a4' ? 'A4' : 'حراري 80مم';

  document.getElementById('summaryAdmin').textContent = val('adminUsername', 'admin');
  document.getElementById('summaryShopEmail').textContent = val('shopEmail', 'مش مسجّل');
}

// ═══════════════════════════════════════════════════════════════
// 💾 SAVE SETTINGS
// ═══════════════════════════════════════════════════════════════
async function saveSettings() {
  // 🔴 كل مفتاح هنا **لازم يكون ليه قارئ حقيقي** في البرنامج.
  //    الـ14 مفتاح اللي كانوا هنا قبل كده واتشالوا (companyShortName ·
  //    companyDescription · language · lowStockThreshold · defaultMinStock ·
  //    lowStockAlert · preventZeroStock · autoTrackStock · autoPrint ·
  //    confirmDelete · autoSave · notifications · sounds · autoBackup)
  //    كانوا بيتكتبوا في جدول settings ومحدش بيقراهم — العميل بيظبطهم
  //    وبيفتكر إنه ظبّط حاجة.
  //
  //    قبل ما تضيف مفتاح هنا: دوّر عليه في `renderer/` و`db.js` الأول.
  //    لو ملقتش قارئ، مكانه مش المعالج.
  const settings = {
    companyName: document.getElementById('companyName').value.trim(),
    companyPhone: document.getElementById('companyPhone').value.trim(),      // بيتطبع على الفاتورة
    companyAddress: document.getElementById('companyAddress').value.trim(),  // بيتطبع على الفاتورة
    companyLogo: document.getElementById('companyLogo').value,
    // 💱 الرمز مش كود ISO — البرنامج بيحطّ القيمة دي حرفياً في
    //    الفواتير والرسايل. راجع currency-relabel.js.
    currency: document.querySelector('input[name="currency"]:checked')?.value || 'ج.م',
    // 🌍 الدولة من العملة (renderer/js/country.js) — الدينار = الكويت، والدولار/اليورو
    //    = مصر. تتغيّر بعد كده من الإعدادات لو محتاج.
    country: ({ 'د.ك': 'KW', 'ر.س': 'SA', 'د.إ': 'AE' })[document.querySelector('input[name="currency"]:checked')?.value] || 'EG',
    dateFormat: document.getElementById('dateFormat').value,                 // renderer/utils.js

    // 🏪 طريقة الشغل — كل واحد فيهم له قارئ حقيقي:
    //    businessType + branchMode → js/workspace-scope.js (بيخفي أقسام)
    //    wholesaleEnabled          → pos.js (بيخفي توجل قطاعي/جملة)
    //    posInvoicePaper           → receipt-builder.js
    businessType: document.querySelector('input[name="businessType"]:checked')?.value || 'both',
    branchMode: document.querySelector('input[name="branchMode"]:checked')?.value || 'single',
    wholesaleEnabled: document.querySelector('input[name="wholesaleEnabled"]:checked')?.value === 'true',
    posInvoicePaper: document.querySelector('input[name="posInvoicePaper"]:checked')?.value || 'thermal',
    setupCompleted: true,
    setupDate: new Date().toISOString()
  };

  // Save to localStorage
  localStorage.setItem('appSettings', JSON.stringify(settings));

  // Save admin user
  const adminUser = {
    username: document.getElementById('adminUsername').value.trim(),
    fullName: document.getElementById('adminFullName').value.trim(),
    email: document.getElementById('adminEmail').value.trim(),
    phone: document.getElementById('adminPhone').value.trim(),
    password: document.getElementById('adminPassword').value,
    role: 'admin',
    isActive: true
  };

  try {
    // ⚠️ الترتيب مهم: إنشاء الأدمن أولاً ثم حفظ الإعدادات.
    // راوت first-setup يضبط setupCompleted=true، وبعدها يرفض الباك-إند
    // أي نداء غير مصادق على setup-admin/first-setup (حارس "اكتمل الإعداد").
    // لذا يجب أن يتم setup-admin قبل أن تُرفع علامة الإكمال.

    // Save admin user to DB (first — before setupCompleted flag is raised)
    await fetch('elos-db://users/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(adminUser)
    });

    // Save settings to DB (raises setupCompleted=true)
    await fetch('elos-db://settings/first-setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings)
    });

    console.log('✅ Settings and admin user saved successfully');
    showToast('✅ تم حفظ الإعدادات بنجاح', 'success');
  } catch (error) {
    console.error('Error saving:', error);
  }

  // 📧 بريد المحل — **بعد** حفظ الإعدادات وبشكل مايوقفش الإعداد.
  //    التسجيل بيمرّ على الـproxy، والـproxy محتاج نت. لو المحل بيتظبط
  //    والنت فاصل، الإعداد لازم يكمّل عادي — التنبيه في الرئيسية هيفضل
  //    يفكّره لحد ما يسجّل. فشل هنا **مش** فشل إعداد.
  return await registerShopEmail();
}

async function registerShopEmail() {
  const email = (document.getElementById('shopEmail')?.value || '').trim().toLowerCase();
  const pass = document.getElementById('shopEmailPassword')?.value || '';
  const note = document.getElementById('shopEmailNote');
  const say = (html) => { if (note) note.innerHTML = html; };
  if (!email && !pass) return { skipped: true };     // ساب الخانتين فاضيين — عادي
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    const m = 'البريد مش مظبوط';
    say('<span style="color:#f59e0b;">⚠️ ' + m + '</span>');
    return { ok: false, reason: m };
  }
  if (pass.length < 8 || !/[a-zA-Z]/.test(pass) || !/[0-9]/.test(pass)) {
    const m = 'كلمة مرور البريد: 8 أحرف على الأقل وفيها حرف ورقم';
    say('<span style="color:#f59e0b;">⚠️ ' + m + '</span>');
    return { ok: false, reason: m };
  }
  try {
    const port = window.ELOS_PORT || 48572;
    const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/set-login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || ''
      },
      body: JSON.stringify({ email, password: pass })
    });
    const data = await res.json();
    if (data.success) {
      say('<span style="color:#22c55e;">✅ اتسجّل بريد محلك</span>');
      return { ok: true };
    }
    const m = data.error || data.message || 'ما اتسجّلش';
    say('<span style="color:#f59e0b;">⚠️ ' + m + '</span>');
    return { ok: false, reason: m };
  } catch (e) {
    const m = 'مافيش اتصال بالخدمة دلوقتي';
    say('<span style="color:#f59e0b;">⚠️ ' + m + '</span>');
    return { ok: false, reason: m };
  }
}

// ═══════════════════════════════════════════════════════════════
// 🚀 FINISH & SKIP
// ═══════════════════════════════════════════════════════════════
async function finishSetup() {
  // ✅ حفظ الإعدادات أولاً!
  console.log('[SETUP] 💾 Saving settings before finish...');
  let mailResult = null;
  try {
    mailResult = await saveSettings();
    console.log('[SETUP] ✅ Settings saved successfully');
  } catch (error) {
    console.error('[SETUP] ❌ Error saving settings:', error);
    showToast('⚠️ حدث خطأ أثناء حفظ الإعدادات', 'error');
    return; // لا تكمل إذا فشل الحفظ
  }

  // ✅ تنظيف بيانات اللوجن القديمة (admin الافتراضي)
  // هذا يمنع ظهور بطاقة admin القديمة مع البطاقة الجديدة
  const newUsername = document.getElementById('adminUsername').value.trim();
  cleanupOldLoginData(newUsername);

  // إيقاف الـ animations لتسريع الانتقال
  document.body.style.animation = 'none';
  document.querySelectorAll('.particle').forEach(p => p.remove());

  const goOn = () => {
    if (window.close) window.close();
    else window.location.href = './login.html';
  };

  // 🔴 لو العميل كتب بريد المحل وما اتسجّلش، الفشل كان **مستحيل يتشاف**:
  //    الرسالة بتتكتب في خانة على خطوة «حسابك» والعميل واقف على خطوة
  //    المراجعة، والنافذة بتتقفل بعد ثانية تحت توست «تم الإعداد بنجاح».
  //    فالعميل بيفتكر إنه ربط بريده وهو مش مربوط — ويكتشف بعدين إن لازم
  //    يعمله من الإعدادات.
  //    التسجيل لسه **مش** شرط لإكمال الإعداد (النت ممكن يكون فاصل) —
  //    بس الفشل بقى ظاهر وبقرار صريح من العميل.
  if (mailResult && mailResult.ok === false) {
    const box = document.getElementById('setupMailWarn');
    const txt = document.getElementById('setupMailWarnText');
    if (box && txt) {
      txt.textContent = mailResult.reason || 'ما اتسجّلش';
      box.style.display = 'block';
      box.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const cont = document.getElementById('setupMailContinue');
      if (cont) cont.onclick = goOn;
      return;   // مابنقفلش لوحدنا — العميل هو اللي يقرر
    }
  }

  showToast('✅ تم الإعداد بنجاح! جاري تحميل صفحة تسجيل الدخول...', 'success');
  setTimeout(goOn, 1000);
}

// ═══════════════════════════════════════════════════════════════
// 🧹 تنظيف بيانات اللوجن القديمة
// يمسح admin من قائمة المستخدمين الأخيرين إذا تم إنشاء يوزر جديد
// ═══════════════════════════════════════════════════════════════
function cleanupOldLoginData(newUsername) {
  try {
    // 1. مسح قائمة المستخدمين الأخيرين بالكامل وإضافة اليوزر الجديد فقط
    const cleanRecentUsers = newUsername ? [newUsername] : [];
    localStorage.setItem('elos_recent_users', JSON.stringify(cleanRecentUsers));
    console.log('[SETUP] ✅ Recent users cleaned, set to:', cleanRecentUsers);

    // 2. تحديث اسم المستخدم المحفوظ (لو كان admin نغيره للجديد)
    const savedUsername = localStorage.getItem('elos_saved_username');
    if (savedUsername === 'admin' && newUsername && newUsername !== 'admin') {
      localStorage.setItem('elos_saved_username', newUsername);
      console.log('[SETUP] ✅ Saved username updated from admin to:', newUsername);
    } else if (newUsername) {
      localStorage.setItem('elos_saved_username', newUsername);
    }

    // 3. مسح محاولات الدخول الفاشلة (بداية جديدة)
    localStorage.removeItem('elos_login_attempts');

    console.log('[SETUP] 🧹 Old login data cleaned successfully');
  } catch (error) {
    console.error('[SETUP] ⚠️ Error cleaning old login data:', error);
    // لا نوقف العملية حتى لو فشل التنظيف
  }
}

// ملاحظة: زر "تخطي الإعداد" اتشال عمداً — الإعداد إجباري عشان العميل يعمل
// حساب المدير وكلمة سره بنفسه (التحقق في الخطوة 5)، فمايتقفلش بكلمة مرور افتراضية.

// ═══════════════════════════════════════════════════════════════
// 🖼️ LOGO UPLOAD
// ═══════════════════════════════════════════════════════════════
document.getElementById('logoInput')?.addEventListener('change', function(e) {
  const file = e.target.files[0];
  if (!file) return;

  if (!file.type.startsWith('image/')) {
    showToast('⚠️ يرجى اختيار صورة فقط', 'warning');
    return;
  }

  if (file.size > 2 * 1024 * 1024) {
    showToast('⚠️ حجم الصورة كبير (الحد الأقصى 2MB)', 'warning');
    return;
  }

  const reader = new FileReader();
  reader.onload = (event) => {
    const base64 = event.target.result;
    document.getElementById('companyLogo').value = base64;
    
    const preview = document.getElementById('logoPreview');
    preview.innerHTML = `<img src="${base64}" alt="Logo">`;
    preview.classList.add('has-image');
    
    document.getElementById('logoRemoveBtn').style.display = 'inline-block';
    showToast('✅ تم رفع الشعار بنجاح', 'success');
  };
  reader.readAsDataURL(file);
});

function removeLogo() {
  document.getElementById('companyLogo').value = '';
  document.getElementById('logoInput').value = '';
  
  const preview = document.getElementById('logoPreview');
  preview.innerHTML = `
    <div class="logo-placeholder">
      <div class="logo-placeholder-icon">🖼️</div>
      <div class="logo-placeholder-text">لا يوجد شعار</div>
    </div>
  `;
  preview.classList.remove('has-image');
  document.getElementById('logoRemoveBtn').style.display = 'none';
}

// ═══════════════════════════════════════════════════════════════
// 🔔 TOAST NOTIFICATIONS
// ═══════════════════════════════════════════════════════════════
function showToast(message, type = 'success') {
  const existing = document.querySelector('.toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `<span>${message}</span>`;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = 'toastIn 0.3s reverse';
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

// ═══════════════════════════════════════════════════════════════
// 🚀 INITIALIZE
// ═══════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
  console.log('🚀 First Setup Wizard v2.1 - Initializing...');
  // أيقونات lucide (بدل الإيموجي) — كل أيقونات الخطوات في DOM فمرة واحدة تكفي
  if (typeof lucide !== 'undefined') lucide.createIcons();
  updateUI();
  console.log('✅ Setup Wizard Ready!');
});

