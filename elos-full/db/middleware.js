// db/middleware.js
// ═════════════════════════════════════���═════════════════════════════
// Authentication, Permissions, Audit, Rate Limiting, Sync Tracking
// ══════════���═════════════���════════════════════════════════��═════════

const crypto = require('crypto');
const ctx = require('./context');

// ═════��═════════════════════════��═══════════════════════════════════
// SESSION MANAGEMENT
// ══════════════════════════════��════════════════════════════════════
const MAX_SESSION_AGE = 7 * 24 * 60 * 60 * 1000;
const SESSION_TIMEOUT = 12 * 60 * 60 * 1000;

function generateSessionId() {
  return crypto.randomBytes(32).toString('hex');
}

function cleanupExpiredSessions() {
  const now = Date.now();
  let cleaned = 0;
  for (const [sessionId, session] of ctx.activeSessions.entries()) {
    const sessionAge = now - session.loginTime;
    const inactiveTime = now - session.lastActivity;

    if (sessionAge > MAX_SESSION_AGE || inactiveTime > SESSION_TIMEOUT) {
      ctx.activeSessions.delete(sessionId);
      cleaned++;
      logAudit('SESSION_EXPIRED', { username: session.username, reason: sessionAge > MAX_SESSION_AGE ? 'max_age' : 'timeout' });
    }
  }
  if (cleaned > 0 && ctx.IS_DEBUG) {
    console.log(`[SESSION] Cleaned ${cleaned} expired sessions`);
  }
}

// تشغيل تنظيف الـ Sessions كل 15 دقيقة
setInterval(cleanupExpiredSessions, 15 * 60 * 1000);

// 🧹 تنظيف الذاكرة الدوري
setInterval(() => {
  if (global.gc) {
    global.gc();
    if (ctx.IS_DEBUG) console.log('[MEMORY] Garbage collection triggered');
  }
}, 30 * 60 * 1000);

function getSessionFromRequest(req) {
  const sessionId = req.headers.get('x-session-id');
  if (!sessionId) return null;

  const session = ctx.activeSessions.get(sessionId);
  if (!session) return null;

  session.lastActivity = Date.now();
  return session;
}

// تحقق سريع: هل الطلب صادر من مستخدم بصلاحية "مشاهد" (viewer) فقط؟
// يُستخدم كطبقة دفاع خلفية فوق إخفاء الأزرار في الواجهة.
// يرجّع false لو مفيش جلسة (requireAuth يتولّى رفض غير المسجّلين) أو حصل خطأ.
function isViewerRequest(req) {
  try {
    const session = getSessionFromRequest(req);
    if (!session) return false;
    const db = ctx.getDb();
    const user = db.prepare(`SELECT role FROM users WHERE id = ?`).get(session.userId);
    return !!(user && user.role === 'viewer');
  } catch (e) {
    return false;
  }
}

function invalidateUserSessions(userId) {
  let count = 0;
  for (const [sessionId, session] of ctx.activeSessions.entries()) {
    if (session.userId === userId) {
      ctx.activeSessions.delete(sessionId);
      count++;
    }
  }
  if (count > 0) {
    console.log(`[SESSION] Invalidated ${count} session(s) for user ${userId}`);
  }
  return count;
}

// ═══════════════════════════════════════════════════════════════════
// SYNC TRACKING - تتبع التعديلات للمزامنة
// ══════���══════════════════════════════════��═════════════════════════
const tableLastModified = new Map();

const SYNC_TABLES = [
  'devices', 'clients', 'suppliers', 'sales', 'inventory_transactions',
  'repairs', 'accessories', 'accessory_movements', 'categories',
  'safe_transactions', 'cash_ledger', 'reminders', 'users',
  'repair_parts', 'repair_parts_movements', 'money_transfers'
];

function markTableModified(tableName) {
  tableLastModified.set(tableName, Date.now());
}

function getLastModifiedTimestamps() {
  const timestamps = {};
  for (const table of SYNC_TABLES) {
    timestamps[table] = tableLastModified.get(table) || 0;
  }
  return timestamps;
}

function hasUpdates(clientTimestamps) {
  const updates = [];
  for (const table of SYNC_TABLES) {
    const serverTime = tableLastModified.get(table) || 0;
    const clientTime = clientTimestamps[table] || 0;
    if (serverTime > clientTime) {
      updates.push({ table, serverTime, clientTime });
    }
  }
  return updates;
}

const ROUTE_TO_TABLE = {
  'devices': 'devices',
  'quick-add': 'devices',
  'inventory': 'devices',
  'clients': 'clients',
  'suppliers': 'suppliers',
  'sales': 'sales',
  'pos': 'sales',
  'return-sale': 'sales',
  'cancel-sale': 'sales',
  'delete-sale': 'sales',
  'repairs': 'repairs',
  'accessories': 'accessories',
  'accessory-movements': 'accessory_movements',
  'accessory-sale': 'accessory_movements',
  'categories': 'categories',
  'safe-transactions': 'safe_transactions',
  'cash-ledger': 'cash_ledger',
  'reminders': 'reminders',
  'users': 'users',
  'inventory-transactions': 'inventory_transactions',
  'repair-parts': 'repair_parts',
  'money-transfers': 'money_transfers',
  'repair-parts-sales': 'repair_parts_movements',
  'repair-parts-movements': 'repair_parts_movements'
};

function autoMarkModified(route, method, responseStatus) {
  if (method === 'GET' || responseStatus >= 400) return;

  for (const [routePattern, tableName] of Object.entries(ROUTE_TO_TABLE)) {
    if (route.includes(routePattern)) {
      markTableModified(tableName);
      return;
    }
  }
}

// ═════════════���════════════════════════════════���════════════════════
// PERMISSIONS MATRIX
// ���════════════════��═══════════════════════════════════��═════════════
const PERMISSIONS = {
  admin: {
    read: ['*'],
    write: ['*'],
    delete: ['*']
  },
  cashier: {
    read: ['devices', 'sales', 'purchases', 'cash_ledger', 'clients', 'expenses', 'dashboard', 'inventory', 'warehouses', 'accessories', 'blacklist', 'reminders', 'settings', 'repairs', 'transfers'],
    write: ['devices', 'sales', 'purchases', 'cash_ledger', 'clients', 'expenses', 'warehouses', 'accessories', 'blacklist', 'reminders', 'repairs'],
    delete: ['sales', 'purchases', 'accessories']
  },
  viewer: {
    // `reports` كان ناقص رغم إن `reports.html` في صفحات المشاهد — الصفحة
    // بتفتح وكل خدماتها بترجع 403. ده بالظبط العيب اللي الخطة بتقفله.
    read: ['devices', 'sales', 'purchases', 'cash_ledger', 'clients', 'suppliers', 'partners', 'expenses', 'dashboard', 'analytics', 'inventory', 'warehouses', 'accessories', 'settings', 'reports'],
    write: [],
    delete: []
  }
};

