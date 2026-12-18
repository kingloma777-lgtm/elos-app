'use strict';

/**
 * سجل جداول المزامنة — §4 من مواصفة نظام المزامنة.
 *
 * القاعدة التي يفرضها هذا الملف:
 *
 *   **لا جدول يُزامَن لأنه موجود. الجدول يُزامَن لأنه صُنِّف.**
 *
 * المواصفة تمنع مزامنة كل جداول SQLite تلقائيًا، وتطلب Registry يحدّد لكل
 * جدول: هل يُزامَن؟ نوع الملكية؟ المفتاح؟ الحقول المسموح نقلها؟ سياسة
 * التعارض؟ وترتيب التطبيق عند وجود Foreign Keys.
 *
 * ولذلك هذا الملف **بيانات قرار** لا كود تنفيذ: الأسماء هنا مكتوبة بيد،
 * والباقي (المفتاح، الأعمدة، المفاتيح الأجنبية، الـtriggers) يُقرأ من
 * الاسكيما الحقيقية عند البناء. فلو أُضيف جدول إلى الاسكيما ولم يُصنَّف هنا،
 * يُعلن `validate()` نقصًا، ويفشل `tests/sync-registry.test.js`. هذا هو
 * الحارس ضد «جدول جديد يُنسى».
 *
 * أربع فئات، ولا خامسة (§4):
 *   · `branch_owned`        يملكه فرع واحد، والباقي نسخة قراءة.
 *   · `tenant_shared`       مشترك على مستوى المتجر، بتعارض صريح.
 *   · `local_only`          لا يغادر الجهاز.
 *   · `excluded_sensitive`  حساس: لا يُرسَل إلا بقرار موثَّق.
 *
 * و`confidence` ليست زينة: `evidence` تعني أن السلوك الحالي (trigger موجود
 * أو غائب + قائمة الملكية المنقولة من الأصل) يثبت التصنيف، و`inferred`
 * تعني أنه استنتاج من الاسم والعلاقات ويحتاج توقيع المالك قبل تفعيل
 * مزامنته. لا يُخلط الاثنان في تقرير واحد.
 */

const CLASS = Object.freeze({
  BRANCH_OWNED: 'branch_owned',
  TENANT_SHARED: 'tenant_shared',
  LOCAL_ONLY: 'local_only',
  EXCLUDED_SENSITIVE: 'excluded_sensitive',
});

const CONFLICT = Object.freeze({
  OWNER_ONLY: 'owner_only',     // الفرع المالك وحده يكتب؛ غيره يُرفض ويُعلَن
  REVISION: 'revision',         // Optimistic concurrency بعمود مراجعة
  HQ_ONLY: 'hq_only',           // الإدارة تكتب، الفروع تقرأ
  APPEND_ONLY: 'append_only',   // الكل يضيف، لا أحد يعدّل، والرصيد مشتق
  NONE: 'none',                 // لا يُزامَن
});

const { BRANCH_OWNED_TABLES, HQ_OWNED_TABLES, SHARED_APPEND_TABLES } = require('./id-ranges');

// ══════════════════════════════════════════════════════════════════
// الأعمدة الممنوعة — §16 «عدم إرسال أسرار»
// ══════════════════════════════════════════════════════════════════

/**
 * `password_hash` لا يغادر الجهاز أبدًا: التجزئة نفسها مادة خام لكسر
 * كلمة السر، ولا معنى لها على فرع آخر (المصادقة محلية).
 */
const EXCLUDE_COLUMNS = Object.freeze({
  users: Object.freeze(['password_hash', 'failed_attempts', 'locked_until', 'last_login']),
});

/**
 * `settings` جدول مفتاح/قيمة، فالحجب بالاسم لا بالعمود. نفس المنطق الذي
 * يستخدمه الأصل في `SENSITIVE_SETTING_KEYS` لقراءة الإعدادات.
 */
const SENSITIVE_KEY_RE = /(password|passwd|secret|token|api[_-]?key|private[_-]?key|credential|mobile_link_invites|_hash$)/i;

/**
 * أعمدة `NOT NULL` لا يجوز نقل قيمتها: تُحجب، ويُكتب مكانها **قيمة مستحيلة**
 * عند إنشاء صفّ جديد فقط.
 *
 * `'!'` ليست تجزئة صالحة لأي خوارزمية، فالحساب الوارد من فرع آخر موجود
 * **مقفولًا** حتى يضبط له مدير كلمة سر محليًا. البديلان أسوأ: حذف العمود
 * يجعل INSERT يفشل (NOT NULL) فيضيع المستخدم، وترك القيمة يجعل فرعًا يزرع
 * تجزئة في فرع آخر. والصفّ **الموجود** لا يُمسّ: لا يُدهس `password_hash`
 * محليّ بتحديث وارد.
 */
