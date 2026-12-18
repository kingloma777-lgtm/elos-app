'use strict';

/**
 * نقطة تشغيل الاختبارات. تُستدعى من tools/run-tests.js داخل Node العادي
 * أو داخل Electron-as-Node — كلاهما يشغّل نفس node:sqlite.
 */
require('./build.test');
require('./idempotent.test');
require('./backup-restore.test');
require('./errors.test');
require('./legacy-copy.test');

// المرحلة 3 — الشريحة الرأسية
require('./slice.test');

// المرحلة 4 — الشريحة الرأسية الثانية: مرتجع بيع الإكسسوار
require('./returns.test');

// المرحلة 5 — البيع والمرتجع من الشاشة الحقيقية
require('./ui.test');

// المرحلة 7 — الشِل: جدول المسارات، الشريط، التبويبات، والصفحتان داخله
require('./shell.test');

// المرحلة 6 — الجهاز: إدخال، بيع، درج — مع t40 (القفل داخل withTransaction)
require('./tx.test');
require('./devices.test');

// المرحلة 8 — يوم بيع حقيقي: العملاء (B) والمخزون (C)
require('./clients.test');
// B1 — تطابق رصيد العميل مع `clientBalanceSQL` الكانوني (db.js:967)
require('./balance-parity.test');
// B5a — `POST accessory-movements` موصولًا بكاتب المخزون الوحيد
require('./accessory-movements.test');
// P1/إكسسوارات — CRUD المسار عبر الموزِّع: 26245 · 26277 · 26591 · 26736 · 26802 · 26865 · 26931
require('./accessories-crud.test');
// P1/فحص الأجهزة — check-imei والبلاك ليست وإعداد الباركود: 23655 · 23725 · 23754 · 23792 · 23821 · 35213 · 35223
require('./device-guard.test');
// P1/قطع الصيانة — إضافة وتعديل وحذف وتعديل كمية: 39559 · 40300 · 40382 · 40440
require('./repair-parts.test');
// P1/قطع الصيانة — حركات وتوريد سريع واستيراد وتوحيد أسعار وهالك وسجل بيع:
// 5515 · 6102 · 39646 · 39775 · 39843 · 39941 · 40204
require('./repair-parts-movements.test');
// P1/قراءات الصيانة — الشفت واليوم والفواتير والقطع والعمولات والقفل:
// db.js:33664-37200 · 40474-41200
require('./repairs-read.test');
// P1/قراءات المخزون — تغيير الأسعار والأماكن وأعمدة الإكسسوار وQR:
// 5019 · 23901 · 26138 · 32733
require('./inventory-read.test');
// P0/الإعدادات — مفتاح واحد وفئات المصروفات: 19133 · 19141 · 19152 · 24053
require('./settings.test');
// P0/سيكل التسجيل — البوّابة وإنشاء المالك والإعداد الأول والحساب في اللوحة:
// 3695 · 4034 · 35213 · users/setup-admin
require('./setup-cycle.test');
require('./inventory.test');
// المزامنة — النصف المحلي: صندوق الصادر والمُطبِّق ونطاقات المفاتيح
// (elos-full/db/sync-engine.js · db/sync-touch.js · db/schema.js:1118-1305)
require('./sync-engine.test');
// سجل جداول المزامنة (§4): كل جدول مصنَّف، والسرّ لا يعبر
require('./sync-registry.test');
// P1/الجهاز بمعرّف — القراءة وتعديل الكود المختصر: 5420 · 5430
require('./devices-id.test');
require('./device-scrap.test');
require('./purchase-returns.test');
require('./accessory-return.test');
require('./devices-average-prices.test');
require('./warehouses.test');
// P1/الإعدادات والدولة — POST settings وتجهيزات الدولة (12):
// db.js:23987 · 24053 · 4034 · 735 · 875 + renderer/js/country.js
require('./settings-country.test');
// P1/الفروع — إضافة وتعديل وحذف وبحث وتوكن المزامنة (13):
// db.js:14942 · 14978 · 15202 · 15957 · 15028 · 15046
require('./branches.test');
// P1/طلبات الأصناف بين الفروع (9): db.js:16020 · 16061 · 16067 · 16074 ·
// 16084 · 16097 + الحالة المحسوبة 15938
require('./branch-requests.test');
// P1/الشحنات بين الفروع ونطاق العرض (13): 15743 · 15775 · 15841 · 15790 ·
// 16166 · 16181 · 16195 · 16118 · 16126
require('./branch-transfers.test');
// P1/العملاء — التعديل والحذف والاستيراد الجماعي والقراءات (11):
// db.js:13047 · 13125 · 12978 · 13870 · 13774
require('./clients-crud.test');
// P1/كشف حساب العميل (5): 13859 + db/client-statement.js (منقول بالحرف،
// مع اختبار تكافؤ يشغّل الدالة الأصلية على نفس القاعدة)
require('./client-statement.test');
// P1/الموردون — الإضافة والتعديل والحذف والاستيراد (10):
// db.js:14206 · 14247 · 14312 · 14359
require('./suppliers.test');
// P1/قراءات الموردين والإكسسوارات (5): 14729 · 14761 · 26997 · 10197
require('./supplier-accessory-reads.test');
// P1/السلف القائمة — المبلغ ناقص المسدَّد (db.js:18537):
require('./loans-outstanding.test');
// P1/فحص سلامة دفتر النقد — خمسة فحوص على فرع الجهاز (db.js:5133):
require('./integrity-check.test');
// P1/النواقص (بحث الكتالوج) وتشخيص المرتجعات القديمة — 29477 · 31830:
require('./shortages-old-returns.test');
// P1/أرشفة جهاز مباع وإصلاح المرتجعات القديمة — 10000 · 31751:
require('./device-archive-old-returns-fix.test');
// P1/إضافة جهاز من شاشة المخزن — 10413 (مسلسل · IMEI · تسعير · ماكينة):
require('./inventory-add.test');
// P1/إضافة دفعة أجهزة — 10524 (عدد · قيمة الصف · atomic · سجل شراء):
require('./inventory-bulk-add.test');
// P1/أصناف الأجهزة — المجمّع والوحدات وكود الملصق والحد الأدنى:
// 4917 · 4963 · 4966 · 4979 · 5001 · 5007
require('./inventory-sku.test');