const DEFAULT_ROLE_TEMPLATES = {
  admin: {
    // مفتاح صلاحية مخزّن، مش مسار ملف — شوف التعليق في renderer/spa/app.js
    homePage: 'index.html',
    pages: ['*'],
    resources: { '*': { read: true, write: true, delete: true } },
    capabilities: {
      canManageUsers: true, canViewReports: true, canEditSettings: true,
      canDeleteRecords: true, canViewCash: true, canExport: true,
      canViewCashDrawer: true, canViewPosInvoices: true, canEditPrices: true,
      maxDiscountPercent: 0
    }
  },
  cashier: {
    homePage: 'pos.html',
    pages: ['pos.html', 'clients.html', 'inventory.html', 'repairs.html', 'transfers.html'],
    resources: {
      devices:     { read: true, write: true,  delete: false },
      sales:       { read: true, write: true,  delete: true  },
      purchases:   { read: true, write: true,  delete: true  },
      cash_ledger: { read: true, write: true,  delete: false },
      clients:     { read: true, write: true,  delete: false },
      expenses:    { read: true, write: true,  delete: false },
      inventory:   { read: true, write: false, delete: false },
      warehouses:  { read: true, write: true,  delete: false },
      accessories: { read: true, write: true,  delete: true  },
      blacklist:   { read: true, write: true,  delete: false },
      reminders:   { read: true, write: true,  delete: false },
      repairs:     { read: true, write: true,  delete: false },
      transfers:   { read: true, write: false, delete: false },
      settings:    { read: true, write: false, delete: false },
      dashboard:   { read: true, write: false, delete: false }
    },
    capabilities: {
      canManageUsers: false, canViewReports: false, canEditSettings: false,
      canDeleteRecords: false, canViewCash: false, canExport: false,
      canViewCashDrawer: true, canViewPosInvoices: true, canEditPrices: true,
      maxDiscountPercent: 0
    }
  },
  viewer: {
    homePage: 'inventory.html',
    pages: ['inventory.html', 'reports.html'],
    resources: {
      devices:     { read: true, write: false, delete: false },
      sales:       { read: true, write: false, delete: false },
      purchases:   { read: true, write: false, delete: false },
      cash_ledger: { read: true, write: false, delete: false },
      clients:     { read: true, write: false, delete: false },
      suppliers:   { read: true, write: false, delete: false },
      partners:    { read: true, write: false, delete: false },
      expenses:    { read: true, write: false, delete: false },
      dashboard:   { read: true, write: false, delete: false },
      analytics:   { read: true, write: false, delete: false },
      reports:   { read: true, write: false, delete: false },
      inventory:   { read: true, write: false, delete: false },
      warehouses:  { read: true, write: false, delete: false },
      accessories: { read: true, write: false, delete: false },
      settings:    { read: true, write: false, delete: false }
    },
    capabilities: {
      canManageUsers: false, canViewReports: true, canEditSettings: false,
      canDeleteRecords: false, canViewCash: false, canExport: false,
      canViewCashDrawer: true, canViewPosInvoices: true, canEditPrices: true,
      maxDiscountPercent: 0
    }
  }
};

// ═════════════════════════════���═════════════════════════════════════
// ROUTE TO RESOURCE MAPPING
// ═══════════════════════════════════════════════════════════════════
// ROUTE AUTHORIZATION REGISTRY  (سجل الصلاحيات الصريح)
// ═══════════════════════════════════════════════════════════════════
// كل خدمة تشغيلية لازم يكون ليها مورد معروف وفعل صحيح. الاعتماد على HTTP
// method وحده كان بيخلّي أي حذف بـPOST يتحسب «تعديل»، والاعتماد على خريطة
// البادئات وحدها كان بيسيب 129 خدمة تشغيلية بمورد `unknown` — المدير ما
// بيحسّش لأنه بيتجاوز الفحص، والمستخدم المحدود بياخد 403 على صفحة ممنوحة له.
//
// شكل المدخل:
//   { requires: [ { res: ['clients','suppliers'], action: 'write' }, ... ] }
//     - كل بند في requires لازم ينجح (AND).
//     - res قائمة بدائل (OR): يكفي مورد واحد منها.
//     - action اختياري؛ لو مش موجود بيتاخد الفعل المشتق من الـmethod.
//   { session: true }  → أي مستخدم مسجّل دخول (بيانات جلسته هو، أو تحقق
//                        لا يمنح صلاحية بذاته).
//
// المفتاح يقدر يكون route أو 'METHOD route' لما نفس المسار له فعلان.
const A = (res, action) => ({ res: Array.isArray(res) ? res : [res], action });
const R = (...clauses) => ({ requires: clauses });
const SESSION_SCOPED = { session: true };

