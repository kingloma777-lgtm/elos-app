// license-screen.js — منطق شاشة التفعيل
// اتشال من جوه license.html، وبيتحمّل في نفس مكانه القديم (آخر الـbody)
// فترتيب التنفيذ زي ما هو، والدوال عامة عشان معالجات onclick.

/* ═══════════════════════════════════════════════════════════════════
   Activation UI rebuilt — logic preserved
   All API endpoints, IPC bridge usage, and data flow maintained
   ═══════════════════════════════════════════════════════════════════ */

const API_BASE = 'http://127.0.0.1:48572';
const WHATSAPP_NUMBER = '201550320914'; // رقم الدعم والواتساب E.164
let appVersion = '';
let machineIdValue = '';
let whatsappClickGuard = false;
let lastLicenseData = null; // Store license data for display

// ═══════════════════════════════════════
// DEFENSIVE: Remove any red circle artifacts on load
// ═══════════════════════════════════════
function removeRedCircleArtifacts() {
  const allElements = document.querySelectorAll('*');
  allElements.forEach(el => {
    const style = window.getComputedStyle(el);
    const width = parseFloat(style.width);
    const height = parseFloat(style.height);
    const bgColor = style.backgroundColor;
    
    // Check for large red circles
    if ((width > 200 || height > 200) && 
        (bgColor.includes('rgb(220, 38, 38)') || 
         bgColor.includes('rgb(239, 68, 68)') ||
         bgColor.includes('rgb(248, 113, 113)'))) {
      console.warn('[LICENSE] Removed red circle artifact:', el);
      el.style.display = 'none';
    }
  });

  // Remove large SVG circles
  document.querySelectorAll('svg circle').forEach(circle => {
    const r = parseFloat(circle.getAttribute('r') || '0');
    if (r > 100) {
      const svg = circle.closest('svg');
      if (svg && svg.getAttribute('viewBox')?.includes('80')) {
        console.warn('[LICENSE] Removed large SVG circle:', svg);
        svg.style.display = 'none';
      }
    }
  });
}

// ═══════════════════════════════════════
// PREFLIGHT: Check if already activated
// ═══════════════════════════════════════
(function() {
  try {
    // ⚠️ المرجع الوحيد هو السيرفر (data.valid). ممنوع نعمل بايباس بعلامة localStorage
    // قديمة، وإلا ترخيص منتهي/تجربة خلصت تفضل تفتح بسبب علامة تفعيل قديمة متخزّنة.
    fetch(`${API_BASE}/license/status`)
      .then(res => res.json())
      .then(data => {
        if (data && data.valid) {
          console.log('[LICENSE] Valid license (server) — redirecting to login...');
          localStorage.setItem('elos_activated', '1');
          if (window.authBridge && window.authBridge.navigateToLogin) {
            window.authBridge.navigateToLogin();
          } else if (window.authBridge && window.authBridge.closeWindow) {
            window.authBridge.closeWindow();
          }
        } else {
          // 🛡️ ترخيص غير صالح/منتهي → امسح أي علامة تفعيل قديمة وابقَ على شاشة التفعيل
          console.log('[LICENSE] Invalid/expired (server) — staying on activation screen');
          localStorage.removeItem('elos_activated');
        }
      })
      .catch(() => {});
  } catch (e) {}
})();

// ═══════════════════════════════════════
// LOAD DATA: Machine ID and App Version
// ═══════════════════════════════════════
window.addEventListener('DOMContentLoaded', async () => {
  removeRedCircleArtifacts();

  // إخفاء تلميح الأسكرول فور أول تمرير
  const scrollHint = document.getElementById('scrollHint');
  const contentWrapper = document.querySelector('.content-wrapper');
  if (scrollHint && contentWrapper) {
    const hideScrollHint = () => {
      scrollHint.classList.add('hidden');
      contentWrapper.removeEventListener('scroll', hideScrollHint);
    };
    contentWrapper.addEventListener('scroll', hideScrollHint);
  }

  // Initialize Lucide icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }

  try {
    const response = await fetch(`${API_BASE}/license/machine-id`);
    const data = await response.json();
    machineIdValue = data.machineId || 'غير متاح';
    document.getElementById('machineId').textContent = machineIdValue;
    const detailsId = document.getElementById('detailsMachineId');
    if (detailsId) detailsId.textContent = machineIdValue;
  } catch (error) {
    machineIdValue = 'خطأ في التحميل';
    document.getElementById('machineId').textContent = machineIdValue;
  }

  // Try to get app version via IPC
  try {
    if (window.authBridge && window.authBridge.getAppVersion) {
      appVersion = await window.authBridge.getAppVersion();
      const versionEl = document.getElementById('detailsVersion');
      const versionRow = document.getElementById('detailsVersionRow');
      if (appVersion && versionEl && versionRow) {
        versionEl.textContent = appVersion;
        versionRow.style.display = 'flex';
      }
    }
  } catch (e) {
    const versionRow = document.getElementById('detailsVersionRow');
    if (versionRow) versionRow.style.display = 'none';
  }

  // Setup license input listener for validation feedback
  const licenseInput = document.getElementById('licenseKey');
  if (licenseInput) {
    licenseInput.addEventListener('input', validateLicenseInput);
    licenseInput.addEventListener('paste', (e) => {
      setTimeout(validateLicenseInput, 100);
    });
  }

  // 📱 خانة رقم الواتساب: Enter يبدأ التجربة، والكتابة تمسح رسالة الخطأ
  const trialPhoneInput = document.getElementById('trialPhone');
  if (trialPhoneInput) {
    trialPhoneInput.addEventListener('input', () => setTrialPhoneError(''));
    trialPhoneInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); startFreeTrial(); }
    });
  }

  // 🆓 تحديث حالة زر التجربة المجانية
  refreshTrialCta();
});

// ═══════════════════════════════════════
// 🆓 FREE TRIAL
// ═══════════════════════════════════════
// 📱 رقم الواتساب إجباري لبدء التجربة — التحقق الفعلي في الباك إند (main/trial-contact.js)،
//    هنا بس «مكتوب ولا لأ» وعرض رسالة الخطأ تحت الخانة.
function setTrialPhoneError(message) {
  const input = document.getElementById('trialPhone');
  const box = document.getElementById('trialPhoneError');
  if (input) input.classList.toggle('error', !!message);
  if (box) {
    box.textContent = message || '';
    box.style.display = message ? 'block' : 'none';
  }
}

