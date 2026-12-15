// ═══════════════════════════════════════════════════════════════════════════
// shared.js - Unified Sound Effects & Toast Notifications System
// ═══════════════════════════════════════════════════════════════════════════
// استخدم هذا الملف في كل صفحات المشروع لتوحيد الأصوات والإشعارات
// ═══════════════════════════════════════════════════════════════════════════

// ── تتبّع ظهور الصفحة جوه الـ SPA ──────────────────────────────────────────
// الصفحات الكبيرة بتتحمّل كـ iframes وبتفضل عايشة مخفية (keepAlive)،
// و document.hidden مبيرصدش الحالة دي (بيرصد النافذة كلها مش الـ iframe).
// الـ page-loader بيبعت elos:page-hide / elos:page-reshow، وإحنا بنحوّلها
// لفلاج window.ELOS_PAGE_VISIBLE عشان أي polling دوري يقف والصفحة مخفية.
if (!window.__elosPageVisInit) {
  window.__elosPageVisInit = true;
  if (typeof window.ELOS_PAGE_VISIBLE === 'undefined') window.ELOS_PAGE_VISIBLE = true;
  window.addEventListener('message', function (e) {
    var t = e && e.data && e.data.type;
    if (t === 'elos:page-hide') window.ELOS_PAGE_VISIBLE = false;
    else if (t === 'elos:page-reshow') {
      window.ELOS_PAGE_VISIBLE = true;
      // لو حالة الـ body علقت (overflow/pointer-events) والصفحة كانت مخفية،
      // الـ quickFix كان متسكّت — نشغّله مرة واحدة أول ما الصفحة ترجع تظهر
      setTimeout(function () {
        try {
          if (window.InputFreezeFix && typeof window.InputFreezeFix.quickFix === 'function') {
            window.InputFreezeFix.lastCheck = 0; // تجاوز الـ throttle الداخلي
            window.InputFreezeFix.quickFix();
          }
        } catch (err) {}
      }, 100);
    }
  });
}

// ── فورماتر المبالغ الموحّد ────────────────────────────────────────────────
// أرقام لاتينية دايمًا + فواصل آلاف، اختصار ذكي فوق 100 ألف بس (123K / 1.2M).
// بيلحق " ج.م" حرفيًا — currency-relabel.js بيستبدل الرمز ده حسب إعداد العملة،
// فممنوع قراءة الرمز من الإعدادات هنا. opts.currency=false للأماكن الضيقة.
if (!window.fmtMoney) {
  window.fmtMoney = function (amount, opts) {
    opts = opts || {};
    var n = Number(amount) || 0;
    var sign = n < 0 ? '-' : '';
    var abs = Math.abs(n);
    var s;
    if (opts.abbrev !== false && abs >= 100000) {
      s = abs >= 1000000
        ? (abs / 1e6).toFixed(abs >= 10e6 ? 0 : 1).replace(/\.0$/, '') + 'M'
        : (abs / 1e3).toFixed(0) + 'K';
    } else {
      // الكسور بتظهر بس لو موجودة فعلاً — 550 تفضل "550" بس 550.5 ممنوع تتقرب لـ"551"
      s = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: elosDp() });
    }
    return sign + s + (opts.currency === false ? '' : ' ج.م');
  };
}

// ── تعريف «اليوم» الموحّد: localtime حصريًا ────────────────────────────────
// `new Date().toISOString().slice(0,10)` بيدي التاريخ بتوقيت **UTC**. مصر
// UTC+2/+3، فأي حاجة بتحصل قبل الساعة 2/3 الفجر بتتحسب على «امبارح» —
// والسيرفر بيقارن بـ`date(created_at,'localtime')`. النتيجة كانت كارت
// «اليوم» في شاشة يختلف عن نفس الكارت في شاشة تانية في نفس اللحظة.
// كل حساب «اليوم» في الكلاينت لازم يعدي من هنا.
if (!window.localDateStr) {
  window.localDateStr = function (d) {
    var t = (d instanceof Date) ? d : (d ? new Date(d) : new Date());
    if (isNaN(t.getTime())) t = new Date();
    return t.getFullYear() + '-' +
      String(t.getMonth() + 1).padStart(2, '0') + '-' +
      String(t.getDate()).padStart(2, '0');
  };
}

// ── الهيلبر الموحّد للتهريب: decode-ثم-escape ──────────────────────────────
// المشكلة اللي بيقفلها (دين مرحّل من خطة المبيعات، قسم 8):
//   السيرفر بيمرّر أسماء/ملاحظات على sanitizeName/sanitizeText/sanitizeNotes،
//   واللي بيخزّنوا النص **مرمّز أصلاً** (`&lt;` بدل `<`، `&amp;` بدل `&`).
//   لو الكلاينت رمّز تاني، المستخدم بيشوف «A &amp; B» بدل «A & B».
//   والعكس (نرندر خام) = XSS على أي حقل مش عدّى على الـsanitizer.
// الحل: فك ترميز **مرة واحدة** ثم ترميز — النتيجة نص صحيح للعين وآمن للـDOM.
//   `<img onerror=x>` → بيتعرض نصًا. `A &amp; B` → بيتعرض «A & B».
//   `&amp;lt;` (مرمّز مرتين في الداتا) → بيفك لـ`&lt;` وبيتعرض «&lt;» نصًا.
// الفك بيتم في <textarea> (محتواه RCDATA — مفيش عناصر بتتبني ولا موارد
// بتتحمّل)، مش في <div>.innerHTML اللي بيبني `<img src>` فعلاً.
// shared.js محمّل في الشل (app.html) وفي الأربع صفحات، فالتعريف ده بيسبق
// كل الـfallbacks المحلية (`if (!window.escapeHtml)`) وبيكسبها.
if (!window.escapeHtml || !window.escapeHtml.__elosUnified) {
  var _elosDecodeEl = null;
  window.decodeEntities = function (text) {
    if (text === null || text === undefined) return '';
    var s = String(text);
    if (s.indexOf('&') === -1) return s;
    if (!_elosDecodeEl) _elosDecodeEl = document.createElement('textarea');
    _elosDecodeEl.innerHTML = s;
    return _elosDecodeEl.value;
  };

  var _elosEscape = function (s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };

  window.escapeHtml = function (text) {
    if (text === null || text === undefined) return '';
    return _elosEscape(window.decodeEntities(text));
  };
  window.escapeHtml.__elosUnified = true;

  // للقيم اللي بتتحط جوه **نص JS جوه أتربيوت** — النمط `onclick="f('${v}')"`.
  // لازم ترميزين متداخلين بالترتيب ده: JS-escape الأول (عشان `'` ما تقفلش
  // الـstring literal) وبعدين HTML-escape (عشان `"` ما تقفلش الأتربيوت).
  // بارسر الـHTML بيفك `&#39;` قبل ما الـJS يتفسّر، فبيوصل للـJS `\'` صح.
  // كان الكود القديم بيهرّب `'` بس — فاسم فيه `"` كان بيكسر الأتربيوت ويسمح
  // بحقن `onerror=`.
  window.escapeJsAttr = function (v) {
    var s = window.decodeEntities(v === null || v === undefined ? '' : v);
    s = s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    return _elosEscape(s);
  };
}