const ROUTE_AUTHZ = {
  // ── جلسة المستخدم نفسه / تحقق لا يمنح صلاحية ─────────────────────
  'session':           SESSION_SCOPED,
  'session/keepalive': SESSION_SCOPED,
  // تحقق كلمة مرور المدير (موافقة مدير داخل نقطة البيع) — الكاشير هو اللي
  // بينده عليه بالتصميم، وهو ما بيمنحش أي صلاحية لوحده.
  'verify-admin':      SESSION_SCOPED,
  'my-sales-target':   SESSION_SCOPED,
  // قائمة الفروع المتاحة — الـshell (spa/app.js) بينده عليها لكل مستخدم.
  'branch-scopes':     SESSION_SCOPED,
  // أسماء الموظفين النشطين (id+name بس) — الكاشير محتاجها في سلفة الدرج
  // وقايمة الفنيين في استلام الصيانة.
  // + sales: قايمة «البائع» في شاشة الدفع (Migration 178)
  'employees-basic':   R(A(['cash_ledger', 'repairs', 'employees', 'sales'], 'read')),

  // ── لوحة التحكم / الرئيسية ───────────────────────────────────────
  'summary':                 R(A('dashboard', 'read')),
  'dashboard-kpis':          R(A('dashboard', 'read')),
  // 📈 قائمة الدخل الموحّدة — الرئيسية والتقارير والحسابات العامة
  'profit-statement':        R(A(['reports', 'dashboard', 'cash_ledger'], 'read')),
  'dashboard-alerts':        R(A('dashboard', 'read')),
  'dashboard-timeseries':    R(A('dashboard', 'read')),
  'dashboard-extra-profits': R(A(['reports', 'dashboard'], 'read')),

  // ── المديونيات (تذكير واتساب) — db/debt-reminder.js ───────────────
  // العرض لأي حد بيشوف العملاء. الإرسال: كتابة العملاء هنا + **صاحب المحل بس**
  // (requireAdmin جوه الراوت — قرار أسامة).
  'debtors':                 R(A('clients', 'read')),
  'debtors/remind':          R(A('clients', 'write')),

  // ── النواقص وطلبات التوريد — db/purchase-orders.js ────────────────
  // last_cost بيرجع null للي مالوش purchases read (فحص جوه الراوت).
  'shortages':               R(A(['inventory', 'purchases'], 'read')),
  'shortages/summary':       R(A(['dashboard', 'inventory', 'purchases'], 'read')),
  'shortages/catalog-search': R(A(['inventory', 'purchases'], 'read')),
  'purchase-orders':         R(A(['purchases', 'inventory'], 'read')),
  'purchase-orders-save':    R(A('purchases', 'write')),
  'purchase-orders-mark-sent': R(A('purchases', 'write')),
  'purchase-orders-delete':  R(A('purchases', 'delete')),

  // ── يومية التحويلات وتقفيل الشفت — db/transfer-closings.js (M200) ──
  // التقفيل بيرحّل كاش التحويلات للخزنة — نفس صلاحية «ترحيل فايض للخزنة» (transfer-wallet-adjust).
  'transfers-daily-report':    R(A('transfers', 'read')),
  'transfers-closing-preview': R(A('transfers', 'read')),
  'transfers-closings':        R(A('transfers', 'read')),
  'transfers-closing':         R(A('transfers', 'read')),
  'transfers-close-shift':     R(A('transfers', 'write')),
  // سداد التحويلات الآجلة — db/transfer-deferred-repay.js. العكس بنفس صلاحية transfer-delete
  // (كتابة التحويلات)، وجوه الراوت: السداد اللي في يومية مقفولة عكسه للمدير بس.
  'transfers-deferred-debtors':    R(A('transfers', 'read')),
  'transfers-deferred-repay':      R(A('transfers', 'write')),
  'transfers-deferred-repay-void': R(A('transfers', 'write')),

  // ── التقارير ─────────────────────────────────────────────────────
  'reports-pricing-margin':  R(A('reports', 'read')),
  'zakat-business-snapshot': R(A('reports', 'read')),
  'vat-report':              R(A('reports', 'read')),
  'supplier-sales-report':   R(A(['reports', 'suppliers'], 'read')),
  // التصدير بيقرأ جداول مختلفة — الحارس المركزي بيتأكد من التقارير،
  // والراوت نفسه بيتأكد من مورد الجدول المطلوب (شوف db.js).
  'export-csv':              R(A('reports', 'read')),

  // ── الخزينة والمحافظ ─────────────────────────────────────────────
  'safe-balance':                  R(A('cash_ledger', 'read')),
  'safe-transactions':             R(A('cash_ledger', 'read')),
  'safe-report':                   R(A('cash_ledger', 'read')),
  'safe-reconciliation':           R(A('cash_ledger', 'read')),
  'cash-in-shop':                  R(A('cash_ledger', 'read')),
  'cash-drawer-balance':           R(A('cash_ledger', 'read')),
  'wallet-transactions':           R(A('cash_ledger', 'read')),
  'check-wallet-balance':          R(A('cash_ledger', 'read')),
  'loans-outstanding':             R(A('cash_ledger', 'read')),
  'user-shift/current':            R(A('cash_ledger', 'read')),
  'user-shift/ledger':             R(A('cash_ledger', 'read')),
  'user-shift/open':               R(A('cash_ledger', 'write')),
  'safe-transaction-add':          R(A('cash_ledger', 'write')),
  // 🔒 التقفيل الشهري للخزنة — القراءة للكل، والتقفيل/الفتح أدمن (فحص إضافي في الراوت)
  'safe-month-closings':           R(A('cash_ledger', 'read')),
  'safe-month-close':              R(A('cash_ledger', 'write')),
  'safe-month-reopen':             R(A('cash_ledger', 'write')),
  'safe-transaction-edit':         R(A('cash_ledger', 'write')),
  'safe-transfer-add':             R(A('cash_ledger', 'write')),
  'transfer-to-cash-drawer':       R(A('cash_ledger', 'write')),
  // حذف بـPOST — لازم يتصنّف حذف صراحةً، مش تعديل.
  'safe-transaction-delete':       R(A('cash_ledger', 'delete')),
  'safe-transactions-bulk-delete': R(A('cash_ledger', 'delete')),
  'safe-transaction-templates':    R(A('cash_ledger')),         // GET قراءة / POST تعديل
  // تقفيلات يوم الصيانة بتتعرض جوه صفحة الخزينة.
  'repair-day-closings':           R(A(['cash_ledger', 'repairs'], 'read')),
  'general-accounts-summary':      R(A(['cash_ledger', 'reports'], 'read')),
  'inventory-cost-changes':        R(A(['cash_ledger', 'reports'], 'read')),
  'bank-accounts':                 R(A('cash_ledger')),         // POST جواه requireAdmin
  'bank-accounts/sync-wallets':    R(A('settings', 'write')),   // + requireAdmin

  // ── الموردون ─────────────────────────────────────────────────────
  // 🔧 «دفع لمورد» من يومية الصيانة — نفس صلاحية «مصروف صيانة» (repairs write)
  //    عن قصد: كاشير الصيانة مالوش suppliers. القايمة بصلاحية قراءة الصيانة.
  'repairs/shift-suppliers':        R(A('repairs', 'read')),
  'repairs/shift-supplier-payment': R(A('repairs', 'write')),
  // 📋 تقرير الصيانة اليومي (اتصلحت/ما اتصلحتش) — قراءة صيانة زي قايمة التذاكر
  'repairs/day-report':             R(A('repairs', 'read')),
  // 🗑️ قطع التذاكر التالفة — قسم «الهالك» في التقرير اليومي/الشهري (زي damaged-items + الصيانة)
  'repairs/damaged-parts':          R(A(['repairs', 'inventory'], 'read')),
  'supplier-transactions': R(A('suppliers', 'read')),
  'supplier-payments':     R(A('suppliers', 'read')),

  // ── حسابات العملاء/الموردين (مركّبة) ──────────────────────────────
  // الحارس المركزي ما بيقدرش يعرف نوع الطرف قبل قراءة الجسم، فبيتأكد هنا
  // من الحد الأدنى، والراوت نفسه بيعيد الفحص بدقة بعد قراءة account_type
  // عبر requireAccountPermission() — عميل → clients، مورد → suppliers.
  'account-adjustments':       R(A(['clients', 'suppliers'], 'read')),
  'account-adjustment-add':    R(A(['clients', 'suppliers'], 'write')),
  'account-adjustment-delete': R(A(['clients', 'suppliers'], 'delete')),
  'account-receipt':           R(A(['clients', 'suppliers'], 'write'), A('cash_ledger', 'write')),
  'account-disbursement':      R(A(['clients', 'suppliers'], 'write'), A('cash_ledger', 'write')),

  // ── الشركاء ──────────────────────────────────────────────────────
  'partner-transactions':         R(A('partners', 'read')),
  'partner-distributions':        R(A('partners', 'read')),
  'partner-statement':            R(A('partners', 'read')),
  'partner-transaction-add':      R(A('partners', 'write')),
  // حساب صرف — قراءة وتجميع من غير أي كتابة. كانت write فتقرير الشركاء في
  // التقارير كان بيرجّع أصفار ثابتة لأي مستخدم من غير كتابة الشركاء (الشكوى:
  // «بغيّر الشهر والأرقام مش بتتغير»). التأكيد والدفع فاضلين write/cash زي ما هما.
  'partner-calculate-profits':    R(A('partners', 'read')),
  'partner-confirm-distribution': R(A('partners', 'write')),
  // صرف نصيب الشريك = حركة خزينة فعلية.
  'partner-distribution-pay':     R(A('partners', 'write'), A('cash_ledger', 'write')),
  'partner-distribution-cancel':  R(A('partners', 'delete'), A('cash_ledger', 'write')),
  // 💰 مسحوب الشريك الشهري (Migration 180)
  'partner-monthly-draw-set':     R(A('partners', 'write')),
  'partner-draws-due':            R(A('partners', 'read')),
  'partner-draws':                R(A('partners', 'read')),
  'partner-draw-pay':             R(A('partners', 'write'), A('cash_ledger', 'write')),
  'partner-draw-cancel':          R(A('partners', 'delete'), A('cash_ledger', 'write')),

  // ── المصروفات ────────────────────────────────────────────────────
  'expense-categories':         R(A('expenses', 'read')),
  'expense-recurring':          R(A('expenses', 'read')),
  'expense-category-add':       R(A('expenses', 'write')),
  'expense-category-toggle':    R(A('expenses', 'write')),
  'expense-recurring-update':   R(A('expenses', 'write')),
  'expense-recurring-generate': R(A('expenses', 'write')),

  // ── الأقساط (صفحة الأقساط ممنوحة بمورد sales في الـSPA) ───────────
  'installment-plans':     R(A('sales')),   // GET قراءة / POST تعديل
  'installment-create':    R(A('sales', 'write')),
  'installment-update':    R(A('sales', 'write')),   // تعديل عقد تقسيط
  'installment-delete':    R(A('sales', 'delete')),  // مسح عقد (requireAdmin جواه)
  'installment-due':       R(A('sales', 'read')),
  'installment-stats':     R(A('sales', 'read')),
  'installment-breakdown': R(A('sales', 'read')),

  // ── المبيعات ─────────────────────────────────────────────────────
  'pos-checkout':       R(A('sales', 'write')),
  // تغيير «البائع» على فاتورة اتعملت (الراوت نفسه بيقصرها على المدير)
  'invoice-seller':     R(A('sales', 'write')),
  'return-sale':        R(A('sales', 'write')),   // مرتجع = حركة محاسبية جديدة
  'accessory-return':   R(A('sales', 'write')),
  'edit-invoice-item':  R(A('sales', 'write')),
  'cancel-sale':        R(A('sales', 'delete')),  // إلغاء البيعة = إبطالها
  'delete-sale':        R(A('sales', 'delete')),
  'old-returns-status': R(A('sales', 'read')),
  'item-ledger':        R(A(['sales', 'purchases'], 'read')),
  // 🧾 P4 — الفاتورة المعلّقة (GET قراءة / POST تعديل). claim/pay/حدود الخصم جوّه db/held-invoices.js
  'held-invoices':      R(A('sales')),
  'GET held-settings':  R(A('sales', 'read')),
  'PUT held-settings':  R(A('settings', 'write')),   // + canEditSettings جوّه الراوت
  'POST held-settings': R(A('settings', 'write')),
  // T4 — الشراء من البائع («دفع واستلام» = purchases.write)
  'held-purchases':     R(A('purchases')),

  // ── المشتريات ────────────────────────────────────────────────────
  'purchase-add':               R(A('purchases', 'write')),
  'pos-purchase':               R(A('purchases', 'write')),
  'purchase-return':            R(A('purchases', 'write')),
  'accessory-purchase-return':  R(A('purchases', 'write')),
  'purchase-returns':           R(A('purchases', 'read')),
  'accessory-purchase-returns': R(A('purchases', 'read')),
  'accessory-purchases':        R(A('purchases', 'read')),
  'item-purchases-stats':       R(A('purchases', 'read')),
  'bulk-purchase-reverse':      R(A('purchases', 'delete')),  // + requireAdmin
  'purchase-edit':              R(A('purchases', 'write')),   // تعديل توريد أجهزة في مكانه + requireAdmin
  // 📎 صور شراء الأجهزة (بطاقة البائع — M203): بيانات حساسة، العرض لصلاحية
  //    المشتريات أو المخزون بس، والإضافة/الحذف بنفس صلاحية تسجيل التوريد.
  'GET purchase-attachments':   R(A(['purchases', 'inventory'], 'read')),
  'POST purchase-attachments':  R(A('purchases', 'write')),
  'GET purchase-invoices':      R(A(['purchases', 'accessories'], 'read')),
  'POST purchase-invoices':     R(A('accessories', 'write')),

  // ── الأجهزة والمخزون ─────────────────────────────────────────────
  'quick-add':                R(A('devices', 'write')),
  'update-device':            R(A('devices', 'write')),
  'archive-device':           R(A('devices', 'write')),
  'delete-device':            R(A('devices', 'delete')),
  'global-device-search':     R(A(['devices', 'inventory'], 'read')),
  'damaged-items':            R(A('inventory', 'read')),
  'stocktakes':               R(A('inventory')),      // POST جواه requireAdmin
  'assets-add':               R(A('accessories', 'write')),
  'meta/accessories-columns': R(A('accessories', 'read')),

  // ── الموظفين ─────────────────────────────────────────────────────
  'attendance-sessions':    R(A('employees', 'read')),
  'attendance-session-add': R(A('employees', 'write')),

  // ── الفروع (إدارية — الحراس الداخلية requireAdmin باقية) ──────────
  'branches':                R(A(['settings', 'inventory'], 'read')),
  'branches/current':        R(A(['settings', 'inventory'], 'read')),
  'branch-sync/status':      R(A('settings', 'read')),
  'sync/cloud-accuracy':     R(A('settings', 'read')),   // + requireAdmin (P1 نضّف السحابة/فروع الإدارة)
  'branches/join-token':     R(A('settings', 'write')),
  // 🔗 صفحة متابعة الصيانة: التفعيل بيسجّل المحل على الخدمة (requireAdmin جواه)
  'repair-track/enable':     R(A('settings', 'write')),
  // 🔳 QR كـSVG لإيصال استلام الصيانة — قراءة بس، مفيش بيانات
  'qr':                      R(A(['repairs', 'settings'], 'read')),
  'branches-add':            R(A('settings', 'write')),
  'branches-update':         R(A('settings', 'write')),
  'branches-delete':         R(A('settings', 'delete')),
  'branches/join':           R(A('settings', 'write')),
  'branches/join-code':      R(A('settings', 'write')),
  'branches/join-preview':   R(A('settings', 'write')),
  'branches/join-by-code':   R(A('settings', 'write')),
  'branches/set-device':     R(A('settings', 'write')),
  'branches/set-sync-token': R(A('settings', 'write')),
  'branch-sync/now':         R(A('settings', 'write')),
  'branch-scope':            R(A('settings', 'write')),   // POST: تغيير نطاق العرض

  // ── تحويلات الفروع (صفحتها ممنوحة بمورد inventory في الـSPA) ──────
  'branch-transfers/my-warehouses': R(A('inventory', 'read')),
  'branch-transfers/items':         R(A('inventory', 'read')),
  'branch-transfers/incoming':      R(A('inventory', 'read')),
  'branch-transfers/in-transit':    R(A('inventory', 'read')),
  'branch-transfers/send':          R(A('inventory', 'write')),
  // ── بحث وطلبات البضاعة بين الفروع (نفس مورد الصفحة) ────────────────
  'branch-search':                  R(A('inventory', 'read')),
  'branch-requests/create':         R(A('inventory', 'write')),
  'branch-requests/outgoing':       R(A('inventory', 'read')),
  'branch-requests/incoming':       R(A('inventory', 'read')),
  'branch-requests/incoming-count': R(A('inventory', 'read')),

  // ── إعدادات وبنية تحتية (كلها محروسة بـrequireAdmin جوه الراوت) ───
  'barcode-config':    R(A('settings', 'read')),
  'invoice-counters':  R(A('settings', 'read')),
  'shop-email/snooze': R(A('settings', 'write')),
  'integrity-check':   R(A('settings', 'read')),
  'fix-old-returns':   R(A('settings', 'write')),
  'audit-log':         R(A('users', 'read')),
  'sessions':          R(A('users', 'read')),
  'session-terminate': R(A('users', 'write'))
};