async function startFreeTrial() {
  const btn = document.getElementById('trialBtn');
  if (!btn || btn.disabled) return;

  const phoneInput = document.getElementById('trialPhone');
  const phone = phoneInput ? phoneInput.value.trim() : '';
  if (phoneInput && !phone) {
    setTrialPhoneError('اكتب رقم الواتساب بتاعك عشان نبدأ التجربة');
    phoneInput.focus();
    return;
  }
  setTrialPhoneError('');

  btn.classList.add('loading');
  btn.disabled = true;

  try {
    const res = await fetch(`${API_BASE}/license/start-trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    });
    const data = await res.json();

    if (data.success) {
      localStorage.setItem('elos_activated', '1');
      const days = data.daysRemaining || 7;
      showToast(`تم تفعيل التجربة المجانية — ${days} أيام 🎉 جاري فتح البرنامج...`, 'success');
      setTimeout(() => restartApp(), 1300);
    } else if (data.field === 'phone') {
      // الرقم مش مظبوط — الرسالة تحت الخانة والزرار يرجع شغال
      setTrialPhoneError(data.error || 'اكتب رقم واتساب صحيح');
      btn.classList.remove('loading');
      btn.disabled = false;
      if (phoneInput) phoneInput.focus();
    } else {
      showToast(data.error || 'تعذّر بدء التجربة المجانية', 'error');
      btn.classList.remove('loading');
      btn.disabled = false;
      refreshTrialCta();
    }
  } catch (e) {
    showToast('خطأ في الاتصال بالخادم', 'error');
    btn.classList.remove('loading');
    btn.disabled = false;
  }
}

// 🆓 حالة التجربة — بروز العنصر لازم يساوي إتاحته:
//    متاحة  → بادچ على كارت المسار + سطر أخضر خفيف + زرار بارز جوه المسار.
//    مستهلكة → سطر رمادي هادي في الشاشتين، بلا زرار وبلا تحذير برتقالي.
//    الافتراضي **مخفي** لحد ما السيرفر يرد، عشان مانوعّدش بحاجة مقفولة.
//
// 🔴 الحالتين لازم **يتقالوا صراحة**. شيل الكارت الأخضر ≠ سكوت تام:
//    من غير الكلام ده، العميل الجديد مش هيعرف إن فيه تجربة، واللي خلّصها
//    مش هيعرف ليه مش لاقيها — وده بيتحوّل لمكالمة دعم.
let trialAvailable = null;

function _fmtTrialDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso + 'T00:00:00').toLocaleDateString('ar-EG-u-nu-latn', {
      year: 'numeric', month: 'long', day: 'numeric'
    });
  } catch (_) { return iso; }
}

async function refreshTrialCta() {
  const box = document.getElementById('trialInline');
  const note = document.getElementById('trialUsedNote');
  const badge = document.getElementById('trialBadge');
  const pathNote = document.getElementById('trialNote');
  const pathSub = document.getElementById('serverPathSub');

  let st = null;
  try {
    const res = await fetch(`${API_BASE}/license/trial-status`);
    st = await res.json();
    trialAvailable = !(st && st.used && !st.active);
  } catch (_) {
    // مافيش رد من السيرفر → مانعرضش وعد مش متأكدين منه
    trialAvailable = false;
    st = null;
  }

  const endedOn = (st && st.expiryDate) ? _fmtTrialDate(st.expiryDate) : '';
  const running = !!(st && st.active);

  // ── الشاشة الأولى (اختيار المسار) ──────────────────────────────────
  if (badge) badge.style.display = trialAvailable ? 'inline-block' : 'none';
  if (pathSub) {
    pathSub.textContent = trialAvailable
      ? 'أول تركيب · جرّبه مجاناً من غير مفتاح'
      : 'أول تركيب · محتاج تفعيل';
  }
  if (pathNote) {
    pathNote.classList.toggle('available', trialAvailable);
    pathNote.style.display = 'block';
    if (running) {
      // التجربة شغّالة دلوقتي — حالة نادرة على شاشة التفعيل بس واردة
      pathNote.textContent = `تجربتك المجانية لسه شغّالة — باقي ${st.daysRemaining} يوم.`;
    } else if (trialAvailable) {
      pathNote.textContent = 'معاك تجربة مجانية 7 أيام على الجهاز ده — من غير مفتاح ولا انتظار.';
    } else {
      pathNote.textContent = endedOn
        ? `التجربة المجانية (7 أيام) اتستخدمت على الجهاز ده وخلصت في ${endedOn}. للاستمرار محتاج مفتاح ترخيص.`
        : 'التجربة المجانية (7 أيام) اتستخدمت على الجهاز ده. للاستمرار محتاج مفتاح ترخيص.';
    }
  }

  // ── جوه مسار الكمبيوتر الأساسي ─────────────────────────────────────
  if (box) box.style.display = trialAvailable ? 'block' : 'none';
  if (note) {
    note.style.display = trialAvailable ? 'none' : 'block';
    note.textContent = trialAvailable ? '' : (endedOn
      ? `التجربة المجانية اتستخدمت على الجهاز ده وخلصت في ${endedOn}.`
      : 'استخدمت التجربة المجانية على الجهاز ده.');
  }
}

// ═══════════════════════════════════════
// COPY MACHINE ID
// ═══════════════════════════════════════
function copyMachineId() {
  const el = document.getElementById('machineId');
  const machineId = machineIdValue || (el ? el.textContent : '');
  const copyBtn = document.getElementById('copyBtn');
  const copyText = document.getElementById('copyText');

  navigator.clipboard.writeText(machineId).then(() => {
    if (copyBtn) copyBtn.classList.add('copied');
    if (copyText) copyText.textContent = 'اتنسخ!';
    showToast('معرّف الجهاز اتنسخ', 'success');

    setTimeout(() => {
      if (copyBtn) copyBtn.classList.remove('copied');
      if (copyText) copyText.textContent = 'نسخ';
      if (typeof lucide !== 'undefined') lucide.createIcons();
    }, 2500);
  }).catch(() => {
    showToast('فشل في النسخ', 'error');
  });
}

// ═══════════════════════════════════════
// ACTIVATE LICENSE
// ═══════════════════════════════════════
// ═══ 🆘 استعادة محل مسجّل ═══════════════════════════════════════
// الدورة تلات خطوات، وكل خطوة بتقفل اللي قبلها:
//   (1) مطالبة → بتوقف الجهاز القديم وبتجيب الترخيص وقايمة النسخ
//   (2) اختيار نسخة → تنزيل + فحص سلامة + تجهيز
//   (3) إعادة تشغيل → main.js بيعمل الاستبدال ومعاه نسخة رجوع
let _restoreState = null;

function _rMsg(id, text, kind) {
  const el = document.getElementById(id);
  if (!el) return;
  el.className = 'restore-msg' + (kind ? ' ' + kind : '');
  el.textContent = text || '';
}

async function startRestore() {
  const email = (document.getElementById('restoreEmail').value || '').trim().toLowerCase();
  const pass = document.getElementById('restorePass').value || '';
  const btn = document.getElementById('restoreBtn');

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return _rMsg('restoreMsg', 'اكتب بريد صحيح', 'err');
  if (!pass) return _rMsg('restoreMsg', 'اكتب كلمة المرور', 'err');

  // ⚠️ تأكيد صريح: الضغطة دي بتوقف جهاز شغّال. مافيش رجوع منها.
  if (!confirmRestore()) return;

  btn.disabled = true;
  _rMsg('restoreMsg', 'بنتأكد من بياناتك وبننقل الترخيص…');
  try {
    const res = await fetch(`${API_BASE}/restore/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pass }),
    });
    const d = await res.json();
    if (!d.success) { _rMsg('restoreMsg', d.error || 'ما نفعش', 'err'); btn.disabled = false; return; }

    _restoreState = d;
    document.getElementById('restoreForm').style.display = 'none';
    document.getElementById('restorePick').style.display = 'block';
    document.getElementById('restoreShopName').textContent = d.customerName || 'محلك';
    // نفس الجهاز (بيانات اتمسحت محلياً) = **مش نقلة**. لازم الرسالة تقول
    // كده صراحة، وإلا العميل يفتكر إنه حرق واحدة من التلاتة وهو ما حرقش.
    document.getElementById('restoreTransfers').textContent = d.alreadyRestored
      ? `نفس الجهاز — رجّعنا ترخيصك من غير ما نستهلك نقلة · باقي ${d.transfersRemaining} نقلة الشهر ده`
      : `الترخيص اتنقل للجهاز ده · باقي ${d.transfersRemaining} نقلة الشهر ده`;
    renderBackupList(d.backups || {});
  } catch (e) {
    _rMsg('restoreMsg', e.message || String(e), 'err');
    btn.disabled = false;
  }
}