// Prevent double-loading: if SoundFX already exists, skip redefinition
if (typeof window.SoundFX !== 'undefined' && window.SoundFX !== null) {
  // SoundFX already loaded, skip redefinition to avoid "already declared" error
  // Exit early - all exports are already available on window object
  if (typeof console !== 'undefined' && console.warn) {
    console.warn('[shared.js] Already loaded, skipping redefinition');
  }
} else {
// ═══════════════════════════════════════════════════════════════════════════
// Logger fallback if utils.js not loaded yet
// ═══════════════════════════════════════════════════════════════════════════
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
var Logger = window.Logger;

// ═══════════════════════════════════════════════════════════════════════════
// 🔊 SOUND EFFECTS SYSTEM
// ═══════════════════════════════════════════════════════════════════════════

// 🔔 هل إعداد من شاشة الإعدادات (appSettings في localStorage) مفعّل؟ الافتراضي «مفعّل».
//    بيستخدمه الصوت (sounds) ونوافذ التذكير (notifications / reminderNotif).
function elosSettingAllows(key) {
  try { return (JSON.parse(localStorage.getItem('appSettings') || '{}'))[key] !== false; } catch (_) { return true; }
}
var SoundFX = {
  // ⚠️ كان `enabled` بيتقرا من `app_sounds` بس (زرار الكتم السريع في نقطة البيع)،
  //    فتوجل «الأصوات» في الإعدادات كان بيتحفظ ومالوش أي أثر (شكوى المستخدمين).
  //    دلوقتي الاتنين حالة واحدة: الصوت شغّال لو الإعداد مفعّل والزرار السريع مش كاتم،
  //    وأي تغيير من الزرار بيتكتب في الإعداد كمان عشان مايتناقضوش.
  get enabled() { return localStorage.getItem('app_sounds') !== 'off' && elosSettingAllows('sounds'); },
  set enabled(v) { SoundFX._persist(!!v); },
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

      // تعريف أنواع الأصوات المختلفة
      const sounds = {
        // أصوات إيجابية
        add: { freq: 800, duration: 0.08, type: 'sine' },
        success: { freq: 1200, duration: 0.15, type: 'sine' },
        save: { freq: 900, duration: 0.12, type: 'sine' },

        // أصوات سلبية
        remove: { freq: 400, duration: 0.12, type: 'triangle' },
        delete: { freq: 300, duration: 0.15, type: 'triangle' },
        error: { freq: 200, duration: 0.25, type: 'square' },

        // أصوات معلوماتية
        scan: { freq: 1000, duration: 0.04, type: 'sine' },
        click: { freq: 600, duration: 0.05, type: 'sine' },
        notify: { freq: 700, duration: 0.1, type: 'sine' },
        warning: { freq: 500, duration: 0.2, type: 'triangle' },

        // أصوات خاصة
        payment: { freq: 1100, duration: 0.2, type: 'sine' },
        print: { freq: 650, duration: 0.08, type: 'sine' },
        refresh: { freq: 550, duration: 0.1, type: 'triangle' }
      };

      const config = sounds[type] || sounds.click;

      oscillator.frequency.value = config.freq;
      oscillator.type = config.type;

      gainNode.gain.setValueAtTime(0.08, ctx.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + config.duration);

      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + config.duration);
    } catch (e) {
      // Sound not supported - fail silently
    }
  },

  toggle() {
    SoundFX._persist(!this.enabled);
    return this.enabled;
  },
  enable() { SoundFX._persist(true); },
  disable() { SoundFX._persist(false); },
  // بيكتب الحالة في المكانين: الزرار السريع (app_sounds) وإعداد «الأصوات» (appSettings + الداتابيز)
  _persist(on) {
    try { localStorage.setItem('app_sounds', on ? 'on' : 'off'); } catch (_) {}
    try {
      const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
      if ((s.sounds !== false) === on) return;
      s.sounds = on;
      localStorage.setItem('appSettings', JSON.stringify(s));
      fetch('elos-db://settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sounds: on }) }).catch(() => {});
    } catch (_) {}
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// 🔔 TOAST NOTIFICATIONS SYSTEM
// ═══════════════════════════════════════════════════════════════════════════

let _toastContainer = null;

function _createToastContainer() {
  if (_toastContainer && document.body.contains(_toastContainer)) return _toastContainer;

  _toastContainer = document.createElement('div');
  _toastContainer.id = 'toast-container';
  _toastContainer.style.cssText = `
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
  document.body.appendChild(_toastContainer);
  return _toastContainer;
}

function _ensureToastAnimations() {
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
}

/**
 * عرض إشعار Toast
 * @param {string} message - نص الرسالة
 * @param {string} type - نوع الإشعار: 'success', 'error', 'warning', 'info'
 * @param {number} duration - مدة العرض بالميللي ثانية (افتراضي 3000)
 * @param {boolean} playSound - تشغيل صوت مع الإشعار (افتراضي true)
 */
function showToast(message, type = 'info', duration = 3000, playSound = true) {
  const container = _createToastContainer();
  _ensureToastAnimations();

  // تشغيل صوت مناسب
  if (playSound) {
    const soundMap = {
      success: 'success',
      error: 'error',
      warning: 'warning',
      info: 'notify'
    };
    SoundFX.play(soundMap[type] || 'notify');
  }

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
      direction: rtl;
      text-align: right;
    ">
      <span style="font-size: 18px;">${icons[type]}</span>
      <span style="flex: 1; line-height: 1.4;">${window.escapeHtml(message)}</span>
    </div>
  `;

  container.appendChild(toast);

  // إزالة تلقائية
  setTimeout(() => {
    toast.style.animation = 'toastSlideOut 0.3s ease-out';
    setTimeout(() => toast.remove(), 300);
  }, duration);

  return toast;
}

// ═══════════════════════════════════════════════════════════════════════════
// 🎯 QUICK HELPER FUNCTIONS
// ═══════════════════════════════════════════════════════════════════════════

// إشعارات سريعة مع أصوات مناسبة
const Toast = {
  success: (msg, duration = 3000) => showToast(msg, 'success', duration),
  error: (msg, duration = 4000) => showToast(msg, 'error', duration),
  warning: (msg, duration = 3500) => showToast(msg, 'warning', duration),
  info: (msg, duration = 3000) => showToast(msg, 'info', duration),

  // إشعارات بدون صوت
  silent: {
    success: (msg, duration = 3000) => showToast(msg, 'success', duration, false),
    error: (msg, duration = 4000) => showToast(msg, 'error', duration, false),
    warning: (msg, duration = 3500) => showToast(msg, 'warning', duration, false),
    info: (msg, duration = 3000) => showToast(msg, 'info', duration, false)
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// 📋 CONFIRMATION DIALOGS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * عرض مربع تأكيد مع تصميم موحد
 * @param {string} message - رسالة التأكيد
 * @param {string} confirmText - نص زر التأكيد (افتراضي: 'تأكيد')
 * @param {string} cancelText - نص زر الإلغاء (افتراضي: 'إلغاء')
 * @param {string} type - نوع التأكيد: 'danger', 'warning', 'info' (افتراضي: 'warning')
 * @returns {Promise<boolean>}
 */
function showConfirm(message, confirmText = 'تأكيد', cancelText = 'إلغاء', type = 'warning') {
  return new Promise((resolve) => {
    SoundFX.play('warning');

    const colors = {
      danger: '#ef4444',
      warning: '#f59e0b',
      info: '#3b82f6'
    };

    // ✅ دعم الوضع الفاتح والداكن
    const isLightMode = document.body.classList.contains('light-mode') ||
                        document.documentElement.getAttribute('data-theme') === 'light' ||
                        window.matchMedia('(prefers-color-scheme: light)').matches && !document.body.classList.contains('dark-mode');

    const bgColor = isLightMode ? 'linear-gradient(135deg, #ffffff 0%, #f8fafc 100%)' : 'linear-gradient(135deg, #1a1f29 0%, #151921 100%)';
    const textColor = isLightMode ? '#1e293b' : '#e6e8ee';
    const borderColor = isLightMode ? '#e2e8f0' : '#3d4350';
    const cancelTextColor = isLightMode ? '#64748b' : '#8b93a6';
    const shadowColor = isLightMode ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.5)';
    const overlayBg = isLightMode ? 'rgba(0, 0, 0, 0.4)' : 'rgba(0, 0, 0, 0.7)';

    const overlay = document.createElement('div');
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      background: ${overlayBg};
      backdrop-filter: blur(4px);
      z-index: 10001;
      display: flex;
      align-items: center;
      justify-content: center;
      animation: fadeIn 0.2s ease-out;
    `;

    overlay.innerHTML = `
      <style>
        @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes scaleIn { from { opacity: 0; transform: scale(0.9); } to { opacity: 1; transform: scale(1); } }
        .confirm-dialog-content::-webkit-scrollbar { width: 6px; }
        .confirm-dialog-content::-webkit-scrollbar-track { background: transparent; border-radius: 3px; }
        .confirm-dialog-content::-webkit-scrollbar-thumb { background: ${colors[type]}; border-radius: 3px; }
      </style>
      <div style="
        background: ${bgColor};
        border: 1px solid ${colors[type]};
        border-radius: 16px;
        padding: 24px;
        max-width: 450px;
        width: 90%;
        max-height: 85vh;
        box-shadow: 0 20px 50px ${shadowColor};
        animation: scaleIn 0.2s ease-out;
        direction: rtl;
        text-align: center;
        display: flex;
        flex-direction: column;
      ">
        <div style="font-size: 48px; margin-bottom: 16px; flex-shrink: 0;">
          ${type === 'danger' ? '🗑️' : type === 'warning' ? '⚠️' : 'ℹ️'}
        </div>
        <div class="confirm-dialog-content" style="
          color: ${textColor};
          font-size: 15px;
          line-height: 1.7;
          margin-bottom: 20px;
          white-space: pre-line;
          overflow-y: auto;
          max-height: 50vh;
          padding: 0 8px;
          text-align: right;
          flex: 1;
          min-height: 0;
        ">
          ${message}
        </div>
        <div style="display: flex; gap: 12px; justify-content: center; flex-shrink: 0; padding-top: 4px;">
          <button id="confirmDialogCancel" style="
            padding: 12px 24px;
            border-radius: 8px;
            border: 1px solid ${borderColor};
            background: transparent;
            color: ${cancelTextColor};
            font-size: 14px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.2s;
          ">${cancelText}</button>
          <button id="confirmDialogOk" style="
            padding: 12px 24px;
            border-radius: 8px;
            border: none;
            background: ${colors[type]};
            color: white;
            font-size: 14px;
            font-weight: 600;
            cursor: pointer;
            transition: all 0.2s;
          ">${confirmText}</button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const handleConfirm = () => {
      SoundFX.play('click');
      overlay.remove();
      resolve(true);
    };

    const handleCancel = () => {
      SoundFX.play('click');
      overlay.remove();
      resolve(false);
    };

    overlay.querySelector('#confirmDialogOk').addEventListener('click', handleConfirm);
    overlay.querySelector('#confirmDialogCancel').addEventListener('click', handleCancel);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) handleCancel();
    });

    // ESC للإلغاء
    const escHandler = (e) => {
      if (e.key === 'Escape') {
        document.removeEventListener('keydown', escHandler);
        handleCancel();
      }
    };
    document.addEventListener('keydown', escHandler);
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 🔄 LOADING INDICATOR
// ═══════════════════════════════════════════════════════════════════════════

const Loading = {
  overlay: null,

  show(message = 'جاري التحميل...') {
    if (this.overlay) return;

    this.overlay = document.createElement('div');
    this.overlay.id = 'loadingOverlay';
    this.overlay.style.cssText = `
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(4px);
      z-index: 10002;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-direction: column;
      gap: 16px;
    `;

    this.overlay.innerHTML = `
      <style>
        @keyframes spin { to { transform: rotate(360deg); } }
      </style>
      <div style="
        width: 48px;
        height: 48px;
        border: 4px solid #3d4350;
        border-top-color: #00d4aa;
        border-radius: 50%;
        animation: spin 1s linear infinite;
      "></div>
      <span style="color: #e6e8ee; font-size: 14px;">${window.escapeHtml(message)}</span>
    `;

    document.body.appendChild(this.overlay);
  },

  hide() {
    if (this.overlay) {
      this.overlay.remove();
      this.overlay = null;
    }
  },

  async wrap(promise, message = 'جاري التحميل...') {
    this.show(message);
    try {
      return await promise;
    } finally {
      this.hide();
    }
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// 📤 EXPORTS (for module systems)
// ═══════════════════════════════════════════════════════════════════════════

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SoundFX, showToast, Toast, showConfirm, Loading };
}

// تصدير للـ window للاستخدام في HTML
window.SoundFX = SoundFX;
window.showToast = showToast;
window.Toast = Toast;
window.showConfirm = showConfirm;

// 🧑‍💼 اسم البائع/الكاشير الحالي للطباعة — اسم العرض لو موجود وإلا اسم الدخول
window.elosCurrentSellerName = function () {
  try {
    const u = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}') || {};
    return String(u.displayName || u.display_name || u.username || '').trim();
  } catch (e) { return ''; }
};
window.Loading = Loading;

// ═══════════════════════════════════════════════════════════════════════════
// 💬 إرسال واتساب موحّد لكل الصفحات (صيانة/مشتريات/عملاء/موردين/مبيعات...)
//   بيوصّل خدمة Baileys (window.parent.elosWA) لو مفعّلة → إرسال أوتوماتيكي من
//   رقم المحل. لو مش مفعّلة → يرجع لمسار wa.me اليدوي (يفتح واتساب برسالة جاهزة).
//   كل الصفحات جوه iframe فبنجيب الجسر من parent/top.
// ═══════════════════════════════════════════════════════════════════════════
(function initSharedWhatsApp() {
  // بنجيب الجسر من parent/top (صفحات جوه iframe) — للتوافق فقط. الإرسال الحقيقي
  // بقى عبر elos-db://wa-* عشان يشتغل على السيرفر والأجهزة الفرعية (الكاشير).
  function getWA() {
    try { if (window.elosWA) return window.elosWA; } catch (e) {}
    try { if (window.parent && window.parent.elosWA) return window.parent.elosWA; } catch (e) {}
    try { if (window.top && window.top.elosWA) return window.top.elosWA; } catch (e) {}
    return null;
  }
  window.getWA = getWA;

  // حالة خدمة واتساب من السيرفر (في وضع الكاشير elos-db بيتوجّه للسيرفر تلقائياً)
  var _waStatus = null;
  window.elosWAStatus = async function () {
    try {
      var res = await fetch('elos-db://wa-status');
      if (res.ok) { _waStatus = await res.json(); }
    } catch (e) {}
    return _waStatus;
  };
  // تحديث أولي للكاش — **لازم يتأجّل لحد ما الـfetch interceptor يتركّب**.
  // `elos-db://` مش سكيم حقيقي؛ الـinterceptor هو اللي بيحوّله لـhttp. في صفحات
  // الـiframe الترتيب سليم (session-inject.js/user-controls.js في الـhead قبل
  // shared.js)، لكن في القشرة (app.html) الـinterceptor inline في الـbody بينما
  // shared.js في السطر 9 — فالنداء الفوري كان بيخرج خام ويدي
  // `net::ERR_UNKNOWN_URL_SCHEME` في الكونسول عند كل تشغيل.
  // DOMContentLoaded بيضمن الاتنين: سكربتات الـhead والـbody كلها اتنفّذت.
  function primeWAStatus() { try { window.elosWAStatus(); } catch (e) {} }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', primeWAStatus, { once: true });
  } else {
    primeWAStatus();
  }
  function waServiceReady() { return !!(_waStatus && _waStatus.enabled && _waStatus.riskAccepted); }
  window.waServiceReady = waServiceReady;

  // 🚫 الرقم متصل والعميل له رقم بس الخدمة مقفولة → رسالة بالسبب بدل ما wa.me
  //    يفتح كروم في صمت (المستخدم شايف «متصل» ومش فاهم ليه المتصفح فتح).
  //    من غير رقم عميل، أو الخدمة مش متصلة أصلاً → wa.me زي الأول.
  window.elosWABlockReason = function (st, phone) {
    if (!phone || !st || !(st.connected || st.status === 'connected')) return null;
    if (!st.enabled) return 'رقم واتساب متصل بس الخدمة مش متفعّلة — علّم «تفعيل خدمة واتساب» من الإعدادات ← واتساب';
    if (!st.riskAccepted) return 'رقم واتساب متصل بس لسه ماوافقتش على تنبيه الخدمة — فعّلها من الإعدادات ← واتساب';
    return null;
  };

  // تطبيع رقم الهاتف — كود الدولة حسب العملة (SAR→966 السعودية، غير كده→20 مصر)
  // النسخة الموحّدة (كانت مكرّرة في pos.js). بترجّع الرقم بصيغة دولية بدون +.
  if (!window.waFormatPhone) {
    window.waFormatPhone = function (raw) {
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
  }

  // ═══════════════════════════════════════════════════════════════
  // 🛡️ حارس التسعير — سعر البيع مايقلّش عن التكلفة
  // ───────────────────────────────────────────────────────────────
  // صنف متسجّل بسعر بيع تحت تكلفته = خسارة مضمونة على كل قطعة تتباع،
  // وغالباً غلطة كتابة.
  //
  // الحارس ده **تابع لإعداد «البيع بالخسارة»** (`lossSalePolicy`) — نفس
  // الإعداد اللي بيحكم لحظة البيع في نقطة البيع ومبيعات الأجهزة:
  //   block        → منع نهائي
  //   allow_warn   → تحذير + تأكيد (الافتراضي)
  //   allow_silent → يعدّي من غير كلام
  //
  // قرار واحد في مكان واحد: اللي مانع البيع بخسارة مايصحّش يسجّل سعر
  // خسران في كارت الصنف من الأساس، واللي سايب مساحة تفاوض مايتقفلش
  // في وشّه وهو بيدخّل أصنافه.
  //
  // صفر = «مفيش سعر متحدّد» مش خسارة فبيعدّي، ونفس القاعدة على سعر
  // الجملة لأنه بيع برضه.
  // ═══════════════════════════════════════════════════════════════

  // الفحص الخام — من غير سياسة.
  // items: [{ label, cost, sell, wholesale }]
  // → { ok, violations: [{ label, kind, price, cost, message }], message }
  window.elosCheckPriceAboveCost = function (items) {
    var list = Array.isArray(items) ? items : [items];
    var money = function (n) {
      return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });
    };
    // الرسالة بتتعرض جوّه innerHTML في showToast/showConfirm، واسم الصنف
    // داخل من المستخدم — فلازم يتهرّب.
    var esc = function (t) {
      return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    };

    var violations = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i] || {};
      var cost = Number(it.cost) || 0;
      if (cost <= 0) continue;                       // مفيش تكلفة → مفيش مقارنة

      var who = esc(String(it.label || '').trim());
      var prefix = who ? '«' + who + '»: ' : '';

      var pairs = [
        { kind: 'سعر البيع', price: Number(it.sell) || 0 },
        { kind: 'سعر الجملة', price: Number(it.wholesale) || 0 }
      ];
      for (var k = 0; k < pairs.length; k++) {
        var p = pairs[k];
        if (p.price > 0 && p.price < cost) {
          violations.push({
            label: it.label || '', kind: p.kind, price: p.price, cost: cost,
            message: prefix + p.kind + ' (' + money(p.price) + ') أقل من التكلفة (' + money(cost) + ')'
          });
        }
      }
    }

    return violations.length
      ? { ok: false, violations: violations, message: violations[0].message + ' — صحّح السعر قبل الحفظ' }
      : { ok: true, violations: [] };
  };

  // نفس الفحص + سياسة الإعداد، وبيتولّى التوست/التأكيد بنفسه.
  // بيرجّع Promise<boolean> — true يعني كمّل الحفظ.
  window.elosEnforcePricingPolicy = async function (items) {
    var chk = window.elosCheckPriceAboveCost(items);
    if (chk.ok) return true;

    var policy = 'allow_warn';
    try { policy = (JSON.parse(localStorage.getItem('appSettings') || '{}')).lossSalePolicy || 'allow_warn'; } catch (e) {}
    if (policy === 'allow_silent') return true;

    var v = chk.violations;
    var lines = v.slice(0, 5).map(function (x) { return '• ' + x.message; }).join('\n');
    if (v.length > 5) lines += '\n• و' + (v.length - 5) + ' غيرهم';

    if (policy === 'block') {
      var head = (v.length > 1) ? (v.length + ' أسعار تحت التكلفة') : v[0].message;
      if (typeof showToast === 'function') {
        showToast('⛔ البيع بالخسارة ممنوع في الإعدادات — ' + head, 'error', 7000);
      }
      return false;
    }

    // allow_warn — الافتراضي
    if (typeof showConfirm !== 'function') return true;
    return await showConfirm(
      'سعر بيع تحت التكلفة!\n\n' + lines +
      '\n\nالفرق ده خسارة على كل قطعة تتباع. تسجّل برضه؟',
      // 'warning' مش 'danger': التانية بترسم أيقونة سلة مهملات ومفيش حاجة بتتحذف هنا
      'سجّل برضه', 'رجّعني أصحّح', 'warning'
    );
  };

  // ═══════════════════════════════════════════════════════════════
  // 🧭 مزامنة حالة الشل مع صفحة اتفتحت جوّه **نفس الإطار**
  // ───────────────────────────────────────────────────────────────
  // في العادي التنقّل بيتم بـ`router.navigate()`. بس فيه حالة واحدة
  // لازم الصفحة تتفتح جوّه إطارها هي: زرار «بيع» في مخزن الأجهزة —
  // نقطة البيع بتقرا سلة التسليم من التخزين **عند التحميل**، والراوتر
  // بيعرض إطارها المحفوظ (keepAlive) من غير تحميل، فالجهاز مايوصلش.
  //
  // النتيجة كانت إن الشل مايعرفش إن الصفحة اتغيّرت: التحديد في القايمة
  // والعنوان يفضلوا واقفين على الصفحة القديمة. الدالة دي بتصلّح ده.
  //
  // ⚠️ تحديث `currentRoute` **مش تفصيلة**: من غيره الضغط على «المخزون»
  //    تاني بيرجع من غير ما يعمل حاجة (`navigate` بتتجاهل الصفحة اللي
  //    هي فاكرة إنها الحالية) — والمستخدم يفضل حابس بلا طريق رجوع.
  // ═══════════════════════════════════════════════════════════════
  window.elosSyncShellRoute = function (route) {
    try {
      var shell = (window.parent && window.parent !== window) ? window.parent : null;
      var r = shell && shell.router;
      if (!r || !r.routes || typeof r.routes.get !== 'function') return false;
      var target = r.routes.get(route);
      if (!target) return false;

      if (typeof r.updateSidebar === 'function') r.updateSidebar(route);
      r.currentRoute = target;

      if (target.title) {
        ['pageTitle', 'titlebarPageTitle'].forEach(function (id) {
          var el = shell.document.getElementById(id);
          if (el) el.textContent = target.title;
        });
      }
      return true;
    } catch (e) { return false; }
  };

  // الدالة الموحّدة: تبعت رسالة واتساب (نص + PDF اختياري).
  //   opts: { phone, text, html?, ref?, customerName?, mode? }
  //   - لو خدمة Baileys مفعّلة والرقم موجود → enqueue أوتوماتيكي (mode افتراضي 'outbound').
  //   - غير كده → wa.me (يفتح واتساب برسالة جاهزة؛ الـ PDF مايتبعتش في المسار ده).
  // بترجّع Promise<boolean>.
  window.elosSendWhatsApp = async function (opts) {
    opts = opts || {};
    var rawPhone = opts.phone || '';
    var text = opts.text || '';
    // 🌍 الرسايل مكتوبة بـ«ج.م» ثابت، والنص ده رايح للزبون برّه الشاشة فمبيعدّيش
    //    على currency-relabel.js — بنبدّل الرمز هنا (renderer/js/country.js).
    if (window.ElosCountry && window.ElosCountry.relabel) {
      text = window.ElosCountry.relabel(text);
      if (opts.html) opts.html = window.ElosCountry.relabel(opts.html);
    }

    // حالة لحظية من السيرفر (يشتغل على كل الأجهزة — الكاشير الفرعي بيروح للسيرفر)
    var st = await window.elosWAStatus();
    var ready = !!(st && st.enabled && st.riskAccepted);

    // ✍️ «نص ختام الرسالة» من إعدادات واتساب (whatsappFooterText): الصفحات بتكتب
    //    {{WA_CLOSING}} مكان سطر الختام — كانت كاتبة «شكراً لتعاملكم معنا» ثابت،
    //    فالإعداد كان بيشتغل في نقطة البيع بس. الفاضي = نفس الافتراضي بتاع نقطة البيع.
    if (text.indexOf('{{WA_CLOSING}}') !== -1) {
      var closing = (st && st.footerText && String(st.footerText).trim()) || 'شكراً لتعاملكم معنا 🙏';
      text = text.split('{{WA_CLOSING}}').join(closing);
    }

    if (ready && rawPhone) {
      try {
        var res = await fetch('elos-db://wa-enqueue', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ref: opts.ref || null,
            phone: rawPhone,
            customerName: opts.customerName || null,
            text: text,
            html: opts.html || null,
            mode: opts.mode || 'outbound' // الأزرار اليدوية = إرسال مباشر فوري
          })
        });
        var r = res.ok ? await res.json() : null;
        // 🔁 نفس الرسالة اتبعتت/في الطابور (نفس منطق نقطة البيع)
        if (r && r.code === 'duplicate') {
          var again = false;
          if (r.status === 'sent' && (opts.mode || 'outbound') === 'outbound' && typeof window.showConfirm === 'function') {
            again = await window.showConfirm('💬 دي اتبعتت على واتساب بالفعل — تبعتها تاني؟', 'ابعتها تاني', 'لأ', 'info');
          }
          if (!again) {
            if (r.status !== 'sent' && window.showToast) showToast('💬 ' + r.error, 'info', 3500);
            return false;
          }
          res = await fetch('elos-db://wa-enqueue', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ref: opts.ref || null, phone: rawPhone, customerName: opts.customerName || null,
              text: text, html: opts.html || null, mode: opts.mode || 'outbound', force: true })
          });
          r = res.ok ? await res.json() : null;
        }
        if (r && r.success) {
          if (window.showToast) showToast('💬 دخلت طابور الإرسال واتساب' + (opts.html ? ' (نص + ' + (st && st.invoiceFormat === 'image' ? 'صورة' : 'PDF') + ')' : ''), 'success', 3000);
          return true;
        }
        if (window.showToast) showToast('⚠️ ' + ((r && r.error) || 'تعذر إدخال الرسالة للطابور'), 'warning');
        return false;
      } catch (e) {
        if (window.Logger) Logger.error('[WA] service send failed, falling back to wa.me:', e);
        // نكمل للـ fallback تحت
      }
    }

    var blocked = window.elosWABlockReason(st, rawPhone);
    if (blocked) {
      if (window.showToast) showToast('⚠️ ' + blocked, 'warning', 6000);
      return false;
    }

    // fallback: wa.me — رابط واتساب لا يقدر يرفق ملف تلقائياً.
    if (opts.html && window.showToast) {
      showToast('⚠️ إرسال PDF المباشر يحتاج تفعيل خدمة واتساب من الإعدادات؛ سيفتح واتساب بالنص فقط', 'warning', 5500);
    }
    // fallback: wa.me
    var phone = window.waFormatPhone(rawPhone);
    var url = phone
      ? 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text)
      : 'https://wa.me/?text=' + encodeURIComponent(text);
    console.log('open-external:' + url); // main/windows.js بيلتقط ده ويفتح الرابط
    if (window.showToast) showToast('📱 جارٍ فتح واتساب...', 'info', 2000);
    return true;
  };
})();

} // End of double-load prevention guard

