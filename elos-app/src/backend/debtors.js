'use strict';

/**
 * 💸 المديونيات + تذكير واتساب — `db.js:29237-29446` و`db/debt-reminder.js`.
 *
 *   العرض: كل من يرى العملاء، بنفس رصيد ونطاق صفحة العملاء.
 *   الإرسال: **صاحب المحل وحده** (`requireAdmin`) ولعملاء فرع الجهاز فقط.
 *   المبلغ وكشف الحساب يُبنيان لحظة الإرسال الفعلي.
 *
 * ⚠️ حدّ هذه الشريحة (مُعلن): **لا ناقل واتساب**. الأصل يعرف حالة الاتصال من
 * `main/whatsapp-service.js`؛ هذا المنتج لا يملك اتصال واتساب، فالحالة تُبنى
 * من الإعدادات وتُبلَّغ `connected:false, status:'unknown'` بصدق — لا ادّعاء
 * اتصال ولا `can_send:true` كاذبة. النتيجة أن `debtors/remind` يردّ 409
 * `wa_not_ready` كما يفعل الأصل حين يكون الرقم غير متصل، ويعمل `dry_run`
 * كاملًا لأنه كل ما يمكن تنفيذه محليًا.
 */

const { ValidationError, NotFoundError, ForbiddenError } = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, roundMoney } = require('./money');
const { readSetting, currentBranchId } = require('./settings');
const debtReminder = require('./debt-reminder');
const { clientBalanceSQL } = require('../main/balance-sql');

/** تطبيع عربي كامل — نفس `AR_FOLD` في `db.js:1858` (لا مجموعة فرعية). */
const AR_FOLD = [
  ['\u0623', '\u0627'], ['\u0625', '\u0627'], ['\u0622', '\u0627'], ['\u0671', '\u0627'],
  ['\u0629', '\u0647'], ['\u0649', '\u064A'], ['\u0624', '\u0648'], ['\u0626', '\u064A'],
  ['\u0640', ''],
  ['\u064B', ''], ['\u064C', ''], ['\u064D', ''],
  ['\u064E', ''], ['\u064F', ''], ['\u0650', ''],
  ['\u0651', ''], ['\u0652', ''], ['\u0670', ''],
];

function arNorm(value) {
  let out = String(value == null ? '' : value).toLowerCase();
  for (const [from, to] of AR_FOLD) out = out.split(from).join(to);
  return out;
}

const arNormSQL = (expr) => AR_FOLD
  .reduce((acc, [from, to]) => `REPLACE(${acc}, '${from}', '${to}')`, `LOWER(${expr})`);

/** `WA_CAMPAIGN_LIST_SQL` — db.js:29039، مستخدمة لبطاقة الحملة النشطة. */
const WA_CAMPAIGN_LIST_SQL = `
  SELECT c.*,
    COALESCE(SUM(CASE WHEN r.status='pending' THEN 1 ELSE 0 END),0) AS cnt_pending,
    COALESCE(SUM(CASE WHEN r.status='queued' THEN 1 ELSE 0 END),0)  AS cnt_queued,
    COALESCE(SUM(CASE WHEN r.status='sent' THEN 1 ELSE 0 END),0)    AS cnt_sent,
    COALESCE(SUM(CASE WHEN r.status IN ('failed','no_whatsapp') THEN 1 ELSE 0 END),0) AS cnt_failed,
    COALESCE(SUM(CASE WHEN r.status='cancelled' THEN 1 ELSE 0 END),0) AS cnt_cancelled
  FROM whatsapp_campaigns c
  LEFT JOIN whatsapp_campaign_recipients r ON r.campaign_id = c.id`;