function confirmRestore() {
  return window.confirm(
    'الجهاز القديم هيتوقف نهائياً ومش هيفتح تاني.\n\n' +
    'ده عشان مايبقاش فيه جهازين شغالين بنفس بيانات المحل.\n\n' +
    'تكمّل؟'
  );
}

function renderBackupList(backups) {
  const box = document.getElementById('restoreList');
  const keys = Object.keys(backups);
  if (!keys.length) {
    box.innerHTML = '<div class="restore-warn"><i data-lucide="alert-triangle"></i>' +
      '<span>ترخيصك اترجّع، بس <b>مالقيناش أي نسخة سحابية</b> للمحل ده. ' +
      'كمّل الإعداد عادي، ولو عندك نسخة على فلاشة تقدر تستعملها من الإعدادات.</span></div>';
    if (window.lucide) lucide.createIcons();
    return;
  }
  let html = '';
  for (const bk of keys) {
    const branchNo = bk.replace('b', '');
    const items = backups[bk] || [];
    if (keys.length > 1) {
      html += `<div class="restore-sub" style="margin-top:6px;">فرع ${branchNo}</div>`;
    }
    // نسخة أصغر من نص أكبر نسخة في القايمة = غالباً اترفعت من قاعدة فاضية.
    // «الأحدث» مش دايماً الصح، فالعميل لازم يشوف الفرق قبل ما يختار.
    const biggest = Math.max(0, ...items.map((f) => Number(f.size) || 0));
    items.forEach((f, i) => {
      const when = f.at ? new Date(f.at).toLocaleString('ar-EG-u-nu-latn') : f.name;
      const tiny = f.size && biggest && f.size < biggest * 0.5;
      const mb = f.size ? (f.size / 1048576).toFixed(f.size < 1048576 ? 2 : 1) + ' ميجا' : '';
      const warn = tiny ? ' · <span style="color:#f59e0b;">أصغر بكتير من الباقي — غالباً فاضية</span>' : '';
      html += `<div class="restore-item" onclick="pickBackup('${branchNo}','${f.name}')">
          <div><b>${when}</b><div class="restore-sub">${mb}${warn}</div></div>
          ${i === 0 ? '<span class="restore-item-latest">الأحدث</span>' : ''}
        </div>`;
    });
  }
  box.innerHTML = html;
  if (window.lucide) lucide.createIcons();
}

