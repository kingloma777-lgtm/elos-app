'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const {
  computeStatement, ownerWithdrawalWhere, safeExpenseWhere, profitExpenseWhere, statsSelect,
  EXPENSE_KEYS, OWNER_WITHDRAWAL_KEYS, EXPR, safeFlowSelect,
} = require('./statement');
const { withTransaction } = require('../backend/tx');
const { verifyAdminOnConn } = require('./auth');
// تعريف رصيد العميل الواحد — db.js:967. مشترك مع `src/backend/clients.js`
// عبر وحدة نقيّة (نصّ SQL فقط، بلا حالة) حتى لا يوجد رقمان لنفس العميل.
const { clientBalanceSQL: clientBalanceSQLFrom, clientInvoiceCountSQL, clientInvoiceCountListSQL } = require('./balance-sql');
// النواقص: تعريف النقص و«آخر شراء» في وحدة واحدة — الكارت والقائمة والبحث
// الثلاثة يقرأون منها، فلا يفترق رقم عن رقم (db.js:1937 و2064 و29460).
const {
  ACC_SHORT_BASE, ACC_OUT, ACC_LOW, PART_ACTIVE, PART_OUT, PART_LOW,
  shortageItems, deviceStockStatus, phoneOk, stripCosts,
} = require('../backend/shortages');
// تشخيص المرتجعات القديمة: القراءة والكتابة على تعريف واحد
// (`RETURN_REFS`) وفرع واحد، فلا تعدّ الشاشة ما لا يُصلحه الزر.
const { oldReturnsStatus: oldReturnsStatusFrom } = require('../backend/old-returns');
const loyalty = require('../backend/loyalty');
const { isSensitiveSettingKey } = require('../backend/settings');
const { registerSqlFunctions } = require('../backend/device-sku');
const partnerDraws = require('../backend/partner-draws');
const { roundMoney, moneyDp } = require('../backend/money');
const { deviceMinStockMap } = require('../backend/shortages');


/**
 * طبقة القراءة — المسارات التي تقرأ من قاعدتنا وتردّ بشكل `db.js` عندهم.
 *
 * لماذا ملف منفصل عن `elos-db.js`: ذاك جسر (تحويل طلب إلى نداء، وردّ إلى JSON)،
 * وهذا استعلامات. خلط الاثنين كان سيجعل الجسر 900 سطرًا لا يُقرأ.
 *
 * ثلاث قواعد:
 *   ١. **لا رقم مخترع.** كل عدد هنا يخرج من `SELECT`، أو صفرٌ لأن الجدول فارغ
 *      فعلًا. ما لا نستطيع حسابه بدلالتهم لا يُكتب صفرًا صامتًا: يُترك المسار
 *      بديلًا ويُسمّى في `docs/route-map.md`.
 *   ٢. **لا حساب على المال في JavaScript.** الجمع والطرح في SQL. الوحيد الذي
 *      يُحسب هنا نصوص (`sku_key`) — وليس مالًا.
 *   ٣. **الشكل من عندهم.** أسماء الحقول مأخوذة من `db.js` سطرًا بسطر، والمرجع
 *      مكتوب فوق كل دالة. حقل لا نملكه يخرج `null` ويُذكر، ولا يُحذف.
 *
 * نطاق الفرع: `branchScope` عندهم للعرض (يتبع `?branch_scope=`)، و
 * `ownBranchOnly` للحرّاس. نحن فرع واحد، فالنطاق = `branch_id` من
 * `sync_control`، ويُحترم `?branch_scope=all` في العرض فقط.
 */

/** جدول الأنواع الذي يحكم رصيد الخزنة — من `db/stats.js:198`. */
const SAFE_IN = "('deposit','sale')";
const SAFE_OUT = "('withdrawal','purchase','expense')";

/**
 * رصيد المورد المشتق — `supplierBalanceSQL` (db/stats.js:601) بالنص.
 * الفروق الثلاثة التي يشرحها تعليقهم (القبض موجب، المرتجع/السداد بالقيمة
 * المطلقة، البيع للمورد سالب) كلها هنا، وإلا اختلفت قائمة الموردين عن
 * «مستحق الموردين» في الحسابات العامة.
 */
const supplierBalanceSQL = (a) => `(
    COALESCE(${a}.opening_balance, 0)
    + COALESCE((SELECT SUM(
        CASE
          WHEN stx.type IN ('purchase', 'opening', 'receipt') THEN stx.amount
          WHEN stx.type IN ('payment', 'return') THEN -ABS(stx.amount)
          WHEN stx.type = 'adjustment' THEN stx.amount
          WHEN stx.type = 'sale' THEN -stx.amount
          WHEN stx.type = 'sale_return' THEN stx.amount
          ELSE 0
        END
      ) FROM supplier_transactions stx WHERE stx.supplier_id = ${a}.id), 0)
  )`;

/** «المورد الحي» — `supplierLiveWhere` (db/stats.js:644). */
const supplierLiveWhere = (a) => `(COALESCE(${a}.is_active, 1) = 1 AND ${a}.deleted_at IS NULL)`;

/** حركات عربي وتطويل وعلامات — نفس نطاق `db/device-sku.js:25`. */
const MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

const clean = (v) => String(v == null ? '' : v).replace(MARKS, '').replace(/\s+/g, ' ').trim();
const squash = (v) => clean(v).toLowerCase().replace(/[^0-9a-z\u0600-\u06FF+]/g, '');

/** 128 / 128gb / 128 GB / 128G → 128GB · 1T → 1TB — `device-sku.js:62`. */
function sizeKey(v) {
  const s = clean(v).toUpperCase().replace(/\s+/g, '');
  if (!s) return '';
  if (/^\d+(\.\d+)?$/.test(s)) return `${s}GB`;
  const m = /^(\d+(?:\.\d+)?)(G|GB|T|TB|M|MB)$/.exec(s);
  if (m) return m[1] + (m[2][0] === 'T' ? 'TB' : m[2][0] === 'M' ? 'MB' : 'GB');
  return s;
}

const BRAND_PREFIX = {
  apple: ['iphone', 'ايفون', 'آيفون'],
  samsung: ['galaxy', 'سامسونج'],
};

/**
 * مفتاح الصنف — نسخة من `device-sku.js:76`.
 *
 * الفرق الوحيد: هم يمرّرون الشركة على `ctx.normalizeBrand` (خريطة أسماء
 * تجارية)، ونحن لا نملك تلك الخريطة، فنستخدم الاسم كما هو. لذلك قد يختلف
 * `sku_key` بين اسمين لنفس الشركة («ايفون» و«Apple») — تجميع فقط، لا رقم مال.
 * مسجَّل في KNOWN-GAPS.
 */
function skuKey(type, model, storage, ram, condition) {
  const brand = clean(type);
  const b = brand.toLowerCase();
  let m = clean(model).toLowerCase();
  const prefixes = [b, ...(BRAND_PREFIX[b] || [])].filter(Boolean).sort((x, y) => y.length - x.length);
  for (const p of prefixes) {
    if (m.startsWith(p) && m.length > p.length) { m = m.slice(p.length); break; }
  }
  return [squash(brand), squash(m) || squash(model), sizeKey(storage), sizeKey(ram), clean(condition).toLowerCase()].join('|');
}

/** `'true'`/`'false'` → منطقي، كما يفعل فرع `category` عندهم (db.js:23967). */
const coerce = (v) => (v === 'true' ? true : v === 'false' ? false : v);

function createViews({ app }) {
  const db = app.db;
  const conn = db.conn || db;
  // inventory rows carry elos_sku_key/elos_sku_model (db.js:4642) and
  // dashboard-alerts device min-stock needs elos_sku_key even when no
  // inventory backend was constructed first — register here so the read
  // layer does not depend on another backend's construction.
  try { registerSqlFunctions(conn); } catch (_e) {}

  /**
   * فرع الطلب الحالي.
   *
   * الأصل هو الجهاز (`sync_control.branch_id`)، وهذا ما كان قبل المرحلة 13.
   * والمستخدم المربوط بفرع (`auth_users.branch_id > 0`) يتقدّم عليه:
   * `useBranch()` يُنادى في `elos-db.js` قبل تنفيذ أي مسار، فيصير كل ما
   * يقرأ `currentBranch()` — النطاق والاستعلامات و`branch-scopes` — على
   * فرع المستخدم لا على فرع الجهاز.
   *
   * F6: النطاق **لكل طلب** لا متغيّر عام. كان `branchOverride` عامًا
   * بحجّة أن أجسام المسارات متزامنة، لكن المعالجات `async` (قراءة جسم،
   * شبكة، ملفات): طلب فرع B يضبط العام ثم `await`، فيقرأ طلب فرع C —
   * أو يكمل الأول بعد ضبط الثاني فيقرأ فرع غيره (تسريب عبر الفروع).
   * الآن `AsyncLocalStorage`: الموزّع ينادي `useBranch()` قبل التنفيذ
   * فيدخل سياق الطلب الحالي وحده، وكل `await` بعده يحمل فرعه،
   * والطلبات المتداخلة لا تتشارك شيئًا. `runWithBranch` هو الشكل
   * الأنظف (سياق محصور يُستعاد بعده) لمن يستطيع لفّ التنفيذ؛
   * و`useBranch` باقٍ لتوافق المنادين القائمين (الموزّع والاختبارات
   * المتزامنة: ضبط ثم قراءة ثم تصفير).
   */
  const branchContext = new AsyncLocalStorage();

  function useBranch(id) {
    const branch = Number(id) || 0;
    // مخزن جديد دائمًا لا تعديل القائم: طلبان يبدآن في نفس السياق
    // المتزامن يتشاركان المخزن لو عُدِّل، فيقرأ أحدهما فرع الآخر.
    branchContext.enterWith({ branch });
    return branch;
  }

  /** تنفيذ `fn` بنطاق فرع محصور في سياقه — لا يتسرّب للمنادي ولا لطلب آخر. */
  function runWithBranch(id, fn) {
    return branchContext.run({ branch: Number(id) || 0 }, fn);
  }

  /** فرع المستخدم المربوط في سياق الطلب الحالي (0 = غير مربوط/HQ مشرف). */
  function boundBranch() {
    const store = branchContext.getStore();
    return store ? store.branch : 0;
  }

  function currentBranch() {
    const bound = boundBranch();
    if (bound) return bound;
    const row = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return row && row.branch_id ? row.branch_id : 1;
  }

  /** هل جهازنا في الفرع الرئيسي — `isHqDevice()` عندهم يقرأ `branches.is_hq`. */
  function isHq() {
    const row = conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(currentBranch());
    return Boolean(row && row.is_hq);
  }

  /**
   * نطاق العرض — `branchScope(alias, url)` عندهم (db.js:348).
   * غير الرئيسي: فرعه وبس. الرئيسي: `?branch_scope=all` أو رقم فرع.
   *
   * الأولوية كما عندهم: بارامتر الرابط (لطلب واحد بعينه) ← النطاق المحفوظ
   * على الجلسة (`url.__scope`، يُعلَّق في البوابة) ← فرع الجهاز.
   */
  function scope(alias, url) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    const me = currentBranch();
    // Batch19 cluster A (security): a branch-bound user is clamped to their
    // own branch even when bound to HQ — scope params/session scope must
    // never widen a bound user to other branches. Unbound HQ oversight
    // (branch_scope=all/numeric) is unchanged, as in the original.
    const bound = boundBranch();
    if (bound) return `${col} = ${bound}`;
    if (!isHq()) return `${col} = ${me}`;
    const raw = String(
      (url && url.searchParams.get('branch_scope'))
      || (url && url.__scope)
      || ''
    );
    if (raw === 'all') return '1=1';
    if (/^\d+$/.test(raw)) return `${col} = ${Number(raw)}`;
    return `${col} = ${me}`;
  }

  /** `paginate` عندهم (db/context.js:239): page>=1, pageSize in [10,200]. */
  function paginateRef(page, pageSize) {
    const pg = Math.min(100000, Math.max(1, parseInt(page, 10) || 1));
    const ps = Math.min(200, Math.max(10, parseInt(pageSize, 10) || 50));
    return { page: pg, pageSize: ps, offset: (pg - 1) * ps };
  }

  /** `paginatedJson` عندهم (db/context.js:246) — الشكل حرفًا. */
  function paginatedRef(data, total, page, pageSize) {
    return {
      data,
      pagination: {
        page, pageSize, total,
        totalPages: Math.ceil(total / pageSize),
        hasNext: page * pageSize < total,
        hasPrev: page > 1,
      },
    };
  }

  /** `stats.finalize` عندهم (db/stats.js) — نفس الحقول والتقريب. */
  function finalizeStats(row) {
    const dp = moneyDp(conn);
    const r2 = (v) => roundMoney(Number(v) || 0, dp);
    const revenue = r2(row && row.revenue);
    const cost = r2(row && row.cost);
    const count = Number((row && row.count) || 0);
    return {
      count,
      qty: r2(row && row.qty),
      revenue,
      cost,
      profit: r2(revenue - cost),
      avg: count ? r2(revenue / count) : 0,
      returned_count: Number((row && row.returned_count) || 0),
      returned_value: r2(row && row.returned_value),
      return_fees: r2(row && row.return_fees),
    };
  }

  /** `dateRangeSargable` عندهم (db.js:52). */
  function dateRangeSargable(col, fromParam, toParam) {
    const parts = [];
    if (fromParam) parts.push(`${col} >= date(${fromParam})`);
    if (toParam) parts.push(`${col} < date(${toParam}, '+1 day')`);
    return parts.length ? parts.join(' AND ') : '1=1';
  }

  /**
   * بوّابة فتح تقفيلة بالمعرّف (shift-closings/:id/details ·
   * repair-day-closings/:id/details): المربوط بفرع لا يفتح إلا فرعه،
   * وجهاز فرع عادي لا يفتح إلا فرعه، وإدارة الجهاز الرئيسي تراجع أي فرع.
   * الأصل يجلب بالمعرّف بلا أي نطاق (تسريب عبر الفروع) — لا يُنسخ.
   */
  function canAccessBranch(branchId) {
    const b = Number(branchId) || 1;
    const bound = boundBranch();
    if (bound) return b === bound;
    if (!isHq()) return b === currentBranch();
    return true;
  }

  /** `mainWarehouseCond` عندهم (db.js:1890): الرئيسي بتاع الفرع المعروض. */
  function mainWarehouseCond(col, url, type) {
    const t = String(type || 'devices').replace(/[^a-z_]/g, '');
    return `(${col} IS NULL OR ${col} IN (
      SELECT id FROM warehouses
      WHERE type = '${t}' AND COALESCE(is_storage_only, 0) = 0
        AND COALESCE(is_active, 1) = 1 AND ${scope('', url)}
    ))`;
  }

  /** حدّ النداء الافتراضي — كما `UNPAGED_CAP` عندهم. */
  const cap = (url, dflt = 500) => {
    const raw = String((url && url.searchParams.get('limit')) || '');
    if (!/^\d+$/.test(raw)) return dflt;
    const n = Number(raw);
    return n > 0 && n < 2000 ? n : dflt;
  };

  // ══════════════════════════════════════════════════════════════════
  // S1 — الإعدادات والفروع. أولًا لأن كل رقم مالي عندهم يقرأ العملة
  //       والخانات العشرية من `settings`، فتوصيلها بعد غيره يعني أرقامًا
  //       بصيغة خاطئة.
  // ══════════════════════════════════════════════════════════════════

  /**
   * GET /settings — db.js:23945.
   * الشكل: خريطة `{key: value}`، أو `{[key]: value|null}` عند `?key=`.
   * فرع `?category=` يرشّح بالفئة ويحوّل `'true'/'false'` إلى منطقي.
   */
  function settings(url) {
    const key = url.searchParams.get('key');
    const category = url.searchParams.get('category');
    const me = currentBranch();

    // ?key= يتقدّم على ?category= (db.js:23989: if key … else if category).
    // المفاتيح السرّية لا تخرج أبدًا — لا في القائمة ولا منفردة (الأصل
    // يحجبها عن القائمة ويعيدها للمدير منفردة؛ لا نكرّر الإفشاء).
    if (key) {
      if (isSensitiveSettingKey(key)) return { [key]: null };
      const rows = conn.prepare(`
        SELECT key, value FROM settings
        WHERE key = ? AND (branch_id = 0 OR branch_id = ?)
        ORDER BY branch_id
      `).all(key, me);
      return { [key]: rows.length ? coerce(rows[rows.length - 1].value) : null };
    }

    // الشركة (branch_id = 0) ثم فرعي فوقها — نفس ترتيب الكاش عندهم.
    const rows = category
      ? conn.prepare(`
          SELECT key, value FROM settings
          WHERE category = ? AND (branch_id = 0 OR branch_id = ?)
          ORDER BY branch_id
        `).all(category, me)
      : conn.prepare(`
          SELECT key, value FROM settings
          WHERE branch_id = 0 OR branch_id = ?
          ORDER BY branch_id
        `).all(me);

    const map = {};
    for (const r of rows) {
      if (!isSensitiveSettingKey(r.key)) map[r.key] = coerce(r.value);
    }
    return map;
  }

  /** GET /branches — db.js:14928: `SELECT * FROM branches ORDER BY id`، و`?id=` صفًّا واحدًا. */
  function branches(url) {
    const id = url.searchParams.get('id');
    if (id) return conn.prepare('SELECT * FROM branches WHERE id = ?').get(Number(id)) || null;
    return conn.prepare('SELECT * FROM branches ORDER BY id').all();
  }

  /**
   * GET /branch-scopes — db.js:16132.
   * الشكل: `{isHq, current, multiBranch?, options:[{value,label}]}`.
   * عندهم «كل الفروع مجمّعة» يظهر فقط إذا وُجد فرع آخر فعليًا.
   */
  function branchScopes() {
    const me = currentBranch();
    const hq = isHq();
    const mine = conn.prepare('SELECT id, code, name FROM branches WHERE id = ?').get(me)
      || { id: me, name: 'فرعي' };

    // مستخدم مربوط بفرع: نطاقه فرعه، لا فرع الجهاز. لا مبدّل ولا «كل
    // الفروع» — حتى لو كان فرعه هو الرئيسي، لأن الربط صريح.
    if (boundBranch()) {
      return { isHq: false, current: me, options: [{ value: String(me), label: mine.name }] };
    }

    if (!hq) return { isHq: false, current: me, options: [{ value: String(me), label: mine.name }] };

    const others = conn.prepare(
      'SELECT id, code, name FROM branches WHERE is_active = 1 AND id <> ? ORDER BY id'
    ).all(me);

    if (!others.length) {
      return { isHq: true, current: me, multiBranch: false, options: [{ value: String(me), label: mine.name }] };
    }

    return {
      isHq: true,
      current: me,
      multiBranch: true,
      options: [
        { value: String(me), label: `${mine.name} (الرئيسي)` },
        ...others.map((b) => ({ value: String(b.id), label: b.name })),
        { value: 'all', label: 'كل الفروع مجمّعة' },
      ],
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // S2 — نقطة البيع من طرفها: المحافظ، الإكسسوارات، قطع الصيانة،
  //       المبيعات، وحركات الإكسسوار.
  // ══════════════════════════════════════════════════════════════════

  /**
   * GET /payment-wallets — db.js:41253.
   * `pw.*` + `bank_name` + `bank_account_name`، مرتّبة كما عندهم.
   *
   * لا نُنشئ المحافظ الافتراضية تلقائيًا كما يفعلون: ذلك كتابة داخل GET،
   * والبذر عندنا في `tools/seed-phase10.js` صراحةً.
   */
  function paymentWallets(url) {
    const type = url.searchParams.get('type');
    const activeOnly = url.searchParams.get('active_only') === 'true';

    let sql = `
      SELECT pw.*, ba.bank_name, ba.account_name AS bank_account_name
      FROM payment_wallets pw
      LEFT JOIN bank_accounts ba ON pw.bank_id = ba.id
      WHERE ${scope('pw', url)}`;
    const params = [];

    if (type) {
      sql += ' AND pw.type = ?';
      params.push(type === 'mobile' ? 'mobile_wallet' : type);
    }
    if (activeOnly) sql += ' AND pw.is_active = 1';
    sql += ' ORDER BY pw.type, pw.is_default DESC, pw.name';

    return conn.prepare(sql).all(...params);
  }

  /**
   * GET /accessories — db.js:5643 (4.3.1), نقل حرفي لكل الأوضاع:
   * getLastShortCode · pos-stats · count_only · report_summary · low_stock ·
   * page · search · limit · default (all-active, id DESC).
   * النطاق scope(url): إدارة الرئيسي branch_scope=all/رقم كما الأصل؛
   * المربوط بفرع يُقصر على فرعه (PARTIAL-security معلَن — الأصل نطاقه
   * بفرع الجهاز فقط فيقرأ المربوط فرع الجهاز/الكل).
   * getLastShortCode بلا نطاق عندهم (MAX عالمي) — للمربوط يُقصر على فرعه
   * هنا (تسريب آخر كود فرع آخر)، وهو من الفروق المعلنة.
   */
  function accessories(url) {
    const action = url.searchParams.get('action');
    const BRANCH_SCOPE_ACC = scope('', url);

    const _reqWhId = url.searchParams.get('warehouse_id');
    let _reqIsFixedAssets = false;
    if (_reqWhId) {
      const _winfo = conn.prepare('SELECT type FROM warehouses WHERE id = ?').get(parseInt(_reqWhId, 10));
      _reqIsFixedAssets = !!(_winfo && _winfo.type === 'fixed_assets');
    }
    const EXCLUDE_FIXED_ASSETS = _reqIsFixedAssets
      ? '1=1'
      : '(warehouse_id IS NULL OR warehouse_id NOT IN (SELECT id FROM warehouses WHERE type = \'fixed_assets\'))';

    if (action === 'getLastShortCode') {
      const lastCode = conn.prepare(`
        SELECT MAX(CAST(short_code AS INTEGER)) as lastCode
        FROM accessories
        WHERE short_code IS NOT NULL AND short_code != ''
        AND CAST(short_code AS INTEGER) >= 500000
        AND CAST(short_code AS INTEGER) < 900000
        ${boundBranch() ? `AND branch_id = ${boundBranch()}` : ''}
      `).get();
      return { lastCode: (lastCode && lastCode.lastCode) || null };
    }

    if (action === 'pos-stats') {
      const warehouseIdParam = url.searchParams.get('warehouse_id');
      let whereClause = 'is_active = 1';
      const statsParams = [];
      if (warehouseIdParam) {
        whereClause += ' AND (warehouse_id = ? OR warehouse_id IS NULL)';
        statsParams.push(parseInt(warehouseIdParam, 10));
      }
      whereClause += ` AND ${EXCLUDE_FIXED_ASSETS}`;
      const countResult = conn.prepare(`SELECT COUNT(*) as itemCount FROM accessories WHERE ${scope('', url)} AND ${whereClause} AND quantity > 0`).get(...statsParams);
      const sumResult = conn.prepare(`SELECT COALESCE(SUM(quantity), 0) as totalQty, COALESCE(AVG(CASE WHEN quantity > 0 THEN COALESCE(NULLIF(sell_price, 0), sale_price, 0) END), 0) as avgPrice FROM accessories WHERE ${scope('', url)} AND ${whereClause}`).get(...statsParams);
      return {
        itemCount: countResult.itemCount,
        totalQty: sumResult.totalQty,
        avgPrice: sumResult.avgPrice,
      };
    }

    const countOnly = url.searchParams.get('count_only') === 'true';
    if (countOnly) {
      const warehouseIdParam = url.searchParams.get('warehouse_id');
      let countQuery = `SELECT COUNT(*) as count FROM accessories WHERE ${scope('', url)} AND is_active = 1 AND quantity > 0`;
      const countParams = [];
      if (warehouseIdParam) {
        countQuery += ' AND (warehouse_id = ? OR warehouse_id IS NULL)';
        countParams.push(parseInt(warehouseIdParam, 10));
      }
      countQuery += ` AND ${EXCLUDE_FIXED_ASSETS}`;
      const result = conn.prepare(countQuery).get(...countParams);
      return { count: result.count };
    }

    const reportThreshold = Math.max(1, parseInt(url.searchParams.get('threshold'), 10) || 5);
    if (url.searchParams.get('report_summary') === 'true') {
      const rows = conn.prepare(`
        SELECT category, quantity, min_stock, purchase_price
        FROM accessories
        WHERE ${scope('', url)} AND is_active = 1 AND ${EXCLUDE_FIXED_ASSETS}
      `).all();
      const summary = { total: rows.length, totalQty: 0, stockValue: 0, capitalCost: 0, lowStock: 0, categoryQty: {} };
      for (const row of rows) {
        const qty = Number(row.quantity) || 0;
        const minStock = Number(row.min_stock) || reportThreshold;
        summary.totalQty += qty;
        // stockValue عندهم يبقى 0 (cost_price leg ميتة) وcapitalCost وحده يُجمع — حرفيًا.
        summary.capitalCost += qty * (Number(row.purchase_price) || 0);
        if (qty <= minStock) summary.lowStock += 1;
        const category = row.category || 'other';
        summary.categoryQty[category] = (summary.categoryQty[category] || 0) + qty;
      }
      return summary;
    }

    if (url.searchParams.get('low_stock') === 'true') {
      return conn.prepare(`
        SELECT * FROM accessories
        WHERE ${scope('', url)} AND is_active = 1 AND ${EXCLUDE_FIXED_ASSETS}
          AND quantity <= COALESCE(NULLIF(min_stock, 0), @threshold)
        ORDER BY quantity ASC, id DESC
      `).all({ threshold: reportThreshold });
    }

    if (url.searchParams.get('page')) {
      const page = Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1);
      const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get('pageSize'), 10) || 50));
      const offset = (page - 1) * pageSize;
      const conditions = ['is_active = 1', EXCLUDE_FIXED_ASSETS];
      if (url.searchParams.get('all_branches') === '1'
          && !url.searchParams.get('branch_scope')) {
        url.__scope = 'all';
      }
      const args = { limit: pageSize, offset };
      const search = (url.searchParams.get('search') || '').trim();
      const category = (url.searchParams.get('category') || '').trim();
      const stock = (url.searchParams.get('stock') || '').trim();
      if (search) { conditions.push('(name LIKE @search OR location LIKE @search)'); args.search = `%${search}%`; }
      if (category) { conditions.push('category = @category'); args.category = category; }
      if (stock === 'low') conditions.push('quantity > 0 AND quantity <= COALESCE(NULLIF(min_stock, 0), @threshold)');
      else if (stock === 'out') conditions.push('quantity = 0');
      else if (stock === 'available') conditions.push('quantity > COALESCE(NULLIF(min_stock, 0), @threshold)');
      // الأصل يضع threshold دائمًا وbetter-sqlite3 يتجاهل الزائد؛
      // node:sqlite يرمي Unknown named parameter — نضعه عند استعماله فقط.
      if (stock === 'low' || stock === 'available') args.threshold = reportThreshold;
      const where = conditions.join(' AND ');
      const countArgs = Object.assign({}, args);
      delete countArgs.limit; delete countArgs.offset;
      const total = (conn.prepare(`SELECT COUNT(*) AS total FROM accessories WHERE ${scope('', url)} AND ${where}`).get(countArgs) || {}).total || 0;
      const rows = conn.prepare(`
        SELECT *,
          (SELECT MAX(am.created_at) FROM accessory_movements am WHERE am.accessory_id = accessories.id) AS last_movement_at,
          COALESCE((SELECT SUM(am.quantity) FROM accessory_movements am WHERE am.accessory_id = accessories.id AND am.type = 'sale'), 0) AS sales_count
        FROM accessories
        WHERE ${scope('', url)} AND ${where}
        ORDER BY id DESC LIMIT @limit OFFSET @offset
      `).all(args);
      return { rows, total, page, pageSize };
    }

    const searchParam = url.searchParams.get('search');
    const warehouseIdParam = url.searchParams.get('warehouse_id');
    if (searchParam) {
      let searchQuery = `
        SELECT a.*, a.code as code, a.condition as condition,
        a.purchase_price as cost_price,
        COALESCE(NULLIF(a.sell_price, 0), a.sale_price, 0) as sell_price,
        COALESCE((SELECT SUM(am.quantity) FROM accessory_movements am WHERE am.accessory_id = a.id AND am.type = 'sale'), 0) as sales_count
        FROM accessories a
        WHERE ${scope('a', url)} AND a.is_active = 1 AND a.quantity > 0
        AND (a.name LIKE ? OR a.code LIKE ? OR a.barcode LIKE ? OR a.short_code LIKE ? OR a.category LIKE ? OR a.sku LIKE ?)
      `;
      const searchLike = `%${searchParam}%`;
      const searchParams = [searchLike, searchLike, searchLike, searchLike, searchLike, searchLike];
      if (warehouseIdParam) {
        searchQuery += ' AND (a.warehouse_id = ? OR a.warehouse_id IS NULL)';
        searchParams.push(parseInt(warehouseIdParam, 10));
      }
      searchQuery += ` AND ${EXCLUDE_FIXED_ASSETS}`;
      searchQuery += ' ORDER BY sales_count DESC LIMIT 50';
      return conn.prepare(searchQuery).all(...searchParams);
    }

    const limitParam = url.searchParams.get('limit') ? parseInt(url.searchParams.get('limit'), 10) : null;
    const LAST_MOVEMENT = '(SELECT MAX(am.created_at) FROM accessory_movements am WHERE am.accessory_id = accessories.id) as last_movement_at';
    if (limitParam && limitParam > 0) {
      return conn.prepare(`SELECT *, ${LAST_MOVEMENT} FROM accessories WHERE is_active = 1 AND quantity > 0 AND ${EXCLUDE_FIXED_ASSETS} AND ${BRANCH_SCOPE_ACC} ORDER BY id DESC LIMIT ?`).all(Math.min(limitParam, 500));
    }
    return conn.prepare(`SELECT *, ${LAST_MOVEMENT} FROM accessories WHERE is_active = 1 AND ${EXCLUDE_FIXED_ASSETS} AND ${BRANCH_SCOPE_ACC} ORDER BY id DESC`).all();
  }

  /**
   * GET /inventory — db.js:4642 (4.3.1). All three shapes: plain list,
   * report_summary=true, page/pageSize. Exact columns/filters/order/limit.
   * Non-HQ: branch forced own (scope) and other-branch supplier/warehouse/
   * client join names hidden (security fix; HQ oversight unchanged).
   */
  function inventoryList(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    if (q.report_summary === 'true') {
      const rows = conn.prepare(`
        SELECT d.type, d.model, d.status, d.purchase_cost,
          (SELECT s.sell_price FROM sales s WHERE s.device_id=d.id AND s.status='completed' ORDER BY s.id DESC LIMIT 1) AS sell_price,
          (SELECT s.discount FROM sales s WHERE s.device_id=d.id AND s.status='completed' ORDER BY s.id DESC LIMIT 1) AS discount
        FROM devices d
        WHERE ${scope('d', url)}
      `).all();
      const summary = { total: rows.length, stockValue: 0, soldValue: 0, soldCost: 0, statusCounts: {}, brandCounts: {} };
      for (const row of rows) {
        summary.statusCounts[row.status] = (summary.statusCounts[row.status] || 0) + 1;
        if (row.status === 'in_stock') summary.stockValue += Number(row.purchase_cost) || 0;
        if (row.status === 'sold') {
          summary.soldValue += Number(row.sell_price) || 0;
          summary.soldCost += Number(row.purchase_cost) || 0;
        }
        let brand = row.type || 'أخرى';
        if (brand === 'iPhone') brand = 'Apple';
        else if (brand === 'Android') {
          const model = (row.model || '').toLowerCase();
          if (model.includes('samsung') || model.includes('galaxy')) brand = 'Samsung';
          else if (model.includes('oppo')) brand = 'Oppo';
          else if (model.includes('realme')) brand = 'Realme';
          else if (model.includes('vivo')) brand = 'Vivo';
          else if (model.includes('xiaomi') || model.includes('redmi') || model.includes('poco')) brand = 'Xiaomi';
          else if (model.includes('huawei')) brand = 'Huawei';
          else if (model.includes('honor')) brand = 'Honor';
          else if (model.includes('nokia')) brand = 'Nokia';
          else brand = 'أخرى';
        }
        summary.brandCounts[brand] = (summary.brandCounts[brand] || 0) + 1;
      }
      return summary;
    }

    const hq = isHq();
    const me = currentBranch();
    // Join-name guards: only bite on non-HQ when the joined row is another
    // branch's; on HQ they are constant-true (original behaviour).
    const supOk = hq ? '1=1' : `COALESCE(sp.branch_id, ${me}) = ${me}`;
    const whOk = hq ? '1=1' : `COALESCE(w.branch_id, ${me}) = ${me}`;
    const clOk = hq ? '1=1' : `COALESCE(lcl.branch_id, ${me}) = ${me}`;
    let sql = `
    SELECT
      d.id, d.type, d.model, d.storage, d.color, d.ram, d.condition,
      d.imei1, d.imei2, d.purchase_cost, d.expected_price, d.wholesale_price,
      d.ntra_tax, d.status, d.battery_health, d.battery_cycles, d.has_box,
      d.source, d.source_name, d.supplier_id,
      CASE WHEN ${supOk} THEN sp.name END AS supplier_name,
      CASE WHEN ${supOk} THEN sp.phone END AS supplier_phone,
      d.notes, d.warehouse_id, d.short_code, d.location,
      d.created_at, d.updated_at,
      d.machine_category, d.thread_count, d.power_type, d.needle_type, d.motor_condition,
      CASE WHEN ${whOk} THEN w.name END as warehouse_name,
      CASE WHEN ${whOk} THEN w.icon END as warehouse_icon,
      d.branch_id,
      elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition) AS sku_key,
      COALESCE(dsk.model, elos_sku_model(d.type, d.model)) AS sku_model,
      CASE
        WHEN d.warehouse_id IS NULL THEN 'مخزن الأجهزة الرئيسي'
        ELSE COALESCE(CASE WHEN ${whOk} THEN w.name END, 'مخزن غير معروف')
      END as warehouse_display_name,
      lc.sell_price AS sell_price,
      lc.vat_amount AS vat_amount,
      lc.created_at AS sale_date,
      la.invoice_number AS invoice_number,
      la.discount AS discount,
      la.paid_now AS paid_now,
      la.payment_method AS payment_method,
      CASE WHEN COALESCE(la.status, '') != 'returned' THEN la.client_id END AS client_id,
      COALESCE(NULLIF(la.customer_name, ''),
        CASE WHEN COALESCE(la.status, '') != 'returned' AND ${clOk}
          THEN lcl.name END) AS customer_name,
      COALESCE(NULLIF(la.customer_phone, ''),
        CASE WHEN COALESCE(la.status, '') != 'returned' AND ${clOk}
          THEN lcl.phone END) AS customer_phone,
      CASE WHEN COALESCE(la.status, '') != 'returned' THEN COALESCE(la.seller_employee_name,
        lus.display_name, la.username) END AS seller_name
        FROM devices d
        LEFT JOIN warehouses w ON w.id = d.warehouse_id
        LEFT JOIN device_skus dsk ON dsk.sku_key = elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition)
        LEFT JOIN suppliers sp ON sp.id = d.supplier_id
        LEFT JOIN sales lc ON lc.id = (SELECT s.id FROM sales s WHERE s.device_id = d.id AND s.status = 'completed' ORDER BY s.id DESC LIMIT 1)
        LEFT JOIN sales la ON la.id = (SELECT s.id FROM sales s WHERE s.device_id = d.id ORDER BY s.id DESC LIMIT 1)
        LEFT JOIN clients lcl ON lcl.id = la.client_id
        LEFT JOIN users lus ON lus.username = la.username
        WHERE 1=1
      `;
    const args = {};
    sql += ` AND ${scope('d', url)}`;
    if (q.short_code) { sql += ' AND d.short_code = @short_code'; args.short_code = String(q.short_code).trim(); }
    if (q.imei) {
      const full = String(q.imei).trim();
      const words = full.split(/\s+/).filter(Boolean).slice(0, 8);
      const parts = words.map((w, i) => {
        args['qw' + i] = `%${w}%`;
        return `(d.imei1 LIKE @qw${i} OR d.imei2 LIKE @qw${i} OR d.model LIKE @qw${i} OR d.short_code LIKE @qw${i}
                 OR d.type LIKE @qw${i} OR d.storage LIKE @qw${i} OR d.ram LIKE @qw${i} OR d.location LIKE @qw${i})`;
      });
      args.imeiSq = `%${full.replace(/\s+/g, '')}%`;
      sql += ` AND ((${parts.join(' AND ') || '1=1'}) OR REPLACE(COALESCE(d.type,'') || COALESCE(d.model,''), ' ', '') LIKE @imeiSq OR REPLACE(COALESCE(d.model,''), ' ', '') LIKE @imeiSq)`;
    }
    if (q.type) { sql += ' AND (d.type = @type OR d.type LIKE @typeLike OR d.model LIKE @typeLike)'; args.type = q.type; args.typeLike = `%${q.type}%`; }
    if (q.condition) { sql += ' AND d.condition = @cond'; args.cond = q.condition; }
    if (q.status) {
      const ALLOWED = ['in_stock', 'sold', 'reserved', 'returned', 'scrapped', 'archived'];
      const wanted = String(q.status).split(',').map((x) => x.trim()).filter((x) => ALLOWED.includes(x));
      if (wanted.length === 1) { sql += ' AND d.status = @st'; args.st = wanted[0]; }
      else if (wanted.length > 1) { sql += ` AND d.status IN (${wanted.map((x) => `'${x}'`).join(',')})`; }
      else { sql += ' AND 1=0'; }
    }
    const soldDateExpr = `(SELECT MAX(s2.created_at) FROM sales s2
                           WHERE s2.device_id = d.id AND COALESCE(s2.status,'') != 'returned')`;
    if (q.sold_from) { sql += ` AND date(${soldDateExpr}) >= date(@sold_from)`; args.sold_from = String(q.sold_from); }
    if (q.sold_to) { sql += ` AND date(${soldDateExpr}) <= date(@sold_to)`; args.sold_to = String(q.sold_to); }
    if (q.purchased_from) { sql += ' AND date(COALESCE(d.purchase_date, d.created_at)) >= date(@pf)'; args.pf = String(q.purchased_from); }
    if (q.purchased_to) { sql += ' AND date(COALESCE(d.purchase_date, d.created_at)) <= date(@pt)'; args.pt = String(q.purchased_to); }
    if (q.warehouse_id !== undefined && q.warehouse_id !== null && q.warehouse_id !== '') {
      const warehouseId = parseInt(q.warehouse_id, 10);
      if (!Number.isNaN(warehouseId)) {
        sql += ' AND d.warehouse_id = @warehouse_id';
        args.warehouse_id = warehouseId;
      } else if (q.warehouse_id === 'null' || q.warehouse_id === 'NULL') {
        sql += ` AND (d.warehouse_id IS NULL OR d.warehouse_id IN (
          SELECT id FROM warehouses
          WHERE type = 'devices' AND COALESCE(is_storage_only, 0) = 0
            AND COALESCE(is_active, 1) = 1 AND ${scope('', url)}
        ))`;
      }
    }
    if (q.page) {
      const page = Math.max(1, parseInt(q.page, 10) || 1);
      const pageSize = Math.min(200, Math.max(10, parseInt(q.pageSize || 50, 10) || 50));
      const offset = (page - 1) * pageSize;
      const mainFrom = sql.lastIndexOf('FROM devices d');
      const countSql = `SELECT COUNT(*) as total ${sql.slice(mainFrom)}`;
      const total = (conn.prepare(countSql).get(args) || {}).total || 0;
      sql += ' ORDER BY d.id DESC LIMIT @limit OFFSET @offset';
      args.limit = pageSize;
      args.offset = offset;
      const data = conn.prepare(sql).all(args);
      return {
        data,
        pagination: {
          page, pageSize, total,
          totalPages: Math.ceil(total / pageSize),
          hasNext: page * pageSize < total,
          hasPrev: page > 1,
        },
      };
    }
    const invSorted = (q.sold_from || q.sold_to) ? `${soldDateExpr} DESC, d.id DESC` : 'd.id DESC';
    const invLimit = Math.min(100000, Math.max(1, parseInt(q.limit, 10) || 500));
    sql += ` ORDER BY ${invSorted} LIMIT ${invLimit}`;
    return conn.prepare(sql).all(args);
  }

  /** Back-compat name: report shapes only were served here before batch10. */
  function inventoryReport(url) {
    const q = url.searchParams;
    if (q.get('report_summary') !== 'true' && !(q.get('page') !== null && q.get('page') !== '')) return null;
    return inventoryList(url);
  }

  /**
   * GET /repair-parts — db.js:39434 (4.3.1, M205 archiving).
   * Modes: capital_summary / low_stock / stats / count_only / for_repair /
   * list (all, search, warehouse_id, archived=1, with_archived=1,
   * all_branches=1, branch_scope, limit<=500).
   * Security (PARTIAL): capital_summary and all_branches=1 in the original
   * ignore branch scope even on a non-HQ device (cross-branch leak); here
   * HQ keeps the original all-branches behaviour, non-HQ is forced to its
   * own branch. Supplier/warehouse names of another branch are likewise
   * hidden on non-HQ. Archived parts are excluded from list/search/low_stock
   * /capital; stats/count_only keep the original quirk of counting them.
   */
  function repairParts(url) {
    const me = currentBranch();
    const hq = isHq();
    const warehouseIdStr = url.searchParams.get('warehouse_id');
    const warehouseId = warehouseIdStr ? parseInt(warehouseIdStr, 10) : null;
    const all = url.searchParams.get('all') === 'true';
    const countOnly = url.searchParams.get('count_only') === 'true';
    const searchParam = url.searchParams.get('search') || '';
    const limitParam = url.searchParams.get('limit') ? parseInt(url.searchParams.get('limit'), 10) : null;
    const PART_ACTIVE = (prefix = '') => `COALESCE(${prefix}is_active, 1) = 1`;

    if (url.searchParams.get('capital_summary') === 'true') {
      const row = conn.prepare(`
        SELECT COUNT(*) AS totalItems,
               COALESCE(SUM(qty), 0) AS totalQty,
               COALESCE(SUM(qty * unit_cost), 0) AS totalCost
        FROM repair_parts WHERE ${PART_ACTIVE()}${hq ? '' : ` AND branch_id = ${me}`}
      `).get() || {};
      return {
        totalItems: Number(row.totalItems) || 0,
        totalQty: Number(row.totalQty) || 0,
        totalCost: Number(row.totalCost) || 0,
      };
    }

    if (url.searchParams.get('low_stock') === 'true') {
      return conn.prepare(`
        SELECT repair_parts.id, repair_parts.name, repair_parts.category,
               repair_parts.sku, repair_parts.barcode, repair_parts.qty,
               repair_parts.min_qty, repair_parts.unit_cost
        FROM repair_parts
        WHERE ${scope('', url)} AND ${PART_ACTIVE()} AND min_qty > 0 AND qty <= min_qty
        ORDER BY qty ASC, id DESC
      `).all();
    }

    const warehouseCond = (col) => {
      // returns {sql, params} for stats/count warehouse selection
      if (all && url.searchParams.get('stats') === 'true') return { sql: '1=1', params: [] };
      if (warehouseId) {
        const wh = conn.prepare('SELECT id, type, is_storage_only FROM warehouses WHERE id = ?').get(warehouseId);
        const isMain = wh && (wh.type === 'repair_parts' || wh.type === 'spare_parts') && !wh.is_storage_only;
        return isMain
          ? { sql: `(${col} = ? OR ${col} IS NULL)`, params: [warehouseId] }
          : { sql: `${col} = ?`, params: [warehouseId] };
      }
      return { sql: mainWarehouseCond(col, url, 'repair_parts'), params: [] };
    };

    if (url.searchParams.get('stats') === 'true') {
      const wc = warehouseCond('warehouse_id');
      const countResult = conn.prepare(
        `SELECT COUNT(*) as itemCount FROM repair_parts WHERE ${scope('', url)} AND ${wc.sql} AND qty > 0`
      ).get(...wc.params);
      const sumResult = conn.prepare(
        `SELECT COALESCE(SUM(qty), 0) as totalQty, COALESCE(AVG(CASE WHEN qty > 0 THEN sell_price END), 0) as avgPrice FROM repair_parts WHERE ${scope('', url)} AND ${wc.sql}`
      ).get(...wc.params);
      return { itemCount: countResult.itemCount, totalQty: sumResult.totalQty, avgPrice: sumResult.avgPrice };
    }

    if (countOnly) {
      const wc = warehouseCond('warehouse_id');
      const result = conn.prepare(
        `SELECT COUNT(*) as count FROM repair_parts WHERE ${scope('', url)} AND qty > 0 AND ${wc.sql}`
      ).get(...wc.params);
      return { count: result.count };
    }

    const joinGuard = hq ? '' : ' AND w.branch_id = repair_parts.branch_id';
    const supGuard = hq ? '' : ' AND sup.branch_id = repair_parts.branch_id';
    let query = `
      SELECT repair_parts.id, repair_parts.name, repair_parts.category, repair_parts.sku, repair_parts.color, repair_parts.brand, repair_parts.unit_cost, repair_parts.sell_price, repair_parts.wholesale_price, repair_parts.qty, repair_parts.min_qty, repair_parts.notes, repair_parts.warehouse_id, repair_parts.barcode, repair_parts.created_at,
      repair_parts.location,
      COALESCE(repair_parts.is_active, 1) as is_active,
      COALESCE((SELECT SUM(rtp.qty) FROM repair_ticket_parts rtp WHERE rtp.part_id = repair_parts.id AND rtp.status = 'reserved'), 0) as reserved_qty,
      COALESCE((SELECT SUM(rps.quantity) FROM repair_parts_pos_sales rps WHERE rps.part_id = repair_parts.id), 0) as sales_count,
      (SELECT MAX(m.created_at) FROM repair_parts_movements m WHERE m.part_id = repair_parts.id) as last_movement_at,
      w.name as warehouse_name,
      repair_parts.supplier_id,
      sup.name as supplier_name,
      repair_parts.branch_id
      FROM repair_parts
      LEFT JOIN warehouses w ON repair_parts.warehouse_id = w.id${joinGuard}
      LEFT JOIN suppliers sup ON sup.id = repair_parts.supplier_id${supGuard}
    `;
    const params = [];
    const conditions = [];

    if (url.searchParams.get('for_repair') === '1') {
      const mainWh = conn.prepare(`
        SELECT name FROM warehouses
        WHERE branch_id = ${me} AND type = 'repair_parts' AND COALESCE(is_storage_only, 0) = 0 AND COALESCE(is_active, 1) = 1
        ORDER BY id ASC LIMIT 1
      `).get();
      const repairQuery = query.replace('w.name as warehouse_name,',
        `COALESCE(w.name, ?) as warehouse_name,
      COALESCE(w.is_storage_only, 0) as warehouse_is_storage,`);
      const rConds = [`repair_parts.branch_id = ${me}`, PART_ACTIVE('repair_parts.'), '(w.id IS NULL OR COALESCE(w.is_active, 1) = 1)'];
      const rParams = [mainWh ? mainWh.name : 'المخزن الرئيسي'];
      if (searchParam) {
        rConds.push('(repair_parts.name LIKE ? OR repair_parts.category LIKE ? OR repair_parts.sku LIKE ? OR repair_parts.barcode LIKE ?)');
        const like = `%${searchParam}%`;
        rParams.push(like, like, like, like);
      }
      let sql = `${repairQuery} WHERE ${rConds.join(' AND ')}
        ORDER BY repair_parts.name ASC, COALESCE(w.is_storage_only, 0) ASC, warehouse_name ASC, repair_parts.id ASC`;
      if (limitParam && limitParam > 0) sql += ` LIMIT ${Math.min(limitParam, 500)}`;
      return conn.prepare(sql).all(...rParams);
    }

    if (!(hq && String(url.searchParams.get('all_branches') || '') === '1')) {
      conditions.push(scope('repair_parts', url));
    }
    if (url.searchParams.get('with_archived') !== '1') {
      conditions.push(url.searchParams.get('archived') === '1'
        ? 'COALESCE(repair_parts.is_active, 1) = 0'
        : PART_ACTIVE('repair_parts.'));
    }
    if (searchParam) {
      conditions.push('(repair_parts.name LIKE ? OR repair_parts.category LIKE ? OR repair_parts.sku LIKE ? OR repair_parts.barcode LIKE ? OR repair_parts.notes LIKE ? OR repair_parts.color LIKE ? OR repair_parts.brand LIKE ? OR repair_parts.location LIKE ?)');
      const like = `%${searchParam}%`;
      params.push(like, like, like, like, like, like, like, like);
    }

    if (all || searchParam) {
      query += conditions.length
        ? ` WHERE ${conditions.join(' AND ')} ORDER BY repair_parts.name ASC`
        : ' ORDER BY repair_parts.name ASC';
    } else if (warehouseId) {
      const wh = conn.prepare('SELECT id, type, is_storage_only, storage_type FROM warehouses WHERE id = ?').get(warehouseId);
      const isMain = wh && (wh.type === 'repair_parts' || wh.type === 'spare_parts') && !wh.is_storage_only;
      if (isMain) {
        conditions.push('(repair_parts.warehouse_id = ? OR repair_parts.warehouse_id IS NULL)');
        params.push(warehouseId);
      } else {
        conditions.push('repair_parts.warehouse_id = ?');
        params.push(warehouseId);
      }
      query += ` WHERE ${conditions.join(' AND ')} ORDER BY repair_parts.name ASC`;
    } else {
      conditions.push(mainWarehouseCond('repair_parts.warehouse_id', url, 'repair_parts'));
      query += ` WHERE ${conditions.join(' AND ')} ORDER BY repair_parts.name ASC`;
    }

    if (limitParam && limitParam > 0) query += ` LIMIT ${Math.min(limitParam, 500)}`;
    return conn.prepare(query).all(...params);
  }

  const SALES_FROM = `FROM sales s
      LEFT JOIN clients c ON c.id = s.client_id
      LEFT JOIN devices d ON d.id = s.device_id
      LEFT JOIN users us ON us.username = s.username`;

  /**
   * GET /sales — db.js:5943 (4.3.1), نقل حرفي (بلا فحص فعل عندهم:
   * أي فعل يردّ القائمة — التوجيه method:'*' في elos-db).
   * الترتيب created_at DESC,id DESC · branch_scope=all/رقم لإدارة
   * الرئيسي · returned_from/to · user_id · stats/facets على نفس
   * الفلاتر · paginate أرضية 10 وشكل paginatedJson.
   * المربوط بفرع يُقصر على فرعه (PARTIAL-security معلَن).
   */
  function sales(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    let sql = `SELECT s.id,s.sell_price,s.paid_now,s.customer_name,s.customer_phone,s.created_at,s.status,
                      s.refund_amount,s.return_reason,s.returned_at,s.device_id,s.discount,s.extra_fees,
                      s.client_id,c.name as client_name,s.invoice_number,
                      s.return_invoice_number,
                      elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition) AS sku_key,
                      s.cost_at_sale, s.branch_id,
                      s.vat_amount, s.vat_rate,
                      d.type,d.model,d.storage,d.color,d.imei1,d.imei2,
                      d.ram,
                      d.purchase_cost,d.expected_price,d.warehouse_id,
                      d.condition,d.battery_health,d.battery_cycles,
                      d.status as device_status,
                      d.type as device_type,d.model as device_model,d.storage as device_storage,d.color as device_color,
                      COALESCE(s.payment_method, 'cash') as payment_method,
                      s.payment_methods,
                      s.user_id, s.username,
                      COALESCE(s.seller_employee_name, us.display_name, s.username) AS seller_name,
                      (SELECT n.note FROM invoice_notes n WHERE n.invoice_number = s.invoice_number) AS invoice_note,
                      (SELECT b.name FROM branches b WHERE b.id = s.branch_id) AS branch_name
               ` + SALES_FROM + ' WHERE 1=1';
    const args = {};
    sql += ` AND ${scope('s', url)}`;
    if (q.include_returned !== 'true') {
      sql += " AND (s.status IS NULL OR s.status != 'returned')";
    }
    const salesDateCol = q.status === 'returned' ? 'COALESCE(s.returned_at, s.created_at)' : 's.created_at';
    if (q.from) { sql += ` AND ${dateRangeSargable(salesDateCol, '@from', null)}`; args.from = q.from; }
    if (q.to) { sql += ` AND ${dateRangeSargable(salesDateCol, null, '@to')}`; args.to = q.to; }
    if (q.returned_from) { sql += ` AND ${dateRangeSargable('s.returned_at', '@returned_from', null)}`; args.returned_from = q.returned_from; }
    if (q.returned_to) { sql += ` AND ${dateRangeSargable('s.returned_at', null, '@returned_to')}`; args.returned_to = q.returned_to; }
    if (q.user_id) {
      sql += ' AND s.user_id = @user_id';
      args.user_id = Number(q.user_id);
    }
    if (q.search) {
      const searchTerm = q.search.trim();
      if (/^\d+$/.test(searchTerm)) {
        sql += ' AND (s.id = @exactId OR d.imei1 = @search OR d.imei2 = @search)';
        args.exactId = parseInt(searchTerm, 10);
        args.search = searchTerm;
      } else {
        sql += ` AND (
          s.customer_name LIKE @search OR
          s.customer_phone LIKE @search OR
          c.name LIKE @search OR
          c.phone LIKE @search OR
          d.model LIKE @search OR
          d.imei1 LIKE @search OR
          d.imei2 LIKE @search
        )`;
        args.search = `%${searchTerm}%`;
      }
    }
    if (q.client_id) {
      sql += ' AND s.client_id = @client_id';
      args.client_id = Number(q.client_id);
    }
    if (q.device_type) { sql += ' AND d.type = @device_type'; args.device_type = q.device_type; }
    if (q.status === 'returned') { sql += " AND s.status = 'returned'"; }
    else if (q.status === 'completed') { sql += " AND COALESCE(s.status, '') != 'returned'"; }
    if (q.warehouse_id) { sql += ' AND (d.warehouse_id IS NULL OR d.warehouse_id = @warehouse_id)'; args.warehouse_id = Number(q.warehouse_id); }

    if (q.facets === 'true') {
      const facetWhere = sql.slice(sql.indexOf(SALES_FROM) + SALES_FROM.length)
        .replace(' AND d.type = @device_type', '');
      const fargs = Object.assign({}, args);
      delete fargs.device_type;
      const types = conn.prepare(
        `SELECT DISTINCT COALESCE(NULLIF(TRIM(d.type), ''), '') AS type ${SALES_FROM}${facetWhere} ORDER BY type`
      ).all(fargs).map((r) => r.type).filter(Boolean);
      return { types };
    }

    if (q.stats === 'true') {
      const statsBase = sql.replace(" AND (s.status IS NULL OR s.status != 'returned')", '');
      const statsWhere = statsBase.slice(statsBase.indexOf(SALES_FROM) + SALES_FROM.length);
      const statsSql = `SELECT ${statsSelect('devices')} ${SALES_FROM} ${statsWhere}`;
      const out = finalizeStats(conn.prepare(statsSql).get(args));
      const grouped = (expr, label) => conn.prepare(
        `SELECT ${expr} AS ${label}, ${statsSelect('devices')} ${SALES_FROM} ${statsWhere} GROUP BY ${expr}`
      ).all(args).map((r) => Object.assign({ [label]: r[label] }, finalizeStats(r)));
      out.by_day = grouped('date(s.created_at)', 'day').sort((a, b) => b.revenue - a.revenue);
      out.by_type = grouped("COALESCE(NULLIF(TRIM(d.type), ''), 'غير محدد')", 'type').sort((a, b) => b.revenue - a.revenue);
      return out;
    }

    if (q.page) {
      const { page, pageSize, offset } = paginateRef(q.page, q.pageSize || 50);
      const total = (conn.prepare(`SELECT COUNT(*) as total FROM (${sql})`).get(args) || {}).total || 0;
      sql += ' ORDER BY s.created_at DESC, s.id DESC LIMIT @limit OFFSET @offset';
      args.limit = pageSize;
      args.offset = offset;
      const data = conn.prepare(sql).all(args);
      return paginatedRef(data, total, page, pageSize);
    }

    sql += ' ORDER BY s.created_at DESC, s.id DESC LIMIT 500';
    return conn.prepare(sql).all(args);
  }

  /**
   * GET /accessory-movements — db.js:29845. كل الفلاتر والتلخيص والترقيم
   * كما في الأصل: النوع (sale يستبعد المرتجع إلا بـinclude_returned)،
   * التاريخ، تاريخ الإرجاع، الحالة، العميل، المستخدم، الفئة، المخزن،
   * البحث، facets، stats (على حركات البيع دائمًا)، page/limit.
   * أمنيًا (PARTIAL، غير الرئيسي): وصلات الصنف/العميل/المورد مقيّدة
   * بفرع الحركة فلا تظهر أسماء فرع آخر على حركة فرعنا.
   */
  function accessoryMovements(url) {
    const q = url.searchParams;
    const hq = isHq();
    const guard = (alias) => (hq ? '' : ` AND ${alias}.branch_id = am.branch_id`);
    try {
      const from = q.get('from');
      const to = q.get('to');
      const type = q.get('type');
      const clientId = q.get('client_id');
      const filterUserId = q.get('user_id');

      let sql = `
        SELECT am.*,
               COALESCE(am.seller_employee_name, ua.display_name, am.username) AS seller_name,
               (SELECT n.note FROM invoice_notes n
                 WHERE am.type = 'sale' AND n.invoice_number = am.invoice_number) AS invoice_note,
               a.name AS accessory_name, a.category, a.barcode, a.purchase_price,
               COALESCE(am.client_name, c.name) AS client_name,
               COALESCE(am.client_phone, c.phone) AS client_phone,
               s.name AS supplier_name
        FROM accessory_movements am
        LEFT JOIN users ua ON ua.username = am.username
        LEFT JOIN accessories a ON am.accessory_id = a.id${guard('a')}
        LEFT JOIN clients c ON am.client_id = c.id${guard('c')}
        LEFT JOIN suppliers s ON am.supplier_id = s.id${guard('s')}
        WHERE ${scope('am', url)} AND 1=1`;
      const params = [];

      if (clientId) { sql += ' AND am.client_id = ?'; params.push(Number(clientId)); }
      if (filterUserId) { sql += ' AND am.user_id = ?'; params.push(Number(filterUserId)); }
      if (from) { sql += ' AND date(am.created_at) >= ?'; params.push(from); }
      if (to) { sql += ' AND date(am.created_at) <= ?'; params.push(to); }
      const returnedFrom = q.get('returned_from');
      const returnedTo = q.get('returned_to');
      if (returnedFrom) { sql += ' AND date(am.returned_at) >= ?'; params.push(returnedFrom); }
      if (returnedTo) { sql += ' AND date(am.returned_at) <= ?'; params.push(returnedTo); }
      const statusFilter = q.get('status');
      if (statusFilter) { sql += " AND COALESCE(am.status, '') = ?"; params.push(statusFilter); }
      const category = q.get('category');
      if (category) { sql += " AND COALESCE(a.category,'') = ?"; params.push(category); }
      const whId = q.get('warehouse_id');
      if (whId) { sql += ' AND (a.warehouse_id IS NULL OR a.warehouse_id = ?)'; params.push(Number(whId)); }
      const term = (q.get('search') || '').trim();
      if (term) {
        sql += ` AND (COALESCE(a.name,'') LIKE ? OR COALESCE(a.category,'') LIKE ?
                      OR COALESCE(am.client_name, c.name, '') LIKE ? OR COALESCE(s.name,'') LIKE ?
                      OR COALESCE(am.notes,'') LIKE ? OR COALESCE(am.invoice_number,'') LIKE ?
                      OR COALESCE(a.barcode,'') LIKE ?)`;
        for (let i = 0; i < 7; i += 1) params.push('%' + term + '%');
      }
      const includeReturned = q.get('include_returned');
      if (type && type !== 'all') {
        if (type === 'sale') {
          sql += " AND am.type = 'sale'";
          if (includeReturned !== 'true') sql += " AND (am.status IS NULL OR am.status != 'returned')";
        } else if (type === 'purchase') {
          sql += " AND am.type = 'purchase'";
        } else if (type === 'return') {
          sql += " AND am.type = 'return'";
        } else if (type === 'sales_and_returns') {
          sql += " AND (am.type = 'sale' OR am.type = 'return')";
        } else if (type === 'adjustment') {
          sql += " AND (am.type = 'adjustment_increase' OR am.type = 'adjustment_decrease' OR am.type = 'adjustment')";
        }
      }

      // `replaceSelectList` — db.js:340: أول FROM على عمق صفر.
      const replaceSelectList = (text, newList) => {
        let depth = 0;
        for (let i = 0; i < text.length; i += 1) {
          const ch = text[i];
          if (ch === '(') { depth += 1; continue; }
          if (ch === ')') { depth -= 1; continue; }
          if (depth === 0 && (ch === 'F' || ch === 'f') && /^FROM\b/i.test(text.slice(i, i + 5))) {
            return `SELECT ${newList} ` + text.slice(i);
          }
        }
        return text;
      };

      if (q.get('facets') === 'true') {
        const fparams = params.slice();
        let facetSql = sql;
        if (category) {
          facetSql = facetSql.replace(" AND COALESCE(a.category,'') = ?", '');
          const idx = fparams.indexOf(category);
          if (idx >= 0) fparams.splice(idx, 1);
        }
        facetSql = replaceSelectList(facetSql, "DISTINCT COALESCE(NULLIF(TRIM(a.category), ''), '') AS category");
        const cats = conn.prepare(facetSql + ' ORDER BY 1').all(...fparams)
          .map((r) => r.category).filter(Boolean);
        return { categories: cats };
      }

      if (q.get('stats') === 'true') {
        let statsBase = sql.replace(" AND (am.status IS NULL OR am.status != 'returned')", '')
          .replace(" AND (am.type = 'sale' OR am.type = 'return')", " AND am.type = 'sale'")
          .replace(" AND am.type = 'return'", " AND am.type = 'sale'");
        if (!/am\.type = 'sale'/.test(statsBase)) statsBase += " AND am.type = 'sale'";
        const sel = (extra) => replaceSelectList(statsBase,
          (extra ? extra + ', ' : '') + statsSelect('accessories'));
        // `finalize` — db/stats.js:142: تقريب كل رقم، والربح من المقرَّب.
        const moneyDpVal = Number(readSetting('decimal_places') || 2);
        const r2 = (v) => {
          const f = 10 ** moneyDpVal;
          return Math.round(((Number(v) || 0) + Number.EPSILON) * f) / f;
        };
        const finalize = (row) => {
          const revenue = r2(row && row.revenue);
          const cost = r2(row && row.cost);
          const count = Number((row && row.count) || 0);
          return {
            count,
            qty: r2(row && row.qty),
            revenue,
            cost,
            profit: r2(revenue - cost),
            avg: count ? r2(revenue / count) : 0,
            returned_count: Number((row && row.returned_count) || 0),
            returned_value: r2(row && row.returned_value),
            return_fees: r2(row && row.return_fees),
          };
        };
        const out = finalize(conn.prepare(sel('')).get(...params));
        const catExpr = "COALESCE(NULLIF(TRIM(a.category), ''), 'بدون فئة')";
        out.by_category = conn.prepare(sel(`${catExpr} AS category`) + ` GROUP BY ${catExpr}`)
          .all(...params).map((r) => Object.assign({ category: r.category }, finalize(r)))
          .sort((a, b) => b.revenue - a.revenue);
        return out;
      }

      sql += ' ORDER BY am.created_at DESC, am.id DESC';

      const pageParam = q.get('page');
      if (pageParam) {
        const pageSize = Math.min(Math.max(parseInt(q.get('pageSize') || '50', 10) || 50, 1), 500);
        const page = Math.max(parseInt(pageParam, 10) || 1, 1);
        const total = conn.prepare(`SELECT COUNT(*) AS total FROM (${sql})`).get(...params)?.total || 0;
        const rows = conn.prepare(sql + ' LIMIT ? OFFSET ?').all(...params, pageSize, (page - 1) * pageSize);
        return {
          data: rows,
          pagination: {
            page, pageSize, total,
            totalPages: Math.ceil(total / pageSize),
            hasNext: page * pageSize < total,
            hasPrev: page > 1,
          },
        };
      }

      const limitParam = parseInt(q.get('limit') || '', 10);
      if (Number.isFinite(limitParam) && limitParam > 0) {
        const capped = Math.min(limitParam, 500);
        return conn.prepare(sql + ' LIMIT ?').all(...params, capped);
      }

      return conn.prepare(sql).all(...params);
    } catch (error) {
      return { __status: 400, error: 'فشل جلب حركات الإكسسوار: ' + error.message };
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // S4 — المخزون: المخازن، العلامات، والإحصاءات.
  // ══════════════════════════════════════════════════════════════════

  /**
   * GET /warehouses — db.js:25113 (4.3.1).
   * `{warehouses:[…]}`: `w.*` + branch_name + إحصائيات حسب نوع المخزن
   * (الأجهزة/الإكسسوار/القطع من جداولها، والمخصص من warehouse_items)
   * + شارتا نقص (out/low) بنفس تعريفات النواقص — القطع المؤرشفة
   * (M205) خارج الشارات، لكنها داخلة في إحصائيات القيمة لو qty>0
   * كما في الأصل (لا فلتر is_active هناك — سلوك مُبلَّغ لا مُصلَح).
   * 🔒 فرق أمني مقصود: إحصائيات المخازن التخزينية/الأصول عندهم بلا
   * شرط فرع، فصفّ فرع آخر داخل مخزننا كان يُحسب؛ هنا branch_id =
   * فرع المخزن نفسه دائمًا.
   */
  function warehouses(url) {
    const rows = conn.prepare(`
      SELECT w.*,
             (SELECT COUNT(*) FROM warehouse_items wi
               WHERE wi.warehouse_id = w.id AND wi.is_active = 1 AND wi.branch_id = w.branch_id) AS items_count,
             (SELECT COALESCE(SUM(wi.quantity * wi.sell_price), 0) FROM warehouse_items wi
               WHERE wi.warehouse_id = w.id AND wi.is_active = 1 AND wi.branch_id = w.branch_id) AS total_value,
             (SELECT COALESCE(SUM(wi.quantity), 0) FROM warehouse_items wi
               WHERE wi.warehouse_id = w.id AND wi.is_active = 1 AND wi.branch_id = w.branch_id) AS total_quantity,
             (SELECT b.name FROM branches b WHERE b.id = w.branch_id) AS branch_name
      FROM warehouses w
      WHERE w.is_active = 1 AND ${scope('w', url)}
      ORDER BY w.branch_id, w.created_at
    `).all();

    const deviceStats = (w, main) => conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(CASE WHEN quantity IS NOT NULL THEN quantity ELSE 1 END), 0) AS total_quantity,
             COALESCE(SUM((CASE WHEN quantity IS NOT NULL THEN quantity ELSE 1 END)
               * COALESCE(purchase_cost, 0)), 0) AS value
      FROM devices
      WHERE branch_id = ? AND status IN ('available', 'in_stock', 'متاح')
        AND ${main ? '(warehouse_id = ? OR warehouse_id IS NULL)' : 'warehouse_id = ?'}
    `).get(Number(w.branch_id) || 1, w.id);
    const accStats = (w, main, qtyPositive) => conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(quantity), 0) AS total_quantity,
             COALESCE(SUM(quantity * COALESCE(purchase_price, 0)), 0) AS value
      FROM accessories
      WHERE is_active = 1 ${qtyPositive ? 'AND quantity > 0' : ''}
        AND branch_id = ?
        AND ${main ? '(warehouse_id = ? OR warehouse_id IS NULL)' : 'warehouse_id = ?'}
    `).get(Number(w.branch_id) || 1, w.id);
    const partStats = (w, main) => conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(qty), 0) AS total_quantity,
             COALESCE(SUM(qty * COALESCE(unit_cost, 0)), 0) AS value
      FROM repair_parts
      WHERE qty > 0 AND branch_id = ?
        AND ${main ? '(warehouse_id = ? OR warehouse_id IS NULL)' : 'warehouse_id = ?'}
    `).get(Number(w.branch_id) || 1, w.id);
    const apply = (w, stats) => {
      w.items_count = stats.count || 0;
      w.total_quantity = stats.total_quantity || 0;
      w.total_value = stats.value || 0;
    };

    for (const w of rows) {
      if (w.type === 'devices') {
        apply(w, deviceStats(w, w.is_storage_only !== 1));
      } else if (w.type === 'accessories') {
        apply(w, accStats(w, w.is_storage_only !== 1, true));
      } else if (w.type === 'repair_parts') {
        // الأصل هنا لا يفرّق تخزيني/رئيسي: دائمًا (المخزن أو NULL)
        apply(w, partStats(w, true));
      } else if (w.is_storage_only === 1 && w.storage_type === 'devices') {
        apply(w, deviceStats(w, false));
      } else if (w.is_storage_only === 1 && w.storage_type === 'spare_parts') {
        apply(w, partStats(w, false));
      } else if (w.is_storage_only === 1 && (w.storage_type === 'accessories' || w.storage_type === 'mixed')) {
        apply(w, accStats(w, false, true));
      } else if (w.type === 'fixed_assets') {
        apply(w, accStats(w, false, false));
      }

      const isMain = ['devices', 'accessories', 'repair_parts'].includes(w.type) && w.is_storage_only !== 1;
      const whScope = isMain
        ? { sql: ' AND (warehouse_id = ? OR warehouse_id IS NULL)', params: [w.id] }
        : { sql: ' AND warehouse_id = ?', params: [w.id] };
      const kind = w.type === 'repair_parts' || w.storage_type === 'spare_parts' || w.storage_type === 'repair_parts'
        ? 'parts'
        : (w.type === 'devices' || w.storage_type === 'devices' ? 'devices' : 'accessories');
      if (kind === 'parts') {
        const c = conn.prepare(`
          SELECT COUNT(CASE WHEN ${PART_OUT()} THEN 1 END) AS out_count,
                 COUNT(CASE WHEN ${PART_LOW()} THEN 1 END) AS low_count
          FROM repair_parts
          WHERE ${scope('', url)} AND ${PART_ACTIVE()} ${whScope.sql}
        `).get(...whScope.params) || {};
        w.out_of_stock_count = c.out_count || 0;
        w.low_stock_count = c.low_count || 0;
      } else if (kind === 'accessories' && w.type !== 'fixed_assets') {
        const c = conn.prepare(`
          SELECT COUNT(CASE WHEN ${ACC_OUT()} THEN 1 END) AS out_count,
                 COUNT(CASE WHEN ${ACC_LOW()} THEN 1 END) AS low_count
          FROM accessories
          WHERE ${scope('', url)} AND ${ACC_SHORT_BASE()} ${whScope.sql}
        `).get(...whScope.params) || {};
        w.out_of_stock_count = c.out_count || 0;
        w.low_stock_count = c.low_count || 0;
      } else {
        w.out_of_stock_count = 0;
        w.low_stock_count = 0;
      }
    }
    return { warehouses: rows };
  }

  /** GET /device-brands — db.js:5592 (4.3.1: in_stock=1 + branch scope). */
  function deviceBrands(url) {
    const inStockOnly = url && url.searchParams.get('in_stock') === '1' ? "AND status = 'in_stock'" : '';
    const rows = conn.prepare(`
      SELECT TRIM(type) AS brand FROM devices
      WHERE ${scope('', url)} AND type IS NOT NULL AND TRIM(type) != '' ${inStockOnly}
      GROUP BY LOWER(TRIM(type))
      ORDER BY brand COLLATE NOCASE
    `).all();
    return rows.map((r) => r.brand);
  }

  /** GET /inventory-stats — db.js:5052 (4.3.1، أي طريقة): عدّ وتكلفة وقيمة
   *  متوقّعة، بفلاتر imei/condition/status/warehouse_id كما في الأصل
   *  (status يُضاف فوق in_stock، فـstatus=sold يردّ صفرًا — سلوكهم). */
  function inventoryStats(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    let where = `WHERE ${scope('', url)} AND status = 'in_stock'`;
    const args = [];
    if (q.imei) { where += ' AND (imei1 LIKE ? OR imei2 LIKE ? OR model LIKE ?)'; args.push(`%${q.imei}%`, `%${q.imei}%`, `%${q.imei}%`); }
    if (q.condition) { where += ' AND condition = ?'; args.push(q.condition); }
    if (q.status) { where += ' AND status = ?'; args.push(q.status); }
    if (q.warehouse_id !== undefined && q.warehouse_id !== null && q.warehouse_id !== '') {
      const warehouseId = parseInt(q.warehouse_id, 10);
      if (!Number.isNaN(warehouseId)) { where += ' AND warehouse_id = ?'; args.push(warehouseId); }
      else if (q.warehouse_id === 'null' || q.warehouse_id === 'NULL') {
        where += ` AND (warehouse_id IS NULL OR warehouse_id IN (
          SELECT id FROM warehouses
          WHERE type = 'devices' AND COALESCE(is_storage_only, 0) = 0
            AND COALESCE(is_active, 1) = 1 AND ${scope('', url)}))`;
      }
    }
    const stats = conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(purchase_cost), 0) AS totalCost,
             COALESCE(SUM(expected_price), 0) AS totalExpectedPrice
      FROM devices ${where}
    `).get(...args);

    if (q.report_summary !== 'true') return stats;

    const sold = conn.prepare(`
      SELECT COUNT(*) AS soldCount,
             COALESCE(SUM(sv.sell_price), 0) AS soldValue,
             COALESCE(SUM(sv.purchase_cost), 0) AS soldCost,
             COALESCE(MAX(sv.sale_date), '') AS lastDate
      FROM (SELECT d.id, d.purchase_cost,
                   (SELECT s.sell_price FROM sales s
                     WHERE s.device_id = d.id AND s.status = 'completed'
                     ORDER BY s.id DESC LIMIT 1) AS sell_price,
                   (SELECT s.created_at FROM sales s
                     WHERE s.device_id = d.id AND s.status = 'completed'
                     ORDER BY s.id DESC LIMIT 1) AS sale_date
            FROM devices d
            WHERE ${scope('d', url)} AND d.status = 'sold') sv`).get();

    const products = conn.prepare(`
      SELECT COALESCE(sv.model, 'غير محدد') AS name,
             COUNT(*) AS qty,
             COALESCE(SUM(sv.sell_price), 0) AS revenue
      FROM (SELECT d.id, d.model,
                   (SELECT s.sell_price FROM sales s
                     WHERE s.device_id = d.id AND s.status = 'completed'
                     ORDER BY s.id DESC LIMIT 1) AS sell_price
            FROM devices d
            WHERE ${scope('d', url)} AND d.status = 'sold') sv
      GROUP BY name ORDER BY MIN(sv.id)`).all()
      .map((r) => ({ name: r.name, type: 'جهاز', qty: r.qty, revenue: r.revenue }));

    const clients = sold.soldCount
      ? [{ name: 'نقدي', count: sold.soldCount, total: sold.soldValue, lastDate: sold.lastDate }]
      : [];

    return Object.assign({}, stats, {
      soldCount: sold.soldCount,
      soldValue: sold.soldValue,
      soldCost: sold.soldCost,
      products,
      clients,
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // S5 — الرئيسية: الخزنة، حركاتها، والسلاسل الزمنية.
  // ══════════════════════════════════════════════════════════════════

  /**
   * `safeFlowSelect` — db/stats.js:362. داخل/خارج/مصروف/عدد كتعبيرات على
   * أي WHERE. التحويل الداخلي (`sub_type='internal_transfer'`) مستبعد من
   * الطرفين: الفلوس ما خرجتش من الخزنة، اتنقلت جوّاها.
   *
   * `net` يُحسب هنا في SQL لا في JS — قاعدة المشروع: لا عملية على المال في
   * كودنا (t94). فالصفّ يخرج جاهزًا و`balance` يُقرأ كما هو.
   */
  function safeFlowSelect(a) {
    const notInternal = `COALESCE(${a}.sub_type, '') <> 'internal_transfer'`;
    const inSum = `COALESCE(SUM(CASE WHEN ${a}.type IN ${SAFE_IN} AND ${notInternal} THEN ${a}.amount ELSE 0 END), 0)`;
    const outSum = `COALESCE(SUM(CASE WHEN ${a}.type IN ${SAFE_OUT} AND ${notInternal} THEN ${a}.amount ELSE 0 END), 0)`;
    return `
      ${inSum} AS flow_in,
      ${outSum} AS flow_out,
      ${inSum} - ${outSum} AS net,
      COALESCE(SUM(CASE WHEN ${safeExpenseWhere(a)} THEN ${a}.amount ELSE 0 END), 0) AS expenses,
      COUNT(*) AS tx_count`;
  }

  /**
   * `safeWalletBalances` — db/stats.js:404، والأساس الذي يُبنى عليه تفكيك
   * `by_wallet` أيضًا (استعلام واحد، لا نسخة ثانية بمعنى ثالث).
   *
   * شرط الانتماء كما هو: `wallet_id` المطابق، أو (فاضي **و**النوع مطابق
   * **و**دي الافتراضية للنوع) — الشرط الثالث يمنع العدّ المزدوج للصفوف القديمة.
   * والتحويل القديم (`type='transfer'`) يُحسب هنا: على مستوى المحفظة الواحدة
   * الفلوس فعلًا اتنقلت.
   */
  function walletBalanceSql(url) {
    const dp = Number(readSetting('decimal_places') || 2);
    const mine = '(st.wallet_id = w.id OR (st.wallet_id IS NULL AND st.wallet_type = w.type AND w.is_default = 1))';
    const alive = `st.deleted_at IS NULL AND ${scope('st', url)}`;
    return {
      dp,
      sql: `
      SELECT w.id, w.name, w.type, w.is_default, w.is_active,
        ROUND(
          COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type IN ${SAFE_IN} AND ${mine}), 0)
        - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type IN ${SAFE_OUT} AND ${mine}), 0)
        + COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type = 'transfer'
                      AND (st.target_wallet_id = w.id
                           OR (st.target_wallet_id IS NULL AND st.target_wallet = w.type AND w.is_default = 1))), 0)
        - COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE ${alive} AND st.type = 'transfer' AND ${mine}), 0)
        , ${dp}) AS balance
      FROM payment_wallets w
      WHERE w.is_active = 1 AND ${scope('w', url)}`,
    };
  }

  function safeWalletBalances(url) {
    const { sql } = walletBalanceSql(url);
    return conn.prepare(`${sql} ORDER BY w.type, w.is_default DESC, w.name`).all().map((w) => ({
      id: w.id, name: w.name, type: w.type,
      balance: w.balance,
      is_default: Boolean(w.is_default), is_active: Boolean(w.is_active),
    }));
  }

  /**
   * رصيد الخزنة — `main-safe-balance` (db.js:32274).
   *
   * الشكل بلا `days`: `{balance}`. مع `days=2`: يزيد `today` و`yesterday`
   * (`{in, out, net, expenses}`) — وهي التي تقرأها كارت «صافي حركة الخزينة
   * الرئيسية اليوم» في الرئيسية (`pages/home.html:2592-2599`). بلا هذا
   * الفرع كان الكارت يبقى `--` أبدًا مهما صحّ الرصيد.
   *
   * مع `breakdown=1` يزيد `by_wallet` (مجموع أرصدة المحافظ بالنوع، في SQL
   * على نفس استعلام المحافظ) و`today_by_category` و`drawer_today` و
   * `drawer_today_rows` — مودال «الرقم ده جه منين».
   */
  function safeBalance(url) {
    const row = conn.prepare(`
      SELECT ${safeFlowSelect('st')}
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${scope('st', url)}
    `).get() || {};

    const days = parseInt(url.searchParams.get('days') || '0', 10);
    if (!(days > 0)) return { balance: row.net };

    const dayFlow = conn.prepare(`
      SELECT ${safeFlowSelect('st')}
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${scope('st', url)}
        AND date(st.created_at) = date('now','localtime', ?)
    `);
    const pack = (r) => ({ in: r.flow_in, out: r.flow_out, net: r.net, expenses: r.expenses });

    const result = { balance: row.net, today: pack(dayFlow.get('-0 days')) };
    if (days >= 2) result.yesterday = pack(dayFlow.get('-1 days'));

    if (url.searchParams.get('breakdown') === '1') {
      const { sql, dp } = walletBalanceSql(url);
      result.by_wallet = conn.prepare(`
        SELECT COALESCE(type, 'cash') AS wallet, ROUND(SUM(balance), ${dp}) AS balance
        FROM (${sql})
        GROUP BY COALESCE(type, 'cash')
        HAVING ABS(SUM(balance)) > 0.001
        ORDER BY wallet ASC
      `).all();

      result.today_by_category = conn.prepare(`
        SELECT type,
          COALESCE(NULLIF(TRIM(category), ''), '—') AS category,
          COUNT(*) AS count,
          COALESCE(SUM(amount), 0) AS total
        FROM safe_transactions
        WHERE deleted_at IS NULL AND ${scope('', url)}
          AND date(created_at) = date('now','localtime')
        GROUP BY type, category
        ORDER BY total DESC
      `).all().map((r) => ({
        ...r,
        direction: ['deposit', 'sale'].includes(r.type) ? 'in' : 'out',
      }));

      // حركة درج الكاش اليوم — فلوس اليوم تقعد في الدرج لحد التقفيل، فبلاها
      // يقول الكارت «صفر» في يوم دخلت فيه آلاف.
      result.drawer_today = conn.prepare(`
        SELECT kind, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
        FROM cash_ledger
        WHERE ${scope('', url)} AND date(created_at) = date('now','localtime')
        GROUP BY kind
      `).all();
      result.drawer_today_rows = conn.prepare(`
        SELECT kind, amount, ref, note, created_at
        FROM cash_ledger
        WHERE ${scope('', url)} AND date(created_at) = date('now','localtime')
        ORDER BY id DESC LIMIT 60
      `).all();
    }

    return result;
  }

  /**
   * GET /safe-transactions — db.js:18335.
   * بلا `page`: مصفوفة صفوف. مع `page`: `{transactions, pagination}`.
   */
  function safeTransactions(url) {
    const q = url.searchParams;
    let where = `WHERE st.deleted_at IS NULL AND ${scope('st', url)}`;
    const args = {};

    if (q.get('from')) { where += ' AND date(st.created_at) >= date(@from)'; args.from = q.get('from'); }
    if (q.get('to')) { where += ' AND date(st.created_at) <= date(@to)'; args.to = q.get('to'); }
    if (q.get('type')) { where += ' AND st.type = @type'; args.type = q.get('type'); }
    if (q.get('reference_type')) { where += ' AND st.reference_type = @refType'; args.refType = q.get('reference_type'); }
    if (q.get('reference_id')) { where += ' AND st.reference_id = @refId'; args.refId = q.get('reference_id'); }
    if (q.get('wallet_type')) { where += ' AND st.wallet_type = @walletType'; args.walletType = q.get('wallet_type'); }
    if (q.get('wallet_id')) { where += ' AND st.wallet_id = @walletId'; args.walletId = Number(q.get('wallet_id')); }
    if (q.get('search')) {
      where += ' AND (CAST(st.amount AS TEXT) LIKE @search OR st.description LIKE @search OR st.category LIKE @search)';
      args.search = '%' + q.get('search') + '%';
    }

    if (q.get('page')) {
      const rawPage = String(q.get('page') || '');
      const rawLimit = String(q.get('limit') || '');
      const page = /^\d+$/.test(rawPage) && Number(rawPage) > 0 ? Number(rawPage) : 1;
      const parsedLimit = /^\d+$/.test(rawLimit) && Number(rawLimit) > 0 ? Number(rawLimit) : 50;
      const limit = parsedLimit > 200 ? 200 : parsedLimit;
      const total = conn.prepare(`SELECT COUNT(*) AS c FROM safe_transactions st ${where}`).get(args).c;
      // عدد الصفحات بحساب صحيح بلا `Math`: العدّ ليس مالًا، لكن الملف كله
      // بلا `Math.` حتى لا يختلط عدّ الصفحات بحساب مبلغ.
      const pages = total === 0 ? 0 : (total - (total % limit)) / limit + (total % limit > 0 ? 1 : 0);
      const rows = conn.prepare(
        `SELECT st.* FROM safe_transactions st ${where} ORDER BY st.id DESC LIMIT @limit OFFSET @offset`
      ).all({ ...args, limit, offset: (page - 1) * limit });
      return {
        transactions: rows,
        pagination: {
          page,
          limit,
          total,
          total_pages: pages,
          has_next: page * limit < total,
          has_prev: page > 1,
        },
      };
    }

    return conn.prepare(
      `SELECT st.* FROM safe_transactions st ${where} ORDER BY st.id DESC LIMIT 1000`
    ).all(args);
  }

  /**
   * GET /dashboard-timeseries — db.js:17934 (4.3.1).
   * Batch18: نقل حرفي — أيام clamp بـparseInt (abc → NaN → يوم واحد)،
   * مبيعات/ربح من EXPR للأجهزة والإكسسوار والقطع، صيانة محصّلة بتكلفة
   * قطع تُحمَّل على أول يوم تحصيل داخل المدى، عمولات تحويلات (بلا استبعاد
   * الملغية — غرابة الأصل)، وتدفق خزينة من safe_transactions لا cash_ledger.
   * النطاق scope(url): مربوط بفرع = فرعه، إدارة HQ بـbranch_scope، جهاز
   * فرع = فرعه. كل كتلة try/catch كما الأصل.
   */
  function dashboardTimeseries(url) {
    const days = Math.min(Math.max(parseInt(url.searchParams.get('days') || '7', 10), 1), 90);
    const daysList = conn.prepare(`
      WITH RECURSIVE seq(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM seq WHERE n < ?)
      SELECT date('now','localtime', '-' || n || ' days') as d FROM seq ORDER BY d ASC
    `).all(days - 1).map((r) => r.d);
    const fromDate = daysList[0];
    const zero = () => daysList.map(() => 0);
    const series = { sales: zero(), profit: zero(), cash_in: zero(), cash_out: zero() };
    const idx = new Map(daysList.map((d, i) => [d, i]));
    const add = (key, rows, valField) => {
      for (const r of rows) {
        const i = idx.get(r.d);
        if (i !== undefined) series[key][i] += Number(r[valField]) || 0;
      }
    };
    const saleSeries = (kind, fromSql, whereSql) => {
      try {
        const e = EXPR[kind];
        const rows = conn.prepare(`
          SELECT date(${whereSql.alias}.created_at) as d,
            COALESCE(SUM((${e.net}) * (${e.revenue}) + (${e.fee})), 0) as revenue,
            COALESCE(SUM((${e.net}) * ((${e.revenue}) - (${e.cost})) + (${e.fee})), 0) as profit
          ${fromSql}
          WHERE ${whereSql.cond} AND date(${whereSql.alias}.created_at) >= date(?)
          GROUP BY date(${whereSql.alias}.created_at)
        `).all(fromDate);
        add('sales', rows, 'revenue'); add('profit', rows, 'profit');
      } catch (_e) {}
    };
    saleSeries('devices', 'FROM sales s LEFT JOIN devices d ON d.id = s.device_id',
      { alias: 's', cond: scope('s', url) });
    saleSeries('accessories', 'FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id',
      { alias: 'am', cond: `${scope('am', url)} AND am.type = 'sale'` });
    saleSeries('repair_parts_pos', 'FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id',
      { alias: 'rps', cond: scope('rps', url) });
    try {
      const revRows = conn.prepare(`
        SELECT date(created_at) as d,
          COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) as revenue
        FROM repair_payments
        WHERE ${scope('', url)} AND date(created_at) >= date(?)
        GROUP BY date(created_at)
      `).all(fromDate);
      const costRows = conn.prepare(`
        SELECT first_day as d, COALESCE(SUM(parts_cost), 0) as cost FROM (
          SELECT tp.ticket_id, tp.first_day,
            (SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) FROM repair_ticket_parts rtp
              WHERE rtp.ticket_id = tp.ticket_id AND rtp.status IN ('consumed','deducted','damaged')) as parts_cost
          FROM (
            SELECT ticket_id, MIN(date(created_at)) as first_day
            FROM repair_payments WHERE ${scope('', url)} AND date(created_at) >= date(?)
            GROUP BY ticket_id
          ) tp
        )
        GROUP BY first_day
      `).all(fromDate);
      const costByDay = new Map(costRows.map((r) => [r.d, Number(r.cost) || 0]));
      const repairRows = revRows.map((r) => ({
        d: r.d,
        revenue: Number(r.revenue) || 0,
        profit: (Number(r.revenue) || 0) - (costByDay.get(r.d) || 0),
      }));
      add('sales', repairRows, 'revenue'); add('profit', repairRows, 'profit');
    } catch (_e) {}
    try {
      const rows = conn.prepare(`
        SELECT date(created_at) as d, COALESCE(SUM(commission), 0) as profit
        FROM money_transfers WHERE ${scope('', url)} AND date(created_at) >= date(?)
        GROUP BY date(created_at)
      `).all(fromDate);
      add('profit', rows, 'profit');
    } catch (_e) {}
    try {
      const rows = conn.prepare(`
        SELECT date(st.created_at) as d, ${safeFlowSelect('st')}
        FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${scope('st', url)} AND date(st.created_at) >= date(?)
        GROUP BY date(st.created_at)
      `).all(fromDate);
      add('cash_in', rows, 'flow_in'); add('cash_out', rows, 'flow_out');
    } catch (_e) {}
    return { days: daysList, ...series };
  }

  /**
   * GET /dashboard-kpis — db.js:17749 (4.3.1). Batch18 نقل حرفي:
   * كل قسم بـstatsSelect/finalize (مرتجع جزئي/كامل، رسوم مرتجع، ضريبة،
   * تكلفة لقطة×كمية)، مشتريات بصافي التوريدة المرتجعة، صيانة محصّلة
   * وآجل وربح قطع مستهلكة، بيان أرباح واحد للصافي، مقارنة فترة سابقة
   * بنفس عدد الأيام. النطاق scope(url) في كل استعلام (كان فرع الجهاز
   * دائمًا وقطع الغيار بلا نطاق أصلًا — تسريب). Audit-A: تاريخ غير
   * صالح يسقط لليوم بدل 500 Invalid time value.
   */
  function dashboardKpis(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    const dp = moneyDp(conn);
    const r2 = (v) => roundMoney(Number(v) || 0, dp);
    const finalize = (row) => {
      const revenue = r2(row && row.revenue);
      const cost = r2(row && row.cost);
      return { count: Number((row && row.count) || 0), revenue, cost, profit: r2(revenue - cost) };
    };
    const todayLocal = conn.prepare(`SELECT date('now','localtime') d`).get().d;
    // UTC لا المحلي: منتصف الليل المحلي شرق UTC يرجع لليوم السابق في
    // toISOString فكان كل تاريخ صالح يُرفض في مصر ويسقط لليوم.
    const validDate = (v) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) return false;
      const [y, m, d] = String(v).split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
    };
    const from = validDate(q.from) ? q.from : todayLocal;
    const to = validDate(q.to) ? q.to : from;
    const saleAgg = (kind, fromSql, cond) => finalize(conn.prepare(`
      SELECT ${statsSelect(kind)} ${fromSql}
      WHERE ${cond} AND date(${kind === 'devices' ? 's' : kind === 'accessories' ? 'am' : kind === 'purchases' ? 'p' : 'rps'}.created_at) >= date(?)
        AND date(${kind === 'devices' ? 's' : kind === 'accessories' ? 'am' : kind === 'purchases' ? 'p' : 'rps'}.created_at) <= date(?)
    `).get(from, to));
    const sales = saleAgg('devices', 'FROM sales s LEFT JOIN devices d ON d.id = s.device_id', scope('s', url));
    const accSales = saleAgg('accessories',
      'FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id',
      `${scope('am', url)} AND am.type = 'sale'`);
    const partSales = saleAgg('repair_parts_pos',
      'FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id', scope('rps', url));
    const repairs = conn.prepare(`
      SELECT COUNT(*) as total,
        SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) as delivered,
        SUM(CASE WHEN status NOT IN ('delivered','cancelled') THEN 1 ELSE 0 END) as active
      FROM repair_tickets WHERE ${scope('', url)} AND date(created_at) >= date(?) AND date(created_at) <= date(?)
    `).get(from, to);
    const repairsRevenue = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0) as revenue
      FROM repair_payments
      WHERE ${scope('', url)} AND date(created_at) >= date(?) AND date(created_at) <= date(?)
    `).get(from, to);
    repairs.revenue = repairsRevenue.revenue || 0;
    const repairsDeferred = conn.prepare(`
      SELECT COALESCE(SUM(
        CASE
          WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
            THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
          WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
            THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
          ELSE COALESCE(rt.total_cost, rt.package_price, 0)
        END -
        COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END) FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0)
      ), 0) as deferred
      FROM repair_tickets rt
      WHERE ${scope('rt', url)} AND rt.status = 'delivered'
        AND date(COALESCE(rt.delivered_at, rt.updated_at, rt.created_at)) >= date(?)
        AND date(COALESCE(rt.delivered_at, rt.updated_at, rt.created_at)) <= date(?)
    `).get(from, to);
    repairs.deferred = Math.max(0, repairsDeferred.deferred || 0);
    const purchasesRow = saleAgg('purchases',
      'FROM purchases p LEFT JOIN devices d ON d.id = p.device_id LEFT JOIN purchase_returns pr ON pr.purchase_id = p.id',
      scope('p', url));
    const purchases = { count: purchasesRow.count, total: purchasesRow.revenue };
    const cashIn = conn.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
      WHERE ${scope('', url)} AND kind = 'in' AND date(created_at) >= date(?) AND date(created_at) <= date(?)
    `).get(from, to);
    const cashOut = conn.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
      WHERE ${scope('', url)} AND kind = 'out' AND date(created_at) >= date(?) AND date(created_at) <= date(?)
    `).get(from, to);
    const newClients = conn.prepare(`
      SELECT COUNT(*) as count FROM clients
      WHERE ${scope('', url)} AND date(created_at) >= date(?) AND date(created_at) <= date(?)
    `).get(from, to);
    const daysDiff = Math.max(1, Math.ceil((new Date(to) - new Date(from)) / 86400000) + 1);
    const prevFrom = new Date(new Date(from).getTime() - daysDiff * 86400000).toISOString().split('T')[0];
    const prevTo = new Date(new Date(from).getTime() - 86400000).toISOString().split('T')[0];
    const prevSales = finalize(conn.prepare(`
      SELECT ${statsSelect('devices')}
      FROM sales s LEFT JOIN devices d ON d.id = s.device_id
      WHERE ${scope('s', url)} AND date(s.created_at) >= date(?) AND date(s.created_at) <= date(?)
    `).get(prevFrom, prevTo));
    const revenueChange = prevSales.revenue > 0
      ? Math.round(((sales.revenue - prevSales.revenue) / prevSales.revenue) * 100)
      : 0;
    const repairsPartsCost = conn.prepare(`
      SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) AS cost
      FROM repair_ticket_parts rtp
      WHERE rtp.status IN ('consumed', 'deducted', 'damaged')
        AND rtp.ticket_id IN (
          SELECT DISTINCT ticket_id FROM repair_payments
          WHERE ${scope('', url)} AND date(created_at) >= date(?) AND date(created_at) <= date(?)
        )
    `).get(from, to);
    repairs.profit = r2(repairs.revenue - (repairsPartsCost.cost || 0));
    const revenue = r2(sales.revenue + accSales.revenue + partSales.revenue + repairs.revenue);
    const count = sales.count + accSales.count + partSales.count + repairs.total;
    const statement = computeStatement(conn, (alias) => scope(alias, url), from, to);
    return {
      period: { from, to, days: daysDiff },
      sales: { count: sales.count, revenue: sales.revenue, profit: sales.profit },
      accessories: { count: accSales.count, revenue: accSales.revenue, profit: accSales.profit },
      repair_parts: { count: partSales.count, revenue: partSales.revenue, profit: partSales.profit },
      repairs: { total: repairs.total, delivered: repairs.delivered, active: repairs.active, revenue: repairs.revenue, profit: repairs.profit, deferred: repairs.deferred },
      purchases: { count: purchases.count, total: purchases.total },
      cash: { in: cashIn.total, out: cashOut.total, net: cashIn.total - cashOut.total },
      clients: { new: newClients.count },
      transfers: { commissions: statement.categories.transfers.revenue },
      expenses: { operating: statement.operating_expenses },
      totals: {
        revenue, profit: statement.net_profit, count,
        gross_profit: statement.gross_profit,
        operating_expenses: statement.operating_expenses,
        avg: count ? r2(revenue / count) : 0,
        margin: statement.margin,
        gross_margin: statement.total_revenue ? Math.round((statement.gross_profit / statement.total_revenue) * 1000) / 10 : 0,
      },
      statement: (() => { const { gross_margin, ...rest } = statement; return rest; })(),
      trends: { revenue_change_pct: revenueChange },
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 14 — إغلاق التوصيل. كل دالة هنا منقولة من معالج عندهم
  // (السطر مكتوب فوقها)، والمال كله يُجمع في SQL لا في JS.
  // ══════════════════════════════════════════════════════════════════

  /** إعداد واحد — الشركة (0) ثم فرعنا فوقها، نفس ترتيب `settings()`. */
  function readSetting(key) {
    const row = conn.prepare(`
      SELECT value FROM settings
      WHERE key = ? AND (branch_id = 0 OR branch_id = ?)
      ORDER BY branch_id DESC LIMIT 1
    `).get(String(key), currentBranch());
    return row ? row.value : null;
  }

  /**
   * `clientBalanceSQL` — db.js:967-1002.
   *
   * النصّ نفسه انتقل إلى `src/main/balance-sql.js` (منقول حرفًا من الأصل)،
   * لأن `src/backend/clients.js` يحتاجه هو الآخر: كان يجمع بندين فقط
   * (مبيعات + إكسسوارات) بينما هنا أحد عشر بندًا — فرق يظهر في كل عميل له
   * صيانة أو تحويل أو تسوية أو تحصيل قديم في `cash_ledger`.
   *
   * هنا ربط محلي بالاسم الذي تنادي به بقية دوال هذا الملف، لا نسخة ثانية.
   */
  const clientBalanceSQL = clientBalanceSQLFrom;

  /**
   * GET /repair-parts-pos-sales — db.js:27816.
   * الشكل: `{sales:[صفوف], totals:{count, total_sales, total_paid,
   * total_remaining, total_profit, total_quantity}}`.
   * `total_remaining` عندهم طرح في JS؛ هنا `SUM(total_price - paid_amount)`
   * على نفس الصفوف — نفس الرقم بلا حساب في كودنا.
   *
   * `seller_name` يُقرأ من `auth_users` لا من `users`: جدول حساباتنا هو
   * `auth_users` (المرحلة 13)، وجدولهم فارغ. نفس الحساب، نفس الاسم.
   */
  function repairPartsPosSales(url) {
    const includeReturned = url.searchParams.get('include_returned') === 'true';
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const clientId = url.searchParams.get('client_id');
    const search = url.searchParams.get('search');
    // الأصل `parseInt` حرفيًا (db.js:27871): limit=0 صفوف صفر، و-1 بلا حدّ،
    // وabc يصل SQLite فيرمي datatype mismatch فيردّ المعالج 400 بنصّه.
    const limit = parseInt(url.searchParams.get('limit') || '100', 10);
    const offset = parseInt(url.searchParams.get('offset') || '0', 10);
    if (!Number.isFinite(limit) || !Number.isFinite(offset)) {
      return { __status: 400, error: 'فشل جلب مبيعات قطع الغيار: datatype mismatch' };
    }

    const where = [scope('s', url)];
    const args = [];
    if (!includeReturned) where.push("(s.status IS NULL OR s.status != 'returned')");
    if (from) { where.push('date(s.created_at) >= date(?)'); args.push(from); }
    if (to) { where.push('date(s.created_at) <= date(?)'); args.push(to); }
    if (clientId) { where.push('s.client_id = ?'); args.push(clientId); }
    if (search) {
      where.push('(p.name LIKE ? OR s.client_name LIKE ? OR s.invoice_number LIKE ?)');
      const term = `%${search}%`;
      args.push(term, term, term);
    }
    // فلترة بتاريخ الإرجاع (db.js:27906) — على القائمة فقط؛ الإجماليات عندهم
    // لا تعرفها أصلًا فتبقى على شرط البيع وحده (غرابة محفوظة).
    const totalsWhere = where.join(' AND ');
    const totalsArgs = args.slice();
    const returnedFrom = url.searchParams.get('returned_from');
    const returnedTo = url.searchParams.get('returned_to');
    if (returnedFrom) { where.push('date(s.returned_at) >= date(?)'); args.push(returnedFrom); }
    if (returnedTo) { where.push('date(s.returned_at) <= date(?)'); args.push(returnedTo); }
    const w = where.join(' AND ');

    const sales = conn.prepare(`
      SELECT s.*,
             COALESCE(s.seller_employee_name, us.full_name, s.username) AS seller_name,
             (SELECT n.note FROM invoice_notes n WHERE n.invoice_number = s.invoice_number) AS invoice_note,
             p.name AS part_name, p.category AS part_category, p.sku AS part_sku
      FROM repair_parts_pos_sales s
      -- عندهم الجدول users (db.js:…)، وعندنا المستخدمون في auth_users (المرحلة 13)؛
      -- العمود المقابل لـ display_name هناك هو full_name هنا.
      LEFT JOIN auth_users us ON us.username = s.username
      LEFT JOIN repair_parts p ON s.part_id = p.id
      WHERE ${w}
      ORDER BY s.created_at DESC LIMIT ? OFFSET ?
    `).all(...args, limit, offset);

    const totals = conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(total_price), 0) AS total_sales,
             COALESCE(SUM(paid_amount), 0) AS total_paid,
             COALESCE(SUM(total_price - paid_amount), 0) AS total_remaining,
             COALESCE(SUM(profit), 0) AS total_profit,
             COALESCE(SUM(quantity), 0) AS total_quantity
      FROM repair_parts_pos_sales s
      LEFT JOIN repair_parts p ON s.part_id = p.id
      WHERE ${totalsWhere}
    `).get(...totalsArgs);

    return { sales, totals };
  }

  /**
   * GET /repairs — db.js:34405.
   * فرعان: `?action=changestamp` (بصمة خفيفة للـauto-refresh) والقائمة.
   * القائمة بنفس CTEs الخمسة عندهم (paid · alloc · pcost · prev · adj).
   */
  function repairs(url) {
    if (url.searchParams.get('action') === 'changestamp') {
      const me = currentBranch();
      const s = conn.prepare(`
        SELECT
          (SELECT COUNT(*) FROM repair_tickets WHERE branch_id = ${me}) AS tc,
          (SELECT MAX(id) FROM repair_tickets WHERE branch_id = ${me}) AS tmax,
          (SELECT MAX(updated_at) FROM repair_tickets WHERE branch_id = ${me}) AS tup,
          (SELECT COUNT(*) FROM repair_payments WHERE branch_id = ${me}) AS pc,
          (SELECT MAX(id) FROM repair_payments WHERE branch_id = ${me}) AS pmax,
          (SELECT COUNT(*) FROM repair_ticket_parts rtp
             JOIN repair_tickets rt2 ON rt2.id = rtp.ticket_id
            WHERE rtp.branch_id = ${me} AND rt2.branch_id = ${me}) AS rc,
          (SELECT MAX(rtp.updated_at) FROM repair_ticket_parts rtp
             JOIN repair_tickets rt2 ON rt2.id = rtp.ticket_id
            WHERE rtp.branch_id = ${me} AND rt2.branch_id = ${me}) AS rup,
          (SELECT MAX(closed_at) FROM repair_day_closings WHERE branch_id = ${me}) AS dcl
      `).get();
      return { stamp: [s.tc, s.tmax, s.tup, s.pc, s.pmax, s.rc, s.rup, s.dcl].join('|') };
    }

    const me = currentBranch();
    const status = url.searchParams.get('status');
    const q = url.searchParams.get('q');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const type = url.searchParams.get('type');
    const dateMode = url.searchParams.get('date_mode');
    const clientId = url.searchParams.get('client_id');
    const groupNo = url.searchParams.get('group_no');
    const limitParam = url.searchParams.get('limit');
    const limit = limitParam ? parseInt(limitParam, 10) : 10000;
    const offset = parseInt(url.searchParams.get('offset'), 10) || 0;

    const lastCloseRow = conn.prepare(
      `SELECT MAX(closed_at) AS m FROM repair_day_closings WHERE (reopened_at IS NULL OR reopened_at = '') AND branch_id = ${me}`
    ).get();
    const lastClose = lastCloseRow ? lastCloseRow.m : null;

    const where = [scope('rt', url)];
    const args = { lastClose };

    if (type === 'adjustment') where.push('rt.is_adjustment = 1');
    else if (type !== 'all') where.push('(rt.is_adjustment = 0 OR rt.is_adjustment IS NULL)');

    if (status) { where.push('rt.status = @status'); args.status = status; }
    if (q) { where.push('(rt.ticket_no LIKE @q OR rt.customer_name LIKE @q OR rt.customer_phone LIKE @q)'); args.q = `%${q}%`; }
    if (clientId) { where.push('rt.client_id = @client_id'); args.client_id = Number(clientId); }
    if (groupNo) { where.push('rt.group_no = @group_no'); args.group_no = groupNo; }

    if (from || to) {
      args.from = from || '0000-01-01';
      args.to = to || '9999-12-31';
      if (dateMode === 'activity') {
        where.push(`((DATE(rt.created_at) BETWEEN @from AND @to)
          OR (rt.delivered_at IS NOT NULL AND DATE(rt.delivered_at) BETWEEN @from AND @to))`);
      } else {
        where.push('(DATE(rt.created_at) BETWEEN @from AND @to)');
      }
    }

    const tickets = conn.prepare(`
      WITH paid AS (
        SELECT ticket_id, SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) AS total_paid
        FROM repair_payments WHERE ${scope('repair_payments', url)} GROUP BY ticket_id
      ),
      alloc AS (
        SELECT cpa.ticket_id, SUM(cpa.amount) AS account_paid
        FROM client_payment_allocations cpa
        WHERE ${scope('cpa', url)} AND (cpa.source <> 'safe'
           OR EXISTS (SELECT 1 FROM safe_transactions cst WHERE cst.id = cpa.source_id AND cst.deleted_at IS NULL))
        GROUP BY cpa.ticket_id
      ),
      pcost AS (
        SELECT ticket_id, SUM(qty * unit_cost) AS parts_cost
        FROM repair_ticket_parts WHERE ${scope('repair_ticket_parts', url)}
          AND status IN ('consumed','deducted','damaged') GROUP BY ticket_id
      ),
      prev AS (
        SELECT ticket_id, SUM(qty * COALESCE(NULLIF(unit_price, 0), unit_cost, 0)) AS parts_revenue
        FROM repair_ticket_parts WHERE ${scope('repair_ticket_parts', url)}
          AND status IN ('consumed','deducted') GROUP BY ticket_id
      ),
      adj AS (
        SELECT adjt.original_repair_id AS oid, COUNT(*) AS adj_count,
               SUM(MAX(0, COALESCE(adjt.total_cost, 0) - CASE
                 WHEN adjt.discount_type = 'percentage'
                   THEN COALESCE(adjt.total_cost, 0) * MIN(COALESCE(adjt.discount_value, 0), 100) / 100.0
                 WHEN adjt.discount_type = 'fixed'
                   THEN MIN(COALESCE(adjt.discount_value, 0), COALESCE(adjt.total_cost, 0))
                 ELSE 0 END)) AS adj_total
        FROM repair_tickets adjt
        WHERE ${scope('adjt', url)} AND adjt.is_adjustment = 1
          AND adjt.original_repair_id IS NOT NULL
        GROUP BY adjt.original_repair_id
      )
      SELECT rt.*,
             c.name AS client_name,
             c.phone AS client_phone,
             orig.ticket_no AS original_ticket_no,
             COALESCE(paid.total_paid, 0) + COALESCE(alloc.account_paid, 0) AS total_paid,
             COALESCE(alloc.account_paid, 0) AS account_paid,
             COALESCE(pcost.parts_cost, 0) AS parts_cost,
             COALESCE(prev.parts_revenue, 0) AS parts_revenue,
             COALESCE(adj.adj_count, 0) AS adjustments_count,
             COALESCE(adj.adj_total, 0) AS adjustments_total,
             (SELECT b.name FROM branches b WHERE b.id = rt.branch_id) AS branch_name,
             CASE WHEN rt.delivered_at IS NOT NULL AND @lastClose IS NOT NULL
                       AND rt.delivered_at <= @lastClose THEN 1 ELSE 0 END AS is_financially_closed
      FROM repair_tickets rt
      LEFT JOIN clients c ON rt.client_id = c.id AND c.branch_id = rt.branch_id
      LEFT JOIN repair_tickets orig ON rt.original_repair_id = orig.id AND orig.branch_id = rt.branch_id
      LEFT JOIN paid ON paid.ticket_id = rt.id
      LEFT JOIN alloc ON alloc.ticket_id = rt.id
      LEFT JOIN pcost ON pcost.ticket_id = rt.id
      LEFT JOIN prev ON prev.ticket_id = rt.id
      LEFT JOIN adj ON adj.oid = rt.id
      WHERE ${where.join(' AND ')}
      ORDER BY rt.created_at DESC, rt.id ASC LIMIT @limit OFFSET @offset
    `).all(Object.assign({ limit, offset }, args));
    tickets.forEach((ticket) => {
      if (ticket.accessories_received) {
        try { ticket.accessories_received = JSON.parse(ticket.accessories_received); }
        catch (_e) { ticket.accessories_received = null; }
      }
    });
    return tickets;
  }

  /**
   * GET /purchases — db.js:10296.
   * الشكل: مصفوفة صفوف، أو `{data, pagination}` مع `?page`، أو ملخص مع
   * `?stats=true`. الشظايا الثلاث كلها هنا؛ `attachments_count` استعلام فرعي.
   */
  function purchases(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    const where = [scope('p', url)];
    const args = {};
    if (q.from) { where.push('date(p.created_at) >= date(@from)'); args.from = q.from; }
    if (q.to) { where.push('date(p.created_at) <= date(@to)'); args.to = q.to; }
    if (q.src) { where.push('p.source_type = @src'); args.src = q.src; }
    if (q.supplier_id) { where.push('p.supplier_id = @supplier_id'); args.supplier_id = Number(q.supplier_id); }
    if (q.search) {
      where.push(`(COALESCE(p.device_model, d.model, '') LIKE @psearch
        OR COALESCE(p.device_type, d.type, '') LIKE @psearch
        OR COALESCE(p.party_name, s.name, '') LIKE @psearch
        OR COALESCE(p.imei1, d.imei1, '') LIKE @psearch
        OR COALESCE(p.imei2, d.imei2, '') LIKE @psearch
        OR COALESCE(p.notes, '') LIKE @psearch)`);
      args.psearch = `%${String(q.search).trim()}%`;
    }
    const w = where.join(' AND ');

    const from = `FROM purchases p
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN devices d ON d.id = p.device_id
      LEFT JOIN purchase_returns pr ON pr.purchase_id = p.id`;

    const listSql = `
      SELECT p.id, p.device_id, p.source_type, p.party_name, p.party_phone,
             p.total_cost, p.paid_now, p.payment_method, p.notes, p.created_at,
             p.device_type, p.device_model, p.device_color, p.device_storage,
             p.device_condition, p.imei1, p.imei2, p.battery_health, p.battery_cycles, p.has_box,
             p.ntra_tax, p.expected_price, p.purchase_type, p.supplier_id,
             -- انحراف مسمّى: جدول purchase_attachments ينشئه
             -- db/purchase-attachments.js عندهم خارج schema.js، وليس في
             -- مخططنا (112 جدولًا مجمَّدة). فلا نستعلم عنه: صفرٌ صادق لأننا
             -- لا نخزّن مرفقات توريد أصلًا. الاختيار بين صفر صادق ورمي.
             COALESCE((SELECT g.photo_count FROM device_purchase_attachment_links l
               JOIN device_purchase_attachments g ON g.id = l.attachment_id
               WHERE l.purchase_id = p.id), 0) AS attachments_count,
             s.name AS supplier_name,
             d.type AS dev_type, d.model AS dev_model, d.color AS dev_color,
             d.storage AS dev_storage, d.condition AS dev_condition,
             d.imei1 AS dev_imei1, d.imei2 AS dev_imei2,
             d.battery_health AS dev_battery, d.battery_cycles AS dev_cycles, d.has_box AS dev_box,
             d.warehouse_id AS device_warehouse_id, d.status AS device_status,
             (SELECT COALESCE(pw.name, st.wallet_type) FROM safe_transactions st
                LEFT JOIN payment_wallets pw ON pw.id = st.wallet_id
               WHERE st.reference_type = 'purchase' AND st.reference_id = p.id AND st.deleted_at IS NULL
               ORDER BY st.id LIMIT 1) AS paid_wallet_name,
             CASE WHEN pr.id IS NOT NULL OR d.status = 'returned' THEN 'returned' ELSE 'completed' END AS status
      ${from} WHERE ${w}`;

    const mapRow = (row) => Object.assign({}, row, {
      device_type: row.device_type || row.dev_type || '',
      device_model: row.device_model || row.dev_model || '',
      device_color: row.device_color || row.dev_color || '',
      device_storage: row.device_storage || row.dev_storage || '',
      device_condition: row.device_condition || row.dev_condition || '',
      imei1: row.imei1 || row.dev_imei1 || '',
      imei2: row.imei2 || row.dev_imei2 || '',
      battery_health: row.battery_health || row.dev_battery || '',
      battery_cycles: row.battery_cycles === null || row.battery_cycles === undefined ? row.dev_cycles : row.battery_cycles,
      has_box: row.has_box || row.dev_box || '',
    });

    if (q.stats === 'true') {
      // db.js:10393 — statsSelect('purchases') + finalize على نفس شرط القائمة،
      // + devices_in_stock بنفس النطاق + month_revenue + by_supplier كامل الشكل.
      const statsSql = `SELECT ${statsSelect('purchases')} ${from} WHERE ${w}`;
      const base = finalizeStats(conn.prepare(statsSql).get(args));
      const inStock = conn.prepare(
        `SELECT COUNT(*) AS c FROM devices WHERE ${scope('', url)} AND (status = 'in_stock' OR status IS NULL)`
      ).get().c || 0;
      const monthPrefix = conn.prepare("SELECT strftime('%Y-%m', 'now', 'localtime') AS m").get().m;
      const monthRow = finalizeStats(conn.prepare(
        `${statsSql} AND strftime('%Y-%m', p.created_at) = @monthPrefix`
      ).get(Object.assign({ monthPrefix }, args)));
      const supExpr = "COALESCE(NULLIF(TRIM(COALESCE(p.party_name, s.name)), ''), 'بدون مورد')";
      const bySupplier = conn.prepare(
        `SELECT ${supExpr} AS name, ${statsSelect('purchases')} ${from} WHERE ${w} GROUP BY ${supExpr}`
      ).all(args).map((r) => Object.assign({ name: r.name }, finalizeStats(r)))
        .sort((a, b) => b.revenue - a.revenue);
      return Object.assign(base, {
        devices_in_stock: inStock,
        month_revenue: monthRow.revenue,
        by_supplier: bySupplier,
      });
    }

    if (q.page) {
      const { page, pageSize, offset } = paginateRef(q.page, q.pageSize || 50);
      const total = (conn.prepare(`SELECT COUNT(*) AS total FROM (${listSql})`).get(args) || {}).total || 0;
      const data = conn.prepare(`${listSql} ORDER BY p.id DESC LIMIT @limit OFFSET @offset`)
        .all(Object.assign({ limit: pageSize, offset }, args))
        .map(mapRow);
      return paginatedRef(data, total, page, pageSize);
    }

    return conn.prepare(`${listSql} ORDER BY p.created_at DESC, p.id DESC LIMIT 1000`).all(args).map(mapRow);
  }

  /** GET /shift-closings — db.js:19735: صفوف `shift_closings` بنطاق العرض. */
  function shiftClosings(url) {
    const limit = Number(url.searchParams.get('limit') || 30);
    const userId = url.searchParams.get('user_id');
    const where = [scope('', url)];
    const args = [];
    if (userId) { where.push('user_id = ?'); args.push(userId); }
    return conn.prepare(
      `SELECT * FROM shift_closings WHERE ${where.join(' AND ')} ORDER BY closed_at DESC LIMIT ?`
    ).all(...args, limit);
  }

  /**
   * GET /shift-closings/:id/details — db.js:19786 (وأي فعل، والمقطع
   * الزائد يُتجاهل عندهم). أرجل الفواتير عندهم بلا فلتر فرع في بيع
   * الأجهزة والإكسسوارات (تسريب فواتير فرع آخر لنفس المستخدم) — هنا
   * كل الأرجل على فرع التقفيلة نفسها، وفتح تقفيلة فرع آخر محجوب
   * لغير إدارة الرئيسي (`canAccessBranch`).
   */
  function shiftClosingDetails(rawId) {
    const id = parseInt(rawId, 10);
    if (!id) return { __status: 400, error: 'معرف التقفيل غير صحيح' };
    const shift = conn.prepare('SELECT * FROM shift_closings WHERE id = ?').get(id);
    if (!shift || !canAccessBranch(shift.branch_id)) {
      return { __status: 404, error: 'تقفيل الشفت غير موجود' };
    }
    const userId = shift.user_id;
    const toTime = shift.closed_at;
    const shiftBranch = Number(shift.branch_id) || 1;
    const shiftStamped = !!conn.prepare('SELECT 1 FROM cash_ledger WHERE shift_id = ? LIMIT 1').get(id);
    let fromTime = null;
    const prev = conn.prepare(`
      SELECT closed_at FROM shift_closings
      WHERE branch_id = ? AND id != ? AND closed_at < ?
      ${userId != null ? ' AND user_id = ?' : ' AND (user_id = ? OR user_id IS NULL)'}
      ORDER BY closed_at DESC LIMIT 1
    `).get(shiftBranch, id, toTime, userId);
    if (prev) fromTime = prev.closed_at;
    else fromTime = (shift.shift_date || toTime.split(' ')[0]) + ' 00:00:00';
    const ledgerScope = () => shiftStamped
      ? { clause: ' AND branch_id = ? AND shift_id = ?', params: [shiftBranch, id] }
      : (userId != null
        ? { clause: ' AND branch_id = ? AND datetime(created_at) > datetime(?) AND datetime(created_at) <= datetime(?) AND user_id = ?', params: [shiftBranch, fromTime, toTime, userId] }
        : { clause: ' AND branch_id = ? AND datetime(created_at) > datetime(?) AND datetime(created_at) <= datetime(?)', params: [shiftBranch, fromTime, toTime] });
    const byInv = {};
    const deviceRows = conn.prepare(`
      SELECT s.invoice_number, s.sell_price, s.discount, d.purchase_cost, s.created_at,
             TRIM(COALESCE(d.type,'') || ' ' || COALESCE(d.model,'')) as device_display_name
      FROM sales s LEFT JOIN devices d ON s.device_id = d.id
      WHERE s.branch_id = ? AND s.status != 'cancelled'
        AND datetime(s.created_at) > datetime(?) AND datetime(s.created_at) <= datetime(?)
      ${userId != null ? ' AND s.user_id = ?' : ''}
    `).all(...[shiftBranch, fromTime, toTime, ...(userId != null ? [userId] : [])]);
    deviceRows.forEach((r) => {
      const inv = r.invoice_number || `SAL-${r.created_at}`;
      if (!byInv[inv]) byInv[inv] = { total: 0, cost: 0, itemNames: [] };
      const deviceName = (r.device_display_name && String(r.device_display_name).trim()) ? String(r.device_display_name).trim() : 'جهاز';
      byInv[inv].itemNames.push(deviceName);
      byInv[inv].total += (Number(r.sell_price) || 0) - (Number(r.discount) || 0);
      byInv[inv].cost += Number(r.purchase_cost) || 0;
    });
    const accRows = conn.prepare(`
      SELECT am.invoice_number, am.total_price, 0 as cost, am.created_at, COALESCE(a.name, '') as item_name
      FROM accessory_movements am LEFT JOIN accessories a ON am.accessory_id = a.id
      WHERE am.branch_id = ? AND am.type = 'sale'
        AND datetime(am.created_at) > datetime(?) AND datetime(am.created_at) <= datetime(?)
      ${userId != null ? ' AND am.user_id = ?' : ''}
    `).all(...[shiftBranch, fromTime, toTime, ...(userId != null ? [userId] : [])]);
    accRows.forEach((r) => {
      const inv = r.invoice_number || `ACC-${r.created_at}`;
      if (!byInv[inv]) byInv[inv] = { total: 0, cost: 0, itemNames: [] };
      const accName = (r.item_name != null && String(r.item_name).trim()) ? String(r.item_name).trim() : 'إكسسوار';
      byInv[inv].itemNames.push(accName);
      byInv[inv].total += Number(r.total_price) || 0;
      byInv[inv].cost += Number(r.cost) || 0;
    });
    const rpRows = conn.prepare(`
      SELECT rps.invoice_number, rps.total_price, (rps.quantity * COALESCE(rps.cost_price, 0)) as cost,
             rps.created_at, COALESCE(rp.name, '') as item_name
      FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rps.part_id = rp.id
      WHERE rps.branch_id = ?
        AND datetime(rps.created_at) > datetime(?) AND datetime(rps.created_at) <= datetime(?)
      ${userId != null ? ' AND rps.user_id = ?' : ''}
    `).all(...[shiftBranch, fromTime, toTime, ...(userId != null ? [userId] : [])]);
    rpRows.forEach((r) => {
      const inv = r.invoice_number || `RP-${r.created_at}`;
      if (!byInv[inv]) byInv[inv] = { total: 0, cost: 0, itemNames: [] };
      const partName = (r.item_name != null && String(r.item_name).trim()) ? String(r.item_name).trim() : 'قطعة غيار';
      byInv[inv].itemNames.push(partName);
      byInv[inv].total += Number(r.total_price) || 0;
      byInv[inv].cost += Number(r.cost) || 0;
    });
    const invoices = [];
    Object.entries(byInv).forEach(([invNum, o]) => {
      invoices.push({
        invoice_number: invNum,
        items_summary: (o.itemNames || []).join('، ') || '-',
        total: roundMoney(o.total, Number(readSetting('decimal_places') || 2)),
        cost: roundMoney(o.cost, Number(readSetting('decimal_places') || 2)),
        profit: roundMoney(o.total - o.cost, Number(readSetting('decimal_places') || 2)),
      });
    });
    invoices.sort((a, b) => (a.invoice_number || '').localeCompare(b.invoice_number || ''));
    let transfersOutTotal = 0; let transfersOutCash = 0;
    let transfersOutMobile = 0; let transfersOutBank = 0;
    const _toScope = ledgerScope();
    conn.prepare(`
      SELECT wallet_type, SUM(amount) as total FROM cash_ledger
      WHERE ref LIKE 'money_transfer_out_%' AND kind = 'out' ${_toScope.clause}
      GROUP BY wallet_type
    `).all(..._toScope.params).forEach((r) => {
      const t = Number(r.total || 0);
      transfersOutTotal += t;
      if ((r.wallet_type || 'cash') === 'mobile_wallet') transfersOutMobile += t;
      else if ((r.wallet_type || 'cash') === 'bank') transfersOutBank += t;
      else transfersOutCash += t;
    });
    const _commScope = ledgerScope();
    const transferCommissionsTotal = Number(conn.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
      WHERE ref LIKE 'money_transfer_commission_%' AND kind = 'in' ${_commScope.clause}
    `).get(..._commScope.params)?.total || 0);
    let transfersDetails = [];
    try {
      transfersDetails = conn.prepare(`
        SELECT mt.id, mt.transfer_type, mt.transfer_amount, mt.commission, mt.created_at,
               mt.customer_name, mt.customer_phone, mt.direction
        FROM money_transfers mt
        WHERE mt.branch_id = ? AND datetime(mt.created_at) > datetime(?) AND datetime(mt.created_at) <= datetime(?)
        ${shift.user_id != null ? ' AND mt.user_id = ?' : ''}
        ORDER BY mt.created_at ASC
      `).all(...[shiftBranch, fromTime, toTime, ...(shift.user_id != null ? [shift.user_id] : [])]);
    } catch (_e) { transfersDetails = []; }
    let computedTotalToSafe = Number(shift.total_to_safe || 0);
    if (transferCommissionsTotal > 0) {
      try {
        const commRecords = conn.prepare(`
          SELECT COUNT(*) as cnt FROM safe_transactions
          WHERE category = 'إيرادات عمولات تحويلات' AND reference_type = 'shift_closing' AND reference_id = ?
        `).get(id);
        if (!commRecords || commRecords.cnt === 0) computedTotalToSafe += transferCommissionsTotal;
      } catch (_e) { /* القيمة المخزنة */ }
    }
    const _swScope = ledgerScope();
    const safeWithdrawsTotal = Number(conn.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
      WHERE ref = 'safe_withdraw' AND kind = 'in' ${_swScope.clause}
    `).get(..._swScope.params)?.total || 0);
    const _retScope = ledgerScope();
    const returnsTotal = Number(conn.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
      WHERE ref IN ('return', 'accessory_return', 'repair_part_return') AND kind = 'out' ${_retScope.clause}
    `).get(..._retScope.params)?.total || 0);
    const _cpScope = ledgerScope();
    const clientPaymentsTotal = Number(conn.prepare(`
      SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger
      WHERE ref LIKE 'client_payment_%' AND kind = 'in' ${_cpScope.clause}
    `).get(..._cpScope.params)?.total || 0);
    return {
      shift, fromTime, toTime, invoices,
      transfers_out_total: transfersOutTotal,
      transfers_out_cash: transfersOutCash,
      transfers_out_mobile: transfersOutMobile,
      transfers_out_bank: transfersOutBank,
      transfer_commissions_total: transferCommissionsTotal,
      transfers_details: transfersDetails,
      computed_total_to_safe: computedTotalToSafe,
      safe_withdraws_total: safeWithdrawsTotal,
      returns_total: returnsTotal,
      client_payments_total: clientPaymentsTotal,
    };
  }

  /**
   * GET /dashboard-alerts — db.js:18068 (4.3.1). Batch18 نقل كامل:
   * ديون عملاء، صيانات متأخرة (استعلام الأصل حرفًا — عمود expected_date
   * غير موجود في مخطط 4.3.1 فيرمي ويُبتلع، فالتنبيه ميت عندهم ويبقى
   * ميتًا هنا؛ غرابة مُعلَّمة لا تُصلَح صامتًا)، مخزون نافد/منخفض +
   * أجهزة حد أدنى بإعدادات الإشعارات، مسحوبات شركاء لمن يرى الشركاء،
   * تذكيرات اليوم، بريد محل غير مسجّل (أدمن جهاز HQ).
   * أمان: المربوط بفرع لا يرى مسحوبات الشركاء ولا بريد HQ (الأصل
   * يعرضهما لأي أدمن على جهاز HQ)، وكل التجميعات بنطاق scope(url).
   */
  function dashboardAlerts(url, session) {
    const alerts = [];
    const fmtEn = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 });
    const deviceBranch = () => {
      const row = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
      return row && row.branch_id ? Number(row.branch_id) : 1;
    };
    const boundBranch = Number(session && session.branchId) || 0;
    // readSetting الأصل: مفاتيح فرع على فرع الجهاز، وغيرها شركة (0)
    const BRANCH_KEYS = new Set(['notifications', 'stockNotif', 'reminderNotif', 'mobile_link_email']);
    const readExact = (key) => {
      try {
        const r = conn.prepare('SELECT value FROM settings WHERE branch_id = ? AND key = ?')
          .get(BRANCH_KEYS.has(key) ? deviceBranch() : 0, key);
        return r ? r.value : null;
      } catch (_e) { return null; }
    };
    try {
      const debts = conn.prepare(`
        SELECT
          COUNT(CASE WHEN balance > 10000 THEN 1 END) as very_high_count,
          COALESCE(SUM(CASE WHEN balance > 10000 THEN balance END), 0) as very_high_total,
          COUNT(CASE WHEN balance > 5000 AND balance <= 10000 THEN 1 END) as high_count,
          COALESCE(SUM(CASE WHEN balance > 5000 AND balance <= 10000 THEN balance END), 0) as high_total
        FROM (SELECT ${clientBalanceSQL('c')} as balance FROM clients c WHERE ${scope('c', url)})
      `).get();
      if (debts.very_high_count > 0) {
        alerts.push({
          id: 'debt_very_high', type: 'client_debt', severity: 'urgent', priority: 10,
          icon: 'credit-card', title: 'ديون عملاء عالية جداً',
          message: `${debts.very_high_count} عميل بدين أكبر من 10,000 ج.م (إجمالي ${fmtEn(debts.very_high_total)} ج.م)`,
          count: debts.very_high_count,
          meta: { total_debt: debts.very_high_total },
          action: { label: 'عرض العملاء', route: 'clients' },
        });
      }
      if (debts.high_count > 0) {
        alerts.push({
          id: 'debt_high', type: 'client_debt', severity: 'warning', priority: 20,
          icon: 'credit-card', title: 'ديون عملاء عالية',
          message: `${debts.high_count} عميل بدين بين 5,000 و 10,000 ج.م (إجمالي ${fmtEn(debts.high_total)} ج.م)`,
          count: debts.high_count,
          meta: { total_debt: debts.high_total },
          action: { label: 'عرض العملاء', route: 'clients' },
        });
      }
    } catch (_e) {}
    try {
      const rep = conn.prepare(`
        SELECT COUNT(*) as count,
          COALESCE(MAX(CAST(julianday('now','localtime') - julianday(created_at) AS INTEGER)), 0) as oldest_days
        FROM repair_tickets
        WHERE ${scope('', url)} AND status NOT IN ('delivered', 'cancelled')
          AND (
            (expected_date IS NOT NULL AND date(expected_date) < date('now','localtime'))
            OR julianday('now','localtime') - julianday(created_at) > 7
          )
      `).get();
      if (rep.count > 0) {
        alerts.push({
          id: 'overdue_repairs', type: 'overdue_repair',
          severity: rep.oldest_days > 14 ? 'urgent' : 'warning', priority: 30,
          icon: 'wrench', title: 'صيانات متأخرة',
          message: `${rep.count} تذكرة متأخرة عن موعدها (الأقدم من ${rep.oldest_days} يوم)`,
          count: rep.count,
          meta: { oldest_days: rep.oldest_days },
          action: { label: 'عرض الصيانة', route: 'repairs' },
        });
      }
    } catch (_e) {}
    const notifOn = (k) => readExact(k) !== 'false';
    const notifMaster = notifOn('notifications');
    try {
      if (!notifMaster || !notifOn('stockNotif')) throw new Error('stock alerts disabled');
      const acc = conn.prepare(`
        SELECT COUNT(CASE WHEN ${ACC_OUT()} THEN 1 END) as out_count,
               COUNT(CASE WHEN ${ACC_LOW()} THEN 1 END) as low_count
        FROM accessories WHERE ${scope('', url)} AND ${ACC_SHORT_BASE()}
      `).get() || { out_count: 0, low_count: 0 };
      const parts = conn.prepare(`
        SELECT COUNT(CASE WHEN ${PART_OUT()} THEN 1 END) as out_count,
               COUNT(CASE WHEN ${PART_LOW()} THEN 1 END) as low_count
        FROM repair_parts WHERE ${scope('', url)} AND COALESCE(is_active, 1) = 1
      `).get() || { out_count: 0, low_count: 0 };
      const outCount = (acc.out_count || 0) + (parts.out_count || 0);
      const lowCount = (acc.low_count || 0) + (parts.low_count || 0);
      const target = (parts.out_count || 0) + (parts.low_count || 0) > (acc.out_count || 0) + (acc.low_count || 0)
        ? { label: 'عرض قطع الغيار', route: 'repair-parts' }
        : { label: 'عرض الإكسسوارات', route: 'accessories' };
      if (outCount > 0) {
        alerts.push({
          id: 'out_of_stock', type: 'out_of_stock', severity: 'urgent', priority: 40,
          icon: 'package-x', title: 'نفاد مخزون',
          message: `${outCount} صنف نفد من المخزون`,
          count: outCount,
          meta: { accessories: acc.out_count || 0, repair_parts: parts.out_count || 0 },
          action: target,
        });
      }
      if (lowCount > 0 && notifOn('lowStockAlert')) {
        alerts.push({
          id: 'low_stock', type: 'low_stock', severity: 'warning', priority: 50,
          icon: 'package', title: 'مخزون منخفض',
          message: `${lowCount} صنف وصل للحد الأدنى أو أقل`,
          count: lowCount,
          meta: { accessories: acc.low_count || 0, repair_parts: parts.low_count || 0 },
          action: target,
        });
      }
      const map = deviceMinStockMap(conn);
      const keys = Object.keys(map);
      if (keys.length) {
        const counts = new Map(conn.prepare(`
          SELECT elos_sku_key(type, model, storage, ram, condition) AS k, COUNT(*) AS n
          FROM devices WHERE ${scope('', url)} AND status = 'in_stock'
          GROUP BY k
        `).all().map((r) => [r.k, r.n]));
        const meta = conn.prepare('SELECT code, type, model, storage, ram, condition FROM device_skus WHERE sku_key = ?');
        const items = keys.map((k) => {
          const rec = meta.get(k) || {};
          const count = counts.get(k) || 0;
          const min = map[k];
          const name = [rec.type, rec.model, rec.storage, rec.ram].filter(Boolean).join(' ')
            || k.split('|').filter(Boolean).join(' ');
          return { sku_key: k, code: rec.code || null, name, count, min, state: count <= 0 ? 'out' : count <= min ? 'low' : 'ok' };
        });
        const dev = {
          out_count: items.filter((i) => i.state === 'out').length,
          low_count: items.filter((i) => i.state === 'low').length,
          items,
        };
        const devShort = dev.items
          .filter((i) => i.state === 'out' || (i.state === 'low' && notifOn('lowStockAlert')))
          .sort((a, b) => a.count - b.count);
        if (devShort.length) {
          const names = devShort.slice(0, 3).map((i) => `${i.name} — ${i.count <= 0 ? 'خلص' : 'فاضل ' + i.count}`).join(' · ');
          alerts.push({
            id: 'device_min_stock', type: 'low_stock', severity: dev.out_count > 0 ? 'urgent' : 'warning', priority: 45,
            icon: 'smartphone', title: 'أجهزة وصلت للحد الأدنى',
            message: names + (devShort.length > 3 ? ` (+${devShort.length - 3})` : ''),
            count: devShort.length,
            meta: { devices: devShort.map((i) => ({ name: i.name, count: i.count, min: i.min })) },
            action: { label: 'عرض مخزن الأجهزة', route: 'inventory' },
          });
        }
      }
    } catch (_e) {}
    try {
      // غرابة الأصل: يفحص _perms.read (قائمة قديمة) بينما getUserPermissions
      // يرجّع قالبًا بـresources — فغير الأدمن لا يرى التنبيه أبدًا. تُنسخ.
      const canPartners = !!session && !boundBranch && session.role === 'admin';
      if (notifMaster && canPartners) {
        const due = partnerDraws.dueDraws(conn);
        if (due.length) {
          const total = due.reduce((sum, d) => sum + d.amount, 0);
          alerts.push({
            id: 'partner_draws_due', type: 'partner_draws', severity: 'warning', priority: 35,
            icon: 'hand-coins', title: 'مسحوب شهري للشركاء مستحق',
            message: due.slice(0, 3).map((d) => `${d.name}: ${fmtEn(d.amount)}`).join(' · ')
              + (due.length > 3 ? ` (+${due.length - 3})` : '') + (due.length > 1 ? ` — الإجمالي ${fmtEn(total)}` : ''),
            count: due.length,
            meta: { partners: due },
            action: { label: 'صرف من صفحة الشركاء', route: 'partners' },
          });
        }
      }
    } catch (_e) {}
    try {
      if (!notifMaster || !notifOn('reminderNotif')) throw new Error('reminder alerts disabled');
      const rem = conn.prepare(`
        SELECT COUNT(*) as count,
          COUNT(CASE WHEN priority = 'urgent' THEN 1 END) as urgent_count
        FROM reminders
        WHERE ${scope('', url)} AND date(reminder_date) = date('now', 'localtime') AND status = 'pending'
      `).get();
      if (rem.count > 0) {
        alerts.push({
          id: 'reminders_today', type: 'reminder',
          severity: rem.urgent_count > 0 ? 'warning' : 'info', priority: 60,
          icon: 'bell', title: 'تذكيرات اليوم',
          message: `${rem.count} تذكير مستني النهارده${rem.urgent_count > 0 ? ` (منهم ${rem.urgent_count} عاجل)` : ''}`,
          count: rem.count,
          action: { label: 'عرض التذكيرات', route: 'reminders' },
        });
      }
    } catch (_e) {}
    try {
      if (session && session.role === 'admin' && !boundBranch && deviceBranch() === 1) {
        const shopEmail = readExact('mobile_link_email');
        const generated = !!shopEmail && String(shopEmail).trim().toLowerCase().endsWith('@elos-mobile.app');
        if (!shopEmail || generated) {
          const snoozed = readExact('shop_email_notice_snoozed_until');
          const stillSnoozed = snoozed && new Date(snoozed).getTime() > Date.now();
          if (!stillSnoozed) {
            alerts.push({
              id: 'shop_email_missing', type: 'shop_email', severity: 'warning', priority: 15,
              icon: 'mail', title: 'بريد المحل مش مسجّل',
              message: 'لو الجهاز ده باظ مافيش طريقة نثبت بيها إن المحل بتاعك — سجّل بريدك عشان تقدر تسترجع بياناتك.',
              count: 1,
              meta: { current_email: shopEmail || null, generated },
              action: { label: 'سجّل بريدك', route: 'settings' },
              snoozeable: true,
            });
          }
        }
      }
    } catch (_e) {}
    alerts.sort((a, b) => a.priority - b.priority);
    const totals = { urgent: 0, warning: 0, info: 0, total: alerts.length };
    for (const a of alerts) totals[a.severity] = (totals[a.severity] || 0) + 1;
    return { alerts, totals, checked_at: new Date().toISOString() };
  }

  /**
   * GET /drawer-wallets-balance — db.js:31876.
   * الشكل: `{wallets:[{id,name,type,is_default,balance,sales}],
   * transactions_count, cash, mobile_wallet, bank}`.
   *
   * عندهم الرصيد يُبنى بحلقة `+=` في JS. هنا معادلة واحدة في SQL تعطي نفس
   * الناتج بالحرف: مبيعات (`ref='sale'` و`accessory_sale_%`) تُضاف موجبة
   * دائمًا، والحركات الأخرى بإشارتها، والمشتريات ومدفوعات الموردين
   * ومرتجعات التوريد الداخلة مستبعدة — نفس `ignoredRefs` عندهم.
   */
  function drawerWalletsBalance(url) {
    const after = url.searchParams.get('after');
    const afterTime = after ? String(after).replace('T', ' ').replace('Z', '').slice(0, 19) : null;
    const filterUserId = url.searchParams.get('user_id');

    const timeCond = afterTime ? 'AND datetime(cl.created_at) > datetime(@after)' : '';
    const userCond = filterUserId ? 'AND cl.user_id = @uid' : '';
    const args = {};
    if (afterTime) args.after = afterTime;
    if (filterUserId) args.uid = Number(filterUserId);

    const wallets = conn.prepare(`
      SELECT w.id, w.name, w.type, w.is_default,
        COALESCE((
          SELECT SUM(
            CASE
              WHEN cl.ref = 'sale' OR cl.ref LIKE 'accessory_sale_%' THEN cl.amount
              WHEN cl.ref IN ('accessory_sale','purchase','device_purchase','accessory_purchase','accessory_invoice') THEN 0
              WHEN cl.ref LIKE 'supplier_payment_%' THEN 0
              WHEN cl.kind = 'in' AND cl.ref LIKE '%purchase_return%' THEN 0
              WHEN cl.kind = 'in' THEN cl.amount
              ELSE -cl.amount
            END)
          FROM cash_ledger cl
          LEFT JOIN payment_wallets pw ON pw.id = cl.wallet_id
          WHERE COALESCE(pw.id, (SELECT d.id FROM payment_wallets d
                                  WHERE d.type = COALESCE(pw.type, cl.wallet_type, 'cash')
                                    AND d.is_default = 1 AND d.is_active = 1 LIMIT 1)) = w.id
            AND cl.branch_id = ${currentBranch()}
            ${timeCond} ${userCond}
        ), 0) AS balance,
        COALESCE((
          SELECT SUM(CASE WHEN cl.ref = 'sale' OR cl.ref LIKE 'accessory_sale_%'
                            OR cl.ref LIKE 'repair_part_sale_%' THEN cl.amount ELSE 0 END)
          FROM cash_ledger cl
          LEFT JOIN payment_wallets pw ON pw.id = cl.wallet_id
          WHERE COALESCE(pw.id, (SELECT d.id FROM payment_wallets d
                                  WHERE d.type = COALESCE(pw.type, cl.wallet_type, 'cash')
                                    AND d.is_default = 1 AND d.is_active = 1 LIMIT 1)) = w.id
            AND cl.branch_id = ${currentBranch()}
            ${timeCond} ${userCond}
        ), 0) AS sales
      FROM payment_wallets w
      WHERE w.branch_id = ${currentBranch()} AND w.is_active = 1
      ORDER BY w.id
    `).all(args);

    const byType = conn.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN type = 'cash' THEN balance ELSE 0 END), 0) AS cash,
        COALESCE(SUM(CASE WHEN type = 'mobile_wallet' THEN balance ELSE 0 END), 0) AS mobile_wallet,
        COALESCE(SUM(CASE WHEN type = 'bank' THEN balance ELSE 0 END), 0) AS bank
      FROM (${`
        SELECT w.type,
          COALESCE((
            SELECT SUM(CASE
                WHEN cl.ref = 'sale' OR cl.ref LIKE 'accessory_sale_%' THEN cl.amount
                WHEN cl.ref IN ('accessory_sale','purchase','device_purchase','accessory_purchase','accessory_invoice') THEN 0
                WHEN cl.ref LIKE 'supplier_payment_%' THEN 0
                WHEN cl.kind = 'in' AND cl.ref LIKE '%purchase_return%' THEN 0
                WHEN cl.kind = 'in' THEN cl.amount
                ELSE -cl.amount END)
            FROM cash_ledger cl
            LEFT JOIN payment_wallets pw ON pw.id = cl.wallet_id
            WHERE COALESCE(pw.id, (SELECT d.id FROM payment_wallets d
                                    WHERE d.type = COALESCE(pw.type, cl.wallet_type, 'cash')
                                      AND d.is_default = 1 AND d.is_active = 1 LIMIT 1)) = w.id
              AND cl.branch_id = ${currentBranch()}
              ${timeCond} ${userCond}
          ), 0) AS balance
        FROM payment_wallets w
        WHERE w.branch_id = ${currentBranch()} AND w.is_active = 1
      `}) AS per_wallet
    `).get(args);

    const txCount = conn.prepare(`
      SELECT COUNT(*) AS c FROM cash_ledger cl
      WHERE cl.branch_id = ${currentBranch()} ${timeCond} ${userCond}
    `).get(args).c || 0;

    return {
      wallets,
      transactions_count: txCount,
      cash: byType.cash,
      mobile_wallet: byType.mobile_wallet,
      bank: byType.bank,
    };
  }

  /**
   * GET /loyalty-summary — db.js:13329.
   * الشكل: `{enabled, point_value, max_redeem_percent, min_redeem_points,
   * rates, client_id, balance, can_redeem, has_activity}`.
   * الإعدادات من `settings` (مفاتيحهم)، والرصيد مجموع `loyalty_transactions`.
   */
  function loyaltySummary(url) {
    // db.js:13329 حرفًا: الإعدادات من loyalty.getLoyaltyConfig (مفاتيح
    // loyaltyEnabled/loyaltyPointValueEgp/… وافتراضياتها)، لا مفاتيح مخترعة.
    const cfg = loyalty.getLoyaltyConfig(conn);
    const clientIdParam = url.searchParams.get('client_id');
    const clientId = clientIdParam ? Number(clientIdParam) : null;
    const balance = clientId ? loyalty.getBalance(conn, clientId) : 0;
    let hasActivity = false;
    try {
      hasActivity = Boolean(conn.prepare(
        `SELECT 1 FROM loyalty_transactions WHERE ${scope('', url)} LIMIT 1`
      ).get());
    } catch (_e) { hasActivity = false; }
    return {
      enabled: cfg.enabled,
      point_value: cfg.pointValue,
      max_redeem_percent: cfg.maxRedeemPct,
      min_redeem_points: cfg.minRedeemPoints,
      rates: cfg.rates,
      client_id: clientId,
      balance,
      can_redeem: cfg.enabled && balance >= cfg.minRedeemPoints,
      has_activity: hasActivity,
    };
  }

  /** GET /money-transfers — db.js:28114: صفوف + أسماء المحافظ والعميل. */
  function moneyTransfers(url) {
    const where = [scope('mt', url)];
    const args = [];
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const userId = url.searchParams.get('user_id');
    const type = url.searchParams.get('transfer_type');
    const clientId = url.searchParams.get('client_id');
    if (from) { where.push('date(mt.created_at) >= date(?)'); args.push(from); }
    if (to) { where.push('date(mt.created_at) <= date(?)'); args.push(to); }
    if (userId) { where.push('mt.user_id = ?'); args.push(Number(userId)); }
    if (type) { where.push('mt.transfer_type = ?'); args.push(type); }
    if (clientId) { where.push('mt.client_id = ?'); args.push(Number(clientId)); }

    return conn.prepare(`
      SELECT mt.*, pw_from.name AS from_wallet_name, pw_to.name AS to_wallet_name, c.name AS client_name
      FROM money_transfers mt
      LEFT JOIN payment_wallets pw_from ON mt.from_wallet_id = pw_from.id
      LEFT JOIN payment_wallets pw_to ON mt.to_wallet_id = pw_to.id
      LEFT JOIN clients c ON mt.client_id = c.id
      WHERE ${where.join(' AND ')}
      ORDER BY mt.created_at DESC
    `).all(...args);
  }

  /**
   * GET /my-sales-target — db.js:22982 (4.3.1) + computeEmployeeSalesTotal
   * db.js:1210. Batch18: البائع المختار أو المستخدم المربوط، أجهزة +
   * إكسسوار بمرتجع جزئي + قطع POS، نطاق target_scope، pct بسقف 999.
   * أمان: الأصل يجمع مبيعات الأجهزة/الإكسسوار من كل الفروع (والقطع من
   * فرع الجهاز فقط) — المربوط بفرع أو جهاز فرع غير رئيسي يُحصَر في فرعه
   * في الثلاثة؛ إدارة HQ غير المربوطة كما الأصل حرفًا.
   */
  function mySalesTarget(userId, session) {
    if (!userId) return { target: 0 };
    const emp = conn.prepare(`
      SELECT e.id, e.name, e.monthly_target, e.target_scope
      FROM auth_users u JOIN employees e ON e.id = u.employee_id
      WHERE u.id = ? AND e.status = 'active'
    `).get(Number(userId));
    if (!emp || !(emp.monthly_target > 0)) return { target: 0 };
    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const scopeName = emp.target_scope || 'all';
    const deviceRow = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    const deviceBranch = deviceRow && deviceRow.branch_id ? Number(deviceRow.branch_id) : 1;
    const hqRow = conn.prepare('SELECT is_hq FROM branches WHERE id = ?').get(deviceBranch);
    const boundBranch = Number(session && session.branchId) || 0;
    const isolate = boundBranch || (hqRow && hqRow.is_hq ? 0 : deviceBranch);
    const ids = conn.prepare('SELECT id FROM auth_users WHERE employee_id = ?').all(emp.id).map((u) => u.id);
    const ph = ids.length ? ids.map(() => '?').join(',') : 'NULL';
    const MINE = `(seller_employee_id = ? OR (seller_employee_id IS NULL AND user_id IN (${ph})))`;
    const branchCond = isolate ? `branch_id = ${Number(isolate)} AND ` : '';
    const dev = conn.prepare(`
      SELECT COALESCE(SUM(sell_price - discount), 0) t FROM sales
      WHERE ${branchCond}${MINE} AND status = 'completed' AND strftime('%Y-%m', created_at) = ?
    `).get(emp.id, ...ids, ym).t || 0;
    const acc = conn.prepare(`
      SELECT COALESCE(SUM(
        CASE WHEN status = 'returned' THEN 0
             ELSE total_price * (1.0 - MIN(1.0, COALESCE(returned_quantity, 0) * 1.0 / MAX(ABS(quantity), 1)))
        END), 0) t
      FROM accessory_movements
      WHERE ${branchCond}type = 'sale' AND ${MINE} AND strftime('%Y-%m', created_at) = ?
    `).get(emp.id, ...ids, ym).t || 0;
    const partsBranch = isolate ? `branch_id = ${Number(isolate)}` : `branch_id = ${Number(deviceBranch)}`;
    const parts = conn.prepare(`
      SELECT COALESCE(SUM(
        CASE WHEN status = 'returned' THEN 0
             ELSE total_price * (1.0 - MIN(1.0, COALESCE(returned_quantity, 0) * 1.0 / MAX(ABS(quantity), 1)))
        END), 0) t
      FROM repair_parts_pos_sales
      WHERE ${partsBranch} AND ${MINE} AND strftime('%Y-%m', created_at) = ?
    `).get(emp.id, ...ids, ym).t || 0;
    const byScope = { all: dev + acc + parts, device: dev, accessory: acc, repair_part: parts };
    const scopedRaw = byScope[scopeName] != null ? byScope[scopeName] : (dev + acc + parts);
    const achieved = roundMoney(scopedRaw, moneyDp(conn));
    return {
      target: emp.monthly_target,
      achieved,
      scope: scopeName,
      pct: Math.min(999, Math.round((achieved / emp.monthly_target) * 100)),
    };
  }

  /** GET /reminders — db.js:18262: صفوف `reminders` بنطاق العرض. */
  function reminders(url) {
    const where = [scope('', url)];
    const args = {};
    const status = url.searchParams.get('status');
    const date = url.searchParams.get('date');
    if (status) { where.push('status = @status'); args.status = status; }
    if (date) { where.push('date(reminder_date) = date(@date)'); args.date = date; }
    return conn.prepare(
      `SELECT * FROM reminders WHERE ${where.join(' AND ')} ORDER BY reminder_date ASC, reminder_time ASC`
    ).all(args);
  }

  /** GET /repair-parts-purchases — db.js:39883: حركات توريد قطع الصيانة. */
  function repairPartsPurchases(url) {
    const where = [scope('rpm', url), "rpm.type IN ('in', 'purchase')", 'rpm.qty > 0'];
    const args = [];
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    if (from) { where.push('date(rpm.created_at) >= date(?)'); args.push(from); }
    if (to) { where.push('date(rpm.created_at) <= date(?)'); args.push(to); }

    return conn.prepare(`
      SELECT rpm.id, rpm.part_id, rpm.type, rpm.qty, rpm.unit_cost,
             rpm.qty * rpm.unit_cost AS total_cost,
             rpm.note, rpm.created_at, rpm.reference_type, rpm.reference_id,
             rp.name AS part_name, rp.category AS part_category,
             rp.sku AS part_sku, rp.barcode AS part_barcode,
             st.supplier_id AS supplier_id, s.name AS supplier_name
      FROM repair_parts_movements rpm
      JOIN repair_parts rp ON rpm.part_id = rp.id
      LEFT JOIN supplier_transactions st
        ON st.reference_type = 'repair_parts_purchase' AND st.reference_id = rpm.id AND st.type = 'purchase'
      LEFT JOIN suppliers s ON s.id = st.supplier_id
      WHERE ${where.join(' AND ')}
      ORDER BY rpm.created_at DESC
    `).all(...args);
  }

  // ── الفاتورة المعلّقة — db/held-invoices.js ──────────────────────
  /**
   * إعدادات الفاتورة المعلّقة — `db/held-invoices.js:178-194`.
   * نفس المفاتيح ونفس الحدود ونفس الافتراضيات؛ ما خرج عن الحدّ يعود للافتراضي
   * كما عندهم بالحرف.
   */
  const HELD_SETTINGS = {
    ttl_minutes: { key: 'held_invoice_ttl_minutes', def: 120, min: 15, max: 720 },
    max_extends: { key: 'held_invoice_max_extends', def: 3, min: 0, max: 20 },
    claim_minutes: { key: 'held_invoice_claim_minutes', def: 20, min: 5, max: 240 },
    warn_minutes: { key: 'held_invoice_warn_minutes', def: 15, min: 1, max: 120 },
  };

  function heldSettings() {
    const out = {};
    for (const [k, d] of Object.entries(HELD_SETTINGS)) {
      const raw = readSetting(d.key);
      const n = raw === null || raw === undefined || String(raw).trim() === '' ? NaN : Number(raw);
      // عندهم `Math.round(n)`: إعداداتهم تُكتب أعدادًا صحيحة (`String(Math.round(n))`
      // في PUT) فلا كسر يُقرأ هنا. الحفظ بلا تقريب، والقيمة المخزّنة كما هي.
      out[k] = Number.isFinite(n) && n >= d.min && n <= d.max ? n : d.def;
    }
    const s = readSetting('held_invoice_sound');
    out.sound = s === null || s === undefined ? '1' : (String(s) === '0' ? '0' : '1');
    return out;
  }

  /**
   * GET /held-invoices — `db/held-invoices.js:listHeld`.
   * الشكل: `{rows[], counts:{open,claimed,purchase}, other_branch?}`.
   *
   * `price_changed` عندهم يُحسب بـ`getLines`+`priceInfo` لكل صف (نداءات N+1).
   * هنا استعلام واحد: هل سعر أي بند يخالف سعر الكتالوج الحالي؟
   *
   * ما لم يُنقل من الموديول (مسمًّى): كتابة الفاتورة (create/claim/convert/
   * cancel/extend/reprice/lines) — ليست على مسار الإقلاع، ونقلها يستلزم حارس
   * الخصم (`db/discount-guard.js`) و`pos-checkout` كاملين. تُسجَّل في
   * `docs/route-reconciliation.md` كـ«لم تُنفَّذ بعد».
   */
  function heldInvoices(url, session) {
    const where = [`h.branch_id = ${currentBranch()}`];
    const args = {};

    const statuses = String(url.searchParams.get('status') || 'open,claimed')
      .split(',').map((s) => s.trim())
      .filter((s) => ['open', 'claimed', 'completed', 'cancelled', 'expired'].includes(s));
    if (statuses.length) {
      where.push(`h.status IN (${statuses.map((s, i) => { args[`s${i}`] = s; return `@s${i}`; }).join(',')})`);
    }
    const kind = url.searchParams.get('kind');
    if (kind === 'sale' || kind === 'purchase') { where.push('h.kind = @kind'); args.kind = kind; }
    if (url.searchParams.get('mine') === '1') {
      where.push('h.claimed_by_user_id = @me');
      args.me = session ? session.userId : 0;
    }
    if (url.searchParams.get('since')) { where.push('h.updated_at > @since'); args.since = url.searchParams.get('since'); }
    if (url.searchParams.get('today') === '1') {
      where.push(`h.created_at >= @today`);
      args.today = conn.prepare("SELECT date('now','localtime') || ' 00:00:00' AS t").get().t;
    }

    let token = String(url.searchParams.get('qr_token') || '').trim();
    const m = /^ELOSH1:(\d+):([A-Z0-9]+)$/i.exec(token);
    if (m) {
      if (Number(m[1]) !== Number(currentBranch())) return { rows: [], counts: {}, other_branch: Number(m[1]) };
      token = m[2];
    }
    if (token) { where.push('h.qr_token = @tok'); args.tok = token.toUpperCase(); }

    const q = url.searchParams.get('q');
    if (q) {
      where.push('(h.number LIKE @q OR h.seller_employee_name LIKE @q OR h.customer_name LIKE @q OR h.customer_phone LIKE @q OR h.qr_token = @qe)');
      args.q = `%${String(q).trim()}%`;
      args.qe = String(q).trim().toUpperCase();
    }

    const rows = conn.prepare(`
      SELECT h.id, h.number, h.kind, h.status, h.source, h.seller_employee_id, h.seller_employee_name, h.seller_role,
             h.customer_name, h.customer_phone, h.client_id, h.subtotal, h.discount_total, h.total,
             h.created_at, h.updated_at, h.expires_at, h.extend_count,
             h.claimed_by_user_id, h.claimed_by_name, h.claim_expires_at, h.qr_token,
             h.invoice_number, h.completed_at, h.cancel_reason,
             (SELECT COUNT(*) FROM held_invoice_items i WHERE i.held_invoice_id = h.id AND i.dropped_at IS NULL) AS items_count,
             EXISTS (
               SELECT 1 FROM held_invoice_items i2
               LEFT JOIN devices dv ON i2.kind = 'device' AND dv.id = i2.item_id
               LEFT JOIN accessories ac ON i2.kind = 'accessory' AND ac.id = i2.item_id
               LEFT JOIN repair_parts rp ON i2.kind = 'repair_part' AND rp.id = i2.item_id
               WHERE i2.held_invoice_id = h.id AND i2.dropped_at IS NULL
                 AND i2.unit_price <> COALESCE(dv.expected_price, ac.sell_price, rp.sell_price, i2.unit_price)
             ) AS price_changed
      FROM held_invoices h
      WHERE ${where.join(' AND ')}
      ORDER BY h.id DESC LIMIT 300
    `).all(args);

    const counts = { open: 0, claimed: 0, purchase: 0 };
    for (const c of conn.prepare(
      `SELECT kind, status, COUNT(*) AS n FROM held_invoices
       WHERE branch_id = ? AND status IN ('open','claimed') GROUP BY kind, status`
    ).all(currentBranch())) {
      if (c.kind === 'purchase') counts.purchase = (counts.purchase || 0) + c.n;
      else counts[c.status] = c.n;
    }

    return { rows, counts };
  }

  /** GET /held-invoices/:id — `getHeldDetail`: `{ok, held, lines, events}`. */
  function heldInvoiceDetail(id) {
    const held = conn.prepare('SELECT * FROM held_invoices WHERE id = ? AND branch_id = ?')
      .get(Number(id), currentBranch());
    if (!held) return null;
    const lines = conn.prepare('SELECT * FROM held_invoice_items WHERE held_invoice_id = ? ORDER BY id').all(Number(id));
    const events = conn.prepare('SELECT * FROM held_invoice_events WHERE held_invoice_id = ? ORDER BY id').all(Number(id));
    return { ok: true, held, lines, events };
  }

  // ── النواقص — db.js:2028 و2064 و29460 ───────────────────────────
  /**
   * `shortageSummary` — db.js:2028: عدّاد النواقص لكل نوع.
   * «ناقص» = الكمية صفر (out) أو أقل من/تساوي الحد الأدنى (low).
   * كل الأعداد من `SELECT COUNT`، والمجموع من SQL.
   */
  function shortageSummary() {
    const me = currentBranch();
    // نفس تعريفات النقص المستخدمة في القائمة (`ACC_SHORT_BASE` · `ACC_OUT` …)
    // — لو كُتب الشرط هنا مرة أخرى لافترق الرقم عن الصفوف بعد أول تعديل.
    const row = conn.prepare(`
      SELECT
        (SELECT COUNT(*) FROM accessories WHERE branch_id = @me AND ${ACC_SHORT_BASE()} AND ${ACC_OUT()}) AS acc_out,
        (SELECT COUNT(*) FROM accessories WHERE branch_id = @me AND ${ACC_SHORT_BASE()} AND ${ACC_LOW()}) AS acc_low,
        (SELECT COUNT(*) FROM repair_parts WHERE branch_id = @me AND ${PART_ACTIVE()} AND ${PART_OUT()}) AS part_out,
        (SELECT COUNT(*) FROM repair_parts WHERE branch_id = @me AND ${PART_ACTIVE()} AND ${PART_LOW()}) AS part_low
    `).get({ me });

    // الأجهزة من `deviceStockStatus` لا من عمود كمية غير موجود: «نقص الجهاز»
    // يُقاس بعدد الوحدات المتاحة لكل صنف له حد أدنى مخزَّن (`deviceMinStock`).
    const dev = deviceStockStatus(conn, me);

    const out = {
      accessories: { out: row.acc_out, low: row.acc_low },
      repair_parts: { out: row.part_out, low: row.part_low },
      devices: { out: dev.out_count, low: dev.low_count },
    };
    out.total = row.acc_out + row.acc_low + row.part_out + row.part_low + dev.out_count + dev.low_count;
    return out;
  }

  /** موردو فرع الجهاز النشطون — `ownBranchSuppliers` عندهم (db.js:2046). */
  function ownBranchSuppliers() {
    return conn.prepare(
      `SELECT id, name, phone FROM suppliers
        WHERE branch_id = ? AND COALESCE(is_active, 1) = 1 AND deleted_at IS NULL ORDER BY name`
    ).all(currentBranch()).map((r) => Object.assign(r, { phone_ok: phoneOk(conn, r.phone) }));
  }

  /**
   * GET /shortages — db.js:29460 (والملخص `shortages/summary`).
   * الشكل: `{items[], suppliers[], counts, can_see_cost}`.
   *
   * كل البنود من `shortageItems` — نفس ما يناديه مسار البحث بالكتالوج.
   * `last_cost` و`supplier` حقيقيان الآن (آخر شراء)، لا `null`: طلب التوريد
   * يُرسَل لمورّد بسعر، و`null` فيهما يجعل الشاشة تُرسل طلبًا بلا مورد.
   */
  function shortages(url, canSeeCost) {
    const kind = url.searchParams.get('kind') || 'all';
    const q = String(url.searchParams.get('q') || '').trim();

    let items = shortageItems(conn, { kind, q });
    if (!canSeeCost) items = stripCosts(items);

    return {
      items,
      suppliers: ownBranchSuppliers(),
      counts: shortageSummary(),
      can_see_cost: Boolean(canSeeCost),
    };
  }

  /**
   * GET /old-returns-status — db.js:31830.
   *
   * التفصيل (مصدر المستخدمين، والنطاق) في `backend/old-returns.js` — هنا
   * استدعاء فقط، حتى تكون القراءة والكتابة على نفس التعريف (`RETURN_REFS`)
   * ونفس الفرع، فلا تعدّ الشاشة ما لا يُصلحه الزر.
   */
  function oldReturnsStatus(_url) {
    return oldReturnsStatusFrom(conn, currentBranch());
  }

  /** GET /branches/current — db.js:14936: `{branchId, branch}`. */
  function currentBranchInfo() {    const id = currentBranch();
    return { branchId: id, branch: conn.prepare('SELECT * FROM branches WHERE id = ?').get(id) || null };
  }

  /**
   * GET /clients/top — db.js:12640.
   * الشكل: `{clients:[{id,name,phone,total_spent,deals_count,balance,last_activity}]}`،
   * والعميل بلا أي شراء يُستبعد كما عندهم (لا نملأ القائمة أصفارًا).
   */
  function topClients(url) {
    const limit = Math.min(20, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || 5));

    const TOTAL_SQL = `(
      COALESCE((SELECT SUM(s.sell_price - s.discount + COALESCE(s.extra_fees, 0))
                FROM sales s WHERE s.client_id = c.id AND s.status = 'completed'), 0)
    + COALESCE((SELECT SUM(am.total_price) FROM accessory_movements am
                WHERE am.client_id = c.id AND am.type = 'sale'
                  AND (am.status IS NULL OR am.status != 'returned')), 0)
    + COALESCE((SELECT SUM(rps.total_price) FROM repair_parts_pos_sales rps
                WHERE rps.client_id = c.id
                  AND (rps.status IS NULL OR rps.status != 'returned')), 0)
    + COALESCE((SELECT SUM(COALESCE(rt.total_cost, rt.package_price, 0))
                FROM repair_tickets rt WHERE rt.client_id = c.id
                  AND rt.status NOT IN ('cancelled', 'refunded')), 0)
    )`;

    const COUNT_SQL = `(
      COALESCE((SELECT COUNT(*) FROM sales s WHERE s.client_id = c.id AND s.status = 'completed'), 0)
    + COALESCE((SELECT COUNT(*) FROM accessory_movements am WHERE am.client_id = c.id
                AND am.type = 'sale' AND (am.status IS NULL OR am.status != 'returned')), 0)
    + COALESCE((SELECT COUNT(*) FROM repair_parts_pos_sales rps WHERE rps.client_id = c.id
                AND (rps.status IS NULL OR rps.status != 'returned')), 0)
    + COALESCE((SELECT COUNT(*) FROM repair_tickets rt WHERE rt.client_id = c.id
                AND rt.status NOT IN ('cancelled', 'refunded')), 0)
    )`;

    const dp = Number(readSetting('decimal_places') || 2);
    const rows = conn.prepare(`
      SELECT c.id, c.name, c.phone,
             ROUND(${TOTAL_SQL}, ${dp}) AS total_spent,
             ${COUNT_SQL} AS deals_count,
             ROUND(${clientBalanceSQL('c')}, ${dp}) AS balance,
             COALESCE(c.last_visit, (SELECT MAX(s2.created_at) FROM sales s2 WHERE s2.client_id = c.id)) AS last_activity
      FROM clients c
      WHERE c.is_active = 1 AND ${scope('c', url)}
      ORDER BY total_spent DESC, deals_count DESC
      LIMIT ?
    `).all(limit);

    return { clients: rows.filter((r) => Number(r.total_spent) > 0) };
  }

  /**
   * GET /repairs/kpis — db.js:33999.
   * الشكل: `{revenue, parts_cost, damaged_parts_loss, net_profit,
   * repair_expenses, net_after_expenses, tickets_count, open_tickets,
   * ready_tickets}` (+ `tickets` مع `?detail=1`).
   * `net_profit` و`net_after_expenses` كانا طرحًا في JS عندهم؛ هنا في SQL.
   */
  function repairsKpis(url) {
    // تحقق الشكل فقط كما عندهم (db.js:34058): تاريخ مستحيل مثل 2026-02-30 يمرّ.
    const fromParam = url.searchParams.get('from');
    const toParam = url.searchParams.get('to');
    if (fromParam && !/^\d{4}-\d{2}-\d{2}$/.test(fromParam)) {
      return { __status: 400, error: 'تنسيق تاريخ البداية غير صحيح. استخدم YYYY-MM-DD' };
    }
    if (toParam && !/^\d{4}-\d{2}-\d{2}$/.test(toParam)) {
      return { __status: 400, error: 'تنسيق تاريخ النهاية غير صحيح. استخدم YYYY-MM-DD' };
    }
    const today = conn.prepare("SELECT date('now','localtime') AS d").get().d;
    const fromDay = fromParam || today;
    const toDay = toParam || today;
    const toNext = conn.prepare("SELECT date(?, '+1 day') AS d").get(toDay).d;
    const args = { fromDay, toNext };

    const row = conn.prepare(`
      WITH paid AS (
        SELECT ticket_id, SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END) AS total
        FROM repair_payments
        WHERE ${scope('', url)} AND created_at >= @fromDay AND created_at < @toNext
        GROUP BY ticket_id
      ),
      parts AS (
        SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) AS cost,
               COALESCE(SUM(CASE WHEN rtp.status = 'damaged' THEN rtp.qty * rtp.unit_cost ELSE 0 END), 0) AS damaged
        FROM repair_ticket_parts rtp
        WHERE rtp.status IN ('consumed', 'deducted', 'damaged')
          AND rtp.ticket_id IN (SELECT ticket_id FROM paid)
      ),
      opex AS (
        SELECT COALESCE(SUM(st.amount), 0) AS v FROM safe_transactions st
        WHERE st.deleted_at IS NULL AND ${scope('st', url)}
          AND st.type IN ('expense', 'withdrawal')
          AND st.sub_type IN ('repair_shift_expense', 'repair_tech_commission')
          AND NOT ${ownerWithdrawalWhere('st')}
          AND st.created_at >= @fromDay AND st.created_at < @toNext
      ),
      tickets AS (
        SELECT COUNT(*) AS n FROM repair_tickets
        WHERE ${scope('', url)} AND status NOT IN ('delivered', 'cancelled', 'canceled')
      ),
      ready AS (
        SELECT COUNT(*) AS n FROM repair_tickets WHERE ${scope('', url)} AND status = 'ready'
      )
      SELECT
        (SELECT COALESCE(SUM(total), 0) FROM paid) AS revenue,
        parts.cost AS parts_cost,
        parts.damaged AS damaged_parts_loss,
        ((SELECT COALESCE(SUM(total), 0) FROM paid) - parts.cost) AS net_profit,
        opex.v AS repair_expenses,
        (((SELECT COALESCE(SUM(total), 0) FROM paid) - parts.cost) - opex.v) AS net_after_expenses,
        (SELECT COUNT(*) FROM paid) AS tickets_count,
        tickets.n AS open_tickets,
        ready.n AS ready_tickets
      FROM parts, opex, tickets, ready
    `).get(args);

    // 🔍 detail=1 — صفوف لكل تذكرة (db.js:34145)، بنفس نطاق الدفعات.
    if (url.searchParams.get('detail') === '1') {
      row.tickets = conn.prepare(`
        SELECT rt.id, rt.ticket_no, rt.customer_name, rt.status,
               rt.device_brand, rt.device_model, rt.device_category,
               COALESCE(SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END), 0) as collected,
               COUNT(rp.id) as payments_count,
               COALESCE((SELECT SUM(rtp.qty * rtp.unit_cost) FROM repair_ticket_parts rtp
                         WHERE rtp.ticket_id = rt.id AND rtp.status IN ('consumed','deducted','damaged')), 0) as parts_cost
        FROM repair_payments rp
        JOIN repair_tickets rt ON rt.id = rp.ticket_id
        WHERE ${scope('rp', url)} AND rp.created_at >= @fromDay AND rp.created_at < @toNext
        GROUP BY rt.id
        ORDER BY collected DESC
      `).all(args).map((r) => ({
        ...r,
        device: [r.device_brand, r.device_model].filter(Boolean).join(' ') || r.device_category || '',
        profit: (r.collected || 0) - (r.parts_cost || 0),
      }));
    }

    return row;
  }

  // ══════════════════════════════════════════════════════════════════
  // المرحلة 15 — S1: شاشة التقارير. كل دالة هنا منقولة من معالج عندهم
  // (السطر فوقها)، والمال كله في SQL.
  // ══════════════════════════════════════════════════════════════════

  /** خانات الفلوس — `moneyDp()` عندهم، ومصدرها إعدادنا نفسه. */
  const dp = () => Number(readSetting('decimal_places') || 2);

  /** شرط تاريخ على عمود — `dateRangeSargable` مبنية على `date()` هنا. */
  function dateWhere(col, from, to, args) {
    let w = '';
    if (from) { w += ` AND date(${col}) >= date(?)`; args.push(from); }
    if (to) { w += ` AND date(${col}) <= date(?)`; args.push(to); }
    return w;
  }

  /** تطبيع عربي للبحث — `arNormSQL` (db.js) مختصرة إلى الحروف الفارقة.
   *  الطرفان يُطبَّعان: العمود في SQL وعبارة البحث في JS بنفس الحروف،
   *  وإلا «مورد الجودة» لا يطابق «مورد الجوده» المطبَّعة فيختفي المورد. */
  const arNormSQL = (col) =>
    `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col},'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه'),'ى','ي')`;
  const arNorm = (v) => String(v == null ? '' : v)
    .replace(/أ/g, 'ا').replace(/إ/g, 'ا').replace(/آ/g, 'ا')
    .replace(/ة/g, 'ه').replace(/ى/g, 'ي');

  // ── safe-balance — db.js:19498 ─────────────────────────────────
  // الشكل: {balance, deposits, withdrawals, expenses, netFlow, expense_keys,
  //         owner_withdrawal_keys, today:{in,out,expenses,net,count}, wallets}
  function safeBalanceFull(url) {
    // الأصل (db.js:19511-19534) ينشئ المحافظ الافتراضية الناقصة لفرع
    // الجهاز عند قراءة الرصيد — قراءة تكتب، لكنها عقد الشاشة عند فرع جديد.
    try {
      const defaults = [
        ['cash', 'كاش سائل - افتراضي'],
        ['mobile_wallet', 'محفظة إلكترونية - افتراضي'],
        ['bank', 'حساب بنكي - افتراضي'],
      ];
      for (const [type, name] of defaults) {
        const exists = conn.prepare(
          'SELECT id FROM payment_wallets WHERE type = ? AND is_default = 1 AND branch_id = ?'
        ).get(type, currentBranch());
        if (!exists) {
          conn.prepare(
            'INSERT INTO payment_wallets (name, type, is_default, is_active, branch_id) VALUES (?, ?, 1, 1, ?)'
          ).run(name, type, currentBranch());
        }
      }
    } catch (_e) { /* كما عندهم: فشل الإنشاء لا يمنع قراءة الرصيد */ }

    const row = conn.prepare(`
      SELECT ${safeFlowSelect('st')}
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${scope('st', url)}
    `).get() || {};
    const today = conn.prepare(`
      SELECT ${safeFlowSelect('st')}
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${scope('st', url)}
        AND date(st.created_at) = date('now','localtime')
    `).get() || {};

    const expenseKeys = conn.prepare('SELECT name FROM expense_categories').all().map((r) => String(r.name).trim());

    return {
      balance: row.net,
      deposits: row.flow_in,
      withdrawals: row.flow_out,
      expenses: row.expenses,
      netFlow: row.net,
      expense_keys: Array.from(new Set([...EXPENSE_KEYS, ...expenseKeys])),
      owner_withdrawal_keys: OWNER_WITHDRAWAL_KEYS,
      today: {
        in: today.flow_in, out: today.flow_out, expenses: today.expenses,
        net: today.net, count: today.tx_count,
      },
      wallets: safeWalletBalances(url),
    };
  }

  // ── cash-balance — db.js:19575 ────────────────────────────────
  // درج الكاش: حركات المستخدم منذ آخر تقفيلة **له** (نافذة زمنية، لا shift_id:
  // البيانات القديمة shift_id فيها NULL حتى للشفتات المقفولة).
  function cashBalance(url, session) {
    const raw = url.searchParams.get('user_id');
    const target = (raw != null && raw !== '') ? Number(raw) : (session ? Number(session.userId) : null);

    if (target != null) {
      const last = conn.prepare(
        'SELECT MAX(closed_at) AS t FROM shift_closings WHERE branch_id = ? AND user_id = ?'
      ).get(currentBranch(), target);
      let q = `SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) AS balance
               FROM cash_ledger WHERE branch_id = ? AND user_id = ?`;
      const args = [currentBranch(), target];
      if (last && last.t) { q += ' AND datetime(created_at) > datetime(?)'; args.push(last.t); }
      const r = conn.prepare(q).get(...args) || {};
      return { balance: r.balance || 0, scope: 'user', user_id: target };
    }

    const last = conn.prepare(
      'SELECT MAX(closed_at) AS t FROM shift_closings WHERE branch_id = ?'
    ).get(currentBranch());
    let q = `SELECT COALESCE(SUM(CASE kind WHEN 'in' THEN amount ELSE -amount END), 0) AS balance
             FROM cash_ledger WHERE branch_id = ?`;
    const args = [currentBranch()];
    if (last && last.t) { q += ' AND datetime(created_at) > datetime(?)'; args.push(last.t); }
    const r = conn.prepare(q).get(...args) || {};
    return { balance: r.balance || 0, scope: 'system' };
  }

  // ── sales-return-fees — db.js:6385 ────────────────────────────
  function salesReturnFees(url) {
    // Batch18 (db.js:6405): stats.isoDate fallback — invalid/datetime
    // params mean the full range, not date(x)=NULL empty; roundMoney.
    const iso = (v, fb) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fb);
    const range = { from: iso(url.searchParams.get('from'), '1970-01-01'),
      to: iso(url.searchParams.get('to'), '2999-12-31') };
    const scale = 10 ** dp();
    const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
    const one = (sql) => { try { return Number(conn.prepare(sql).get(range)?.v || 0); } catch (_e) { return 0; } };
    const dr = (col) => `${col} >= date(@from) AND ${col} < date(@to, '+1 day')`;
    return {
      devices: r2(one(`SELECT COALESCE(SUM(COALESCE(s.return_fee,0)),0) v FROM sales s
        WHERE ${scope('s', url)} AND s.status = 'returned' AND ${dr('s.created_at')}`)),
      accessories_full: r2(one(`SELECT COALESCE(SUM(COALESCE(am.return_fee,0)),0) v FROM accessory_movements am
        WHERE ${scope('am', url)} AND am.type = 'sale' AND am.status = 'returned' AND ${dr('am.created_at')}`)),
      parts_full: r2(one(`SELECT COALESCE(SUM(COALESCE(rps.return_fee,0)),0) v FROM repair_parts_pos_sales rps
        WHERE ${scope('rps', url)} AND rps.status = 'returned' AND ${dr('rps.created_at')}`)),
    };
  }

  // ── money-transfers-summary — db.js:28157 ─────────────────────
  function moneyTransfersSummary(url) {
    const args = [];
    let w = '';
    w += dateWhere('created_at', url.searchParams.get('from'), url.searchParams.get('to'), args);
    const uid = url.searchParams.get('user_id');
    if (uid) { w += ' AND user_id = ?'; args.push(uid); }
    return conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(commission), 0) AS total_commission,
             COALESCE(SUM(transfer_amount), 0) AS total_amount
      FROM money_transfers
      WHERE ${scope('', url)}${w}
    `).get(...args);
  }

  // ── dashboard-extra-profits — db.js:32243 ─────────────────────
  function dashboardExtraProfits(url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const a1 = []; const a2 = [];
    const row = conn.prepare(`
      SELECT
        (SELECT COALESCE(SUM(amount), 0) FROM cash_ledger
          WHERE ${scope('', url)} AND ref LIKE 'money_transfer_commission_%' AND kind = 'in'
          ${dateWhere('created_at', from, to, a1)}) AS commissions,
        (SELECT COALESCE(SUM(amount), 0) FROM safe_transactions
          WHERE deleted_at IS NULL AND ${scope('', url)} AND type = 'deposit' AND category = 'ربح صافي'
          ${dateWhere('created_at', from, to, a2)}) AS extra_profits
    `).get(...a1, ...a2);
    // `total` عمود محسوب في SQL — لا جمع في JS.
    const total = conn.prepare('SELECT (? + ?) AS v').get(row.commissions, row.extra_profits).v;
    return { transfer_commissions: row.commissions, extra_profits: row.extra_profits, total };
  }

  // ── suppliers — db.js:14104 ───────────────────────────────────
  function suppliers(url) {
    const id = url.searchParams.get('id');
    const SB = `ROUND(${supplierBalanceSQL('s')}, ${dp()})`;
    if (id) {
      // المعرّف يُحوَّل خارج سطر الاستعلام: السطر الذي يسمّي `balance` لا يحوّل أرقامًا.
      const sid = Number(id);
      const row = conn.prepare(`SELECT s.*, ${SB} AS balance FROM suppliers s WHERE s.id = ?`).get(sid) || null;
      // Batch19 cluster C (PARTIAL-security): الأصل يقرأ أي مورد بالمعرّف
      // من أي فرع (db.js:14145). عندنا: المربوط/جهاز الفرع = فرعه فقط
      // (غياب كالمجهول)؛ إدارة جهاز HQ ترى أي فرع كما الأصل (إشراف).
      if (row && !canAccessBranch(row.branch_id)) return null;
      return row;
    }

    const q = String(url.searchParams.get('q') || '').trim();
    const lastTx = `COALESCE(
      (SELECT MAX(created_at) FROM purchases WHERE supplier_id = s.id),
      (SELECT MAX(created_at) FROM cash_ledger WHERE ref = 'supplier_payment_' || s.id),
      (SELECT MAX(created_at) FROM purchase_invoices WHERE supplier_id = s.id),
      (SELECT MAX(created_at) FROM supplier_transactions WHERE supplier_id = s.id),
      s.created_at)`;

    // الشروط تُبنى قائمةً صريحة لا بقطع نصّ الاستعلام: `SB` نفسها تحتوي
    // `WHERE` داخل استعلام فرعي، فالقطع عند أول `WHERE` كان يقصّ في وسطها.
    const conds = [supplierLiveWhere('s'), scope('s', url)];
    const args = {};

    if (q) {
      conds.push(`(${arNormSQL('s.name')} LIKE @qn OR s.phone LIKE @q)`);
      args.qn = `%${arNorm(q)}%`;
      args.q = `%${q}%`;
    }

    const filter = url.searchParams.get('filter');
    if (filter === 'debt') conds.push(`${SB} > 0`);
    else if (filter === 'credit') conds.push(`${SB} < 0`);
    else if (filter === 'zero') conds.push(`${SB} = 0`);
    else if (filter === 'new') conds.push(`s.created_at >= datetime('now','localtime','-30 days')`);
    else if (filter === 'late') conds.push(`${SB} > 0`, `${lastTx} < datetime('now','localtime','-30 days')`);

    const where = conds.join(' AND ');
    const sql = `
      SELECT s.id, s.name, s.phone, s.address, ${SB} AS balance, s.notes, s.created_at,
             COALESCE(s.opening_balance, 0) AS opening_balance, ${lastTx} AS last_transaction
      FROM suppliers s
      WHERE ${where}`;

    const sortMap = { id: 's.id', name: 's.name', balance: 'balance', date: 'last_transaction' };
    const sortCol = sortMap[url.searchParams.get('sort')] || 's.id';
    const sortDir = String(url.searchParams.get('dir') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';

    const page = url.searchParams.get('page');
    if (!page) return conn.prepare(`${sql} ORDER BY ${sortCol} ${sortDir} LIMIT 500`).all(args);

    // `paginate` عندهم (db/context.js:239): pageSize بين 10 و200 حتمًا.
    const pageSize = Math.min(200, Math.max(10, parseInt(url.searchParams.get('pageSize'), 10) || 50));
    const pageNo = Math.max(1, parseInt(page, 10) || 1);

    // العدّ والإجماليات من نفس الشرط — وعدد الصفحات يُحسب في SQL لا في JS.
    // `args` هنا بلا limit/offset لأن `node:sqlite` يرفض وسيطًا مسمّى زائدًا.
    const statRow = conn.prepare(`
      SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN bal > 0 THEN bal ELSE 0 END), 0) AS total_debt,
             COALESCE(SUM(CASE WHEN bal < 0 THEN -bal ELSE 0 END), 0) AS total_credit,
             CAST((COUNT(*) + @pageSize - 1) / @pageSize AS INTEGER) AS total_pages
      FROM (SELECT ${SB} AS bal FROM suppliers s WHERE ${where})`)
      .get(Object.assign({}, args, { pageSize }));

    args.limit = pageSize;
    args.offset = (pageNo - 1) * pageSize;

    const data = conn.prepare(`${sql} ORDER BY ${sortCol} ${sortDir} LIMIT @limit OFFSET @offset`).all(args);
    const total = statRow.total || 0;
    const totalPages = statRow.total_pages > 0 ? statRow.total_pages : 1;
    return {
      data,
      pagination: {
        page: pageNo, pageSize, total, totalPages,
        hasNext: pageNo < totalPages,
        hasPrev: pageNo > 1,
      },
      stats: {
        total_suppliers: total,
        total_debt: statRow.total_debt || 0,
        total_credit: statRow.total_credit || 0,
      },
    };
  }

  // ── supplier-transactions — db.js:14608 ───────────────────────
  function supplierTransactions(url) {
    const supplierId = url.searchParams.get('supplier_id');
    // `dateParam` عندهم (db/context.js:228): شكل غير YYYY-MM-DD[THH:MM[:SS]]
    // يرجّع 400 قبل أي SQL — كان يمرّ هنا فيرجّع قائمة فارغة بصمت.
    const dateParam = (v) => {
      if (v === null || v === undefined) return null;
      const t = String(v).trim();
      if (!t) return null;
      return /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/.test(t) ? t : false;
    };
    const from = dateParam(url.searchParams.get('from'));
    const to = dateParam(url.searchParams.get('to'));
    if (from === false || to === false) {
      return { __status: 400, error: 'صيغة التاريخ غير صحيحة (المتوقع YYYY-MM-DD)' };
    }

    if (!supplierId) {
      const args = [];
      const w = dateWhere('st.created_at', from, to, args);
      return conn.prepare(`
        SELECT st.*, s.name AS supplier_name, s.phone AS supplier_phone
        FROM supplier_transactions st
        LEFT JOIN suppliers s ON s.id = st.supplier_id
        WHERE ${scope('st', url)}${w}
        ORDER BY st.created_at DESC
      `).all(...args);
    }

    const supplier = conn.prepare('SELECT * FROM suppliers WHERE id = ?').get(Number(supplierId));
    if (!supplier) return { __status: 404, error: 'المورد غير موجود' };

    const a1 = [];
    const w1 = dateWhere('p.created_at', from, to, a1);
    const oldPurchases = conn.prepare(`
      SELECT 'p_' || p.id AS id, 'purchase' AS type, p.total_cost AS amount,
             0 AS balance_before, 0 AS balance_after, p.created_at,
             'توريد جهاز: ' || COALESCE(p.device_type,'') || ' ' || COALESCE(p.device_model,'') AS notes
      FROM purchases p
      WHERE ${scope('p', url)} AND p.supplier_id = ?${w1}
        AND NOT EXISTS (SELECT 1 FROM supplier_transactions t
                        WHERE t.reference_type = 'purchase' AND t.reference_id = p.id AND t.type = 'purchase')
    `).all(Number(supplierId), ...a1);

    const a2 = [];
    const w2 = dateWhere('created_at', from, to, a2);
    const tx = conn.prepare(`
      SELECT 'st_' || id AS id, type, amount, balance_before, balance_after,
             payment_method, created_at, notes
      FROM supplier_transactions
      WHERE ${scope('', url)} AND supplier_id = ?${w2}
      ORDER BY created_at DESC
    `).all(Number(supplierId), ...a2);

    const all = [...oldPurchases, ...tx].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    // الملخص — نفس الأرقام التي يحسبها معالجهم، في SQL على نفس الصفوف.
    const summary = conn.prepare(`
      WITH t AS (
        SELECT type, amount FROM supplier_transactions WHERE ${scope('', url)} AND supplier_id = ?${w2}
      ), old AS (
        SELECT p.total_cost AS amount FROM purchases p
        WHERE ${scope('p', url)} AND p.supplier_id = ?${w1}
          AND NOT EXISTS (SELECT 1 FROM supplier_transactions st2
                          WHERE st2.reference_type = 'purchase' AND st2.reference_id = p.id AND st2.type = 'purchase')
      )
      SELECT
        ((SELECT COALESCE(SUM(amount),0) FROM old)
         + (SELECT COALESCE(SUM(amount),0) FROM t WHERE type = 'purchase')) AS total_purchases,
        (SELECT COALESCE(SUM(ABS(amount)),0) FROM t WHERE type = 'payment') AS total_payments,
        (SELECT COALESCE(SUM(ABS(amount)),0) FROM t WHERE type = 'return') AS total_returns,
        (SELECT COALESCE(SUM(amount),0) FROM t WHERE type = 'adjustment') AS total_adjustments,
        -- عندهم current_balance هو المخزّن نفسه (parseFloat(supplier.balance))،
        -- لا المشتق: المشتق بلا نطاق فرع فيعدّ قيود فرع آخر على نفس المورد.
        COALESCE(s.balance, 0) AS current_balance,
        COALESCE(s.opening_balance, 0) AS opening_balance
      FROM suppliers s WHERE s.id = ?
    `).get(Number(supplierId), ...a2, Number(supplierId), ...a1, Number(supplierId));

    return { supplier, transactions: all, summary };
  }

  // ── product-search — db.js:10748 ──────────────────────────────
  function productSearch(url) {
    const q = String(url.searchParams.get('q') || '').trim();
    if (q.length < 2) return { devices: [], accessories: [] };
    const like = `%${q}%`;
    return {
      devices: conn.prepare(`
        SELECT id, type, model, storage, color, imei1, imei2, short_code, status, created_at
        FROM devices WHERE ${scope('', url)}
          AND (imei1 LIKE @like OR imei2 LIKE @like OR COALESCE(short_code,'') LIKE @like
               OR model LIKE @like OR type LIKE @like)
        ORDER BY id DESC LIMIT 10`).all({ like }),
      accessories: conn.prepare(`
        SELECT id, name, brand, barcode, sku, short_code, quantity, status, created_at
        FROM accessories WHERE ${scope('', url)}
          AND (name LIKE @like OR COALESCE(barcode,'') LIKE @like
               OR COALESCE(sku,'') LIKE @like OR COALESCE(short_code,'') LIKE @like)
        ORDER BY id DESC LIMIT 10`).all({ like }),
      repair_parts: conn.prepare(`
        SELECT id, name, category, sku, barcode, color, qty, unit_cost, sell_price, created_at
        FROM repair_parts WHERE ${scope('', url)}
          AND (name LIKE @like OR COALESCE(barcode,'') LIKE @like
               OR COALESCE(sku,'') LIKE @like OR COALESCE(category,'') LIKE @like)
        ORDER BY id DESC LIMIT 10`).all({ like }),
    };
  }

  // ── damaged-items — db.js:5545 ────────────────────────────────
  function damagedItems(url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const type = url.searchParams.get('type');
    const args = [];
    let w = ` WHERE ${scope('d', url)}`;
    w += dateWhere('d.created_at', from, to, args);
    if (type && type !== 'all') { w += ' AND d.item_type = ?'; args.push(type); }

    const items = conn.prepare(`
      SELECT d.*, w2.name AS warehouse_name
      FROM damaged_items d
      LEFT JOIN warehouses w2 ON w2.id = d.warehouse_id AND ${scope('w2', url)}
      ${w}
      ORDER BY d.created_at DESC
    `).all(...args);

    // المجاميع في SQL على نفس الشرط — لا جمع في JS. by_type عندهم
    // ديناميكي: أي item_type غريب يظهر بمفتاحه (db.js:5583).
    const totals = conn.prepare(`
      SELECT COUNT(*) AS count,
             COALESCE(SUM(d.qty), 0) AS total_qty,
             COALESCE(SUM(d.total_loss), 0) AS total_loss
      FROM damaged_items d ${w}
    `).get(...args);
    const byType = { device: 0, accessory: 0, repair_part: 0 };
    for (const r of conn.prepare(`
      SELECT d.item_type AS t, COALESCE(SUM(d.total_loss), 0) AS v
      FROM damaged_items d ${w} GROUP BY d.item_type`).all(...args)) {
      byType[r.t] = r.v;
    }

    return {
      items,
      total_loss: totals.total_loss,
      by_type: byType,
      count: totals.count,
      total_qty: totals.total_qty,
    };
  }

  // ── warehouse-items — db.js:30350 (4.3.1) ─────────────────────
  // الأصل يتجاهل ?warehouse_id هنا (الفلترة بالمسار /:id فقط).
  // 🔒 أسماء المخزن/المورد مربوطة بنطاق الرؤية: صفّنا بمخزن أو مورد
  // فرع آخر لا يكشف اسمه (الأصل يكشفه — PARTIAL أمني مقصود).
  function warehouseItems(url) {
    return {
      items: conn.prepare(`
        SELECT wi.*, w2.name AS warehouse_name, s.name AS supplier_name,
          CASE WHEN wi.quantity <= 0 THEN 'نفذت الكمية'
               WHEN wi.quantity <= wi.min_stock THEN 'كمية قليلة'
               ELSE 'متوفر' END AS stock_status,
          (wi.sell_price - wi.purchase_price) AS profit_per_unit,
          (wi.quantity * wi.sell_price) AS total_value
        FROM warehouse_items wi
        LEFT JOIN warehouses w2 ON wi.warehouse_id = w2.id AND ${scope('w2', url)}
        LEFT JOIN suppliers s ON wi.supplier_id = s.id AND ${scope('s', url)}
        WHERE ${scope('wi', url)} AND wi.is_active = 1
        ORDER BY wi.created_at DESC
      `).all(),
    };
  }

  // ── accessory-purchases — db.js:29748 ─────────────────────────
  function accessoryPurchases(url) {
    const args = [];
    const w = dateWhere('am.created_at', url.searchParams.get('from'), url.searchParams.get('to'), args);
    return conn.prepare(`
      SELECT am.id, am.accessory_id, am.type, am.quantity,
             am.unit_price AS unit_cost, am.total_price,
             (am.quantity * COALESCE(am.unit_price, 0)) AS total_cost,
             am.notes AS note, am.created_at,
             a.name AS accessory_name, a.category, a.barcode,
             am.supplier_id, am.reference_type, am.reference_id, s.name AS supplier_name
      FROM accessory_movements am
      JOIN accessories a ON am.accessory_id = a.id
      LEFT JOIN suppliers s ON s.id = am.supplier_id
      WHERE ${scope('am', url)} AND am.type = 'purchase' AND am.quantity > 0${w}
      ORDER BY am.created_at DESC
    `).all(...args);
  }

  // ── purchase-returns — db.js:10109 ────────────────────────────
  function purchaseReturns(url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const limit = (from || to) ? 100000 : 200;
    const a1 = [];
    const w1 = dateWhere('pr.created_at', from, to, a1);
    const a2 = [];
    const w2 = dateWhere('am.created_at', from, to, a2);

    const devices = conn.prepare(`
      SELECT pr.id, pr.purchase_id, pr.item_type, pr.return_reason, pr.refund_amount,
             pr.status, pr.created_at, p.device_type, p.device_model,
             p.device_storage AS storage, p.party_name, p.supplier_id,
             s.name AS supplier_name, d.imei1
      FROM purchase_returns pr
      LEFT JOIN purchases p ON p.id = pr.purchase_id
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN devices d ON d.id = p.device_id
      WHERE ${scope('pr', url)}${w1}
      ORDER BY pr.created_at DESC LIMIT ${limit}
    `).all(...a1);

    const accessories = conn.prepare(`
      SELECT am.id, am.accessory_id AS purchase_id, 'accessory' AS item_type,
             COALESCE(am.reason, am.notes) AS return_reason,
             ABS(am.total_price) AS refund_amount, 'completed' AS status, am.created_at,
             a.name AS accessory_name, a.name AS device_type, a.category AS device_model,
             s.name AS supplier_name, am.supplier_id, '' AS party_name, '' AS imei1,
             ABS(am.quantity) AS quantity, am.unit_price
      FROM accessory_movements am
      LEFT JOIN accessories a ON a.id = am.accessory_id
      LEFT JOIN suppliers s ON s.id = am.supplier_id
      WHERE ${scope('am', url)} AND am.type = 'return'
        AND (am.reference_type IN ('purchase_return','invoice_return','quick_return')
             OR am.notes LIKE '%مرتجع شراء%' OR am.notes LIKE '%مرتجع توريد%')${w2}
      ORDER BY am.created_at DESC LIMIT ${limit}
    `).all(...a2);

    return [...devices, ...accessories].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  // ── repair-parts-purchase-returns — db.js:10241 ───────────────
  function repairPartsPurchaseReturns() {
    return {
      success: true,
      data: conn.prepare(`
        SELECT rpm.id, rpm.part_id, ABS(rpm.qty) AS quantity, rpm.unit_cost,
               ABS(rpm.qty * rpm.unit_cost) AS total_price, rpm.note AS notes, rpm.created_at,
               rpm.reference_type, rpm.reference_id,
               rp.name AS part_name, rp.category, rp.sku,
               (SELECT st.supplier_id FROM supplier_transactions st
                 WHERE st.reference_type IN ('invoice_return','quick_return')
                   AND st.reference_id = rpm.reference_id ORDER BY st.id DESC LIMIT 1) AS supplier_id,
               (SELECT s.name FROM suppliers s WHERE s.id = (
                  SELECT st2.supplier_id FROM supplier_transactions st2
                   WHERE st2.reference_type IN ('invoice_return','quick_return')
                     AND st2.reference_id = rpm.reference_id ORDER BY st2.id DESC LIMIT 1)) AS supplier_name,
               CASE
                 WHEN rpm.note LIKE '%استرداد نقدي%' OR rpm.note LIKE '%refund_cash%' THEN 'استرداد نقدي'
                 WHEN rpm.note LIKE '%محفظة%' OR rpm.note LIKE '%refund_wallet%' THEN 'استرداد محفظة'
                 WHEN rpm.note LIKE '%بنك%' OR rpm.note LIKE '%refund_bank%' THEN 'استرداد بنكي'
                 WHEN rpm.note LIKE '%دائن%' OR rpm.note LIKE '%keep_credit%' THEN 'رصيد دائن'
                 ELSE 'خصم من الرصيد' END AS settlement_type,
               rpm.note AS return_reason,
               ABS(rpm.qty * rpm.unit_cost) AS refund_amount
        FROM repair_parts_movements rpm
        LEFT JOIN repair_parts rp ON rp.id = rpm.part_id
        WHERE ${scope('rpm', '')} AND rpm.type = 'out' AND rpm.qty < 0
          AND (rpm.note LIKE '%مرتجع%' OR rpm.note LIKE '%return%')
        ORDER BY rpm.created_at DESC LIMIT 500
      `).all(),
    };
  }

  // ── purchase-invoices — db.js:30382 ───────────────────────────
  function purchaseInvoices(url) {
    const args = [];
    let w = `WHERE ${scope('pi', url)}`;
    const type = url.searchParams.get('type');
    if (type === 'accessories') {
      w += ` AND EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.invoice_id = pi.id AND pii.accessory_id IS NOT NULL)
             AND NOT EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.invoice_id = pi.id AND pii.part_id IS NOT NULL)`;
    } else if (type === 'repair_parts') {
      w += ` AND EXISTS (SELECT 1 FROM purchase_invoice_items pii WHERE pii.invoice_id = pi.id AND pii.part_id IS NOT NULL)`;
    }
    // الأصل يقارن النص الخام بلا date() حول المعامل (db.js:30430):
    // date(pi.invoice_date) >= ? — فتاريخ بوقت أو غير صالح يتصرّف نصيًا.
    const piFrom = url.searchParams.get('from');
    const piTo = url.searchParams.get('to');
    if (piFrom) { w += ' AND date(pi.invoice_date) >= ?'; args.push(piFrom); }
    if (piTo) { w += ' AND date(pi.invoice_date) <= ?'; args.push(piTo); }
    const sup = url.searchParams.get('supplier_id');
    if (sup) { w += ' AND pi.supplier_id = ?'; args.push(sup); }

    return conn.prepare(`
      SELECT pi.*, s.name AS supplier_name, u.username AS created_by,
        (SELECT COUNT(*) FROM purchase_invoice_items WHERE invoice_id = pi.id) AS items_count,
        (SELECT COALESCE(SUM(COALESCE(total_price, quantity * unit_price)), 0)
           FROM purchase_invoice_items WHERE invoice_id = pi.id AND part_id IS NOT NULL) AS parts_items_total,
        (SELECT COALESCE(SUM(COALESCE(total_price, quantity * unit_price)), 0)
           FROM purchase_invoice_items WHERE invoice_id = pi.id AND part_id IS NULL) AS accessory_items_total
      FROM purchase_invoices pi
      LEFT JOIN suppliers s ON pi.supplier_id = s.id
      LEFT JOIN auth_users u ON pi.user_id = u.id
      ${w}
      ORDER BY pi.created_at DESC
    `).all(...args);
  }

  // ── purchase-invoices/:id — db.js:30509 (4.3.1) ───────────────
  // عزل الفرع (قاعدة المستخدم 2026-12-15: لا نكرّر تسرّبًا بين الفروع):
  // الأصل يقيّد الأصناف بـ`branchScope('pii', url)` ولا يقيّد الترويسة،
  // فغير الرئيسي يقرأ ترويسة فاتورة فرع آخر (المورد والمجاميع).
  // هنا: غير الرئيسي + فاتورة فرع آخر = 404 «الفاتورة غير موجودة»
  // (نفس ردّ المفقودة، بلا ترويسة ولا أصناف). الرئيسي كما الأصل
  // بالحرف: إشراف على كل الفروع، والأصناف بنطاق العرض.
  function purchaseInvoice(id, url) {
    const invoice = conn.prepare(`
      SELECT pi.*, s.name AS supplier_name, u.username AS created_by
      FROM purchase_invoices pi
      LEFT JOIN suppliers s ON pi.supplier_id = s.id
      LEFT JOIN auth_users u ON pi.user_id = u.id
      WHERE pi.id = ?
    `).get(Number(id));
    if (!invoice) return { __status: 404, error: 'الفاتورة غير موجودة' };
    if (!isHq() && Number(invoice.branch_id) !== currentBranch()) {
      return { __status: 404, error: 'الفاتورة غير موجودة' };
    }

    const items = conn.prepare(`
      SELECT pii.*, a.name AS accessory_name, a.category, a.brand, a.barcode
      FROM purchase_invoice_items pii
      LEFT JOIN accessories a ON pii.accessory_id = a.id
      WHERE ${scope('pii', url)} AND pii.invoice_id = ?
      ORDER BY pii.id
    `).all(Number(id));

    return { invoice, items };
  }

  // ── partners — db.js:16417 ────────────────────────────────────
  function partners(url) {
    const id = url.searchParams.get('id');
    if (id) return conn.prepare('SELECT * FROM partners WHERE id = ?').get(Number(id)) || null;
    return conn.prepare('SELECT * FROM partners ORDER BY id DESC').all();
  }

  // ── partner-distributions — db.js:17480 ───────────────────────
  function partnerDistributions(url) {
    const args = {};
    let sql = `SELECT d.*, p.name AS partner_name
      FROM partner_profit_distributions d JOIN partners p ON d.partner_id = p.id WHERE 1=1`;
    const pid = url.searchParams.get('partner_id');
    if (pid) { sql += ' AND d.partner_id = @pid'; args.pid = Number(pid); }
    const month = url.searchParams.get('month');
    if (month) { sql += ' AND d.month = @month'; args.month = month; }
    const status = url.searchParams.get('status');
    if (status) { sql += ' AND d.status = @status'; args.status = status; }
    return conn.prepare(`${sql} ORDER BY d.month DESC, d.created_at DESC`).all(args);
  }

  // ══════════════════════════════════════════════════════════════════
  // S1 — بقية شاشة التقارير: التلخيصات، البيان، الفواتير، التواريخ، الشركاء.
  // كل مجموع في SQL. الشكل من معالجهم لا من تصميمنا.
  // ══════════════════════════════════════════════════════════════════

  /** تاريخ ISO أو الافتراضي — `stats.isoDate` عندهم. */
  const isoDay = (v, dflt) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : dflt);

  /** حصة الصنف غير المرتجعة — `unreturnedShareSQL` (db.js:963). */
  const unreturnedShareSQL = (a) =>
    `(1.0 - MIN(1.0, MAX(0, COALESCE(${a}.returned_quantity, 0)) * 1.0 / MAX(1, ABS(COALESCE(${a}.quantity, 1)))))`;

  // ── sales-general-stats — db.js:6419 (4.3.1) ──────────────────
  // الشكل: {count, qty, revenue, cost, profit, avg, returned_count,
  //         returned_value, return_fees, by_type:[{kind,…}], from, to}
  //
  // أربعة مصادر، كل واحد بشظية `statsSelect`، وتجميعهم بـ`finalize`/
  // `mergeStats` عندهم حرفيًا (db/stats.js): تقريب Math.round لخانات
  // العملة لكل مصدر وللمجموع (من الخام، لا من المقرّب)، والربح/المتوسط
  // من الإيراد المقرّب. التاريخ بـ`dateRangeSargable` حرفيًا (مقارنة
  // نصية نصف مفتوحة — صف بتاريخ مشوّه يُحسب كما عندهم)، وفرع الصيانة
  // بـ`date(...) BETWEEN @from AND @to` النصية. الباراميترات المكررة:
  // آخر قيمة تكسب (`Object.fromEntries`)، إلا branch_scope (أول قيمة،
  // داخل scope كما عندهم). by_type: إيراد تنازلي، والتعادل بترتيب
  // المصادر (device, accessory, repair_pos, repair) كما فرزهم المستقر.
  function salesGeneralStats(url) {
    const q = Object.fromEntries(url.searchParams.entries());
    const from = isoDay(q.from, '1970-01-01');
    const to = isoDay(q.to, '2999-12-31');
    const type = q.type && q.type !== 'all' ? q.type : '';
    const status = q.status || '';
    const term = String(q.search || '').trim();
    const like = `%${term}%`;

    const statusCond = (a) =>
      status === 'returned' ? ` AND ${a}.status = 'returned'`
        : status === 'completed' ? ` AND COALESCE(${a}.status,'') != 'returned'`
          : '';
    // «مرتجع» = الفترة بتاريخ الإرجاع — نفس سجل المبيعات بالحرف.
    const retDate = (a) => (status === 'returned' ? `COALESCE(${a}.returned_at, ${a}.created_at)` : `${a}.created_at`);
    // dateRangeSargable عندهم: col >= date(from) AND col < date(to,'+1 day')
    const sargable = (col) => `${col} >= date(?) AND ${col} < date(?, '+1 day')`;

    const ORDER = ['device', 'accessory', 'repair_pos', 'repair'];
    const parts = {};
    const zero = () => ({ count: 0, qty: 0, revenue: 0, cost: 0, returned_count: 0, returned_value: 0, return_fees: 0 });

    if (!type || type === 'device') {
      parts.device = conn.prepare(`SELECT ${statsSelect('devices')}
        FROM sales s LEFT JOIN devices d ON d.id = s.device_id
        WHERE ${scope('s', url)} AND ${sargable(retDate('s'))}${statusCond('s')}
        ${term ? `AND (COALESCE(d.model,'') LIKE ? OR COALESCE(d.type,'') LIKE ? OR COALESCE(s.customer_name,'') LIKE ? OR COALESCE(s.customer_phone,'') LIKE ?)` : ''}`
      ).get(from, to, ...(term ? [like, like, like, like] : []));
    } else parts.device = zero();

    if (!type || type === 'accessory') {
      parts.accessory = conn.prepare(`SELECT ${statsSelect('accessories')}
        FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id
        WHERE ${scope('am', url)} AND am.type = 'sale' AND ${sargable(retDate('am'))}${statusCond('am')}
        ${term ? `AND (COALESCE(a.name,'') LIKE ? OR COALESCE(a.category,'') LIKE ? OR COALESCE(am.client_name,'') LIKE ?)` : ''}`
      ).get(from, to, ...(term ? [like, like, like] : []));
    } else parts.accessory = zero();

    if (!type || type === 'repair_pos') {
      parts.repair_pos = conn.prepare(`SELECT ${statsSelect('repair_parts_pos')}
        FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id
        WHERE ${scope('rps', url)} AND ${sargable(retDate('rps'))}${statusCond('rps')}
        ${term ? `AND (COALESCE(rp.name,'') LIKE ? OR COALESCE(rp.category,'') LIKE ?)` : ''}`
      ).get(from, to, ...(term ? [like, like] : []));
    } else parts.repair_pos = zero();

    if (!type || type === 'repair') {
      parts.repair = conn.prepare(`SELECT ${statsSelect('repair_parts_ticket')}
        FROM repair_invoice_items rii
        JOIN repair_invoices ri ON rii.invoice_id = ri.id
        JOIN repair_tickets rt ON ri.ticket_id = rt.id
        LEFT JOIN repair_parts rp ON rp.id = rii.ref_id
        LEFT JOIN repair_parts_movements rpm ON rpm.part_id = rii.ref_id
          AND rpm.type = 'consume'
          AND rpm.note LIKE '%تذكرة #' || rt.ticket_no || '%'
        WHERE ${scope('rii', url)} AND rii.type = 'part'
          AND date(COALESCE(rt.delivered_at, ri.created_at)) BETWEEN ? AND ?
          ${status === 'returned' ? ' AND 1 = 0' : ''}
        ${term ? `AND (COALESCE(rii.name,'') LIKE ? OR COALESCE(rt.customer_name,'') LIKE ? OR COALESCE(rt.ticket_no,'') LIKE ?)` : ''}`
      ).get(from, to, ...(term ? [like, like, like] : []));
    } else parts.repair = zero();

    // finalize/mergeStats — db/stats.js حرفيًا (Math.round، لا EPSILON)
    const scale = 10 ** dp();
    const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
    const finalize = (row) => {
      const revenue = r2(row && row.revenue);
      const cost = r2(row && row.cost);
      const count = Number((row && row.count) || 0);
      return {
        count, qty: r2(row && row.qty), revenue, cost,
        profit: r2(revenue - cost), avg: count ? r2(revenue / count) : 0,
        returned_count: Number((row && row.returned_count) || 0),
        returned_value: r2(row && row.returned_value),
        return_fees: r2(row && row.return_fees),
      };
    };
    const merged = zero();
    for (const k of ORDER) {
      const v = parts[k] || {};
      for (const f of Object.keys(merged)) merged[f] += Number(v[f]) || 0;
    }
    const out = finalize(merged);
    out.by_type = ORDER
      .map((kind) => Object.assign({ kind }, finalize(parts[kind])))
      .filter((v) => v.count > 0 || v.returned_count > 0)
      .sort((a, b) => b.revenue - a.revenue);
    out.from = from;
    out.to = to;
    return out;
  }

  // ── profit-statement — db.js:17709 ────────────────────────────
  // البيان نفسه الذي تحسبه `statement.js` (منقولة من `computeProfitStatement`
  // و`db/stats.js`). لا إعادة حساب: الدالة تُنادى ولا تُنسخ.
  function profitStatement(url) {
    const today = conn.prepare("SELECT date('now','localtime') AS d").get().d;
    const from = isoDay(url.searchParams.get('from'), today);
    const to = isoDay(url.searchParams.get('to'), from);
    const stmt = computeStatement(conn, (a) => scope(a, url), from, to);
    delete stmt.gross_margin;
    return stmt;
  }

  // ── export-csv — db.js:17613 ──────────────────────────────────
  // الشكل: {csv, count, table} أو {csv:'', count:0, message}. بناء النص
  // ليس حسابًا؛ الأرقام تأتي من الصفوف كما هي.
  function exportCsv(url) {
    // آخر قيمة تكسب للباراميتر المكرر (`Object.fromEntries` عندهم)؛
    // branch_scope أول قيمة داخل scope كما عندهم.
    const q = Object.fromEntries(url.searchParams.entries());
    const table = String(q.table || '');
    const from = q.from;
    const to = q.to;

    const QUERIES = {
      sales: () => {
        let sql = `SELECT s.id, s.invoice_number, d.type, d.model, d.storage, s.sell_price, s.discount, s.paid_now,
                     s.customer_name, s.status, s.payment_method, s.created_at, s.username
                   FROM sales s LEFT JOIN devices d ON s.device_id = d.id WHERE ${scope('s', url)}`;
        const a = {};
        if (from) { sql += ' AND date(s.created_at) >= date(@from)'; a.from = from; }
        if (to) { sql += ' AND date(s.created_at) <= date(@to)'; a.to = to; }
        return { sql: `${sql} ORDER BY s.id DESC`, args: a };
      },
      clients: () => ({ sql: `SELECT id, name, phone, opening_balance, credit_limit, created_at FROM clients WHERE ${scope('', url)} ORDER BY name`, args: {} }),
      suppliers: () => ({ sql: `SELECT id, name, phone, balance, created_at FROM suppliers WHERE ${scope('', url)} ORDER BY name`, args: {} }),
      accessories: () => ({ sql: `SELECT id, name, category, barcode, purchase_price, sell_price, quantity, min_stock FROM accessories WHERE ${scope('', url)} ORDER BY name`, args: {} }),
      repair_tickets: () => {
        let sql = `SELECT id, ticket_no, customer_name, customer_phone, device_brand, device_model,
                     issue_description, status, total_cost, created_at, assigned_tech_name
                   FROM repair_tickets WHERE ${scope('', url)} AND 1=1`;
        const a = {};
        if (from) { sql += ' AND date(created_at) >= date(@from)'; a.from = from; }
        if (to) { sql += ' AND date(created_at) <= date(@to)'; a.to = to; }
        return { sql: `${sql} ORDER BY id DESC`, args: a };
      },
      cash_ledger: () => {
        let sql = `SELECT id, kind, amount, ref, note, wallet_type, username, created_at
                   FROM cash_ledger WHERE ${scope('', url)} AND 1=1`;
        const a = {};
        if (from) { sql += ' AND date(created_at) >= date(@from)'; a.from = from; }
        if (to) { sql += ' AND date(created_at) <= date(@to)'; a.to = to; }
        return { sql: `${sql} ORDER BY id DESC`, args: a };
      },
      purchases: () => {
        let sql = `SELECT p.id, d.type, d.model, p.total_cost, p.party_name, p.purchase_type, p.created_at
                   FROM purchases p LEFT JOIN devices d ON p.device_id = d.id WHERE ${scope('p', url)}`;
        const a = {};
        if (from) { sql += ' AND date(p.created_at) >= date(@from)'; a.from = from; }
        if (to) { sql += ' AND date(p.created_at) <= date(@to)'; a.to = to; }
        return { sql: `${sql} ORDER BY p.id DESC`, args: a };
      },
      employees: () => ({ sql: `SELECT id, name, phone, department, salary, hire_date, status FROM employees WHERE ${scope('', url)} ORDER BY name`, args: {} }),
    };

    const build = QUERIES[table];
    if (!build) {
      return { __status: 400, error: `جدول غير مدعوم. الجداول المتاحة: ${Object.keys(QUERIES).join(', ')}` };
    }

    const { sql, args } = build();
    const rows = conn.prepare(sql).all(args);
    if (!rows.length) return { csv: '', count: 0, message: 'لا توجد بيانات للتصدير' };

    const headers = Object.keys(rows[0]);
    const cell = (v) => {
      if (v === null || v === undefined) return '';
      const s = String(v).replace(/"/g, '""');
      return /[",\n]/.test(s) ? `"${s}"` : s;
    };
    const lines = [headers.join(',')];
    for (const row of rows) lines.push(headers.map((h) => cell(row[h])).join(','));

    // BOM لـExcel العربي
    return { csv: `\uFEFF${lines.join('\n')}`, count: rows.length, table };
  }

  // ── repair-parts-sales — db.js:40533 ──────────────────────────
  // الشكل: مصفوفة صفوف؛ خصم التذكرة موزَّع على السطر بنسبته، محسوبًا في SQL.
  function repairPartsSales(url) {
    // ── التلخيص server-side (db.js:40706): مصدرا الصفحة (POS + تذكرة)
    //    بشظية statsSelect نفسها، وfinalize/mergeStats عندهم حرفيًا
    //    (تقريب JS بـMath.round — لا ROUND في SQL، فالسالب يطابق).
    if (url.searchParams.get('stats') === 'true') {
      try {
        const sFrom = isoDay(url.searchParams.get('from'), '1970-01-01');
        const sTo = isoDay(url.searchParams.get('to'), '2999-12-31');
        const source = url.searchParams.get('source') || '';
        const cat = url.searchParams.get('category') || '';
        const term = (url.searchParams.get('search') || '').trim();
        const like = '%' + term + '%';
        const scale = 10 ** dp();
        const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
        const finalize = (row) => {
          const revenue = r2(row && row.revenue);
          const cost = r2(row && row.cost);
          const count = Number((row && row.count) || 0);
          return {
            count, qty: r2(row && row.qty), revenue, cost,
            profit: r2(revenue - cost),
            avg: count ? r2(revenue / count) : 0,
            returned_count: Number((row && row.returned_count) || 0),
            returned_value: r2(row && row.returned_value),
            return_fees: r2(row && row.return_fees),
          };
        };
        const posArgs = [sFrom, sTo];
        let posSql = `
          SELECT ${statsSelect('repair_parts_pos')}
          FROM repair_parts_pos_sales rps
          LEFT JOIN repair_parts rp ON rp.id = rps.part_id
          WHERE ${scope('rps', url)} AND date(rps.created_at) BETWEEN ? AND ?`;
        if (cat) { posSql += ` AND COALESCE(rp.category,'') = ?`; posArgs.push(cat); }
        if (term) {
          posSql += ` AND (COALESCE(rp.name,'') LIKE ? OR COALESCE(rp.category,'') LIKE ?
                           OR COALESCE(rp.sku,'') LIKE ? OR COALESCE(rps.invoice_number,'') LIKE ?)`;
          posArgs.push(like, like, like, like);
        }
        const ticketArgs = [sFrom, sTo];
        let ticketSql = `
          SELECT ${statsSelect('repair_parts_ticket')}
          FROM repair_invoice_items rii
          JOIN repair_invoices ri ON rii.invoice_id = ri.id
          JOIN repair_tickets rt ON ri.ticket_id = rt.id
          LEFT JOIN repair_parts rp ON rp.id = rii.ref_id
          LEFT JOIN repair_parts_movements rpm ON rpm.part_id = rii.ref_id
            AND rpm.type = 'consume'
            AND rpm.note LIKE '%تذكرة #' || rt.ticket_no || '%'
          WHERE ${scope('rii', url)} AND rii.type = 'part'
            AND date(COALESCE(rt.delivered_at, ri.created_at)) BETWEEN ? AND ?`;
        if (cat) { ticketSql += ` AND COALESCE(rp.category,'') = ?`; ticketArgs.push(cat); }
        if (term) {
          ticketSql += ` AND (COALESCE(rii.name,'') LIKE ? OR COALESCE(rp.category,'') LIKE ?
                              OR COALESCE(rp.sku,'') LIKE ? OR COALESCE(rt.customer_name,'') LIKE ?
                              OR COALESCE(rt.ticket_no,'') LIKE ?)`;
          ticketArgs.push(like, like, like, like, like);
        }
        const pos = finalize(conn.prepare(posSql).get(...posArgs));
        const ticket = finalize(conn.prepare(ticketSql).get(...ticketArgs));
        const picked = source === 'pos' ? [pos] : source === 'ticket' ? [ticket] : [pos, ticket];
        const merged = { count: 0, qty: 0, revenue: 0, cost: 0, returned_count: 0, returned_value: 0, return_fees: 0 };
        for (const x of picked) {
          merged.count += x.count; merged.qty += x.qty; merged.revenue += x.revenue;
          merged.cost += x.cost; merged.returned_count += x.returned_count;
          merged.returned_value += x.returned_value; merged.return_fees += x.return_fees;
        }
        return Object.assign(finalize(merged), { by_source: { pos, ticket } });
      } catch (e) {
        return { __status: 500, error: 'تعذّر حساب تلخيص مبيعات قطع الغيار: ' + e.message };
      }
    }
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');

    const SUB = 'COALESCE(ri.subtotal_labor, 0) + COALESCE(ri.subtotal_parts, 0)';
    const DISC = `CASE
      WHEN COALESCE(rii.line_total, 0) <= 0 THEN 0
      WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0 AND ${SUB} > 0
        THEN ROUND(rii.line_total * MIN(rt.discount_value, 100) / 100.0, ${dp()})
      WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0 AND ${SUB} > 0
        THEN ROUND(rii.line_total * MIN(rt.discount_value, ${SUB}) / NULLIF(${SUB}, 0), ${dp()})
      ELSE 0 END`;

    const inner = `SELECT rii.id, ri.ticket_id, rii.ref_id AS part_id, rii.qty, rpm.unit_cost AS unit_cost,
        rii.unit_price, rii.line_total, 'consumed' AS status, ri.created_at, ri.created_at AS updated_at,
        rii.name AS part_name, rp.category AS part_category, rp.sku AS part_sku,
        rt.ticket_no, rt.customer_name, rt.customer_phone, rt.status AS ticket_status,
        rt.created_at AS ticket_created_at, rt.delivered_at,
        ${DISC} AS discount
      FROM repair_invoice_items rii
      JOIN repair_invoices ri ON rii.invoice_id = ri.id
      JOIN repair_tickets rt ON ri.ticket_id = rt.id
      LEFT JOIN repair_parts rp ON rp.id = rii.ref_id
      LEFT JOIN repair_parts_movements rpm ON rpm.part_id = rii.ref_id
        AND rpm.type = 'consume'
        AND rpm.note LIKE '%تذكرة #' || rt.ticket_no || '%'
      WHERE ${scope('rii', url)} AND rii.type = 'part'`;

    const args = [];
    let where = '';
    if (from) { where += ' AND date(COALESCE(rt.delivered_at, ri.created_at)) >= date(?)'; args.push(from); }
    if (to) { where += ' AND date(COALESCE(rt.delivered_at, ri.created_at)) <= date(?)'; args.push(to); }

    return conn.prepare(`SELECT b.id, b.ticket_id, b.part_id, b.qty, b.unit_cost, b.unit_price,
        b.status, b.created_at, b.updated_at, b.part_name, b.part_category, b.part_sku,
        b.ticket_no, b.customer_name, b.customer_phone, b.ticket_status, b.ticket_created_at,
        b.delivered_at, b.discount,
        CASE WHEN b.discount > 0 THEN ROUND(b.line_total - b.discount, ${dp()}) ELSE b.line_total END AS total_price
      FROM (${inner}${where}) b
      ORDER BY COALESCE(b.delivered_at, b.created_at) DESC`).all(...args);
  }

  // ── repairs/damaged-parts — db.js:34216 ───────────────────────
  // قطع الغيار التي أُتلفت على تذاكر الصيانة، بتاريخ تسجيل التلف (حركة
  // `damaged` إن وُجدت، وإلا تاريخ تحديث القطعة). ربط الحركة بالقطعة
  // بالتكرار داخل المفتاح نفسه — مطابقة صفوف لا حساب مال.
  function repairsDamagedParts(url) {
    const from = String(url.searchParams.get('from') || '').trim();
    const to = String(url.searchParams.get('to') || '').trim();
    const okDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && conn.prepare('SELECT date(?) AS d').get(d).d === d;
    if (!okDay(from) || !okDay(to)) {
      return { __status: 400, error: 'صيغة التاريخ غير صحيحة (from/to = YYYY-MM-DD)' };
    }
    if (from > to) return { __status: 400, error: 'تاريخ البداية بعد تاريخ النهاية' };

    const parts = conn.prepare(`
      SELECT rtp.id, rtp.ticket_id, rtp.part_id, rtp.qty, rtp.unit_cost, rtp.created_at, rtp.updated_at,
             ROUND(rtp.qty * rtp.unit_cost, ${dp()}) AS loss,
             rp.name AS part_name, rt.ticket_no, rt.assigned_tech_name, rt.branch_id
      FROM repair_ticket_parts rtp
      JOIN repair_tickets rt ON rt.id = rtp.ticket_id
      LEFT JOIN repair_parts rp ON rp.id = rtp.part_id
      WHERE rtp.status = 'damaged' AND ${scope('rt', url)}
      ORDER BY rtp.ticket_id, rtp.id
    `).all();

    const ticketIds = [...new Set(parts.map((r) => r.ticket_id))];
    const movesByKey = new Map();
    const eventsByTicket = new Map();
    if (ticketIds.length) {
      const ph = ticketIds.map(() => '?').join(',');
      for (const m of conn.prepare(`SELECT id, ticket_id, part_id, qty, unit_cost, note, created_at
          FROM repair_parts_movements WHERE type = 'damaged' AND ticket_id IN (${ph}) ORDER BY id`).all(...ticketIds)) {
        const k = `${m.ticket_id}:${m.part_id}:${m.qty}:${m.unit_cost}`;
        if (!movesByKey.has(k)) movesByKey.set(k, []);
        movesByKey.get(k).push(m);
      }
      for (const e of conn.prepare(`SELECT id, ticket_id, note, created_by, created_at FROM repair_events
          WHERE event_type = 'note' AND note LIKE '🗑️ قطعة تالفة: %' AND ticket_id IN (${ph}) ORDER BY id`).all(...ticketIds)) {
        if (!eventsByTicket.has(e.ticket_id)) eventsByTicket.set(e.ticket_id, []);
        eventsByTicket.get(e.ticket_id).push(e);
      }
    }

    const used = new Map();
    for (const r of parts) {
      const k = `${r.ticket_id}:${r.part_id}:${r.qty}:${r.unit_cost}`;
      const i = used.get(k) || 0;
      used.set(k, i + 1);
      r._move = (movesByKey.get(k) || [])[i] || null;
    }
    const ordered = parts.slice().sort((a, b) =>
      (a._move ? a._move.id : Infinity) - (b._move ? b._move.id : Infinity) || a.id - b.id);
    for (const r of ordered) {
      const evs = eventsByTicket.get(r.ticket_id) || [];
      const prefix = `🗑️ قطعة تالفة: ${r.part_name} ×${r.qty} `;
      const idx = evs.findIndex((e) => !e._used && String(e.note).startsWith(prefix));
      if (idx >= 0) { evs[idx]._used = true; r._event = evs[idx]; } else r._event = null;
    }

    const items = [];
    for (const r of parts) {
      const damagedAt = r._move ? r._move.created_at : (r.updated_at || r.created_at);
      const day = String(damagedAt || '').slice(0, 10);
      if (!(day >= from && day <= to)) continue;
      // خصم الفني على القطعة (لو اتسجّل) — `damagedPartDeduction` عندهم
      const d = conn.prepare(`
        SELECT d.id, d.employee_id, d.amount, d.status, d.applied_salary_id, d.applied_at, d.created_at,
               e.name AS employee_name
        FROM employee_deductions d LEFT JOIN employees e ON e.id = d.employee_id
        WHERE d.repair_ticket_part_id = ?`).get(r.id) || null;
      const state = !d ? null : (d.status === 'applied' ? 'applied' : (d.applied_salary_id ? 'reserved' : 'pending'));
      items.push({
        ticket_part_id: r.id,
        ticket_id: r.ticket_id,
        ticket_no: r.ticket_no || null,
        part_id: r.part_id,
        part_name: r.part_name || null,
        qty: r.qty,
        unit_cost: r.unit_cost,
        loss: r.loss,
        damaged_at: damagedAt || null,
        date_source: r._move ? 'movement' : 'ticket_part',
        note: r._move ? (r._move.note || null) : null,
        technician_name: r.assigned_tech_name || null,
        recorded_by: r._event ? r._event.created_by : null,
        branch_id: r.branch_id,
        charged_to: d ? 'technician' : 'shop',
        damage_charge: d ? {
          deduction_id: d.id, employee_id: d.employee_id, employee_name: d.employee_name || null,
          amount: d.amount, status: state, can_undo: state === 'pending',
          applied_at: d.applied_at || null, created_at: d.created_at || null,
        } : null,
        in_parts_cost: true,
      });
    }
    items.sort((a, b) => String(b.damaged_at).localeCompare(String(a.damaged_at)) || b.ticket_part_id - a.ticket_part_id);

    // المجاميع من نفس الصفوف، في SQL
    const ids = items.map((r) => r.ticket_part_id);
    let totals = { total_qty: 0, total_loss: 0, charged_to_technicians: 0 };
    if (ids.length) {
      const ph = ids.map(() => '?').join(',');
      totals = conn.prepare(`
        SELECT COALESCE(SUM(rtp.qty), 0) AS total_qty,
               ROUND(COALESCE(SUM(rtp.qty * rtp.unit_cost), 0), ${dp()}) AS total_loss,
               (SELECT ROUND(COALESCE(SUM(ed.amount), 0), ${dp()}) FROM employee_deductions ed
                 WHERE ed.repair_ticket_part_id IN (${ph})) AS charged_to_technicians
        FROM repair_ticket_parts rtp WHERE rtp.id IN (${ph})`).get(...ids, ...ids) || totals;
    }

    return {
      items,
      count: items.length,
      total_qty: totals.total_qty,
      total_loss: totals.total_loss,
      charged_to_technicians: totals.charged_to_technicians,
    };
  }

  // ── accessory-history/:id — db.js:10828 ───────────────────────
  // الشكل: {accessory, movements, warehouse_name}. السجل كامل بلا سقف:
  // هو «تاريخ منتج» يُقرأ كاملًا لا صفحة.
  function accessoryHistory(id) {
    const accId = parseInt(id, 10);
    if (!Number.isFinite(accId) || accId <= 0) return { __status: 400, error: 'رقم الصنف غير صحيح' };
    const acc = conn.prepare('SELECT * FROM accessories WHERE id = ?').get(accId);
    // أمنيًا (PARTIAL): غير الرئيسي لا يرى تاريخ صنف فرع آخر أصلًا.
    if (!acc || (!isHq() && Number(acc.branch_id) !== currentBranch())) {
      return { __status: 404, error: 'الصنف غير موجود' };
    }
    const joinGuard = isHq() ? '' : ' AND c.branch_id = am.branch_id';
    const supGuard = isHq() ? '' : ' AND s.branch_id = am.branch_id';

    // ⚠️ عندهم `LEFT JOIN users u` — جدول المستخدمين الفعلي عندنا `auth_users`
    // (المرحلة 13). `users` يبقى فارغًا، فالربط به كان يُرجع اسمًا فارغًا دائمًا.
    const movements = conn.prepare(`
      SELECT am.id, am.type, am.quantity, am.quantity_before, am.quantity_after,
             am.unit_price, am.total_price, am.paid_amount, am.payment_method,
             am.client_name, am.notes, am.reason, am.status, am.created_at,
             am.invoice_number, c.name AS client_full_name, s.name AS supplier_name,
             au.username
      FROM accessory_movements am
      LEFT JOIN clients c ON c.id = am.client_id${joinGuard}
      LEFT JOIN suppliers s ON s.id = am.supplier_id${supGuard}
      LEFT JOIN auth_users au ON au.id = am.user_id
      WHERE am.accessory_id = ?
      ORDER BY am.created_at ASC, am.id ASC
    `).all(accId);

    const wh = acc.warehouse_id
      ? conn.prepare(isHq()
        ? 'SELECT name FROM warehouses WHERE id = ?'
        : 'SELECT name FROM warehouses WHERE id = ? AND branch_id = ?')
        .get(...(isHq() ? [acc.warehouse_id] : [acc.warehouse_id, currentBranch()]))
      : null;

    return {
      accessory: {
        id: acc.id, name: acc.name, brand: acc.brand, barcode: acc.barcode,
        sku: acc.sku, short_code: acc.short_code, quantity: acc.quantity,
        purchase_price: acc.purchase_price, sell_price: acc.sell_price,
        status: acc.status, is_active: acc.is_active, created_at: acc.created_at,
      },
      movements,
      warehouse_name: wh ? wh.name : null,
    };
  }

  // ── device-history/:id — db.js:10868 ──────────────────────────
  // الشكل: {device_id, purchase, sale, transfers, damaged, supplier, source,
  //         source_name, warehouse_name}.
  function deviceHistory(id) {
    const devId = parseInt(id, 10);
    if (!Number.isFinite(devId) || devId <= 0) return { __status: 400, error: 'رقم الجهاز غير صحيح' };
    const device = conn.prepare('SELECT * FROM devices WHERE id = ?').get(devId);
    // Security: non-HQ must not read another branch's device history (404,
    // as if absent). HQ oversight unchanged (db.js:10899 has no scope).
    if (!device || (!isHq() && Number(device.branch_id) !== currentBranch())) {
      return { __status: 404, error: 'الجهاز غير موجود' };
    }
    const me = currentBranch();
    const hq = isHq();

    const purchase = conn.prepare(`
      SELECT p.id, p.created_at, p.total_cost, p.paid_now, p.payment_method,
             p.source_type, p.party_name, p.party_phone, p.purchase_type,
             p.ntra_tax, p.notes, p.supplier_id,
             s.name AS supplier_name, s.phone AS supplier_phone,
             COALESCE((SELECT g.photo_count FROM device_purchase_attachment_links l
               JOIN device_purchase_attachments g ON g.id = l.attachment_id
               WHERE l.purchase_id = p.id), 0) AS attachments_count
      FROM purchases p
      LEFT JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.device_id = ?
      ORDER BY p.id DESC LIMIT 1
    `).get(devId) || null;

    const sale = conn.prepare(`
      SELECT sa.id, sa.created_at, sa.sell_price, sa.discount, sa.paid_now,
             sa.status, sa.returned_at, sa.refund_amount, sa.return_reason,
             sa.customer_name, sa.customer_phone, sa.invoice_number,
             sa.username, c.name AS client_name
      FROM sales sa
      LEFT JOIN clients c ON c.id = sa.client_id
      WHERE sa.device_id = ?
      ORDER BY sa.id DESC LIMIT 1
    `).get(devId) || null;

    const transfers = conn.prepare(`
      SELECT wt.id, wt.created_at, wt.created_by, wt.notes,
             wf.name AS from_warehouse, wto.name AS to_warehouse
      FROM warehouse_transfers wt
      LEFT JOIN warehouses wf ON wf.id = wt.from_warehouse_id
      LEFT JOIN warehouses wto ON wto.id = wt.to_warehouse_id
      WHERE wt.item_type = 'device' AND wt.item_id = ? AND wt.status = 'completed'
      ORDER BY wt.created_at ASC
    `).all(devId);

    const damaged = conn.prepare(`
      SELECT created_at, reason, total_loss, created_by
      FROM damaged_items WHERE item_type = 'device' AND item_id = ?
      ORDER BY id DESC LIMIT 1
    `).get(devId) || null;

    const whRow = device.warehouse_id
      ? conn.prepare('SELECT name, branch_id FROM warehouses WHERE id = ?').get(device.warehouse_id)
      : null;
    const wh = whRow && (hq || Number(whRow.branch_id) === me) ? whRow : null;
    const supRow = device.supplier_id
      ? conn.prepare('SELECT id, name, phone, branch_id FROM suppliers WHERE id = ?').get(device.supplier_id)
      : null;
    const supplier = supRow && (hq || Number(supRow.branch_id) === me)
      ? { id: supRow.id, name: supRow.name, phone: supRow.phone } : null;
    if (!hq && purchase && purchase.supplier_id) {
      const ps = conn.prepare('SELECT branch_id FROM suppliers WHERE id = ?').get(purchase.supplier_id);
      if (ps && Number(ps.branch_id) !== me) { purchase.supplier_name = null; purchase.supplier_phone = null; }
    }
    for (const t of transfers) {
      if (!hq && t.__fb !== null && t.__fb !== undefined && Number(t.__fb) !== me) t.from_warehouse = null;
      if (!hq && t.__tb !== null && t.__tb !== undefined && Number(t.__tb) !== me) t.to_warehouse = null;
      delete t.__fb; delete t.__tb;
    }

    return {
      device_id: devId,
      purchase,
      sale,
      transfers,
      damaged,
      supplier,
      source: device.source || null,
      source_name: device.source_name || null,
      warehouse_name: wh ? wh.name : null,
    };
  }

  // ── repair-part-history/:id — db.js:10781 ─────────────────────
  // الشكل: {part, movements, source, warehouse_name}. المصدر = أول حركة دخول.
  function repairPartHistory(id) {
    const partId = parseInt(id, 10);
    if (!Number.isFinite(partId) || partId <= 0) return { __status: 400, error: 'رقم القطعة غير صحيح' };
    const part = conn.prepare('SELECT * FROM repair_parts WHERE id = ?').get(partId);
    // Security (PARTIAL): original returns any branch's part history; on a
    // non-HQ device another branch's part is treated as missing. HQ keeps
    // the original oversight behaviour.
    if (!part || (!isHq() && Number(part.branch_id) !== currentBranch())) {
      return { __status: 404, error: 'القطعة غير موجودة' };
    }
    const joinBranch = isHq() ? '' : ' AND s.branch_id = m.branch_id';
    const ticketBranch = isHq() ? '' : ' AND rt.branch_id = m.branch_id';
    const invoiceBranch = isHq() ? '' : ' AND pi.branch_id = m.branch_id';

    const movements = conn.prepare(`
      SELECT m.id, m.type, m.qty, m.unit_cost, m.note, m.created_at, m.ticket_id,
             m.reference_type, m.reference_id, m.status,
             s.name AS supplier_name, rt.ticket_no,
             CASE WHEN m.reference_type = 'invoice' THEN pi.invoice_number ELSE NULL END AS invoice_number
      FROM repair_parts_movements m
      LEFT JOIN suppliers s ON s.id = m.supplier_id${joinBranch}
      LEFT JOIN repair_tickets rt ON rt.id = m.ticket_id${ticketBranch}
      LEFT JOIN purchase_invoices pi ON m.reference_type = 'invoice' AND pi.id = m.reference_id${invoiceBranch}
      WHERE m.part_id = ?
      ORDER BY m.created_at ASC, m.id ASC
    `).all(partId);

    const IN_KINDS = ['in', 'initial', 'import', 'transfer_in', 'adjust', 'quick'];
    const firstIn = movements.find((m) => m.qty > 0 && IN_KINDS.includes(String(m.type)))
      || movements.find((m) => m.qty > 0) || null;
    const partSupplier = part.supplier_id
      ? conn.prepare(`SELECT name FROM suppliers WHERE id = ?${isHq() ? '' : ' AND branch_id = ?'}`)
        .get(...(isHq() ? [part.supplier_id] : [part.supplier_id, part.branch_id]))
      : null;
    const source = firstIn ? {
      type: firstIn.type,
      created_at: firstIn.created_at,
      supplier_name: firstIn.supplier_name || (partSupplier ? partSupplier.name : null),
      invoice_number: firstIn.invoice_number || null,
      note: firstIn.note || null,
    } : {
      type: null, created_at: part.created_at,
      supplier_name: partSupplier ? partSupplier.name : null,
      invoice_number: null, note: null,
    };

    const wh = part.warehouse_id
      ? conn.prepare(`SELECT name FROM warehouses WHERE id = ?${isHq() ? '' : ' AND branch_id = ?'}`)
        .get(...(isHq() ? [part.warehouse_id] : [part.warehouse_id, part.branch_id]))
      : null;

    return {
      part: {
        id: part.id, name: part.name, category: part.category, sku: part.sku, barcode: part.barcode,
        color: part.color, qty: part.qty, min_qty: part.min_qty, unit_cost: part.unit_cost,
        sell_price: part.sell_price, created_at: part.created_at, supplier_id: part.supplier_id,
      },
      movements,
      source,
      warehouse_name: wh ? wh.name : null,
    };
  }

  // ── devices — db.js:5606 (4.3.1) ─────────────────────────────
  // Full rows (SELECT *), id DESC, every status. short_code = single
  // in-stock row or null; action=getLastShortCode = global max numeric
  // code in [100000,500000) exactly as ref (unscoped). Branch scope:
  // HQ device follows branch_scope/session scope (ref branchScope);
  // a branch-bound session is clamped to its own branch even on the
  // HQ device (PARTIAL-security: ref scopes by device only).
  function devicesList(url) {
    const bound = boundBranch();
    const cond = bound ? `branch_id = ${bound}` : scope('', url);
    const shortCode = url.searchParams.get('short_code');
    if (shortCode) {
      const device = conn.prepare(`
        SELECT * FROM devices
        WHERE ${cond} AND short_code = ? AND status = 'in_stock'
        LIMIT 1
      `).get(shortCode);
      return device || null;
    }
    if (url.searchParams.get('action') === 'getLastShortCode') {
      const lastCode = conn.prepare(`
        SELECT MAX(CAST(short_code AS INTEGER)) as lastCode
        FROM devices
        WHERE short_code IS NOT NULL AND short_code != ''
        AND CAST(short_code AS INTEGER) >= 100000
        AND CAST(short_code AS INTEGER) < 500000
      `).get();
      return { lastCode: (lastCode && lastCode.lastCode) || null };
    }
    return conn.prepare(`SELECT * FROM devices WHERE ${cond} ORDER BY id DESC`).all();
  }

  // ── invoice/:number — db.js:8265 (4.3.1) ─────────────────────
  // One document with its items/totals; a RET-… number is a separate
  // return document. Item shapes are ref-exact per source (device:
  // device_id+sku_key, no unit_price; accessory: accessory_id+
  // returned_quantity; repair_part: part_id+returned_quantity, cost
  // from rps.cost_price). Seller name joins auth_users.full_name
  // (our login table) where ref joins users.display_name.
  // Branch guard (PARTIAL-security): a branch-bound session only sees
  // its own branch's items — an other-branch invoice is 404, where
  // ref returns it unscoped. Unbound/HQ reads are ref-identical.
  function invoiceByNumber(number) {
    const num = String(number || '');
    if (!num) return { __status: 400, error: 'رقم الفاتورة مطلوب' };
    const bound = boundBranch();
    const bCond = (alias) => (bound ? ` AND ${alias}.branch_id = ${bound}` : '');

    const retRows = conn.prepare(
      `SELECT id, invoice_number FROM sales WHERE return_invoice_number = ?${bCond('sales')}`
    ).all(num);
    // Return number exists only in another branch: hide it entirely
    // rather than falling through to a same-numbered normal invoice.
    if (!retRows.length && bound) {
      const elsewhere = conn.prepare(
        'SELECT COUNT(*) AS n FROM sales WHERE return_invoice_number = ?'
      ).get(num).n;
      if (elsewhere) return { __status: 404, error: 'الفاتورة غير موجودة' };
    }

    if (retRows.length) {
      const ids = retRows.map((r) => r.id);
      const ph = ids.map(() => '?').join(',');
      const items = conn.prepare(`
        SELECT
          s.id AS sale_id, 'device' AS item_type, s.device_id,
          d.type || ' ' || d.model AS item_name,
          d.type, d.model, d.storage, d.color, d.ram, d.battery_health, d.battery_cycles,
          d.condition, d.has_box, d.imei1, d.imei2,
          d.purchase_cost AS cost,
          s.refund_amount AS price,
          s.sell_price AS original_price,
          0 AS discount, 0 AS extra_fees,
          s.payment_methods, s.paid_now, s.status,
          s.refund_amount, s.return_reason, s.returned_at,
          s.return_invoice_number, s.invoice_number AS source_invoice_number,
          s.customer_name, s.customer_phone, s.client_id, s.buyer_supplier_id,
          c.name AS client_name, s.created_at, s.payment_method,
          1 AS quantity
        FROM sales s
        LEFT JOIN devices d ON s.device_id = d.id
        LEFT JOIN clients c ON s.client_id = c.id
        WHERE s.id IN (${ph})
      `).all(...ids);

      const f = items[0] || {};
      const totalRefund = items.reduce((sum, i) => sum + Number(i.refund_amount || 0), 0);
      return {
        invoice_number: num,
        is_return: true,
        return_invoice_number: num,
        source_invoice_number: f.source_invoice_number || null,
        customer_name: f.customer_name || f.client_name
          || (f.buyer_supplier_id ? 'مورد' : 'عميل نقدي'),
        is_supplier: Boolean(f.buyer_supplier_id),
        customer_phone: f.customer_phone || '',
        client_id: f.client_id,
        client_name: f.client_name,
        created_at: f.returned_at || f.created_at,
        sold_at: f.created_at,
        return_reason: f.return_reason || null,
        payment_method: f.payment_method,
        payment_methods: f.payment_methods,
        items,
        total_amount: totalRefund,
        total_paid: 0,
        total_discount: 0,
        total_extra_fees: 0,
        total_vat: 0,
        total_refunded: totalRefund,
        devices_count: items.length,
        accessories_count: 0,
        repair_parts_count: 0,
        status: 'returned',
      };
    }

    const deviceItems = conn.prepare(`
      SELECT
        s.id as sale_id, 'device' as item_type, s.device_id,
        d.type || ' ' || d.model as item_name,
        d.type, d.model, d.storage, d.color, d.ram, d.battery_health,
        d.battery_cycles, d.condition, d.has_box, d.ntra_tax, d.imei1, d.imei2,
        d.purchase_cost as cost, s.sell_price as price, s.discount,
        COALESCE(s.extra_fees, 0) as extra_fees,
        COALESCE(s.vat_amount, 0) as vat_amount,
        COALESCE(s.vat_rate, 0) as vat_rate,
        s.payment_methods, s.paid_now, s.username,
        COALESCE(s.seller_employee_name, au.full_name, s.username) AS seller_name,
        s.status, s.refund_amount, s.return_reason, s.returned_at,
        s.return_invoice_number, s.customer_name, s.customer_phone,
        s.client_id, s.buyer_supplier_id, c.name as client_name,
        s.created_at, s.payment_method,
        elos_sku_key(d.type, d.model, d.storage, d.ram, d.condition) AS sku_key,
        1 as quantity
      FROM sales s
      LEFT JOIN auth_users au ON au.username = s.username
      LEFT JOIN devices d ON s.device_id = d.id
      LEFT JOIN clients c ON s.client_id = c.id
      WHERE s.invoice_number = ?${bCond('s')}
    `).all(num);

    const accessoryItems = conn.prepare(`
      SELECT
        am.id as sale_id, 'accessory' as item_type, am.accessory_id,
        a.name as item_name, a.category as type, a.name as model,
        NULL as storage, NULL as color, NULL as imei1, NULL as imei2,
        a.purchase_price as cost, am.total_price as price,
        COALESCE(am.discount, 0) as discount,
        COALESCE(am.extra_fees, 0) as extra_fees,
        COALESCE(am.vat_amount, 0) as vat_amount,
        COALESCE(am.vat_rate, 0) as vat_rate,
        am.payment_methods, am.paid_amount as paid_now,
        COALESCE(am.seller_employee_name, au.full_name, am.username) AS seller_name,
        COALESCE(am.status, 'completed') as status,
        am.refund_amount, am.return_reason, am.returned_at,
        NULL as customer_name, NULL as customer_phone,
        am.client_id, c.name as client_name,
        am.created_at, am.payment_method, am.unit_price,
        ABS(am.quantity) as quantity,
        COALESCE(am.returned_quantity, 0) as returned_quantity
      FROM accessory_movements am
      LEFT JOIN auth_users au ON au.username = am.username
      LEFT JOIN accessories a ON am.accessory_id = a.id
      LEFT JOIN clients c ON am.client_id = c.id
      WHERE am.type = 'sale' AND am.invoice_number = ?${bCond('am')}
    `).all(num);

    const repairPartItems = conn.prepare(`
      SELECT
        rps.id as sale_id, 'repair_part' as item_type, rps.part_id,
        rp.name as item_name, rp.category as type, rp.name as model,
        NULL as storage, NULL as color, NULL as imei1, NULL as imei2,
        rps.cost_price as cost, rps.total_price as price,
        COALESCE(rps.discount, 0) as discount,
        COALESCE(rps.extra_fees, 0) as extra_fees,
        COALESCE(rps.vat_amount, 0) as vat_amount,
        COALESCE(rps.vat_rate, 0) as vat_rate,
        rps.payment_methods, rps.paid_amount as paid_now,
        COALESCE(rps.seller_employee_name, au.full_name, rps.username) AS seller_name,
        COALESCE(rps.status, 'completed') as status,
        COALESCE(rps.refund_amount, 0) as refund_amount,
        rps.return_reason, rps.returned_at,
        rps.client_name as customer_name, rps.client_phone as customer_phone,
        rps.client_id, c.name as client_name,
        rps.created_at, rps.payment_method, rps.unit_price, rps.quantity,
        COALESCE(rps.returned_quantity, 0) as returned_quantity
      FROM repair_parts_pos_sales rps
      LEFT JOIN auth_users au ON au.username = rps.username
      LEFT JOIN repair_parts rp ON rps.part_id = rp.id
      LEFT JOIN clients c ON rps.client_id = c.id
      WHERE rps.invoice_number = ?${bCond('rps')}
    `).all(num);

    const allItems = [...deviceItems, ...accessoryItems, ...repairPartItems];
    if (!allItems.length) return { __status: 404, error: 'الفاتورة غير موجودة' };

    const firstItem = allItems[0];
    return {
      invoice_number: num,
      customer_name: firstItem.customer_name || firstItem.client_name
        || (firstItem.buyer_supplier_id ? 'مورد' : 'عميل نقدي'),
      is_supplier: Boolean(firstItem.buyer_supplier_id),
      customer_phone: firstItem.customer_phone || '',
      client_id: firstItem.client_id,
      client_name: firstItem.client_name,
      seller_name: firstItem.seller_name || firstItem.username || null,
      invoice_note: (conn.prepare('SELECT note FROM invoice_notes WHERE invoice_number = ?').get(num) || {}).note || null,
      created_at: firstItem.created_at,
      payment_method: firstItem.payment_method,
      payment_methods: firstItem.payment_methods,
      items: allItems,
      total_amount: allItems.reduce((sum, i) => sum + Number(i.price || 0), 0),
      total_paid: allItems.reduce((sum, i) => sum + Number(i.paid_now || 0), 0),
      total_discount: allItems.reduce((sum, i) => sum + Number(i.discount || 0), 0),
      total_extra_fees: allItems.reduce((sum, i) => sum + Number(i.extra_fees || 0), 0),
      total_vat: allItems.reduce((sum, i) => sum + Number(i.vat_amount || 0), 0),
      vat_rate: Number((allItems.find((i) => Number(i.vat_amount || 0) > 0) || {}).vat_rate || 0),
      total_refunded: allItems.reduce((sum, i) => sum + Number(i.refund_amount || 0), 0),
      devices_count: deviceItems.length,
      accessories_count: accessoryItems.reduce((sum, i) => sum + Number(i.quantity || 1), 0),
      repair_parts_count: repairPartItems.reduce((sum, i) => sum + Number(i.quantity || 1), 0),
      status: allItems.every((i) => i.status === 'returned') ? 'returned'
        : allItems.some((i) => i.status === 'returned') ? 'partially_returned' : 'completed',
    };
  }

  // ── cash-in-shop — `stats.cashInShop` (db/stats.js:508) ───────
  // الخزنة + الدرج. الدرج = حركة `cash_ledger` بعد آخر تقفيل شفت للفرع،
  // فما قبل التقفيل اتحوّل للخزنة أصلًا ولا يُعدّ مرتين.
  function cashInShopView(url) {
    // Batch18: stats.cashInShop (db/stats.js:508) reads safeTotals only —
    // it never creates default wallets (safeBalanceFull does, which wrote
    // a bank wallet for branch 2 during general/zakat reads).
    const scale = 10 ** dp();
    const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
    const flow = conn.prepare(`
      SELECT ${safeFlowSelect('st')}
      FROM safe_transactions st
      WHERE st.deleted_at IS NULL AND ${scope('st', url)}
    `).get() || {};
    const safe = r2((Number(flow.flow_in) || 0) - (Number(flow.flow_out) || 0));
    const drawerRow = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN cl.kind = 'in' THEN cl.amount ELSE -cl.amount END), 0) AS total
      FROM cash_ledger cl
      WHERE ${scope('cl', url)}
        AND datetime(cl.created_at) > COALESCE(
              (SELECT MAX(datetime(sc.closed_at)) FROM shift_closings sc
               WHERE sc.branch_id = cl.branch_id), '0000-01-01 00:00:00')
    `).get() || {};
    const last = conn.prepare(
      `SELECT MAX(datetime(sc.closed_at)) AS closed_at FROM shift_closings sc WHERE ${scope('sc', url)}`
    ).get();
    const drawer = r2(drawerRow.total);
    return {
      safe_balance: safe,
      drawer_balance: drawer,
      total: r2(safe + drawer),
      drawer_since: (last && last.closed_at) || null,
    };
  }

  // ── general-accounts-summary — db.js:32743 ────────────────────
  // الشكل: {success, position, summary:{…}, clients, suppliers, partners,
  //         safeWallets, clientsBreakdown, clientsAging}
  //
  // ⚠️ كل رقم من مصدره الكانوني: العملاء من `clientBalanceSQL`، الموردون من
  // `supplierBalanceSQL`، الخزينة من `safeFlowSelect`، المحافظ من استعلام
  // المحافظ نفسه. لا معادلة منسوخة رابعة هنا.
  // ⚠️ رصيد الشريك = الاستثمار − المسحوبات. النِسَب **نِسَب** لا تُجمع على
  // الفلوس (خطأ عندهم اتصلّح: شريك 30% + 20% كان بيتزوّد 50 جنيه على رصيده).
  function generalAccountsSummary(url) {
    const CB = clientBalanceSQL('c');
    const SB = `ROUND(${supplierBalanceSQL('s')}, ${dp()})`;
    const LIVE_S = supplierLiveWhere('s');
    // Batch18 delta (db.js:32823): soft-deleted clients (is_active=0)
    // are excluded from totals/top/breakdown/aging. deleted_at alone
    // (is_active=1) stays in — that is the original's exact rule.
    const LIVE_C = 'c.is_active = 1';
    const LIVE_CLIENT_IDS = '(SELECT id FROM clients WHERE is_active = 1)';

    const clientAgg = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN bal > 0 THEN bal ELSE 0 END), 0) AS receivable,
             COALESCE(SUM(CASE WHEN bal < 0 THEN -bal ELSE 0 END), 0) AS credit,
             COALESCE(SUM(bal), 0) AS net,
             COUNT(CASE WHEN bal > 0 THEN 1 END) AS debtors,
             COUNT(*) AS cnt
      FROM (SELECT ${CB} AS bal FROM clients c WHERE ${LIVE_C} AND ${scope('c', url)})
    `).get() || {};

    const supplierAgg = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN bal > 0 THEN bal ELSE 0 END), 0) AS payable,
             COALESCE(SUM(bal), 0) AS net,
             COUNT(CASE WHEN bal > 0 THEN 1 END) AS creditors,
             COUNT(*) AS cnt
      FROM (SELECT ${SB} AS bal FROM suppliers s WHERE ${LIVE_S} AND ${scope('s', url)})
    `).get() || {};

    const cash = cashInShopView(url);
    const wallets = safeWalletBalances(url);

    const partnersData = conn.prepare(`
      SELECT COALESCE(SUM(investment_amount), 0) AS total_investment,
             COALESCE(SUM(total_withdrawals), 0) AS total_withdrawals,
             COUNT(*) AS cnt
      FROM partners WHERE status = 'active'
    `).get() || {};

    const partnersPending = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN d.net_payable IS NOT NULL THEN MAX(d.net_payable, 0) ELSE d.total_share END), 0) AS total
      FROM partner_profit_distributions d
      JOIN partners p ON p.id = d.partner_id
      WHERE d.status = 'pending' AND p.status = 'active'
    `).get() || {};

    const TOP = 50;
    const clients = conn.prepare(`
      SELECT id, name, phone, balance, created_at FROM (
        SELECT c.id, c.name, c.phone, ${CB} AS balance, c.created_at
        FROM clients c WHERE ${LIVE_C} AND ${scope('c', url)}
      ) WHERE balance <> 0 ORDER BY balance DESC LIMIT ${TOP}
    `).all();

    const suppliers = conn.prepare(`
      SELECT id, name, phone, balance FROM (
        SELECT s.id, s.name, s.phone, ${SB} AS balance
        FROM suppliers s WHERE ${LIVE_S} AND ${scope('s', url)}
      ) WHERE balance <> 0 ORDER BY balance DESC LIMIT ${TOP}
    `).all();

    const partners = conn.prepare(`
      SELECT p.id, p.name, p.phone, p.investment_amount, p.total_withdrawals,
             p.profit_share_devices, p.profit_share_accessories,
             (COALESCE(p.investment_amount, 0) - COALESCE(p.total_withdrawals, 0)) AS balance,
             (SELECT COALESCE(SUM(d.total_share), 0)
                FROM partner_profit_distributions d
               WHERE d.partner_id = p.id AND d.status = 'pending') AS pending_distributions
      FROM partners p WHERE p.status = 'active' ORDER BY balance DESC
    `).all();

    // ── تفكيك الذمم بالمصدر ──────────────────────────────────────
    const one = (sql) => {
      const r = conn.prepare(sql).get();
      return r ? r.total : 0;
    };
    const clientsBreakdown = {
      opening_balance: one(`SELECT COALESCE(SUM(opening_balance), 0) AS total FROM clients WHERE is_active = 1 AND ${scope('', url)}`),
      device_debts: one(`SELECT COALESCE(SUM(CASE WHEN s.status = 'completed'
          THEN (s.sell_price - s.discount + COALESCE(s.extra_fees, 0) - s.paid_now) ELSE 0 END), 0) AS total
        FROM sales s WHERE ${scope('s', url)} AND s.client_id IN ${LIVE_CLIENT_IDS}`),
      accessory_debts: one(`SELECT COALESCE(SUM((am.total_price - am.paid_amount) * ${unreturnedShareSQL('am')}), 0) AS total
        FROM accessory_movements am WHERE ${scope('am', url)} AND am.client_id IN ${LIVE_CLIENT_IDS} AND am.type = 'sale'
          AND (am.total_price - am.paid_amount) > 0 AND (am.status IS NULL OR am.status <> 'returned')`),
      repair_parts_debts: one(`SELECT COALESCE(SUM(CASE WHEN rps.status = 'returned' THEN 0
          WHEN (rps.total_price - rps.paid_amount) > 0
          THEN (rps.total_price - rps.paid_amount) * ${unreturnedShareSQL('rps')} ELSE 0 END), 0) AS total
        FROM repair_parts_pos_sales rps WHERE ${scope('rps', url)} AND rps.client_id IN ${LIVE_CLIENT_IDS}`),
      repair_service_debts: one(`SELECT COALESCE(SUM(
          CASE
            WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
              THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
            WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
              THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
            ELSE COALESCE(rt.total_cost, rt.package_price, 0)
          END -
          COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                    FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0)
        ), 0) AS total
        FROM repair_tickets rt WHERE ${scope('rt', url)} AND rt.client_id IN ${LIVE_CLIENT_IDS}
          AND rt.status NOT IN ('cancelled', 'refunded') AND COALESCE(rt.cancel_pending, 0) = 0
          AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')`),
      transfer_debts: one(`SELECT COALESCE(SUM(mt.transfer_amount + mt.commission), 0) AS total
        FROM money_transfers mt WHERE ${scope('mt', url)} AND mt.client_id IN ${LIVE_CLIENT_IDS}`),
      payments: -one(`SELECT COALESCE(SUM(st.amount), 0) AS total FROM safe_transactions st
          WHERE ${scope('st', url)} AND st.reference_type = 'client_payment' AND st.deleted_at IS NULL
            AND st.reference_id IN ${LIVE_CLIENT_IDS}`)
        - one(`SELECT COALESCE(SUM(cl.amount), 0) AS total FROM cash_ledger cl
          WHERE ${scope('cl', url)} AND cl.kind = 'in' AND cl.ref LIKE 'client_payment_%'
            AND CAST(REPLACE(cl.ref, 'client_payment_', '') AS INTEGER) IN ${LIVE_CLIENT_IDS}`),
      payouts: one(`SELECT COALESCE(SUM(st.amount), 0) AS total FROM safe_transactions st
        WHERE ${scope('st', url)} AND st.reference_type = 'client_payout' AND st.deleted_at IS NULL
          AND st.reference_id IN ${LIVE_CLIENT_IDS}`),
      adjustments: one(`SELECT COALESCE(SUM(ca.amount), 0) AS total FROM client_adjustments ca
        WHERE ca.deleted_at IS NULL AND ca.client_id IN (SELECT c.id FROM clients c WHERE ${LIVE_C} AND ${scope('c', url)})`),
    };
    // الفرق المتبقي يُقال صراحةً بدل أن يبقى غامضًا (db.js:32964)
    const scale = 10 ** dp();
    const rr = (v) => Math.round((Number(v) || 0) * scale) / scale;
    const bdSum = Object.values(clientsBreakdown).reduce((a, v) => a + Number(v || 0), 0);
    clientsBreakdown._net = clientAgg.net;
    clientsBreakdown._unexplained = rr(bdSum - (Number(clientAgg.net) || 0));

    // ── تقادم الديون: من تاريخ نشوء القيد المدين نفسه ────────────
    const clientsAging = conn.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN julianday('now','localtime') - julianday(created_at) <= 30 THEN debt ELSE 0 END), 0) AS current,
        COALESCE(SUM(CASE WHEN julianday('now','localtime') - julianday(created_at) > 30
          AND julianday('now','localtime') - julianday(created_at) <= 60 THEN debt ELSE 0 END), 0) AS days_30,
        COALESCE(SUM(CASE WHEN julianday('now','localtime') - julianday(created_at) > 60
          AND julianday('now','localtime') - julianday(created_at) <= 90 THEN debt ELSE 0 END), 0) AS days_60,
        COALESCE(SUM(CASE WHEN julianday('now','localtime') - julianday(created_at) > 90
          AND julianday('now','localtime') - julianday(created_at) <= 120 THEN debt ELSE 0 END), 0) AS days_90,
        COALESCE(SUM(CASE WHEN julianday('now','localtime') - julianday(created_at) > 120 THEN debt ELSE 0 END), 0) AS over_90
      FROM (
        SELECT (sell_price - discount + COALESCE(extra_fees, 0) - paid_now) AS debt, created_at
          FROM sales WHERE ${scope('', url)} AND client_id IN ${LIVE_CLIENT_IDS} AND status = 'completed'
            AND (sell_price - discount + COALESCE(extra_fees, 0) - paid_now) > 0
        UNION ALL
        SELECT (total_price - paid_amount) AS debt, created_at FROM accessory_movements
          WHERE ${scope('', url)} AND client_id IN ${LIVE_CLIENT_IDS} AND type = 'sale'
            AND (total_price - paid_amount) > 0 AND (status IS NULL OR status <> 'returned')
        UNION ALL
        SELECT (CASE WHEN status = 'returned' THEN 0 WHEN (total_price - paid_amount) > 0
                THEN (total_price - paid_amount) ELSE 0 END) AS debt, created_at FROM repair_parts_pos_sales
          WHERE ${scope('', url)} AND client_id IN ${LIVE_CLIENT_IDS}
            AND (CASE WHEN status = 'returned' THEN 0 WHEN (total_price - paid_amount) > 0
                 THEN (total_price - paid_amount) ELSE 0 END) > 0
        UNION ALL
        SELECT (transfer_amount + commission) AS debt, created_at FROM money_transfers
          WHERE ${scope('', url)} AND client_id IN ${LIVE_CLIENT_IDS}
        UNION ALL
        SELECT opening_balance AS debt, created_at FROM clients
          WHERE ${scope('', url)} AND is_active = 1 AND opening_balance > 0
        UNION ALL
        SELECT amt AS debt, created_at FROM (
          SELECT (CASE
              WHEN rt.discount_type = 'percentage' AND COALESCE(rt.discount_value, 0) > 0
                THEN COALESCE(rt.total_cost, rt.package_price, 0) * (1 - MIN(rt.discount_value, 100) / 100.0)
              WHEN rt.discount_type = 'fixed' AND COALESCE(rt.discount_value, 0) > 0
                THEN MAX(0, COALESCE(rt.total_cost, rt.package_price, 0) - rt.discount_value)
              ELSE COALESCE(rt.total_cost, rt.package_price, 0)
            END -
            COALESCE((SELECT SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END)
                      FROM repair_payments rp WHERE rp.ticket_id = rt.id), 0)) AS amt,
            rt.created_at
          FROM repair_tickets rt
          WHERE ${scope('rt', url)} AND rt.client_id IN ${LIVE_CLIENT_IDS}
            AND rt.status NOT IN ('cancelled', 'refunded') AND COALESCE(rt.cancel_pending, 0) = 0
            AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered')
        ) WHERE amt > 0
      )
    `).get();

    // ── الموقف المالي (لينا − علينا) ─────────────────────────────
    const NOT_FIXED = (col) => `(${col} IS NULL OR ${col} NOT IN (SELECT id FROM warehouses WHERE type = 'fixed_assets'))`;
    const dev = conn.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(purchase_cost), 0) AS cost,
        COALESCE(SUM(expected_price), 0) AS retail
      FROM devices WHERE ${scope('', url)} AND status = 'in_stock' AND ${NOT_FIXED('warehouse_id')}`).get() || {};
    const acc = conn.prepare(`SELECT COALESCE(SUM(quantity), 0) AS n,
        COALESCE(SUM(quantity * COALESCE(purchase_price, 0)), 0) AS cost,
        COALESCE(SUM(quantity * COALESCE(NULLIF(sell_price, 0), sale_price, 0)), 0) AS retail
      FROM accessories WHERE ${scope('', url)} AND is_active = 1 AND quantity > 0 AND ${NOT_FIXED('warehouse_id')}`).get() || {};
    const partsInv = conn.prepare(`SELECT COALESCE(SUM(qty), 0) AS n,
        COALESCE(SUM(qty * COALESCE(unit_cost, 0)), 0) AS cost,
        COALESCE(SUM(qty * COALESCE(sell_price, 0)), 0) AS retail
      FROM repair_parts WHERE ${scope('', url)} AND qty > 0 AND ${NOT_FIXED('warehouse_id')}`).get() || {};
    const tw = conn.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(balance), 0) AS bal
      FROM transfer_wallets WHERE ${scope('', url)} AND is_active = 1`).get() || {};
    const repairBox = conn.prepare(`SELECT COUNT(*) AS n,
        COALESCE(SUM(CASE WHEN rp.kind = 'refund' THEN -rp.amount ELSE rp.amount END), 0) AS bal
      FROM repair_payments rp
      WHERE ${scope('rp', url)}
        AND rp.created_at > COALESCE((SELECT MAX(c.closed_at) FROM repair_day_closings c
          WHERE c.branch_id IS rp.branch_id AND (c.reopened_at IS NULL OR c.reopened_at = '')), '0000-01-01 00:00:00')`).get() || {};
    const loans = conn.prepare(`SELECT COALESCE(SUM(lr.amount - COALESCE((SELECT SUM(lp.amount) FROM safe_transactions lp
          WHERE lp.deleted_at IS NULL AND lp.type = 'withdrawal' AND lp.sub_type = 'loan_payment'
            AND lp.reference_type = 'loan' AND lp.reference_id = lr.id), 0)), 0) AS outstanding
      FROM safe_transactions lr
      WHERE lr.deleted_at IS NULL AND lr.type = 'deposit' AND lr.sub_type = 'loan_received' AND ${scope('lr', url)}`).get() || {};

    // أرصدة المحافظ بالنوع — من استعلام المحافظ نفسه
    const wb = walletBalanceSql(url);
    const byTypeRows = conn.prepare(`
      SELECT COALESCE(type, 'cash') AS t, ROUND(SUM(balance), ${dp()}) AS v
      FROM (${wb.sql}) GROUP BY COALESCE(type, 'cash')`).all();
    const byType = { cash: 0, mobile_wallet: 0, bank: 0 };
    for (const r of byTypeRows) byType[r.t in byType ? r.t : 'cash'] += Number(r.v) || 0;

    const suppliersOweUs = conn.prepare('SELECT MAX(0, COALESCE(?, 0) - COALESCE(?, 0)) AS v')
      .get(supplierAgg.payable, supplierAgg.net).v;

    const assets = [
      { key: 'devices', label: 'الأجهزة في المخزن (بالتكلفة)', amount: rr(dev.cost), hint: `${Number(dev.n) || 0} جهاز · بسعر البيع ${rr(dev.retail).toLocaleString('en-US')}` },
      { key: 'accessories', label: 'الإكسسوار (بالتكلفة)', amount: rr(acc.cost), hint: `${Number(acc.n) || 0} قطعة · بسعر البيع ${rr(acc.retail).toLocaleString('en-US')}` },
      { key: 'repair_parts', label: 'قطع الغيار (بالتكلفة)', amount: rr(partsInv.cost), hint: `${Number(partsInv.n) || 0} قطعة` },
      { key: 'receivable', label: 'حسابات العملاء (ليك عندهم)', amount: rr(clientAgg.receivable), hint: `${Number(clientAgg.debtors) || 0} عميل مدين` },
      { key: 'suppliers_owe', label: 'موردين عليهم فلوس ليك', amount: rr(suppliersOweUs) },
      { key: 'drawer', label: 'النقدية بالدرج', amount: rr(cash.drawer_balance), hint: 'من آخر تقفيل شفت' },
      { key: 'repair_box', label: 'تحصيلات صيانة لسه ماتقفلتش', amount: rr(repairBox.bal), hint: `${Number(repairBox.n) || 0} دفعة · بتنزل الخزنة مع تقفيل يومية الصيانة` },
      { key: 'safe_cash', label: 'النقدية بالخزينة', amount: rr(byType.cash) },
      { key: 'mobile_wallets', label: 'المحافظ الإلكترونية', amount: rr(byType.mobile_wallet) },
      { key: 'bank', label: 'الحسابات البنكية', amount: rr(byType.bank) },
      { key: 'transfer_wallets', label: 'أرصدة محافظ التحويلات', amount: rr(tw.bal), hint: `${Number(tw.n) || 0} محفظة` },
    ];
    const liabilities = [
      { key: 'payable', label: 'حسابات الموردين (ليهم عندك)', amount: rr(supplierAgg.payable), hint: `${Number(supplierAgg.creditors) || 0} مورد دائن` },
      { key: 'clients_credit', label: 'أرصدة دائنة للعملاء', amount: rr(clientAgg.credit) },
      { key: 'loans', label: 'قروض لسه ماتسددتش', amount: rr(loans.outstanding) },
      { key: 'partners_pending', label: 'أرباح شركاء متوزّعة ومادفعتش', amount: rr(partnersPending.total) },
    ];
    const sumAmt = (arr) => rr(arr.reduce((t, x) => t + (Number(x.amount) || 0), 0));
    const totalAssets = sumAmt(assets); const totalLiabilities = sumAmt(liabilities);
    const position = {
      assets, liabilities,
      total_assets: totalAssets,
      total_liabilities: totalLiabilities,
      net: rr(totalAssets - totalLiabilities),
      inventory_total: rr((Number(dev.cost) || 0) + (Number(acc.cost) || 0) + (Number(partsInv.cost) || 0)),
      liquid_total: rr((Number(cash.drawer_balance) || 0) + (Number(repairBox.bal) || 0)
        + byType.cash + byType.mobile_wallet + byType.bank + (Number(tw.bal) || 0)),
      at: new Date().toISOString(),
    };
    const summary = {
      totalClientsBalance: rr(clientAgg.receivable),
      clientsCreditBalance: rr(clientAgg.credit),
      clientsNetBalance: rr(clientAgg.net),
      totalSuppliersBalance: rr(supplierAgg.payable),
      suppliersNetBalance: rr(supplierAgg.net),
      totalSafeBalance: rr(cash.safe_balance),
      drawerBalance: rr(cash.drawer_balance),
      cashInShop: rr(cash.total),
      totalPartnersBalance: rr(partnersData.total_investment - partnersData.total_withdrawals),
      partnersPendingDistributions: rr(partnersPending.total),
      clientsCount: Number(clientAgg.cnt) || 0,
      debtorsCount: Number(clientAgg.debtors) || 0,
      suppliersCount: Number(supplierAgg.cnt) || 0,
      creditorsCount: Number(supplierAgg.creditors) || 0,
      partnersCount: Number(partnersData.cnt) || 0,
    };

    return {
      success: true,
      position,
      summary,
      clients, suppliers, partners,
      safeWallets: wallets,
      clientsBreakdown,
      clientsAging,
    };
  }

  // ── partner-calculate-profits — db.js:16855 (POST) ────────────
  // الشكل: {ok, month, summary:{…}, distributions:[…]}.
  //
  // كل الأرباح بشظايا `statsSelect` نفسها (الأجهزة/الإكسسوار/قطع POS)،
  // والصيانة = إيراد التذاكر المسلَّمة − تكلفة قطعها. الخصومات =
  // `profitExpenseWhere` (بلا مسحوبات المالك وبلا رأسمالي) + رواتب **برّه**
  // الخزنة فقط — الرواتب داخل الخزنة محسوبة في المصروفات أصلًا، فجمعها
  // مرتين هو الخطأ الذي كان يخصم الراتب مرتين.
  //
  // ⚠️ كل نسبة/توزيع هنا في SQL: النسبة على مال عملية على مال.
  function partnerCalculateProfits(body) {
    // Batch14: mirror 4.3.1 db.js:16886 arithmetic exactly, incl. JS
    // Math.round money rounding (SQL ROUND differs on .005 boundaries),
    // finalize() per-category, orphan delivered-ticket ids in repairs,
    // total_salaries = in+outside, and draws/carry settlement fields.
    // Null body throws TypeError like the original (500), not 400.
    const p = body;
    const month = String(p.month || '').trim();
    const rangeFrom = String(p.from || '').trim();
    const rangeTo = String(p.to || '').trim();
    if (month) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
        return { __status: 400, error: 'صيغة الشهر لازم تكون YYYY-MM' };
      }
    } else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rangeFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(rangeTo)) {
        return { __status: 400, error: 'حدّد month بصيغة YYYY-MM أو from/to بصيغة YYYY-MM-DD' };
      }
      if (rangeFrom > rangeTo) return { __status: 400, error: 'بداية الفترة بعد نهايتها' };
    }
    const partners = conn.prepare(`
      SELECT * FROM partners WHERE status = 'active'
        AND (COALESCE(profit_share_devices, 0) > 0 OR COALESCE(profit_share_accessories, 0) > 0
          OR COALESCE(profit_share_repair_parts, 0) > 0 OR COALESCE(profit_share_repairs, 0) > 0
          OR COALESCE(profit_share_transfers, 0) > 0 OR COALESCE(profit_share_other, 0) > 0
          OR COALESCE(profit_share_all, 0) > 0)
    `).all();
    if (!partners.length) return { ok: false, error: 'لا يوجد شركاء نشطين' };
    const startDate = month ? `${month}-01` : rangeFrom;
    const endDate = month
      ? conn.prepare("SELECT date(@s, '+1 month', '-1 day') AS d").get({ s: startDate }).d
      : rangeTo;
    const range = { start: startDate, end: endDate };
    const scale = 10 ** dp();
    const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
    const finalize = (row) => {
      const revenue = r2(row && row.revenue); const cost = r2(row && row.cost);
      return { count: Number((row && row.count) || 0), profit: r2(revenue - cost) };
    };
    const devices = finalize(conn.prepare(`SELECT ${statsSelect('devices')} FROM sales s
      LEFT JOIN devices d ON d.id = s.device_id
      WHERE 1=1 AND date(s.created_at) BETWEEN @start AND @end`).get(range));
    const accessories = finalize(conn.prepare(`SELECT ${statsSelect('accessories')}
      FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id
      WHERE 1=1 AND am.type = 'sale' AND date(am.created_at) BETWEEN @start AND @end`).get(range));
    let repairParts = { count: 0, profit: 0 };
    try {
      repairParts = finalize(conn.prepare(`SELECT ${statsSelect('repair_parts_pos')}
        FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id
        WHERE 1=1 AND date(rps.created_at) BETWEEN @start AND @end`).get(range));
    } catch (_e) { /* جدول قد لا يكون موجوداً */ }
    let repairs = { count: 0, profit: 0 };
    try {
      const delivered = conn.prepare(`
        SELECT DISTINCT ticket_id FROM repair_events
        WHERE 1=1 AND event_type = 'status_change' AND to_status = 'delivered'
        AND date(created_at) BETWEEN @start AND @end`).all(range);
      const ticketIds = (delivered || []).map((r) => r.ticket_id).filter(Boolean);
      if (ticketIds.length > 0) {
        const ph = ticketIds.map(() => '?').join(',');
        const revenue = Number(conn.prepare(`
          SELECT COALESCE(SUM(total_cost), 0) AS total FROM repair_tickets
          WHERE 1=1 AND id IN (${ph})`).get(...ticketIds)?.total || 0);
        const partsCost = Number(conn.prepare(`
          SELECT COALESCE(SUM(rtp.qty * rtp.unit_cost), 0) AS total
          FROM repair_ticket_parts rtp
          WHERE rtp.ticket_id IN (${ph}) AND rtp.status IN ('consumed','deducted','damaged')`)
          .get(...ticketIds)?.total || 0);
        repairs = { count: ticketIds.length, profit: r2(revenue - partsCost) };
      }
    } catch (_e) { /* جدول الصيانة قد لا يكون موجوداً */ }
    let transfers = { count: 0, profit: 0 };
    try {
      transfers = conn.prepare(`
        SELECT COUNT(*) AS count, COALESCE(SUM(commission), 0) AS profit FROM money_transfers
        WHERE 1=1 AND independent = 1 AND voided_at IS NULL
        AND date(created_at) BETWEEN @start AND @end`).get(range) || transfers;
    } catch (_e) { /* جدول قد لا يكون موجوداً */ }
    let other = { count: 0, profit: 0 };
    try {
      other = conn.prepare(`
        SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS profit FROM safe_transactions
        WHERE 1=1 AND deleted_at IS NULL AND type = 'deposit'
          AND (sub_type = 'revenue' OR affects_profit = 1)
          AND date(created_at) BETWEEN @start AND @end`).get(range) || other;
    } catch (_e) { /* الجدول قد لا يكون موجوداً */ }
    const totalExpenses = Number(conn.prepare(`
      SELECT COALESCE(SUM(st.amount), 0) AS total FROM safe_transactions st
      WHERE ${profitExpenseWhere('st')} AND st.deleted_at IS NULL AND 1=1
        AND date(st.created_at) BETWEEN @start AND @end`).get(range)?.total || 0);
    let salariesInSafe = 0; let salariesOutsideSafe = 0;
    try {
      salariesInSafe = Number(conn.prepare(`
        SELECT COALESCE(SUM(st.amount), 0) AS total FROM safe_transactions st
        WHERE st.reference_type = 'salary' AND st.deleted_at IS NULL AND 1=1
          AND date(st.created_at) BETWEEN @start AND @end`).get(range)?.total || 0);
      salariesOutsideSafe = Number(conn.prepare(`
        SELECT COALESCE(SUM(es.net_salary), 0) AS total FROM employee_salaries es
        WHERE 1=1 AND es.payment_status = 'paid'
          AND date(es.payment_date) BETWEEN @start AND @end
          AND NOT EXISTS (SELECT 1 FROM safe_transactions st
            WHERE st.reference_type = 'salary' AND st.reference_id = es.id
              AND st.deleted_at IS NULL)`).get(range)?.total || 0);
    } catch (_e) { /* جدول المرتبات قد لا يكون موجوداً */ }
    const totalSalaries = r2(salariesInSafe + salariesOutsideSafe);
    const grossByCat = {
      devices: devices.profit, accessories: accessories.profit,
      repair_parts: repairParts.profit, repairs: repairs.profit,
      transfers: Number(transfers.profit || 0), other: Number(other.profit || 0),
    };
    const totalGrossProfit = Object.values(grossByCat).reduce((a, v) => a + v, 0);
    const totalDeductions = r2(totalExpenses + salariesOutsideSafe);
    const totalNetProfit = r2(totalGrossProfit - totalDeductions);
    const positiveBase = Object.values(grossByCat).reduce((sum, v) => sum + Math.max(0, v), 0);
    const catCount = Object.keys(grossByCat).length;
    const netByCat = {};
    for (const k of Object.keys(grossByCat)) {
      const gross = grossByCat[k];
      const ded = totalDeductions <= 0 ? 0
        : positiveBase > 0 ? totalDeductions * (Math.max(0, gross) / positiveBase)
        : totalDeductions / catCount;
      netByCat[k] = r2(gross - ded);
    }
    const distributions = partners.map((partner) => {
      const eff = (() => { const n = (v) => Number(v) || 0; const all = n(partner.profit_share_all);
        const pick = (cat) => { const own = n(partner[`profit_share_${cat}`]);
          return own > 0 ? own : (['devices','accessories','repair_parts','repairs'].includes(cat) ? all : 0); };
        return { devices: pick('devices'), accessories: pick('accessories'),
          repair_parts: pick('repair_parts'), repairs: pick('repairs'),
          transfers: pick('transfers'), other: pick('other'), all }; })();
      const shareOf = (net, pct) => (pct > 0 ? Math.max(0, net) * (pct / 100) : 0);
      const shares = {
        devices: shareOf(netByCat.devices, eff.devices),
        accessories: shareOf(netByCat.accessories, eff.accessories),
        repair_parts: shareOf(netByCat.repair_parts, eff.repair_parts),
        repairs: shareOf(netByCat.repairs, eff.repairs),
        transfers: shareOf(netByCat.transfers, eff.transfers),
        other: shareOf(netByCat.other, eff.other),
      };
      const totalShare = Object.values(shares).reduce((a, v) => a + v, 0);
      return {
        partner_id: partner.id, partner_name: partner.name,
        partnership_type: partner.partnership_type,
        profit_share_devices: eff.devices, profit_share_accessories: eff.accessories,
        profit_share_repair_parts: eff.repair_parts, profit_share_repairs: eff.repairs,
        profit_share_transfers: eff.transfers, profit_share_other: eff.other,
        profit_share_all: eff.all,
        devices_profit_gross: grossByCat.devices,
        accessories_profit_gross: grossByCat.accessories,
        repair_parts_profit_gross: grossByCat.repair_parts,
        repairs_profit_gross: grossByCat.repairs,
        transfers_profit_gross: grossByCat.transfers,
        other_profit_gross: grossByCat.other,
        devices_profit: netByCat.devices, accessories_profit: netByCat.accessories,
        repair_parts_profit: netByCat.repair_parts, repairs_profit: netByCat.repairs,
        transfers_profit: netByCat.transfers, other_profit: netByCat.other,
        other_revenue_count: Number(other.count || 0),
        repair_parts_sales_count: repairParts.count,
        repairs_count: repairs.count, transfers_count: Number(transfers.count || 0),
        partner_devices_share: r2(shares.devices),
        partner_accessories_share: r2(shares.accessories),
        partner_repair_parts_share: r2(shares.repair_parts),
        partner_repairs_share: r2(shares.repairs),
        partner_transfers_share: r2(shares.transfers),
        partner_other_share: r2(shares.other),
        total_share: r2(totalShare),
      };
    });
    return {
      ok: true, month: month || null,
      summary: {
        devices_sales_count: devices.count,
        devices_profit_gross: grossByCat.devices, devices_profit: netByCat.devices,
        accessories_sales_count: accessories.count,
        accessories_profit_gross: grossByCat.accessories,
        accessories_profit: netByCat.accessories,
        repair_parts_sales_count: repairParts.count,
        repair_parts_profit_gross: grossByCat.repair_parts,
        repair_parts_profit: netByCat.repair_parts,
        repairs_count: repairs.count,
        repairs_profit_gross: grossByCat.repairs, repairs_profit: netByCat.repairs,
        other_revenue_count: Number(other.count || 0),
        other_profit_gross: grossByCat.other, other_profit: netByCat.other,
        transfers_count: Number(transfers.count || 0),
        transfers_profit_gross: grossByCat.transfers,
        transfers_profit: netByCat.transfers,
        total_expenses: totalExpenses, total_salaries: totalSalaries,
        salaries_in_safe: r2(salariesInSafe),
        salaries_outside_safe: r2(salariesOutsideSafe),
        total_deductions: totalDeductions,
        gross_profit: r2(totalGrossProfit), net_profit: totalNetProfit,
        has_negative_net: Object.values(netByCat).some((v) => v < 0),
        period: { from: startDate, to: endDate },
      },
      distributions: distributions.map((d) => {
        const upto = partnerDraws.isMonth(month) ? month : String(endDate || '').slice(0, 7);
        if (!partnerDraws.isMonth(upto)) return d;
        const st = partnerDraws.settlementFor(conn, d.partner_id, upto, d.total_share);
        return { ...d, draws_deducted: st.draws_deducted, draws_count: st.draws_count,
          carry_in: st.carry_in, net_payable: st.net_payable };
      }),
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // تقرير الضريبة ولقطة الزكاة — db.js:32371 · :32598
  //
  // الأول يقرأ من ثلاثة مصادر بضريبة مسجَّلة، والثاني يجمع النقدية
  // والمخزون والديون في لقطة واحدة. كلاهما كان «قيد التنفيذ» في الشاشة،
  // وهما آخر مسارين تناديهما تبويبات التقارير.
  // ══════════════════════════════════════════════════════════════════

  // ══════════════════════════════════════════════════════════════════
  // تعديل بند في فاتورة — db.js:9235 · PUT /edit-invoice-item
  //
  // آخر مسار تناديه شاشة التقارير (زرّ «تعديل الفاتورة» في تبويب
  // الفواتير ← `js/invoice-edit.js`). كتابة، لا قراءة: يعدّل السعر والخصم
  // والمدفوع، ويعكس قيد الدرج القديم ويكتب الجديد، ويسجّل التعديل في
  // `audit_log`.
  //
  // كل مبلغ يُحسب **داخل SQL**: الضريبة (`vatInsideGross` للأجهزة،
  // `vatOnNet` لغيرها)، والإجمالي، والربح. الكود يمرّر المدخلات ويقرأ
  // الصفّ بعد الكتابة — لا ضرب ولا طرح على المال هنا (t94).
  // ══════════════════════════════════════════════════════════════════

  /**
   * يكتب سطر تدقيق — `logAudit` عندهم (db/middleware.js:916): الفشل
   * يُبتلع ولا يُسقط العملية، و`user_id` هو مستخدم الجلسة.
   *
   * عندنا المستخدمون في `auth_users` وجدولهم `users` قد يكون فارغًا،
   * والعمود مربوط به بمفتاح خارجي: نكتب المعرّف إن وُجد صفّه في
   * `users` (كما في قواعد مُرحَّلة/مبذورة)، وإلا NULL بدل رمي FOREIGN
   * KEY — الاسم محفوظ في `details` على أي حال.
   */
  function auditWrite(action, details, userId) {
    try {
      const uid = userId != null
        && conn.prepare('SELECT id FROM users WHERE id = ?').get(userId)
        ? userId : null;
      conn.prepare('INSERT INTO audit_log (action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* logAudit عندهم يبتلع الخطأ */ }
  }

  /** فرع الجهاز — `ownBranchOnly` عندهم (db.js:381): حارس لا عرض. */
  function ownBranch() {
    const row = conn.prepare('SELECT branch_id FROM sync_control WHERE id = 1').get();
    return row && row.branch_id ? Number(row.branch_id) : 1;
  }

  /** تقريب مال لخانات العملة — `roundMoney` عندهم (db/money.js:41). */
  function roundMoneySql(dp, value) {
    return conn.prepare('SELECT ROUND(@v, @dp) AS v').get({ v: value, dp }).v;
  }

  /**
   * الآجل على صف بيعة جهاز — `supplierDueOfSaleRow` (db.js:1819):
   * السعر − الخصم + الرسوم الإضافية − المدفوع، ولا سالب، مقرَّبًا.
   * الرسوم جزء من الآجل كما وقت البيع، وإلا بقي فرق على دفتر المورد.
   */
  function supplierDueDevice(dp, row, sell, off, settled) {
    if (!row.buyer_supplier_id) return 0;
    return conn.prepare(
      'SELECT MAX(ROUND(@sell - @off + @fees - MAX(@paid, 0), @dp), 0) AS due',
    ).get({ sell, off, fees: Number(row.extra_fees) || 0, paid: settled, dp }).due;
  }

  /** الآجل على صف إكسسوار/قطعة: الإجمالي − المدفوع، ولا سالب (بلا تقريب). */
  function supplierDueTotal(total, paid) {
    return conn.prepare('SELECT MAX(@total - MAX(@paid, 0), 0) AS due')
      .get({ total, paid }).due;
  }

  /**
   * فرق الآجل على دفتر المورد — `supplierSaleEditAdjust` (db.js:1834)
   * فوق `supplierSaleLedger` (db.js:1792): قيد فرق واحد فقط (قيد البيع
   * الأصلي لا يُلمس)، ورصيد المورد المخزَّن يتحرّك معه، والقيد يحمل
   * `balance_before/after` وملحوظة `(الآجل old → new)`. الآجل زاد →
   * قيد `sale` بالفرق (يقلّل ما ندين به)، قلّ → `sale_return`.
   * مورد محذوف → `supplier_not_found` كما عندهم (يُترجم 500 في الأعلى).
   */
  function supplierEditAdjust(dp, supplierId, oldDue, newDue, invoiceNumber, refId, user) {
    if (!supplierId) return;
    const diff = conn.prepare('SELECT ROUND(@new - @old, @dp) AS diff')
      .get({ new: newDue, old: oldDue, dp }).diff;
    if (Math.abs(diff) < 0.005) return;
    const amt = roundMoneySql(dp, Math.abs(diff));
    if (!(amt > 0)) return;
    const sup = conn.prepare('SELECT id, name, balance FROM suppliers WHERE id = ?').get(supplierId);
    if (!sup) throw new Error('supplier_not_found');
    const reverse = diff < 0;
    const before = roundMoneySql(dp, Number(sup.balance) || 0);
    const after = conn.prepare('SELECT ROUND(@before + @delta, @dp) AS v')
      .get({ before, delta: reverse ? amt : -amt, dp }).v;
    conn.prepare('UPDATE suppliers SET balance = ? WHERE id = ?').run(after, supplierId);
    conn.prepare(`
      INSERT INTO supplier_transactions (supplier_id, type, amount, balance_before, balance_after,
        reference_type, reference_id, notes, created_by)
      VALUES (?, ?, ?, ?, ?, 'pos_sale_edit', ?, ?, ?)`)
      .run(supplierId, reverse ? 'sale_return' : 'sale', amt, before, after, refId,
        'تعديل فاتورة بيعة للمورد'
          + (invoiceNumber ? ' - فاتورة ' + invoiceNumber : '')
          + ` (الآجل ${oldDue} → ${newDue})`,
        user || 'system');
  }

  /**
   * المدير الذي طابقت كلمة المرور — تحقق موحّد (auth.verifyAdminOnConn):
   * base_role=admin حصرًا (manager مرفوض، كان مقبولًا)، نشط، غير
   * مقفل، ومدير مربوط بفرع آخر لا يعتمد من جهاز هذا الفرع. قفل
   * الجلسة في editInvoiceItem يبقى فوقه لأن الفشل هنا بلا حساب منسوب.
   */
  function verifiedAdminFor(password) {
    if (typeof password !== 'string' || !password.trim()) return null;
    const r = verifyAdminOnConn(conn, { password, source: 'edit-invoice-item' });
    return r.ok ? { id: r.user.id, username: r.user.username, role: 'admin' } : null;
  }

  function adminPasswordOk(password) {
    return verifiedAdminFor(password) !== null;
  }

  /**
   * قفل اعتماد المدير — عندهم على كائن الجلسة نفسه
   * (`adminVerifyFailedAttempts/LockedUntil`، db.js:9260): خمس محاولات
   * فاشلة → قفل 30 دقيقة، ويزول بنجاح أو بانقضاء المدة أو بجلسة جديدة.
   * جلستنا تُبنى من `auth_sessions` كل طلب، فالحالة هنا خريطة بمعرّف
   * الجلسة داخل العملية — نفس عمر حالة الأصل (ذاكرة العملية) ونفس
   * النطاق (الجلسة لا المستخدم). نكتب الحقلين على كائن الجلسة أيضًا
   * كما عندهم، لمن يقرأهما من الكائن نفسه.
   */
  const adminVerifyState = new Map();
  function verifyStateOf(session) {
    const key = session && session.id != null
      ? `s:${session.id}`
      : `u:${session ? session.userId : ''}:${session ? session.username : ''}`;
    let st = adminVerifyState.get(key);
    if (!st) {
      st = {
        failed: Number(session && session.adminVerifyFailedAttempts) || 0,
        lockedUntil: Number(session && session.adminVerifyLockedUntil) || 0,
      };
      adminVerifyState.set(key, st);
    }
    return st;
  }
  function syncVerifyState(session, st) {
    if (session) {
      session.adminVerifyFailedAttempts = st.failed;
      session.adminVerifyLockedUntil = st.lockedUntil;
    }
  }

  /**
   * PUT /edit-invoice-item — db.js:9234-9705 حرفًا في الترتيب والرسائل:
   * دور `admin` وحده (`requireAdmin`، المدير مرفوض) قبل قراءة الحقول،
   * ثم تحقق الحقول والمبالغ، ثم كلمة مرور المدير أخيرًا مع القفل.
   * الموزِّع (`elos-db.js`) يمرّر الجسم والجلسة فقط؛ كل البوابات هنا
   * حتى لا ينعكس ترتيب التحقق بين طبقتين.
   */
  function editInvoiceItem(body, session) {
    if (!session) return { __status: 401, error: 'غير مصرح - يرجى تسجيل الدخول' };
    if (String(session.role || '') !== 'admin') {
      return { __status: 403, error: 'هذه العملية مخصصة للمديرين فقط' };
    }

    const p = body || {};
    const saleId = Number(p.sale_id);
    const itemType = (p.item_type || '').trim(); // device, accessory, repair_part
    const invoiceNumber = (p.invoice_number || '').trim();
    const adminPassword = (p.admin_password || '').trim();
    const editReason = (p.edit_reason || '').trim();

    const newSellPrice = Number(p.new_sell_price);
    const newDiscount = Number(p.new_discount);
    const newPaidAmount = Number(p.new_paid_amount);

    // تغيير طريقة الدفع (اختياري): القيد الجديد على المحفظة الجديدة،
    // والعكس يرجع للقديمة فالرصيدان يتظبطان.
    const newWalletType = ['cash', 'mobile_wallet', 'bank'].includes(p.new_wallet_type)
      ? p.new_wallet_type : null;
    const newWalletIdRaw = p.new_wallet_id ? parseInt(p.new_wallet_id, 10) : null;

    // ✅ Validations — بنفس ترتيب الأصل، وكلها قبل كلمة المرور
    if (!saleId || !itemType || !invoiceNumber) return { __status: 400, error: 'بيانات ناقصة' };
    if (!adminPassword) return { __status: 400, error: 'كلمة مرور المدير مطلوبة' };
    if (!editReason) return { __status: 400, error: 'سبب التعديل مطلوب' };
    if (!['device', 'accessory', 'repair_part'].includes(itemType)) {
      return { __status: 400, error: 'نوع العنصر غير صحيح' };
    }
    if (Number.isNaN(newSellPrice) || newSellPrice < 0) return { __status: 400, error: 'سعر البيع غير صحيح' };
    if (Number.isNaN(newDiscount) || newDiscount < 0) return { __status: 400, error: 'الخصم غير صحيح' };
    if (Number.isNaN(newPaidAmount) || newPaidAmount < 0) return { __status: 400, error: 'المبلغ المدفوع غير صحيح' };

    // ✅ Verify admin password — قفل خمس محاولات/30 دقيقة على الجلسة
    const st = verifyStateOf(session);
    if (st.lockedUntil > Date.now()) {
      const remainingMin = Math.ceil((st.lockedUntil - Date.now()) / 60000);
      auditWrite('INVOICE_EDIT_FAILED', {
        reason: 'admin_verify_rate_limited',
        invoice_number: invoiceNumber,
        sale_id: saleId,
        item_type: itemType,
        requester_username: session.username,
      }, session.userId);
      return {
        __status: 429,
        error: `تم إيقاف محاولات اعتماد المدير مؤقتاً. حاول بعد ${remainingMin} دقيقة`,
      };
    }
    if (st.lockedUntil) {
      st.failed = 0;
      st.lockedUntil = 0;
      syncVerifyState(session, st);
    }

    const verifiedAdmin = verifiedAdminFor(adminPassword);
    if (!verifiedAdmin) {
      st.failed += 1;
      if (st.failed >= 5) st.lockedUntil = Date.now() + (30 * 60 * 1000);
      syncVerifyState(session, st);
      auditWrite('INVOICE_EDIT_FAILED', {
        reason: 'invalid_admin_password',
        invoice_number: invoiceNumber,
        sale_id: saleId,
        item_type: itemType,
        requester_username: session.username,
        failed_attempts: st.failed,
      }, session.userId);
      if (st.failed >= 5) {
        return {
          __status: 403,
          error: 'تم إيقاف محاولات اعتماد المدير لمدة 30 دقيقة بسبب المحاولات الفاشلة',
        };
      }
      return { __status: 401, error: 'كلمة مرور المدير غير صحيحة' };
    }
    st.failed = 0;
    st.lockedUntil = 0;
    syncVerifyState(session, st);

    const dp = Number(readSetting('decimal_places') || 2);
    const { ensureWalletId } = require('../backend/wallet-guard');

    /**
     * عكس القيود القديمة وكتابة القيد الجديد — النمط المشترك للأنواع
     * الثلاثة (db.js:9345/9475/9595): العكس يُنسب لصاحب البيعة الأصلية
     * (user/shift القيد الأصلي، وإلا مستخدم الجلسة) وبـ`category`
     * سلّة النوع؛ والقيد الجديد على محفظة التبديل إن طُلبت وإلا محفظة
     * أول قيد قديم، محلولة بـ`ensureWalletId` (افتراضية النوع عند
     * الغياب)، ومنسوبًا للأصلي أيضًا. `payment_methods` تُزامَن مع
     * المدفوع الجديد شاملة `wallet_id`، أو NULL إن صار صفرًا.
     * `onWalletSwitch(editWalletId)` يحدّث صف البيعة نفسه عند التبديل.
     */
    function reverseAndRebook({ oldEntries, category, newRef, newNote, table, onWalletSwitch }) {
      for (const entry of oldEntries) {
        conn.prepare(`
          INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, shift_id, category, created_at)
          VALUES ('out', ?, 'sale_edit_reversal', ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))`)
          .run(entry.amount,
            `عكس: ${entry.note} (تعديل بواسطة ${verifiedAdmin.username})`,
            entry.wallet_type || 'cash',
            entry.wallet_id,
            entry.user_id != null ? entry.user_id : session.userId,
            entry.username != null ? entry.username : session.username,
            entry.shift_id != null ? entry.shift_id : null,
            category);
      }

      if (newPaidAmount > 0) {
        const primaryWallet = oldEntries.length > 0 ? oldEntries[0] : null;
        const editWalletType = newWalletType || (primaryWallet && primaryWallet.wallet_type) || 'cash';
        const editWalletId = ensureWalletId(conn, editWalletType,
          newWalletType ? newWalletIdRaw : (primaryWallet && primaryWallet.wallet_id));
        if (newWalletType && onWalletSwitch) onWalletSwitch(editWalletType, editWalletId);
        return { primaryWallet, editWalletType, editWalletId };
      }
      conn.prepare(`UPDATE ${table} SET payment_methods = NULL WHERE id = ?`).run(saleId);
      return null;
    }

    function bookNewEntry({ booked, row, ref, note }) {
      const { primaryWallet, editWalletType, editWalletId } = booked;
      const origUserId = primaryWallet && primaryWallet.user_id != null
        ? primaryWallet.user_id
        : (row.user_id != null ? row.user_id : session.userId);
      const origUsername = primaryWallet && primaryWallet.username != null
        ? primaryWallet.username : session.username;
      const origShiftId = primaryWallet && primaryWallet.shift_id != null
        ? primaryWallet.shift_id : null;
      conn.prepare(`
        INSERT INTO cash_ledger (kind, amount, ref, note, wallet_type, wallet_id, user_id, username, shift_id, created_at)
        VALUES ('in', ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))`)
        .run(newPaidAmount, ref, note, editWalletType, editWalletId,
          origUserId, origUsername, origShiftId);
    }

    try {
      let result;

      if (itemType === 'device') {
        // ═══ تعديل بيع جهاز ═══
        const sale = conn.prepare('SELECT * FROM sales WHERE id = ? AND invoice_number = ?')
          .get(saleId, invoiceNumber);
        if (!sale) return { __status: 404, error: 'عملية البيع غير موجودة' };
        if (sale.status === 'returned') return { __status: 409, error: 'لا يمكن تعديل عنصر مرتجع' };

        // السعر شامل الضريبة — تُعاد نسبتها المحفوظة من داخل الإجمالي
        // (`vatInsideGross` db.js:486؛ لا نسبة أو لا إجمالي = لا ضريبة).
        const chk = conn.prepare(`
          SELECT @sell - @off AS net,
                 CASE WHEN COALESCE(@rate, 0) > 0 AND (@sell - @off) > 0
                      THEN ROUND((@sell - @off) - (@sell - @off) / (1 + @rate / 100.0), @dp)
                      ELSE 0 END AS vat`).get({
          sell: newSellPrice, off: newDiscount, rate: sale.vat_rate, dp,
        });
        if (newDiscount > newSellPrice) return { __status: 400, error: 'الخصم لا يمكن أن يتجاوز سعر البيع' };
        if (newPaidAmount > chk.net) return { __status: 400, error: 'المدفوع لا يمكن أن يتجاوز الصافي' };

        // حد الائتمان: آجل البيعات المكتملة الأخرى على فرع الجهاز وحده
        // (`ownBranchOnly`) + الآجل الجديد، وفقط إن بقي آجل جديد.
        if (sale.client_id && newPaidAmount < chk.net) {
          const client = conn.prepare('SELECT * FROM clients WHERE id = ?').get(sale.client_id);
          if (client && client.credit_limit > 0) {
            const otherBalance = conn.prepare(`
              SELECT COALESCE(SUM(
                CASE WHEN status = 'completed'
                     THEN (sell_price - COALESCE(discount, 0) - COALESCE(paid_now, 0))
                     ELSE 0 END), 0) AS bal
              FROM sales WHERE branch_id = ? AND client_id = ? AND id != ?`)
              .get(ownBranch(), sale.client_id, saleId).bal || 0;
            const projected = conn.prepare('SELECT @other + (@net - @paid) AS v')
              .get({ other: otherBalance, net: chk.net, paid: newPaidAmount }).v;
            if (projected > client.credit_limit) {
              return { __status: 400, error: `تجاوز حد الائتمان (${client.credit_limit} ج.م)` };
            }
          }
        }

        const oldValues = {
          sell_price: sale.sell_price,
          discount: sale.discount || 0,
          paid_now: sale.paid_now || 0,
        };

        withTransaction(conn, () => {
          conn.prepare(`
            UPDATE sales SET sell_price = ?, discount = ?, paid_now = ?, vat_amount = ? WHERE id = ?`)
            .run(newSellPrice, newDiscount, newPaidAmount, chk.vat, saleId);

          supplierEditAdjust(dp, sale.buyer_supplier_id,
            supplierDueDevice(dp, sale, sale.sell_price, sale.discount || 0, sale.paid_now || 0),
            supplierDueDevice(dp, sale, newSellPrice, newDiscount, newPaidAmount),
            invoiceNumber, saleId, verifiedAdmin.username);

          const oldEntries = conn.prepare(`
            SELECT * FROM cash_ledger
            WHERE ref = 'sale' AND (note LIKE ? OR note LIKE ?) AND kind = 'in'`)
            .all(`sale#${saleId}%`, `%فاتورة#${saleId}%`);

          const booked = reverseAndRebook({
            oldEntries,
            category: 'sale_edit:device',
            table: 'sales',
            onWalletSwitch: (walletType, walletId) => {
              // كما عندهم حرفًا (db.js:9413) — عمود `sales.wallet_id`
              // غير موجود في مخطط القاعدة الطازجة عند الطرفين، فالتبديل
              // على جهاز مدفوع يرمي هنا ويُترجم 500 بعد التراجع الكامل.
              conn.prepare('UPDATE sales SET payment_method = ?, wallet_id = ? WHERE id = ?')
                .run(walletType, walletId, saleId);
            },
          });
          if (booked) {
            const dev = conn.prepare('SELECT type, model, storage, color FROM devices WHERE id = ?')
              .get(sale.device_id);
            const label = dev
              ? [dev.type, dev.model, dev.storage, dev.color].filter(Boolean).join(' - ')
              : 'جهاز';
            bookNewEntry({
              booked,
              row: sale,
              ref: 'sale',
              note: `بيع ${label} (معدّل بواسطة ${verifiedAdmin.username}) - فاتورة#${saleId}`,
            });
            conn.prepare('UPDATE sales SET payment_methods = ? WHERE id = ?')
              .run(JSON.stringify([{
                method: booked.editWalletType, amount: newPaidAmount, wallet_id: booked.editWalletId,
              }]), saleId);
          }
        });

        result = {
          old_values: oldValues,
          new_values: { sell_price: newSellPrice, discount: newDiscount, paid_now: newPaidAmount },
        };
      } else {
        // ═══ تعديل بيع إكسسوار / قطعة غيار ═══
        // الإكسسوار: بحثه مقيّد بـ`type='sale'` ومرتجعه 409. القطعة:
        // لا فحص مرتجع عندهم أصلًا — المرتجعة تُعدَّل (db.js:9538).
        const isAcc = itemType === 'accessory';
        const table = isAcc ? 'accessory_movements' : 'repair_parts_pos_sales';
        const sale = isAcc
          ? conn.prepare(`SELECT * FROM accessory_movements
                          WHERE id = ? AND invoice_number = ? AND type = 'sale'`)
            .get(saleId, invoiceNumber)
          : conn.prepare('SELECT * FROM repair_parts_pos_sales WHERE id = ? AND invoice_number = ?')
            .get(saleId, invoiceNumber);
        if (!sale) return { __status: 404, error: 'عملية البيع غير موجودة' };
        if (isAcc && sale.status === 'returned') {
          return { __status: 409, error: 'لا يمكن تعديل عنصر مرتجع' };
        }

        // سعر الوحدة صافي من الضريبة؛ الإجمالي = الصافي + الرسوم
        // المحفوظة + ضريبة على الصافي (`vatOnNet` db.js:491).
        // كمية الإكسسوار مطلقة القيمة، والقطعة كما هي (db.js:9449/9542).
        const quantity = isAcc ? Math.abs(sale.quantity || 1) : (sale.quantity || 1);
        const chk = conn.prepare(`
          SELECT @sell * @qty - @off AS net,
                 CASE WHEN COALESCE(@rate, 0) > 0 AND (@sell * @qty - @off) > 0
                      THEN ROUND((@sell * @qty - @off) * @rate / 100.0, @dp)
                      ELSE 0 END AS vat
          `).get({ sell: newSellPrice, qty: quantity, off: newDiscount, rate: sale.vat_rate, dp });
        const keptExtraFees = Number(sale.extra_fees) || 0;
        const totals = conn.prepare(`
          SELECT @net + @fees + @vat AS total,
                 @net + @fees - COALESCE(@cost, 0) * @qty AS profit`)
          .get({ net: chk.net, fees: keptExtraFees, vat: chk.vat, cost: sale.cost_price == null ? null : sale.cost_price, qty: quantity });
        if (newDiscount > newSellPrice * quantity) {
          return { __status: 400, error: 'الخصم لا يمكن أن يتجاوز إجمالي السعر' };
        }
        if (newPaidAmount > totals.total) {
          return { __status: 400, error: 'المدفوع لا يمكن أن يتجاوز الصافي' };
        }

        const oldValues = isAcc
          ? {
            unit_price: sale.unit_price,
            total_price: sale.total_price,
            discount: sale.discount || 0,
            paid_amount: sale.paid_amount || 0,
          }
          : {
            unit_price: sale.unit_price,
            total_price: sale.total_price,
            discount: sale.discount || 0,
            paid_amount: sale.paid_amount || 0,
            profit: sale.profit || 0,
          };

        const ref = isAcc ? `accessory_sale_${saleId}` : `repair_part_sale_${sale.movement_id}`;

        withTransaction(conn, () => {
          if (isAcc) {
            conn.prepare(`
              UPDATE accessory_movements
              SET unit_price = ?, total_price = ?, discount = ?, paid_amount = ?, vat_amount = ?
              WHERE id = ?`)
              .run(newSellPrice, totals.total, newDiscount, newPaidAmount, chk.vat, saleId);
          } else {
            conn.prepare(`
              UPDATE repair_parts_pos_sales
              SET unit_price = ?, total_price = ?, discount = ?, paid_amount = ?, profit = ?, vat_amount = ?
              WHERE id = ?`)
              .run(newSellPrice, totals.total, newDiscount, newPaidAmount, totals.profit, chk.vat, saleId);
          }

          supplierEditAdjust(dp, sale.buyer_supplier_id,
            supplierDueTotal(sale.total_price || 0, sale.paid_amount || 0),
            supplierDueTotal(totals.total, newPaidAmount),
            invoiceNumber, saleId, verifiedAdmin.username);

          const oldEntries = conn.prepare(
            "SELECT * FROM cash_ledger WHERE ref = ? AND kind = 'in'",
          ).all(ref);

          const booked = reverseAndRebook({
            oldEntries,
            category: isAcc ? 'sale_edit:accessory' : 'sale_edit:repair_part',
            table,
            onWalletSwitch: (walletType) => {
              conn.prepare(`UPDATE ${table} SET payment_method = ? WHERE id = ?`)
                .run(walletType, saleId);
            },
          });
          if (booked) {
            const label = isAcc
              ? (conn.prepare('SELECT name FROM accessories WHERE id = ?').get(sale.accessory_id) || {}).name || 'إكسسوار'
              : (conn.prepare('SELECT name FROM repair_parts WHERE id = ?').get(sale.part_id) || {}).name || 'قطعة غيار';
            bookNewEntry({
              booked,
              row: sale,
              ref,
              note: isAcc
                ? `بيع ${label} (معدّل بواسطة ${verifiedAdmin.username})`
                : `بيع قطعة غيار: ${label} (معدّل بواسطة ${verifiedAdmin.username})`,
            });
            conn.prepare(`UPDATE ${table} SET payment_methods = ? WHERE id = ?`)
              .run(JSON.stringify([{
                method: booked.editWalletType, amount: newPaidAmount, wallet_id: booked.editWalletId,
              }]), saleId);
          }
        });

        result = {
          old_values: oldValues,
          new_values: isAcc
            ? {
              unit_price: newSellPrice, total_price: totals.total,
              discount: newDiscount, paid_amount: newPaidAmount,
            }
            : {
              unit_price: newSellPrice, total_price: totals.total,
              discount: newDiscount, paid_amount: newPaidAmount, profit: totals.profit,
            },
        };
      }

      auditWrite('INVOICE_ITEM_EDITED', {
        invoice_number: invoiceNumber,
        sale_id: saleId,
        item_type: itemType,
        old_values: result.old_values,
        new_values: result.new_values,
        new_payment_method: newWalletType || undefined,
        new_wallet_id: newWalletType ? (newWalletIdRaw || 'default') : undefined,
        edit_reason: editReason,
        edited_by: verifiedAdmin.username,
        session_user: session.username,
      }, session.userId);

      return { ok: true, sale_id: saleId, item_type: itemType, ...result };
    } catch (error) {
      auditWrite('INVOICE_EDIT_ERROR', {
        invoice_number: invoiceNumber,
        sale_id: saleId,
        item_type: itemType,
        error: error.message,
      }, session.userId);
      return { __status: 500, error: 'فشل تعديل الفاتورة: ' + error.message };
    }
  }

  /**
   * `vatConfig` — db.js:477 · الإعدادات بمفتاحيها، والنسبة الافتراضية ١٤.
   */
  function vatConfig() {
    const enabled = readSetting('vatEnabled');
    const rate = Number(readSetting('vatRate'));
    return { enabled: enabled === 'true' || enabled === true, rate: (Number.isFinite(rate) && rate > 0) ? rate : 14 };
  }

  /**
   * GET /vat-report — db.js:32371.
   *
   * نسبة الصفّ الذي **لم يُرجع** (`net`) تُضرب في المبلغ داخل SQL، لا في
   * JS: `taxable` و`vat` مبالغ، وضربها في نسبة هنا كان كسرًا لقاعدة t94.
   * فالصفّ يخرج جاهزًا بثلاثة أعمدة محسوبة، والجمع بعدها `SUM`.
   */
  function vatReport(url) {
    // Batch18: mirror db.js:32419 exactly — net clamped 0..1, per-row
    // taxable/vat/returned_ratio roundMoney'd in JS, totals sum the
    // rounded rows, invoices carry no vat_returned field.
    const from = url.searchParams.get('from') || null;
    const to = url.searchParams.get('to') || null;
    const args = {}; if (from) args.from = from; if (to) args.to = to;
    const range = (col) => (from ? ` AND date(${col}) >= date(@from)` : '') + (to ? ` AND date(${col}) <= date(@to)` : '');
    const scale = 10 ** dp();
    const r2 = (v) => Math.round((Number(v) || 0) * scale) / scale;
    const Q = {
      device: `SELECT s.id, s.invoice_number, s.created_at, 'device' AS kind, s.status,
                 (d.type || ' ' || COALESCE(d.model, '')) AS item,
                 COALESCE(c.name, NULLIF(TRIM(COALESCE(s.customer_name, '')), '')) AS customer,
                 (COALESCE(s.sell_price, 0) - COALESCE(s.discount, 0) - COALESCE(s.vat_amount, 0)) AS taxable_gross,
                 COALESCE(s.vat_amount, 0) AS vat_gross,
                 ${EXPR.devices.net} AS net
               FROM sales s LEFT JOIN devices d ON d.id = s.device_id LEFT JOIN clients c ON c.id = s.client_id
               WHERE COALESCE(s.vat_amount, 0) > 0 AND ${scope('s', url)}${range('s.created_at')}`,
      accessory: `SELECT am.id, am.invoice_number, am.created_at, 'accessory' AS kind, am.status,
                 (a.name || ' × ' || ABS(COALESCE(am.quantity, 0))) AS item,
                 COALESCE(c.name, NULLIF(TRIM(COALESCE(am.client_name, '')), '')) AS customer,
                 (ABS(COALESCE(am.total_price, 0)) - COALESCE(am.extra_fees, 0) - COALESCE(am.vat_amount, 0)) AS taxable_gross,
                 COALESCE(am.vat_amount, 0) AS vat_gross,
                 ${EXPR.accessories.net} AS net
               FROM accessory_movements am LEFT JOIN accessories a ON a.id = am.accessory_id LEFT JOIN clients c ON c.id = am.client_id
               WHERE am.type = 'sale' AND COALESCE(am.vat_amount, 0) > 0 AND ${scope('am', url)}${range('am.created_at')}`,
      repair_part: `SELECT rps.id, rps.invoice_number, rps.created_at, 'repair_part' AS kind, rps.status,
                 (rp.name || ' × ' || ABS(COALESCE(rps.quantity, 0))) AS item,
                 COALESCE(c.name, NULLIF(TRIM(COALESCE(rps.client_name, '')), '')) AS customer,
                 (COALESCE(rps.total_price, 0) - COALESCE(rps.extra_fees, 0) - COALESCE(rps.vat_amount, 0)) AS taxable_gross,
                 COALESCE(rps.vat_amount, 0) AS vat_gross,
                 ${EXPR.repair_parts_pos.net} AS net
               FROM repair_parts_pos_sales rps LEFT JOIN repair_parts rp ON rp.id = rps.part_id LEFT JOIN clients c ON c.id = rps.client_id
               WHERE COALESCE(rps.vat_amount, 0) > 0 AND ${scope('rps', url)}${range('rps.created_at')}`,
    };
    const rows = [];
    for (const kind of Object.keys(Q)) rows.push(...conn.prepare(Q[kind]).all(args));
    const byKind = {}; const byDay = new Map(); const invoiceSet = new Set();
    let taxable = 0; let vat = 0; let vatReturned = 0;
    for (const r of rows) {
      const net = Math.max(0, Math.min(1, Number(r.net) || 0));
      const tx = r2(r.taxable_gross * net); const v = r2(r.vat_gross * net); const vr = r2(r.vat_gross * (1 - net));
      taxable += tx; vat += v; vatReturned += vr;
      const k = byKind[r.kind] || (byKind[r.kind] = { rows: 0, taxable: 0, vat: 0, vat_returned: 0 });
      k.rows += 1; k.taxable += tx; k.vat += v; k.vat_returned += vr;
      const day = String(r.created_at || '').slice(0, 10);
      const dd = byDay.get(day) || { day, invoices: new Set(), taxable: 0, vat: 0 };
      dd.taxable += tx; dd.vat += v;
      const invKey = r.invoice_number || (r.kind + '-' + r.id);
      if (net > 0) { dd.invoices.add(invKey); invoiceSet.add(invKey); }
      byDay.set(day, dd);
      r.taxable = tx; r.vat = v; r.returned_ratio = r2(1 - net);
      delete r.taxable_gross; delete r.vat_gross; delete r.net;
    }
    for (const k of Object.values(byKind)) { k.taxable = r2(k.taxable); k.vat = r2(k.vat); k.vat_returned = r2(k.vat_returned); }
    rows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    const cfg = vatConfig();
    return {
      from, to, enabled: cfg.enabled, rate: cfg.rate,
      totals: { invoices: invoiceSet.size, rows: rows.length, taxable: r2(taxable), vat: r2(vat), vat_returned: r2(vatReturned) },
      by_kind: byKind,
      by_day: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
        .map((d) => ({ day: d.day, invoices: d.invoices.size, taxable: r2(d.taxable), vat: r2(d.vat) })),
      invoices: rows.slice(0, 1000),
    };
  }

  /**
   * GET /zakat-business-snapshot — db.js:32598.
   *
   * لقطة الأصول المتداولة: النقدية (خزنة + درج + محافظ التحويل)، وقيمة
   * المخزون بسعر الجملة ثم البيع ثم التكلفة، والديون المدينة والدائنة.
   * كل مجموع في SQL. الأرشيف (عميل/مورد `is_active = 0` أو محذوف) خارج
   * الحساب — نفس شرطهم، وإلا كبر وعاء الزكاة بدينٍ شطبه المحل.
   */
  function zakatBusinessSnapshot(url) {
    const CB = clientBalanceSQL('c');
    const SB = supplierBalanceSQL('s');
    const LIVE_C = `c.is_active = 1 AND c.deleted_at IS NULL`;
    const LIVE_S = `s.is_active = 1 AND s.deleted_at IS NULL`;

    const cash = cashInShopView(url);
    const wallets = safeWalletBalances(url);

    const transferRows = conn.prepare(`
      SELECT name, balance AS value
      FROM transfer_wallets
      WHERE ${scope('', url)} AND is_active = 1 AND balance > 0
      ORDER BY balance DESC, name`).all();
    const transferWallets = conn.prepare(`
      SELECT COALESCE(SUM(balance), 0) AS total
      FROM transfer_wallets
      WHERE ${scope('', url)} AND is_active = 1 AND balance > 0`).get().total;

    const receivables = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN bal > 0 THEN bal ELSE 0 END), 0) AS total
      FROM (SELECT ${CB} AS bal FROM clients c WHERE ${LIVE_C} AND ${scope('c', url)})`).get().total;

    const payables = conn.prepare(`
      SELECT COALESCE(SUM(CASE WHEN bal > 0 THEN bal ELSE 0 END), 0) AS total
      FROM (SELECT ${SB} AS bal FROM suppliers s WHERE ${LIVE_S} AND ${scope('s', url)})`).get().total;

    const receivableRows = conn.prepare(`
      SELECT name, bal AS value FROM (
        SELECT c.name, ${CB} AS bal FROM clients c WHERE ${LIVE_C} AND ${scope('c', url)}
      ) WHERE bal > 0 ORDER BY bal DESC, name`).all();
    const payableRows = conn.prepare(`
      SELECT name, bal AS value FROM (
        SELECT s.name, ${SB} AS bal FROM suppliers s WHERE ${LIVE_S} AND ${scope('s', url)}
      ) WHERE bal > 0 ORDER BY bal DESC, name`).all();

    // التقييم: الجملة، ثم البيع، ثم التكلفة. الأصول الثابتة ليست للبيع.
    const devicesValue = conn.prepare(`
      SELECT COALESCE(SUM(
        MAX(COALESCE(d.quantity, 1), 0) *
        COALESCE(NULLIF(d.wholesale_price, 0), NULLIF(d.expected_price, 0), d.purchase_cost, 0)
      ), 0) AS total
      FROM devices d LEFT JOIN warehouses w ON w.id = d.warehouse_id
      WHERE ${scope('d', url)} AND d.status IN ('in_stock', 'available', 'متاح', 'reserved')
        AND COALESCE(w.type, '') <> 'fixed_assets'`).get().total;

    const accessoriesValue = conn.prepare(`
      SELECT COALESCE(SUM(
        MAX(COALESCE(a.quantity, 0), 0) *
        COALESCE(NULLIF(a.wholesale_price, 0), NULLIF(a.sale_price, 0), NULLIF(a.sell_price, 0), a.purchase_price, 0)
      ), 0) AS total
      FROM accessories a LEFT JOIN warehouses w ON w.id = a.warehouse_id
      WHERE ${scope('a', url)} AND a.is_active = 1 AND COALESCE(a.quantity, 0) > 0
        AND COALESCE(w.type, '') <> 'fixed_assets'`).get().total;

    const repairPartsValue = conn.prepare(`
      SELECT COALESCE(SUM(
        MAX(COALESCE(rp.qty, 0), 0) *
        COALESCE(NULLIF(rp.wholesale_price, 0), NULLIF(rp.sell_price, 0), rp.unit_cost, 0)
      ), 0) AS total
      FROM repair_parts rp LEFT JOIN warehouses w ON w.id = rp.warehouse_id
      WHERE ${scope('rp', url)} AND COALESCE(rp.qty, 0) > 0
        AND COALESCE(w.type, '') <> 'fixed_assets'`).get().total;

    const customStockValue = conn.prepare(`
      SELECT COALESCE(SUM(
        MAX(COALESCE(wi.quantity, 0), 0) *
        COALESCE(NULLIF(wi.wholesale_price, 0), NULLIF(wi.sell_price, 0), wi.purchase_price, 0)
      ), 0) AS total
      FROM warehouse_items wi JOIN warehouses w ON w.id = wi.warehouse_id
      WHERE ${scope('w', url)} AND wi.is_active = 1 AND COALESCE(wi.quantity, 0) > 0
        AND COALESCE(w.type, '') <> 'fixed_assets'`).get().total;

    // Batch18: rr() on every output (db.js:32744) — unrounded sums
    // leaked .005 fractions into cash/receivables.
    const scale = 10 ** dp();
    const rr = (v) => Math.round((Number(v) || 0) * scale) / scale;
    return {
      success: true,
      asOf: new Date().toISOString(),
      cash: rr(cash.total + transferWallets),
      cashBreakdown: {
        safeBalance: rr(cash.safe_balance),
        drawerBalance: rr(cash.drawer_balance),
        transferWallets: rr(transferWallets),
        safeWallets: wallets.map((w) => ({ name: w.name, value: rr(w.balance) })),
        transferWalletRows: transferRows.map((w) => ({ name: w.name, value: rr(w.value) })),
      },
      inventory: rr(devicesValue + accessoriesValue + repairPartsValue + customStockValue),
      inventoryBreakdown: {
        devices: rr(devicesValue),
        accessories: rr(accessoriesValue),
        repairParts: rr(repairPartsValue),
        customStock: rr(customStockValue),
      },
      receivables: rr(receivables),
      payables: rr(payables),
      receivableRows: receivableRows.map((r) => ({ name: r.name, value: rr(r.value) })),
      payableRows: payableRows.map((r) => ({ name: r.name, value: rr(r.value) })),
    };
  }

  /**
   * السلف القائمة — db.js:18537.
   *
   * السلفة صفّ `deposit` بالنوع الفرعي `loan_received`، وسدادها `withdrawal`
   * بالنوع الفرعي `loan_payment` ومرجع `loan`. القائمة تُرجع **غير المسدَّد
   * وحده** (`outstanding > 0.005`) — سلفة سُدِّدت ليست دَينًا، وعرضها في شاشة
   * «السلف القائمة» يجعل صاحب المحل يظنّها قائمة.
   *
   * الفلترة بعد الحساب لا في SQL: `SUM` على جدول فرعي مع `HAVING` تعطي نفس
   * النتيجة، لكن الأصل يحسب `outstanding` في JavaScript ثم يفلتر — والنصّ هنا
   * يتبع الأصل حرفًا حتى لا يختلف التقريب.
   */
  function loansOutstanding() {
    // كل إيداع sub_type='loan_received' = قرض. المتبقّي = المبلغ − مجموع السدادات
    // المربوطة بيه. الحساب والترشيح داخل SQL (قاعدة t94: لا حساب مال في JS)،
    // و«paid» يبقى في الشكل لأن الأصل يعيده.
    return conn.prepare(`
      SELECT lr.id, lr.amount, lr.description, lr.created_at, lr.wallet_type, lr.wallet_id,
        COALESCE((
          SELECT SUM(lp.amount) FROM safe_transactions lp
          WHERE lp.deleted_at IS NULL AND lp.type = 'withdrawal' AND lp.sub_type = 'loan_payment'
            AND lp.reference_type = 'loan' AND lp.reference_id = lr.id
        ), 0) AS paid,
        (lr.amount - COALESCE((
          SELECT SUM(lp.amount) FROM safe_transactions lp
          WHERE lp.deleted_at IS NULL AND lp.type = 'withdrawal' AND lp.sub_type = 'loan_payment'
            AND lp.reference_type = 'loan' AND lp.reference_id = lr.id
        ), 0)) AS outstanding
      FROM safe_transactions lr
      WHERE lr.deleted_at IS NULL AND lr.type = 'deposit' AND lr.sub_type = 'loan_received'
        AND (lr.amount - COALESCE((
          SELECT SUM(lp.amount) FROM safe_transactions lp
          WHERE lp.deleted_at IS NULL AND lp.type = 'withdrawal' AND lp.sub_type = 'loan_payment'
            AND lp.reference_type = 'loan' AND lp.reference_id = lr.id
        ), 0)) > 0.005
      ORDER BY lr.created_at ASC
    `).all();
  }


  // ══════════════════════════════════════════════════════════════════
  // GET /clients — db.js:12723 (any method; stats / id / list+filter+
  // sort+page). Batch18 sweep: the route previously bypassed this layer
  // (no branch scope, no stats/filter/sort/page, reduced row shape).
  // Security (PARTIAL): stats today_collected legs are branch-scoped
  // (original sums all branches, db.js:12781) and ?id= is gated by
  // canAccessBranch (original fetches any branch by id, db.js:12822);
  // HQ-device admin keeps review access, bound/non-HQ see own branch.
  // ══════════════════════════════════════════════════════════════════
  const CLIENT_TIERS = { vip_purchases: 50000, late_balance: 3000, late_days: 30, new_days: 30, high_debt: 5000 };
  const AR_FOLD = [['أ','ا'],['إ','ا'],['آ','ا'],['ٱ','ا'],['ة','ه'],['ى','ي'],['ؤ','و'],['ئ','ي'],
    ['ـ',''],['ً',''],['ٌ',''],['ٍ',''],['َ',''],['ُ',''],['ِ',''],['ّ',''],['ْ',''],['ٰ','']];
  const arFoldSQL = (expr) => AR_FOLD.reduce((acc, [f, t]) => `REPLACE(${acc}, '${f}', '${t}')`, `LOWER(${expr})`);
  const arFold = (v) => { let o = String(v == null ? '' : v).toLowerCase(); for (const [f, t] of AR_FOLD) o = o.split(f).join(t); return o; };
  const effectiveTypeSQL = (A) => {
    const hasSale = `EXISTS(SELECT 1 FROM sales s WHERE s.client_id = ${A}.id)`;
    const hasRepair = `EXISTS(SELECT 1 FROM repair_tickets rt WHERE rt.client_id = ${A}.id AND rt.status NOT IN ('cancelled','refunded') AND COALESCE(rt.cancel_pending, 0) = 0 AND (COALESCE(rt.ledger_defer, 0) = 0 OR rt.status = 'delivered'))`;
    return `(CASE WHEN ${A}.client_type = 'both' THEN 'both'
      WHEN ${hasSale} AND ${hasRepair} THEN 'both'
      WHEN ${hasRepair} AND NOT ${hasSale} THEN 'repair'
      WHEN ${hasSale} THEN 'sales' ELSE ${A}.client_type END)`;
  };
  const tierSQL = (tier, A) => {
    if (tier === 'vip') return `(${A}.category = 'vip' OR COALESCE((SELECT SUM(s.sell_price - s.discount) FROM sales s WHERE s.client_id = ${A}.id AND s.status = 'completed'), 0) > ${CLIENT_TIERS.vip_purchases})`;
    if (tier === 'new') return `(julianday('now','localtime') - julianday(date(${A}.created_at)) <= ${CLIENT_TIERS.new_days})`;
    if (tier === 'late') return `(${clientBalanceSQL(A)} > ${CLIENT_TIERS.late_balance} AND julianday('now','localtime') - julianday(date(COALESCE(${A}.last_visit, ${A}.created_at))) > ${CLIENT_TIERS.late_days})`;
    return null;
  };

  function clientsRoute(url) {
    const id = url.searchParams.get('id');
    const q = (url.searchParams.get('q') || '').trim();
    const dpv = Number(readSetting('decimal_places') || 2);
    const r2c = (v) => roundMoney(Number(v) || 0, dpv);

    if (url.searchParams.get('stats') === 'true') {
      const row = conn.prepare(`
        WITH bal_rows AS MATERIALIZED (
          SELECT c.id, c.name, c.created_at, c.phone, ${clientBalanceSQL('c')} AS bal
          FROM clients c WHERE c.is_active = 1 AND ${scope('c', url)}
        )
        SELECT COUNT(*) AS total_clients,
          COALESCE(SUM(CASE WHEN bal > 0.005 THEN bal ELSE 0 END), 0) AS total_debt,
          COUNT(CASE WHEN bal > 0.005 THEN 1 END) AS debtors_count,
          COALESCE(SUM(CASE WHEN bal < 0 THEN -bal ELSE 0 END), 0) AS total_credit,
          COUNT(CASE WHEN bal < 0 THEN 1 END) AS creditors_count,
          COALESCE(AVG(bal), 0) AS avg_balance,
          COALESCE(MAX(bal), 0) AS highest_debt,
          COUNT(CASE WHEN date(created_at) >= date('now','localtime','start of month') THEN 1 END) AS new_this_month,
          COUNT(CASE WHEN bal > ${CLIENT_TIERS.high_debt} THEN 1 END) AS high_debt_count,
          COUNT(CASE WHEN phone IS NULL OR TRIM(phone) = '' THEN 1 END) AS no_phone_count,
          (SELECT name FROM bal_rows ORDER BY bal DESC LIMIT 1) AS top_name,
          (SELECT bal FROM bal_rows ORDER BY bal DESC LIMIT 1) AS top_bal
        FROM bal_rows`).get() || {};
      const top = row.top_name !== undefined ? { name: row.top_name, bal: row.top_bal } : null;
      const todayCollected = conn.prepare(`
        SELECT
          COALESCE((SELECT SUM(s.paid_now) FROM sales s
                    WHERE s.paid_now > 0 AND s.status = 'completed' AND ${scope('s', url)}
                      AND date(s.created_at) = date('now','localtime')), 0)
        + COALESCE((SELECT SUM(st.amount) FROM safe_transactions st
                    WHERE st.deleted_at IS NULL AND st.reference_type = 'client_payment' AND ${scope('st', url)}
                      AND date(st.created_at) = date('now','localtime')), 0)
        + COALESCE((SELECT SUM(cl.amount) FROM cash_ledger cl
                    WHERE cl.kind = 'in' AND cl.ref LIKE 'client_payment_%' AND ${scope('cl', url)}
                      AND date(cl.created_at) = date('now','localtime')), 0)
        AS total`).get() || {};
      return {
        total_clients: Number(row.total_clients) || 0,
        total_debt: r2c(row.total_debt),
        debtors_count: Number(row.debtors_count) || 0,
        total_credit: r2c(row.total_credit),
        creditors_count: Number(row.creditors_count) || 0,
        avg_balance: r2c(row.avg_balance),
        highest_debt: r2c(row.highest_debt),
        highest_debt_name: top && Number(top.bal) > 0 ? top.name : null,
        new_this_month: Number(row.new_this_month) || 0,
        today_collected: r2c(todayCollected.total),
        high_debt_count: Number(row.high_debt_count) || 0,
        no_phone_count: Number(row.no_phone_count) || 0,
        tiers: CLIENT_TIERS,
      };
    }

    if (id) {
      const client = conn.prepare(`
        SELECT c.*, ${clientBalanceSQL('c')} AS balance,
          ${clientInvoiceCountSQL('c')} AS invoice_count
        FROM clients c WHERE c.id = ? AND c.is_active = 1`).get(Number(id));
      if (!client || !canAccessBranch(client.branch_id)) return null;
      return client;
    }

    let baseSql = `
      SELECT c.id, c.name, c.phone, c.address, c.created_at, c.credit_limit,
        c.category, c.client_type, ${effectiveTypeSQL('c')} AS effective_type,
        c.last_visit, c.visit_count, c.notes, c.opening_balance,
        COALESCE(c.loyalty_points, 0) AS loyalty_points,
        ${clientBalanceSQL('c')} AS balance,
        ${clientInvoiceCountListSQL('c')} AS invoice_count,
        COALESCE((SELECT SUM(s.sell_price - s.discount) FROM sales s
                  WHERE s.client_id = c.id AND s.status = 'completed'), 0) AS total_purchases,
        COALESCE(c.last_visit, (SELECT MAX(s.created_at) FROM sales s WHERE s.client_id = c.id)) AS last_activity
      FROM clients c
      WHERE c.is_active = 1 AND ${scope('c', url)}`;
    const args = [];
    let where = ' AND c.is_active = 1';
    if (q) {
      where += ` AND (${arFoldSQL('c.name')} LIKE ? OR c.phone LIKE ? OR ${arFoldSQL('c.address')} LIKE ?)`;
      args.push(`%${arFold(q)}%`, `%${q}%`, `%${arFold(q)}%`);
    }
    const BAL = clientBalanceSQL('c');
    const filter = url.searchParams.get('filter') || 'all';
    if (filter === 'debt') where += ` AND ${BAL} > 0.005`;
    else if (filter === 'credit') where += ` AND ${BAL} < -0.005`;
    else if (filter === 'zero') where += ` AND ABS(${BAL}) <= 0.005`;
    else if (filter === 'sales') where += ` AND ${effectiveTypeSQL('c')} IN ('sales','both')`;
    else if (filter === 'repair') where += ` AND ${effectiveTypeSQL('c')} IN ('repair','both')`;
    const cats = (url.searchParams.get('categories') || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (cats.length) {
      const parts = cats.map((c) => tierSQL(c, 'c')).filter(Boolean);
      if (parts.length) where += ` AND (${parts.join(' OR ')})`;
    }
    const SORTS = { id: 'c.id', name: 'c.name', balance: BAL, invoices: 'invoice_count', date: 'COALESCE(c.last_visit, c.created_at)' };
    const sortKey = SORTS[url.searchParams.get('sort')] || 'c.id';
    const dir = String(url.searchParams.get('dir') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    baseSql = baseSql.replace('WHERE c.is_active = 1', 'WHERE 1=1' + where);

    const page = url.searchParams.get('page');
    if (page) {
      const pageSizeRaw = parseInt(url.searchParams.get('pageSize'), 10) || 50;
      const pg = Math.min(100000, Math.max(1, parseInt(page, 10) || 1));
      const pageSize = Math.min(200, Math.max(10, pageSizeRaw));
      const offset = (pg - 1) * pageSize;
      const total = conn.prepare(`SELECT COUNT(*) AS total FROM clients c WHERE ${scope('c', url)} AND 1=1${where}`).get(...args)?.total || 0;
      const data = conn.prepare(`${baseSql} ORDER BY ${sortKey} ${dir} LIMIT ? OFFSET ?`).all(...args, pageSize, offset);
      return {
        data,
        pagination: {
          page: pg, pageSize, total,
          totalPages: Math.ceil(total / pageSize),
          hasNext: pg * pageSize < total,
          hasPrev: pg > 1,
        },
      };
    }
    baseSql += ` ORDER BY ${sortKey} ${dir}` + (url.searchParams.get('all') === '1' ? '' : ' LIMIT 500');
    return conn.prepare(baseSql).all(...args);
  }

  return {
    currentBranch,
    isHq,
    scope,
    skuKey,
    useBranch,
    runWithBranch,
    boundBranch,
    readSetting,
    clientBalanceSQL,
    settings,
    branches,
    branchScopes,
    paymentWallets,
    accessories,
    repairParts,
    sales,
    accessoryMovements,
    warehouses,
    deviceBrands,
    inventoryStats,
    inventoryReport,
    inventoryList,
    safeBalance,
    safeTransactions,
    dashboardTimeseries,
    dashboardKpis,
    // المرحلة 14
    repairPartsPosSales,
    repairs,
    purchases,
    shiftClosings,
    shiftClosingDetails,
    canAccessBranch,
    clientsRoute,
    dashboardAlerts,
    drawerWalletsBalance,
    loyaltySummary,
    moneyTransfers,
    mySalesTarget,
    reminders,
    repairPartsPurchases,
    heldSettings,
    heldInvoices,
    heldInvoiceDetail,
    shortageSummary,
    shortages,
    oldReturnsStatus,
    currentBranchInfo,
    topClients,
    repairsKpis,
    // المرحلة 15 — S1: شاشة التقارير
    safeBalanceFull,
    cashBalance,
    salesReturnFees,
    moneyTransfersSummary,
    dashboardExtraProfits,
    suppliers,
    supplierTransactions,
    productSearch,
    damagedItems,
    warehouseItems,
    accessoryPurchases,
    purchaseReturns,
    repairPartsPurchaseReturns,
    purchaseInvoices,
    purchaseInvoice,
    partners,
    partnerDistributions,
    salesGeneralStats,
    loansOutstanding,
    profitStatement,
    exportCsv,
    repairPartsSales,
    repairsDamagedParts,
    accessoryHistory,
    deviceHistory,
    repairPartHistory,
    invoiceByNumber,
    devicesList,
    cashInShopView,
    generalAccountsSummary,
    partnerCalculateProfits,
    vatReport,
    zakatBusinessSnapshot,
    editInvoiceItem,
    adminPasswordOk,
  };
}

// `supplierBalanceSQL` مُصدَّرة لأن `src/backend/suppliers.js` يحتاج **نفس
// النصّ** عند إعادة اشتقاق الرصيد بعد الاستيراد. نسخة ثانية هناك تعني رقمين
// لنفس المورد — وهي العلّة نفسها التي أُصلحت في رصيد العميل.
module.exports = { createViews, skuKey, coerce, supplierBalanceSQL };