// ═══════════════════════════════════════════════════════════════════════════
// 🗑️ مودال "تعليم صنف تالف/هالك" (مشترك: أجهزة / إكسسوار / قطع غيار)
//   بيخصم من المخزون ويتحسب خسارة (نقص رأس المال بقيمة التكلفة) — بدون خزينة.
//   opts: { itemType:'device'|'accessory'|'repair_part', itemId, itemName,
//           maxQty (للكمية), unitCost (لمعاينة الخسارة), onDone(data) }
// ═══════════════════════════════════════════════════════════════════════════
if (!window.openDamageModal) {
  window.openDamageModal = function(opts) {
    opts = opts || {};
    const itemType = opts.itemType;
    const showQty = itemType !== 'device';
    const cost = Number(opts.unitCost || 0);
    const maxQty = Number(opts.maxQty || 0);
    const esc = window.escapeHtml || (s => String(s == null ? '' : s));
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t); };
    const fmtN = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: elosDp(), maximumFractionDigits: elosDp() });

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;z-index:100000;';
    overlay.innerHTML =
      '<div dir="rtl" style="background:var(--bg-primary,#fff);color:var(--text-primary,#111);border-radius:12px;max-width:430px;width:92%;padding:20px;box-shadow:0 12px 48px rgba(0,0,0,0.35);font-family:inherit;">' +
        '<h3 style="margin:0 0 6px;font-size:17px;">🗑️ تعليم تالف / هالك</h3>' +
        '<div style="font-size:13px;color:var(--text-secondary,#666);margin-bottom:14px;">' + esc(opts.itemName || '') + '</div>' +
        (showQty
          ? '<label style="font-size:13px;font-weight:600;display:block;">الكمية التالفة</label>' +
            '<input id="dmgQty" type="number" min="1" ' + (maxQty ? 'max="' + maxQty + '"' : '') + ' value="1" style="width:100%;padding:9px;margin:5px 0 4px;border:1px solid var(--border,#ccc);border-radius:8px;background:var(--bg-secondary,#fff);color:inherit;">' +
            '<div style="font-size:12px;color:var(--text-secondary,#666);margin-bottom:12px;">المتاح: ' + (maxQty || 0) + '</div>'
          : '') +
        '<label style="font-size:13px;font-weight:600;display:block;">السبب (اختياري)</label>' +
        '<textarea id="dmgReason" rows="2" placeholder="مثلاً: كسر / تلف أثناء التخزين / عطل غير قابل للإصلاح" style="width:100%;padding:9px;margin:5px 0 12px;border:1px solid var(--border,#ccc);border-radius:8px;resize:vertical;background:var(--bg-secondary,#fff);color:inherit;"></textarea>' +
        '<div id="dmgLoss" style="font-size:14px;font-weight:800;color:#ef4444;margin-bottom:10px;"></div>' +
        '<div style="background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.3);border-radius:8px;padding:9px 11px;font-size:12px;color:#b91c1c;margin-bottom:16px;line-height:1.5;">⚠️ هيتخصم من المخزون ويتحسب خسارة (نقص رأس المال بقيمة التكلفة). مفيش حركة خزينة.</div>' +
        '<div style="display:flex;gap:8px;justify-content:flex-start;">' +
          '<button id="dmgConfirm" style="padding:9px 18px;border:none;background:#ef4444;color:#fff;border-radius:8px;cursor:pointer;font-weight:700;">تأكيد التلف</button>' +
          '<button id="dmgCancel" style="padding:9px 18px;border:1px solid var(--border,#ccc);background:transparent;color:inherit;border-radius:8px;cursor:pointer;">إلغاء</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);

    const qtyEl = overlay.querySelector('#dmgQty');
    const reasonEl = overlay.querySelector('#dmgReason');
    const lossEl = overlay.querySelector('#dmgLoss');
    const confirmBtn = overlay.querySelector('#dmgConfirm');
    const close = () => overlay.remove();

    const updateLoss = () => {
      const q = showQty ? (Number(qtyEl.value) || 0) : 1;
      lossEl.textContent = cost > 0 ? ('الخسارة المتوقعة: ' + fmtN(cost * q)) : '';
    };
    updateLoss();
    if (qtyEl) qtyEl.addEventListener('input', updateLoss);
    overlay.querySelector('#dmgCancel').onclick = close;
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    confirmBtn.onclick = async () => {
      let qty = 1;
      if (showQty) {
        qty = Number(qtyEl.value);
        if (!(qty > 0)) { toast('أدخل كمية صحيحة', 'error'); return; }
        if (maxQty && qty > maxQty) { toast('الكمية أكبر من المتاح', 'error'); return; }
      }
      const reason = (reasonEl.value || '').trim() || null;
      const endpoint = itemType === 'device' ? ('elos-db://devices/' + opts.itemId + '/scrap')
        : itemType === 'accessory' ? ('elos-db://accessories/' + opts.itemId + '/damage')
        : ('elos-db://repair-parts/' + opts.itemId + '/damage');
      const payload = itemType === 'device' ? { reason } : { qty, reason };
      confirmBtn.disabled = true; confirmBtn.textContent = 'جارٍ...';
      try {
        const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.error) throw new Error(data.error || 'فشل تسجيل التلف');
        toast('✅ تم تعليم الصنف تالف وخصمه من المخزون', 'success');
        close();
        if (typeof opts.onDone === 'function') opts.onDone(data);
      } catch (e) {
        toast(e.message || 'فشل تسجيل التلف', 'error');
        confirmBtn.disabled = false; confirmBtn.textContent = 'تأكيد التلف';
      }
    };
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// 🔧 INPUT FREEZE FIX V3 - حل مشكلة تجمد الـ inputs (محسّن للاستخدام الطويل)
// ═══════════════════════════════════════════════════════════════════════════

