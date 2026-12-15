// session-inject.js
// ═══════════════════════════════════════════════════════════════════
// 🔐 SESSION HEADER INJECTION + CLIENT MODE SUPPORT
// ═══════════════════════════════════════════════════════════════════
// هذا الملف يضيف x-session-id header تلقائياً لكل request
// ويدعم وضع العميل للاتصال بسيرفر بعيد
// يجب تحميله FIRST في كل صفحة HTML
// ═══════════════════════════════════════════════════════════════════

// Logger fallback if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };
var Logger = window.Logger;

(function() {
  // منع التكرار
  if (window._sessionPatched) {
    Logger.log('[SESSION] Already patched');
    return;
  }
  window._sessionPatched = true;

  Logger.log('[SESSION] 🔐 Patching fetch for HTTP Server...');

  // ═══════════════════════════════════════════════════════════════════
  // 🔗 DYNAMIC CLIENT MODE DETECTION (يتم قراءتها في كل request)
  // ═══════════════════════════════════════════════════════════════════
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

  window.fetch = function(url, options = {}) {
    let finalUrl = url;

    // قراءة الإعدادات بشكل ديناميكي في كل request
    const baseURL = getBaseURL();
    const isClientMode = isClientModeActive();

    // تحويل elos-db:// إلى HTTP URL
    if (typeof url === 'string' && url.includes('elos-db://')) {
      finalUrl = url.replace('elos-db://', baseURL + '/');
      // ✅ FIX: منع المتصفح من عمل cache لأي API request
      // بدون ده، الـ GET requests ممكن ترجع data قديمة بعد POST/PUT/DELETE
      options.cache = 'no-store';
    }
    // تحويل طلبات 127.0.0.1 للسيرفر البعيد في وضع العميل
    else if (isClientMode && typeof url === 'string' && url.includes('http://127.0.0.1:48572')) {
      finalUrl = url.replace('http://127.0.0.1:48572', baseURL);
    }

    // إضافة session header لطلبات الـ API
    if (typeof finalUrl === 'string' && (finalUrl.includes(baseURL) || finalUrl.includes('127.0.0.1:48572'))) {
      const sessionId = localStorage.getItem('sessionId');

      if (sessionId) {
        // CRITICAL: إنشاء headers بشكل صحيح
        if (!options.headers) {
          options.headers = {};
        }

        if (options.headers instanceof Headers) {
          options.headers.set('x-session-id', sessionId);
        } else if (typeof options.headers === 'object') {
          // Plain object
          options.headers['x-session-id'] = sessionId;
        }

        Logger.log('[SESSION] ✅ Request:', {
          url: finalUrl.substring(0, 70),
          method: options.method || 'GET',
          sessionId: sessionId.substring(0, 16) + '...',
          isRemote: isClientMode
        });
      } else {
        Logger.error('[SESSION] ❌ No sessionId in localStorage!');
        Logger.warn('[SESSION] ⚠️ Request will fail:', finalUrl);
      }
    }

    const pending = originalFetch.call(this, finalUrl, options);
    // 🛡️ تحذير الرصيد السالب للخزنة (إعداد «مسموح مع تحذير») — السيرفر بيحطه
    //    في header الرد، والملف ده محمّل في كل الصفحات فمكانه الطبيعي هنا.
    if (pending && typeof pending.then === 'function') {
      pending.then(function (res) { try { showSafeNegativeWarning(res); } catch (e) {} }, function () {});
    }
    return pending;
  };

  let _lastSafeWarn = '', _lastSafeWarnAt = 0;
  function showSafeNegativeWarning(res) {
    if (!res || !res.headers || typeof res.headers.get !== 'function') return;
    const raw = res.headers.get('x-elos-safe-warning');
    if (!raw) return;
    let msg = raw;
    try { msg = decodeURIComponent(raw); } catch (e) {}
    const now = Date.now();
    if (msg === _lastSafeWarn && now - _lastSafeWarnAt < 1500) return;   // نفس الطلب مكرر
    _lastSafeWarn = msg; _lastSafeWarnAt = now;
    if (typeof window.showToast === 'function') { window.showToast(msg, 'warning', 8000); return; }
    // صفحة من غير showToast — شريط بسيط فوق
    try {
      const bar = document.createElement('div');
      bar.textContent = msg;
      bar.setAttribute('dir', 'rtl');
      bar.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:99999;' +
        'background:#f59e0b;color:#111;padding:10px 16px;border-radius:10px;font-size:14px;box-shadow:0 4px 16px rgba(0,0,0,.25)';
      document.body.appendChild(bar);
      setTimeout(function () { bar.remove(); }, 8000);
    } catch (e) { console.warn(msg); }
  }

  // Log initial state
  const currentSessionId = localStorage.getItem('sessionId');
  const initialMode = isClientModeActive();
  Logger.log('[SESSION] ✅ HTTP client ready');
  Logger.log('[SESSION] Initial Mode:', initialMode ? 'CLIENT (Remote)' : 'LOCAL');
  Logger.log('[SESSION] Initial Target:', getBaseURL());
  Logger.log('[SESSION] SessionId present:', !!currentSessionId);
  if (currentSessionId) {
    Logger.log('[SESSION] SessionId value:', currentSessionId.substring(0, 16) + '...');
  }
})();