// المرحلة 9 — ريندررهم مُستضافًا: البصمة (t70) والسطح (t71) والإقلاع (t72..t75)
require('./vendor.test');
require('./preload.test');
require('./phase9.test');

// المرحلة 10 — التوصيل: جسر الإطار (t76) وبوابة التركيب (t77)
require('./frames.test');
require('./wiring.test');

// المرحلة 13 — المستخدمون والأدوار والصلاحيات والدخول (t133..t144)
require('./auth.test');

// المرحلة 14 — المسارات والبيان وشاشة المستخدمين ويوم العمل (t145..t162)
require('./phase14.test');

// المرحلة 15 — S1: شاشة التقارير (t164..t176)
require('./phase15.test');

// المرحلة 16 — الترخيص: بصمة الساعة (t180..t184) وعميل الترخيص (t185..t191)
require('./licence-clock.test');
require('./licence-client.test');

// المرحلة 17 — S3: مرساة الثقة (t192..t197)
require('./licence-trust.test');

// المرحلة 17 — S4: هوية الجهاز والتجربة (t198..t203)
require('./licence-device.test');
require('./licence-boot-device.test');
require('./updater.test');

// المرحلة 19 — S1: النسخة الاحتياطية (t205..t210)
require('./backup-phase19.test');

// المرحلة 2 — العقد وبوابة الشبكة
require('./ref-hash.test');
require('./network-gate.test');
require('./backend-contract.test');
require('./backend-local.test');
require('./backend-not-supported.test');

// المرحلة LAN — P0..P3: أساس الصحة، وضع الجهاز، الخادم، الاقتران والمصادقة
// (lan-p0: 6 · lan-p1: 13 · lan-p2: 14 · lan-p3: 11 · lan-p4: 9 · lan-p5: 8 = 61)
require('./lan-p0.test');
require('./lan-p1.test');
require('./lan-p2.test');
require('./lan-p3.test');
require('./lan-p4.test');
require('./lan-p5.test');

// P1/الموظفون — الملف والسلف والرواتب والحضور والتأخير: 21204-23120 · db/lateness.js
require('./employees.test');

// P1/الجرد — الجلسات والعدّ والترحيل والفروقات ودفعة الموبايل: 41777-42700 · db/stocktake-live.js
require('./stocktakes.test');

// P1/تحصيل العملاء ودفعهم والولاء والقيود اليدوية وسداد الموردين:
// 13185 · 13366 · 13455 · 13483 · 13717 · 13812 · 14449 (+ db/loyalty.js · db/repair-allocations.js)
require('./clients-payments.test');

