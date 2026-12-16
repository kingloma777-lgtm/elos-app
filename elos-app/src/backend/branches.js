'use strict';

/**
 * 🏢 الفروع — الإضافة والتعديل والحذف والبحث وتوكن المزامنة.
 *
 * المرجع: `D:\elos-full\db.js` — 14942 (add) · 14978 (update) · 15028
 * (join-token) · 15046 (set-sync-token) · 15202 (delete) · 15957 (search)
 * و`db/schema.js:1044` (provisionBranchWarehouses) · `db/schema.js:1070`
 * (provisionBranchCounters).
 *
 * ═══ ما يُحفظ من الأصل حرفًا ═══
 *   • **الفرع الرئيسي (1) لا يُحذف ولا يُوقَف**، وفرع الجهاز نفسه كذلك:
 *     إيقاف فرع الجهاز يعني جهازًا يكتب على فرع موقوف بلا أن يظهر في أي شاشة.
 *   • **الحذف للفرع الفاضي وحده.** السقّالة المزروعة في أي قاعدة طازة
 *     (٤ مخازن · ٣ محافظ · ٥ محافظ تحويلات) لا تُحسب «بيانات» — وإلا رُفض حذف
 *     فرع عمره ما اشتغل، ولم يجد صاحب المحل غير «إيقاف» فيبقى الفرع يرفع
 *     للموبايل كمبدّل فرع بنفس الاسم. وأي صفّ فوق السقّالة = 409 مع اقتراح
 *     الإيقاف، لا حذف.
 *   • **العدّادات والمخازن تُزرع مع الفرع في نفس المعاملة** — فرع بلا عدّاد
 *     يصدر فاتورة برقم فرع آخر، وفرع بلا مخزن لا يجد مكانًا يستقبل بضاعة.
 *   • **`sync_enabled` يُفتح عند أول فرع إضافي**: من هنا الشركة أكتر من فرع،
 *     فصندوق الصادر لازم يشتغل.
 *
 * ويضمّ هذا الملف **طلبات الأصناف بين الفروع** (`db.js:15938-16110`):
 * الطلب صفّ يملكه الطالب، والردّ (`branch_item_request_replies`) صفّ يملكه
 * الفرع المطلوب منه. لا أحد يعدّل صفّ غيره — فالحالة الفعلية تُحسب **وقت
 * القراءة** (`BIR_STATUS_SQL`) لا تُكتب.
 *
 * ═══ ما لا يُنقل ═══
 * `branches/set-device` (db.js:15658) ينقل **بيانات الجهاز** لفرعه الجديد:
 * يحتاج `restampOwnedRows` في محرّك المزامنة ونسخة احتياطية قبل النقل.
 * يُنفَّذ مع حِزمة المزامنة، لا هنا — ولا يُعلَن منفَّذًا قبلها.
 */

const { ValidationError, NotFoundError, ConflictError, ForbiddenError } = require('./errors');
const { withTransaction } = require('./tx');
const { deleteWithTombstones, queueTombstone, cloudTargetOf } = require('./cloud-tombstones');
const { BRANCH_OWNED_TABLES } = require('../sync/id-ranges');
const { currentBranchId, readSetting, writeSetting } = require('./settings');
const { posInt } = require('./text');

/** posInt الأصلي (context.js:99) يرمي Response نصّي خام 400 — نعلّمه raw ليترجمه الجسر. */
function branchPosInt(v) {
  try { return posInt(v, 'معرف الفرع غير صحيح', 'id'); }
  catch (e) { e.details = { ...(e.details || {}), raw: true }; throw e; }
}
const BRANCH_TEXT_MAX = { name: 200, code: 20, phone: 50, address: 500, notes: 1000 };
function branchText(p, key, { required = false } = {}) {
  const requiredMsg = key === 'name' ? 'اسم الفرع مطلوب' : key === 'code' ? 'رمز الفرع مطلوب' : 'قيمة مطلوبة';
  if (p[key] === undefined) {
    if (required) throw new ValidationError('branches', key, requiredMsg);
    return undefined;
  }
  if (p[key] === null) {
    if (required) throw new ValidationError('branches', key, requiredMsg);
    return null;
  }
  if (typeof p[key] === 'object') throw new ValidationError('branches', key, 'قيمة نصية مطلوبة');
  const v = String(p[key]).trim();
  if (required && !v) throw new ValidationError('branches', key, requiredMsg);
  if (v.length > BRANCH_TEXT_MAX[key]) {
    throw new ValidationError('branches', key,
      key === 'code' ? 'رمز الفرع طويل (20 حرف كحد أقصى)' : 'النص طويل جدًا');
  }
  return v || null;
}
const escapeLike = (v) => String(v).replace(/[\%_]/g, (c) => `\${c}`);

/**
 * الصفوف المزروعة في **أي** قاعدة طازة — الزيادة عنها هي داتا العميل.
 * نفس أرقام `db.js:15077` (SEEDED_ROWS)، وهي أساس قرار «الفرع فاضي».
 */