// بادئات المسارات الديناميكية (route.startsWith) — الترتيب مهم:
// أول تطابق هو المعتمد، فالأطول والأخص لازم يجي الأول.
const ROUTE_AUTHZ_PREFIX = [
  { prefix: 'attendance-session-update/',  entry: R(A('employees', 'write')) },
  { prefix: 'attendance-session-delete/',  entry: R(A('employees', 'delete')) },
  { prefix: 'safe-transaction-templates/', entry: R(A('cash_ledger')) },
  { prefix: 'branch-transfers/', entry: R(A('inventory', 'write')) },  // .../receive
  { prefix: 'branch-requests/',  entry: R(A('inventory', 'write')) },  // .../cancel .../decline
  { prefix: 'invoice-counters/', entry: R(A('settings', 'write')) },
  { prefix: 'barcode-config/',   entry: R(A('settings', 'write')) },
  { prefix: 'invoice-by-code/',  entry: R(A('sales', 'read')) },
  { prefix: 'held-invoices/',    entry: R(A('sales')) },      // P4: :id/claim|cancel|lines… (الفعل من الـmethod)
  { prefix: 'held-purchases/',   entry: R(A('purchases')) },  // P4 T4
  { prefix: 'return-lookup/',    entry: R(A('sales', 'read')) },
  { prefix: 'check-imei/',       entry: R(A(['devices', 'inventory', 'purchases', 'blacklist'], 'read')) },
  { prefix: 'device/',           entry: R(A('devices', 'delete')) }
];