// P1/المديونيات وتذكير الواتساب — 29237-29446 · db/debt-reminder.js
require('./debtors.test');

// P1/الخزنة — الحركة والتحويل والتعديل والحذف والقوالب: 18559 · 18773 ·
// 18834 · 18906 · 18979 · 19109-19128 · db/supplier-safe-reversal.js
require('./safe.test');

// P1/تقارير الخزنة والتقفيل الشهري وقفل الفترة: 676 · 19283 · 19396 ·
// 32456 · 32496 · 32559 · db/safe-period-lock.js
require('./treasury.test');

// P1/المحافظ والحسابات البنكية ودرج الكاش: 41253-41718 · 18461 · 31621 · 33438
require('./wallets-drawer.test');

// P1/الشركاء — الاستثمار والمسحوب الشهري والتوزيع والكشف:
// 16417-17600 · db/partner-draws.js
require('./partners.test');

// P1/الأقساط — الخطط والعقود والتحصيل والتسوية المبكرة والطواقم:
// 24106-25060
require('./installments.test');

// P1/المصروفات — العرض الموحّد والملخص والمصروفات المتكررة:
// 19057 · 19074 · 19086 · 19223 · 19247
require('./expenses.test');

// P1/المشتريات — سجل المشتريات الموحّد وتفاصيله:
// 6506 · 6653
require('./purchases.test');
// P1/المشتريات — الكتابات: التوريد والتعديل والمرتجع والصور والطلبات:
// 11148 · 11192 · 11467 · 11873 · 23570 · 29494
require('./purchases-writes.test');

// P1/التحويلات والمحافظ:
// 28196-28920 · 29580-29780 · 18385
require('./transfers.test');

// P1/عمليات المبيعات — فحص المحفظة والكاش في المحل والبحث بالكود ونقل البائع وحذف البيعة:
// 5112 · 19492 · 8143 · 8192 · 7603 · 9921 · 22762 · 22879
require('./sales-ops.test');

// P1/المسارات المتنوعة — 23 مسارًا: system-info · clear-all-data · auth/verify-admin ·
// global-device-search · quick-add · sales-general-feed · delete-device · device/:id ·
// cash-ledger · branches/set-device · shop-email/snooze · reminders-* · users/active ·
// invoice-counters · repair-track/enable · assets-add · marketing-audience ·
// buy-device-from-customer · trade-in-device
require('./misc-ops.test');

// P1/سجل الصنف والفواتير المجمّعة — 2 مسارًا:
// 6861 (ستة تركيبات) · 7949
require('./sales-ledger.test');

// P4/الفاتورة المعلّقة — العقد الكامل + حارس الخصم:
// db/held-invoices.js (1383 سطرًا) · db/discount-guard.js (133 سطرًا)
require('./held-invoices.test');

// P4/الشراء من البائع — db/held-purchases.js (640 سطرًا):
// الإنشاء/السياق/الدفع والاستلام/الإلغاء + الدرج والخزنة + إشعارات المالك
require('./held-purchases.test');

// P4/تقفيل الشفت الكبير — POST shift-close (db.js:20004-21200):
// الحراس + التقفيلة الكاملة من دفتر الدرج + حارس الرصيد السالب + العزل والاحتياطي
require('./shift-close.test');

// P4/نقطة البيع — POST pos-checkout (db.js:7666-7945):
// الدفع الذرّي للسلة + الفاتورة المعلّقة + البيع للمورد + العمولة والولاء والضريبة
require('./pos-checkout.test');

// P4/بيع قطعة الغيار من نقطة البيع — POST repair-part-sale (db.js:27525-27813):
// البائع والتحقق + المحجوز + الضريبة والعمولة والولاء + البيع للمورد (supplierSaleLedger)
require('./repair-part-sale.test');

// UI/الخطوط — t-FONT: تشغيل حقيقي + document.fonts.check + صفر أخطاء CORS/404
require('./font-loading.test');

// UI/QR — t-QR: مكتبة qrcode-generator مورّدة محليًا وتُعترض من CDN إلى القرص
require('./qr-vendor.test');

// بنية الاختبارات — تنظيف المجلدات المؤقتة: حارس ملكية وإعادة محاولة مؤجلة
require('./temp-cleanup.test');

// انحدار التكافؤ — دفعات 5..19 + E2E مقابل 4.3.1: سلوكيات وعزل فروع
require('./parity-regression.test');