// Prevent double-loading: if InputFreezeFix already exists, skip redefinition
if (typeof window.InputFreezeFix === 'undefined' || window.InputFreezeFix === null) {
var InputFreezeFix = {
  checkInterval: null,
  lastCheck: 0,
  initialized: false,
  observer: null,

  // ✅ Bound handlers للـ removal لاحقاً
  _clickHandler: null,
  _focusHandler: null,
  _keydownHandler: null,

  init() {
    // ✅ منع التهيئة المتكررة
    if (this.initialized) {
      Logger.log('[InputFreezeFix] Already initialized, skipping');
      return;
    }
    this.initialized = true;

    // ✅ إنشاء handlers مرة واحدة فقط (bound)
    this._clickHandler = (e) => {
      // الحدث ممكن يتـ forward من الـ parent فيكون target هو document (مالوش closest)
      if (!e.target || typeof e.target.closest !== 'function') return;
      const input = e.target.closest('input, textarea, select, button');
      if (input) this.quickFix();
    };

    this._focusHandler = (e) => {
      if (e.target.matches && e.target.matches('input, textarea, select')) {
        this.quickFix();
      }
    };

    this._keydownHandler = (e) => {
      // الحدث ممكن يتـ forward من الـ parent فيكون target هو document (مالوش closest)
      if (e.target && typeof e.target.closest === 'function') {
        const input = e.target.closest('input, textarea, select');
        if (input) this.quickFix();
      }
      if (e.key === 'Escape') {
        setTimeout(() => this.fixBodyState(), 50);
      }
    };

    // ✅ إضافة الـ handlers مرة واحدة فقط
    document.addEventListener('click', this._clickHandler, true);
    document.addEventListener('focus', this._focusHandler, true);
    document.addEventListener('keydown', this._keydownHandler, true);

    // ✅ مراقبة دورية كل 5 ثواني (بدلاً من 3) — بتقف والصفحة مخفية (keepAlive iframe)
    if (this.checkInterval) clearInterval(this.checkInterval);
    this.checkInterval = setInterval(() => {
      if (window.ELOS_PAGE_VISIBLE === false) return;
      this.cleanupOrphanedModals();
    }, 5000);

    // ✅ مراقبة MutationObserver محسّنة
    this.observeDOM();

    // ✅ تنظيف عند إغلاق الصفحة
    window.addEventListener('beforeunload', () => this.destroy());

    Logger.log('[InputFreezeFix] Initialized v3 (optimized for long sessions)');
  },

  // ✅ دالة التنظيف الكامل
  destroy() {
    if (this._clickHandler) {
      document.removeEventListener('click', this._clickHandler, true);
    }
    if (this._focusHandler) {
      document.removeEventListener('focus', this._focusHandler, true);
    }
    if (this._keydownHandler) {
      document.removeEventListener('keydown', this._keydownHandler, true);
    }
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.initialized = false;
    Logger.log('[InputFreezeFix] Destroyed');
  },

  // إصلاح سريع (يتم استدعاؤه كثيراً)
  quickFix() {
    if (window.ELOS_PAGE_VISIBLE === false) return; // صفحة مخفية = مفيش تفاعل يتصلّح
    const now = Date.now();
    if (now - this.lastCheck < 100) return;
    this.lastCheck = now;

    // ✅ FIX: تغطية كل أنواع المودالات في البرنامج
    const hasActiveModal = document.querySelector(
      '.modal-overlay[style*="flex"], .modal-overlay.active, .modal.active, ' +
      '.modal-overlay.show, .cash-tx-modal.show, .drawer-modal-overlay.show, ' +
      '.repairs-modal.active, .day-closing-modal-overlay.show, ' +
      '.unified-checkout-modal.show, .checkout-modal.show, ' +
      '.elos-acc-modal-overlay.visible, .modal[style*="display: flex"]'
    );
    if (!hasActiveModal) {
      if (document.body.style.overflow === 'hidden') {
        document.body.style.overflow = '';
      }
      if (document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = '';
      }
    }
  },

  // ✅ مراقبة الـ DOM محسّنة (observer واحد فقط)
  observeDOM() {
    if (this.observer) {
      this.observer.disconnect();
    }

    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' &&
            mutation.attributeName === 'style' &&
            mutation.target === document.body) {
          setTimeout(() => this.quickFix(), 50);
          break;
        }
      }
    });

    this.observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['style']
    });
  },

  // إصلاح حالة الـ body
  fixBodyState() {
    // ✅ FIX: تغطية كل أنواع المودالات
    const activeModals = document.querySelectorAll(
      '.modal-overlay.active, .modal.active, .modal-overlay[style*="flex"], ' +
      '.modal-overlay.show, .cash-tx-modal.show, .drawer-modal-overlay.show, ' +
      '.repairs-modal.active, .day-closing-modal-overlay.show, ' +
      '.unified-checkout-modal.show, .checkout-modal.show, ' +
      '.elos-acc-modal-overlay.visible, .modal[style*="display: flex"]'
    );
    if (activeModals.length === 0) {
      document.body.style.overflow = '';
      document.body.style.pointerEvents = '';
    }
  },

  // ✅ FIX: تنظيف شامل لكل أنواع المودالات المعلقة في البرنامج
  cleanupOrphanedModals() {
    // كل أنواع المودالات في البرنامج
    const visibleModals = document.querySelectorAll(
      '.modal-overlay[style*="flex"], .modal-overlay.active, .modal-overlay.show, ' +
      '.cash-tx-modal.show, .drawer-modal-overlay.show, ' +
      '.repairs-modal.active, .day-closing-modal-overlay.show, ' +
      '.unified-checkout-modal.show, .checkout-modal.show, ' +
      '.elos-acc-modal-overlay.visible, ' +
      '.modal[style*="display: flex"], .modal[style*="display: block"]'
    );
    let hasRealModal = false;

    visibleModals.forEach(modal => {
      // تحقق إن المودال فيه محتوى فعلي (مش overlay فاضي عالق)
      const container = modal.querySelector(
        '.modal, .modal-container, .modal-content, .drawer-modal-container, ' +
        '.cash-tx-content, .checkout-container, .repairs-modal-content, ' +
        '.details-modal, [class*="content"], [class*="container"]'
      );
      if (container && container.offsetHeight > 0) {
        hasRealModal = true;
      } else {
        // ✅ لو الـ modal نفسه هو overlay وفيه child مباشر visible → اعتبره حقيقي
        const anyVisibleChild = modal.querySelector(':scope > *');
        if (anyVisibleChild && anyVisibleChild.offsetHeight > 0) {
          hasRealModal = true;
          return; // skip cleanup
        }
        // تنظيف شامل: كل الطرق الممكنة لإخفاء المودال
        modal.style.display = 'none';
        modal.style.opacity = '';
        modal.style.visibility = '';
        modal.classList.remove('active', 'show', 'visible', 'open');
        Logger.warn('[InputFreezeFix] 🧹 تنظيف modal عالق:', modal.id || modal.className);
      }
    });

    if (!hasRealModal) {
      if (document.body.style.overflow === 'hidden') {
        document.body.style.overflow = '';
      }
      if (document.body.style.pointerEvents === 'none') {
        document.body.style.pointerEvents = '';
      }
    }
  },

  // إصلاح يدوي كامل
  forceReset() {
    document.body.style.overflow = '';
    document.body.style.pointerEvents = '';
    document.body.style.position = '';

    // ✅ FIX: تنظيف كل أنواع المودالات
    document.querySelectorAll(
      '.modal-overlay, .modal, .cash-tx-modal, .drawer-modal-overlay, ' +
      '.repairs-modal, .day-closing-modal-overlay, .unified-checkout-modal, ' +
      '.checkout-modal, .elos-acc-modal-overlay, [class*="modal-overlay"]'
    ).forEach(modal => {
      modal.classList.remove('active', 'show', 'visible', 'open');
      if (modal.style.display === 'flex' || modal.style.display === 'block') {
        modal.style.display = 'none';
      }
      modal.style.opacity = '';
      modal.style.visibility = '';
    });

    document.querySelectorAll('input, textarea, select, button').forEach(el => {
      el.style.pointerEvents = '';
    });

    document.body.click();
    Logger.log('[InputFreezeFix] Force reset completed');
    showToast('تم إعادة تعيين الصفحة', 'success');
  }
};

