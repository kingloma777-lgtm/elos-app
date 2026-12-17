'use strict';

const { app, BrowserWindow, ipcMain, session, shell, protocol, safeStorage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const { AppDatabase } = require('../db');
const { DbError } = require('../db/errors');
const { SliceBackend } = require('../backend/slice');
const { ReturnBackend } = require('../backend/returns');
const { DeviceBackend } = require('../backend/devices');
const { ClientBackend } = require('../backend/clients');
const { AccessoryBackend } = require('../backend/accessories');
const { DeviceGuardBackend } = require('../backend/device-guard');
const { RepairPartBackend } = require('../backend/repair-parts');
const { SettingsBackend } = require('../backend/settings');
const { InventorySkuBackend } = require('../backend/inventory-sku');
const { PurchaseReturnBackend } = require('../backend/purchase-returns');
const { AccessoryReturnBackend } = require('../backend/accessory-return');
const { WarehouseBackend } = require('../backend/warehouses');
const { BranchBackend, BranchRequestBackend } = require('../backend/branches');
const { BranchTransferBackend } = require('../backend/branch-transfers');
const { SupplierBackend } = require('../backend/suppliers');
const { EmployeeBackend } = require('../backend/employees');
const { StocktakeBackend } = require('../backend/stocktakes');
const { DebtorBackend } = require('../backend/debtors');
const { SafeBackend } = require('../backend/safe');
const { PaymentWalletBackend } = require('../backend/payment-wallets');
const { SafeReportBackend } = require('../backend/safe-report');
const { ShiftCloseBackend } = require('../backend/shift-close');
const { DrawerBackend } = require('../backend/drawer');
const { PartnerBackend } = require('../backend/partners');
const { InstallmentBackend } = require('../backend/installments');
const { ExpensesBackend } = require('../backend/expenses');
const { PurchasesBackend } = require('../backend/purchases');
const { TransfersBackend } = require('../backend/transfers');
const { SalesOpsBackend } = require('../backend/sales-ops');
const { ReportsOpsBackend } = require('../backend/reports-ops');
const { MiscOpsBackend } = require('../backend/misc-ops');
const { SalesLedgerBackend } = require('../backend/sales-ledger');
const { HeldInvoicesBackend } = require('../backend/held-invoices');
const { HeldPurchasesBackend } = require('../backend/held-purchases');
const { PosCheckoutBackend } = require('../backend/pos-checkout');
const { RepairBackend } = require('../backend/repairs');
const { InventoryBackend } = require('../backend/inventory');
const { DayBackend } = require('../backend/day');
const { CHANNELS, registerIpc } = require('./ipc');
const { registerPrintIpc, createRawPrint } = require('./print');
const { createElosDb } = require('./elos-db');
const { createViews } = require('./db-views');
const { createAuth, seedDemoUsers } = require('./auth');
const { createLicence } = require('./licence');
const { createAppUpdater } = require('./updater');
const backupSchedule = require('./backup-schedule');
const backupArchive = require('./backup-archive');
const backupRestore = require('./backup-restore');
const { createHub } = require('./hub');
const { allowLocalScheme } = require('./licence-page');
const { scrubBrand, TEMO_ICON_SVG, fixVendorRuntime } = require('./brand-scrub');
const { createPasswordReset, registerPasswordResetIpc } = require('./password-reset');
const { createDeviceMode } = require('../device-mode');
const { createLanService } = require('../net/service');
const { isPrivateIpv4 } = require('../net/discover');
const { registerBridgeIpc: registerLanBridgeIpc } = require('./bridge-ipc');
const { applyPendingRestore } = require('./restore-pending');

const SMOKE = process.argv.includes('--smoke');
const CAPTURE_IDX = process.argv.indexOf('--capture');
const CAPTURE = CAPTURE_IDX >= 0 ? process.argv[CAPTURE_IDX + 1] : null;
// التقاط فقط: معرّف جلسة يُحقن بعد التحميل للوصول إلى الشِل وتصويره.
const CAPTURE_LOGIN_IDX = process.argv.indexOf('--capture-login');
const CAPTURE_LOGIN = CAPTURE_LOGIN_IDX >= 0 ? process.argv[CAPTURE_LOGIN_IDX + 1] : null;
// التقاط فقط: الصفحة التي تُفتح بعد حقن الجلسة (افتراضيًا app.html).
// لقطة شاشة واحدة لصفحة بعينها — للتحقق البصري، لا شيء منها في المنتج.
const CAPTURE_PAGE_IDX = process.argv.indexOf('--capture-page');
const CAPTURE_PAGE = CAPTURE_PAGE_IDX >= 0 ? process.argv[CAPTURE_PAGE_IDX + 1] : null;
const P9_IDX = process.argv.indexOf('--phase9');
const P9_DIR = P9_IDX >= 0 ? process.argv[P9_IDX + 1] : null;
const P13_IDX = process.argv.indexOf('--phase13');
const P13_DIR = P13_IDX >= 0 ? process.argv[P13_IDX + 1] : null;
const P15_IDX = process.argv.indexOf('--phase15');
const P15_DIR = P15_IDX >= 0 ? process.argv[P15_IDX + 1] : null;
const SIZE_IDX = process.argv.indexOf('--size');
const SIZE = SIZE_IDX >= 0 ? String(process.argv[SIZE_IDX + 1] || '').split('x') : null;
// مفتاح إثبات: يُطفئ جسر الإطار، فتعود الفجوة كما كانت — يُستخدم في t76
// لإثبات «قبل» بجانب «بعد» على نفس الشيفرة.
const NO_FRAME_BRIDGE = process.argv.includes('--no-frame-bridge');

// ══════════════════════════════════════════════════════════════════
// نسخة واحدة لكل تثبيت.
//
// ليس تجميلًا: كل نسخة تفتح `elos.db` نفسه. WAL يمنع التلف، لكنه لا يمنع
// بيعين متزامنين — كاشيران على نفس الجهاز يقرآن نفس الرصيد فيبيعان منه
// مرتين. ولا يمنع نسختين تلعبان دور Host لاحقًا على نفس القاعدة.
//
// الخاسر يخرج **قبل** `whenReady`، فلا يفتح قاعدة ولا يشغّل خدمة ولا
// يلمس ملفًا. والرابح يستقبل الحدث فيعيد نافذته إلى المقدمة.
// ══════════════════════════════════════════════════════════════════
const HAS_SINGLE_INSTANCE = app.requestSingleInstanceLock();
if (!HAS_SINGLE_INSTANCE) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
}