// ═══════════════════════════════════════════════════════════════════
// مسارات لا تمر بالحارس المركزي (PRE-GATE) — لها حراسها الخاصة
// ═══════════════════════════════════════════════════════════════════
// دي بتتعالج في db.js **قبل** requirePermission، وكل واحد فيها بيستدعي
// requireAuth/requireAdmin بنفسه أو بيقع قبل تسجيل الدخول أصلاً (ترخيص،
// إعداد أولي، استعادة نسخة، اكتشاف الشبكة). موجودة هنا صراحةً عشان أداة
// الفحص تعرف إنها استثناء مقصود مش خدمة منسية.
const PRE_GATE_ROUTES = new Set([
  // الترخيص والتجربة — قبل/حول تسجيل الدخول
  'license', 'license/', 'license/activate', 'license/machine-id', 'license/status',
  'license/start-trial', 'license/trial-status', 'license/transfer',
  'license/transfer-info', 'license/check-user-limit', 'license/addons',
  // الإعداد الأولي والدخول واستعادة النسخة السحابية
  'restore/claim', 'restore/cloud-list', 'restore/download', 'restore/status',
  'restore/cancel', 'restore/reset-request', 'restore/reset-confirm',
  // استرجاع المالك (قبل البوابة عمداً — خنق محلي + audit جوه الراوت)
  'auth/owner-login', 'auth/owner-reset/request', 'auth/owner-reset/verify',
  'auth/owner-reset/apply',
  // النسخ الاحتياطي وحذف البيانات — requireAdmin جوه الراوت
  'create-backup', 'backup-history', 'cloud-backup/status', 'cloud-backup/upload-now',
  'clear-all-data', 'system-info',
  // الشبكة المحلية وربط الأجهزة الفرعية والمزامنة والأقفال
  'api/network/client-info', 'api/network/connected-clients', 'api/network/register-client',
  'api/network/client-heartbeat', 'api/network/rename-client', 'api/network/remove-client',
  'api/network/block-client', 'api/network/pairing-pin', 'api/network/pairing-pin/regenerate',
  'api/network/local-ips', 'api/network/current-config', 'api/network/configure',
  'api/network/test-connection', 'api/network/ping', 'api/network/discover',
  'api/sync/check', 'api/sync/timestamps',
  'api/lock/acquire', 'api/lock/release', 'api/lock/check', 'api/lock/list'
]);

function normalizeAction(actionOrMethod) {
  if (['read', 'write', 'delete'].includes(actionOrMethod)) return actionOrMethod;
  if (actionOrMethod === 'GET') return 'read';
  if (actionOrMethod === 'POST' || actionOrMethod === 'PUT' || actionOrMethod === 'PATCH') return 'write';
  if (actionOrMethod === 'DELETE') return 'delete';
  return null;
}

// بيرجّع مدخل السجل الصريح للمسار (مع مراعاة الـmethod)، أو null.
function getRouteAuthz(route, method) {
  const m = typeof method === 'string' ? method.toUpperCase() : '';
  if (m && ROUTE_AUTHZ[m + ' ' + route]) return ROUTE_AUTHZ[m + ' ' + route];
  if (ROUTE_AUTHZ[route]) return ROUTE_AUTHZ[route];
  for (const item of ROUTE_AUTHZ_PREFIX) {
    if (!route.startsWith(item.prefix)) continue;
    if (item.method && item.method !== m) continue;
    return item.entry;
  }
  // بدون method (أدوات الفحص/getResourceFromRoute): أي مدخل مفتاحه
  // 'METHOD route' يكفي لإثبات إن المسار مصنَّف.
  if (!m) {
    for (const verb of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      if (ROUTE_AUTHZ[verb + ' ' + route]) return ROUTE_AUTHZ[verb + ' ' + route];
    }
  }
  return null;
}