class DebtorBackend {
  /** @param {{db: import('../db').AppDatabase, views?: object}} opts */
  constructor({ db, views } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة المديونيات');
    this.app = db;
    this.views = views || null;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _dp() { return moneyDp(this.conn); }

  /** `branchScope(alias, url)` — db.js:348. */
  _scope(alias, url) {
    if (this.views && typeof this.views.scope === 'function') return this.views.scope(alias, url);
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${currentBranchId(this.conn)}`;
  }

  /** `ownBranchOnly(alias)` — db.js:381. */
  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${currentBranchId(this.conn)}`;
  }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  /**
   * `debtorRows(url, opts)` — db.js:2156 حرفًا.
   * صفوف المديونين برصيد `clientBalanceSQL` نفسه، لا بمعادلة محلية: صفحة
   * المديونيات وصفحة العملاء وكشف الحساب يجب أن تقول الرقم نفسه.
   */
  debtorRows(url, opts) {
    const o = opts || {};
    const scope = o.ownOnly ? this._own('c') : this._scope('c', url);
    let where = `c.is_active = 1 AND ${scope}`;
    const args = {};
    const q = String(o.q || '').trim();
    if (q) {
      where += ` AND (${arNormSQL('c.name')} LIKE @qn OR c.phone LIKE @q OR ${arNormSQL('c.address')} LIKE @qn)`;
      args.q = `%${q}%`;
      args.qn = `%${arNorm(q)}%`;
    }
    return this.conn.prepare(`
      WITH bal AS MATERIALIZED (
        SELECT c.id, c.name, c.phone, c.address, c.branch_id, c.credit_limit,
               COALESCE(c.last_visit, (SELECT MAX(s.created_at) FROM sales s WHERE s.client_id = c.id)) AS last_activity,
               ${clientBalanceSQL('c')} AS balance
        FROM clients c WHERE ${where}
      )
      SELECT * FROM bal WHERE balance > ${debtReminder.DEBT_EPS}
    `).all(args);
  }

  /**
   * حالة الواتساب — `debtWaState` (db.js:29242) بلا ناقل.
   * كل حقل يعني ما يعني: `connected:false` لأن لا اتصال قائم، و`can_send`
   * تتبع الاتصال فيكون الرفض صادقًا لا مصطنعًا.
   */
  waState(session) {
    const on = (v) => v === '1' || v === true;
    const enabled = on(readSetting('whatsappEnabled', this.conn)) && on(readSetting('whatsappRiskAccepted', this.conn));
    const configured = parseFloat(readSetting('whatsappDailyCap', this.conn)) || 50;
    let active = null;
    try {
      active = this.conn.prepare(
        `${WA_CAMPAIGN_LIST_SQL} WHERE c.kind = ? AND c.status IN ('active','paused') GROUP BY c.id ORDER BY c.id DESC LIMIT 1`
      ).get(debtReminder.KIND) || null;
    } catch (_e) { active = null; }
    const isOwner = !!session && String(session.role) === 'admin';
    return {
      enabled,
      connected: false,
      paused: false,
      status: 'unknown',
      daily_cap: configured,
      configured_cap: configured,
      sent_today: 0,
      warmup: null,
      active_campaign: active,
      is_owner: isOwner,
      can_send: false, // لا ناقل ⇒ لا إرسال. القيمة تتبع الاتصال لا الدور.
    };
  }

  /** `debtNotReady(wa)` — db.js:29268. */
  _notReady(wa) {
    if (!wa.enabled) return { reason: 'disabled', error: 'خدمة واتساب مش متفعّلة — فعّلها من الإعدادات ← واتساب' };
    if (!wa.connected) return { reason: 'not_connected', error: 'رقم واتساب مش متصل على جهاز السيرفر' };
    if (wa.paused) return { reason: 'paused', error: 'الإرسال واتساب متوقف مؤقتاً' };
    return null;
  }

  /**
   * GET /debtors — db.js:29277.
   * `?page=1&pageSize=100&q=&sort=balance|name|last_reminder|last_activity&dir=desc|asc`
   *
   * الفرز والترقيم والملخّص كما في الأصل حرفًا — والملخّص يُحسب على **كل**
   * الصفوف قبل الترقيم لا على الصفحة، وإلا تغيّر الرقم بتغيّر الصفحة.
   */
  list(query = {}, url, session) {
    const q = query || {};
    let rows;
    try {
      rows = debtReminder.annotate(this.conn, this.debtorRows(url, { q: q.q }));
    } catch (e) {
      throw new ValidationError('debtors', 'q', `فشل جلب المديونيات: ${e.message}`);
    }
    const cfg = debtReminder.readSettings(this.conn);

    const summary = {
      debtors_count: rows.length,
      total_debt: roundMoney(rows.reduce((s, r) => s + (Number(r.balance) || 0), 0), this._dp()),
      no_phone_count: rows.filter((r) => !r.phone_ok).length,
      in_cooldown_count: rows.filter((r) => r.in_cooldown).length,
      pending_count: rows.filter((r) => r.pending_reminder).length,
      other_branch_count: rows.filter((r) => !r.own_branch).length,
    };

    const sortKey = String(q.sort || 'balance');
    const asc = String(q.dir || (sortKey === 'name' ? 'asc' : 'desc')).toLowerCase() === 'asc';
    const val = {
      balance: (r) => Number(r.balance) || 0,
      name: (r) => String(r.name || ''),
      last_reminder: (r) => String(r.last_sent_at || ''),
      last_activity: (r) => String(r.last_activity || ''),
    }[sortKey] || ((r) => Number(r.balance) || 0);

    rows.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'ar');
      return (asc ? c : -c) || (Number(a.id) - Number(b.id));
    });

    const pageSize = Math.min(200, Math.max(1, parseInt(q.pageSize, 10) || 100));
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const data = rows.slice((page - 1) * pageSize, page * pageSize);
    const wa = this.waState(session);

    return {
      data, total: rows.length, page, pageSize, summary, wa, can_send: wa.can_send, settings: cfg,
    };
  }

  /**
   * POST /debtors/remind — db.js:29318.
   *
   * `body: { client_ids?, all?, exclude_ids?, q?, force_cooldown?, attach_statement?, template?, dry_run? }`
   *
   * الترتيب في الأصل مقصود: التحقق من الصلاحية والدور، ثم بناء الصفوف
   * والتخطيط، ثم — وقبل أي كتابة — بوابة `wa_not_ready`. `dry_run` يمرّ من
   * البوابة عمدًا لأنه لا يرسل شيئًا.
   */
  remind(payload = {}, url, session) {
    if (!session || String(session.role) !== 'admin') {
      throw new ForbiddenError('debtors', 'الإرسال لصاحب المحل بس');
    }
    const p = payload || {};
    const all = p.all === true;
    const ids = Array.isArray(p.client_ids)
      ? [...new Set(p.client_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
      : [];
    const excludeIds = Array.isArray(p.exclude_ids)
      ? p.exclude_ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    if (!all && !ids.length) throw new ValidationError('debtors', 'client_ids', 'اختار عميل واحد على الأقل');
    if (ids.length > debtReminder.MAX_BULK) {
      throw new ValidationError('debtors', 'client_ids', `الحد الأقصى ${debtReminder.MAX_BULK} عميل`);
    }

    const cfg = debtReminder.readSettings(this.conn);
    let template = cfg.template;
    if (typeof p.template === 'string' && p.template.trim()) {
      if (p.template.length > 2000) {
        throw new ValidationError('debtors', 'template', 'نص الرسالة طويل (الحد 2000 حرف)');
      }
      template = p.template.trim();
    }
    const attach = typeof p.attach_statement === 'boolean' ? p.attach_statement : cfg.attach_statement;
    const force = p.force_cooldown === true;
    const dryRun = p.dry_run === true;

    const wa = this.waState(session);
    const notReady = this._notReady(wa);
    if (!dryRun && notReady) {
      // 409 مع جسم يحمل `code` — الشاشة تترجمه إلى رسالة إعداد، لا إلى «خطأ».
      return {
        __status: 409,
        body: {
          success: false, code: 'wa_not_ready', reason: notReady.reason, error: notReady.error,
        },
      };
    }

    // ⚠️ بلا `ownOnly`: الأصل يمرّر نطاق العرض هنا، و`plan` هو الذي يرفض
    //    «فرع تاني» بسبب مفهوم (`skipped.other_branch`). لو حصرنا الصفوف
    //    بالفرع لاختفت هذه الحالة وصار الرفض «not_debtor» — رسالة خاطئة.
    const rows = debtReminder.annotate(
      this.conn,
      this.debtorRows(url, { q: all ? p.q : null })
    );
    const single = !all && ids.length === 1;
    const { eligible, skipped } = debtReminder.plan(rows, { clientIds: ids, all, excludeIds, force });
    const shop = debtReminder.shopSettings(this.conn);
    const renderJson = JSON.stringify({ template, attach_statement: attach });
    const pendingAhead = () => this.conn.prepare(
      "SELECT COUNT(*) n FROM whatsapp_send_queue WHERE status IN ('pending','sending')"
    ).get().n;

    if (single) {
      const one = (k) => skipped[k].length > 0;
      if (one('not_debtor')) {
        return { __status: 409, body: { success: false, code: 'not_debtor', error: 'العميل ده مالوش مديونية' } };
      }
      if (one('other_branch')) {
        return { __status: 409, body: { success: false, code: 'other_branch', error: 'العميل ده تبع فرع تاني — يتبعتله من جهاز فرعه' } };
      }
      if (one('bad_phone')) {
        return { __status: 400, body: { success: false, code: 'bad_phone', error: 'رقم العميل مش صالح للواتساب' } };
      }
      if (one('pending')) {
        return { __status: 409, body: { success: false, code: 'pending', error: 'فيه تذكير للعميل ده في الطابور بالفعل' } };
      }
      if (one('cooldown')) {
        const c = skipped.cooldown[0];
        return {
          __status: 409,
          body: {
            success: false,
            code: 'cooldown',
            last_sent_at: c.last_sent_at,
            cooldown_until: c.cooldown_until,
            by_phone: !!c.by_phone,
            error: c.by_phone
              ? `الرقم ده اتبعتله تذكير ${String(c.last_sent_at || '').slice(0, 10)} (لعميل تاني بنفس الرقم) — تبعته تاني؟`
              : `اتبعتله تذكير ${String(c.last_sent_at || '').slice(0, 10)} — تبعته تاني؟`,
          },
        };
      }
      if (one('duplicate_phone')) {
        const d = skipped.duplicate_phone[0];
        return {
          __status: 409,
          body: {
            success: false, code: 'duplicate_phone', same_as: d.same_as || null,
            error: 'فيه تذكير في الطابور لعميل تاني بنفس الرقم — استنى لما يتبعت',
          },
        };
      }
      const r = eligible[0];
      if (!r) {
        return { __status: 409, body: { success: false, code: 'not_eligible', error: 'العميل ده مش مؤهل للإرسال دلوقتي' } };
      }
      const ahead = pendingAhead();
      const rate = Math.max(1, Number(wa.daily_cap) || 1);
      const est = { daily_rate: rate, ahead, estimated_days: Math.max(1, Math.ceil((ahead + 1) / rate)) };
      if (dryRun) {
        return { __status: 200, body: Object.assign({ ok: true, dry_run: true, mode: 'direct', queued: 1, skipped }, est) };
      }
      const amount = roundMoney(Number(r.balance) || 0, this._dp());
      const preview = debtReminder.renderText(
        template,
        { name: (r.name || '').trim(), amount: debtReminder.fmtMoney(amount, shop, this.conn), shop: shop.companyName },
        shop
      );
      const info = this.conn.prepare(`INSERT INTO whatsapp_send_queue
        (phone_raw, phone_e164, customer_name, message_text, origin, client_id, render_json, amount_snapshot)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(String(r.phone || ''), r.phone_e164, r.name || null, preview, debtReminder.ORIGIN, r.id, renderJson, amount);
      this._audit('DEBT_REMINDER_ENQUEUE', { mode: 'direct', client_id: r.id, amount, force }, session.userId);
      return {
        __status: 200,
        body: Object.assign({ ok: true, dry_run: false, mode: 'direct', queued: 1, queue_id: Number(info.lastInsertRowid), skipped }, est),
      };
    }

    if (eligible.length > debtReminder.MAX_BULK) {
      throw new ValidationError('debtors', 'client_ids', `الحد الأقصى ${debtReminder.MAX_BULK} عميل في المرة`);
    }
    const camp = this.conn.prepare(
      "SELECT * FROM whatsapp_campaigns WHERE kind = ? AND status IN ('active','paused') ORDER BY id DESC LIMIT 1"
    ).get(debtReminder.KIND);
    const ahead = camp
      ? this.conn.prepare("SELECT COUNT(*) n FROM whatsapp_campaign_recipients WHERE campaign_id = ? AND status IN ('pending','queued')").get(camp.id).n
      : 0;
    const limit = debtReminder.dailyLimit(this.conn);
    const rate = Math.max(1, Math.min(limit, Number(wa.daily_cap) || limit));
    const sentTodayDebt = debtReminder.sentToday(this.conn);
    const remainingToday = Math.max(0, rate - sentTodayDebt);
    const estOf = (n) => {
      const total = ahead + n;
      const days = !n ? 0 : (total <= remainingToday ? 1 : 1 + Math.ceil((total - remainingToday) / rate));
      return { daily_rate: rate, sent_today: sentTodayDebt, remaining_today: remainingToday, ahead, estimated_days: days };
    };

    if (dryRun && !eligible.length) {
      return {
        __status: 400,
        body: { success: false, dry_run: true, code: 'none_eligible', error: 'مفيش عملاء مؤهلين للإرسال', skipped },
      };
    }
    if (dryRun) {
      return {
        __status: 200,
        body: Object.assign({
          ok: true,
          dry_run: true,
          mode: 'campaign',
          campaign_id: camp ? camp.id : null,
          campaign_status: camp ? camp.status : null,
          queued: eligible.length,
          skipped,
        }, estOf(eligible.length)),
      };
    }
    if (!eligible.length) {
      return { __status: 400, body: { success: false, code: 'none_eligible', error: 'مفيش عملاء مؤهلين للإرسال', skipped } };
    }

    const already = [];
    const out = this._tx(() => {
      let cid = camp ? camp.id : null;
      const opts = JSON.stringify({ attach_statement: attach });
      if (!cid) {
        const d = new Date();
        const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        cid = this.conn.prepare(`INSERT INTO whatsapp_campaigns (name, message_template, daily_limit, created_by, kind, options_json)
          VALUES (?, ?, ?, ?, ?, ?)`).run(
          `تذكير مديونية — ${day}`, template, limit, (session && session.username) || null, debtReminder.KIND, opts
        ).lastInsertRowid;
      } else {
        // القالب والإرفاق يُطبَّقان على كل المنتظرين في الحملة (حملة واحدة نشطة في المرة)
        this.conn.prepare('UPDATE whatsapp_campaigns SET message_template = ?, options_json = ? WHERE id = ?').run(template, opts, cid);
      }
      const ins = this.conn.prepare(`INSERT OR IGNORE INTO whatsapp_campaign_recipients (campaign_id, phone_e164, display_name, sources, client_id)
        VALUES (?, ?, ?, 'debt_reminder', ?)`);
      let n = 0;
      for (const r of eligible) {
        const res = ins.run(cid, r.phone_e164, (r.name || '').trim() || null, r.id);
        if (res.changes) n++; else already.push({ id: r.id, name: r.name });
      }
      this.conn.prepare('UPDATE whatsapp_campaigns SET total_recipients = total_recipients + ? WHERE id = ?').run(n, cid);
      return { cid, n };
    });

    skipped.already_in_campaign = already;
    this._audit('DEBT_REMINDER_ENQUEUE', {
      mode: 'campaign', campaign_id: out.cid, recipients: out.n, force,
    }, session.userId);
    const status = this.conn.prepare('SELECT status FROM whatsapp_campaigns WHERE id = ?').get(out.cid).status;
    return {
      __status: 200,
      body: Object.assign({
        ok: true,
        dry_run: false,
        mode: 'campaign',
        campaign_id: Number(out.cid),
        campaign_status: status,
        queued: out.n,
        skipped,
      }, estOf(out.n)),
    };
  }
  // ══════════════════════════════════════════════════════════════════
  // حملات واتساب المحلية — wa-campaigns/add/action (كانت 501: شاشة
  // التسويق تعرض قائمة ميتة). الجداول موجودة أصلًا؛ الإرسال الحي يبقى
  // EXTERNAL_BLOCKED (لا ناقل متصل) فالحملة تُنشأ `paused` بصدق ولا
  // تُدّعى نشطة، والاستئناف بلا اتصال يبقيها موقوفة مع السبب.
  // ══════════════════════════════════════════════════════════════════
  campaignsList() {
    const campaigns = this.conn.prepare(
      `${WA_CAMPAIGN_LIST_SQL} GROUP BY c.id ORDER BY c.id DESC LIMIT 200`
    ).all();
    return { ok: true, campaigns, connected: false };
  }

  campaignAdd(payload = {}, actor = {}) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('debtors', 'ليس لديك صلاحية لإنشاء حملة');
    }
    const p = payload || {};
    const name = String(p.name || '').trim().slice(0, 200);
    const template = String(p.message_template || '').trim().slice(0, 4000);
    if (!name) throw new ValidationError('debtors', 'name', 'اكتب اسم الحملة');
    if (!template) throw new ValidationError('debtors', 'message_template', 'اكتب نص الرسالة');
    const dailyLimit = Math.max(1, Math.min(1000, parseInt(p.daily_limit, 10) || 20));
    const raw = Array.isArray(p.recipients) ? p.recipients : [];
    if (!raw.length) throw new ValidationError('debtors', 'recipients', 'اختار مستلمين للحملة');
    if (raw.length > 5000) throw new ValidationError('debtors', 'recipients', 'الحد الأقصى 5000 مستلم في الحملة');
    const seen = new Set();
    const recipients = [];
    for (const r of raw) {
      const phone = String((r && r.phone_e164) || '').replace(/[^0-9+]/g, '');
      if (!/^\+?[0-9]{8,15}$/.test(phone) || seen.has(phone)) continue;
      seen.add(phone);
      recipients.push({
        phone,
        name: r && r.name ? String(r.name).slice(0, 200) : null,
        sources: r && r.sources ? String(r.sources).slice(0, 200) : null,
        lastSale: (r && r.last_sale_at) || null,
        lastRepair: (r && r.last_repair_at) || null,
      });
    }
    if (!recipients.length) {
      throw new ValidationError('debtors', 'recipients', 'لا مستلمين بأرقام صالحة');
    }
    const out = this._tx(() => {
      const cid = this.conn.prepare(
        `INSERT INTO whatsapp_campaigns (name, message_template, daily_limit, status, total_recipients, created_by, kind)
         VALUES (?, ?, ?, 'paused', ?, ?, 'marketing')`
      ).run(name, template, dailyLimit, recipients.length, (actor && actor.username) || null).lastInsertRowid;
      const ins = this.conn.prepare(
        `INSERT OR IGNORE INTO whatsapp_campaign_recipients
           (campaign_id, phone_e164, display_name, sources, last_sale_at, last_repair_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const r of recipients) ins.run(cid, r.phone, r.name, r.sources, r.lastSale, r.lastRepair);
      return Number(cid);
    });
    this._audit('WA_CAMPAIGN_CREATE', { campaign_id: out, recipients: recipients.length }, actor.userId);
    return {
      ok: true, id: out, total_recipients: recipients.length,
      status: 'paused', connected: false,
      reason: 'واتساب غير متصل — الحملة محفوظة موقوفة ولن تُرسل حتى يتصل الرقم',
    };
  }

  campaignAction(payload = {}, actor = {}) {
    if (actor && String(actor.role) === 'viewer') {
      throw new ForbiddenError('debtors', 'ليس لديك صلاحية لإدارة الحملات');
    }
    const p = payload || {};
    const id = parseInt(p.id, 10);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('debtors', 'id', 'معرف الحملة غير صحيح');
    const action = String(p.action || '');
    if (!['pause', 'resume', 'cancel'].includes(action)) {
      throw new ValidationError('debtors', 'action', 'إجراء غير صحيح');
    }
    const camp = this.conn.prepare('SELECT * FROM whatsapp_campaigns WHERE id = ?').get(id);
    if (!camp) throw new NotFoundError('debtors', `الحملة #${id}`, 'الحملة غير موجودة');
    if (camp.status === 'completed' || camp.status === 'cancelled') {
      throw new ValidationError('debtors', 'action', 'الحملة منتهية ولا تقبل إجراءات');
    }
    let status = camp.status;
    let reason = null;
    if (action === 'pause') {
      this.conn.prepare("UPDATE whatsapp_campaigns SET status = 'paused' WHERE id = ?").run(id);
      status = 'paused';
    } else if (action === 'cancel') {
      this._tx(() => {
        this.conn.prepare("UPDATE whatsapp_campaigns SET status = 'cancelled' WHERE id = ?").run(id);
        this.conn.prepare(
          "UPDATE whatsapp_campaign_recipients SET status = 'cancelled' WHERE campaign_id = ? AND status IN ('pending','queued')"
        ).run(id);
      });
      status = 'cancelled';
    } else {
      // resume بلا ناقل متصل: تبقى موقوفة بصدق، لا نشطة وهمية.
      status = 'paused';
      reason = 'واتساب غير متصل — الحملة موقوفة ولن تُرسل حتى يتصل الرقم';
      this.conn.prepare("UPDATE whatsapp_campaigns SET status = 'paused' WHERE id = ?").run(id);
    }
    this._audit('WA_CAMPAIGN_ACTION', { campaign_id: id, action, status }, actor.userId);
    return { ok: true, id, status, connected: false, reason };
  }

}

module.exports = { DebtorBackend, arNorm, arNormSQL, AR_FOLD };
