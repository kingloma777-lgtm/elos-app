/**
 * ELOS Page Loader - Enhanced Version
 * تحميل الصفحات ديناميكياً مع animations موحدة
 * يدعم كلاً من HTML fragments و iframe للصفحات الكاملة
 */

// Logger fallback if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };

class PageLoader {
  constructor() {
    this.cache = new Map();         // كاش HTML
    this.loadedScripts = new Set(); // الـ scripts المحملة
    this.loadedStyles = new Set();  // الـ styles المحملة
    this.container = null;
    this.currentCleanup = null;     // دالة تنظيف الصفحة الحالية
    this.currentIframe = null;      // الـ iframe الحالي (للصفحات الكبيرة)
    this.loadingOverlay = null;     // Loading overlay element
    this.isLoading = false;
    this.iframeCache = new Map();   // كاش iframe للصفحات المهمة (keepAlive) — ترتيب الإدخال = LRU
    this.currentRoute = null;       // الـ route الحالي
    // ⚡ سقف أقصى لعدد الـ iframes المحفوظة في الذاكرة. أي زيادة → يتشال الأقدم
    // (least-recently-used). حماية للأجهزة الضعيفة من تراكم الصفحات التقيلة.
    this.MAX_KEEPALIVE = 2;
    // 🗂️ صفحات التابات المفتوحة: لما المستخدم فاتح أكتر من تاب، صفحة كل تاب
    //    (iframe) بتفضل عايشة مخفية بدل ما تتمسح — يرجع يلاقي المودال/الفاتورة زي
    //    ما سابها (طلب عملاء: فاتورة مشتريات في النص ← بيعة في نقطة البيع ← رجوع).
    //    بتتمسح لما مايبقاش فيه تاب عليها. سقف 4 (LRU) غير keepAlive عشان
    //    الأجهزة الضعيفة (صفحة الصيانة لوحدها وصلت 3GB لما كانت keepAlive).
    this.tabIframes = new Map();
    this.MAX_TAB_PAGES = 4;
  }

  // مسارات التابات المفتوحة — null لو تاب واحد (التنقل العادي زي الأول بالظبط)
  _tabPaths() {
    const tm = window.tabsManager;
    if (!tm || !Array.isArray(tm.tabs) || tm.tabs.length < 2) return null;
    return new Set(tm.tabs.map(t => t.path));
  }

  isTabKept(routePath) {
    const s = this._tabPaths();
    return !!(s && routePath && s.has(routePath));
  }

  // صفحة التاب النشط (اللي رايحين له) — بتفضل حتى لو فضل تاب واحد: قفل تاب
  // بيرجّعك للتاب اللي جنبه، ولازم صفحته ترجع بحالتها مش تتمسح وهي في الطريق
  _activeTabPath() {
    const tm = window.tabsManager;
    const t = tm && Array.isArray(tm.tabs) ? tm.tabs.find(x => x.id === tm.activeTabId) : null;
    return t ? t.path : null;
  }

  _destroyTabIframe(routePath) {
    const ifr = this.tabIframes.get(routePath);
    if (ifr && ifr !== this.currentIframe) {
      try { ifr.src = 'about:blank'; } catch (e) {}
      try { ifr.remove(); } catch (e) {}
      Logger.log('[PageLoader] 🗑️ Released tab page:', routePath);
    }
    this.tabIframes.delete(routePath);
  }

  /** بيتنادى من TabsManager بعد أي تغيير في التابات: صفحة مالهاش تاب تتمسح */
  syncTabPages() {
    const s = this._tabPaths();
    const active = this._activeTabPath();
    for (const key of Array.from(this.tabIframes.keys())) {
      if (this.currentIframe && this.tabIframes.get(key) === this.currentIframe) continue;
      if (key === active) continue;
      if (!s || !s.has(key)) this._destroyTabIframe(key);
    }
  }