/**
 * بروتوكولان، لا شبكة:
 *
 *   app://elos/…    → src/renderer (شجرتهم، بايتًا ببايت)
 *   app://assets/…  → src/assets (خط Tajawal وحده، وهو لنا لا لهم)
 *   elos-db://<r>   → شريحتنا الخلفية عبر main/elos-db.js
 *
 * السبب في الأول: `fetch` على file:// ممنوع في Chromium، وشبكتنا مغلقة.
 * والسبب في الثالث: ريندررهم لا يتكلّم IPC في البيانات — يبني
 * `fetch('elos-db://clients')` وينتظر JSON. فالمسار هو سطحهم الحقيقي.
 */
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');
const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const OWNED_UI_DIR = path.join(__dirname, '..', 'owned-ui');
const APP_ORIGIN = 'app://elos';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  {
    scheme: 'elos-db',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * ورقة الخطوط المحلية. `app.html:26` يطلب من Google:
 *   family=Tajawal:wght@400;500;700;800;900
 * لا نعدّل ملفهم، ولا نسمح بالشبكة — بل نعترض الطلب ونردّ ورقةً تُعلن نفس
 * العائلة بنفس الأوزان، وملفاتها من src/assets/fonts. النتيجة على الشاشة
 * هي نفسها التي كانت ستصل من Google، والمصدر قرص لا إنترنت.
 */
function fontsCss() {
  const weights = [400, 500, 700, 800, 900];
  const faces = [];
  for (const w of weights) {
    for (const [subset, range] of [
      ['arabic', 'U+0600-06FF, U+0750-077F, U+0870-088E, U+0890-0891, U+0898-08E1, U+08E3-08FF, U+200C-200E, U+2010-2011, U+204F, U+2E41, U+FB50-FDFF, U+FE70-FE74, U+FE76-FEFC'],
      ['latin', 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+2074, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'],
    ]) {
      faces.push(
        `@font-face{font-family:'Tajawal';font-style:normal;font-weight:${w};font-display:swap;` +
        `src:url('app://elos/assets/fonts/tajawal-${subset}-${w}.woff2') format('woff2');unicode-range:${range};}`
      );
    }
  }
  return faces.join('\n');
}


/** منع وميض التصميم القديم (FOUC): طبقات إعادة التصميم تُحقن آخر
 *  الصفحة وتطبّق عند DOMContentLoaded، فكان المتصفح يرسم شكل البائع
 *  لحظة قبلها. الحل عرضي فقط وقت التقديم: خلفية هوية تيمو وإخفاء
 *  الجسم من أول بايت في <head>، وإظهاره مرة واحدة بعد اكتمال
 *  DOMContentLoaded (كل طبقات التصميم طبّقت) وإطارَي رسم، مع مهلة
 *  أمان تُظهر الصفحة مهما حدث حتى لا تبقى مخفية أبدًا. خطوط Tajawal
 *  الأساسية تُحمَّل مسبقًا من نفس الأصل حتى لا يومض خط بديل. */
const ANTI_FOUC_HEAD =
  '<style id="temo-anti-fouc">'
  + 'html{background:#f6f2ea}'
  + 'html[data-theme="dark"]{background:#0a2e2a}'
  + 'body{opacity:0!important;animation:temo-fouc-fallback 0s 1.6s forwards}'
  + '@keyframes temo-fouc-fallback{to{opacity:1}}'
  + 'html.temo-ready body{opacity:1!important;transition:opacity .12s ease}'
  + '</style>'
  + '<link rel="preload" as="font" type="font/woff2" crossorigin '
  + 'href="app://elos/assets/fonts/tajawal-arabic-400.woff2">'
  + '<link rel="preload" as="font" type="font/woff2" crossorigin '
  + 'href="app://elos/assets/fonts/tajawal-arabic-700.woff2">'
  + '<script>(function(){var done=false;'
  + 'function reveal(){if(done)return;done=true;'
  + 'document.documentElement.classList.add("temo-ready");}'
  + 'document.addEventListener("DOMContentLoaded",function(){'
  + 'requestAnimationFrame(function(){requestAnimationFrame(reveal);});});'
  + 'setTimeout(reveal,1600);})();</script>';

function injectAntiFouc(html) {
  if (html.includes('temo-anti-fouc')) return html;
  const head = html.match(/<head[^>]*>/i);
  if (head) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + ANTI_FOUC_HEAD + html.slice(at);
  }
  return ANTI_FOUC_HEAD + html;
}

function serveRenderer() {
  protocol.handle('app', async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch (_err) {
      return new Response('bad request', { status: 400 });
    }

    // ── ورقة الخطوط الافتراضية: مسار محجوز، لا ملف على القرص ──
    if (url.hostname === 'elos' && url.pathname === '/__fonts.css') {
      return new Response(fontsCss(), {
        headers: { 'content-type': 'text/css; charset=utf-8', ...NO_STORE },
      });
    }

    // ── مكتبة QR المحلية: مسار محجوز، ملفها في src/assets/vendor ──
    // `settings.html:2220` و`employees.js:4787` يطلبان qrcode-generator
    // 1.4.4 من CDN؛ لا نعدّل ملفيهما ولا نسمح بالشبكة — الاعتراض في
    // blockNetwork يحوّل الطلب إلى هنا، والمصدر قرص لا إنترنت.
    if (url.hostname === 'elos' && url.pathname === '/__qrcode-generator-1.4.4.js') {
      try {
        const body = await fs.promises.readFile(
          path.join(ASSETS_DIR, 'vendor', 'qrcode-generator-1.4.4', 'qrcode.js')
        );
        return new Response(body, {
          headers: { 'content-type': 'text/javascript; charset=utf-8', ...NO_STORE },
        });
      } catch (_err) {
        return new Response('not found', { status: 404 });
      }
    }

    // ── أيقونة تيمو: بديل شعار البائع، تُخدم من الكود المملوك ──
    if (url.hostname === 'elos' && (url.pathname === '/__owned/temo-icon.svg' || url.pathname === '/favicon.ico')) {
      return new Response(TEMO_ICON_SVG, {
        headers: { 'content-type': 'image/svg+xml', ...NO_STORE },
      });
    }

    // ── واجهاتنا المملوكة (S5 متجر + استعادة بريدية): مسارات محجوزة ──
    if (url.hostname === 'elos' && url.pathname.startsWith('/__owned/')) {
      const name = path.basename(decodeURIComponent(url.pathname));
      const ownedSubdir = {
        'store.html': 'store', 'store.js': 'store', 'store.css': 'store',
        'badge.js': 'store', 'reset.js': 'reset', 'ui-guard.js': 'guard',
        'login-redesign.js': 'login', 'pos-redesign.js': 'pos',
        'dashboard-inventory-redesign.js': 'dashboard-inventory',
        'parties-redesign.js': 'parties',
        'maintenance-finance-redesign.js': 'maintenance-finance',
        'admin-redesign.js': 'admin',
        'settings-store-redesign.js': 'settings-store',
        'remaining-redesign.js': 'remaining',
        'remaining-pages-redesign.js': 'remaining-pages',
        'demo-seed.js': 'demo',
        'rails.js': 'rails',
      }[name];
      if (!ownedSubdir) {
        return new Response('not found', { status: 404 });
      }
      try {
        const body = await fs.promises.readFile(path.join(OWNED_UI_DIR, ownedSubdir, name));
        // إعادة تصميم المتجر: طبقة عرض مملوكة تُحقن في store.html وحدها
        // وقت التقديم — ملفا المتجر على القرص لا يُلمسان، ومنطقه كما هو.
        if (name === 'store.html') {
          const html = body.toString('utf8').replace(
            '</body>',
            '<script src="app://elos/__owned/settings-store-redesign.js"></script></body>'
          );
          return new Response(injectAntiFouc(html), {
            headers: { 'content-type': MIME['.html'], ...NO_STORE },
          });
        }
        return new Response(body, {
          headers: { 'content-type': MIME[path.extname(name)] || 'text/plain; charset=utf-8', ...NO_STORE },
        });
      } catch (_err) {
        return new Response('not found', { status: 404 });
      }
    }

    // الخطوط تُطلب من نفس أصل الصفحة (`app://elos/assets/…`) لأن Chromium
    // يرفض طلبات الخطوط عبر أصلين مختلفين مع المخططات المخصصة — رأس CORS
    // وحده لا يكفي. المسار القديم `app://assets/…` يبقى مقبولًا لمن يطلبه.
    let rel = decodeURIComponent(url.pathname);
    let root = RENDERER_DIR;
    if (url.hostname === 'assets') {
      root = ASSETS_DIR;
    } else if (rel === '/assets/fonts' || rel.startsWith('/assets/fonts/')) {
      // فقط الخطوط: بقية `assets/…` داخل الشجرة الموروثة (`src/renderer/assets`)
      root = ASSETS_DIR;
      rel = rel.slice('/assets'.length) || '/';
    }
    const target = path.normalize(path.join(root, rel));
    if (target !== root && !target.startsWith(root + path.sep)) {
      return new Response('forbidden', { status: 403 });
    }

    try {
      const body = await fs.promises.readFile(target);
      const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';

      // شاشة الترخيص وحدها: صفحة تعلن سياستها وتسبق الدخول.
      // حقن شارة/تنقّل المتجر في الشل وقت التقديم فقط — ملف البائع
      // على القرص لا يُلمس (نفس نمط allowLocalScheme).
      if (rel === '/app.html') {
        // pos-redesign في الشِل عرضي مشروط: لا يفعّل شكله إلا ومسار
        // نقطة البيع نشط، ويزول فور مغادرته — بقية الشاشات كما هي.
        // dashboard-inventory-redesign مثله مشروط بمسارات الرئيسية/
        // المخزون وحدها (الرئيسية fragment داخل الشِل فتُنسَّق منه).
        // admin-redesign (دفعات 8–10) مشروط بمسارات التقارير/الموظفين/
        // المستخدمين/الفروع/تحويلاتها وحدها، ويزول فور مغادرتها.
        const html = scrubBrand(body.toString('utf8')).replace(
          '</body>',
          '<script src="app://elos/__owned/ui-guard.js"></script>'
          + '<script src="app://elos/__owned/badge.js"></script>'
          // الشِل المشترك + الشاشات المتبقية (قبل POS حتى يغلب شكل POS
          // المشروط أثناء مساره) — عرضي فقط، محتوى بقية المسارات لا يُمس.
          + '<script src="app://elos/__owned/remaining-redesign.js"></script>'
          // remaining-pages: مسارات الفجوة بعد دفعات 2–13 (مخازن/مبيعات/
          // تحويلات/جرد/هالك/أرشيف/دليل) عرضي مشروط بمساراته فقط.
          + '<script src="app://elos/__owned/remaining-pages-redesign.js"></script>'
          // settings-store في الشِل عرضي مشروط: لا يفعّل شكله إلا ومسار
          // الإعدادات أو المتجر نشط، ويزول فور مغادرتهما (قبل POS حتى
          // يغلب شكل POS المشروط أثناء مساره).
          + '<script src="app://elos/__owned/settings-store-redesign.js"></script>'
          + '<script src="app://elos/__owned/pos-redesign.js"></script>'
          + '<script src="app://elos/__owned/dashboard-inventory-redesign.js"></script>'
          // parties-redesign في الشِل عرضي مشروط كذلك: لا يفعّل شكله إلا
          // ومسار من batches 4-5 (عملاء/أقساط/مديونيات/موردين/مشتريات)
          // نشط، ويزول فور مغادرته — بقية الشاشات كما هي.
          + '<script src="app://elos/__owned/parties-redesign.js"></script>'
          + '<script src="app://elos/__owned/maintenance-finance-redesign.js"></script>'
          + '<script src="app://elos/__owned/admin-redesign.js"></script>'
          // demo-seed في الشِل: بانر الوضع التجريبي وتصفيره للأدمن،
          // ولا يظهر إلا لو demo/status قال demoMode.
          + '<script src="app://elos/__owned/demo-seed.js"></script>'
          // rails: التنقل المحكوم (اليوم + 8 مجالات) وصفحات الكيانات —
          // آخر طبقة حتى تقرأ حالة الشِل بعد بقية الطبقات.
          + '<script src="app://elos/__owned/rails.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم نقطة البيع: حقن طبقة عرض مملوكة في pos.html وحدها
      // وقت التقديم (نفس نمط login-redesign) مع بقاء تطهير الهوية
      // وإصلاحات التشغيل كما هي — ملف البائع على القرص لا يُلمس.
      if (rel === '/pos.html') {
        const html = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel).replace(
          '</body>',
          '<script src="app://elos/__owned/pos-redesign.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم المخزون/المنتجات: حقن طبقة عرض مملوكة في
      // inventory.html وحدها وقت التقديم (نفس نمط pos-redesign) مع
      // بقاء تطهير الهوية وإصلاحات التشغيل كما هي — ملف البائع لا يُلمس.
      if (rel === '/inventory.html') {
        const html = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel).replace(
          '</body>',
          '<script src="app://elos/__owned/dashboard-inventory-redesign.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم الإعدادات والسكانر: حقن طبقة عرض مملوكة فيهما وحدهما
      // وقت التقديم (نفس نمط pos-redesign) مع بقاء تطهير الهوية
      // وإصلاحات التشغيل كما هي — ملفا البائع على القرص لا يُلمسان.
      if (rel === '/settings.html' || rel === '/scanner-settings.html') {
        // آخر </body> لا أوله: قالب طباعة الباركود التجريبي في
        // scanner-settings.html يحمل </body> داخل نصّه.
        const src = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel);
        const at = src.lastIndexOf('</body>');
        const html = at >= 0
          ? src.slice(0, at)
            + '<script src="app://elos/__owned/settings-store-redesign.js"></script>'
            + src.slice(at)
          : src;
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // استعادة بريدية + إعادة تصميم عرضية: حقن واجهتينا في شاشة
      // الدخول وحدها وقت التقديم فقط — reset يستبدل دوال البائع بنفس
      // الأسماء والتنفيذ IPC إلى main، وlogin-redesign يعيد ترتيب
      // العرض ويلبس نفس العناصر هوية تيمو بلا أي مساس بالمنطق.
      if (rel === '/login.html') {
        const html = scrubBrand(body.toString('utf8')).replace(
          '</body>',
          '<script src="app://elos/__owned/reset.js"></script>'
          + '<script src="app://elos/__owned/login-redesign.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم batches 4-5: حقن طبقة عرض مملوكة في شاشات
      // العملاء/الأقساط/الموردين/المشتريات وحدها وقت التقديم (نفس نمط
      // pos-redesign) مع بقاء تطهير الهوية وإصلاحات التشغيل كما هي —
      // ملفات البائع على القرص لا تُلمس.
      if ([
        '/clients.html', '/installments.html', '/suppliers.html',
        '/purchases.html', '/purchases-general.html', '/item-purchases.html',
      ].includes(rel)) {
        // آخر </body> لا أوله: clients.html فيه </body> داخل قالب طباعة
        // في سكربت مضمّن، والاستبدال الأول يكسر ذلك السكربت.
        const served = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel);
        const cut = served.lastIndexOf('</body>');
        const html = cut < 0 ? served : served.slice(0, cut)
          + '<script src="app://elos/__owned/parties-redesign.js"></script>'
          + served.slice(cut);
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم الصيانة والخزنة/الحسابات: طبقة عرض مملوكة في
      // صفحاتها الست وحدها وقت التقديم (نفس نمط login/pos-redesign)
      // مع بقاء تطهير الهوية وإصلاحات التشغيل — البائع لا يُلمس.
      if (['/repairs.html', '/repair-parts.html', '/repair-parts-sales.html',
        '/safe.html', '/expenses.html', '/general-accounts.html'].includes(rel)) {
        const html = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel).replace(
          '</body>',
          '<script src="app://elos/__owned/maintenance-finance-redesign.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      if (rel === '/license.html') {
        // سياسة الصفحة كما هي (+ elos-db:) وحقن طبقة العرض المتبقية فقط.
        const html = scrubBrand(allowLocalScheme(body.toString('utf8'))).replace(
          '</body>',
          '<script src="app://elos/__owned/remaining-redesign.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // الشاشات المتبقية المستقلة: طبقة عرض مملوكة وقت التقديم فقط —
      // ملفات البائع على القرص لا تُلمس، والتطهير/الإصلاح كما هما.
      if (['/first-setup.html', '/network-setup.html', '/help.html',
        '/archive.html', '/already-running.html', '/blacklist.html'].includes(rel)) {
        const html = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel).replace(
          '</body>',
          '<script src="app://elos/__owned/remaining-redesign.js"></script>'
          // demo-seed في الإعداد الأول وحده: زر تجربة بيانات نوفمبر،
          // ولا يظهر إلا لو demo/status سمح بالزرع أو كان مزروعًا.
          + (rel === '/first-setup.html'
            ? '<script src="app://elos/__owned/demo-seed.js"></script>' : '')
          + '</body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم صفحات الفجوة: طبقة عرض مملوكة في صفحاتها العشر وحدها
      // وقت التقديم (نفس نمط pos-redesign) مع بقاء تطهير الهوية وإصلاحات
      // التشغيل كما هي — ملفات البائع على القرص لا تُلمس. archive/help
      // صفحتاهما منسّقتان بـ remaining أعلاه؛ شِلّهما يغطيه حقن app.html.
      if (['/warehouse-accessories.html', '/warehouse-assets.html',
        '/warehouses.html', '/damaged-items.html', '/sales.html',
        '/sales-general.html', '/accessory-sales.html', '/transfers.html',
        '/transfer.html', '/stocktake.html'].includes(rel)) {
        // آخر </body> لا أوله: قوالب طباعة داخل سكربتات مضمّنة تحملها.
        const served = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel);
        const cut = served.lastIndexOf('</body>');
        const html = cut < 0 ? served : served.slice(0, cut)
          + '<script src="app://elos/__owned/remaining-pages-redesign.js"></script>'
          + served.slice(cut);
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }
      // إعادة تصميم دفعات 8–10: حقن طبقة عرض مملوكة في صفحات التقارير
      // والموظفين والمستخدمين وتقرير الهامش وحدها وقت التقديم (نفس نمط
      // pos-redesign) مع بقاء تطهير الهوية وإصلاحات التشغيل كما هي —
      // ملفات البائع على القرص لا تُلمس. الفروع/التحويلات أجزاء SPA
      // داخل الشِل، يغطيها حقن app.html المشروط أعلاه.
      if (rel === '/reports.html' || rel === '/employees.html'
        || rel === '/users.html' || rel === '/pricing-margin-report.html') {
        const html = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel).replace(
          '</body>',
          '<script src="app://elos/__owned/admin-redesign.js"></script></body>'
        );
        return new Response(injectAntiFouc(html), {
          headers: { 'content-type': type, ...NO_STORE },
        });
      }

      // لا تخزين مؤقت: الملفات تُقرأ من القرص في كل تشغيل، وURL واحد لا
      // يتغيّر بين نسختين. بدون هذا الرأس يخدم Chromium نسخة قديمة.
      //
      // خطوط Tajawal تُطلب من `app://assets` بينما أصل الصفحة `app://elos` —
      // أي طلب خطوط عبر أصلين مختلفين يحتاج رأس CORS، وإلا يرفضه Chromium
      // ويبقى النص بالخط البديل (مقيس: ١٤ خطأ CORS في جولة الشاشات).
      const headers = { 'content-type': type, ...NO_STORE };
      if (url.hostname === 'assets') headers['access-control-allow-origin'] = '*';
      // تطهير الهوية: لا بيانات شركة أم في أي نص يصل للمستخدم.
      if (/\.(html|js|css|json|svg|txt)$/i.test(rel)) {
        const servedText = fixVendorRuntime(scrubBrand(body.toString('utf8')), rel);
        return new Response(
          rel.endsWith('.html') ? injectAntiFouc(servedText) : servedText,
          { headers });
      }
      return new Response(body, { headers });
    } catch (_err) {
      return new Response('not found', { status: 404 });
    }
  });
}

/** العقد: أرقام المرجع المعتمدة — تُقرأ من ملف مُولَّد، لا تُكتب باليد */
function loadExpected() {
  const p = path.join(__dirname, '..', '..', 'config', 'baseline.ref.json');
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  return raw.ref;
}

/**
 * مكان بيانات التطبيق.
 * · نسخة مطوّرة (غير محزومة): <جذر المشروع>/data — قريبة من الكود وسهلة الفحص.
 * · نسخة محزومة: مجلد بيانات المستخدم المعتاد للنظام.
 * يمكن تجاوز الاثنين بـ ELOS_DATA_DIR.
 */
function dataDir() {
  if (process.env.ELOS_DATA_DIR) return process.env.ELOS_DATA_DIR;
  if (!app.isPackaged) return path.join(__dirname, '..', '..', 'data');
  return app.getPath('userData');
}

function dbPaths() {
  const base = path.join(dataDir(), 'db');
  const dbPath = path.join(base, 'elos.db');
  return { dbPath, metaPath: path.join(base, 'elos.meta.db') };
}

/**
 * وضع الجهاز — القرار الوحيد: مستقل، مضيف، أو عميل.
 *
 * يُنشأ مرة واحدة عند أول سؤال، وفوق مجلد البيانات لا مجلد التثبيت: القرار
 * يخصّ **هذا التنصيب**، ويبقى بعد تحديث البرنامج. و`createDeviceMode` تقرأ
 * الملف في كل نداء، فلا حالة مخبّأة في الذاكرة تُخالف القرص.
 */
let deviceMode = null;
function deviceModeState() {
  if (!deviceMode) deviceMode = createDeviceMode({ dataDir: dataDir() });
  return deviceMode;
}

/** خدمة الشبكة المحلية — سجل وبوابة وخادم وعميل في مكان واحد. */
let lanService = null;
let elosDbHandlerRef = null;
function lan() {
  if (!lanService) {
    lanService = createLanService({
      dataDir: dataDir(),
      deviceMode: deviceModeState(),
      getMeta: () => backend().app.meta,
      getHandle: () => elosDbHandlerRef,
      getLicenceInfo: () => {
        try {
          const ctx = backend();
          const gate = ctx.licence.gate(); // device-bound fingerprint
          let companyName = null;
          try {
            const row = ctx.app.db.prepare(
              "SELECT value FROM settings WHERE key = 'companyName'").get();
            companyName = row && row.value ? String(row.value) : null;
          } catch (_e) { /* اسم اختياري */ }
          return { activated: Boolean(gate.allow), companyName };
        } catch (_e) {
          return { activated: false, companyName: null };
        }
      },
      log: (l) => console.log(l),
    });
  }
  return lanService;
}

let appDb = null;
let sliceDb = null;
let returnsDb = null;
let devicesDb = null;
let clientsDb = null;
let inventoryDb = null;
let dayDb = null;
let accessoriesDb = null;
let guardDb = null;
let repairPartsDb = null;
let settingsDb = null;
let skuDb = null;
let purchaseReturnsDb = null;
let accessoryReturnDb = null;
let warehousesDb = null;
let branchesDb = null;
let branchRequestsDb = null;
let branchTransfersDb = null;
let suppliersDb = null;
let employeesDb = null;
let stocktakesDb = null;
let debtorsDb = null;
let safeDb = null;
let paymentWalletsDb = null;
let safeReportDb = null;
let shiftCloseDb = null;
let drawerDb = null;
let partnersDb = null;
let installmentsDb = null;
let expensesDb = null;
let purchasesDb = null;
let transfersDb = null;
let salesOpsDb = null;
let reportsOpsDb = null;
let miscOpsDb = null;
let salesLedgerDb = null;
let heldDb = null;
let heldPurchasesDb = null;
let posCheckoutDb = null;
let repairsDb = null;
let views = null;
let auth = null;
let licence = null;
let hub = null;
let updater = null;

function openDatabase() {
  // استعادة معلّقة تُطبَّق قبل فتح أي قاعدة — لا استبدال وهي مفتوحة.
  try { applyPendingRestore({ dataDir: dataDir(), log: (l) => console.log(l) }); }
  catch (err) { console.error('[restore] فشل التطبيق:', err && err.message); }
  const { dbPath, metaPath } = dbPaths();
  appDb = new AppDatabase({ dbPath, metaPath });
  appDb.open();
  return appDb;
}

/** الشريحتان تعملان فوق نفس القاعدة — لا قاعدة ثانية */
function backend() {
  if (!appDb) openDatabase();
  if (!sliceDb) {
    sliceDb = new SliceBackend({ db: appDb });
    sliceDb.provision();
  }
  if (!returnsDb) returnsDb = new ReturnBackend({ db: appDb });
  if (!devicesDb) devicesDb = new DeviceBackend({ db: appDb });
  if (!clientsDb) clientsDb = new ClientBackend({ db: appDb });
  if (!inventoryDb) inventoryDb = new InventoryBackend({ db: appDb });
  // يوم العمل — كاتب المخزون الوحيد: `POST accessory-movements` يمرّ من هنا
  // (`purchaseStock`)، فلا نسخة ثانية تلمس `accessories.quantity`.
  if (!dayDb) dayDb = new DayBackend({ db: appDb });
  // الإكسسوارات: إضافة/تعديل/حذف/استيراد/توحيد أسعار — db.js:26245-27060.
  if (!accessoriesDb) accessoriesDb = new AccessoryBackend({ db: appDb, views });
  // فحص IMEI والبلاك ليست وإعداد الباركود — db.js:23655-23850 · 35213
  if (!guardDb) guardDb = new DeviceGuardBackend({ db: appDb });
  // قطع الصيانة — db.js:39559 · 40300 · 40382 · 40440
  if (!repairPartsDb) repairPartsDb = new RepairPartBackend({ db: appDb });
  // الإعدادات وفئات المصروفات — db.js:23987 · 24053 · 19133
  if (!settingsDb) settingsDb = new SettingsBackend({ db: appDb });
  // طبقة القراءة: مساراتهم التي تقرأ من قاعدتنا (المرحلة 10).
  // تُبنى مرة واحدة فوق نفس القاعدة — لا قاعدة ثانية.
  if (!views) views = createViews({ app: appDb });
  // أصناف الأجهزة — db.js:4917 · 4963 · 4979 · 5001 · 5007. تُبنى **بعد**
  // `views` لأنها تسأله نطاق الفرع (`scope`) بدل نسخة ثانية من منطق
  // الرئيسي/الفرع. بناؤها قبله كان يعطيها `null` فتحسب النطاق بنفسها.
  if (!skuDb) skuDb = new InventorySkuBackend({ db: appDb, views });
  // مرتجع التوريد — إكسسوارات وقطع صيانة — db.js:12080 · 12446
  if (!purchaseReturnsDb) purchaseReturnsDb = new PurchaseReturnBackend({ db: appDb });
  // إرجاع إكسسوار مباع — db.js:27333 · مرتجع كامل لحركة بيع واحدة
  if (!accessoryReturnDb) accessoryReturnDb = new AccessoryReturnBackend({ db: appDb });
  // المخازن والتحويلات — db.js:25299 · 25325 · 25431 · 25473 · 25527 · 25555 · 25819
  // · 26106 · 30337. تُبنى بعد `views` لأن قائمة التحويلات تسأله نطاق الفرع.
  if (!warehousesDb) warehousesDb = new WarehouseBackend({ db: appDb, views });
  // الفروع — db.js:14942 · 14978 · 15202 · 15957 · 15028 · 15046. تحتاج
  // `settings.currentBranchId` فقط (فرع الجهاز)، لا `views`.
  if (!branchesDb) branchesDb = new BranchBackend({ db: appDb });
  // طلبات الأصناف بين الفروع — db.js:16020 · 16061 · 16067 · 16074 · 16084 · 16097
  if (!branchRequestsDb) branchRequestsDb = new BranchRequestBackend({ db: appDb });
  // الشحنات بين الفروع — db.js:15743 · 15775 · 15841 · 15790 · 16166 · 16181 · 16195
  if (!branchTransfersDb) branchTransfersDb = new BranchTransferBackend({ db: appDb });
  // الموردون — db.js:14206 · 14247 · 14312 · 14359
  if (!suppliersDb) suppliersDb = new SupplierBackend({ db: appDb, views });
  // الموظفون — db.js:21204-23120. تحتاج `views` لنطاق الفرع في الكشوف
  // والقوائم، و`settings` لأسبوع الرواتب (`payrollWeekStart`).
  if (!employeesDb) employeesDb = new EmployeeBackend({ db: appDb, views });
  // الجرد — db.js:41777-42700. يحتاج `views` لنطاق الفرع في القوائم والعدّ.
  if (!stocktakesDb) stocktakesDb = new StocktakeBackend({ db: appDb, views });
  // المديونيات — db.js:29237-29446. تحتاج `views` لنطاق الفرع في القائمة.
  if (!debtorsDb) debtorsDb = new DebtorBackend({ db: appDb, views });
  // الخزنة — db.js:18559-19128. الكتابة المالية نفسها، فلا نطاق عرض هنا.
  if (!safeDb) safeDb = new SafeBackend({ db: appDb });
  if (!paymentWalletsDb) paymentWalletsDb = new PaymentWalletBackend({ db: appDb });
  // تقارير الخزنة والتقفيل الشهري — db.js:676 · 19283 · 19396 · 32456-32559.
  // تحتاج `views` لنطاق الفرع في التقرير والتدقيق.
  if (!safeReportDb) safeReportDb = new SafeReportBackend({ db: appDb, views });
  // تقفيل الشفت الكبير — db.js:20004-21200. يحتاج حسابات المحافظ من safeReport.
  if (!shiftCloseDb) shiftCloseDb = new ShiftCloseBackend({ db: appDb, safeReport: safeReportDb });
  // المصادقة: جداول جديدة (auth_roles/auth_users/auth_sessions) فوق نفس
  // القاعدة. `provision()` idempotent — تنشئ إن غابت وتبذر الأدوار.
  if (!auth) { auth = createAuth({ app: appDb }); auth.provision(); }
  // درج الكاش — db.js:18461 · 31621 · 33438. يفحص `admin_password` على
  // حسابات الدخول، فتُبنى **بعد** `auth` وإلا وصلها `null`.
  if (!drawerDb) drawerDb = new DrawerBackend({ db: appDb, auth });
  // الشركاء — db.js:16417-17600 + db/partner-draws.js. الكتابة المالية نفسها.
  if (!partnersDb) partnersDb = new PartnerBackend({ db: appDb });
  // الأقساط — db.js:24106-25060. تحتاج `views` لنطاق الفرع في القراءات.
  if (!installmentsDb) installmentsDb = new InstallmentBackend({ db: appDb, views });
  // المصروفات — db.js:19057-19300. تحتاج `views` لنطاق الفرع في القائمة والملخص.
  if (!expensesDb) expensesDb = new ExpensesBackend({ db: appDb, views });
  if (!purchasesDb) purchasesDb = new PurchasesBackend({ db: appDb, views });
  if (!transfersDb) transfersDb = new TransfersBackend({ db: appDb, views });
  if (!salesOpsDb) salesOpsDb = new SalesOpsBackend({ db: appDb, views });
  if (!reportsOpsDb) reportsOpsDb = new ReportsOpsBackend({ db: appDb, views });
  if (!miscOpsDb) miscOpsDb = new MiscOpsBackend({ db: appDb, views, auth });
  if (!salesLedgerDb) salesLedgerDb = new SalesLedgerBackend({ db: appDb, views });
  // الفاتورة المعلّقة — db/held-invoices.js + db/discount-guard.js.
  if (!heldDb) heldDb = new HeldInvoicesBackend({ db: appDb, views });
  // الشراء من البائع — db/held-purchases.js.
  if (!heldPurchasesDb) heldPurchasesDb = new HeldPurchasesBackend({ db: appDb, views, held: heldDb });
  // نقطة البيع — POST pos-checkout (db.js:7666-7945): يحتاج held لفاتورة معلّقة
  if (!posCheckoutDb) posCheckoutDb = new PosCheckoutBackend({ db: appDb, held: heldDb });
  // الصيانة — db.js:33664-41170. تحتاج `views` لنطاق الفرع في القراءات، و`held` لحجز الفواتير المعلّقة.
  if (!repairsDb) repairsDb = new RepairBackend({ db: appDb, views, held: heldDb });
  // الترخيص: عميل واحد لكل عملية، فوق نفس القاعدة. رقم التنصيب يعيش في
  // مجلد البيانات نفسه — `<dataDir>/device.json` — لا في مجلد التثبيت.
  if (!licence) licence = createLicence({ app: appDb, dataDir: dataDir() });
  if (!hub) hub = createHub({ backend, dataDir: dataDir(), safeStorage, appVersion: app.getVersion() });
  if (!updater) {
    updater = createAppUpdater({
      dataDir: dataDir(), currentVersion: app.getVersion(), trust: licence.trust,
    });
  }
  return {
    app: appDb, slice: sliceDb, returns: returnsDb,
    devices: devicesDb, clients: clientsDb, inventory: inventoryDb,
    day: dayDb, accessories: accessoriesDb, guard: guardDb, repairParts: repairPartsDb,
    settings: settingsDb, sku: skuDb, purchaseReturns: purchaseReturnsDb,
    accessoryReturn: accessoryReturnDb, warehouses: warehousesDb, branches: branchesDb, branchRequests: branchRequestsDb, branchTransfers: branchTransfersDb, suppliers: suppliersDb,
    employees: employeesDb, stocktakes: stocktakesDb, debtors: debtorsDb, safe: safeDb, paymentWallets: paymentWalletsDb, safeReport: safeReportDb, shiftClose: shiftCloseDb, drawer: drawerDb, partners: partnersDb, installments: installmentsDb, expenses: expensesDb, purchases: purchasesDb, transfers: transfersDb, salesOps: salesOpsDb, reportsOps: reportsOpsDb, miscOps: miscOpsDb, salesLedger: salesLedgerDb, held: heldDb, heldPurchases: heldPurchasesDb, posCheckout: posCheckoutDb, repairs: repairsDb,
    views, auth, licence, hub, updater,
  };
}

function safeStatus() {
  try {
    if (!appDb) openDatabase();
    return { ok: true, status: appDb.status(loadExpected()) };
  } catch (err) {
    const isDb = err instanceof DbError;
    return {
      ok: false,
      error: {
        code: isDb ? err.code : 'UNKNOWN',
        message: err.message,
        details: isDb ? err.details : undefined,
      },
    };
  }
}

// ══════════════════════════════════════════════════════════════════
// عدّاد الجسر — كل نداء على (global, method) أو على مسار elos-db
// ══════════════════════════════════════════════════════════════════
const hits = new Map(); // "global.method" → {global, method, kind, calls}
const blocked = new Map(); // مضيف → عدد الطلبات الملغاة

function countHit(global, method, kind) {
  const key = `${global}.${method}`;
  const row = hits.get(key) || { global, method, kind, calls: 0 };
  row.calls += 1;
  // المنفّذ يبقى منفّذًا مهما تكرّر
  if (kind === 'implemented') row.kind = 'implemented';
  hits.set(key, row);
}

function stubReport() {
  const rows = [...hits.values()].sort((a, b) => b.calls - a.calls
    || `${a.global}.${a.method}`.localeCompare(`${b.global}.${b.method}`));
  return {
    note: 'كل نداء على جسر الـpreload أو على مسار elos-db خلال الإقلاع، مرتّبًا تنازليًا',
    generatedAt: new Date().toISOString(),
    totalCalls: rows.reduce((n, r) => n + r.calls, 0),
    distinct: rows.length,
    stubbed: rows.filter((r) => r.kind === 'stub').length,
    implemented: rows.filter((r) => r.kind === 'implemented').length,
    blocked: rows.filter((r) => r.kind === 'blocked').length,
    // المسارات وحدها — لا دوال الـpreload. `stubbed` أعلاه يخلط بينهما:
    // دوال `preload.js` المُعلنة `stub()` ليست مسارات، ولا تُحسب هنا.
    // هذا هو الرقم الذي تقيسه المرحلة 14 (يجب أن يكون صفرًا).
    stubbedRoutes: rows.filter((r) => r.kind === 'stub' && r.global === 'elos-db').length,
    blockedRoutes: rows.filter((r) => r.kind === 'blocked' && r.global === 'elos-db').length,
    blockedHosts: [...blocked.entries()]
      .map(([host, calls]) => ({ host, calls }))
      .sort((a, b) => b.calls - a.calls),
    calls: rows,
  };
}

/**
 * جسر الإطار — سدّ الفجوة التي أثبتها DIAG.
 *
 * الحقيقة المقيسة (PHASE-10-REPORT §1): `webPreferences.preload` يُنفَّذ **مرة
 * واحدة** لكل نافذة، في الإطار الرئيسي وحده. `nodeIntegrationInSubFrames: true`
 * لا يغيّر ذلك — جرّبناه مع `sandbox: true` ومع `false`، والنتيجة واحدة:
 * صفّ DIAG واحد `mainframe`، ولا صفّ `subframe` إطلاقًا. أي أن الـpreload
 * **لا يصل** إلى إطاراتهم.
 *
 * الأثر الحقيقي أضيق مما قيل في BLOCKERS B1: البيانات لا تمرّ بالـpreload،
 * بل بـ`fetch('elos-db://…')`، وهي تعمل داخل الإطار (بطاقات الأجهزة في
 * نقطة البيع دليلًا). ما يغيب هو القيم والدوال: `ELOS_PLATFORM`،
 * `ELOS_LOCAL_TOKEN`، و`printBridge` **على نافذة الإطار نفسها**.
 *
 * فنسدّها من main: لكل إطار فرعي نُعرّف نفس الأسماء بنفس القيم، والدوال
 * تُوكَل إلى جسر الأب الحقيقي (`window.top.printBridge`) — لا كائن مزيّف
 * يرجع `undefined`، بل نفس الدالة المُعرَّضة عبر contextBridge. هكذا يصل
 * النداء إلى IPC فعلًا، ويبقى ملفهم على القرص بلا تغيير بايت واحد.
 *
 * الحقن في عالم الصفحة الرئيسي (`executeJavaScript`)، لأن ذلك هو المكان
 * الذي تقرأ منه شاشتهم.
 */
function frameBridgeSource() {
  const values = {
    platform: process.platform,
    version: app.getVersion(),
    token: '',
  };
  return `(() => {
    if (window.top === window) return 'main';
    if (window.__elosFrameBridge) return 'already';
    try { if (typeof window.ELOS_PLATFORM === 'undefined') window.ELOS_PLATFORM = ${JSON.stringify(values.platform)}; } catch (e) {}
    try { if (typeof window.ELOS_APP_VERSION === 'undefined') window.ELOS_APP_VERSION = ${JSON.stringify(values.version)}; } catch (e) {}
    try { if (typeof window.ELOS_LOCAL_TOKEN === 'undefined') window.ELOS_LOCAL_TOKEN = ${JSON.stringify(values.token)}; } catch (e) {}
    var top = null;
    try { top = window.top; } catch (e) {}
    ['authBridge', 'printBridge', 'elosHeld'].forEach(function (name) {
      try {
        if (typeof window[name] === 'undefined' && top && top[name]) window[name] = top[name];
      } catch (e) {}
    });
    window.__elosFrameBridge = true;
    return 'installed';
  })()`;
}

function installFrameBridge(win) {
  if (NO_FRAME_BRIDGE) return;
  const wc = win.webContents;
  const inject = () => {
    let frames = [];
    try { frames = wc.mainFrame.framesInSubtree; } catch (_err) { return; }
    for (const frame of frames) {
      if (!frame || frame.isDestroyed()) continue;
      if (!frame.parent) continue; // الإطار الرئيسي عنده الجسر الحقيقي
      frame.executeJavaScript(frameBridgeSource(), true).catch(() => { /* إطار ذهب */ });
    }
  };
  wc.on('did-frame-finish-load', inject);
  wc.on('frame-created', () => setTimeout(inject, 250));
  wc.on('did-finish-load', () => { inject(); setTimeout(inject, 600); });
}

/**
 * الوجهة الأولى — في `entry-page.js`، لا هنا.
 *
 * الملف منفصل لسبب واحد: يُختبَر بلا Electron. `require('./main')` يشغّل
 * التطبيق كله؛ `require('./entry-page')` يفحص القرص والصلاحيات فقط.
 * t162 يختبر كل دور مبذور عبره.
 */
const { entryPage } = require('./entry-page');

function createWindow(showWindow = true) {
  const width = SIZE && SIZE[0] ? Number(SIZE[0]) : 1440;
  const height = SIZE && SIZE[1] ? Number(SIZE[1]) : 900;

  const win = new BrowserWindow({
    width,
    height,
    useContentSize: true,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    backgroundColor: '#0f1115',
    title: 'Temo - تيمو',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      // صفحاتهم مستندات في إطارات، والـpreload لا يعمل في الإطار عندهم.
      // مقيس عندنا: لا يعمل أيضًا — لا مع sandbox ولا بدونه (DIAG في
      // PHASE-10-REPORT §1). لذلك نُسقط الجسر في كل إطار من main، انظر
      // `installFrameBridge` أدناه. هذا الخيار يبقى لأنه لا يضرّ.
      nodeIntegrationInSubFrames: true,
      // نافذة الالتقاط مخفية؛ بلا هذا تُخنق إعادة الرسم فتُلتقط لقطة قديمة
      backgroundThrottling: false,
    },
  });

  installFrameBridge(win);

  win.setMenuBarVisibility(false);
  // مقاس المحتوى لا مقاس النافذة: اللقطة 1440×900 يجب أن تكون 1440×900
  win.setContentSize(width, height);
  // ── الشاشة الأولى: التنصيب إن لم يوجد مالك، وإلا الدخول ──
  // لا نفتح `app.html` مباشرةً: كل مسار في الجسر يرفض بلا جلسة، فالشِل
  // كان سيقف على شاشة فارغة. وهذا هو الترتيب الصحيح أصلًا — الدخول قبل
  // الشِل، كما في `main/windows.js` عندهم.
  //
  // ── بوابة التفعيل أُزيلت من مسار الإقلاع ──────────────────────────
  // قرار صريح: التطبيق يفتح على مسار العمل كما في الأصل — تنصيب، ثم
  // دخول، ثم الشِل. لا شاشة اختيار جهاز، ولا شاشة ترخيص، في المسار العادي.
  //
  // كان هنا: `if (needsOwnLicence && !gate.allow) loadURL(license.html)`.
  // حُذف الشرط وحده. **لم يُحذف شيء من أنظمة الترخيص**: `device-mode.js`
  // و`main/licence.js` و`backend/licence-client.js` و`license.html`
  // وشاشة الترخيص داخل `settings.html` — كلها باقية تعمل. الترخيص يُسأل
  // ويُسجَّل هنا للتدقيق، ولا يمنع الإقلاع.
  //
  // ما يحمي التنصيب ليس هذه البوابة، بل `auth.createFirstOwner`:
  // `if (userCount() > 0) return 409`. فإعادة التنصيب ممنوعة بعد أول
  // مالك بغضّ النظر عن الترخيص — أي أن الإزالة لا تفتح ثغرة.
  //
  // السياسة معزولة في `config/licence.json` (`bootGate`) وتحسمها
  // `licence.boot()`: الافتراضي الموثّق `log-only` كما أعلاه حرفيًا،
  // و`enforce` وحده — قرار مالك صريح في ملف البناء — يهبط بمن لا
  // تسمح له البوابة (مقاسة على بصمة هذا الجهاز) على شاشة الترخيص.
  const boot = backend().licence.boot();
  process.stderr.write(
    `[boot] licence allow=${boot.allow} reason=${boot.reason}`
    + ` policy=${boot.policy} entry=${boot.entry}`
    + ` deviceMode=${deviceModeState().current().mode}\n`
  );
  const entry = boot.entry === 'license'
    ? 'license.html'
    : entryPage(null, () => backend().auth.userCount());
  win.loadURL(`${APP_ORIGIN}/${entry}`);

  // ── خروجهم: `spa/app.js:734` يكتب `logout-request` في الكونسول ──
  // نسمعه ونعيد النافذة إلى شاشة الدخول. الجلسة نفسها حُذفت بالطلب
  // `POST auth/logout` قبل السطر ذاك.
  win.webContents.on('console-message', (_e, _level, message) => {
    if (String(message).trim() === 'logout-request') {
      win.loadURL(`${APP_ORIGIN}/login.html`);
    }
  });

  if (P9_DIR || CAPTURE) {
    win.webContents.on('console-message', (_e, level, message, line, source) => {
      process.stderr.write(`[renderer:${level}] ${source}:${line} ${message}\n`);
    });
    win.webContents.on('did-fail-load', (_e, code, desc, url) => {
      process.stderr.write(`[fail-load] ${code} ${desc} ${url}\n`);
    });
  }
  if (showWindow) win.once('ready-to-show', () => win.show());

  // منع أي نافذة جديدة أو تنقّل خارج الملفات المحلية
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  return win;
}

/**
 * لا شبكة. كل http/https/ws يُلغى على مستوى الجلسة، باستثناءين:
 * ورقة خطوط Google ومكتبة qrcode-generator — تُعترضان وتُخدَمان من
 * القرص (src/assets) بدل أن تخرجا. ولو تعذّر الاعتراض يبقى الإلغاء
 * قائمًا: الشاشة تعمل بخط النظام وبلا رمز QR.
 */
function blockNetwork() {
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
    (details, callback) => {
      let url;
      try { url = new URL(details.url); } catch (_err) { url = null; }
      const host = url ? url.hostname : '?';

      // ── ورقة الخطوط: تُعترض إلى القرص بدل أن تخرج ──
      if (host === 'fonts.googleapis.com' && /\/css2?/.test(details.url)) {
        return callback({ redirectURL: `${APP_ORIGIN}/__fonts.css` });
      }

      // ── مكتبة QR: نفس الاعتراض — مضيف ومسار بعينهما، لا CDN عام ──
      if (host === 'cdn.jsdelivr.net'
        && url.pathname === '/npm/qrcode-generator@1.4.4/qrcode.min.js') {
        return callback({ redirectURL: `${APP_ORIGIN}/__qrcode-generator-1.4.4.js` });
      }

      // ── خادمهم المحلي: `app.html:1846` يحوّل كل `elos-db://x` إلى
      //    `http://127.0.0.1:48572/x` قبل النداء. لا نشغّل خادمًا (ذلك
      //    مستمع شبكة، وهو ممنوع) ولا نسمح للطلب بالخروج: نعيده إلى
      //    بروتوكولنا المحلي. الوجهة نفسها، والمقصد نفسه، ولا مقبس يُفتح.
      if (url && (host === '127.0.0.1' || host === 'localhost') && url.port === '48572') {
        const route = url.pathname.replace(/^\/+/, '');
        if (route) {
          return callback({ redirectURL: `elos-db://${route}${url.search}` });
        }
      }

      // ── مضيف LAN: شاشاتهم تنادي http://<ip>:48572/<route> مباشرة
      // (وضع العميل يحوّل كل elos-db:// إليه). لا خروج من الريندرر:
      // يُعاد إلى elos-db:// وmain يوكّل للمضيف بتوكنه. مسارات
      // الاكتشاف/التسجيل تحمل الهدف في __target لتصل خدمة LAN.
      const lanPort = Number(url && url.port);
      if (url && isPrivateIpv4(host) && lanPort >= 48572 && lanPort <= 48581) {
        const route = url.pathname.replace(/^\/+/, '');
        if (route) {
          const sep = url.search ? '&' : '?';
          const target = /^api\/network\/(ping|client-info|register-client)$/.test(route)
            ? `${sep}__target=${host}:${lanPort}` : '';
          return callback({ redirectURL: `elos-db://${route}${url.search}${target}` });
        }
      }

      blocked.set(host, (blocked.get(host) || 0) + 1);
      return callback({ cancel: true });
    }
  );
}

/** قنوات صغيرة يعيشها preload: نسخة التطبيق، النظام، وعدّاد النداءات. */
function registerBridgeIpc() {
  ipcMain.on('elos:app-version', (e) => { e.returnValue = app.getVersion(); });
  ipcMain.on('elos:platform', (e) => { e.returnValue = process.platform; });
  ipcMain.on('elos:bridge-hit', (_e, payload) => {
    if (!payload || !payload.global || !payload.method) return;
    countHit(payload.global, payload.method, payload.kind === 'implemented' ? 'implemented' : 'stub');
  });

  // ── تحكم النافذة من شاشتهم (authBridge) — كان بدائل صامتة ──
  ipcMain.on('window:minimize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && !win.isDestroyed()) win.minimize();
  });
  ipcMain.on('window:maximize-toggle', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return;
    if (win.isMaximized()) win.unmaximize(); else win.maximize();
  });
  ipcMain.on('window:close', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.on('app:quit', () => app.quit());
  ipcMain.on('app:restart', () => { app.relaunch(); app.quit(); });
  ipcMain.on('app:navigate-login', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && !win.isDestroyed()) win.loadURL(`${APP_ORIGIN}/login.html`);
  });
  ipcMain.on('app:navigate-first-setup', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && !win.isDestroyed()) win.loadURL(`${APP_ORIGIN}/first-setup.html`);
  });
  // فتح خارجي مقيد: واتساب وموقع تيمو فقط — لا أي رابط من الريندرر.
  ipcMain.handle('app:open-external', async (_e, payload) => {
    let url;
    try { url = new URL(String((payload && payload.url) || '')); } catch (_err) { return { ok: false }; }
    const allowed = url.protocol === 'https:'
      && (url.hostname === 'wa.me' || url.hostname === 'inseka.net' || url.hostname.endsWith('.inseka.net'));
    if (!allowed) return { ok: false };
    await shell.openExternal(url.toString());
    return { ok: true };
  });

  // ── النسخ الاحتياطي: dialog حقيقي + استرجاع مرحلي ─────────────────
  // كانا بديلين في preload يرجعان `{canceled:true}` دائمًا، فزرّا
  // الإنشاء والاستعادة في الإعدادات ميتان من الواجهة. الصلاحية نفس
  // حارس مسار create-backup: مدير غير مربوط أو مربوط بالرئيسي فقط.
  const backupActor = (payload) => {
    const sess = backend().auth.session(payload && payload.sessionId, { touch: false });
    if (!sess || sess.role !== 'admin') return null;
    const bound = Number(sess.branchId) || 0;
    if (bound > 0 && bound !== 1) return null;
    return sess;
  };
  ipcMain.handle('backup:save-dialog', async (e, payload) => {
    if (!backupActor(payload)) return { canceled: true, error: 'النسخ الاحتياطي للمدير في الفرع الرئيسي فقط' };
    const win = BrowserWindow.fromWebContents(e.sender);
    const dir = path.join(dataDir(), 'backups');
    try { fs.mkdirSync(dir, { recursive: true }); } catch (_err) { /* dialog يفتح على أي حال */ }
    const out = await dialog.showSaveDialog(win && !win.isDestroyed() ? win : null, {
      title: 'حفظ النسخة الاحتياطية',
      defaultPath: path.join(dir, backupArchive.dailyName()),
      filters: [{ name: 'نسخة Temo', extensions: ['temo'] }],
    });
    if (out.canceled || !out.filePath) return { canceled: true };
    const filePath = /\.temo$/i.test(out.filePath) ? out.filePath : `${out.filePath}.temo`;
    return { canceled: false, filePath };
  });
  ipcMain.handle('backup:restore-dialog', async (e, payload) => {
    const actor = backupActor(payload);
    if (!actor) return { success: false, error: 'الاسترجاع للمدير في الفرع الرئيسي فقط' };
    const win = BrowserWindow.fromWebContents(e.sender);
    const out = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : null, {
      title: 'اختيار نسخة احتياطية للاسترجاع',
      properties: ['openFile'],
      filters: [{ name: 'نسخة Temo', extensions: ['temo'] }],
    });
    if (out.canceled || !out.filePaths || !out.filePaths[0]) return { canceled: true };
    try {
      // تجهيز فقط: تحقق كامل + استخراج جانبي. الاستبدال عند الإقلاع
      // التالي قبل فتح القاعدة، مع نسخة وقائية ورجوع عند الفشل.
      const staged = backupRestore.stageRestore({
        archiveFile: out.filePaths[0],
        dataDir: dataDir(),
        actor,
      });
      try {
        backend().app.db.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
          .run('BACKUP_RESTORE_STAGED', JSON.stringify({ file: path.basename(out.filePaths[0]), tables: staged.tables }), actor.userId);
      } catch (_err) { /* السجل لا يلغي تجهيزًا ناجحًا */ }
      // الشاشة تعلن «جاري إعادة التشغيل» عند success — نمنحها لحظة ثم نعيد.
      setTimeout(() => { app.relaunch(); app.quit(); }, 800);
      return { success: true, tables: staged.tables };
    } catch (err) {
      return { success: false, error: err && err.message ? err.message : 'فشل الاسترجاع' };
    }
  });

  // ── الطباعة: قائمة الطابعات والطباعة الصامتة (print.js) ─────────
  registerPrintIpc({ ipcMain, BrowserWindow, app, dialog, rawPrint: createRawPrint(), log: console });

  // ── الدخول من شاشتهم ────────────────────────────────────────────
  // `js/login-screen.js:554` ينادي `authBridge.sendLoginAttempt({username,
  // password})` وينتظر حدثًا. لا `fetch` — فالجسر هو المدخل، ويصبّ في نفس
  // دالة الدخول التي يخدمها `POST /login`.
  ipcMain.on('auth:login-attempt', async (e, credentials) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || win.isDestroyed()) return;

    let res;
    try {
      res = backend().auth.login({
        username: credentials && credentials.username,
        password: credentials && credentials.password,
      });
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : String(err) };
    }

    if (!res.ok) {
      e.sender.send('auth:login-error', { error: res.error });
      return;
    }

    e.sender.send('auth:login-success', { sessionId: res.sessionId, user: res.user });

    // شاشتهم تحفظ `sessionId` و`currentUser` في localStorage ثم تُعلن
    // «جاري التحويل» — ولا تنتقل. ننتظر الحفظ فعلًا قبل التحميل، وإلا
    // أعدنا تحميل المستند قبل أن يكتب، فيصل الشِل بلا جلسة.
    for (let i = 0; i < 60; i += 1) {
      await sleep(50);
      let stored = null;
      try {
        stored = await e.sender.executeJavaScript("localStorage.getItem('sessionId')", true);
      } catch (_err) { break; }
      if (stored) break;
    }
    // الوجهة تُحسب من صلاحيات **هذا** المستخدم: أول صفحة لها ملف على القرص.
    // بلا هذا كان كل دور يهبط على `app.html` بلا مسار، والشِل يختار لنفسه —
    // والكاشير (الرئيسية والمبيعات مخفيتان عنده) كان يمكن أن يهبط على إطار فارغ.
    if (!win.isDestroyed()) win.loadURL(`${APP_ORIGIN}/${entryPage(res.user)}`);
  });
}