async function pickBackup(branchId, name) {
  document.querySelectorAll('.restore-item').forEach(el => { el.style.pointerEvents = 'none'; el.style.opacity = '.5'; });
  _rMsg('restorePickMsg', 'بننزّل النسخة وبنفحصها… ممكن تاخد شوية على نت بطيء.');
  try {
    const res = await fetch(`${API_BASE}/restore/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branchId, name }),
    });
    const d = await res.json();
    if (!d.success) {
      _rMsg('restorePickMsg', d.error || 'التنزيل ما نفعش', 'err');
      document.querySelectorAll('.restore-item').forEach(el => { el.style.pointerEvents = ''; el.style.opacity = ''; });
      return;
    }
    document.getElementById('restorePick').style.display = 'none';
    document.getElementById('restoreDone').style.display = 'block';
    document.getElementById('restoreDoneSize').textContent =
      (d.bytes / 1048576).toFixed(1) + ' ميجا · اتفحصت وسليمة';
    if (window.lucide) lucide.createIcons();
  } catch (e) {
    _rMsg('restorePickMsg', e.message || String(e), 'err');
    document.querySelectorAll('.restore-item').forEach(el => { el.style.pointerEvents = ''; el.style.opacity = ''; });
  }
}

async function cancelRestore() {
  // ⚠️ الترخيص بيفضل — النقلة اتستهلكت خلاص ومش هترجع بإلغاء التنزيل.
  //    اللي بيتلغي هو استبدال القاعدة بس.
  if (!window.confirm('هيتلغي تركيب النسخة بس. الترخيص بيفضل على الجهاز ده. تكمّل؟')) return;
  try { await fetch(`${API_BASE}/restore/cancel`, { method: 'POST' }); } catch (_) {}
  document.getElementById('restoreDone').style.display = 'none';
  document.getElementById('restoreForm').style.display = 'block';
  document.getElementById('restoreBtn').disabled = false;
  _rMsg('restoreMsg', 'اتلغت الاستعادة. ترخيصك متفعّل على الجهاز ده.', 'ok');
}

function finishRestore() {
  localStorage.setItem('elos_activated', '1');

  // 🔴 كان بينادي `window.electron.ipcRenderer` **بس** — والكائن ده
  //    مش موجود أصلاً: الـpreload شغّال بـcontextIsolation وبيعرّض
  //    `authBridge` بس. فالشرط بيرسب، وبيروح للـ else اللي بيطبع سطر
  //    في الكونسول وخلاص — يعني الزرار مايعملش **أي حاجة**، والعميل
  //    خلّص استعادة وواقف مستني.
  //    نفس ترتيب `restartApp()` اللي شغّال من الأول.
  if (window.authBridge && typeof window.authBridge.restartApp === 'function') {
    window.authBridge.restartApp();
    return;
  }
  if (window.authBridge && typeof window.authBridge.quitApp === 'function') {
    window.authBridge.quitApp();
    return;
  }
  if (window.electron && window.electron.ipcRenderer) {
    window.electron.ipcRenderer.send('app:restart');
    return;
  }
  showToast('مش قادر أقفل البرنامج تلقائياً — اقفله وافتحه بنفسك والبيانات هتتركّب.', 'error');
}

// ═══ 🔑 نسيت كلمة المرور ════════════════════════════════════════
// الكود بيتكتب في البرنامج نفسه مش رابط في صفحة ويب — عشان كده
// مااستعملناش بريد Supabase الجاهز أصلاً.
function openForgot() {
  document.getElementById('forgotBox').style.display = 'block';
  const e = (document.getElementById('restoreEmail').value || '').trim();
  if (e) document.getElementById('forgotEmail').value = e;
  document.getElementById('forgotEmail').focus();
}
function closeForgot() {
  document.getElementById('forgotBox').style.display = 'none';
  document.getElementById('forgotStep2').style.display = 'none';
  _rMsg('forgotMsg', '');
}

async function requestResetCode() {
  const email = (document.getElementById('forgotEmail').value || '').trim().toLowerCase();
  const btn = document.getElementById('forgotSendBtn');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return _rMsg('forgotMsg', 'اكتب بريد صحيح', 'err');
  btn.disabled = true;
  _rMsg('forgotMsg', 'بنبعت الكود…');
  try {
    const res = await fetch(`${API_BASE}/restore/reset-request`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const d = await res.json();
    if (!d.success) { _rMsg('forgotMsg', d.error || 'ما نفعش', 'err'); btn.disabled = false; return; }
    // ⚠️ الرسالة محايدة بقصد — مابتقولش إن البريد مسجّل ولا لأ.
    _rMsg('forgotMsg', d.message || 'لو البريد ده مسجّل عندنا، هيوصله كود خلال دقايق.', 'ok');
    document.getElementById('forgotStep2').style.display = 'block';
    document.getElementById('forgotCode').focus();
  } catch (e) {
    _rMsg('forgotMsg', e.message || String(e), 'err');
  } finally {
    btn.disabled = false;
  }
}

async function confirmResetCode() {
  const email = (document.getElementById('forgotEmail').value || '').trim().toLowerCase();
  const code = (document.getElementById('forgotCode').value || '').trim();
  const p1 = document.getElementById('forgotPass').value || '';
  const p2 = document.getElementById('forgotPass2').value || '';
  const btn = document.getElementById('forgotConfirmBtn');

  if (!/^\d{6}$/.test(code)) return _rMsg('forgotMsg', 'الكود 6 أرقام', 'err');
  if (p1.length < 8 || !/[a-zA-Z]/.test(p1) || !/[0-9]/.test(p1)) {
    return _rMsg('forgotMsg', 'كلمة المرور: 8 أحرف على الأقل وفيها حرف ورقم', 'err');
  }
  if (p1 !== p2) return _rMsg('forgotMsg', 'تأكيد كلمة المرور مش مطابق', 'err');

  btn.disabled = true;
  _rMsg('forgotMsg', 'بنغيّر كلمة المرور…');
  try {
    const res = await fetch(`${API_BASE}/restore/reset-confirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code, newPassword: p1 }),
    });
    const d = await res.json();
    if (!d.success) {
      const extra = (d.attemptsLeft != null) ? ` (باقي ${d.attemptsLeft} محاولات)` : '';
      _rMsg('forgotMsg', (d.error || 'ما نفعش') + extra, 'err');
      btn.disabled = false;
      return;
    }
    _rMsg('forgotMsg', '✅ اتغيّرت. تقدر تسترجع محلك بالبريد وكلمة المرور الجديدة.', 'ok');
    // نملّي شاشة الاستعادة بالبيانات الجديدة — المستخدم جه من هنا أصلاً
    document.getElementById('restoreEmail').value = email;
    document.getElementById('restorePass').value = p1;
    setTimeout(closeForgot, 2500);
  } catch (e) {
    _rMsg('forgotMsg', e.message || String(e), 'err');
    btn.disabled = false;
  }
}