const SENTINEL_COLUMNS = Object.freeze({
  users: Object.freeze({ password_hash: '!' }),
});

/** مفتاح إعداد يُمنع نقله إلى فرع آخر */
function isSensitiveSettingKey(key) {
  return SENSITIVE_KEY_RE.test(String(key || ''));
}

// ══════════════════════════════════════════════════════════════════
// التصنيف — كل جدول مرة واحدة، وبسببه
// ══════════════════════════════════════════════════════════════════

/**
 * جداول مشتركة على مستوى المتجر: الفرع الرئيسي يكتبها، والباقي يقرأ.
 * `settings` فيها أسرار (توكن الموبايل) ⇒ تُنقّى عند الإرسال والاستقبال.
 */
const TENANT_SHARED = Object.freeze({
  branches: 'تعريف الفروع نفسه — تُدار من الرئيسي ويقرأها الجميع',
  settings: 'إعدادات المتجر — تُدار من الرئيسي، وأسرارها تُنقّى بمفتاحها',
});

/**
 * محلي فقط: لا يغادر الجهاز. كلٌّ منها بسبب مكتوب، لا لأن الـtrigger غائب
 * — الغياب نتيجة التصنيف لا حجّته.
 */
const LOCAL_ONLY = Object.freeze({
  // آلة المزامنة نفسها
  sync_control: 'حالة هذا الجهاز: فرعه، تفعيله، مؤشره',
  sync_outbox: 'صندوق الصادر — ملك الجهاز الذي أنشأه',
  sync_state: 'بصمة آخر مزامنة لكل جدول على هذا الجهاز',
  sync_touch: 'سجل لمس محلي يخدم الرفع التزايدي',
  sync_touched_days: 'أيام تغيّر ملخصها — حساب محلي',
  sync_skipped_rows: 'صفوف رفضها البروكسي — سجل جهاز',
  sync_kpis_local: 'آخر kpis محسوب على هذا الجهاز',
  schema_migrations: 'سجل ترحيلات مخطط هذا الجهاز — كل جهاز يرحّل قاعدته بنفسه',
  // ملاحظة: `sqlite_sequence` ليس جدولًا تجاريًا ولا يُصنَّف — `validate()`
  // يستثني كل `sqlite_%` من القاعدة. تصنيفه كان سيجعل العدد ١١٧ بدل ١١٦
  // الحقيقي، ويوهم بأن هناك جدولًا يُنسى.
  // إعدادات وعلامات جهاز
  app_settings: 'تفضيلات واجهة محلية (تبويبات، أعمدة، تنبيهات)',
  barcode_config: 'إعداد قارئ الباركود الموصول بهذا الجهاز',
  invoice_counters: 'عدّاد ترقيم الفواتير — لكل فرع عدّاده، ومزامنته تصنع تكرارًا',
  safe_negative_events: 'سجل منع الرصيد السالب — تشخيص جهاز لا بيانات تجارية',
  // مساعدات سحابية/موبايل مستقلة عن مزامنة الفروع
  cloud_members: 'عضوية النسخ الاحتياطي السحابي — نظام آخر تمامًا',
  pending_supabase_deletes: 'شواهد حذف للنسخ الاحتياطي السحابي — نظام آخر',
  mobile_request_applied: 'منع تكرار طلبات الموبايل على هذا الجهاز',
  member_permissions_uploaded: 'علامة رفع صلاحيات الأعضاء',
  return_request_keys: 'مفاتيح منع تكرار طلبات المرتجع',
  stocktake_mobile_batches: 'دفعات جرد من الموبايل — حالة جهاز',
  // مرفقات ثنائية: نقلها صفًّا لا ينقل الملف
  device_purchase_attachments: 'مرفقات شراء — الملف على القرص، ونقل الصف وحده يكذب',
  device_purchase_attachment_links: 'ربط المرفقات بالأجهزة — تابع للمرفقات',
  // واتساب
  whatsapp_campaigns: 'حملات واتساب — حالة جهاز الإرسال',
  whatsapp_campaign_recipients: 'مستلمو الحملات — حالة جهاز',
  whatsapp_contact_stats: 'إحصاءات جهات الاتصال — كاش محلي',
  whatsapp_inbound_pending: 'رسائل واردة معلّقة — طابور جهاز',
  whatsapp_send_log: 'سجل إرسال واتساب — سجل جهاز',
  whatsapp_send_queue: 'طابور إرسال واتساب — لا معنى له على فرع آخر',
  // ستور 4.3.1 (M206/M207): ليست في `BRANCH_OWNED_TABLES` ولا في
  // supabase-sync/sync-touch بالأصل — النشر والطلبات عبر بروكسي سحابي
  // مستقل تمامًا عن مزامنة الفروع، فلا تُزامَن صفًّا لفرع آخر.
  store_listings: 'نشر أصناف الستور العام لهذا الفرع — يُدفع للبروكسي السحابي، لا لمزامنة الفروع',
  store_listing_photos: 'صور منتجات الستور — مرفقات على القرص، ونقل الصف وحده يكذب',
  store_branch_info: 'بيانات ظهور هذا الفرع في الستور العام — تخصّ فرعه وحده وتُدفع للبروكسي',
  store_requests: 'طلبات حجز الستور الواردة لهذا الفرع من البروكسي — قرارها وحالتها محليان',
});