/**
 * إقلاع الشبكة المحلية — في وضع المضيف وحده.
 *
 * الفشل هنا لا يُسقِط التطبيق: المضيف يبيع محليًا ولو تعذّرت الشبكة. لكنه
 * لا يُسكَت عنه — يُكتب في السجل ويُعلَن في الحالة، فلا يظن التاجر أن
 * الشاشات موصولة وهي ليست.
 */
function startLan() {
  try {
    const service = lan();
    service.ensureRegistry();
    if (deviceModeState().is('host')) {
      service.startHost().then((res) => {
        if (!res.ok) console.error(`[lan] ${res.message || res.code}`);
      }).catch((err) => console.error('[lan] فشل الإقلاع:', err && err.message));
    }
    return { ok: true };
  } catch (err) {
    console.error('[lan] لم تبدأ:', err && err.message ? err.message : err);
    return { ok: false, error: err };
  }
}

app.whenReady().then(() => {
  // الخاسر في سباق النسخة الواحدة: لا يصل إلى هنا أصلًا بعد `app.quit()`,
  // وهذا الحرس يمنع أي إقلاع جزئي لو وصل.
  if (!HAS_SINGLE_INSTANCE) return;
  // استرجاع مجهَّز من الجلسة السابقة: يُطبَّق قبل فتح أي قاعدة، مع
  // نسخة وقائية ورجوع عند الفشل. الفشل يُسجَّل ولا يمنع الإقلاع.
  try {
    const restored = backupRestore.applyPendingRestore({ dataDir: dataDir() });
    if (restored.applied) {
      process.stderr.write(`[backup] restore applied tables=${restored.tables} protective=${restored.protective}\n`);
    } else if (restored.reason === 'failed' || restored.reason === 'bad-marker') {
      console.error('[backup] restore not applied:', restored.error);
    }
  } catch (err) {
    console.error('[backup] restore apply error:', err && err.message ? err.message : err);
  }
  blockNetwork();
  serveRenderer();
  registerBridgeIpc();

  // ── معالج واحد، مدخلان: بروتوكول داخلي، ومنفذ على الشبكة المحلية ──
  // نحتفظ به في متغيّر لأن خادم الشبكة يخدم **نفس الدالة**: لا نسخة شبكية
  // من البيع، بل نفس السطر.
  const elosDbHandler = createElosDb({
    backend,
    lan: () => lan(),
    counter: (route, method, kind) => countHit('elos-db', `${method} ${route}`.trim(), kind),
  });
  elosDbHandlerRef = elosDbHandler;
  // ── وضع العميل: نفس البروتوكول، وجهة أخرى ──
  // الريندرر لا يعرف أنه على جهاز فرعي: ينادي `elos-db://` كما ينادي
  // دائمًا. هنا فقط يُقرَّر إن كان الطلب يُخدَم محليًا أو يُمرَّر إلى
  // المضيف. لا تعديل على الشجرة المنسوخة، والبوابة تبقى مغلقة عليها.
  const serveElosDb = async (request) => {
    // مسارات إعداد الشبكة تُخدم محليًّا دائمًا (هي التي تُنشئ الربط)،
    // وما عداها في وضع العميل يُوكَّل للمضيف.
    const rawRoute = String(request.url || '').replace(/^elos-db:\/\//, '').split('?')[0];
    const localNetwork = /^api\/network\/(discover|test-connection|register-client|ping|client-info|current-config|local-ips)$/.test(rawRoute);
    if (deviceModeState().is('client') && !localNetwork) return lan().client.proxy(request);
    const response = await elosDbHandler(request);
    // S5: قبول/رفض طلب حجز ناجح محليًا يحدّث شارة الشل فورًا.
    try {
      const route = new URL(request.url).pathname.replace(/^\//, '');
      if (response.ok && (route === 'store-requests/accept' || route === 'store-requests/reject')) {
        const data = await response.clone().json().catch(() => ({}));
        const payload = {
          reason: route.endsWith('accept') ? 'accepted' : 'rejected',
          count: null, pending: null,
          id: data && data.request ? data.request.id : null,
        };
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send('store-requests:changed', payload);
        }
      }
    } catch (_err) { /* الشارة تُحدَّث بالاستطلاع أيضًا */ }
    return response;
  };
  protocol.handle('elos-db', serveElosDb);

  // S5 gate fix: واجهتنا المملوكة لا تستخدم fetch (بوابة الشبكة تمنعه
  // خارج net/) — IPC بقائمة مسارات صريحة إلى نفس المعالج الداخلي.
  const STORE_API_ROUTES = new Set([
    'current-user-role', 'store/settings', 'store/summary', 'store/items',
    'store/listing', 'store/listings-bulk', 'store/photos',
    'store-requests', 'store-requests/count', 'store-requests/candidates',
    'store-requests/accept', 'store-requests/reject',
    'storefront/catalog', 'storefront/item', 'storefront/cart',
    'storefront/checkout', 'storefront/order', 'storefront/orders',
    'storefront/orders/accept', 'storefront/orders/reject',
    'scanner/lookup', 'wa-queue/enqueue', 'wa-queue/status',
    // بيانات نوفمبر التجريبية (واجهة مملوكة): حالة وزرع وتصفير
    // على نفس معالج elos-db، والتصفير بجلسة أدمن في x-session-id.
    'demo/status', 'demo/seed', 'demo/reset',
    // توصيل القضبان (واجهة مملوكة): قراءات صفحات الكيانات والبحث والمهام
    // على نفس معالج elos-db — لا مسار جديد في الباك إند.
    'clients', 'sales', 'installment-plans', 'installment-due', 'repairs',
    'suppliers', 'purchases', 'inventory', 'dashboard-alerts',
    'safe-balance', 'reminders', 'branches', 'blacklist',
  ]);
  // مسارات القضبان ذات المعاملات: قراءة فقط، ما عدا تحصيل القسط الحالي
  // (installment-pay) الذي ينعكس في الخزنة من الباك إند نفسه.
  const RAILS_GET_PREFIXES = ['device-history/', 'check-imei/', 'invoice/'];
  const railsRouteAllowed = (route, method) =>
    (method === 'GET' && RAILS_GET_PREFIXES.some((pre) => route.startsWith(pre)))
    || (method === 'POST' && /^installment-pay\/\d+$/.test(route));
  ipcMain.handle('store:api', async (_e, payload) => {
    const raw = String((payload && payload.path) || '');
    const route = raw.split('?')[0];
    const method = payload.method === 'POST' ? 'POST' : 'GET';
    if (!STORE_API_ROUTES.has(route) && !railsRouteAllowed(route, method)) return { ok: false, status: 404, data: { ok: false, error: 'route not allowed' } };
    const headers = { 'content-type': 'application/json' };
    if (payload.sessionId) headers['x-session-id'] = String(payload.sessionId);
    const request = new Request(`elos-db://${raw}`, {
      method, headers, body: method === 'POST' ? (payload.body || '{}') : undefined,
    });
    const response = await serveElosDb(request);
    const data = await response.clone().json().catch(() => ({}));
    return { ok: response.ok, status: response.status, data };
  });
  // استعادة كلمة المرور بكود بريدي: شبكة main وحدها إلى inseka.net،
  // والتوكن في ذاكرة main — لا يصل للريندرر ولا يُقبل منه.
  registerPasswordResetIpc(ipcMain, createPasswordReset({
    getAuth: () => backend().auth,
    getDeviceBinding: () => backend().licence.binding(),
  }));
  ipcMain.handle('store:open-whatsapp', async (_e, payload) => {
    const phone = String((payload && payload.phone) || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(phone)) return { ok: false };
    await shell.openExternal(`https://wa.me/${phone}`);
    return { ok: true };
  });

  // ── الشبكة المحلية: في وضع المضيف وحده ──
  // سجل الأجهزة في قاعدة الميتا (لا قاعدة المرجع: عدد جداولها عقد)،
  // والمصادقة قبل أي منطق أعمال. أي فشل هنا لا يُسقِط التطبيق: المضيف
  // يبيع محليًا ولو تعذّرت الشبكة — والفشل يُعلَن في السجل لا يُخفى.
  startLan();
  registerLanBridgeIpc({
    ipcMain,
    // قناتا النسخ مسجّلتان أعلاه بحارس جلسة/مدير/فرع رئيسي (workflows)؛
    // تسجيلهما هنا ثانيةً يُسقط Electron بـsecond handler.
    backupDialogs: false,
    lan: lan(),
    dialog,
    getWindow: (e) => BrowserWindow.fromWebContents(e.sender),
    session: session.defaultSession,
    getVersion: () => app.getVersion(),
    dataDir: dataDir(),
    relaunch: () => { app.relaunch(); app.quit(); },
    heldWarm: () => {
      const held = backend().held;
      const out = held && typeof held.listHeld === 'function' ? held.listHeld({}, null) : null;
      return Array.isArray(out) ? out.length : (out && Array.isArray(out.rows) ? out.rows.length : null);
    },
  });

  // ── كل القنوات في مكان واحد: القائمة من ipc.js، والتنفيذ من نفس الملف ──
  registerIpc(ipcMain, { backend, status: safeStatus });

  // ── نبضة الترخيص (Audit F2): عند الإقلاع وكل بضع ساعات، ما دام مفتاح
  // محفوظ. غير حاجبة: تُطلق ولا تُنتظر، فالإقلاع وفتح النافذة لا يقفان
  // على شبكة، وسياسة البوابة كما هي لم تُمسّ. فشل النقل يبقي آخر حالة
  // متحققة؛ وجواب إيقاف موقّع مربوط يحلّ محلّها في الحالة المحفوظة.
  if (!SMOKE) {
    try {
      backend().licence.startHeartbeat({
        onResult: (out) => process.stderr.write(
          `[licence] heartbeat outcome=${out.outcome} reason=${out.reason || '-'} sell=${out.sell}\n`
        ),
        onError: (err) => console.error('[licence] heartbeat:', err && err.message ? err.message : err),
      });
    } catch (err) {
      console.error('[licence] heartbeat not started:', err && err.message ? err.message : err);
    }
  }

  // ── المحدّث: حسم تثبيت سابق عند الإقلاع، وفحص بيان موقّع دوريًا.
  // غير حاجب؛ التنزيل/التثبيت فعل مدير صريح، لا صامت أبدًا.
  if (!SMOKE) {
    try {
      const settled = backend().updater.confirmOnBoot();
      if (settled.outcome !== 'none') {
        process.stderr.write(`[update] boot outcome=${settled.outcome} current=${settled.current}\n`);
      }
      backend().updater.startChecks({
        onResult: (out) => process.stderr.write(
          `[update] check outcome=${out.outcome} latest=${out.latest || '-'} available=${out.updateAvailable}\n`
        ),
        onError: (err) => console.error('[update] check:', err && err.message ? err.message : err),
      });
    } catch (err) {
      console.error('[update] not started:', err && err.message ? err.message : err);
    }
  }

  // المرحلة 19 — S1: نسخة يومية تلقائية في مجموعة متدحرجة. المؤقّت `unref`
  // فلا يمنع الخروج، وفشلها لا يُسقِط التطبيق — التاجر يبيع، والنسخة تُعاد.
  try {
    backupSchedule.startDaily({
      backend,
      dataDir: dataDir(),
      keep: 7,
      appVersion: app.getVersion(),
      // رفع مشفر للهب بعد النسخة المحلية؛ الفشل يظهر في حالة الهب ولا يُخفى.
      onCreated: (file) => {
        backend().hub.uploadBackupFile(file, { label: 'daily' })
          .catch((err) => console.error('[hub] backup upload:', err.message));
      },
    });
    backend().hub.startTimers();
  } catch (err) {
    console.error('[backup] scheduler not started:', err.message);
  }

  if (SMOKE) {
    const res = safeStatus();
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (appDb) appDb.close();
    // بوابة حقيقية: صف مخالف لعقد المرجع = خروج غير صفري، لا ok صامت.
    const rowsOk = res.ok && Array.isArray(res.status.rows)
      && res.status.rows.every((r) => r.ok !== false);
    app.exit(rowsOk ? 0 : 1);
    return;
  }

  // حَمالات الإقلاع تحتاج مستخدمًا: كل مسار يرفض بلا جلسة. البذر هنا
  // صريحًا **قبل** فتح النافذة، فلا تعتمد اللقطة على قاعدة سبق بذرها،
  // ولا تفتح النافذة على شاشة التنصيب ثم تتغيّر تحتها.
  if (P9_DIR || P13_DIR || P15_DIR) ensureDemoUsers();

  const win = createWindow(!CAPTURE);

  if (CAPTURE) {
    // وضع التقاط لقطة واحدة — للتحقق البصري فقط، لا يُستخدم في المنتج
    win.webContents.once('did-finish-load', async () => {
      try {
        await new Promise((r) => setTimeout(r, 1200));
        if (CAPTURE_LOGIN) {
          // التقاط فقط: نصل إلى الشِل بالطريق الذي يسلكه الإنسان — مفتاح
          // الجلسة في localStorage، وهو مفتاحهم لا مفتاحنا — ثم ننتقل إلى
          // `app.html`. لا شيء هنا يعمل إلا بوجود `--capture-login`.
          //
          // والانتقال من main لا من الصفحة: `will-navigate` يمنع كل تنقّل
          // يبدأ من المستند، وهذا مقصود في المنتج. `loadURL` ليس تنقّلًا
          // داخليًا، فيمرّ.
          await win.webContents.executeJavaScript(
            `localStorage.setItem('sessionId', ${JSON.stringify(CAPTURE_LOGIN)});`
          );
          await win.loadURL(`${APP_ORIGIN}/${CAPTURE_PAGE || 'app.html'}`);
          await new Promise((r) => setTimeout(r, 3500));
        }
        const image = await win.webContents.capturePage();
        fs.writeFileSync(CAPTURE, image.toPNG());
        process.stdout.write(JSON.stringify({ captured: CAPTURE }) + '\n');
        if (appDb) { appDb.close(); appDb = null; }
        app.exit(0);
      } catch (err) {
        process.stderr.write(String(err && err.stack ? err.stack : err) + '\n');
        app.exit(1);
      }
    });
  }

  if (P9_DIR) runPhase9(win, P9_DIR);
  if (P13_DIR) runPhase13(win, P13_DIR);
  if (P15_DIR) runPhase15(win, P15_DIR);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (appDb) { appDb.close(); appDb = null; }
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (appDb) { appDb.close(); appDb = null; sliceDb = null; returnsDb = null; devicesDb = null; }
});

// ══════════════════════════════════════════════════════════════════
// حَمالة إقلاع المرحلة 9: تفتح شجرتهم، تنتظر السكون، تكتب تقرير
// البدائل، ثم تلتقط الشاشتين 1440×900. ليست جزءًا من المنتج.
//
// كل ما تكتبه تحت artifacts/phase9/. ولا تلمس شجرةهم.
// ══════════════════════════════════════════════════════════════════

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ══════════════════════════════════════════════════════════════════
// المرحلة 13 — الحسابات التجريبية، والدخول من شاشتهم، ولقطتا الشريط.
//
// كل ما هنا يعمل داخل النافذة الحقيقية: يكتب في خانات شاشة دخولهم
// ويضغط زرّهم. لا شاشة دخول ثانية نكتبها، ولا كلمة مرور تُمرَّر عبر
// `executeJavaScript` إلى منطق خاص بنا — النموذج نفسه الذي يراه المستخدم.
// ══════════════════════════════════════════════════════════════════

const DEMO_USERS = [
  { username: 'owner', password: 'owner-1234', fullName: 'مالك المحل', role: 'admin', branchId: 0 },
  { username: 'manager', password: 'manager-1234', fullName: 'مدير الفرع', role: 'manager', branchId: 0 },
  { username: 'cashier', password: 'cashier-1234', fullName: 'كاشير', role: 'cashier', branchId: 0 },
];

/** يبذر الحسابات التجريبية إن غابت — لا يلمس موجودًا. */
function ensureDemoUsers() {
  const { auth: a } = backend();
  return seedDemoUsers(a);
}

/** ينتظر أن يصير عنوان النافذة مطابقًا لـ`re` — أو ينتهي الوقت. */
async function waitForUrl(win, re, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (win.isDestroyed()) return false;
    if (re.test(win.webContents.getURL())) return true;
    await sleep(150);
  }
  return false;
}