const SEEDED_ROWS = Object.freeze({ warehouses: 4, payment_wallets: 3, transfer_wallets: 5 });

/** مخازن الفرع الافتراضية — `db/schema.js:1048` حرفًا. */
const DEFAULT_WAREHOUSES = Object.freeze([
  ['الأجهزة', 'devices', '📱', 'مخزن الموبايلات والأجهزة الإلكترونية', '#10b981', 'inventory.html', 0],
  ['الإكسسوارات', 'accessories', '🎧', 'مخزن إكسسوارات الموبايل', '#8b5cf6', 'warehouse-accessories.html', 0],
  ['قطع غيار الصيانة', 'repair_parts', '🔧', 'مخزن قطع غيار الصيانة', '#f59e0b', 'repairs.html', 0],
  ['الأصول الثابتة', 'fixed_assets', '🏛️', 'أثاث وعدة الشغل والأجهزة الثابتة', '#0ea5e9', 'inventory.html', 1],
]);

/** هل الجدول أخد `branch_id`؟ (Migration 136 عندهم تضيفه متأخر) */
function hasBranchColumn(db, table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === 'branch_id');
  } catch (_) { return false; }
}

/** مخازن الفرع الافتراضية — `db/schema.js:1044`. بيرجّع عدد اللي اتزرع. */
function provisionBranchWarehouses(db, branchId) {
  const id = Number(branchId);
  if (!Number.isInteger(id) || id < 1) return 0;
  if (!hasBranchColumn(db, 'warehouses')) return 0;
  const ins = db.prepare(`INSERT OR IGNORE INTO warehouses
    (name, type, icon, description, color, target_page, is_storage_only, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const has = db.prepare('SELECT id FROM warehouses WHERE type = ? AND branch_id = ?');
  let made = 0;
  for (const d of DEFAULT_WAREHOUSES) if (!has.get(d[1], id)) made += ins.run(...d, id).changes;
  return made;
}

/**
 * عدّادات الفواتير والباركود للفرع — `db/schema.js:1070`.
 *
 * البادئة تاخد رمز الفرع (`B02-`): رقم فاتورة فرع لا يُشبه رقم فرع آخر،
 * فحتى لو اختلط الورق في الدرج يُعرف مصدره. الفرع 1 لا يُمسّ (بادئته
 * الموجودة هي الصحيحة).
 */
function provisionBranchCounters(db, branchId) {
  const id = Number(branchId);
  if (!Number.isInteger(id) || id < 1) {
    throw new Error(`provisionBranchCounters: رقم فرع غير صالح «${branchId}»`);
  }
  if (id === 1) return { invoice: 0, barcode: 0 };
  if (!db.prepare('SELECT id FROM branches WHERE id = ?').get(id)) {
    throw new Error(`provisionBranchCounters: الفرع ${id} مش موجود`);
  }

  const code = `B${String(id).padStart(2, '0')}`;
  const brand = (p) => {
    const base = String(p == null ? '' : p);
    return base.endsWith('-') ? `${base}${code}-` : `${base}${code}`;
  };

  const out = { invoice: 0, barcode: 0 };
  const run = () => {
    const invSrc = db.prepare('SELECT * FROM invoice_counters WHERE branch_id = 1').all();
    const insInv = db.prepare(`
      INSERT OR IGNORE INTO invoice_counters (branch_id, type, prefix, last_number, padding)
      VALUES (?, ?, ?, 0, ?)
    `);
    for (const r of invSrc) {
      out.invoice += insInv.run(id, r.type, brand(r.prefix), r.padding || 6).changes;
    }

    const bcSrc = db.prepare('SELECT * FROM barcode_config WHERE branch_id = 1').all();
    const insBc = db.prepare(`
      INSERT OR IGNORE INTO barcode_config
        (branch_id, type, prefix, start_from, length, numeric_length, encoding,
         last_number, auto_generate, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
    `);
    for (const r of bcSrc) {
      out.barcode += insBc.run(
        id, r.type, brand(r.prefix), r.start_from, r.length, r.numeric_length,
        r.encoding, r.auto_generate, r.is_active
      ).changes;
    }
  };

  // الأصل يفتح `db.transaction` دائمًا. عندنا `withTransaction` يرفض التداخل،
  // وهذا الزرع يُنادى داخل معاملة الإضافة — فنُسأل أولًا.
  if (db.inTransaction) run(); else withTransaction(db, run);
  return out;
}

class BranchBackend {
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الفروع');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _me() { return currentBranchId(this.conn); }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  _branch(id) {
    return this.conn.prepare('SELECT * FROM branches WHERE id = ?').get(Number(id)) || null;
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branches-add — db.js:14942
  // ══════════════════════════════════════════════════════════════════
  add(payload = {}, actor = {}) {
    const p = payload || {};
    if (Number(actor.branchId) > 0) throw new ForbiddenError('branches', 'إنشاء فرع جديد للإدارة غير المربوطة بفرع');
    const name = branchText(p, 'name', { required: true });
    const code = branchText(p, 'code', { required: true });
    const phone = branchText(p, 'phone');
    const address = branchText(p, 'address');
    const notes = branchText(p, 'notes');

    return this._tx(() => {
      const dup = this.conn.prepare('SELECT id FROM branches WHERE UPPER(code) = UPPER(?)').get(code);
      if (dup) throw new ValidationError('branches', 'code', `رمز الفرع «${code}» مستخدم بالفعل`);

      // الإنشاء + تجهيز العدّادات والمخازن ذرّة واحدة: يا الاتنين يا ولا حاجة.
      const r = this.conn.prepare(`
        INSERT INTO branches (code, name, phone, address, is_hq, is_active, notes)
        VALUES (?, ?, ?, ?, 0, 1, ?)
      `).run(code, name, phone ?? null, address ?? null, notes ?? null);
      const newId = Number(r.lastInsertRowid);

      provisionBranchCounters(this.conn, newId);
      provisionBranchWarehouses(this.conn, newId);

      // من هنا الشركة بقت أكتر من فرع → صندوق الصادر يشتغل.
      this.conn.prepare('UPDATE sync_control SET sync_enabled = 1 WHERE id = 1').run();

      this._audit('BRANCH_ADDED', { id: newId, code, name }, actor.userId);
      return { success: true, id: newId };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branches-update — db.js:14978
  // ══════════════════════════════════════════════════════════════════
  update(payload = {}, actor = {}) {
    const p = payload;
    const id = branchPosInt(p.id);

    return this._tx(() => {
      const branch = this._branch(id);
      if (!branch) throw new NotFoundError('branches', `الفرع #${id}`, 'الفرع غير موجود');
      const bound = Number(actor.branchId) || 0;
      if (bound > 0 && bound !== id) throw new ForbiddenError('branches', 'مدير الفرع يعدّل فرعه فقط');
      const clean = {};
      for (const k of ['code', 'name', 'phone', 'address', 'notes']) {
        if (p[k] !== undefined) clean[k] = branchText(p, k, { required: k === 'code' || k === 'name' });
      }
      if (p.is_active !== undefined && ![0, 1, '0', '1', true, false].includes(p.is_active)) {
        throw new ValidationError('branches', 'is_active', 'قيمة التفعيل غير صحيحة');
      }

      // إلغاء تفعيل: ممنوع على الفرع الرئيسي وعلى فرع الجهاز نفسه.
      if (p.is_active !== undefined && Number(p.is_active) === 0) {
        if (id === 1) throw new ValidationError('branches', 'is_active', 'لا يمكن إلغاء تفعيل الفرع الرئيسي');
        if (id === (Number(actor.branchId) || this._me())) {
          throw new ValidationError('branches', 'is_active', 'لا يمكن إلغاء تفعيل الفرع الذي يعمل عليه هذا الجهاز');
        }
      }

      if (p.code !== undefined) {
        const code = clean.code;
        const dup = this.conn.prepare('SELECT id FROM branches WHERE UPPER(code) = UPPER(?) AND id <> ?').get(code, id);
        if (dup) throw new ValidationError('branches', 'code', `رمز الفرع «${code}» مستخدم بالفعل`);
      }

      const fields = [];
      const args = [];
      for (const k of ['code', 'name', 'phone', 'address', 'notes']) {
        if (p[k] !== undefined) { fields.push(`${k} = ?`); args.push(clean[k]); }
      }
      if (p.is_active !== undefined) { fields.push('is_active = ?'); args.push(p.is_active ? 1 : 0); }
      if (!fields.length) return { success: true, changed: 0 };

      fields.push("updated_at = datetime('now', 'localtime')");
      args.push(id);
      // better-sqlite3: array arg spreads as params, object = named params
      // (missing -> 'Too few...'), bool -> bind TypeError. Mimic on node:sqlite.
      const flat = [];
      for (const a of args) {
        if (Array.isArray(a)) flat.push(...a);
        else if (a !== null && typeof a === 'object') throw new Error('Too few parameter values were provided');
        else if (typeof a === 'boolean') throw new Error('SQLite3 can only bind numbers, strings, bigints, buffers, and null');
        else flat.push(a);
      }
      if (flat.length < fields.length) throw new Error('Too few parameter values were provided');
      const r = this.conn.prepare(`UPDATE branches SET ${fields.join(', ')} WHERE id = ?`)
        .run(...flat.slice(0, fields.length));

      // العدّادات ممكن تكون ناقصة لو الفرع اتعمل قبل ما الراوت ده يوجد.
      try { provisionBranchCounters(this.conn, id); } catch (_) { /* لا يمنع التعديل */ }

      // الأصل لا يدقّق التعديل (BRANCH_DELETED وحده مدقّق) — لا نخترع سجلًا.
      return { success: true, changed: r.changes };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branches-delete — db.js:15202
  // ══════════════════════════════════════════════════════════════════
  /**
   * حذف الفرع **الفاضي** وحده. أي صفّ فوق السقّالة المزروعة = 409 مع اقتراح
   * الإيقاف. والحذف نفسه يمرّ من `deleteWithTombstones` حتى يعرف الموبايل
   * والسحابة، ويُكتب في `sync_outbox` يدويًا لأن `applying` يُسكِت المُشغِّل.
   */
  remove(payload = {}, actor = {}) {
    const p = payload;
    const id = branchPosInt(p.id);

    const branch = this._branch(id);
    if (!branch) throw new NotFoundError('branches', `الفرع #${id}`, 'الفرع غير موجود');
    if (id === 1 || Number(branch.is_hq) === 1) {
      throw new ValidationError('branches', 'id', 'لا يمكن حذف الفرع الرئيسي');
    }
    if (id === (Number(actor.branchId) || this._me())) {
      throw new ValidationError('branches', 'id', 'ده فرع الجهاز اللي شغّال عليه — مايتحذفش');
    }
    if (Number(actor.branchId) > 0) throw new ForbiddenError('branches', 'حذف فرع للإدارة غير المربوطة بفرع');

    // (١) أي داتا حقيقية؟ السقّالة بره الفحص لحد عددها المزروع.
    const used = [];
    for (const t of BRANCH_OWNED_TABLES) {
      try {
        const cols = this.conn.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
        if (!cols.includes('branch_id')) continue;
        const n = this.conn.prepare(`SELECT COUNT(*) n FROM ${t} WHERE branch_id = ?`).get(id).n;
        const extra = Math.max(0, n - (SEEDED_ROWS[t] || 0));
        if (extra > 0) used.push({ table: t, rows: extra });
      } catch (_) { /* الجدول مش موجود في النسخة دي */ }
    }

    // (١ب) مراجع لا تغطيها BRANCH_OWNED: حسابات/موظفون/طلبات/شحنات يتيمة
    for (const [t, col] of [['auth_users','branch_id'],['users','work_branch_id'],['employees','branch_id'],
        ['branch_item_requests','from_branch_id'],['branch_item_requests','to_branch_id'],
        ['warehouse_transfers','to_branch_id']]) {
      try {
        const cols = this.conn.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
        if (!cols.includes(col)) continue;
        const n = this.conn.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${col} = ?`).get(id).n;
        if (n > 0) used.push({ table: t, rows: n });
      } catch (_) { /* جدول غائب */ }
    }
    // (٢) عدّادات اشتغلت = الفرع أصدر فواتير حتى لو الصفوف اتمسحت بعدين.
    try {
      const c = this.conn.prepare(
        'SELECT COUNT(*) n FROM invoice_counters WHERE branch_id = ? AND COALESCE(last_number, 0) > 0'
      ).get(id).n;
      if (c > 0) used.push({ table: 'invoice_counters', rows: c });
    } catch (_) { /* لا جدول */ }

    if (used.length) {
      const top = used.slice(0, 3).map((u) => `${u.table} (${u.rows})`).join('، ');
      throw new ConflictError(
        'branches',
        `الفرع «${branch.name}» عليه بيانات فمايتحذفش — استخدم «إيقاف» بدل الحذف. ` +
        `أول ما لقيناه: ${top}${used.length > 3 ? ' وغيرهم' : ''}.`,
        { used }
      );
    }

    // السقّالة اللي هتتمسح مع الفرع — المفاتيح تُجمع **قبل** الحذف.
    const scaffold = {};
    for (const t of Object.keys(SEEDED_ROWS)) {
      try {
        scaffold[t] = this.conn.prepare(`SELECT id FROM ${t} WHERE branch_id = ?`).all(id).map((r) => r.id);
      } catch (_) { scaffold[t] = []; }
    }

    this._tx(() => {
      // 🔴 حارس الملكية يمنع حذف صفّ مملوك لفرع آخر — والمخازن والمحافظ منها.
      // `applying` هو المخرج الرسمي (نفس ما يستخدمه مُطبِّق المزامنة).
      this.conn.prepare('UPDATE sync_control SET applying = 1 WHERE id = 1').run();
      try {
        for (const t of Object.keys(scaffold)) {
          try { this.conn.prepare(`DELETE FROM ${t} WHERE branch_id = ?`).run(id); } catch (_) { /* لا جدول */ }
        }
        for (const t of ['invoice_counters', 'barcode_config', 'settings']) {
          try { this.conn.prepare(`DELETE FROM ${t} WHERE branch_id = ?`).run(id); } catch (_) { /* لا جدول */ }
        }
        deleteWithTombstones(this.conn, 'branches', 'id = ?', id);
      } finally {
        this.conn.prepare('UPDATE sync_control SET applying = 0 WHERE id = 1').run();
      }

      // `applying` يُسكِت صندوق الصادر، فلو سبناه كده تفضل الفروع التانية
      // شايفة الفرع المحذوف للأبد. القيود تُكتب هنا بنفس شكل المُشغِّل.
      try {
        const tomb = this.conn.prepare(`
          INSERT INTO sync_outbox (tbl, row_id, op) VALUES (?, ?, 'D')
          ON CONFLICT(tbl, row_id) WHERE sent_at IS NULL
          DO UPDATE SET op = excluded.op, changed_at = excluded.changed_at,
                        rev = sync_outbox.rev + 1
        `);
        tomb.run('branches', id);
        for (const t of Object.keys(scaffold)) for (const rid of scaffold[t]) tomb.run(t, rid);
      } catch (_) { /* قاعدة قبل صندوق الصادر */ }

      // 📱 الموبايل بيبني مبدّل الفروع من `sync_branches` والمحافظ/المخازن من
      // جداولها — والرفع upsert مايمسحش. من غير الشواهد دي الفرع المحذوف
      // يفضل ظاهر على التليفون للأبد.
      for (const t of Object.keys(scaffold)) {
        const target = cloudTargetOf(t);
        if (!target) continue;
        for (const rid of scaffold[t]) queueTombstone(this.conn, target.cloud, rid);
      }

      this._audit('BRANCH_DELETED', {
        branchId: id,
        name: branch.name,
        removed: Object.fromEntries(Object.entries(scaffold).map(([t, ids]) => [t, ids.length])),
      }, actor.userId);
    });

    return {
      success: true,
      id,
      name: branch.name,
      removed: Object.fromEntries(Object.entries(scaffold).map(([t, ids]) => [t, ids.length])),
    };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /branch-search — db.js:15957
  // ══════════════════════════════════════════════════════════════════
  /**
   * بحث في بضاعة **الفروع التانية** (جهاز · إكسسوار · قطعة صيانة) لطلبها.
   * `cost` يُرجَع للمدير والمدير التنفيذي وحدهما — لا يُرسَل سعر التكلفة إلى
   * من لا يملك رؤية الأرباح ولو لم يستخدمه.
   *
   * @param {{q?:string, type?:string}} query
   * @param {{role?:string}} actor
   */
  search(query = {}, actor = {}) {
    const q = String((query && query.q) || '').trim();
    const type = String((query && query.type) || 'all');
    if (q.length < 2) return { items: [], branches: [] };

    // فرع المستخدم المربوط يتقدّم على فرع الجهاز (نموذج العزل عندنا)؛ بلا ربط = الجهاز كالأصل.
    const me = Number(actor.branchId) || this._me();
    const like = `%${escapeLike(q)}%`;
    const isAdmin = String(actor.role || '') === 'admin' || String(actor.role || '') === 'manager';
    const cost = (col) => (isAdmin ? col : 'NULL');

    const rows = [];

    if (type === 'all' || type === 'device') {
      rows.push(...this.conn.prepare(`
        SELECT 'device' AS item_type, d.id AS item_id, d.branch_id,
               TRIM(COALESCE(d.type,'') || ' ' || COALESCE(d.model,'')) AS name,
               TRIM(COALESCE(d.storage,'') || ' ' || COALESCE(d.color,'')) AS details,
               d.imei1, d.short_code AS code, 1 AS available,
               d.expected_price AS price, ${cost('d.purchase_cost')} AS cost
        FROM devices d
        WHERE d.branch_id <> ? AND d.status = 'in_stock'
          AND (d.model LIKE ? ESCAPE '\\' OR d.type LIKE ? ESCAPE '\\' OR d.imei1 LIKE ? ESCAPE '\\' OR d.imei2 LIKE ? ESCAPE '\\' OR d.short_code LIKE ? ESCAPE '\\')
        ORDER BY d.branch_id, d.model LIMIT 200
      `).all(me, like, like, like, like, like));
    }

    if (type === 'all' || type === 'accessory') {
      rows.push(...this.conn.prepare(`
        SELECT 'accessory' AS item_type, a.id AS item_id, a.branch_id, a.name,
               COALESCE(a.category,'') AS details, NULL AS imei1, COALESCE(a.barcode, a.sku) AS code,
               a.quantity AS available, COALESCE(a.sell_price, a.sale_price) AS price,
               ${cost('a.purchase_price')} AS cost
        FROM accessories a
        WHERE a.branch_id <> ? AND COALESCE(a.quantity,0) > 0
          AND (a.name LIKE ? ESCAPE '\\' OR a.barcode LIKE ? ESCAPE '\\' OR a.sku LIKE ? ESCAPE '\\')
        ORDER BY a.branch_id, a.name LIMIT 200
      `).all(me, like, like, like));
    }

    if (type === 'all' || type === 'repair_part') {
      rows.push(...this.conn.prepare(`
        SELECT 'repair_part' AS item_type, rp.id AS item_id, rp.branch_id, rp.name,
               COALESCE(rp.category,'') AS details, NULL AS imei1, COALESCE(rp.barcode, rp.sku) AS code,
               rp.qty AS available, rp.sell_price AS price, ${cost('rp.unit_cost')} AS cost
        FROM repair_parts rp
        WHERE rp.branch_id <> ? AND COALESCE(rp.qty,0) > 0
          AND (rp.name LIKE ? ESCAPE '\\' OR rp.barcode LIKE ? ESCAPE '\\' OR rp.sku LIKE ? ESCAPE '\\')
        ORDER BY rp.branch_id, rp.name LIMIT 200
      `).all(me, like, like, like));
    }

    const branches = this.conn.prepare('SELECT id, code, name, is_active FROM branches').all();
    const bmap = Object.fromEntries(branches.map((b) => [b.id, b]));

    const openReq = this.conn.prepare(`
      SELECT r.item_type, r.item_id, r.id FROM branch_item_requests r
      LEFT JOIN branch_item_request_replies rr ON rr.request_id = r.id
      WHERE r.from_branch_id = ? AND r.status = 'open' AND rr.id IS NULL
    `).all(me);
    const openKey = new Set(openReq.map((r) => `${r.item_type}:${r.item_id}`));

    const items = rows.map((r) => ({
      ...r,
      branch_name: (bmap[r.branch_id] || {}).name || `فرع ${r.branch_id}`,
      branch_code: (bmap[r.branch_id] || {}).code || null,
      branch_active: (bmap[r.branch_id] || { is_active: 1 }).is_active ? 1 : 0,
      has_open_request: openKey.has(`${r.item_type}:${r.item_id}`) ? 1 : 0,
    }));

    return { items, branches: branches.filter((b) => b.id !== me) };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /branches/join-token — db.js:15028
  // ══════════════════════════════════════════════════════════════════
  /**
   * توكن المحل الطويل — للمدير وحده (بيدي صلاحية كتابة على مزامنة المحل).
   *
   * الأصل يحاول التسجيل الذاتي على خدمة المزامنة لو التوكن غائب. التسجيل
   * الذاتي عميل الـHub، وهو غير موجود بعد ⇒ الغياب يخرج بالرسالة الأصلية
   * نفسها، ولا يُختلق توكن. من يملك توكنًا (من جهاز الإدارة) يضعه بـ
   * `set-sync-token` ويُقرأ من هنا.
   */
  joinToken() {
    const tok = readSetting('mobile_link_sync_token', this.conn);
    if (!tok) {
      throw new ValidationError(
        'branches', 'token',
        'الجهاز ده مش قادر يسجّل على خدمة المزامنة. اتأكد إن النت شغّال وجرّب تاني — ولو المشكلة استمرت كلّم الدعم.'
      );
    }
    return { token: tok };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /branches/set-sync-token — db.js:15046
  // ══════════════════════════════════════════════════════════════════
  /** كود الانضمام: ١٦ حرفًا على الأقل. أقل من كده = كود مقصوص بالنسخ. */
  setSyncToken(payload = {}, actor = {}) {
    // جسم null عندهم TypeError يخرج 500 (db.js:15082) — لا يُبتلع هنا.
    const tok = String(payload.token || '').trim();
    if (tok.length < 16 || tok.length > 512) throw new ValidationError('branches', 'token', 'الكود مش مظبوط');
    if (Number(actor.branchId) > 0) throw new ForbiddenError('branches', 'توكن المزامنة للإدارة غير المربوطة بفرع');
    const existingTok = readSetting('mobile_link_sync_token', this.conn);
    if (existingTok && existingTok !== tok && payload.confirm_replace !== true) {
      throw new ConflictError('branches', 'فيه توكن مزامنة قائم — الاستبدال يحتاج تأكيدًا صريحًا (confirm_replace)');
    }

    return this._tx(() => {
      writeSetting(this.conn, 'mobile_link_sync_token', tok, 'mobile_link');
      this._audit('BRANCH_SYNC_TOKEN_SET', {}, actor.userId);
      return { success: true };
    });
  }
}

// ══════════════════════════════════════════════════════════════════════
// 📨 طلبات الأصناف بين الفروع — db.js:15938-16110
// ══════════════════════════════════════════════════════════════════════

/**
 * الحالة الفعلية للطلب — تُحسب في القراءة، لا تُكتب في الصفّ.
 *
 * لماذا: الطلب يملكه الطالب، والردّ يملكه الفرع المطلوب منه، والشحنة صفّ
 * ثالث. لو كُتبت الحالة في الطلب لكان على فرع أن يكتب في صفّ فرع آخر —
 * وهذا ما يمنعه حارس الملكية، وعليه قام التصميم كله.
 */
const BIR_STATUS_SQL = `
  CASE
    WHEN r.status = 'cancelled' THEN 'cancelled'
    WHEN rr.reply = 'declined' THEN 'declined'
    WHEN rr.reply = 'sent' AND EXISTS (SELECT 1 FROM warehouse_transfer_receipts x WHERE x.transfer_id = rr.transfer_id) THEN 'received'
    WHEN rr.reply = 'sent' THEN 'sent'
    WHEN r.item_type = 'device' AND EXISTS (SELECT 1 FROM devices d WHERE d.id = r.item_id AND d.status <> 'in_stock') THEN 'unavailable'
    ELSE 'open'
  END`;

const BIR_SELECT = `
  SELECT r.*, ${BIR_STATUS_SQL} AS effective_status,
         rr.reply, rr.transfer_id, rr.reason AS reply_reason, rr.replied_by, rr.created_at AS replied_at,
         fb.name AS from_branch_name, fb.code AS from_branch_code,
         tb.name AS to_branch_name, tb.code AS to_branch_code
  FROM branch_item_requests r
  LEFT JOIN branch_item_request_replies rr ON rr.request_id = r.id
  LEFT JOIN branches fb ON fb.id = r.from_branch_id
  LEFT JOIN branches tb ON tb.id = r.to_branch_id`;

/** نوع الصنف ← جدوله وعمود كوده — نفس خريطة `db.js:16029` */
const ITEM_TABLE = Object.freeze({
  device: 'devices',
  accessory: 'accessories',
  repair_part: 'repair_parts',
});

/**
 * خطأ طلب فرع بشكل الأصل حرفًا (db.js:16051-16146): `err()` يردّ
 * `{error}` فقط، و`posInt` (db/context.js:99) يرمي Response نصًّا خامًا
 * 400 — لا code/details. `raw` يميّز الثاني.
 */
class BranchRequestError extends Error {
  constructor(message, status = 400, raw = false) {
    super(message); this.name = 'BranchRequestError';
    this.status = status; this.raw = raw;
  }
}
const birPosInt = (v, msg) => {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) throw new BranchRequestError(msg, 400, true);
  return n;
};

class BranchRequestBackend {
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة طلبات الفروع');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) { return withTransaction(this.conn, fn); }

  _me(actor = {}) { return Number(actor.branchId) || currentBranchId(this.conn); }

  _audit(action, details, userId) {
    try {
      let uid = null;
      const id = Number(userId);
      if (Number.isInteger(id) && id > 0 && this.conn.prepare('SELECT id FROM users WHERE id = ?').get(id)) uid = id;
      this.conn.prepare('INSERT INTO audit_log(action, details, user_id) VALUES (?, ?, ?)')
        .run(action, JSON.stringify(details), uid);
    } catch (_e) { /* السجل لا يمنع العملية */ }
  }

  _request(id) {
    return this.conn.prepare('SELECT * FROM branch_item_requests WHERE id = ?').get(Number(id)) || null;
  }

  /** POST /branch-requests/create — db.js:16020 */
  create(payload = {}, actor = {}) {
    const p = payload;
    // جسم null عندهم يسقط TypeError فيردّ 500 بنصّ V8 (db.js:16054)
    if (p === null) throw new BranchRequestError("Cannot read properties of null (reading 'item_type')", 500);
    const me = this._me(actor);
    const itemType = String(p.item_type || '');
    if (!ITEM_TABLE[itemType]) throw new BranchRequestError('نوع الصنف غير مدعوم', 400);
    const itemId = birPosInt(p.item_id, 'الصنف مطلوب');
    const qty = p.quantity === undefined ? 1 : Number(p.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 100000) throw new BranchRequestError('الكمية لازم تكون عددًا صحيحًا موجبًا', 400);
    if (p.notes != null && (typeof p.notes === 'object' || String(p.notes).length > 1000)) throw new BranchRequestError('الملاحظات طويلة جدًا', 400);

    return this._tx(() => {
      // الصنف من النسخة المحلية لفرع تاني — الفرع المطلوب منه = صاحب الصف
      const tbl = ITEM_TABLE[itemType];
      const it = this.conn.prepare(`SELECT * FROM ${tbl} WHERE id = ?`).get(itemId);
      if (!it) throw new BranchRequestError('الصنف غير موجود', 404);
      if (it.branch_id === me) throw new BranchRequestError('الصنف ده في فرعك أصلاً', 400);
      const toBranch = this.conn.prepare('SELECT * FROM branches WHERE id = ?').get(it.branch_id);
      if (!toBranch) throw new BranchRequestError('فرع الصنف غير معروف', 404);
      if (!toBranch.is_active) throw new BranchRequestError('الفرع صاحب الصنف موقوف', 400);
      if (itemType === 'device' && it.status !== 'in_stock') throw new BranchRequestError('الجهاز مش متاح عند الفرع التاني (حسب آخر مزامنة)', 409);
      const avail = itemType === 'device'
        ? 1
        : Number(itemType === 'accessory' ? it.quantity : it.qty) || 0;
      if (avail < qty) throw new BranchRequestError(`المتاح عند الفرع التاني ${avail} فقط (حسب آخر مزامنة)`, 409);

      const dup = this.conn.prepare(`
        SELECT r.id FROM branch_item_requests r
        LEFT JOIN branch_item_request_replies rr ON rr.request_id = r.id
        WHERE r.from_branch_id = ? AND r.item_type = ? AND r.item_id = ? AND r.status = 'open' AND rr.id IS NULL
      `).get(me, itemType, itemId);
      if (dup) throw new BranchRequestError('عندك طلب مفتوح على الصنف ده بالفعل', 409);

      const itemName = itemType === 'device'
        ? `${it.type || ''} ${it.model || ''}`.trim()
        : it.name;
      const details = itemType === 'device'
        ? [it.storage, it.color, it.imei1 ? `IMEI ${it.imei1}` : null].filter(Boolean).join(' · ')
        : (it.category || '');

      const info = this.conn.prepare(`
        INSERT INTO branch_item_requests
          (from_branch_id, to_branch_id, item_type, item_id, item_name, item_details, quantity, notes, status, requested_by, branch_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `).run(
        me, it.branch_id, itemType, itemId, itemName, details, qty,
        (p.notes || '').toString().trim() || null,
        actor.username || null, me
      );
      const id = Number(info.lastInsertRowid);

      this._audit('BRANCH_ITEM_REQUESTED', { id, toBranchId: it.branch_id, itemType, itemId, qty }, actor.userId);
      return {
        success: true,
        id,
        to_branch_id: it.branch_id,
        to_branch_name: toBranch.name,
        item_name: itemName,
      };
    });
  }

  /** GET /branch-requests/outgoing — db.js:16061 */
  outgoing(actor = {}) {
    return this.conn.prepare(`${BIR_SELECT} WHERE r.from_branch_id = ? ORDER BY r.id DESC LIMIT 300`)
      .all(this._me(actor));
  }

  /** GET /branch-requests/incoming — db.js:16067 · `?all=1` يشمل المردود عليه */
  incoming(query = {}, actor = {}) {
    const all = String((query && query.all) || '') === '1';
    return this.conn.prepare(
      `${BIR_SELECT} WHERE r.to_branch_id = ? ${all ? '' : "AND r.status = 'open' AND rr.id IS NULL"} ORDER BY r.id DESC LIMIT 300`
    ).all(this._me(actor));
  }

  /** GET /branch-requests/incoming-count — db.js:16074 */
  incomingCount(actor = {}) {
    const r = this.conn.prepare(`
      SELECT COUNT(*) AS n, MAX(r.id) AS last_id FROM branch_item_requests r
      LEFT JOIN branch_item_request_replies rr ON rr.request_id = r.id
      WHERE r.to_branch_id = ? AND r.status = 'open' AND rr.id IS NULL
    `).get(this._me(actor));
    return { count: Number(r.n) || 0, last_id: r.last_id || 0 };
  }

  /** POST /branch-requests/:id/cancel — db.js:16084 · الطالب وحده يلغي */
  cancel(id, actor = {}) {
    const me = this._me(actor);
    const num = birPosInt(id, 'رقم الطلب غير صحيح');

    return this._tx(() => {
      const rq = this._request(num);
      if (!rq) throw new BranchRequestError('الطلب غير موجود', 404);
      if (rq.from_branch_id !== me) throw new BranchRequestError('الطلب ده مش بتاع فرعك', 403);
      if (rq.status !== 'open') throw new BranchRequestError('الطلب ملغي بالفعل', 409);
      if (this.conn.prepare('SELECT id FROM branch_item_request_replies WHERE request_id = ?').get(num)) {
        throw new BranchRequestError('الطلب اتردّ عليه — مينفعش يتلغي', 409);
      }

      this.conn.prepare(
        "UPDATE branch_item_requests SET status = 'cancelled', cancelled_at = datetime('now','localtime') WHERE id = ?"
      ).run(num);
      this._audit('BRANCH_ITEM_REQUEST_CANCELLED', { id: num }, actor.userId);
      return { success: true };
    });
  }

  /** POST /branch-requests/:id/decline — db.js:16097 · الفرع المطلوب منه وحده */
  decline(id, payload = {}, actor = {}) {
    const me = this._me(actor);
    const num = birPosInt(id, 'رقم الطلب غير صحيح');
    const p = payload;

    return this._tx(() => {
      const rq = this._request(num);
      if (!rq) throw new BranchRequestError('الطلب غير موجود', 404);
      if (rq.to_branch_id !== me) throw new BranchRequestError('الطلب ده مش موجّه لفرعك', 403);
      if (rq.status !== 'open') throw new BranchRequestError('الطلب ملغي من الفرع الطالب', 409);
      if (this.conn.prepare('SELECT id FROM branch_item_request_replies WHERE request_id = ?').get(num)) {
        throw new BranchRequestError('الطلب ده اتردّ عليه بالفعل', 409);
      }

      // جسم null لا يسقط إلا هنا عند قراءة reason (db.js:16141) — بعد فحوص 404/403/409
      if (p === null) throw new BranchRequestError("Cannot read properties of null (reading 'reason')", 500);
      if (p.reason != null && (typeof p.reason === 'object' || String(p.reason).length > 1000)) throw new BranchRequestError('السبب طويل جدًا', 400);
      this.conn.prepare(`
        INSERT INTO branch_item_request_replies (request_id, reply, reason, replied_by, branch_id)
        VALUES (?, 'declined', ?, ?, ?)
      `).run(num, (p.reason || '').toString().trim() || null, actor.username || null, me);

      this._audit('BRANCH_ITEM_REQUEST_DECLINED', { id: num, reason: p.reason || null }, actor.userId);
      return { success: true };
    });
  }
}

module.exports = {
  BranchBackend,
  BranchRequestBackend,
  BranchRequestError,
  BIR_STATUS_SQL,
  BIR_SELECT,
  ITEM_TABLE,
  SEEDED_ROWS,
  DEFAULT_WAREHOUSES,
  provisionBranchCounters,
  provisionBranchWarehouses,
};