/**
 * حساس: لا يُرسَل إلا بقرار صريح ومبرَّر (§4). `audit_log` يخصّ جهازًا
 * بعينه ويحمل تفاصيل دخول وخروج؛ إرساله إلى كل فرع يوسّع سطح الاطلاع بلا
 * فائدة تشغيلية.
 */
const EXCLUDED_SENSITIVE = Object.freeze({
  audit_log: 'سجل تدقيق جهاز — يحتوي تفاصيل جلسات، ولا حاجة تشغيلية له على فرع آخر',
});

/**
 * بيانات تجارية بلا trigger اليوم — التصنيف **استنتاج** من الاسم والعلاقات
 * ويحتاج توقيع المالك (§21.9). كل واحدة منها إما ثغرة تغطية أو قرار تصميم
 * صحيح؛ ولا يجوز أن تبقى غير مصنَّفة.
 */
const INFERRED = Object.freeze({
  held_invoices: [CLASS.LOCAL_ONLY, 'فواتير معلّقة: سلة كاشير موقوفة على هذا الجهاز — لا تُشارَك'],
  held_invoice_items: [CLASS.LOCAL_ONLY, 'بنود الفاتورة المعلّقة — تابع لها'],
  held_invoice_events: [CLASS.LOCAL_ONLY, 'أحداث الفاتورة المعلّقة — سجل جهاز'],
});

/**
 * صُنِّفت استنتاجًا، ثم **اعتمدها المالك** (2026-12-14) بإضافة triggers
 * الصندوق لها في `src/sync/outbox.js`. صارت `evidence`: السلوك الآن يثبت
 * التصنيف، لا التخمين. وكانت قبل ذلك «تُزامَن» على الورق فقط، والكتابة
 * عليها لا تصل إلى فرع آخر أبدًا.
 */
const APPROVED_AFTER_GAP = Object.freeze({
  invoice_notes: [CLASS.BRANCH_OWNED, 'ملاحظات على فاتورة — تسقط إن لم تُزامَن مع فاتورتها'],
  purchase_orders: [CLASS.BRANCH_OWNED, 'أوامر شراء للموردين — بيانات تجارية للفرع'],
  purchase_order_items: [CLASS.BRANCH_OWNED, 'بنود أوامر الشراء — تابع لها'],
  device_skus: [CLASS.TENANT_SHARED, 'أكواد SKU لأجهزة — بيانات مرجعية مشتركة'],
});

// ══════════════════════════════════════════════════════════════════
// البناء من الاسكيما الحقيقية
// ══════════════════════════════════════════════════════════════════

function tableExists(db, t) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
}

function columnsOf(db, t) {
  try { return db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name); } catch (_) { return []; }
}

function primaryKeyOf(db, t) {
  try {
    const pks = db.prepare(`PRAGMA table_info(${t})`).all().filter((c) => c.pk > 0);
    return pks.length === 1 ? pks[0].name : null;
  } catch (_) { return null; }
}

function foreignKeysOf(db, t) {
  try {
    return db.prepare(`PRAGMA foreign_key_list(${t})`).all()
      .map((f) => ({ table: f.table, from: f.from, to: f.to }));
  } catch (_) { return []; }
}

function hasOutboxTrigger(db, t) {
  return !!db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_outbox_%' AND name LIKE ?"
  ).get(`%_${t}`);
}

function allTables(db) {
  return db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all().map((r) => r.name);
}

/**
 * يبني خريطة كاملة: كل جدول في القاعدة + تصنيفه + وقائعه.
 *
 * @returns {Map<string, object>}
 */