/**
 * يدخل بشاشتهم: يكتب الخانتين ويُرسل النموذج.
 * يرجّع `'ok'` أو نصّ الخطأ الظاهر على شاشتهم — لا تخمين.
 */
async function loginAs(win, username, password) {
  if (!/login\.html/.test(win.webContents.getURL())) {
    await win.loadURL(`${APP_ORIGIN}/login.html`);
    await waitForUrl(win, /login\.html/);
    await sleep(900); // سكربتات الشاشة تُهيّئ النموذج
  }

  const submitted = await win.webContents.executeJavaScript(`(() => {
    const u = document.getElementById('usernameField');
    const p = document.getElementById('passwordField');
    const f = document.getElementById('usernameForm');
    if (!u || !p || !f) return 'no-form';
    u.value = ${JSON.stringify(username)};
    p.value = ${JSON.stringify(password)};
    f.requestSubmit();
    return 'submitted';
  })()`);
  if (submitted !== 'submitted') return submitted;

  const ok = await waitForUrl(win, /app\.html/, 20000);
  if (ok) return 'ok';

  const err = await win.webContents.executeJavaScript(
    "(() => { const e = document.getElementById('error'); return e ? e.textContent : ''; })()"
  );
  return `failed:${err || 'no-error-text'}`;
}