async function activateLicense() {
  const licenseKey = document.getElementById('licenseKey').value.trim();
  const btn = document.getElementById('activateBtn');
  const input = document.getElementById('licenseKey');
  const errorEl = document.getElementById('licenseError');
  const errorText = document.getElementById('licenseErrorText');

  input.classList.remove('error');
  errorEl.classList.remove('show');

  if (!licenseKey) {
    showToast('يرجى إدخال مفتاح الترخيص', 'error');
    input.classList.add('error');
    if (errorText) errorText.textContent = 'يرجى إدخال مفتاح الترخيص';
    errorEl.classList.add('show');
    return;
  }

  btn.classList.add('loading');
  btn.disabled = true;

  try {
    const response = await fetch(`${API_BASE}/license/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseKey })
    });

    const data = await response.json();

    if (data.success && data.valid) {
      localStorage.setItem('elos_activated', '1');

      // Store license data for display
      lastLicenseData = data;

      updateStepper(2);

      openActivationDetails(true, data);
    } else {
      const errorMsg = data.error || 'فشل في تفعيل الترخيص';
      showToast(errorMsg, 'error');
      input.classList.add('error');
      if (errorText) errorText.textContent = errorMsg;
      errorEl.classList.add('show');
    }
  } catch (error) {
    const errorMsg = 'خطأ في الاتصال بالخادم';
    showToast(errorMsg, 'error');
    input.classList.add('error');
    if (errorText) errorText.textContent = errorMsg;
    errorEl.classList.add('show');
  }

  btn.classList.remove('loading');
  btn.disabled = false;
}

// ═══════════════════════════════════════
// REQUEST ACTIVATION VIA WHATSAPP
// ═══════════════════════════════════════
async function requestActivationViaWhatsApp(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }

  if (whatsappClickGuard) {
    console.log('[LICENSE] WhatsApp click debounced');
    return;
  }
  whatsappClickGuard = true;
  setTimeout(() => {
    whatsappClickGuard = false;
  }, 1000);

  try {
    const machineId = machineIdValue || document.getElementById('machineId').textContent;
    
    updateStepper(1);

    const message = 'طلب تفعيل ELOS Accounting System\nمعرف الجهاز: ' + machineId;
    const encodedMessage = encodeURIComponent(message);
    const whatsappUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodedMessage}`;

    console.log('[LICENSE] Opening WhatsApp via IPC');

    if (window.authBridge && typeof window.authBridge.openExternal === 'function') {
      window.authBridge.openExternal(whatsappUrl);
      showToast('✅ تم فتح واتساب', 'success');
    } else {
      console.error('[LICENSE] authBridge.openExternal not available');
      showToast('تعذر فتح واتساب. تم نسخ معرف الجهاز للحافظة.', 'error');
      try {
        await navigator.clipboard.writeText(machineId);
      } catch (e) {
        console.error('[LICENSE] Clipboard write failed:', e);
      }
      whatsappClickGuard = false;
      return;
    }
  } catch (error) {
    console.error('[LICENSE] Error in requestActivationViaWhatsApp:', error);
    showToast('خطأ في فتح واتساب', 'error');
    whatsappClickGuard = false;
  }
}

// ═══════════════════════════════════════
// ACTIVATION DETAILS MODAL
// ═══════════════════════════════════════
function updateDetailsDateTime() {
  const now = new Date();
  const dateStr = now.toLocaleDateString('ar-EG-u-nu-latn', { 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  });
  const timeStr = now.toLocaleTimeString('ar-EG-u-nu-latn', { 
    hour: '2-digit', 
    minute: '2-digit' 
  });
  const dateTimeEl = document.getElementById('detailsDateTime');
  if (dateTimeEl) dateTimeEl.textContent = `${dateStr} - ${timeStr}`;
}

function openActivationDetails(isSuccess = false, licenseData = null) {
  const modal = document.getElementById('detailsModal');
  const modalContent = document.getElementById('detailsModalContent');
  const title = document.getElementById('detailsModalTitle');
  const subtitle = document.getElementById('detailsModalSubtitle');
  const status = document.getElementById('detailsStatus');
  const closeBtn = document.getElementById('detailsModalCloseBtn');

  // License details elements
  const licenseTypeRow = document.getElementById('detailsLicenseTypeRow');
  const licenseTypeEl = document.getElementById('detailsLicenseType');
  const expiryRow = document.getElementById('detailsExpiryRow');
  const expiryEl = document.getElementById('detailsExpiry');
  const daysRow = document.getElementById('detailsDaysRow');
  const daysEl = document.getElementById('detailsDaysRemaining');

  if (isSuccess) {
    modalContent.classList.add('success-state');
    if (title) title.textContent = 'تم التفعيل بنجاح! 🎉';
    if (subtitle) subtitle.textContent = 'تم التفعيل بنجاح وسيتم إعادة تشغيل البرنامج الآن.';
    if (status) {
      status.textContent = '✅ مفعل';
      status.className = 'detail-value status-active';
    }
    if (closeBtn) {
      closeBtn.textContent = 'إعادة تشغيل الآن';
      closeBtn.onclick = () => {
        localStorage.setItem('elos_activated', '1');
        restartApp();
      };
    }

    // Display license details if available
    if (licenseData) {
      // License Type
      if (licenseTypeRow && licenseTypeEl && licenseData.typeName) {
        licenseTypeEl.textContent = licenseData.typeName;
        if (licenseData.maxUsers) {
          licenseTypeEl.textContent += ` (${licenseData.maxUsers} مستخدم)`;
        }
        licenseTypeRow.style.display = 'flex';
      }

      // Expiry Date / Duration
      if (expiryRow && expiryEl) {
        if (licenseData.isLifetime) {
          expiryEl.textContent = '♾️ مدى الحياة (غير محدود)';
          expiryEl.style.color = 'var(--ds-success)';
        } else if (licenseData.expiryDate) {
          const expDate = new Date(licenseData.expiryDate);
          const formattedDate = expDate.toLocaleDateString('ar-EG-u-nu-latn', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
          });
          // Show expiry date clearly
          expiryEl.textContent = `ينتهي في: ${formattedDate}`;
        } else {
          expiryEl.textContent = '-';
        }
        expiryRow.style.display = 'flex';
      }

      // Days Remaining
      if (daysRow && daysEl) {
        if (licenseData.isLifetime) {
          daysEl.textContent = '♾️ غير محدود';
          daysEl.style.color = 'var(--ds-success)';
        } else if (licenseData.daysRemaining !== undefined) {
          if (licenseData.daysRemaining > 30) {
            daysEl.textContent = `${licenseData.daysRemaining} يوم`;
            daysEl.style.color = 'var(--ds-success)';
          } else if (licenseData.daysRemaining > 7) {
            daysEl.textContent = `${licenseData.daysRemaining} يوم`;
            daysEl.style.color = 'var(--ds-warning, #f59e0b)';
          } else {
            daysEl.textContent = `${licenseData.daysRemaining} يوم ⚠️`;
            daysEl.style.color = 'var(--ds-danger)';
          }
        }
        daysRow.style.display = 'flex';
      }
    }
  } else {
    modalContent.classList.remove('success-state');
    if (title) title.textContent = 'تفاصيل التفعيل';
    if (subtitle) subtitle.textContent = 'معلومات تفعيل البرنامج';
    if (status) {
      status.textContent = 'غير مفعل';
      status.className = 'detail-value status-inactive';
    }
    if (closeBtn) {
      closeBtn.textContent = 'إغلاق';
      closeBtn.onclick = closeDetailsModal;
    }

    // Hide license-specific rows when not activated
    if (licenseTypeRow) licenseTypeRow.style.display = 'none';
    if (expiryRow) expiryRow.style.display = 'none';
    if (daysRow) daysRow.style.display = 'none';
  }

  updateDetailsDateTime();
  if (modal) modal.classList.add('show');
}

function closeDetailsModal(e) {
  if (!e || e.target === e.currentTarget || e.target.classList.contains('modal-overlay')) {
    const modal = document.getElementById('detailsModal');
    if (modal) modal.classList.remove('show');
  }
}

// ═══════════════════════════════════════
// RESTART APP
// ═══════════════════════════════════════
function restartApp() {
  localStorage.setItem('elos_activated', '1');
  closeDetailsModal();
  
  if (window.authBridge && window.authBridge.restartApp) {
    window.authBridge.restartApp();
  } else if (window.electron && window.electron.ipcRenderer) {
    window.electron.ipcRenderer.send('app:restart');
  } else {
    console.log('restart-after-activation');
  }
}

// ═══════════════════════════════════════
// WINDOW CONTROLS
// ═══════════════════════════════════════
function minimizeWindow() {
  if (window.authBridge && typeof window.authBridge.minimizeWindow === 'function') {
    window.authBridge.minimizeWindow();
  }
}