// ✅ تشغيل الإصلاح مرة واحدة فقط
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => InputFreezeFix.init(), { once: true });
} else {
  InputFreezeFix.init();
}

// تصدير للاستخدام اليدوي
window.InputFreezeFix = InputFreezeFix;
window.fixInputs = () => InputFreezeFix.forceReset();
} else {
  // InputFreezeFix already exists, just ensure it's initialized
  if (window.InputFreezeFix && typeof window.InputFreezeFix.init === 'function') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => window.InputFreezeFix.init(), { once: true });
    } else {
      window.InputFreezeFix.init();
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// 🎯 MODAL FOCUS HELPER V3 - إصلاح شامل لمشكلة الـ input في الـ modals
// ═══════════════════════════════════════════════════════════════════════════

// ✅ Selector موحد لكل أنواع الـ modals
// (.inst-modal / .tw-modal = مودالات الأقساط والتحويلات — كانوا برّه القايمة
//  فمكانش فيه تركيز تلقائي على أول حقل زي باقي الصفحات)
const MODAL_SELECTOR = '.modal, .modal-overlay, .unified-checkout-modal, .inst-modal, .tw-modal';

const ModalFocusHelper = {
  initialized: false,
  modalObserver: null,
  bodyObserver: null,
  styleObserver: null,
  observedModals: new WeakSet(), // لتتبع الـ modals اللي اتراقبت

  // ✅ دالة التركيز الفوري على أول input
  focusFirstInput(modalElement, selector = 'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])') {
    if (!modalElement) return;

    const firstInput = modalElement.querySelector(selector);
    if (firstInput) {
      // إزالة أي تأخير - التركيز فوري
      firstInput.focus();
      if (firstInput.select && firstInput.type !== 'checkbox' && firstInput.type !== 'radio') {
        firstInput.select();
      }
    }
  },

  // فتح modal مع focus تلقائي على أول input
  openModal(modalElement, firstInputSelector = 'input:not([type="hidden"]), textarea, select') {
    if (!modalElement) return;

    // إظهار الـ modal
    modalElement.classList.add('active');
    modalElement.style.display = 'flex';

    // ✅ التركيز فوري باستخدام requestAnimationFrame
    requestAnimationFrame(() => {
      this.focusFirstInput(modalElement, firstInputSelector);
    });
  },

  // إغلاق modal مع تنظيف
  closeModal(modalElement) {
    if (!modalElement) return;

    modalElement.classList.remove('active');
    modalElement.style.display = 'none';

    // إعادة body لحالته الطبيعية
    requestAnimationFrame(() => {
      InputFreezeFix.fixBodyState();
    });
  },

  // ✅ مراقبة modal جديد
  observeModal(modal) {
    if (!modal || this.observedModals.has(modal)) return;

    this.observedModals.add(modal);

    if (this.modalObserver) {
      this.modalObserver.observe(modal, {
        attributes: true,
        attributeFilter: ['class', 'style']
      });
    }
  },

  // ✅ تفعيل التركيز التلقائي لكل الـ modals في الصفحة
  initAutoFocus() {
    // ✅ منع التهيئة المتكررة
    if (this.initialized) {
      Logger.log('[ModalFocusHelper] Already initialized, skipping');
      return;
    }
    this.initialized = true;

    // ✅ مراقبة فتح أي modal
    this.modalObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          const target = mutation.target;

          // ✅ لو الـ modal اتفتح (بأي طريقة)
          const isActive = target.classList?.contains('active') ||
                          target.classList?.contains('show') ||
                          (target.style?.display === 'flex' || target.style?.display === 'block');

          if (isActive && target.matches?.(MODAL_SELECTOR)) {
            // ✅ التركيز فوري
            requestAnimationFrame(() => {
              this.focusFirstInput(target);
            });
            break;
          }
        }
      }
    });

    // ✅ مراقبة الـ modals الموجودة
    document.querySelectorAll(MODAL_SELECTOR).forEach(modal => {
      this.observeModal(modal);
    });

    // ✅ مراقبة إضافة modals جديدة للـ body (للـ dynamic modals)
    this.bodyObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'childList') {
          mutation.addedNodes.forEach(node => {
            if (node.nodeType === 1) { // Element node
              // ✅ لو الـ node نفسه modal
              if (node.matches?.(MODAL_SELECTOR)) {
                this.observeModal(node);
                // ✅ لو الـ modal اتضاف وهو مفتوح
                const isActive = node.classList?.contains('active') ||
                                node.classList?.contains('show') ||
                                node.style?.display === 'flex';
                if (isActive) {
                  requestAnimationFrame(() => {
                    this.focusFirstInput(node);
                  });
                }
              }
              // ✅ لو الـ node بيحتوي على modals
              node.querySelectorAll?.(MODAL_SELECTOR).forEach(modal => {
                this.observeModal(modal);
              });
            }
          });
        }
      }
    });

    this.bodyObserver.observe(document.body, {
      childList: true,
      subtree: false // مراقبة children المباشرين فقط
    });

    // ✅ مراقبة التغييرات في style لكل الـ document (لالتقاط display changes)
    this.styleObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
          const target = mutation.target;
          if (target.matches?.(MODAL_SELECTOR)) {
            const isVisible = target.style?.display === 'flex' || target.style?.display === 'block';
            if (isVisible) {
              requestAnimationFrame(() => {
                this.focusFirstInput(target);
              });
            }
          }
        }
      }
    });

    // مراقبة كل الـ modals الموجودة للـ style changes
    document.querySelectorAll(MODAL_SELECTOR).forEach(modal => {
      this.styleObserver.observe(modal, {
        attributes: true,
        attributeFilter: ['style']
      });
    });

    // ✅ تنظيف عند إغلاق الصفحة
    window.addEventListener('beforeunload', () => this.destroy());

    Logger.log('[ModalFocusHelper] Auto-focus initialized v3');
  },

  // ✅ دالة التنظيف
  destroy() {
    if (this.modalObserver) {
      this.modalObserver.disconnect();
      this.modalObserver = null;
    }
    if (this.bodyObserver) {
      this.bodyObserver.disconnect();
      this.bodyObserver = null;
    }
    if (this.styleObserver) {
      this.styleObserver.disconnect();
      this.styleObserver = null;
    }
    this.observedModals = new WeakSet();
    this.initialized = false;
    Logger.log('[ModalFocusHelper] Destroyed');
  }
};