function build(db) {
  const map = new Map();

  const put = (table, cls, conflict, sync, confidence, reason) => {
    map.set(table, {
      table, cls, conflict, sync, confidence, reason,
      pk: null, columns: [], fks: [], hasBranchId: false, hasOutboxTrigger: false,
      excludeColumns: EXCLUDE_COLUMNS[table] || [],
    });
  };

  for (const t of BRANCH_OWNED_TABLES) {
    put(t, CLASS.BRANCH_OWNED, CONFLICT.OWNER_ONLY, true, 'evidence',
      'ملك فرع واحد: يُنشئه ويعدّله هو وحده، والباقي نسخة قراءة');
  }
  for (const t of Object.keys(TENANT_SHARED)) {
    put(t, CLASS.TENANT_SHARED, CONFLICT.REVISION, true, 'evidence', TENANT_SHARED[t]);
  }
  for (const t of HQ_OWNED_TABLES) {
    // «إدارة مركزية» ليست فئة خامسة: هي `tenant_shared` بسياسة تعارض
    // `hq_only` — نفس الفئة، وصلاحية كتابة أضيق. خلطها بفئة خامسة كان
    // يجعل `counts` تحمل مفتاحًا `undefined`.
    put(t, CLASS.TENANT_SHARED, CONFLICT.HQ_ONLY, true, 'evidence',
      'إدارة مركزية: الرئيسي يكتب والفروع تقرأ');
  }
  for (const t of SHARED_APPEND_TABLES) {
    put(t, CLASS.TENANT_SHARED, CONFLICT.APPEND_ONLY, true, 'evidence',
      'إضافة فقط: الكل يضيف ولا أحد يعدّل، والرصيد مشتق من الإضافات');
  }
  for (const t of Object.keys(LOCAL_ONLY)) {
    put(t, CLASS.LOCAL_ONLY, CONFLICT.NONE, false, 'evidence', LOCAL_ONLY[t]);
  }
  for (const t of Object.keys(EXCLUDED_SENSITIVE)) {
    put(t, CLASS.EXCLUDED_SENSITIVE, CONFLICT.NONE, false, 'evidence', EXCLUDED_SENSITIVE[t]);
  }
  for (const [t, [cls, reason]] of Object.entries({ ...INFERRED, ...APPROVED_AFTER_GAP })) {
    const conflict = cls === CLASS.BRANCH_OWNED ? CONFLICT.OWNER_ONLY
      : cls === CLASS.TENANT_SHARED ? CONFLICT.REVISION : CONFLICT.NONE;
    const confidence = Object.prototype.hasOwnProperty.call(APPROVED_AFTER_GAP, t) ? 'evidence' : 'inferred';
    put(t, cls, conflict, cls !== CLASS.LOCAL_ONLY, confidence, reason);
  }

  // وقائع الاسكيما تُقرأ الآن، لا تُكتب بيد
  for (const [t, rec] of map) {
    if (!tableExists(db, t)) continue;
    rec.columns = columnsOf(db, t);
    rec.pk = primaryKeyOf(db, t);
    rec.fks = foreignKeysOf(db, t);
    rec.hasBranchId = rec.columns.includes('branch_id');
    rec.hasOutboxTrigger = hasOutboxTrigger(db, t);
  }

  return map;
}

/**
 * يفحص السجل مقابل الاسكيما الحقيقية — تقرير لا استثناء.
 *
 * @returns {{missing:string[], unknown:string[], syncedButNoTrigger:string[],
 *            triggeredButNotSynced:string[], noSinglePk:string[],
 *            badExclude:Array<{table:string,column:string}>,
 *            inferred:string[], counts:object}}
 */
function validate(db) {
  const map = build(db);
  const live = allTables(db);

  const missing = live.filter((t) => !map.has(t));
  const unknown = [...map.keys()].filter((t) => !live.includes(t));

  const syncedButNoTrigger = [];
  const triggeredButNotSynced = [];
  const noSinglePk = [];

  for (const [t, rec] of map) {
    if (!live.includes(t)) continue;
    if (rec.sync && !rec.hasOutboxTrigger) syncedButNoTrigger.push(t);
    if (!rec.sync && rec.hasOutboxTrigger) triggeredButNotSynced.push(t);
    if (rec.sync && !rec.pk) noSinglePk.push(t);
  }

  const badExclude = [];
  for (const [t, rec] of map) {
    for (const c of rec.excludeColumns) {
      if (!rec.columns.includes(c)) badExclude.push({ table: t, column: c });
    }
  }

  const inferred = [...map.values()].filter((r) => r.confidence === 'inferred').map((r) => r.table).sort();

  const counts = {};
  for (const cls of Object.values(CLASS)) {
    counts[cls] = [...map.values()].filter((r) => r.cls === cls).length;
  }
  counts.total = map.size;
  counts.synced = [...map.values()].filter((r) => r.sync).length;

  return { missing, unknown, syncedButNoTrigger, triggeredButNotSynced, noSinglePk, badExclude, inferred, counts };
}