function closeWindow() {
  if (window.authBridge && typeof window.authBridge.closeWindow === 'function') {
    window.authBridge.closeWindow();
  } else if (window.authBridge && window.authBridge.quitApp) {
    window.authBridge.quitApp();
  }
}

// ═══════════════════════════════════════
// TOAST NOTIFICATIONS
// ═══════════════════════════════════════
function showToast(text, type) {
  const toast = document.getElementById('toast');
  const icon = document.getElementById('toastIcon');
  const textEl = document.getElementById('toastText');
  
  const existingAction = toast.querySelector('.toast-action');
  if (existingAction) existingAction.remove();
  
  if (textEl) textEl.textContent = text;
  toast.className = `toast ${type}`;
  
  if (icon) {
    icon.innerHTML = type === 'success' 
      ? '<circle cx="12" cy="12" r="10"/><polyline points="9 12 12 15 22 5"/>'
      : '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>';
  }
  
  setTimeout(() => toast.classList.add('show'), 10);
  setTimeout(() => toast.classList.remove('show'), 3500);
}

function showToastWithAction(text, type, actionText, actionCallback) {
  const toast = document.getElementById('toast');
  const icon = document.getElementById('toastIcon');
  const textEl = document.getElementById('toastText');
  
  const existingAction = toast.querySelector('.toast-action');
  if (existingAction) existingAction.remove();
  
  if (textEl) textEl.textContent = text;
  toast.className = `toast ${type}`;
  
  if (icon) {
    icon.innerHTML = type === 'success' 
      ? '<circle cx="12" cy="12" r="10"/><polyline points="9 12 12 15 22 5"/>'
      : '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>';
  }
  
  if (actionText && actionCallback) {
    const actionBtn = document.createElement('button');
    actionBtn.className = 'toast-action';
    actionBtn.textContent = actionText;
    actionBtn.onclick = (e) => {
      e.stopPropagation();
      actionCallback();
    };
    toast.insertBefore(actionBtn, textEl);
  }
  
  setTimeout(() => toast.classList.add('show'), 10);
  setTimeout(() => toast.classList.remove('show'), 3500);
}

// Enter key to activate
document.addEventListener('keydown', (e) => {
  const input = document.getElementById('licenseKey');
  if (e.target === input && (e.key === 'Enter' && e.ctrlKey) || (e.key === 'Enter' && input.value.trim())) {
    if (input.value.trim()) {
      activateLicense();
    }
  }
});

// ═══════════════════════════════════════
// PASTE FROM CLIPBOARD
// ═══════════════════════════════════════
async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    const input = document.getElementById('licenseKey');
    if (input && text) {
      input.value = text.trim();
      input.focus();
      validateLicenseInput();
      showToast('تم لصق المفتاح', 'success');
    }
  } catch (error) {
    showToast('فشل في اللصق من الحافظة', 'error');
  }
}

// ═══════════════════════════════════════
// TOGGLE HELP SECTION
// ═══════════════════════════════════════
function toggleHelp() {
  const helpCard = document.querySelector('.help-card');
  if (helpCard) {
    helpCard.classList.toggle('open');
  }
}

// ═══════════════════════════════════════
// VALIDATE LICENSE INPUT (visual feedback)
// ═══════════════════════════════════════
function validateLicenseInput() {
  const input = document.getElementById('licenseKey');
  const errorEl = document.getElementById('licenseError');
  const successEl = document.getElementById('licenseSuccess');
  const value = input.value.trim();

  // Reset states
  input.classList.remove('error', 'valid');
  if (errorEl) errorEl.classList.remove('show');
  if (successEl) successEl.classList.remove('show');

  if (value.length === 0) return;

  // Basic validation: check if it looks like a license key (has some content)
  if (value.length >= 20) {
    input.classList.add('valid');
    if (successEl) successEl.classList.add('show');
    updateStepper(2);
  } else if (value.length > 0 && value.length < 10) {
    // Too short
    input.classList.remove('valid');
  }
}