// ✅ تشغيل ModalFocusHelper مرة واحدة فقط
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => ModalFocusHelper.initAutoFocus(), { once: true });
} else {
  ModalFocusHelper.initAutoFocus();
}

window.ModalFocusHelper = ModalFocusHelper;

// ═══════════════════════════════════════════════════════════════════════════
// ⏰ INTERVAL MANAGER - إدارة الـ setInterval لمنع التراكم
// ═══════════════════════════════════════════════════════════════════════════

const IntervalManager = {
  intervals: new Map(),

  // ✅ تسجيل interval جديد (يُلغي القديم إن وُجد)
  set(name, callback, delay) {
    // إلغاء الـ interval القديم بنفس الاسم
    if (this.intervals.has(name)) {
      clearInterval(this.intervals.get(name));
    }

    const id = setInterval(callback, delay);
    this.intervals.set(name, id);
    return id;
  },

  // ✅ إلغاء interval معين
  clear(name) {
    if (this.intervals.has(name)) {
      clearInterval(this.intervals.get(name));
      this.intervals.delete(name);
    }
  },

  // ✅ إلغاء كل الـ intervals
  clearAll() {
    this.intervals.forEach((id, name) => {
      clearInterval(id);
    });
    this.intervals.clear();
    Logger.log('[IntervalManager] All intervals cleared');
  },

  // ✅ عدد الـ intervals النشطة
  count() {
    return this.intervals.size;
  }
};