  // فوق السقف → الأقدم استخداماً يتقفل (بتنبيه — ممكن يكون فيه شغل مفتوح)
  _evictTabPages() {
    while (this.tabIframes.size > this.MAX_TAB_PAGES) {
      let victim = null;
      for (const [key, ifr] of this.tabIframes) {
        if (ifr !== this.currentIframe) { victim = key; break; }
      }
      if (victim === null) break;
      this._destroyTabIframe(victim);
      const title = (window.router && window.router.getRoute && window.router.getRoute(victim) || {}).title || victim;
      if (typeof window.showToast === 'function') {
        window.showToast(`صفحة «${title}» اتقفلت في الخلفية — أقصى ${this.MAX_TAB_PAGES} صفحات مفتوحة مع بعض`, 'warning', 4000);
      }
    }
  }

  /**
   * طرد الـ iframes الزائدة عن الحد (LRU) — يشيل الأقدم استخداماً من الـ DOM والكاش.
   * مبيشيلش الصفحة المعروضة حالياً إطلاقاً.
   */
  evictExcessIframes() {
    // Map بيحافظ على ترتيب الإدخال؛ الأقدم في الأول.
    while (this.iframeCache.size > this.MAX_KEEPALIVE) {
      let victim = null;
      for (const key of this.iframeCache.keys()) {
        if (key !== this.currentRoute) { victim = key; break; }
      }
      if (victim === null) break; // مفيش غير الصفحة الحالية
      this._destroyCachedIframe(victim);
    }
  }

  /**
   * تحرير كل الـ iframes المحفوظة ما عدا صفحة معيّنة (والصفحة الحالية) — للطوارئ
   * (ضغط الذاكرة). بيشيلها فعلياً من الـ DOM عشان الذاكرة تترجع.
   */
  evictAllExcept(keepPath) {
    for (const key of Array.from(this.iframeCache.keys())) {
      if (key === keepPath || key === this.currentRoute) continue;
      this._destroyCachedIframe(key);
    }
  }

  _destroyCachedIframe(routePath) {
    const ifr = this.iframeCache.get(routePath);
    if (ifr) {
      try { ifr.src = 'about:blank'; } catch (e) {}
      try { ifr.remove(); } catch (e) {}
      Logger.log('[PageLoader] 🗑️ Evicted keepAlive iframe:', routePath);
    }
    this.iframeCache.delete(routePath);
  }

  /**
   * تهيئة الـ loader
   */
  init() {
    this.container = document.getElementById('page-container');
    this.createLoadingOverlay();

    // ✅ FIX: Forward keyboard events من parent للـ active iframe
    // عشان اختصارات لوحة المفاتيح (F1-F9, Ctrl+Enter, etc.) تشتغل حتى لو الـ focus على parent
    document.addEventListener('keydown', (e) => {
      if (!this.currentIframe) return;
      try {
        const iframeWin = this.currentIframe.contentWindow;
        if (!iframeWin || document.activeElement === this.currentIframe) return;
        // Forward الـ event للـ iframe (إلا لو هو SPA shortcut)
        const isSpaShortcut = (e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K' || e.key === 'Tab' || e.key === 'w' || e.key === 'W' ||
          (e.key >= '1' && e.key <= '9') || (e.shiftKey && (e.key === 'n' || e.key === 'N' || e.key === 'Tab')));
        if (isSpaShortcut) return; // SPA shortcuts تفضل في parent
        // Forward للـ iframe
        const fwdEvent = new KeyboardEvent('keydown', {
          key: e.key, code: e.code, keyCode: e.keyCode, which: e.which,
          ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
          bubbles: true, cancelable: true
        });
        const dispatched = iframeWin.document.dispatchEvent(fwdEvent);
        if (!dispatched) e.preventDefault();
      } catch(err) {}
    });
    Logger.log('[PageLoader] Initialized with enhanced features');
  }