// ═══════════════════════════════════════
// UPDATE STEPPER STATE
// ═══════════════════════════════════════
function updateStepper(activeStep) {
  const steps = [
    document.getElementById('step1'),
    document.getElementById('step2')
  ];
  const connectors = [
    document.getElementById('connector1')
  ];

  steps.forEach((step, index) => {
    if (!step) return;
    step.classList.remove('active', 'completed');

    if (index + 1 < activeStep) {
      step.classList.add('completed');
    } else if (index + 1 === activeStep) {
      step.classList.add('active');
    }
  });

  connectors.forEach((conn, index) => {
    if (!conn) return;
    conn.classList.remove('active', 'completed');

    if (index + 1 < activeStep) {
      conn.classList.add('completed');
    } else if (index + 1 === activeStep) {
      conn.classList.add('active');
    }
  });

  // Re-render icons after state change
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

// ═══════════════════════════════════════
// SUCCESS ANIMATION
// ═══════════════════════════════════════
function showSuccessAnimation() {
  const btn = document.getElementById('activateBtn');
  if (btn) {
    btn.classList.add('success');
    setTimeout(() => {
      btn.classList.remove('success');
    }, 2000);
  }
}

// ═══════════════════════════════════════════════════════════════════
// 🔀 MODE SELECTION FUNCTIONS
// ═══════════════════════════════════════════════════════════════════
let currentMode = null; // 'server' or 'client'
let selectedServer = null; // { ip, port, name, license }

// ═══════════════════════════════════════════════════════════════════
// 🔀 اختيار المسار — تلات مسارات، واحد ظاهر في المرة
//    server  = كمبيوتر المحل الأساسي (تجربة / مفتاح / طلب واتساب)
//    client  = كمبيوتر تاني في نفس المحل
//    restore = كنت شغّال وجهازي باظ
// ═══════════════════════════════════════════════════════════════════
const MODE_PANELS = {
  server:  'serverModeSection',
  client:  'clientModeSection',
  restore: 'restoreModeSection'
};

function selectMode(mode) {
  currentMode = mode;

  // إبراز الكارت المختار
  Object.keys(MODE_PANELS).forEach(m => {
    const card = document.getElementById(`${m}ModeCard`);
    if (card) card.classList.toggle('selected', m === mode);
  });

  // إخفاء شاشة اختيار المسار وإظهار المسار المطلوب لوحده
  document.getElementById('modeSelection').style.display = 'none';
  Object.keys(MODE_PANELS).forEach(m => {
    const panel = document.getElementById(MODE_PANELS[m]);
    if (panel) panel.style.display = (m === mode) ? 'block' : 'none';
  });

  const serverBar = document.getElementById('serverActionBar');
  const clientBar = document.getElementById('clientActionBar');

  if (mode === 'server') {
    serverBar.style.display = 'flex';
    clientBar.style.display = 'none';
    document.getElementById('pageTitle').textContent = 'كمبيوتر المحل الأساسي';
    document.getElementById('reassuranceText').textContent =
      'يُستخدم معرّف الجهاز واسم المحل للتحقق من الترخيص وتحسين الدعم فقط.';
    // حالة التجربة بتتحدّث هنا مش على التحميل — المستخدم داخل المسار دلوقتي
    refreshTrialCta();
  } else if (mode === 'client') {
    serverBar.style.display = 'none';
    clientBar.style.display = 'flex';
    document.getElementById('pageTitle').textContent = 'الاتصال بالكمبيوتر الأساسي';
    document.getElementById('reassuranceText').textContent =
      'هيتم الاتصال بالكمبيوتر الأساسي واستخدام نفس قاعدة البيانات والترخيص.';

    // بدء البحث تلقائياً
    setTimeout(() => discoverServers(), 500);
  } else {
    // 🆘 الاستعادة — مالهاش شريط أزرار، أزرارها جوه الكارت خطوة بخطوة
    serverBar.style.display = 'none';
    clientBar.style.display = 'none';
    document.getElementById('pageTitle').textContent = 'رجّع محلك';
    document.getElementById('reassuranceText').textContent =
      'بنتأكد من ملكية المحل ببريده وكلمة مروره قبل ما نرجّع أي بيانات.';
  }

  // Re-render icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

function goBackToModeSelection() {
  currentMode = null;
  selectedServer = null;

  // إعادة إظهار شاشة اختيار المسار
  document.getElementById('modeSelection').style.display = 'block';
  Object.keys(MODE_PANELS).forEach(m => {
    const panel = document.getElementById(MODE_PANELS[m]);
    if (panel) panel.style.display = 'none';
    const card = document.getElementById(`${m}ModeCard`);
    if (card) card.classList.remove('selected');
  });

  document.getElementById('serverActionBar').style.display = 'none';
  document.getElementById('clientActionBar').style.display = 'none';

  // إعادة العنوان
  document.getElementById('pageTitle').textContent = 'تفعيل البرنامج';
  document.getElementById('reassuranceText').textContent =
    'مافيش بيانات شخصية بتتحفظ. معرّف الجهاز بيتستخدم للتحقق من الترخيص فقط.';

  // إخفاء نتائج البحث
  document.getElementById('serversList').style.display = 'none';
  document.getElementById('manualInput').style.display = 'none';
  document.getElementById('connectionResult').style.display = 'none';

  // تعطيل زر الاتصال
  document.getElementById('connectBtn').disabled = true;

  // Re-render icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

// ═══════════════════════════════════════════════════════════════════
// 🔍 SERVER DISCOVERY FUNCTIONS
// ═══════════════════════════════════════════════════════════════════
async function discoverServers() {
  const discoverBtn = document.getElementById('discoverBtn');
  const serversList = document.getElementById('serversList');
  const serversContainer = document.getElementById('serversContainer');
  const refreshBtn = document.querySelector('.refresh-btn');

  // إظهار حالة التحميل
  discoverBtn.classList.add('loading');
  if (refreshBtn) refreshBtn.classList.add('spinning');
  discoverBtn.innerHTML = '<i data-lucide="loader"></i><span>جاري البحث...</span>';

  try {
    // استدعاء API للبحث عن السيرفرات
    const response = await fetch(`${API_BASE}/api/network/discover`);
    const data = await response.json();

    serversList.style.display = 'block';

    if (data.servers && data.servers.length > 0) {
      // عرض السيرفرات المكتشفة
      serversContainer.innerHTML = data.servers.map(server => `
        <div class="server-item" onclick="selectServer('${server.ip}', ${server.port}, '${server.name}')">
          <div class="server-item-icon"><i data-lucide="monitor"></i></div>
          <div class="server-item-info">
            <div class="server-item-name">${server.name}</div>
            <div class="server-item-ip">${server.ip}:${server.port}</div>
          </div>
          <i data-lucide="check-circle-2" class="server-item-check"></i>
        </div>
      `).join('');
    } else {
      // لا يوجد سيرفرات
      serversContainer.innerHTML = `
        <div class="no-servers">
          <i data-lucide="server-off"></i>
          <p>لم يتم العثور على أجهزة</p>
          <p style="font-size: 12px;">اتأكد إن الكمبيوتر الأساسي شغّال</p>
        </div>
      `;
    }
  } catch (error) {
    console.error('[CLIENT] Discovery error:', error);
    serversContainer.innerHTML = `
      <div class="no-servers">
        <i data-lucide="wifi-off"></i>
        <p>خطأ في البحث</p>
        <p style="font-size: 12px;">${error.message}</p>
      </div>
    `;
    serversList.style.display = 'block';
  }

  // إعادة الزر لحالته الأصلية
  discoverBtn.classList.remove('loading');
  if (refreshBtn) refreshBtn.classList.remove('spinning');
  discoverBtn.innerHTML = '<i data-lucide="radar"></i><span>بحث تلقائي</span>';

  // Re-render icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

function showManualInput() {
  const manualInput = document.getElementById('manualInput');
  manualInput.style.display = manualInput.style.display === 'none' ? 'block' : 'none';

  // Re-render icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

async function selectServer(ip, port, name) {
  // تحديد السيرفر المختار
  document.querySelectorAll('.server-item').forEach(item => {
    item.classList.remove('selected');
  });
  event.currentTarget.classList.add('selected');

  // محاولة الحصول على معلومات السيرفر
  await fetchServerInfo(ip, port, name);
}

async function testConnection() {
  const ip = document.getElementById('serverIP').value.trim();
  const port = document.getElementById('serverPort').value.trim() || '48572';

  if (!ip) {
    showToast('يرجى إدخال عنوان IP', 'error');
    return;
  }

  await fetchServerInfo(ip, parseInt(port), 'سيرفر');
}

async function fetchServerInfo(ip, port, name) {
  const connectionResult = document.getElementById('connectionResult');
  const connectionSuccess = document.getElementById('connectionSuccess');
  const serverLicenseInfo = document.getElementById('serverLicenseInfo');
  const connectBtn = document.getElementById('connectBtn');

  showToast('جاري الاتصال...', 'success');
  console.log(`[CLIENT] Attempting to connect to http://${ip}:${port}`);

  try {
    // أولاً: اختبار ping للتأكد من أن السيرفر يستجيب
    console.log('[CLIENT] Step 1: Testing ping...');
    const pingController = new AbortController();
    const pingTimeout = setTimeout(() => pingController.abort(), 10000);

    try {
      const pingResponse = await fetch(`http://${ip}:${port}/api/network/ping`, {
        signal: pingController.signal
      });
      clearTimeout(pingTimeout);
      const pingData = await pingResponse.json();
      console.log('[CLIENT] Ping response:', pingData);

      if (!pingData.success) {
        throw new Error('السيرفر لا يستجيب');
      }
    } catch (pingError) {
      clearTimeout(pingTimeout);
      console.error('[CLIENT] Ping failed:', pingError);
      throw new Error(`فشل الاتصال بالسيرفر: ${pingError.name === 'AbortError' ? 'انتهت مهلة الاتصال' : pingError.message}`);
    }

    // ثانياً: جلب معلومات السيرفر
    console.log('[CLIENT] Step 2: Fetching client-info...');
    const infoController = new AbortController();
    const infoTimeout = setTimeout(() => infoController.abort(), 15000);

    const response = await fetch(`http://${ip}:${port}/api/network/client-info`, {
      signal: infoController.signal
    });
    clearTimeout(infoTimeout);

    console.log('[CLIENT] Response status:', response.status);
    const responseText = await response.text();
    console.log('[CLIENT] Response text:', responseText);

    let data;
    try {
      data = JSON.parse(responseText);
    } catch (parseError) {
      console.error('[CLIENT] JSON parse error:', parseError);
      throw new Error('استجابة غير صالحة من السيرفر');
    }

    connectionResult.style.display = 'block';

    if (data.success && data.serverActivated) {
      // تم الاتصال بنجاح
      selectedServer = {
        ip: ip,
        port: port,
        name: data.serverName || name,
        companyName: data.companyName,
        license: data.license
      };

      connectionSuccess.style.display = 'flex';
      document.getElementById('connectedServerName').textContent =
        `تم الاتصال بـ ${selectedServer.name}`;
      document.getElementById('connectedCompanyName').textContent =
        selectedServer.companyName || 'ELOS';

      // عرض معلومات الترخيص
      serverLicenseInfo.style.display = 'block';
      document.getElementById('serverLicenseType').textContent =
        data.license.type || 'تجاري';

      // الصلاحية
      const expiryEl = document.getElementById('serverLicenseExpiry');
      if (data.license.isLifetime) {
        expiryEl.textContent = '♾️ مدى الحياة';
        expiryEl.classList.add('lifetime');
      } else if (data.license.expiryDate) {
        const expDate = new Date(data.license.expiryDate);
        expiryEl.textContent = expDate.toLocaleDateString('ar-EG-u-nu-latn');
        expiryEl.classList.remove('lifetime');
      } else {
        expiryEl.textContent = '-';
      }

      // المستخدمين
      document.getElementById('serverLicenseUsers').textContent =
        `${data.license.currentUsers} / ${data.license.maxUsers}`;

      // تفعيل زر الاتصال
      connectBtn.disabled = false;

      showToast('تم الاتصال بنجاح!', 'success');
    } else {
      // السيرفر غير مفعل أو خطأ
      connectionSuccess.style.display = 'none';
      serverLicenseInfo.style.display = 'none';
      connectBtn.disabled = true;
      selectedServer = null;

      const errorMsg = data.error || 'السيرفر غير مفعل';
      console.warn('[CLIENT] Server not activated:', errorMsg);
      showToast(errorMsg, 'error');
    }
  } catch (error) {
    console.error('[CLIENT] Connection error:', error);
    connectionResult.style.display = 'block';
    connectionSuccess.style.display = 'none';
    serverLicenseInfo.style.display = 'none';
    connectBtn.disabled = true;
    selectedServer = null;

    // عرض رسالة خطأ تفصيلية
    let errorMessage = 'فشل الاتصال بالسيرفر';
    if (error.name === 'AbortError') {
      errorMessage = 'انتهت مهلة الاتصال - تأكد من أن السيرفر يعمل';
    } else if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
      errorMessage = 'خطأ في الشبكة - تأكد من:\n• السيرفر يعمل\n• Firewall يسمح بالاتصال\n• الجهازين على نفس الشبكة';
    } else if (error.message) {
      errorMessage = error.message;
    }

    console.error('[CLIENT] Final error message:', errorMessage);
    showToast(errorMessage, 'error');
  }

  // Re-render icons
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }
}

// ═══════════════════════════════════════════════════════════════════
// 🔗 CONNECT TO SERVER (للعميل)
// ═══════════════════════════════════════════════════════════════════
async function connectToServer() {
  if (!selectedServer) {
    showToast('يرجى اختيار سيرفر أولاً', 'error');
    return;
  }

  const pairingPin = (document.getElementById('clientPairingPin')?.value || '').trim();
  if (!/^\d{6}$/.test(pairingPin)) {
    showToast('اكتب رمز الإقران المكوّن من 6 أرقام (من الكمبيوتر الأساسي)', 'error');
    return;
  }

  const connectBtn = document.getElementById('connectBtn');
  connectBtn.classList.add('loading');
  connectBtn.disabled = true;

  try {
    // تسجيل الجهاز كعميل (مع رمز الإقران)
    const registerResponse = await fetch(`http://${selectedServer.ip}:${selectedServer.port}/api/network/register-client`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId: machineIdValue,
        clientName: 'جهاز فرعي',
        pin: pairingPin
      })
    });

    const registerData = await registerResponse.json();

    if (registerData.success) {
      // حفظ إعدادات العميل في localStorage
      localStorage.setItem('elos_mode', 'client');
      localStorage.setItem('elos_server_ip', selectedServer.ip);
      localStorage.setItem('elos_server_port', selectedServer.port.toString());
      localStorage.setItem('elos_activated', '1');
      localStorage.setItem('elos_client_connected', '1');

      // ✅ حفظ إعدادات العميل في ملف (لـ main.js)
      if (window.authBridge && window.authBridge.saveClientConfig) {
        try {
          const configResult = await window.authBridge.saveClientConfig({
            mode: 'client',
            serverIP: selectedServer.ip,
            serverPort: selectedServer.port,
            serverName: selectedServer.name,
            connectedAt: new Date().toISOString()
          });
          console.log('[CLIENT] ✅ Client config saved to file:', configResult);
        } catch (configError) {
          console.warn('[CLIENT] Could not save config to file:', configError);
        }
      }

      showToast('تم الاتصال بنجاح! جاري إعادة التشغيل...', 'success');

      // إعادة تشغيل التطبيق
      setTimeout(() => {
        restartApp();
      }, 1500);
    } else {
      showToast(registerData.error || 'فشل تسجيل الجهاز', 'error');
      connectBtn.classList.remove('loading');
      connectBtn.disabled = false;
    }
  } catch (error) {
    console.error('[CLIENT] Registration error:', error);
    showToast('خطأ في الاتصال بالسيرفر', 'error');
    connectBtn.classList.remove('loading');
    connectBtn.disabled = false;
  }
}