// ═══════════════════════════════════════════��═══════════════════════
function getResourceFromRoute(route) {
  // السجل الصريح أولاً — أدق من خريطة البوادئ ومفيهوش تخمين.
  const authz = getRouteAuthz(route);
  if (authz) {
    if (authz.session) return 'session';
    if (authz.requires && authz.requires[0]) return authz.requires[0].res[0];
  }
  if (route.startsWith('users')) return 'users';
  if (route.startsWith('devices')) return 'devices';
  if (route === 'device-brands') return 'devices';
  if (route.startsWith('device-history')) return 'devices';
  if (route.startsWith('accessory-history')) return 'accessories';
  if (route.startsWith('repair-part-history')) return 'repair_parts';
  // بحث «تاريخ منتج» في التقارير — بيدور في الأجهزة والإكسسوار وقطع الغيار
  if (route === 'product-search') return 'inventory';
  if (route.startsWith('sales')) return 'sales';
  if (route.startsWith('purchases')) return 'purchases';
  if (route.startsWith('buy-device-from-customer')) return 'purchases';
  if (route.startsWith('trade-in-device')) return 'purchases';
  if (route.startsWith('cash_ledger')) return 'cash_ledger';
  if (route.startsWith('cash-ledger')) return 'cash_ledger';
  if (route.startsWith('client-statement')) return 'clients';
  if (route.startsWith('client-recent')) return 'clients';
  if (route.startsWith('clients')) return 'clients';
  if (route.startsWith('suppliers')) return 'suppliers';
  if (route.startsWith('partners')) return 'partners';
  if (route.startsWith('expenses')) return 'expenses';
  if (route.startsWith('inventory')) return 'inventory';
  if (route.startsWith('warehouses')) return 'warehouses';
  if (route.startsWith('accessories')) return 'accessories';
  if (route.startsWith('warehouse-items')) return 'warehouses';
  if (route.startsWith('accessory-movements')) return 'accessories';
  if (route.startsWith('warehouse-movements')) return 'warehouses';
  if (route.startsWith('warehouse-transfers')) return 'warehouses';
  if (route.startsWith('sell')) return 'sales';
  if (route.startsWith('invoices')) return 'sales';
  if (route.startsWith('invoice-number')) return 'sales';
  if (route.startsWith('invoice/')) return 'sales';
  if (route.startsWith('return-invoice')) return 'sales';
  if (route.startsWith('accessory-sale')) return 'sales';
  // قاعدة العملاء وحملات واتساب التسويقية — resource مستقل (admin افتراضياً،
  // مش موجود في matrix الكاشير/الفيوور، وقابل للمنح بصلاحيات مخصصة)
  if (route === 'marketing-audience' || route.startsWith('wa-campaign')) return 'marketing';
  // أسماء الموظفين النشطين (id+name بس) — للكاشير في مودال سلفة الدرج
  // ⚠️ لازم قبل قاعدة employee العامة (employees-basic بتبدأ بـ employee برضه)
  if (route === 'employees-basic') return 'cash_ledger';
  // سلفة موظف من الدرج — عملية درج بيعملها الكاشير (فيها admin_override للكاب أصلاً)
  if (route.startsWith('drawer-employee-advance')) return 'cash_ledger';
  // إدارة الموظفين الكاملة (مرتبات/عمولات/سلف) — admin افتراضياً، وقابلة للمنح بصلاحيات مخصصة
  if (route.startsWith('employee')) return 'employees';
  // تقارير العمولات (فنيين/بائعين) — بتتستخدم جوه صفحة الموظفين بس
  if (route === 'technician-commissions' || route === 'sales-commissions') return 'employees';
  if (route.startsWith('drawer-wallets')) return 'cash_ledger';
  if (route === 'drawer-guard-balance') return 'cash_ledger';
  if (route.startsWith('wallet-balance')) return 'cash_ledger';
  if (route.startsWith('payment-wallets')) return 'cash_ledger';
  if (route.startsWith('main-safe')) return 'cash_ledger';
  if (route.startsWith('safe-to-drawer')) return 'cash_ledger';
  if (route.startsWith('money-transfer')) return 'cash_ledger';
  // صفحة التحويلات المستقلة لها مورد صلاحية واحد. لا نستخدم transfer- كقاعدة
  // عامة لأن transfer-to-cash-drawer عملية خزينة وليست جزءاً من هذه الصفحة.
  if (route.startsWith('transfer-wallet')) return 'transfers';
  if (route === 'transfer-create' || route === 'transfer-delete' || route === 'transfer-breakdown') return 'transfers';
  if (route.startsWith('transfers-')) return 'transfers';
  if (route.startsWith('wallet-sms')) return 'transfers';
  if (route.startsWith('shift-close')) return 'cash_ledger';
  if (route.startsWith('shift-closings')) return 'cash_ledger';
  if (route === 'cash-balance') return 'cash_ledger';
  if (route === 'check-cash-balance') return 'cash_ledger';
  if (route.startsWith('current-user')) return 'dashboard';
  if (route === 'dashboard') return 'dashboard';
  if (route === 'update-status') return 'dashboard';
  // جلسة واتساب نفسها تعمل على السيرفر فقط. الأجهزة الفرعية تقرأ حالتها
  // كجزء من حالة التطبيق، بينما إدخال رسالة للطابور عملية بيع فعلية.
  if (route === 'wa-status') return 'dashboard';
  if (route === 'wa-enqueue') return 'sales';
  if (route === 'analytics') return 'analytics';
  if (route === 'reports') return 'reports';
  if (route.startsWith('blacklist')) return 'blacklist';
  if (route.startsWith('reminders')) return 'reminders';
  if (route === 'login' || route === 'logout' || route.startsWith('auth/')) return 'auth';
  if (route.startsWith('setup/')) return 'setup';
  if (route.startsWith('settings')) return 'settings';
  if (route.startsWith('repairs')) return 'repairs';
  if (route.startsWith('repair-part')) return 'repairs';
  if (route.startsWith('repair-parts-sales')) return 'repairs';
  // ⭐ نقاط الولاء: الاستبدال جزء من البيع (الكاشير يعمله)، والتسوية اليدوية
  //    للمدير بس، والعرض مع بيانات العميل
  if (route === 'loyalty-redeem') return 'sales';
  if (route === 'loyalty-adjust') return 'settings';
  if (route.startsWith('loyalty')) return 'clients';

  return 'unknown';
}

// ═══════���═══════════════════════════════���═══════════════════════════
// PERMISSION CHECKER
// ═══���═══════════════════════════════════════════════════════════════
function hasPermission(sessionOrRole, resource, action) {
  const role = typeof sessionOrRole === 'string' ? sessionOrRole : sessionOrRole?.role;
  const permissions = typeof sessionOrRole === 'object' ? sessionOrRole?.permissions : null;

  if (role === 'admin') return true;

  if (permissions && permissions.resources) {
    if (permissions.resources['*']) return permissions.resources['*'][action] === true;
    const resPerms = permissions.resources[resource];
    if (!resPerms) return false;
    return resPerms[action] === true;
  }

  const perms = PERMISSIONS[role];
  if (!perms) return false;
  const allowedResources = perms[action];
  if (!allowedResources) return false;
  if (allowedResources.includes('*')) return true;
  return allowedResources.includes(resource);
}

// ═════���═══════════════════════════════���═════════════════════════════
// MIDDLEWARE: Authentication & Authorization
// ══��══════════════��════════════════════════════���════════════════════
function requireAuth(req, route) {
  if (route === 'login' || route === 'auth/login' || route.startsWith('setup/') || route === 'users/active') {
    return { authorized: true };
  }

  const session = getSessionFromRequest(req);

  if (!session) {
    return {
      authorized: false,
      error: 'غير مصرح - يرجى تس��يل الدخول',
      code: 401
    };
  }

  const db = ctx.getDb();
  const user = db.prepare(`SELECT is_active, role FROM users WHERE id = ?`).get(session.userId);

  if (!user || !user.is_active) {
    ctx.activeSessions.delete(req.headers.get('x-session-id'));
    return {
      authorized: false,
      error: '��لحساب غير نشط أو محذوف',
      code: 403
    };
  }

  return { authorized: true, session };
}

const ACTION_LABEL = { read: 'القراءة', write: 'التعديل', delete: 'الحذف' };

function denied(action, resource, reason, ctxInfo) {
  if (ctx.IS_DEBUG) {
    console.warn('[AUTHZ] denied', JSON.stringify({ ...ctxInfo, resource, action, reason }));
  }
  return {
    authorized: false,
    error: `ليس لديك صلاحية ${ACTION_LABEL[action] || action} لـ ${resource}`,
    code: 403,
    reason
  };
}

function requirePermission(session, route, actionOrMethod) {
  const action = normalizeAction(actionOrMethod);
  if (!action) {
    return { authorized: false, error: 'عملية غير مدعومة', code: 405 };
  }

  // الـmethod بيفرق في السجل (نفس المسار ممكن يكون قراءة بـGET وتعديل بـPOST).
  const method = ['read', 'write', 'delete'].includes(actionOrMethod) ? null : actionOrMethod;
  const authz = getRouteAuthz(route, method);
  const info = { route, method: actionOrMethod, user: session?.username, role: session?.role };

  if (authz) {
    // مسار مرتبط بالجلسة نفسها (requireAuth اتنفّذ قبل كده) — مفيش مورد.
    if (authz.session) return { authorized: true };

    for (const clause of authz.requires) {
      const need = clause.action || action;
      const ok = clause.res.some(r => hasPermission(session, r, need));
      if (!ok) return denied(need, clause.res.join('/'), 'registry_clause', info);
    }
    return { authorized: true };
  }

  const resource = getResourceFromRoute(route);

  // مسار تشغيلي بلا تصنيف = ثغرة تغطية، مش «مرفوض بهدوء». المدير بيعدّي
  // (hasPermission بترجّع true) فمحدش بيلاحظ، والمستخدم المحدود بياخد 403
  // على صفحة ممنوحة له. بنسجّله تحذير مستقل عشان يبان بدل ما يفضل صامت.
  // ⚠️ بنفضل نرفض بنفس المنطق القديم — الترقية هنا في الرؤية مش في السلوك.
  if (resource === 'unknown') {
    console.warn(`[AUTHZ] ⚠️ مسار غير مصنّف: ${actionOrMethod} ${route} — أضِفه لـ ROUTE_AUTHZ في db/middleware.js`);
  }

  if (!hasPermission(session, resource, action)) {
    return denied(action, resource === 'unknown' ? 'هذه الخدمة' : resource,
      resource === 'unknown' ? 'unmapped_route' : 'resource_denied', info);
  }

  return { authorized: true };
}