/** يخرج من الشِل كما يفعل زرّهم، وينتظر عودة شاشة الدخول. */
async function logoutViaUi(win) {
  await win.webContents.executeJavaScript(
    "(() => { if (typeof window.logout === 'function') { window.logout(); return true; } return false; })()"
  );
  return waitForUrl(win, /login\.html/, 15000);
}

/**
 * حالة الشريط: كل عنصر، ظاهرًا أو مخفيًا.
 *
 * القياس على **النمط السطري** (`el.style.display`) لا على المحسوب:
 * `applyNavPermissions` (`spa/app.js:371`) يخفي بكتابة `display:none` على
 * العنصر نفسه. أما المحسوب فيقول `none` لكل بند داخل قائمة منسدلة مغلقة —
 * حتى عند المالك — لأن القائمة نفسها مخفية بالـCSS. الخلط بين الاثنين
 * كان سيقول «المالك يرى 5» وهو يرى 39.
 */
const DOCK_PROBE = `(() => {
  const items = Array.from(document.querySelectorAll('#app-dock .nav-item[data-route]'));
  const groups = Array.from(document.querySelectorAll('#app-dock .nav-dropdown.dock-group'));
  const on = (el) => el.style.display !== 'none';
  return {
    href: location.href,
    user: window.currentUser ? {
      username: window.currentUser.username,
      role: window.currentUser.role,
      pages: window.currentUser.permissions ? window.currentUser.permissions.pages : null,
      resources: window.currentUser.permissions ? Object.keys(window.currentUser.permissions.resources || {}) : null,
    } : null,
    total: items.length,
    visible: items.filter(on).map((el) => el.dataset.route),
    hidden: items.filter((el) => !on(el)).map((el) => el.dataset.route),
    groups: groups.map((g) => ({ id: g.id, visible: on(g), permission: g.dataset.permission || null })),
    roleLabel: (document.getElementById('userRole') || {}).textContent || null,
    fullscreen: document.body.classList.contains('fullscreen-mode'),
  };
})()`;