// تنظيف عند إغلاق الصفحة
window.addEventListener('beforeunload', () => IntervalManager.clearAll());

window.IntervalManager = IntervalManager;

// ═══════════════════════════════════════════════════════════════════════════
// 🕐 CLOCK UPDATER - ساعة موحدة لكل الصفحات
// ═══════════════════════════════════════════════════════════════════════════

// 🔢 لوكيل التواريخ/الأوقات الموحد: عربي بأرقام لاتينية (0-9 بدل ٠-٩) —
// الفلوس والأسعار كلها en-US أصلًا، فالأرقام الهندية في الساعة والتواريخ
// كانت بتخلط النظامين في نفس السطر. الهيلبرز دي للاستخدام في كل الصفحات.
const NUM_LOCALE = 'ar-EG-u-nu-latn';
function fmtDateAr(d, opts) { return new Date(d).toLocaleDateString(NUM_LOCALE, opts); }
function fmtTimeAr(d, opts) { return new Date(d).toLocaleTimeString(NUM_LOCALE, opts); }
window.NUM_LOCALE = NUM_LOCALE;
window.fmtDateAr = fmtDateAr;
window.fmtTimeAr = fmtTimeAr;

const ClockManager = {
  initialized: false,

  init() {
    if (this.initialized) return;
    this.initialized = true;

    // ✅ استخدام IntervalManager لضمان interval واحد فقط
    IntervalManager.set('global-clock', () => this.updateAll(), 1000);
    this.updateAll(); // تحديث فوري
  },

  updateAll() {
    const now = new Date();
    const timeStr = fmtTimeAr(now, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    const dateStr = fmtDateAr(now, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });

    // تحديث كل عناصر الوقت في الصفحة
    document.querySelectorAll('#clock, .clock, [data-clock]').forEach(el => {
      el.textContent = timeStr;
    });

    document.querySelectorAll('#date, .date, [data-date]').forEach(el => {
      el.textContent = dateStr;
    });

    document.querySelectorAll('#datetime, .datetime, [data-datetime]').forEach(el => {
      el.textContent = `${dateStr} - ${timeStr}`;
    });
  }
};

