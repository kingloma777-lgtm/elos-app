/**
 * ELOS SPA Application
 * ملف التهيئة الرئيسي
 */

// Logger fallback if utils.js not loaded yet
if (!window.Logger) window.Logger = { log: () => {}, warn: () => {}, error: console.error, debug: () => {}, info: () => {} };

(function() {
  'use strict';

  // ═══════════════════════════════════════
  // تسجيل الـ Routes
  // الصفحات الكبيرة تستخدم iframe للحفاظ على الأداء
  // ═══════════════════════════════════════
  router.registerAll({
    'home': {
      title: 'الرئيسية',
      icon: '🏠',
      pageFile: 'home.html',
      preload: true
    },
    'pos': {
      title: 'نقطة البيع',
      icon: '🛒',
      iframe: './pos.html',
      keepAlive: true,  // V3: حفظ الـ iframe في الذاكرة لتحميل فوري
      preload: false,
      permissions: ['sales']
    },
    'inventory': {
      title: 'مخزون الأجهزة',
      icon: '📱',
      iframe: './inventory.html',  // صفحة كبيرة - iframe
      permissions: ['inventory']
    },
    'accessories': {
      title: 'الإكسسوارات',
      icon: '🎧',
      iframe: './warehouse-accessories.html?warehouse_id=2',  // مخزن الأكسسوارات (ID=2) - Clean Rebuild v2.1
      permissions: ['accessories']
    },
    'storage-accessories': {
      title: 'مخزن الإكسسوارات التخزيني',
      icon: '🎧',
      iframe: './warehouse-accessories.html',  // بدون warehouse_id - يتم تمريره كـ param
      permissions: ['accessories']
    },
    'storage-assets': {
      title: 'مخزن الأصول الثابتة',
      icon: '🏛️',
      iframe: './warehouse-assets.html',  // بدون warehouse_id - يتم تمريره كـ param
      permissions: ['accessories']
    },
    'warehouses': {
      title: 'المخازن',
      icon: '🏭',
      iframe: './warehouses.html',  // صفحة كبيرة - iframe
      permissions: ['warehouses']
    },
    'repair-parts': {
      title: 'مخزن قطع الغيار',
      icon: '🔧',
      iframe: './repair-parts.html',  // صفحة كبيرة - iframe
      permissions: ['inventory']
    },
    'damaged-items': {
      title: 'تقرير الهالك',
      icon: '🗑️',
      iframe: './damaged-items.html',
      permissions: ['inventory']
    },
    'sales': {
      title: 'المبيعات',
      icon: '📈',
      iframe: './sales.html',  // صفحة كبيرة - iframe
      permissions: ['sales']
    },
    'purchases': {
      title: 'المشتريات',
      icon: '📥',
      iframe: './purchases.html',  // صفحة كبيرة - iframe
      permissions: ['purchases']
    },
    'clients': {
      title: 'العملاء',
      icon: '👥',
      iframe: './clients.html',  // صفحة كبيرة - iframe
      // متاحة للكاشير - بدون صلاحيات
    },
    'suppliers': {
      title: 'الموردين',
      icon: '🚚',
      iframe: './suppliers.html',  // صفحة كبيرة - iframe
      permissions: ['suppliers']
    },
    'safe': {
      title: 'الخزينة',
      icon: '🏦',
      iframe: './safe.html',  // صفحة كبيرة - iframe
      permissions: ['cash_ledger']
    },
    'expenses': {
      title: 'المصروفات',
      icon: '🧾',
      iframe: './expenses.html',
      permissions: ['cash_ledger']
    },
    'general-accounts': {
      title: 'الحسابات العامة',
      icon: '📊',
      iframe: './general-accounts.html',  // صفحة كبيرة - iframe
      preload: false
    },
    'employees': {
      title: 'الموظفين',
      icon: '👨‍💼',
      iframe: './employees.html',  // صفحة كبيرة - iframe
      permissions: ['employees']
    },
    'users': {
      title: 'المستخدمين',
      icon: '🔐',
      iframe: './users.html',  // صفحة كبيرة - iframe
      permissions: ['users']
    },
    'reports': {
      title: 'التقارير',
      icon: '📊',
      iframe: './reports.html',  // صفحة كبيرة - iframe
      permissions: ['reports']
    },
    'settings': {
      title: 'الإعدادات',
      icon: '⚙️',
      iframe: './settings.html',  // صفحة كبيرة - iframe
      permissions: ['settings']
    },
    'blacklist': {
      title: 'البلاك ليست',
      icon: '🚫',
      pageFile: 'blacklist.html',
      // متاحة للكاشير - بدون صلاحيات
    },
    // نفس صفحة الأجهزة — الراوتر بيلحق warehouse_id على الـURL وهو اللي
    // بيحوّلها لوضع المخزن التخزيني. (كان فيه فورك storage-devices.html
    // اتحذف بعد الدمج، وكان واقف عند نسخة قديمة ناقصها مميزات.)
    'storage-devices': {
      title: 'مخزن الأجهزة التخزيني',
      icon: '📱',
      iframe: './inventory.html',
      permissions: ['inventory']
    },
    'purchases-general': {
      title: 'المشتريات العامة',
      icon: '📊',
      iframe: './purchases-general.html',
      permissions: ['purchases']
    },
    // نفس الصفحة للنوعين — الفرق كله (endpoints وأسماء حقول) متغلّف في
    // js/item-purchases-adapter.js. كان فوركين بتطابق 95% في أسماء الدوال.
    'accessory-purchases': {
      title: 'مشتريات الإكسسوارات',
      icon: '🎧',
      iframe: './item-purchases.html?type=accessories',
      permissions: ['purchases']
    },
    'repair-parts-purchases': {
      title: 'مشتريات قطع الغيار',
      icon: '🔧',
      iframe: './item-purchases.html?type=repair_parts',
      permissions: ['purchases']
    },
    'sales-general': {
      title: 'المبيعات العامة',
      icon: '📊',
      iframe: './sales-general.html',
      permissions: ['sales']
    },
    'accessory-sales': {
      title: 'مبيعات الإكسسوارات',
      icon: '🎧',
      iframe: './accessory-sales.html',
      permissions: ['sales']
    },
    'repair-parts-sales': {
      title: 'مبيعات قطع الغيار',
      icon: '🔧',
      iframe: './repair-parts-sales.html',
      permissions: ['repairs']
    },
    'reminders': {
      title: 'التذكيرات',
      icon: '⏰',
      pageFile: 'reminders.html',
      // متاحة للكاشير - بدون صلاحيات
    },
    'partners': {
      title: 'الشركاء',
      icon: '🤝',
      pageFile: 'partners.html',
      // كانت `inventory` — والباك اند عنده مورد `partners` حقيقي
      // (`middleware.js`: أي راوت بيبدأ بـpartners → مورد partners)
      // و`users-manager.js` بيقول partners كمان. النتيجة كانت في الاتجاهين:
      // صاحب «المخزون» بيشوف صفحة مالية مش بتاعته، وصاحب «الشركاء» ما بيشوفهاش.
      permissions: ['partners']
    },
    'branches': {
      title: 'الفروع',
      icon: '🏢',
      pageFile: 'branches.html',
      permissions: ['settings']
    },
    'branch-transfers': {
      title: 'تحويلات الفروع',
      icon: '📦',
      pageFile: 'branch-transfers.html',
      // مورد المخزون: اللي بيتحكم في البضاعة هو اللي بيبعت ويستلم
      permissions: ['inventory']
    },
    'archive': {
      title: 'الأرشيف',
      icon: '🗄️',
      iframe: './archive.html',
      permissions: ['inventory']
    },
    'help': {
      title: 'دليل المستخدم',
      icon: '📖',
      iframe: './help.html'
      // متاحة للجميع - بدون صلاحيات
    },
    'repairs': {
      title: 'الصيانة',
      icon: '🔧',
      iframe: './repairs.html',
      // ⚡ شِلنا keepAlive: كان بيخلّي صفحة الصيانة (بكل تذاكرها + DOM + مؤقتاتها)
      // عايشة في الرام للأبد حتى وهي مخفية — على جهاز 8GB ده بيراكم لـ 3GB ويهنّج.
      // دلوقتي بتتحمّل عند كل زيارة (أبطأ لحظة) وبتتشال من الذاكرة لما تنتقل منها.
      permissions: ['repairs']
    },
    'transfers': {
      title: 'التحويلات',
      icon: '🔄',
      iframe: './transfers.html',
      permissions: ['transfers']
    },
    'installments': {
      title: 'الأقساط',
      icon: '📋',
      iframe: './installments.html',
      permissions: ['sales']
    },
    'stocktake': {
      title: 'الجرد',
      icon: '📋',
      iframe: './stocktake.html',
      permissions: ['inventory']
    },
    'marketing': {
      title: 'حملات واتساب',
      icon: '📣',
      pageFile: 'marketing.html',
      // resource 'marketing' مش موجود عند الكاشير/الفيوور → أدمن فقط
      // (ومتعمّد إنها مش في routeMap بتاع applySidebarPermissions — يخفيها لغير الأدمن)
      permissions: ['marketing']
    },
    'debts': {
      title: 'المديونيات',
      icon: '💸',
      pageFile: 'debts.html',
      permissions: ['clients']
    },
    'shortages': {
      title: 'النواقص وطلبات التوريد',
      icon: '📦',
      pageFile: 'shortages.html',
      permissions: ['inventory']
    }
  });

  // ═══════════════════════════════════════
  // تهيئة التطبيق
  // ═══════════════════════════════════════
  async function initApp() {
    Logger.log('[App] Starting ELOS SPA...');

    // ✅ انتظار الـ session من main process
    await waitForSession();

    // تحميل بيانات المستخدم
    await loadUserData();

    // 🧵 عناوين الصفحات حسب نشاط المحل (js/industry.js) — التبويبات والبحث
    //    بيقروا route.title. الموبايل مابيدخلش هنا خالص.
    if (window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() === 'sewing' && router.routes) {
      const T = { 'inventory': ['مخزون الماكينات', '🧵'], 'storage-devices': ['مخزن الماكينات التخزيني', '🧵'] };
      Object.keys(T).forEach(k => {
        const r = router.routes.get(k);
        if (r) { r.title = T[k][0]; r.icon = T[k][1]; }
      });
    }

    // تهيئة الـ page loader
    pageLoader.init();

    // ✅ لغير الأدمن، ضبط الـ hash قبل تهيئة الـ router
    const user = window.currentUser || {};
    if (user.role !== 'admin') {
      const perms = user.permissions;
      const homePage = perms && perms.homePage ? perms.homePage : (user.role === 'cashier' ? 'pos.html' : 'inventory.html');
      const pageToRoute = { 'pos.html': 'pos', 'inventory.html': 'inventory', 'sales.html': 'sales', 'purchases.html': 'purchases', 'clients.html': 'clients', 'suppliers.html': 'suppliers', 'cash.html': 'safe', 'employees.html': 'employees', 'reports.html': 'reports', 'settings.html': 'settings', 'repairs.html': 'repairs', 'reminders.html': 'reminders', 'partners.html': 'partners', 'transfers.html': 'transfers' };
      let homeRoute = pageToRoute[homePage] || 'pos';
      // 🏪 صفحة البداية مخفية بنشاط المحل (صيانة بس) → نفتح على الصيانة
      if (window.ELOS_SCOPE && window.ELOS_SCOPE.isHidden(homeRoute)) {
        homeRoute = window.ELOS_SCOPE.fallbackRoute() || 'home';
      }
      // دائماً نضبط الهاش - الهاش القديم ممكن يكون من جلسة/مستخدم سابق
      window.history.replaceState(null, '', '#' + homeRoute);
      Logger.log('[App] Non-admin user, set initial route to:', homeRoute);
    }

    // تهيئة الـ router
    router.init();

    // 🔒 إخفاء عناصر القوايم اللي المستخدم مالوش صلاحيتها — كانت كلها
    //    ظاهرة والضغط عليها مش بيعمل حاجة، فالمستخدم فاكرها بايظة.
    //    بتتعاد بعد الاستقرار ومع كل تنقّل لأن الصلاحيات الطازة بتتدمج
    //    async بعد الإقلاع (idempotent ورخيصة).
    applyNavPermissions();
    setTimeout(applyNavPermissions, 1500);
    router.on('afterNavigate', applyNavPermissions);

    // تحميل مسبق للصفحات المهمة
    setTimeout(() => {
      router.preloadRoutes();
    }, 2000);

    // 🔄 إشعار التحديث الأسبوعي — بعد ما الواجهة تحمّل وتهدى
    setTimeout(checkUpdateNotice, 8000);

    Logger.log('[App] ELOS SPA Ready!');
  }

  // ═══════════════════════════════════════
  // 🔒 فلترة القوايم بالصلاحيات
  // ───────────────────────────────────────
  // كل .nav-item عليه data-route بيتفحص ضد صلاحيات الـroute بتاعه من
  // الراوتر نفسه (نفس checkPermissions اللي بيمنع التنقل — فالظاهر
  // والمسموح متطابقين بالبناء). عنصر معلّم data-permission="admin"
  // للأدمن بس. المجموعة المنسدلة بتختفي لو كل عناصرها اختفت.
  // ═══════════════════════════════════════
  function applyNavPermissions() {
    const user = window.currentUser;
    if (!user || !window.router) return;
    if (user.role === 'admin') return; // الأدمن بيشوف كل حاجة — صفر شغل

    const isAdminLike = !!(user.permissions && user.permissions.resources && user.permissions.resources['*']);

    document.querySelectorAll('.nav-item[data-route]').forEach(el => {
      const route = router.routes.get(el.dataset.route);
      // نفس حكم التنقل بالظبط (قايمة صفحات شاشة الصلاحيات + الموارد)
      let ok = route ? router.canAccessRoute(el.dataset.route, route) : true;
      // data-permission على العنصر شرط إضافي: 'admin' للأدمن بس، وغيرها
      // بيتفحص كمورد بنفس منطق الراوتر (archive/safe/suppliers...)
      if (ok && el.dataset.permission) {
        ok = el.dataset.permission === 'admin'
          ? isAdminLike
          : router.checkPermissions([el.dataset.permission]);
      }
      el.style.display = ok ? '' : 'none';
    });

    document.querySelectorAll('.nav-dropdown.dock-group').forEach(group => {
      const items = [...group.querySelectorAll('.nav-item[data-route]')];
      const anyVisible = items.some(i => i.style.display !== 'none');
      group.style.display = anyVisible ? '' : 'none';
    });
  }
  window.applyNavPermissions = applyNavPermissions;

  // ═══════════════════════════════════════
  // 🔄 إشعار توفر تحديث — مرة كل أسبوع كحد أقصى
  // (التنبيه الدائم موجود في الصفحة الرئيسية؛ ده تذكير دوري بيظهر في أي صفحة)
  // ═══════════════════════════════════════
  async function checkUpdateNotice() {
    try {
      const res = await fetch('elos-db://update-status');
      if (!res.ok) return;
      const up = await res.json();
      if (!up || !up.updateAvailable || !up.latest) return;

      const KEY = 'elosUpdateNoticeAt';
      const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
      const last = parseInt(localStorage.getItem(KEY) || '0', 10);
      if (Date.now() - last < WEEK_MS) return;
      localStorage.setItem(KEY, String(Date.now()));

      if (window.toast && typeof window.toast.show === 'function') {
        window.toast.show({
          type: 'info',
          title: '🔄 تحديث جديد متاح',
          message: `الإصدار ${up.latest} متاح للتحميل (نسختك ${up.current}) — اضغط هنا للتحميل، أو من تنبيهات الصفحة الرئيسية`,
          duration: 15000,
          onClick: () => {
            // الـ main بيسمع open-external: ويفتح الرابط في المتصفح بعد فحص الدومين
            if (up.downloadUrl) console.log('open-external:' + up.downloadUrl);
          }
        });
      }
      Logger.log('[App] 🔄 Update available:', up.latest, '(current:', up.current + ')');
    } catch (e) {
      Logger.warn('[App] Update notice check failed:', e);
    }
  }

  // ═══════════════════════════════════════
  // انتظار الـ session
  // ═══════════════════════════════════════
  async function waitForSession(maxWait = 3000) {
    const startTime = Date.now();

    while (Date.now() - startTime < maxWait) {
      const sessionId = localStorage.getItem('sessionId');
      if (sessionId) {
        Logger.log('[App] ✅ Session found:', sessionId.substring(0, 16) + '...');
        return true;
      }
      // انتظار 100ms ثم محاولة مرة أخرى
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    Logger.warn('[App] ⚠️ Session not found after', maxWait, 'ms');
    return false;
  }

  // ═══════════════════════════════════════
  // تحميل بيانات المستخدم
  // ═══════════════════════════════════════
  async function loadUserData() {
    // أولاً: قراءة بيانات المستخدم من localStorage (مضمون فيها الصلاحيات)
    try {
      const stored = localStorage.getItem('currentUser');
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && parsed.role) {
          window.currentUser = parsed;
          Logger.log('[App] User loaded from localStorage:', parsed.username, 'role:', parsed.role);
        }
      }
    } catch (e) {
      Logger.warn('[App] Failed to parse localStorage user:', e);
    }

    // ثانياً: تحديث من السيرفر (لو متاح)
    try {
      const res = await fetch('elos-db://current-user-role');
      if (res.ok) {
        const user = await res.json();
        if (user && user.role) {
          // دمج الصلاحيات: الأولوية للسيرفر
          window.currentUser = { ...window.currentUser, ...user };
          Logger.log('[App] User updated from server:', user.username);
        }
      }
    } catch (e) {
      Logger.warn('[App] Could not fetch from server, using localStorage data');
    }

    // فشل كامل: بيانات افتراضية
    if (!window.currentUser || !window.currentUser.role) {
      window.currentUser = { username: 'مستخدم', role: 'admin' };
    }

    updateUserUI(window.currentUser);
  }

  // ═══════════════════════════════════════
  // تحديث UI المستخدم
  // ═══════════════════════════════════════
  function updateUserUI(user) {
    const nameEl = document.getElementById('userName');
    const roleEl = document.getElementById('userRole');
    const avatarEl = document.getElementById('userAvatar');

    if (nameEl) nameEl.textContent = user.username || user.name || 'مستخدم';

    if (roleEl) {
      const roleNames = {
        'admin': 'مدير النظام',
        'cashier': 'كاشير',
        'viewer': 'مشاهد'
      };
      roleEl.textContent = roleNames[user.role] || user.role;
    }

    if (avatarEl && user.username) {
      avatarEl.textContent = user.username.charAt(0).toUpperCase();
    }

    // تطبيق صلاحيات الـ Sidebar
    applySidebarPermissions(user);
    initBranchScope();
  }

  // ═══════════════════════════════════════
  // 🔭 مبدّل نطاق الرؤية (الفرع الرئيسي بس)
  // ═══════════════════════════════════════
  // الخيارات بتيجي من السيرفر (`branch-scopes`) مش متحسبة في الواجهة —
  // السيرفر هو اللي بيقرر مين يشوف إيه، والواجهة بتعرض المتاح بس.
  // الفرع العادي بيرجّعله خيار واحد فالمبدّل مايظهرش عنده أصلاً.
  async function initBranchScope() {
    const sel = document.getElementById('branchScopeSelect');
    if (!sel) return;
    try {
      const res = await fetch('elos-db://branch-scopes');
      if (!res.ok) return;
      const d = await res.json();
      if (!d || !d.isHq || !Array.isArray(d.options) || d.options.length < 2) return;

      // النطاق الحالي من **السيرفر** — مش من localStorage. الصفحات بتتحمّل
      // في مستندات مختلفة (SPA + iframes) على `file://` والتخزين المحلي
      // مابيتشاركش بينهم بشكل مضمون، فكان الاختيار بيضيع.
      let cur = 'me';
      try {
        const c = await (await fetch('elos-db://branch-scope')).json();
        cur = (c && c.scope) || 'me';
      } catch (_) {}
      sel.innerHTML = d.options.map(o => {
        // «فرعي» بتتخزن كـ`me` مش كرقم، عشان لو الجهاز اتنقل لفرع تاني
        // يفضل شايف فرعه هو مش الفرع اللي كان محفوظ.
        const val = String(o.value) === String(d.current) ? 'me' : String(o.value);
        return `<option value="${val}"${val === cur ? ' selected' : ''}>👁 ${o.label}</option>`;
      }).join('');
      // المبدّل والزرار جوه إطار واحد (`branchScopeWrap`) — الإظهار على الإطار
      const wrap = document.getElementById('branchScopeWrap');
      if (wrap) wrap.style.display = 'flex'; else sel.style.display = '';
      // 🔴 الإطار ده بيتعرض **بعد** ما لوسيد خلصت رسم أيقونات الصفحة،
      //    فأيقونة زرار المزامنة كانت بتفضل عنصر فاضي. النداء ده بيرسمها.
      try { window.refreshLucideIcons?.(); } catch (_) {}
      sel.addEventListener('change', async () => {
        sel.disabled = true;
        try {
          await fetch('elos-db://branch-scope', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scope: sel.value }),
          });
          // إعادة تحميل عشان كل الأرقام تتقري بالنطاق الجديد
          location.reload();
        } catch (_) { sel.disabled = false; }
      });
      initBranchSyncButton();
    } catch (_) { /* مفيش فروع أو الراوت مش متاح — المبدّل يفضل مخفي */ }
  }

  // ═══════════════════════════════════════
  // 🔄 زر «مزامنة الفروع الآن» — جوه إطار المبدّل
  // ═══════════════════════════════════════
  // بيظهر مع المبدّل (فرع رئيسي متعدد الفروع) وللأدمن بس — الراوت نفسه
  // أدمن-only. النتيجة بتتقال في شريط صغير مؤقت: لو نزلت تغييرات جديدة
  // بنعمل reload عشان الأرقام المعروضة تتحدث، غير كده رسالة وخلاص.
  function initBranchSyncButton() {
    const btn = document.getElementById('branchSyncNowBtn');
    if (!btn || btn.dataset.wired) return;
    if (!window.currentUser || window.currentUser.role !== 'admin') return;
    btn.dataset.wired = '1';
    btn.style.display = 'flex';

    const notify = (msg, isError) => {
      let n = document.getElementById('branchSyncNotice');
      if (!n) {
        n = document.createElement('div');
        n.id = 'branchSyncNotice';
        n.style.cssText = 'position:fixed;top:52px;inset-inline-start:50%;transform:translateX(50%);' +
          'z-index:99999;padding:8px 16px;border-radius:9px;font-size:13px;font-weight:800;direction:rtl;' +
          'box-shadow:0 4px 14px rgba(0,0,0,.25);transition:opacity .3s;';
        document.body.appendChild(n);
      }
      n.style.background = isError ? 'var(--danger, #dc2626)' : 'var(--success, #16a34a)';
      n.style.color = '#fff';
      n.textContent = msg;
      n.style.opacity = '1';
      n.style.display = '';
      clearTimeout(n._hideTimer);
      n._hideTimer = setTimeout(() => { n.style.opacity = '0'; setTimeout(() => { n.style.display = 'none'; }, 350); }, 3500);
    };

    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('syncing');
      try {
        const res = await fetch('elos-db://branch-sync/now', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const d = await res.json().catch(() => null);
        const r = (d && d.result) || {};
        if (!res.ok || (d && d.error) || r.error) {
          notify('فشلت المزامنة: ' + ((d && d.error) || r.error || 'خطأ غير معروف'), true);
        } else if (r.skipped) {
          notify('المزامنة متوقفة: ' + r.skipped, true);
        } else if ((r.applied || 0) > 0) {
          // وصلت تغييرات جديدة من الفروع — الأرقام المعروضة لازم تتقري تاني
          notify(`وصل ${r.applied} تغيير جديد — جاري التحديث…`);
          setTimeout(() => location.reload(), 900);
          return;                        // سيب الزرار بيلف لحد الـreload
        } else {
          notify((r.pushed || 0) > 0 ? `اترفع ${r.pushed} تغيير — ومفيش جديد وارد` : 'متزامن — مفيش جديد');
        }
      } catch (e) {
        notify('فشلت المزامنة: ' + (e.message || 'خطأ شبكة'), true);
      }
      btn.classList.remove('syncing');
      btn.disabled = false;
    });
  }

  // ═══════════════════════════════════════
  // تطبيق صلاحيات الـ Sidebar
  // ═══════════════════════════════════════
  window.ELOS_PERMISSION_ROUTE_MAP = Object.freeze({'home':{page:'index.html',resource:'dashboard'},'pos':{page:'pos.html',resource:'sales',permissionLabel:'نقطة البيع'},'inventory':{page:'inventory.html',resource:'inventory',permissionLabel:'المخزون'},'accessories':{page:'inventory.html',resource:'accessories'},'warehouses':{page:'inventory.html',resource:'warehouses'},'repair-parts':{page:'inventory.html',resource:'inventory'},'sales':{page:'sales.html',resource:'sales',permissionLabel:'المبيعات'},'sales-general':{page:'sales.html',resource:'sales'},'accessory-sales':{page:'sales.html',resource:'sales'},'repair-parts-sales':{page:'sales.html',resource:'repairs'},'purchases':{page:'purchases.html',resource:'purchases',permissionLabel:'المشتريات'},'purchases-general':{page:'purchases.html',resource:'purchases'},'accessory-purchases':{page:'purchases.html',resource:'purchases'},'repair-parts-purchases':{page:'purchases.html',resource:'purchases'},'clients':{page:'clients.html',resource:'clients',permissionLabel:'العملاء'},'debts':{page:'clients.html',resource:'clients'},'shortages':{page:'inventory.html',resource:'inventory'},'suppliers':{page:'suppliers.html',resource:'suppliers',permissionLabel:'الموردين'},'safe':{page:'cash.html',resource:'cash_ledger',permissionLabel:'الخزينة'},'general-accounts':{page:'cash.html',resource:'cash_ledger'},'employees':{page:'employees.html',resource:'employees',permissionLabel:'الموظفين'},'users':{page:'users.html',resource:'users'},'partners':{page:'partners.html',resource:'partners',permissionLabel:'الشركاء'},'reports':{page:'reports.html',resource:'reports',permissionLabel:'التقارير'},'settings':{page:'settings.html',resource:'settings',permissionLabel:'الإعدادات'},'reminders':{page:'reminders.html',resource:'reminders',permissionLabel:'التذكيرات'},'repairs':{page:'repairs.html',resource:'repairs',permissionLabel:'الصيانة'},'transfers':{page:'transfers.html',resource:'transfers',permissionLabel:'التحويلات'},'archive':{page:'inventory.html',resource:'inventory'},'blacklist':{page:'inventory.html',resource:'blacklist'},'stocktake':{page:'inventory.html',resource:'inventory'},'storage-devices':{page:'inventory.html',resource:'inventory'},'storage-accessories':{page:'inventory.html',resource:'accessories'},'help':{page:null,resource:null}});
  function applySidebarPermissions(user) {
    const isAdmin = user.role === 'admin';
    if (isAdmin) {
      Logger.log('[App] Sidebar permissions: admin - all visible');
      return;
    }

    const perms = user.permissions;
    const allowedPages = perms && perms.pages ? perms.pages : [];
    const resources = perms && perms.resources ? perms.resources : {};
    const hasAllPages = allowedPages.includes('*');
    const hasAllResources = !!resources['*'];

    // لو صفحة واحدة بس أو صفحتين - وضع ملء الشاشة (إخفاء السايدبار)
    if (!hasAllPages && allowedPages.length <= 2) {
      document.body.classList.add('fullscreen-mode');
      document.body.dataset.permFullscreen = 'true'; // منع إلغاء الوضع يدوياً
      Logger.log('[App] Sidebar hidden - single page mode, pages:', allowedPages);
      return;
    }

    // ربط الـ route بالصفحة والـ resource
    // ⚠️ الـ`page` هنا **مفتاح صلاحية مخزّن في الداتابيز** مش مسار ملف —
    //    بيتقارن بـ`user.permissions.pages`. `index.html` و`cash.html`
    //    مالهمش ملفات (index.html اتشال في Phase 1، وcash.html عمره ما كان)،
    //    وتغيير الأسماء دي بيكسر صلاحيات كل المستخدمين القايمين.
    const routeMap = window.ELOS_PERMISSION_ROUTE_MAP;

    // فحص هل الـ route مسموح
    function isRouteAllowed(routeName) {
      if (hasAllPages && hasAllResources) return true;
      const mapping = routeMap[routeName];
      if (!mapping) return false; // route غير معروف = ممنوع
      if (!mapping.page) return true; // route بدون صفحة (مثل help) = مسموح
      // فحص الصفحة
      if (!hasAllPages && !allowedPages.includes(mapping.page)) return false;
      // فحص الـ resource — لازم يطابق hasPermission في db/middleware.js بالظبط:
      // 🐞 الشرط كان `resources[mapping.resource] && !...read` — يعني المورد اللي
      // **مش موجود أصلاً** في صلاحيات المستخدم كان بيعدّي كأنه مسموح، بينما
      // السيرفر بيرفضه (`if (!resPerms) return false`). أوضح حالة: «مبيعات قطع
      // الغيار» موردها repairs (الصفحة بتقرا من endpoints الصيانة)، فمستخدم
      // معاه sales من غير repairs كان بيشوف البند في القايمة، يدوس، والصفحة
      // تفتح وترجع 403 من الـAPI. القايمة دلوقتي بتقول الحقيقة.
      if (!hasAllResources && mapping.resource) {
        const resPerms = resources[mapping.resource];
        if (!resPerms || !resPerms.read) return false;
      }
      return true;
    }

    // إخفاء الـ sidebar items الغير مسموحة
    document.querySelectorAll('[data-route]').forEach(el => {
      const route = el.getAttribute('data-route');
      if (!isRouteAllowed(route)) {
        el.style.display = 'none';
      }
    });

    // إخفاء الـ dropdowns التي كل عناصرها مخفية
    document.querySelectorAll('.nav-dropdown').forEach(dropdown => {
      const visibleItems = dropdown.querySelectorAll('.nav-item:not([style*="display: none"])');
      if (visibleItems.length === 0) {
        dropdown.style.display = 'none';
      }
    });

    // إخفاء المجموعات التي كل عناصرها مخفية
    document.querySelectorAll('.nav-group').forEach(group => {
      const visibleItems = group.querySelectorAll('.nav-item:not([style*="display: none"])');
      const visibleDropdowns = group.querySelectorAll('.nav-dropdown:not([style*="display: none"])');
      if (visibleItems.length === 0 && visibleDropdowns.length === 0) {
        group.style.display = 'none';
      } else {
        // إخفاء العنوان لو مفيش عناصر ظاهرة غير العنوان نفسه
        const title = group.querySelector('.nav-group-title');
        if (title && visibleItems.length === 0 && visibleDropdowns.length === 0) {
          title.style.display = 'none';
        }
      }
    });

    Logger.log('[App] Sidebar permissions applied for:', user.role, 'pages:', allowedPages.length);
  }

  // ═══════════════════════════════════════
  // تسجيل الخروج (بدون confirm - يتم من خلال modal في app.html)
  // ═══════════════════════════════════════
  window.logout = async function() {
    try {
      const sessionId = localStorage.getItem('sessionId');
      if (sessionId) {
        await fetch('elos-db://auth/logout', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-id': sessionId
          },
          body: JSON.stringify({ sessionId })
        });
      }
    } catch (e) {
      Logger.error('[App] Logout error:', e);
    }

    // مسح البيانات المحلية
    localStorage.removeItem('sessionId');
    localStorage.removeItem('currentUser');

    // العودة لشاشة الدخول (مش إغلاق البرنامج).
    // الـ main process بيسمع رسالة 'logout-request' في الكونسول → يمسح الجلسة ويفتح نافذة اللوجن.
    console.log('logout-request');
  };

  // ═══════════════════════════════════════
  // Events Listeners
  // ═══════════════════════════════════════

  // عند تغيير الصفحة
  router.on('afterNavigate', ({ route }) => {
    Logger.log('[App] Page changed to:', route.title);

    // تشغيل صوت التنقل (إذا موجود)
    if (typeof playNavigationSound === 'function') {
      playNavigationSound();
    }

    // Smart preloading - تحميل الصفحات المرتبطة
    setTimeout(() => {
      router.smartPreload();
    }, 1000);

    // V3: Preload لنقطة البيع فقط في الخلفية بعد 3 ثواني.
    // ⚡ كان بيحمّل كل صفحات keepAlive (POS + صيانة + تحويلات + أقساط) مسبقاً =
    // 4 صفحات كاملة بمكتباتها ومؤقتاتها عايشة في الرام من أول دقيقة حتى لو
    // المستخدم مش بيستخدمها. دلوقتي POS بس (أهم صفحة)، والباقي بيتحمّل عند أول
    // زيارة ويفضل keepAlive بعدها عادي.
    setTimeout(() => {
      if (router.routes) {
        for (const [path, route] of router.routes) {
          if (path === 'pos' && route.keepAlive && route.iframe && path !== router.currentPath &&
              !(window.ELOS_SCOPE && window.ELOS_SCOPE.isHidden('pos'))) {
            window.pageLoader.preloadIframe({ ...route, path }).catch(() => {});
          }
        }
      }
    }, 3000);
  });

  // عند حدوث خطأ في التحميل
  router.on('loadError', async ({ route, error }) => {
    Logger.error('[App] Load error:', route.path, error);

    // الصفحات اللي اتحوّلت لـfragments (partners/home/accessories/marketing/debts/shortages)
    // ماعادش ليها ملف مستقل، فالـfallback القديم كان بيوديّ لـ`./x.html`
    // غير موجود = صفحة بيضا برّه الـSPA ولازم إعادة تشغيل. نتأكد إنها
    // موجودة الأول، وإلا نعرض الخطأ من غير ما نخرج المستخدم من التطبيق.
    let hasLegacyPage = false;
    try {
      const probe = await fetch(`./${route.path}.html`, { method: 'HEAD' });
      hasLegacyPage = probe.ok;
    } catch (_) { hasLegacyPage = false; }

    const ask = window.showConfirm || (msg => Promise.resolve(confirm(msg)));
    const tell = window.showAlert || (msg => { alert(msg); return Promise.resolve(); });

    if (hasLegacyPage) {
      if (await ask(`فشل تحميل ${route.title}. هل تريد فتح الصفحة بالطريقة التقليدية؟`)) {
        window.location.href = `./${route.path}.html`;
      }
      return;
    }

    await tell(`فشل تحميل ${route.title}.\n${(error && error.message) || ''}\nجرّب تاني، ولو الخطأ اتكرر بلّغ الدعم.`);
  });

  // ═══════════════════════════════════════
  // بدء التطبيق
  // ═══════════════════════════════════════
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }

})();