/**
 * يفتح مجموعة «الحسابات» في الشريط — حالة عرض، لا تغيير في الصلاحيات.
 *
 * لماذا هذه المجموعة وحدها: قوائمهم تُفتح واحدة واحدة (`toggleDropdown`
 * يغلق ما سواها)، وفتح الست معًا يركّبها فوق بعضها فتصير الصورة غير
 * مقروءة. و«الحسابات» هي أوسع مجموعة (ثمانية بنود) وأكثرها افتراقًا بين
 * المالك والكاشير — ففيها يظهر أثر الصلاحية بندًا بندًا. أمّا حالة الـ39
 * كلها فمسجَّلة في `dock-*.json`، لا في الصورة.
 */
const OPEN_ACCOUNTS_MENU = `(() => {
  const el = document.getElementById('accountsDropdown');
  if (!el) return false;
  el.classList.add('open');
  return true;
})()`;

async function runPhase13(win, outDir) {
  fs.mkdirSync(outDir, { recursive: true });

  const paint = () => win.webContents.executeJavaScript(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'
  );

  const result = { ok: false, out: outDir, logins: {}, shots: {} };

  try {
    if (!win.webContents.isLoading()) { /* already */ } else {
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
    }
    await sleep(1500);

    for (const who of ['owner', 'cashier']) {
      const creds = DEMO_USERS.find((u) => u.username === who);
      const how = await loginAs(win, creds.username, creds.password);
      result.logins[who] = how;
      if (how !== 'ok') throw new Error(`دخول ${who} فشل: ${how}`);

      // الشِل يستقرّ: يقرأ current-user-role ويطبّق الشريط (مرتين: فورًا
      // وبعد 1.5s — `spa/app.js:330`).
      await sleep(4500);

      const probe = await win.webContents.executeJavaScript(DOCK_PROBE);
      fs.writeFileSync(path.join(outDir, `dock-${who}.json`), JSON.stringify(probe, null, 2));

      // اللقطة: نفتح «الحسابات» أولًا. بندٌ داخل قائمة مغلقة لا يظهر في
      // صورة حتى لو كان مسموحًا؛ فتحها حالة عرض لا صلاحية — المخفي يبقى
      // مخفيًا لأن `display:none` مكتوب عليه من `applyNavPermissions`.
      await win.webContents.executeJavaScript(OPEN_ACCOUNTS_MENU);
      await sleep(500);
      await paint();
      fs.writeFileSync(path.join(outDir, `dock-${who}.png`), (await win.webContents.capturePage()).toPNG());

      // ردّ `current-user-role` كما يصل الشاشة — دليل لا وصف.
      const role = await win.webContents.executeJavaScript(`(async () => {
        const sid = localStorage.getItem('sessionId') || '';
        const res = await fetch('elos-db://current-user-role', { headers: { 'x-session-id': sid } });
        return { status: res.status, body: await res.json() };
      })()`);
      fs.writeFileSync(path.join(outDir, `role-${who}.json`), JSON.stringify(role, null, 2));

      result.shots[who] = { visible: probe.visible.length, hidden: probe.hidden.length, total: probe.total };

      if (who !== 'cashier') {
        const out = await logoutViaUi(win);
        if (!out) throw new Error('الخروج لم يُعِد شاشة الدخول');
        await sleep(1200);
      }
    }

    result.ok = true;
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (err) {
    process.stderr.write(`[phase13] ${err && err.stack ? err.stack : err}\n`);
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = 1;
  } finally {
    if (appDb) { appDb.close(); appDb = null; }
    app.exit(process.exitCode || 0);
  }
}


const FRAME_INFO = `(() => {
  const f = document.getElementById('page-iframe') || document.querySelector('#page-container iframe');
  const nav = document.querySelector('#app-dock .dock-nav');
  const active = document.querySelector('#app-dock .nav-item.active');
  return {
    href: location.href,
    title: document.title,
    dockItems: document.querySelectorAll('#app-dock .nav-item').length,
    dockAnchors: document.querySelectorAll('#app-dock a').length,
    dockGroups: document.querySelectorAll('#app-dock .nav-dropdown').length,
    container: document.getElementById('page-container') ? document.getElementById('page-container').children.length : -1,
    containerClass: document.getElementById('page-container') ? document.getElementById('page-container').className : null,
    containerTags: Array.from(document.querySelectorAll('#page-container > *')).map((el) => ({
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      cls: (el.className || '').toString().slice(0, 60),
      h: Math.round(el.getBoundingClientRect().height),
      w: Math.round(el.getBoundingClientRect().width),
      display: getComputedStyle(el).display,
      opacity: getComputedStyle(el).opacity,
      visibility: getComputedStyle(el).visibility,
      position: getComputedStyle(el).position,
      top: Math.round(el.getBoundingClientRect().top),
      left: Math.round(el.getBoundingClientRect().left),
      transform: getComputedStyle(el).transform,
    })),
    bridge: {
      authBridge: typeof window.authBridge,
      printBridge: typeof window.printBridge,
      elosHeld: typeof window.elosHeld,
      api: typeof window.api,
      token: window.ELOS_LOCAL_TOKEN,
      version: window.ELOS_APP_VERSION,
      platform: window.ELOS_PLATFORM,
    },
    containerScroll: (document.getElementById('page-container') || {}).scrollTop,
    bodyScroll: document.scrollingElement ? document.scrollingElement.scrollTop : null,
    containerText: (document.getElementById('page-container') || {}).innerText
      ? document.getElementById('page-container').innerText.trim().slice(0, 200) : '',
    dockWidth: nav ? nav.scrollWidth : 0,
    dockClient: nav ? nav.clientWidth : 0,
    activeRoute: active && active.dataset ? active.dataset.route : null,
    iframeSrc: f ? f.getAttribute('src') : null,
    iframeBridge: (() => {
      try {
        const w = f && f.contentWindow;
        if (!w) return null;
        // String(...) لا القيمة كما هي: JSON.stringify يُسقط المفتاح إذا كان
        // undefined، فيغيب الدليل ويبقى السؤال. النصّ لا يُسقط شيئًا.
        return {
          authBridge: typeof w.authBridge,
          printBridge: typeof w.printBridge,
          elosHeld: typeof w.elosHeld,
          preloadValue: String(w.ELOS_PLATFORM),
          origin: String(w.location.origin),
          ready: String(w.document.readyState),
          hasElosDb: String(typeof w.fetch),
        };
      } catch (e) { return { error: 'blocked:' + e.message }; }
    })(),
    iframeFrames: document.querySelectorAll('iframe').length,
    size: [window.innerWidth, window.innerHeight],
    fontFamily: getComputedStyle(document.body).fontFamily,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  };
})()`;

/**
 * الانتقال من الشريط نفسه أولًا — فذلك ما يُثبت أن الشريط يعمل. ولو لم
 * يتغيّر المسار النشط (تزاحم مع تحميل سابق)، نُنادي راوترهم العلني
 * `window.router.navigate` بدل تخمين نقر ثانٍ. الطريقة تُسجَّل في التقرير.
 *
 * استُخرجت من `runPhase9` في المرحلة 15 لأن لقطات التقارير تحتاج نفس
 * الانتقال — لا نسخة ثانية تنحرف عن الأولى.
 */
async function gotoRoute(win, route) {
  const clicked = await win.webContents.executeJavaScript(`(() => {
    const el = document.querySelector('#app-dock [data-route="${route}"]');
    if (!el) return false;
    el.click();
    return true;
  })()`);
  await sleep(1500);
  let active = await win.webContents.executeJavaScript(
    "(() => { const a = document.querySelector('#app-dock .nav-item.active'); return a && a.dataset ? a.dataset.route : null; })()"
  );
  if (active === route) return 'dock';

  await win.webContents.executeJavaScript(`(() => {
    if (window.router && typeof window.router.navigate === 'function') window.router.navigate('${route}');
  })()`);
  await sleep(2500);
  active = await win.webContents.executeJavaScript(
    "(() => { const a = document.querySelector('#app-dock .nav-item.active'); return a && a.dataset ? a.dataset.route : null; })()"
  );
  return active === route ? 'router' : `failed(clicked=${clicked},active=${active})`;
}

async function runPhase9(win, outDir) {
  fs.mkdirSync(outDir, { recursive: true });

  /**
   * إطار مزدوج قبل الالتقاط: نافذة مخفية يخنقها Chromium فتُلتقط لقطة
   * قديمة. النافذة هنا مرئية، والانتظار إطارين يضمن أن ما نلتقطه رُسم.
   */
  const paint = () => win.webContents.executeJavaScript(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'
  );

  /** الانتقال — دالة واحدة مشتركة مع المرحلة 15. */
  const goto = (route) => gotoRoute(win, route);

  try {
    await new Promise((resolve) => {
      if (!win.webContents.isLoading()) return resolve();
      win.webContents.once('did-finish-load', resolve);
    });

    // ── الدخول أولًا (المرحلة 13) ──
    // بعد البوابة، لا مسار يخدم بلا جلسة، فالشِل بلا مستخدم يبقى فارغًا.
    // ندخل بالمالك — وهو من يرى العناصر التسعة والثلاثين، وهو ما يقيسه
    // t72. الحسابات تُبذر قبل فتح النافذة في `whenReady`.
    const entered = await loginAs(win, 'owner', 'owner-1234');
    if (entered !== 'ok') throw new Error(`دخول المالك فشل: ${entered}`);

    // انتظر السكون: الشِل استقرّ، والطلبات سكنت.
    await sleep(3500);

    // مسبار: نداء واحد مباشر على الجسر للتأكد أن العدّاد يصل من الريندرر
    await win.webContents.executeJavaScript(
      "(() => { try { window.printBridge.getPrinters(); window.authBridge.getAppVersion(); return true; } catch (e) { return String(e); } })()"
    );
    await sleep(300);

    const home = await win.webContents.executeJavaScript(FRAME_INFO);
    fs.writeFileSync(path.join(outDir, 'boot-home.json'), JSON.stringify(home, null, 2));
    await paint();
    fs.writeFileSync(path.join(outDir, 'home.png'), (await win.webContents.capturePage()).toPNG());

    // ── نقطة البيع: من الشريط نفسه، لا بتحميل مباشر ──
    const via = await goto('pos');
    await sleep(4000);
    const pos = await win.webContents.executeJavaScript(FRAME_INFO);
    fs.writeFileSync(path.join(outDir, 'boot-pos.json'), JSON.stringify(pos, null, 2));
    await paint();
    fs.writeFileSync(path.join(outDir, 'pos.png'), (await win.webContents.capturePage()).toPNG());

    // ── بقية الشاشات التي وُصلت في المرحلة 10 ──
    // لقطة لكل قسم من أقسام التوصيل، وكلها بنفس المقاس ونفس الشريط.
    // `users` أُضيفت في المرحلة 14: شاشة المستخدمين صارت تُخدم من
    // `auth_users`، واللقطة هي الدليل على أنها ليست إطارًا فارغًا.
    const shots = {};
    for (const route of ['clients', 'inventory', 'sales', 'users']) {
      const how = await goto(route);
      await sleep(3500);
      const probe = await win.webContents.executeJavaScript(FRAME_INFO);
      fs.writeFileSync(path.join(outDir, `boot-${route}.json`), JSON.stringify(probe, null, 2));
      await paint();
      fs.writeFileSync(path.join(outDir, `${route}.png`), (await win.webContents.capturePage()).toPNG());
      shots[route] = { via: how, active: probe.activeRoute };
    }

    fs.writeFileSync(path.join(outDir, 'stub-report.json'), JSON.stringify(stubReport(), null, 2));

    process.stdout.write(JSON.stringify({
      ok: true,
      out: outDir,
      homeRoute: home.activeRoute,
      posRoute: pos.activeRoute,
      posVia: via,
      shots,
      stubReport: path.join(outDir, 'stub-report.json'),
    }) + '\n');
  } catch (err) {
    process.stderr.write(`[phase9] ${err && err.stack ? err.stack : err}\n`);
    try {
      fs.writeFileSync(path.join(outDir, 'stub-report.json'), JSON.stringify(stubReport(), null, 2));
    } catch (_e) { /* لا شيء */ }
    process.exitCode = 1;
  } finally {
    if (appDb) { appDb.close(); appDb = null; }
    app.exit(process.exitCode || 0);
  }
}

// ══════════════════════════════════════════════════════════════════
// المرحلة 15 — لقطة لكل تبويب تقرير، مع الأرقام التي عليه.
//
// شاشة التقارير تعيش في إطار (`reports.html`)، و`switchTab` دالتهم العلنية
// داخل ذلك الإطار. فنناديها من هناك — لا نقر على عنصر بحثًا عن زرّ قد
// يتغيّر موضعه. وبعد كل تبديل نقرأ نصّ اللوحة النشطة نفسها: الأرقام التي
// تُصوَّر هي الأرقام التي تُسجَّل، فلا صورة بلا قيمة ولا قيمة بلا صورة.
// ══════════════════════════════════════════════════════════════════

/** تبويبات `reports.html` كما هي في ملفهم — الاثنان والعشرون. */
const REPORTS_TABS = [
  'dailyReport', 'monthlyReport', 'dashboard', 'devices', 'accessories', 'repairParts',
  'lowStock', 'productHistory', 'sales', 'salesReturns', 'purchases', 'purchaseReturns',
  'invoices', 'repairs', 'profits', 'taxEstimate', 'capital', 'cashflow', 'expenses',
  'moneyTransfers', 'clients', 'partners',
];

/**
 * يقرأ اللوحة النشطة للتبويب: نصّها، وجداولها، والأرقام الظاهرة عليها.
 * `empty` ليس حكمًا — هو مجرّد رصد لعبارة «لا توجد بيانات» إن ظهرت،
 * حتى يُسمّى التبويب الفارغ في التقرير بدل أن يمرّ صامتًا.
 */
function tabProbeSource(tab) {
  return `(() => {
    const f = document.getElementById('page-iframe') || document.querySelector('#page-container iframe');
    if (!f) return { error: 'no-iframe' };
    const d = f.contentDocument;
    const w = f.contentWindow;
    if (!d || !w) return { error: 'no-doc', src: f.getAttribute('src') };
    const panel = d.getElementById(${JSON.stringify(`${tab}Panel`)});
    if (!panel) {
      return { error: 'no-panel', src: f.getAttribute('src'),
        panels: Array.from(d.querySelectorAll('.panel')).map((p) => p.id) };
    }
    const text = (panel.innerText || '').replace(/\\u00a0/g, ' ').trim();
    const numbers = Array.from(new Set((text.match(/-?\\d[\\d,]*\\.?\\d*/g) || [])))
      .filter((n) => n.replace(/[^0-9]/g, '').length > 0);
    return {
      tab: ${JSON.stringify(tab)},
      src: f.getAttribute('src'),
      active: panel.classList.contains('active'),
      display: getComputedStyle(panel).display,
      tables: panel.querySelectorAll('table').length,
      rows: panel.querySelectorAll('table tbody tr').length,
      headers: Array.from(panel.querySelectorAll('table thead th')).map((th) => th.innerText.trim()).slice(0, 12),
      firstRow: Array.from(panel.querySelectorAll('table tbody tr')).slice(0, 2)
        .map((tr) => Array.from(tr.cells).map((c) => c.innerText.trim()).slice(0, 10)),
      numbers: numbers.slice(0, 40),
      empty: /لا توجد بيانات|لا توجد نتائج|لا يوجد/.test(text),
      loading: /جار[يى] التحميل/.test(text),
      textLength: text.length,
      text: text.slice(0, 1600),
    };
  })()`;
}

async function runPhase15(win, outDir) {
  fs.mkdirSync(outDir, { recursive: true });

  const paint = () => win.webContents.executeJavaScript(
    'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))'
  );

  const result = { ok: false, out: outDir, via: null, tabs: {}, failures: [] };

  try {
    await new Promise((resolve) => {
      if (!win.webContents.isLoading()) return resolve();
      win.webContents.once('did-finish-load', resolve);
    });

    const entered = await loginAs(win, 'owner', 'owner-1234');
    if (entered !== 'ok') throw new Error(`دخول المالك فشل: ${entered}`);
    await sleep(3500);

    const via = await gotoRoute(win, 'reports');
    result.via = via;
    await sleep(4000);

    // الإطار يحتاج تحميلًا كاملًا قبل أن تُعرَّف `switchTab` عليه.
    let ready = 'timeout';
    for (let i = 0; i < 40; i += 1) {
      ready = await win.webContents.executeJavaScript(`(() => {
        const f = document.getElementById('page-iframe') || document.querySelector('#page-container iframe');
        if (!f || !f.contentWindow) return 'no-iframe';
        if (f.contentDocument && f.contentDocument.readyState !== 'complete') return 'loading';
        if (typeof f.contentWindow.switchTab !== 'function') return 'no-switchTab';
        return 'ok';
      })()`);
      if (ready === 'ok') break;
      await sleep(500);
    }
    if (ready !== 'ok') throw new Error(`إطار التقارير غير جاهز: ${ready}`);

    for (const tab of REPORTS_TABS) {
      const switched = await win.webContents.executeJavaScript(`(async () => {
        const f = document.getElementById('page-iframe') || document.querySelector('#page-container iframe');
        try { await f.contentWindow.switchTab(${JSON.stringify(tab)}); return 'ok'; }
        catch (e) { return 'throw:' + (e && e.message); }
      })()`);

      // تبويب واحد لا يعرض شيئًا بلا سؤال: «تاريخ منتج» شاشة بحث، لا جدولًا
      // يُحمَّل وحده. نكتب كلمة في خانتها ونفتح أول نتيجة — كما يفعل المستخدم،
      // وإلا صُوِّر التبويب فارغًا وقيل «يعمل».
      let acted = null;
      if (tab === 'productHistory') {
        acted = await win.webContents.executeJavaScript(`(async () => {
          const f = document.getElementById('page-iframe') || document.querySelector('#page-container iframe');
          const d = f.contentDocument;
          const input = d.getElementById('productHistorySearch');
          if (!input) return 'no-input';
          input.value = 'iPhone';
          input.dispatchEvent(new f.contentWindow.Event('input', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 1200));
          const first = d.querySelector('#productSearchResults [onclick]');
          if (!first) return 'no-result';
          first.click();
          await new Promise((r) => setTimeout(r, 1200));
          return 'ok';
        })()`);
      }

      // البيانات تُجلب بـ`fetch('elos-db://…')` بعد تبديل اللوحة — الانتظار
      // هنا انتظار شبكة داخلية، لا زخرفة.
      await sleep(tab === 'dashboard' || tab === 'capital' || tab === 'taxEstimate' ? 2600 : 1800);

      const probe = await win.webContents.executeJavaScript(tabProbeSource(tab));
      probe.switched = switched;
      probe.acted = acted;
      fs.writeFileSync(path.join(outDir, `reports-${tab}.json`), JSON.stringify(probe, null, 2));

      await paint();
      fs.writeFileSync(path.join(outDir, `reports-${tab}.png`), (await win.webContents.capturePage()).toPNG());

      result.tabs[tab] = {
        switched,
        acted,
        error: probe.error || null,
        active: probe.active === true,
        rows: probe.rows || 0,
        numbers: (probe.numbers || []).length,
        empty: probe.empty === true,
        loading: probe.loading === true,
        textLength: probe.textLength || 0,
        sample: (probe.numbers || []).slice(0, 6),
      };

      if (probe.error || probe.loading || !probe.textLength) {
        result.failures.push({ tab, why: probe.error || (probe.loading ? 'loading' : 'empty-panel') });
      }
    }

    fs.writeFileSync(path.join(outDir, 'stub-report.json'), JSON.stringify(stubReport(), null, 2));
    result.ok = result.failures.length === 0;
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (err) {
    process.stderr.write(`[phase15] ${err && err.stack ? err.stack : err}\n`);
    try {
      fs.writeFileSync(path.join(outDir, 'stub-report.json'), JSON.stringify(stubReport(), null, 2));
    } catch (_e) { /* لا شيء */ }
    process.exitCode = 1;
    process.stdout.write(JSON.stringify(result) + '\n');
  } finally {
    if (appDb) { appDb.close(); appDb = null; }
    app.exit(process.exitCode || 0);
  }
}