// تشغيل تلقائي
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => ClockManager.init(), { once: true });
} else {
  ClockManager.init();
}

window.ClockManager = ClockManager;

// ═══════════════════════════════════════════════════════════════
// ⌨️ مفتاح الاختصار الفعلي — مستقل عن لغة الكيبورد وعن الكابس لوك
//    المشكلة: e.key بيتغير مع تخطيط الكيبورد — زرار R على الكيبورد
//    العربي بيدي 'ق'، فكل اختصارات Ctrl+حرف كانت بتقع لما المستخدم
//    يبدّل للعربي. وكمان بيتغير مع الكابس لوك ('R' بدل 'r')، فالمقارنات
//    اللي مش عاملة toLowerCase كانت بتقع كمان.
//    e.code هو المفتاح **الفيزيائي** — مابيتأثرش بالاتنين.
//
//    الاستخدام: if (e.ctrlKey && shortcutKey(e) === 'r') { … }
// ═══════════════════════════════════════════════════════════════
window.shortcutKey = function(e) {
  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();   // KeyR → r
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);               // Digit1 → 1
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);              // Numpad1 → 1
  // مفاتيح مش حرفية (Escape / Enter / F5 / الأسهم) أو حدث من غير code
  const k = e.key || '';
  return k.length === 1 ? k.toLowerCase() : k;
};

Logger.log('[Shared] Sound & Toast system loaded');
Logger.log('[Shared] Input freeze fix v3 loaded - use fixInputs() if inputs freeze');
Logger.log('[Shared] IntervalManager & ClockManager loaded');

