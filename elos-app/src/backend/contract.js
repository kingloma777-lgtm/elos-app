'use strict';

/**
 * عقد الـBackend — الواجهة الوحيدة بين الواجهة والبيانات.
 *
 * 37 عملية شبكة في الكود الأصلي. لكل واحدة قرار واحد من ثلاثة:
 *   A — لها بديل محلي حقيقي، يُنفَّذ بنفس المعنى من القاعدة.
 *   B — معطّلة صريحًا: ترمي NotSupportedError بالكود والمسار.
 *   C — لا وجود محلي لها، والواجهة تُخفيها أو تُعطّلها.
 *
 * قاعدة حاكمة: لا يُخترع بديل محلي لعملية مركزية. الترخيص وتسجيل الشركة
 * والمزامنة والنسخ السحابي **ليست** دوال محلية تقول «تم».
 *
 * كل `evidence` يشير إلى موضع المعالجة في الأصل: ملف:سطر.
 * كل قرار (ب) يحمل سببًا مكتوبًا، لا «غير معروف».
 */

const DECISIONS = Object.freeze({
  A: 'بديل محلي حقيقي',
  B: 'معطّلة صريحًا — NotSupported',
  C: 'لا وجود محلي — تُخفى في الواجهة',
});

/** @type {ReadonlyArray<object>} */
const OPERATIONS = Object.freeze([
  // ══════════════════════════════════════════════════════════════════
  // 1) الشبكة المحلية — 14 عملية
  // ══════════════════════════════════════════════════════════════════
  {
    route: 'api/network/local-ips',
    method: 'GET',
    feature: 'الشبكة المحلية — عناوين الجهاز',
    decision: 'A',
    impl: 'network.localIps',
    summary: 'يعيد عناوين IPv4 غير الداخلية لهذا الجهاز.',
    input: {},
    output: '{ ips: Array<{ name: string, address: string }> }',
    errors: [],
    evidence: 'db.js:3304 → os.networkInterfaces()',
    note: 'العملية حساب محلي خالص؛ معناها يبقى كاملًا بلا أي اتصال. منفّذة الآن في `src/main/elos-db.js` (عامة محليًا بـGET لاكتشاف ما قبل الدخول، وHOST_ONLY في `src/net/pairing.js` فلا يقرأها جهاز فرعي عبر LAN).',
  },
  {
    route: 'api/network/current-config',
    method: 'GET',
    feature: 'الشبكة المحلية — الإعداد الحالي',
    decision: 'A',
    impl: 'network.currentConfig',
    summary: 'يعيد وضع التشغيل الحقيقي. في هذا المنتج الوضع دائمًا محلي.',
    input: {},
    output: '{ mode: "local", isNetworkMode: false, port: null, serverIP: null, clientMode: false }',
    errors: [],
    evidence: 'db.js:3335 → config.network',
    note: 'لا يدّعي وضعًا شبكيًا غير موجود: كل الحقول الشبكية null/false بصدق.',
  },
  {
    route: 'api/network/ping',
    method: 'GET',
    feature: 'الشبكة المحلية — نبضة حياة',
    decision: 'A',
    impl: 'network.ping',
    summary: 'يعيد اسم الجهاز وإصدار التطبيق ووقت الرد.',
    input: {},
    output: '{ success: true, serverName: string, version: string, timestamp: ISO8601 }',
    errors: [],
    evidence: 'db.js:3427 → os.hostname()',
    note: 'success يعني «التطبيق يرد» فقط، لا يعني «الشبكة تعمل».',
  },
  {
    route: 'api/network/client-info',
    method: 'GET',
    feature: 'الشبكة المحلية — هوية السيرفر للعملاء',
    decision: 'A',
    impl: 'network.clientInfo',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:2979 → licenseManager.getCurrentLicense()',
  },
  {
    route: 'api/network/connected-clients',
    method: 'GET',
    feature: 'الشبكة المحلية — العملاء المتصلون',
    decision: 'A',
    impl: 'network.connectedClients',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3048',
  },
  {
    route: 'api/network/register-client',
    method: 'POST',
    feature: 'الشبكة المحلية — تسجيل جهاز عميل',
    decision: 'A',
    impl: 'network.registerClient',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3090',
  },
  {
    route: 'api/network/remove-client',
    method: 'POST',
    feature: 'الشبكة المحلية — حذف جهاز عميل',
    decision: 'A',
    impl: 'network.removeClient',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3266',
  },
  {
    route: 'api/network/rename-client',
    method: 'POST',
    feature: 'الشبكة المحلية — تسمية جهاز عميل',
    decision: 'A',
    impl: 'network.renameClient',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3246',
  },
  {
    route: 'api/network/block-client',
    method: 'POST',
    feature: 'الشبكة المحلية — حجب جهاز عميل',
    decision: 'A',
    impl: 'network.blockClient',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3284',
  },
  {
    route: 'api/network/client-heartbeat',
    method: 'POST',
    feature: 'الشبكة المحلية — نبضة جهاز عميل',
    decision: 'A',
    impl: 'network.clientHeartbeat',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3227',
  },
  {
    route: 'api/network/pairing-pin',
    method: 'GET',
    feature: 'الشبكة المحلية — رمز الإقران',
    decision: 'A',
    impl: 'network.pairingPin',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3188',
  },
  {
    route: 'api/network/pairing-pin/regenerate',
    method: 'POST',
    feature: 'الشبكة المحلية — تجديد رمز الإقران',
    decision: 'A',
    impl: 'network.pairingPinRegenerate',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: 'db.js:3199',
  },
  {
    route: 'api/network/discover',
    method: 'GET',
    feature: 'الشبكة المحلية — البحث عن سيرفرات',
    decision: 'A',
    impl: 'network.discover',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: "db.js:3446 → require('http')",
  },
  {
    route: 'api/network/test-connection',
    method: 'GET',
    feature: 'الشبكة المحلية — اختبار الاتصال بسيرفر',
    decision: 'A',
    impl: 'network.testConnection',
    summary: 'منفّذة في src/net/service.js عبر مسارات elos-db (exec-lan).',
    input: {},
    output: '{ success: boolean, ... }',
    errors: [],
    evidence: "db.js:3366 → http.request({hostname: ip, port})",
  },

  // ══════════════════════════════════════════════════════════════════
  // 2) أقفال السجلات — 4 عمليات
  //    الأصل: db/locking.js — Map في الذاكرة، مهلة 5 دقائق، تجديد، تجاوز للمسؤول.
  //    الدلالة محلية بالكامل: لا شبكة في التنفيذ، الشبكة كانت سبب وجودها فقط.
  //    موصولة بسطح المسارات في main/elos-db.js (`api/lock/*` بحراس
  //    جلسة/مدير كما الأصل)، فيصلها المحلي وجهاز LAN المقترن معًا.
  // ══════════════════════════════════════════════════════════════════
  {
    route: 'api/lock/acquire',
    method: 'POST',
    feature: 'أقفال السجلات — حجز',
    decision: 'A',
    impl: 'locks.acquire',
    summary: 'يحجز قفلًا على سجل. تجديد تلقائي لنفس الجلسة، ورفض إن كان محجوزًا لغيرها.',
    input: {
      resourceType: 'string — مطلوب',
      resourceId: 'string|number — مطلوب',
      session: '{ sessionId, userId, username, role } — مطلوب',
    },
    output: '{ acquired: boolean, message: string, lockId?: string, lockedBy?: string, lockedAt?: number }',
    errors: ['E_INVALID_INPUT'],
    evidence: 'db.js:3605 → db/locking.js:10 acquireLock',
    note: 'التعارض نتيجة مُهيكلة (acquired:false + اسم الحاجز) لا استثناء — الأصل كذلك، والواجهة تحتاج اسم الحاجز.',
  },
  {
    route: 'api/lock/release',
    method: 'POST',
    feature: 'أقفال السجلات — تحرير',
    decision: 'A',
    impl: 'locks.release',
    summary: 'يحرّر قفلًا. يرفض تحرير قفل مستخدم آخر إلا للمسؤول. التحرير بلا قفل ليس خطأً.',
    input: { resourceType: 'string', resourceId: 'string|number', session: 'object' },
    output: '{ released: boolean, message: string }',
    errors: ['E_INVALID_INPUT'],
    evidence: 'db.js:3633 → db/locking.js:52 releaseLock',
    note: 'التحرير idempotent: تحرير سجل غير مقفول يُعيد released:true — النتيجة المطلوبة متحققة أصلًا.',
  },
  {
    route: 'api/lock/check',
    method: 'GET',
    feature: 'أقفال السجلات — استعلام',
    decision: 'A',
    impl: 'locks.check',
    summary: 'يسأل: هل السجل مقفول الآن؟ الأقفال المنتهية تُنظَّف وتُعدّ غير مقفولة.',
    input: { resourceType: 'string', resourceId: 'string|number' },
    output: '{ locked: boolean, lockedBy?: string, lockedAt?: number, expiresAt?: number }',
    errors: ['E_INVALID_INPUT'],
    evidence: 'db.js:3657 → db/locking.js:78 checkLock',
  },
  {
    route: 'api/lock/list',
    method: 'GET',
    feature: 'أقفال السجلات — عرض الكل',
    decision: 'A',
    impl: 'locks.list',
    summary: 'كل الأقفال غير المنتهية. للمسؤول فقط — نفس قاعدة الأصل.',
    input: { session: '{ role: "admin", ... } — مطلوب' },
    output: '{ locks: Array<{ resourceType, resourceId, username, acquiredAt, expiresAt, remainingTime }>, count: number }',
    errors: ['E_FORBIDDEN'],
    evidence: 'db.js:3675 → db/locking.js:100 getActiveLocks',
  },

  // ══════════════════════════════════════════════════════════════════
  // 3) بروتوكول المزامنة — 4 عمليات
  // ══════════════════════════════════════════════════════════════════
  {
    route: 'api/sync/check',
    method: 'POST',
    feature: 'مزامنة — فحص تحديثات العميل',
    decision: 'B',
    reason: 'نصف بروتوكول: يقارن timestamps عميل بسيرفر. بلا سيرفر لا طرف ثاني للمقارنة. إرجاع hasUpdates:false يعني «كل شيء متزامن» وهو كذب.',
    evidence: 'db.js:3573 → hasUpdates/getLastModifiedTimestamps',
  },
  {
    route: 'api/sync/timestamps',
    method: 'GET',
    feature: 'مزامنة — أختام السيرفر',
    decision: 'B',
    reason: 'أختام تُقدَّم لعميل ليقارن بها. لا عميل. إرجاعها محليًا يجعلها بيانات بلا مستهلك تُوهم بوجود مزامنة.',
    evidence: 'db.js:3593 → getLastModifiedTimestamps',
  },
  {
    route: 'branch-sync/status',
    method: 'GET',
    feature: 'مزامنة الفروع — الحالة',
    decision: 'A',
    impl: 'hub.branchSyncStatus',
    summary: 'حالة هب تيمو: آخر مزامنة وخطأ ومعلّق ومؤشر، بلا ادعاء اتصال غير موجود.',
    input: {},
    output: '{ configured: boolean, lastSync, lastError, queued, cursor, pending }',
    errors: [],
    evidence: "db.js:16384 → require('./main/branch-sync').getStatus",
    note: 'منفذة في src/main/elos-db.js فوق خدمة الهب (src/main/hub.js)؛ المظاريف مشفرة والخادم لا يقرأ بيانات المحل.',
  },
  {
    route: 'branch-sync/now',
    method: 'POST',
    feature: 'مزامنة الفروع — دورة فورية',
    decision: 'A',
    impl: 'hub.branchSyncNow',
    summary: 'دورة فورية عبر هب تيمو: دفع المعلّق وسحب الوارد وتطبيقه، للمدير فقط.',
    input: {},
    output: '{ success: boolean, result: { pushed, applied } | { error }, status }',
    errors: ['403 غير مدير', 'result.error بلا ترخيص أو عند فشل الهب — لا نجاح مزيف'],
    evidence: "db.js:16405 → require('./main/branch-sync').runCycle",
    note: 'منفذة في src/main/elos-db.js فوق hub.syncOnce() بمحرك المزامنة المحلي؛ التعليم sent_at بعد تأكيد الهب فقط.',
  },

  // ══════════════════════════════════════════════════════════════════
  // 4) النسخ السحابي والاستعادة — 8 عمليات
  //    ملاحظة: النسخ الاحتياطي المحلي موجود ومُنفَّذ في طبقة القاعدة (المرحلة 1)،
  //    لكنه ليس بديلًا عن هذه: السحابة تخزين خارجي، والمحلي ملف على نفس القرص.
  // ══════════════════════════════════════════════════════════════════
  {
    route: 'cloud-backup/status',
    method: 'GET',
    feature: 'نسخ سحابي — الحالة',
    decision: 'B',
    reason: 'الحالة تصف ارتباطًا بحساب سحابي. لا حساب ولا ارتباط. (النسخ المحلي له حالة منفصلة في طبقة القاعدة.)',
    evidence: "db.js:3821 → require('./main/cloud-backup')",
  },
  {
    route: 'cloud-backup/upload-now',
    method: 'POST',
    feature: 'نسخ سحابي — رفع فوري',
    decision: 'B',
    reason: 'الرفع نقل بيانات لخادم خارجي. لا خادم. الادعاء بالنجاح يعني نسخة احتياطية غير موجودة — أخطر كذبة في تطبيق محاسبي.',
    evidence: "db.js:3838 → require('./main/cloud-backup')",
  },
  {
    route: 'restore/status',
    method: 'GET',
    feature: 'استعادة — الحالة',
    decision: 'B',
    reason: 'حالة عملية استعادة جارية من السحابة؛ لا عملية ولا سحابة.',
    evidence: "db.js:2632 → require('./main/cloud-restore')",
  },
  {
    route: 'restore/cloud-list',
    method: 'GET',
    feature: 'استعادة — قائمة النسخ السحابية',
    decision: 'B',
    reason: 'قائمة على خادم بعيد. إرجاع [] يعني «لا نسخ لديك» — وهذا تضليل عن ملكية بيانات العميل.',
    evidence: "db.js:2552 → require('./main/cloud-restore')",
  },
  {
    route: 'restore/download',
    method: 'POST',
    feature: 'استعادة — تنزيل نسخة',
    decision: 'B',
    reason: 'التنزيل نقل بيانات من خادم خارجي؛ لا خادم ولا بيانات تُنزَّل.',
    evidence: "db.js:2573 → require('./main/cloud-restore')",
  },
  {
    route: 'restore/claim',
    method: 'POST',
    feature: 'استعادة — المطالبة بحساب',
    decision: 'B',
    reason: 'مصادقة على حساب العميل لدى الشركة، وتستهلك نقلة من رصيد النقل. عملية مركزية بحتة.',
    evidence: "db.js:2504 → cloud-restore.claim",
  },
  {
    route: 'restore/cancel',
    method: 'POST',
    feature: 'استعادة — إلغاء',
    decision: 'B',
    reason: 'لا عملية استعادة قائمة ليُلغى.',
    evidence: "db.js:2636 → require('./main/cloud-restore')",
  },
  {
    route: 'auth/owner-reset/request',
    method: 'POST',
    feature: 'استعادة — إعادة تعيين المالك',
    decision: 'B',
    reason: 'إعادة التعيين تُصدرها الشركة بعد التحقق من هوية المالك؛ لا جهة إصدار محليًا.',
    evidence: "db.js:2785 → require('./main/cloud-restore')",
  },

  // ══════════════════════════════════════════════════════════════════
  // 5) الترخيص — 5 عمليات
  //    قاعدة صريحة: الترخيص ليس دالة محلية تقول «تم». أي تنفيذ محلي
  //    لتفعيل أو نقل أو بدء تجربة = منح ترخيص بلا جهة إصدار.
  // ══════════════════════════════════════════════════════════════════
  {
    route: 'license/machine-id',
    method: 'GET',
    feature: 'ترخيص — بصمة الجهاز',
    decision: 'B',
    reason: 'بصمة الجهاز في الأصل تُشتق من عتاد ويندوز + الريجستري + ملفات كاش. إعادة اشتقاقها بخوارزمية مختلفة تُنتج بصمة ثانية لا تطابق بصمة الشركة، فتفشل أي عملية ترخيص لاحقة. الإصدار بلا ترخيص ليس بديلًا، بل بصمة زائفة.',
    evidence: 'db.js:2428 → license.js:400 getMachineId',
  },
  {
    route: 'license/status',
    method: 'GET',
    feature: 'ترخيص — الحالة',
    decision: 'B',
    reason: 'لا ترخيص في هذا المنتج. الرد الصادق الوحيد «لا ترخيص»، وهو ليس حالة ترخيص بل غيابها. (لو احتاج المنتج ترخيصًا لاحقًا، يُبنى كطبقة مستقلة لا كدالة محلية.)',
    evidence: 'db.js:2909 → license.js:776 getCurrentLicense',
  },
  {
    route: 'license/activate',
    method: 'POST',
    feature: 'ترخيص — تفعيل',
    decision: 'B',
    reason: 'التفعيل يمنح صلاحية. تنفيذه محليًا يعني أن أي مستخدم يفعّل نفسه — وهذا تجاوز للترخيص لا تنفيذ له.',
    evidence: 'db.js:2442 → license.js:548 saveLicense',
  },
  {
    route: 'license/transfer',
    method: 'POST',
    feature: 'ترخيص — نقل التفعيل',
    decision: 'B',
    reason: 'النقل يوقف جهازًا ويشغّل آخر عبر خادم الشركة. محليًا لا يوجد جهاز ثانٍ ولا جهة توقف.',
    evidence: 'db.js:2479 → license.js:664 transferLicense(ELOS_SYNC_PROXY_URL)',
  },
  {
    route: 'license/start-trial',
    method: 'POST',
    feature: 'ترخيص — بدء التجربة',
    decision: 'B',
    reason: 'التجربة تُطالب على الخادم وتُستهلك مرة واحدة لكل جهاز. منحها محليًا = تجربة غير محدودة = تجاوز الترخيص.',
    evidence: 'db.js:2853 → license.js:224 startTrial → /api/trial-claim',
  },

  // ══════════════════════════════════════════════════════════════════
  // 6) واتساب — عمليتان
  // ══════════════════════════════════════════════════════════════════
  {
    route: 'wa-status',
    method: 'GET',
    feature: 'واتساب — الحالة',
    decision: 'A',
    impl: 'whatsapp.status',
    summary: 'يعيد الحالة الحقيقية: غير مهيّأ. لا يدّعي اتصالًا.',
    input: {},
    output: '{ ok: true, connected: false, status: "disabled", reason: "not_configured" }',
    errors: [],
    evidence: 'db.js:28928 → whatsapp-service.getStatus()',
    note: 'connected دائمًا false لأن لا بوابة. القيمة صادقة وليست نجاحًا وهميًا.',
  },
  {
    route: 'wa-enqueue',
    method: 'POST',
    feature: 'واتساب — إضافة للطابور',
    decision: 'B',
    reason: 'الطابور موجود ليستهلكه عامل إرسال. بلا عامل، كل صف يُدخل يبقى «قيد الانتظار» للأبد ويوهم المستخدم بأن الرسالة في طريقها. إدخال صف = وعد كاذب بالإرسال.',
    evidence: 'db.js:28941 → whatsapp_send_queue INSERT',
  },
]);

/** خريطة سريعة: مسار ← عملية */
const BY_ROUTE = new Map(OPERATIONS.map((op) => [op.route, op]));

/** العمليات المنفَّذة فعلًا (القرار A) */
const IMPLEMENTED = OPERATIONS.filter((op) => op.decision === 'A');

/** العمليات المعطّلة صريحًا (القرار B) */
const DISABLED = OPERATIONS.filter((op) => op.decision === 'B');

module.exports = { DECISIONS, OPERATIONS, BY_ROUTE, IMPLEMENTED, DISABLED };