// ═══════════════════════════════════════════════════════════════════
// حارس مركّب لحسابات العملاء/الموردين
// ═══════════════════════════════════════════════════════════════════
// الحارس المركزي بيشتغل قبل قراءة جسم الطلب، فما بيعرفش الحركة على عميل
// ولا مورد. الراوت بينده على ده بعد ما يقرأ account_type عشان صاحب صلاحية
// العملاء ما يقدرش يعدّل مورد والعكس. `needsCash` بيتحط لما الحركة بتحرّك
// فلوس فعلية (قبض/صرف) فتلزم صلاحية الخزينة كمان.
function requireAccountPermission(session, accountType, action, options = {}) {
  const resource = accountType === 'supplier' ? 'suppliers' : 'clients';
  if (!hasPermission(session, resource, action)) {
    return denied(action, resource, 'account_type_mismatch', {
      accountType, user: session?.username, role: session?.role
    });
  }
  if (options.needsCash && !hasPermission(session, 'cash_ledger', 'write')) {
    return denied('write', 'cash_ledger', 'account_cash_required', {
      accountType, user: session?.username, role: session?.role
    });
  }
  return { authorized: true };
}

function requireAdmin(session) {
  if (session.role !== 'admin') {
    return {
      authorized: false,
      error: 'هذه العملية مخصصة للمديرين فقط',
      code: 403
    };
  }
  return { authorized: true };
}

// ═══════════════════════════════════════════════════════════════════
// USER PERMISSIONS  —  الترقية التدريجية للمستخدمين المحفوظين
// ═══════════════════════════════════════════════════════════════════
// إصدار بنية permissions_json. كل ما يتضاف مورد جديد لصفحة موجودة، المستخدم
// القديم بتبقى عنده الصفحة من غير الم��رد فتتقفل في وشه. الترقية بتمنح
// **قراءة فقط** لمورد الصفحة الأساسي، وعمرها ما بتمنح تعديل ولا حذف.
const PERMISSIONS_SCHEMA_VERSION = 2;

// خريطة الصفحة → موردها الأساسي. لازم تفضل متطابقة مع
// ELOS_PERMISSION_ROUTE_MAP في renderer/spa/app.js (فيه اختبار بيقارنهم).
const PAGE_PRIMARY_RESOURCE = {
  'index.html':      'dashboard',
  'pos.html':        'sales',
  'inventory.html':  'inventory',
  'sales.html':      'sales',
  'purchases.html':  'purchases',
  'clients.html':    'clients',
  'suppliers.html':  'suppliers',
  'cash.html':       'cash_ledger',
  'employees.html':  'employees',
  'users.html':      'users',
  'partners.html':   'partners',
  'reports.html':    'reports',
  'settings.html':   'settings',
  'reminders.html':  'reminders',
  'repairs.html':    'repairs',
  'transfers.html':  'transfers'
};

// ترقية غير مدمّرة: بتشتغل على نسخة في الذاكرة عند كل قراءة، ما بتكتبش على
// القرص. حفظها الفعلي بيحصل لما المدير يحفظ المستخدم من شاشة الصلاحيات.
function upgradePermissions(parsed) {
  const perms = { ...parsed, resources: { ...(parsed.resources || {}) } };
  if (perms.resources['*']) {
    perms.schemaVersion = PERMISSIONS_SCHEMA_VERSION;
    return perms;
  }

  for (const page of perms.pages || []) {
    const res = PAGE_PRIMARY_RESOURCE[page];
    if (!res || perms.resources[res]) continue;
    perms.resources[res] = { read: true, write: false, delete: false };
  }

  perms.schemaVersion = PERMISSIONS_SCHEMA_VERSION;
  return perms;
}

function getUserPermissions(userId, role) {
  if (role === 'admin') return DEFAULT_ROLE_TEMPLATES.admin;

  try {
    const db = ctx.getDb();
    const row = db.prepare('SELECT permissions_json FROM user_permissions WHERE user_id = ?').get(userId);
    if (row && row.permissions_json) {
      const parsed = JSON.parse(row.permissions_json);
      if (parsed.pages && parsed.resources && parsed.capabilities) {
        return upgradePermissions(parsed);
      }
    }
  } catch (e) {
    console.error('[PERMISSIONS] Error reading custom permissions for user', userId, e.message);
  }

  return DEFAULT_ROLE_TEMPLATES[role] || DEFAULT_ROLE_TEMPLATES.viewer;
}