  /**
   * إنشاء Loading Overlay موحد
   */
  createLoadingOverlay() {
    // التحقق إذا كان موجوداً بالفعل
    if (document.getElementById('spa-loading-overlay')) {
      this.loadingOverlay = document.getElementById('spa-loading-overlay');
      return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'spa-loading-overlay';
    overlay.innerHTML = `
      <div class="spa-loader-content">
        <div class="spa-loader-spinner">
          <div class="spinner-ring"></div>
          <div class="spinner-ring"></div>
          <div class="spinner-ring"></div>
        </div>
        <div class="spa-loader-text">جاري التحميل...</div>
        <div class="spa-loader-progress">
          <div class="progress-fill"></div>
        </div>
      </div>
    `;

    // إضافة الـ styles
    const style = document.createElement('style');
    style.id = 'spa-loading-styles';
    style.textContent = `
      #spa-loading-overlay {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(10, 14, 20, 0.85);
        backdrop-filter: blur(8px);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 99999;
        opacity: 0;
        visibility: hidden;
        transition: opacity 0.2s ease, visibility 0.2s ease;
      }

      #spa-loading-overlay.visible {
        opacity: 1;
        visibility: visible;
      }

      .spa-loader-content {
        text-align: center;
        transform: scale(0.9);
        transition: transform 0.3s ease;
      }

      #spa-loading-overlay.visible .spa-loader-content {
        transform: scale(1);
      }

      .spa-loader-spinner {
        position: relative;
        width: 60px;
        height: 60px;
        margin: 0 auto 20px;
      }

      .spinner-ring {
        position: absolute;
        width: 100%;
        height: 100%;
        border: 3px solid transparent;
        border-radius: 50%;
        animation: spin 1.2s cubic-bezier(0.5, 0, 0.5, 1) infinite;
      }

      .spinner-ring:nth-child(1) {
        border-top-color: #3b82f6;
        animation-delay: -0.45s;
      }

      .spinner-ring:nth-child(2) {
        border-top-color: #a855f7;
        animation-delay: -0.3s;
        width: 80%;
        height: 80%;
        top: 10%;
        left: 10%;
      }

      .spinner-ring:nth-child(3) {
        border-top-color: #06b6d4;
        animation-delay: -0.15s;
        width: 60%;
        height: 60%;
        top: 20%;
        left: 20%;
      }

      @keyframes spin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }

      .spa-loader-text {
        font-size: 14px;
        color: #e6e8ee;
        margin-bottom: 16px;
        font-weight: 600;
      }

      .spa-loader-progress {
        width: 200px;
        height: 4px;
        background: rgba(255, 255, 255, 0.1);
        border-radius: 4px;
        overflow: hidden;
        margin: 0 auto;
      }

      .progress-fill {
        height: 100%;
        width: 0%;
        background: linear-gradient(90deg, #3b82f6, #a855f7, #06b6d4);
        background-size: 200% 100%;
        animation: progressGradient 1.5s ease infinite, progressWidth 0.8s ease forwards;
        border-radius: 4px;
      }

      @keyframes progressGradient {
        0% { background-position: 0% 50%; }
        50% { background-position: 100% 50%; }
        100% { background-position: 0% 50%; }
      }

      @keyframes progressWidth {
        0% { width: 0%; }
        50% { width: 70%; }
        100% { width: 90%; }
      }

      /* Page transition animations */
      #page-container {
        transition: opacity 0.2s ease, transform 0.2s ease;
      }

      #page-container.page-exit {
        opacity: 0;
        transform: translateY(-10px);
      }

      #page-container.page-enter {
        animation: pageSlideIn 0.3s ease forwards;
      }

      @keyframes pageSlideIn {
        from {
          opacity: 0;
          transform: translateY(15px);
        }
        to {
          opacity: 1;
          transform: translateY(0);
        }
      }

      /* iframe - عرض فوري بدون fade */
      #page-iframe {
        opacity: 1;
      }
    `;

    if (!document.getElementById('spa-loading-styles')) {
      document.head.appendChild(style);
    }
    document.body.appendChild(overlay);
    this.loadingOverlay = overlay;
  }

  /**
   * تحميل صفحة
   */
  async load(route, params = {}) {
    if (!this.container) this.init();
    if (this.isLoading) return; // منع التحميل المتكرر

    this.isLoading = true;
    Logger.log('[PageLoader] Loading:', route.path);
    const startTime = performance.now();

    // تنظيف الصفحة السابقة
    await this.cleanup();

    // تطبيق animation الخروج (سريع)
    await this.transitionOut();

    // عرض progress bar فقط (التطبيق محلي لا يحتاج skeleton/spinner)
    this.showLoading(route.title);

    try {

      // 3. تحقق إذا كانت صفحة iframe (صفحة كاملة قديمة)
      if (route.iframe) {
        this.container.classList.remove('fragment-mode');
        await this.loadIframe(route, params);
      } else {
        // تحميل HTML fragment
        const html = await this.loadHTML(route.pageFile);

        // مسح المحتوى القديم مع الحفاظ على cached iframes
        this.clearNonIframeContent();
        this.hideAllCachedIframes();

        // تفعيل وضع الـ fragment (يسمح بالـ scroll)
        this.container.classList.add('fragment-mode');

        // إضافة محتوى الـ fragment
        const wrapper = document.createElement('div');
        wrapper.innerHTML = html;
        while (wrapper.firstChild) {
          this.container.appendChild(wrapper.firstChild);
        }

        // تحميل CSS إذا موجود
        if (route.cssFile) {
          await this.loadCSS(route.cssFile);
        }

        // تنفيذ الـ scripts الموجودة في الصفحة
        await this.executeInlineScripts();

        // استدعاء دالة التهيئة
        await this.initPage(route.path, params);
      }

      // 4. تطبيق animation الدخول
      await this.transitionIn();

      const loadTime = Math.round(performance.now() - startTime);
      Logger.log(`[PageLoader] Loaded ${route.path} in ${loadTime}ms`);

    } catch (error) {
      Logger.error('[PageLoader] Error:', error);
      this.showError(error);
      throw error;
    } finally {
      // إخفاء loading
      this.hideLoading();
      this.isLoading = false;
    }
  }

  /**
   * إظهار Loading overlay
   * ملاحظة: تم تعطيل الـ overlay والـ progress bar - التطبيق محلي وسريع
   */
  showLoading(title = 'جاري التحميل...') {
    // لا نظهر أي loading - التطبيق محلي وسريع جداً
    // الـ progress bar معطل لتجربة أسرع
  }

  /**
   * إخفاء Loading overlay
   */
  hideLoading() {
    // إخفاء progress bar فقط
    const progressBar = document.getElementById('progressBar');
    if (progressBar) progressBar.classList.remove('active');
  }

  /**
   * تحميل صفحة في iframe (للصفحات الكبيرة القديمة)
   * V3: يدعم keepAlive (تخزين iframe مخفي بدل إعادة تحميله)
   */
  async loadIframe(route, params = {}) {
    const routePath = route.path;

    // ═══════════════════════════════════════════════════════════════
    // keepAlive: لو الـ iframe محفوظ في الكاش، أعرضه فوراً
    // ═══════════════════════════════════════════════════════════════
    if (route.keepAlive && this.iframeCache.has(routePath)) {
      const cached = this.iframeCache.get(routePath);
      Logger.log('[PageLoader] ⚡ Restoring cached iframe:', routePath);

      // ⚡ LRU touch: نقل المفتاح لآخر الـ Map عشان يبقى الأحدث استخداماً (مايتطردش)
      this.iframeCache.delete(routePath);
      this.iframeCache.set(routePath, cached);

      // مسح محتوى fragment + إخفاء iframes أخرى
      this.clearNonIframeContent();
      this.hideAllCachedIframes();

      // وضع iframe (مش fragment)
      this.container.classList.remove('fragment-mode');

      // نقل الـ iframe من preload container للـ page-container لو لسه هناك
      if (cached.parentElement && cached.parentElement.id === 'iframe-preload-container') {
        this.container.appendChild(cached);
      }

      // إظهار المحفوظ
      cached.style.display = 'block';
      cached.id = 'page-iframe';
      this.currentIframe = cached;
      this.currentRoute = routePath;
      // ✅ FIX: Focus iframe عشان الاختصارات تشتغل
      try { cached.contentWindow.focus(); } catch(e) {}
      // ✅ FIX (#10): إعلام الصفحة المحفوظة إنها رجعت للظهور عشان تنضّف أي حالة مؤقتة عالقة
      try { cached.contentWindow.postMessage({ type: 'elos:page-reshow', route: routePath }, '*'); } catch(e) {}
      return;
    }

    // 🗂️ صفحة تاب مفتوح كانت مخفية → نرجّعها زي ما هي (نفس استرجاع keepAlive)
    if (!route.keepAlive && this.tabIframes.has(routePath)) {
      const kept = this.tabIframes.get(routePath);
      if ((this.isTabKept(routePath) || this._activeTabPath() === routePath) && kept.isConnected) {
        this.tabIframes.delete(routePath);
        this.tabIframes.set(routePath, kept); // LRU touch
        this.clearNonIframeContent();
        this.hideAllCachedIframes();
        this.container.classList.remove('fragment-mode');
        kept.style.display = 'block';
        kept.id = 'page-iframe';
        this.currentIframe = kept;
        this.currentRoute = routePath;
        try { kept.contentWindow.focus(); } catch (e) {}
        try { kept.contentWindow.postMessage({ type: 'elos:page-reshow', route: routePath }, '*'); } catch (e) {}
        Logger.log('[PageLoader] 🗂️ Restored tab page:', routePath);
        return;
      }
      this._destroyTabIframe(routePath);
    }

    // ═══════════════════════════════════════════════════════════════
    // إنشاء iframe جديد
    // ═══════════════════════════════════════════════════════════════
    const iframe = document.createElement('iframe');
    const separator = route.iframe.includes('?') ? '&' : '?';
    const currentTheme = localStorage.getItem('elos-theme') || localStorage.getItem('elos_theme') || 'dark';

    let iframeSrc = route.iframe + separator + 'spa=1&theme=' + currentTheme;

    if (params && Object.keys(params).length > 0) {
      const paramsString = Object.entries(params)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join('&');
      iframeSrc += '&' + paramsString;
    }

    iframe.src = iframeSrc;
    Logger.log('[PageLoader] Loading iframe:', iframeSrc, route.keepAlive ? '(keepAlive)' : '');
    iframe.style.cssText = `
      width: 100%;
      height: 100%;
      border: none;
      background: var(--bg-primary);
      border-radius: 8px;
      opacity: 1;
    `;
    iframe.id = 'page-iframe';
    iframe.dataset.route = routePath;

    const loadPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('انتهت مهلة تحميل الصفحة'));
      }, 30000);

      iframe.onload = () => {
        clearTimeout(timeout);
        try {
          const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
          const header = iframeDoc.querySelector('.hdr, .header, header, .top-bar');
          if (header) header.style.display = 'none';
          const body = iframeDoc.body;
          if (body) body.style.paddingTop = '0';
        } catch (e) {}
        iframe.classList.add('loaded');

        // ✅ FIX: Auto-focus iframe عشان اختصارات لوحة المفاتيح تشتغل
        try { iframe.contentWindow.focus(); } catch(e) {}

        // ✅ FIX: لما الماوس يدخل الـ iframe، الـ focus يروح له تلقائي
        try {
          iframe.addEventListener('mouseenter', () => {
            try { iframe.contentWindow.focus(); } catch(e) {}
          });
        } catch(e) {}

        resolve();
      };

      iframe.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('فشل تحميل الصفحة'));
      };
    });

    // مسح محتوى الـ fragment + إخفاء الـ iframes المحفوظة
    this.clearNonIframeContent();
    this.hideAllCachedIframes();

    this.container.appendChild(iframe);
    this.currentIframe = iframe;
    this.currentRoute = routePath;

    await loadPromise;

    // حفظ في الكاش لو keepAlive
    if (route.keepAlive) {
      iframe.setAttribute('data-keep-alive', 'true');
      this.iframeCache.set(routePath, iframe);
      Logger.log('[PageLoader] 💾 Cached iframe:', routePath);
      this.evictExcessIframes(); // ⚡ احترام السقف الأقصى
    }
  }

  /**
   * مسح كل المحتوى غير الـ iframe المحفوظ (fragments, text, etc.)
   */
  clearNonIframeContent() {
    if (!this.container) return;
    const children = Array.from(this.container.children);
    for (const child of children) {
      if (child.tagName === 'IFRAME' && (child.hasAttribute('data-keep-alive') || child.hasAttribute('data-tab-kept'))) {
        continue; // احتفظ بالـ iframes المحفوظة (keepAlive + صفحات التابات)
      }
      child.remove();
    }
  }

  /**
   * إخفاء كل الـ iframes المحفوظة
   */
  hideAllCachedIframes() {
    for (const [route, iframe] of this.iframeCache) {
      iframe.style.display = 'none';
      if (iframe.id === 'page-iframe') iframe.id = 'page-iframe-bg';
      this.notifyPageHidden(iframe, route);
    }
    for (const [route, iframe] of this.tabIframes) {
      if (iframe.style.display === 'none') continue;
      iframe.style.display = 'none';
      if (iframe.id === 'page-iframe') iframe.id = 'page-iframe-bg';
      this.notifyPageHidden(iframe, route);
    }
  }

  /**
   * إعلام صفحة keepAlive إنها اتخفت — document.hidden مبيرصدش إخفاء iframe جوه
   * نافذة ظاهرة، فالصفحات بتعتمد على الرسالة دي عشان توقف الـ polling الدوري
   */
  notifyPageHidden(iframe, route) {
    try { iframe.contentWindow.postMessage({ type: 'elos:page-hide', route }, '*'); } catch (e) {}
  }

  /**
   * الحصول على container مخفي للـ preloading (خارج page-container)
   */
  getPreloadContainer() {
    let preloadDiv = document.getElementById('iframe-preload-container');
    if (!preloadDiv) {
      preloadDiv = document.createElement('div');
      preloadDiv.id = 'iframe-preload-container';
      preloadDiv.style.cssText = 'position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden;pointer-events:none;';
      document.body.appendChild(preloadDiv);
    }
    return preloadDiv;
  }

  /**
   * تحميل مسبق لصفحة iframe في الخلفية (hidden تماماً خارج الصفحة)
   */
  async preloadIframe(route) {
    if (!route.iframe || !route.keepAlive) return;
    if (this.iframeCache.has(route.path)) return;

    Logger.log('[PageLoader] 🔄 Preloading iframe:', route.path);
    const iframe = document.createElement('iframe');
    const currentTheme = localStorage.getItem('elos-theme') || localStorage.getItem('elos_theme') || 'dark';
    const separator = route.iframe.includes('?') ? '&' : '?';
    iframe.src = route.iframe + separator + 'spa=1&theme=' + currentTheme;
    iframe.style.cssText = 'width:100%;height:100%;border:none;';
    iframe.dataset.route = route.path;
    iframe.setAttribute('data-keep-alive', 'true');

    const loaded = new Promise(resolve => {
      iframe.onload = () => {
        try {
          const doc = iframe.contentDocument || iframe.contentWindow.document;
          const header = doc.querySelector('.hdr, .header, header, .top-bar');
          if (header) header.style.display = 'none';
          if (doc.body) doc.body.style.paddingTop = '0';
        } catch (_) {}
        iframe.classList.add('loaded');
        resolve();
      };
      iframe.onerror = resolve;
      setTimeout(resolve, 15000);
    });

    // تحميل في container مخفي خارج الصفحة تماماً
    this.getPreloadContainer().appendChild(iframe);
    await loaded;
    this.iframeCache.set(route.path, iframe);
    this.evictExcessIframes(); // ⚡ احترام السقف الأقصى
    // الصفحة اتحمّلت مخفية — بلّغها عشان مؤقتاتها الدورية تفضل واقفة لحد أول عرض
    this.notifyPageHidden(iframe, route.path);
    Logger.log('[PageLoader] ✅ Preloaded iframe:', route.path);
  }

  /**
   * تحميل HTML من ملف
   */
  async loadHTML(file) {
    // تحقق من الكاش
    if (this.cache.has(file)) {
      Logger.log('[PageLoader] Using cached:', file);
      return this.cache.get(file);
    }

    const response = await fetch(`./pages/${file}`);
    if (!response.ok) {
      throw new Error(`فشل تحميل الصفحة: ${file}`);
    }

    const html = await response.text();

    // حفظ في الكاش
    this.cache.set(file, html);

    return html;
  }

  /**
   * تحميل مسبق لـ HTML
   */
  async preload(file) {
    if (!file) return;
    if (this.cache.has(file)) return;

    try {
      await this.loadHTML(file);
      Logger.log('[PageLoader] Preloaded:', file);
    } catch (e) {
      // تجاهل أخطاء التحميل المسبق
      Logger.warn('[PageLoader] Preload failed:', file);
    }
  }

  /**
   * تحميل مسبق لعدة صفحات
   */
  async preloadMultiple(files) {
    const promises = files.map(file => this.preload(file));
    await Promise.allSettled(promises);
    Logger.log('[PageLoader] Preloaded', files.length, 'pages');
  }

  /**
   * تحميل CSS
   */
  async loadCSS(file) {
    if (this.loadedStyles.has(file)) return;

    return new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `./styles/${file}`;
      link.onload = () => {
        this.loadedStyles.add(file);
        resolve();
      };
      link.onerror = reject;
      document.head.appendChild(link);
    });
  }

  /**
   * تنفيذ الـ inline scripts في الصفحة
   */
  async executeInlineScripts() {
    const scripts = this.container.querySelectorAll('script');

    for (const oldScript of scripts) {
      const newScript = document.createElement('script');

      // نسخ الـ attributes
      Array.from(oldScript.attributes).forEach(attr => {
        newScript.setAttribute(attr.name, attr.value);
      });

      // نسخ المحتوى
      newScript.textContent = oldScript.textContent;

      // استبدال الـ script
      oldScript.parentNode.replaceChild(newScript, oldScript);

      // انتظار التحميل إذا كان external
      if (newScript.src) {
        await new Promise((resolve, reject) => {
          newScript.onload = resolve;
          newScript.onerror = reject;
        });
      }
    }
  }

  /**
   * استدعاء دالة تهيئة الصفحة
   */
  async initPage(pageName, params) {
    // البحث عن دالة initPage في الـ window
    const initFn = window[`init_${pageName}`] || window.initPage;

    if (typeof initFn === 'function') {
      Logger.log('[PageLoader] Calling init function for:', pageName);
      try {
        const result = initFn(params);
        if (result instanceof Promise) {
          await result;
        }
      } catch (e) {
        Logger.error('[PageLoader] Init function error:', e);
      }

      // تنظيف
      if (window.initPage) delete window.initPage;
    }

    // حفظ دالة التنظيف إذا موجودة
    this.currentCleanup = window[`cleanup_${pageName}`] || window.cleanupPage || null;
    if (window.cleanupPage) delete window.cleanupPage;
  }

  /**
   * تنظيف الصفحة السابقة
   */
  async cleanup() {
    // تنظيف iframe: إخفاء لو keepAlive، مسح لو عادي
    if (this.currentIframe) {
      // ⚠️ الـshell بيدوّر على الصفحة المعروضة بـgetElementById('page-iframe')
      //    — المخفية لازم تسيب الـid وإلا ممكن يلقط واحدة مخفية قبلها في الـDOM
      const ifrRoute = this.currentIframe.dataset.route || this.currentRoute;
      if (this.currentIframe.hasAttribute('data-keep-alive')) {
        Logger.log('[PageLoader] Hiding keepAlive iframe:', this.currentRoute);
        this.currentIframe.style.display = 'none';
        this.currentIframe.id = 'page-iframe-bg';
        this.notifyPageHidden(this.currentIframe, this.currentRoute);
      } else if (this.isTabKept(ifrRoute)) {
        // 🗂️ عليها تاب مفتوح → تتخبى بحالتها بدل ما تتمسح
        Logger.log('[PageLoader] 🗂️ Keeping tab page:', ifrRoute);
        this.currentIframe.style.display = 'none';
        this.currentIframe.id = 'page-iframe-bg';
        this.currentIframe.setAttribute('data-tab-kept', 'true');
        this.tabIframes.delete(ifrRoute);
        this.tabIframes.set(ifrRoute, this.currentIframe);
        this.notifyPageHidden(this.currentIframe, ifrRoute);
        const kept = this.currentIframe;
        this.currentIframe = null;
        this._evictTabPages();
        if (!kept.isConnected) this.tabIframes.delete(ifrRoute);
      } else {
        Logger.log('[PageLoader] Removing iframe');
        this.tabIframes.delete(ifrRoute);
        this.currentIframe.remove();
      }
      this.currentIframe = null;
    }

    if (typeof this.currentCleanup === 'function') {
      Logger.log('[PageLoader] Running cleanup');
      try {
        await this.currentCleanup();
      } catch (e) {
        Logger.error('[PageLoader] Cleanup error:', e);
      }
      this.currentCleanup = null;
    }
  }

  /**
   * Animation خروج (سريع للتنقل المحلي)
   */
  async transitionOut() {
    this.container.classList.add('page-exit');
    await this.wait(50);
    this.container.classList.remove('page-exit');
  }

  /**
   * Animation دخول (سريع للتنقل المحلي)
   */
  async transitionIn() {
    this.container.classList.add('page-enter');
    await this.wait(100);
    this.container.classList.remove('page-enter');
  }

  /**
   * عرض خطأ
   */
  showError(error) {
    this.container.innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:60vh;text-align:center;">
        <div style="font-size:80px;margin-bottom:20px;">⚠️</div>
        <h2 style="font-size:24px;color:var(--text-primary);margin-bottom:10px;">حدث خطأ</h2>
        <p style="color:var(--text-secondary);margin-bottom:10px;">${error.message}</p>
        <p style="color:var(--text-muted);font-size:12px;margin-bottom:20px;">يمكنك المحاولة مرة أخرى أو العودة للرئيسية</p>
        <div style="display:flex;gap:12px;">
          <button onclick="location.reload()" style="padding:12px 24px;background:var(--bg-tertiary);color:var(--text-primary);border:1px solid var(--border);border-radius:8px;cursor:pointer;font-size:14px;">
            إعادة تحميل
          </button>
          <button onclick="router.navigate('home')" style="padding:12px 24px;background:var(--accent);color:white;border:none;border-radius:8px;cursor:pointer;font-size:14px;">
            العودة للرئيسية
          </button>
        </div>
      </div>
    `;
  }

  /**
   * انتظار
   */
  wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * مسح الكاش
   */
  clearCache() {
    this.cache.clear();
    Logger.log('[PageLoader] Cache cleared');
  }

  /**
   * الحصول على حجم الكاش
   */
  getCacheSize() {
    return this.cache.size;
  }

  /**
   * الحصول على الصفحات المحفوظة في الكاش
   */
  getCachedPages() {
    return Array.from(this.cache.keys());
  }
}

// إنشاء instance عام
window.pageLoader = new PageLoader();

// ═══════════════════════════════════════════════════════════════════════════
// 🧹 MEMORY RELIEF — بيتنادى من الـ main process (memory watchdog) لما رام الـ
// renderer تعدّي الحد على الأجهزة الضعيفة. بيحرّر كل الصفحات المحفوظة ما عدا
// المعروضة حالياً + يمسح كاش الـ HTML + يلمّح للـ GC. آمن — مبيلمسش الصفحة الحالية
// (مفيش قطع للكاشير في نص بيعة).
// ═══════════════════════════════════════════════════════════════════════════
// protectPos: جاي من الـ main process لما يكون فيه أصناف في سلة الكاشير (_cartCount>0) —
// ساعتها منطردش iframe الـ POS حتى لو في الخلفية، عشان السلة النشطة في الذاكرة بس.
window.__elosMemoryRelief = function (protectPos) {
  try {
    const pl = window.pageLoader;
    if (pl) {
      const before = pl.iframeCache.size;
      for (const key of Array.from(pl.iframeCache.keys())) {
        if (key === pl.currentRoute) continue;
        if (protectPos && key === 'pos') continue;
        pl._destroyCachedIframe(key);
      }
      // 🗂️ صفحات التابات المخفية كمان (المعروضة بتفضل)
      for (const key of Array.from(pl.tabIframes.keys())) pl._destroyTabIframe(key);
      pl.clearCache();
      Logger.warn('[MemoryRelief] 🧹 freed background pages (' + before + ' → ' + pl.iframeCache.size + ' cached)' + (protectPos ? ' [pos protected]' : ''));
    }
  } catch (e) {}
  // لمسة GC لو متاحة (--expose-gc) عشان الذاكرة ترجع فوراً بدل ما نستنى
  try { if (window.gc) window.gc(); } catch (e) {}
  return true;
};