// ══════════════════════════════════════════════════════════════════
// ترتيب التطبيق — §4 «ترتيب تطبيق التغييرات عند وجود Foreign Keys»
// ══════════════════════════════════════════════════════════════════

/**
 * ترتيب طوبولوجي للجداول المزامَنة: الأب قبل الابن.
 *
 * الحلقة تُكسر بالترتيب الأبجدي وتُعلَن في `cycles` بدل أن تُخفى — لأن
 * `applyRemote` يعطّل المفاتيح الأجنبية أصلًا، فالترتيب تحسين لا شرط صحة،
 * لكن إعلان الحلقة يمنع الاعتقاد بأن الترتيب مُثبت.
 *
 * @returns {{order:string[], cycles:string[]}}
 */
function applyOrder(db, map) {
  const reg = map || build(db);
  const nodes = [...reg.values()].filter((r) => r.sync).map((r) => r.table);
  const set = new Set(nodes);

  // edges: parent -> child
  const deps = new Map(nodes.map((t) => [t, new Set()]));
  for (const t of nodes) {
    for (const fk of reg.get(t).fks) {
      if (fk.table !== t && set.has(fk.table)) deps.get(t).add(fk.table);
    }
  }

  const order = [];
  const done = new Set();
  const cycles = [];

  while (order.length < nodes.length) {
    const ready = nodes.filter((t) => !done.has(t) && [...deps.get(t)].every((d) => done.has(d))).sort();
    if (!ready.length) {
      const rest = nodes.filter((t) => !done.has(t)).sort();
      cycles.push(...rest);
      order.push(...rest);
      break;
    }
    for (const t of ready) { order.push(t); done.add(t); }
  }

  return { order, cycles };
}

// ══════════════════════════════════════════════════════════════════
// التنقية عند العبور — §16
// ══════════════════════════════════════════════════════════════════

/**
 * يُنقّي صفًّا قبل إرساله أو قبل تطبيقه: يحذف الأعمدة الممنوعة، ويحذف صف
 * الإعداد الحسّاس كاملًا.
 *
 * دالة واحدة للاتجاهين: ما لا يُرسَل لا يُقبل. وإلا استطاع فرع أن يزرع
 * `password_hash` في فرع آخر بمجرد إرساله.
 *
 * @returns {{row:object|null, redacted:string[]}}  `null` = لا يُرسَل إطلاقًا
 */
function redactRow(table, row) {
  if (!row || typeof row !== 'object') return { row, redacted: [] };
  if (table === 'settings' && isSensitiveSettingKey(row.key)) {
    return { row: null, redacted: ['key'] };
  }
  const drop = EXCLUDE_COLUMNS[table];
  if (!drop || !drop.length) return { row, redacted: [] };

  const out = { ...row };
  const redacted = [];
  for (const c of drop) {
    if (Object.prototype.hasOwnProperty.call(out, c)) { delete out[c]; redacted.push(c); }
  }
  return { row: out, redacted };
}

/**
 * نسخة مخبَّأة لكل اتصال: بناء السجل يقرأ PRAGMA لأربعة أشياء في ١١٦ جدولًا،
 * وهذا ثمن لا يُدفَع في كل دفعة مزامنة. المفتاح هو كائن الاتصال نفسه، فقاعدة
 * جديدة تحصل على سجلها، والقاعدة المغلقة تُترك للجامع.
 */
const _cache = new WeakMap();

function forDb(db) {
  let map = _cache.get(db);
  if (!map) { map = build(db); _cache.set(db, map); }
  return map;
}

/** للاختبارات وأدوات الترحيل: تُسقط السجل المخبَّأ لاتصال بعينه */
function forget(db) {
  if (db) _cache.delete(db); else _cache.clear();
}

module.exports = {
  CLASS, CONFLICT, SENSITIVE_KEY_RE, EXCLUDE_COLUMNS, SENTINEL_COLUMNS,
  TENANT_SHARED, LOCAL_ONLY, EXCLUDED_SENSITIVE, INFERRED, APPROVED_AFTER_GAP,
  build, validate, applyOrder, redactRow, isSensitiveSettingKey,
  forDb, forget,
};