// ═══════════════════════════════════��════════════════��══════════════
// AUDIT LOG
// ═══��════════════════════════════════════════════════���══════════════
function logAudit(action, details, userId = null) {
  try {
    const db = ctx.getDb();
    db.prepare(`
      INSERT INTO audit_log(action, details, user_id)
      VALUES (?, ?, ?)
    `).run(action, JSON.stringify(details), userId);
    console.log('[AUDIT]', action, details);
  } catch (e) {
    console.error('[AUDIT] Failed to log:', e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════
// شاهد حذف للسحابة (Migration 79)
// ═══════════════════════════════════════════════════════════════════
// الرفع للموبايل upsert — الحذف المحلي **مابيوصلش** السحابة إلا بشاهد في
// `pending_supabase_deletes`. حذف الأجهزة كان من غير شاهد، فكل جهاز اتمسح
// من المخزون فضل على التليفون «في المخزون» للأبد (J.Tech: 76 جهاز شبح،
// سبتمبر 2026). بتتنادى **جوه** نفس الـtransaction بتاعة الحذف.
function queueCloudDelete(cloudTable, localId, db) {
  try {
    const d = db || ctx.getDb();
    d.prepare(`INSERT OR IGNORE INTO pending_supabase_deletes (table_name, local_id) VALUES (?, ?)`)
      .run(cloudTable, localId);
  } catch (_) { /* قاعدة قبل M79 */ }
}

// ════════════════════════════════════════════��══════════════════════
// REPAIR PERIOD CHECKS
// ═══��═══════════════════════════════════════════════════��═══════════
// 🔴🔒 التقفيلة اللي بتقفل يوم الصيانة لازم تبقى **تقفيلة فرعك**.
//    من غير الشرط ده الجدول مشترك بين الفروع، فـ:
//      • تقفيلة الرئيسي كانت بتقفل يوم فرع طنطا وهو لسه شغّال — تعديل
//        ودفعات التذاكر بتترفض عنده بدون سبب ظاهر.
//      • والعكس: تقفيلة الفرع كانت بتقفل يوم الرئيسي.
//    نفس عيلة عيب نافذة تقفيل الشفت (اللي طلعت منه الـ13,000).
//    ⚠️ حارس — مايتبعش نطاق العرض: لو الإدارة بصّت على «كل الفروع»
//    مايصحّش القفل يتحسب من فرع تاني.
//    (نفس اختصار `MINE` بتاع db/wallet-guard.js — والأداة بتتعرّف عليه)
const MINE = (alias) => `${alias ? alias + '.' : ''}branch_id = ${Number(ctx.currentBranchId())}`;

function isRepairPeriodClosed(datetime) {
  try {
    if (!datetime) return false;
    const db = ctx.getDb();
    const closing = db.prepare(`
      SELECT id FROM repair_day_closings
      WHERE closed_at >= ? AND (reopened_at IS NULL OR reopened_at = '')
        AND ${MINE('')}
      LIMIT 1
    `).get(datetime);
    return !!closing;
  } catch (e) {
    return false;
  }
}

function isRepairDayClosed(date) {
  try {
    const db = ctx.getDb();
    const closing = db.prepare(`
      SELECT id FROM repair_day_closings
      WHERE closing_date = ? AND (reopened_at IS NULL OR reopened_at = '')
        AND ${MINE('')}
    `).get(date);
    return !!closing;
  } catch (e) {
    return false;
  }
}

function checkRepairTicketLock(ticket, session) {
  if (session && session.role === 'admin') {
    return null;
  }

  const finalStatuses = ['delivered', 'cancelled'];
  if (!finalStatuses.includes(ticket.status)) {
    return null;
  }

  const ticketDatetime = ticket.delivered_at || ticket.created_at || null;

  if (ticketDatetime && isRepairPeriodClosed(ticketDatetime)) {
    // 🧭 الرسالة بتقول **البديل** مش الرفض وبس.
    //    التقفيل بيجمّد لقطة أرقام اليوم (إيراد · تحصيل · صافي ربح)، فتعديل
    //    تذكرة جواه بيخلّي التذكرة تقول رقم واللقطة تقول رقم تاني — وكل
    //    تقرير بيقرا من اللقطة يبقى بيكدب. القاعدة المحاسبية: ماتعدّلش
    //    فترة مقفولة، سجّل التصحيح في الفترة المفتوحة.
    //    الرسالة القديمة كانت «لا يمكن التعديل» وبس، فالموظف يقف ويتصل
    //    بالدعم وهو قدامه تلات مسارات جاهزة.
    return 'فترة الصيانة اللي فيها التذكرة دي مقفولة، فالتعديل عليها هيخالف ' +
           'أرقام التقفيلة. البدائل: لزيادة المبلغ اعمل «تذكرة تعديل» ' +
           '(بتتسجّل بتاريخ النهاردة وبتشيل الفرق بس) · ولرد فلوس للعميل ' +
           'سجّل «استرداد» من التذكرة · ولو التقفيلة نفسها فيها غلط، ' +
           'الأدمن يقدر يعيد فتح اليوم.';
  }

  return null;
}

// ═════════════��═════════════════════════════��═══════════════════════
// RATE LIMITING
// ══���════════════════��═════════════════════���═════════════════════════
const rateLimitStore = new Map();

function checkRateLimit(sessionId, route, limits = {}) {
  const {
    maxRequests = 100,
    windowMs = 60000,
    criticalRoutes = ['sell', 'return-sale', 'delete-sale']
  } = limits;

  const isCritical = criticalRoutes.includes(route);
  const actualMaxRequests = isCritical ? Math.floor(maxRequests / 2) : maxRequests;
  const actualWindowMs = isCritical ? Math.floor(windowMs / 2) : windowMs;

  const now = Date.now();
  const key = sessionId || 'anonymous';

  let record = rateLimitStore.get(key);

  if (!record || now > record.resetTime) {
    record = {
      count: 0,
      resetTime: now + actualWindowMs
    };
    rateLimitStore.set(key, record);
  }

  if (record.count >= actualMaxRequests) {
    const retryAfter = Math.ceil((record.resetTime - now) / 1000);
    return {
      allowed: false,
      retryAfter,
      message: `تم تجاوز الحد المسموح. يرجى المحاولة بعد ${retryAfter} ثانية`
    };
  }

  record.count++;
  rateLimitStore.set(key, record);

  if (rateLimitStore.size > 100) {
    for (const [k, v] of rateLimitStore.entries()) {
      if (now > v.resetTime) {
        rateLimitStore.delete(k);
      }
    }
  }

  return { allowed: true };
}

// تنظيف دوري لـ Rate Limit Store كل 5 دقائق
setInterval(() => {
  const now = Date.now();
  let cleaned = 0;
  for (const [k, v] of rateLimitStore.entries()) {
    if (now > v.resetTime) {
      rateLimitStore.delete(k);
      cleaned++;
    }
  }
  if (cleaned > 0 && ctx.IS_DEBUG) {
    console.log(`[RATE-LIMIT] Cleaned ${cleaned} expired entries`);
  }
}, 5 * 60 * 1000);

// ═══════════════��═══════════════════════════════════════════════════
// WALLET HELPERS
// ��═══════════════════════════════════════════════════��══════════════
// 🔒 محفظة **فرعك** الافتراضية. كل فرع له محافظه، فمن غير الشرط ده
//    الدالة ممكن ترجّع محفظة الرئيسي وفلوس الفرع تروح لخزنة غيره.
//    (مش متنادية في الشجرة الحالية — بس اتظبطت عشان ماتبقاش لغم لأول
//    واحد يوصّلها.)
function getWalletIdFromType(walletType) {
  if (!walletType) return null;
  const db = ctx.getDb();
  const wallet = db.prepare(`
    SELECT id FROM payment_wallets
    WHERE type = ? AND is_default = 1 AND is_active = 1
      AND ${MINE('')}
    LIMIT 1
  `).get(walletType);
  return wallet ? wallet.id : null;
}

function getWalletTypeFromId(walletId) {
  if (!walletId) return 'cash';
  const db = ctx.getDb();
  const wallet = db.prepare(`SELECT type FROM payment_wallets WHERE id = ?`).get(walletId);
  return wallet ? wallet.type : 'cash';
}

module.exports = {
  // Session
  generateSessionId, cleanupExpiredSessions, getSessionFromRequest, invalidateUserSessions,
  isViewerRequest,
  MAX_SESSION_AGE, SESSION_TIMEOUT,
  // Sync tracking
  markTableModified, getLastModifiedTimestamps, hasUpdates, autoMarkModified,
  SYNC_TABLES, ROUTE_TO_TABLE, tableLastModified,
  // Permissions
  PERMISSIONS, DEFAULT_ROLE_TEMPLATES,
  getResourceFromRoute, hasPermission,
  requireAuth, requirePermission, requireAdmin, requireAccountPermission,
  getUserPermissions,
  // Route authorization registry (يستخدمها tools/audit-permission-routes.js)
  ROUTE_AUTHZ, ROUTE_AUTHZ_PREFIX, PRE_GATE_ROUTES, getRouteAuthz, normalizeAction,
  PAGE_PRIMARY_RESOURCE, upgradePermissions, PERMISSIONS_SCHEMA_VERSION,
  // Audit
  logAudit, queueCloudDelete,
  // Repair checks
  isRepairPeriodClosed, isRepairDayClosed, checkRepairTicketLock,
  // Rate limiting
  checkRateLimit, rateLimitStore,
  // Wallet helpers
  getWalletIdFromType, getWalletTypeFromId
};