// الطباعة — printBridge المرحلة A: قائمة الطابعات والطباعة الصامتة ببدائل Electron
require('./print.test');
require('./local-ips.test'); // windows-fix: api/network/local-ips
require('./store-ui.test'); // S5: واجهة المتجر المملوكة
// الهب: نسخة مشفرة + مزامنة فروع + نبض (عقد temo-web HUB-API)
require('./hub.test');
require('./hub-sync-ack.test'); // ack/consumed/cleanup lifecycle على العميل
require('./brand-scrub.test'); // تطهير هوية الشركة الأم
require('./ui-guard.test'); // حارس واجهة: stack/تنقّل/حقل مخفي
require('./password-reset.test'); // استعادة كلمة المرور بكود بريدي (inseka.net)
require('./mobile-link.test'); // ربط الموبايل وبريد المحل /mobile-link/*
require('./branch-sync.test'); // مزامنة الفروع branch-sync/* عبر الهب
require('./branch-join.test'); // ربط فرع بكود branches/join*
require('./audit-a-deep.test'); // Audit-A deep: مال/مخزون/نماذج

require('./audit-b.test'); // Audit-B: تحقق نظام/نماذج سطح المكتب
require('./audit-456.test'); // Audit-456: صيانة/توريد/خزنة/شركاء/موظفين
require('./audit-d78.test'); // Audit-D78: فروع/مزامنة/هب/نسخ + مصادقة/ترخيص/استعادة/موبايل
require('./violent-audit-1-3.test'); // Violent audit 1-3: POS/مخزون/عملاء وأقساط
require('./account-vouchers.test'); // سندات الحسابات: قيود/قبض/صرف مسجَّلة بأفعالها + كنس الريندرر
require('./repair-ticket-actions.test'); // أفعال التذكرة التسعة: تعديل/فاتورة/قطع/ولاء/مرتجع/تعديل دفعة
require('./purchase-invoices-writes.test'); // تلف إكسسوار/تعديل جهاز/فواتير توريد/حذف توريد
require('./section01-auth.test'); // Section01: مصادقة C1/C2/H3/H7 + تحقق

require('./section01-reverification.test'); // Section01 reopened: سباق جلسة/تقنيع/صلاحيات مخصصة
require('./quality-whole-system.test'); // Quality: adversarial whole-system probes (20)
require('./live-defects.test'); // عيوب الجولة الحية الشاملة WS-* (9)
require('./exec-workflows-backup.test'); // Exec: backup restore staged/rollback + 25-workflow journey (7)
require('./backup-streaming.test'); // Backup: streaming large/growing DB, WAL, legacy format-1 (6)
require('./backup-restore-sync-cursor.test'); // Release-cert A: adoptSnapshotCursor wiring (10)
require('./exec-store-devices.test'); // D+E+G: متجر محلي/طابعة-ماسح/واتساب (20)
require('./lan-exec.test'); // exec-lan: مضيف+عميلان/اقتران/منع تكرار/جسر IPC (7)
require('./dynamic-authz.test'); // exec-lan: مصفوفة 139 مسارًا ديناميكيًّا × أدوار (4)
require('./demo-seed.test'); // بيانات تجريبية نوفمبر: زرع/ثوابت/رفض حقيقي/تصفير (6)
require('./demo-seed-ui.test'); // واجهة البيانات التجريبية المملوكة (7)
require('./parity-auth-settings-branches.test'); // Track A: owner-login/setup/licence/configure/locks (8)
require('./parity-inventory-purchases.test'); // تكافؤ مخزون/مشتريات: ٥ مسارات + تسوية + تحويلات تقديم (12)
require('./pos-parity.test'); // POS/عملاء: مرتجع مجمّع + إشعار واتساب دفعة + حقول متجر (10)
require('./repairs-write.test'); // صيانة: كتابة/أثر مالي ومخزني (كان يتيمًا خارج المجموعة)
require('./section01-drawer-settings-ipc.test'); // Section01: درج/إعدادات IPC (كان يتيمًا)
require('./sync-inbox.test'); // صندوق وارد المزامنة (كان يتيمًا)
require('./parity-repairs-finance.test'); // مطابقة صيانة/مالية D1-D8: واجهات مملوكة/حضور/شفت/حدود/404/400

require('./mass-readiness.test'); // Mass readiness: قبض/صرف/API/حملات/إلغاء (8)
require('./financial-migrations.test'); // Gates-02 C: دقة مالية + ترحيلات مرقّمة (8)
