'use strict';

/**
 * 👥 الشركاء — الحساب والتوزيع والمسحوب الشهري وكشف الحساب.
 *
 * المرجع: `D:\elos-full\db.js` — 16417 · 16427 · 16442 · 16447 · 16462 ·
 * 16503 · 16519 · 16610 · 16662 · 16712 · 16740 · 17223 · 17364 · 17505 ·
 * 17583 · و`db/partner-draws.js`.
 *
 * ═══ ما يجب أن يُفهَم قبل قراءة الكود ═══
 * الشريك له **دفتران** لا واحد:
 *   • `partner_transactions` — الحركة (استثمار · سحب · استحقاق توزيع).
 *   • `partner_profit_distributions` — التوزيع بحالته (معلّق/مدفوع/ملغي).
 *
 * وكل كتابة هنا **مال**، فالقواعد:
 *
 *   • **الاستثمار يمرّ بالخزنة**: إضافة شريك بمبلغ استثمار تكتب إيداعًا في
 *     `safe_transactions` **و** قيدًا في الدفتر. كتابة الرقم على الشريك وحده
 *     تُنتج «رصيدًا مفتوحًا» وهميًا ويُرفض الحذف بعدها (16622).
 *   • **مبلغ الاستثمار لا يُعدَّل من `partners-update`** (16645): التعديل كان
 *     يكتب الرقم بلا قيد خزنة ولا قيد دفتر. الزيادة من «معاملة جديدة ← استثمار».
 *   • **الحذف يرفض رصيدًا مفتوحًا** (16674): صافي (استثمار − مسحوبات) ≠ ٠ يعني
 *     حسابات لم تُسوَّ بعد. و`force` قرار أدمن صريح لا افتراضي.
 *   • **الدفع هو الذي يخرج المال لا التأكيد** (17505): صف التوزيع وقت التأكيد
 *     استحقاق لا كاش. وتأكيد الدفع يكتب قيد خزنة بحارس `reference_type` يمنع
 *     الازدواج (وإلا خرج المال مرتين لنفس التوزيع).
 *   • **الصافي هو ما يُدفع لا النصيب** (17517): المسحوبات تحت الحساب ظهرت
 *     كسحب مستقل، فدفع النصيب كاملًا كان يعدّها مرتين.
 *   • **الإلغاء يعيد المسحوبات للسوق** (17596): مسحوبات خُصمت في توزيع ملغي
 *     تعود غير مسوّاة لتُخصم في التوزيع القادم.
 *   • **كل جمع/طرح للمال في SQL** — لا حساب في JavaScript (قاعدة المشروع t94).
 */

const {
  BackendError, ValidationError, NotFoundError, ConflictError, ForbiddenError,
} = require('./errors');
const { withTransaction } = require('./tx');
const { moneyDp, moneyEpsilon, roundMoney, isValidMoney } = require('./money');
const { currentBranchId } = require('./settings');
const { reqStr, num, posInt, posNum, sanitizeEnum } = require('./text');
const partnerDraws = require('./partner-draws');

/** الفئات الأربع التي تغطّيها نسبة «المحل كله» — db.js:16836. */
const ALL_SHARE_CATS = ['devices', 'accessories', 'repair_parts', 'repairs'];

/**
 * النسب الفعلية للشريك بعد تطبيق «المحل كله» — db.js:16828.
 *
 * الفرعي > ٠ يمشي، وإلا نسبة الكل للفئات الأربع فقط. **ليس جمعًا**: الواجهة
 * تنسخ رقم «الكل» في الخانات الفرعية، فالجمع كان سيضاعف حصة كل شريك.
 * والتحويلات و«أخرى» خارج «الكل» بقصد (عمولة قسم مستقل وإيراد مستقل).
 */
function effectivePartnerShares(partner) {
  const n = (v) => Number(v) || 0;
  const all = n(partner.profit_share_all);
  const pick = (cat) => {
    const own = n(partner[`profit_share_${cat}`]);
    return own > 0 ? own : (ALL_SHARE_CATS.includes(cat) ? all : 0);
  };
  return {
    devices: pick('devices'),
    accessories: pick('accessories'),
    repair_parts: pick('repair_parts'),
    repairs: pick('repairs'),
    transfers: pick('transfers'),
    other: pick('other'),
    all,
  };
}

/** `payment_method` من نوع المحفظة — نفس خرائط الأصل. */
function payMethodOf(walletType) {
  if (walletType === 'cash') return 'cash';
  if (walletType === 'mobile_wallet') return 'card';
  return 'transfer';
}

class PartnerBackend {
  /** @param {{db: import('../db').AppDatabase}} opts */
  constructor({ db } = {}) {
    if (!db) throw new Error('قاعدة البيانات مطلوبة لشريحة الشركاء');
    this.app = db;
  }

  get conn() { return this.app.db; }

  _tx(fn) {
    try {
      return withTransaction(this.conn, fn);
    } catch (e) {
      // سحب/صرف فوق رصيد الخزنة: زناد الرصيد السالب يرفض الإدخال
      // والمعاملة تتراجع كاملة (لا كتابة جزئية) — لكنه كان يخرج 500
      // خامًا. هو رفض تحقق كغيره من حراس المال: 400 بنفس الرسالة.
      // (الأصل يقبل ويُسلب رصيد الشريك — لا يُنسخ.)
      if (e && /رصيد الخزنة غير كافٍ/.test(String(e.message || ''))) {
        throw new ValidationError('partners', 'amount', String(e.message));
      }
      throw e;
    }
  }

  _dp() { return moneyDp(this.conn); }

  _eps() { return moneyEpsilon(this._dp()); }

  _r(v) { return roundMoney(v, this._dp()); }

  _branch() { return currentBranchId(this.conn); }

  _own(alias) {
    const col = alias ? `${alias}.branch_id` : 'branch_id';
    return `${col} = ${this._branch()}`;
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

  /** محفظة الصرف: الممرَّرة إن صحّت، وإلا الافتراضية من النوع على فرع الجهاز. */
  _walletFor(walletType, walletId) {
    if (walletId) {
      const w = this.conn.prepare(
        `SELECT id, type FROM payment_wallets WHERE ${this._own('')} AND id = ? AND is_active = 1`
      ).get(walletId);
      if (!w) throw new NotFoundError('partners', 'wallet', 'المحفظة غير موجودة أو معطلة');
      return { id: Number(w.id), type: w.type };
    }
    const def = this.conn.prepare(
      `SELECT id FROM payment_wallets WHERE ${this._own('')} AND type = ? AND is_default = 1 AND is_active = 1 LIMIT 1`
    ).get(walletType);
    return { id: def ? Number(def.id) : null, type: walletType };
  }

  _partner(id) {
    const pid = posInt(id, 'invalid_partner_id');
    const p = this.conn.prepare('SELECT * FROM partners WHERE id = ?').get(pid);
    if (!p) throw new NotFoundError('partners', 'partner', 'الشريك غير موجود');
    return p;
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partners-add — db.js:16519
  // ══════════════════════════════════════════════════════════════════
  /**
   * إضافة شريك + قيد استثماره في الخزنة **في معاملة واحدة**.
   *
   * حارس مجموع النسب ≤ ١٠٠٪: نسب الشركاء ليست أوزانًا تُطبَّع، بل حصص من ربح
   * واحد. مجموع > ١٠٠ يعني توزيع أكثر من الربح.
   */
  add(payload = {}, actor = {}) {
    const p = payload;
    const newShare = num(p.share_percentage, 0);

    if (newShare < 0 || newShare > 100) {
      throw new ValidationError('partners', 'share_percentage', 'نسبة الشريك يجب أن تكون بين 0 و 100');
    }

    const existingShares = Number(this.conn.prepare(
      'SELECT COALESCE(SUM(share_percentage), 0) AS total FROM partners'
    ).get().total) || 0;
    if (existingShares + newShare > 100) {
      throw new ValidationError(
        'partners', 'share_percentage',
        `مجموع نسب الشركاء سيتجاوز 100%. النسب الحالية: ${existingShares}%، المتاح: ${100 - existingShares}%`
      );
    }

    const investmentAmount = num(p.investment_amount, 0);
    // Audit-B: استثمار سالب كان يُقيَّد في رأس المال بلا قيد خزنة مقابل.
    if (!Number.isFinite(investmentAmount) || investmentAmount < 0 || investmentAmount > 1000000000) {
      throw new ValidationError('partners', 'investment_amount', 'مبلغ الاستثمار غير صحيح');
    }
    for (const k of ['profit_share_devices','profit_share_accessories','profit_share_repair_parts','profit_share_repairs','profit_share_transfers','profit_share_other','profit_share_all']) {
      const v = num(p[k], 0);
      if (!Number.isFinite(v) || v < 0 || v > 100) {
        throw new ValidationError('partners', k, 'نسبة توزيع الربح يجب أن تكون بين 0 و 100');
      }
    }
    const partnerName = reqStr(p.name, 'name_required');
    const walletType = sanitizeEnum(p.wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'invalid_wallet_id') : null;
    const username = actor.username || 'system';

    return this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO partners(name,phone,email,share_percentage,investment_amount,
          partnership_type,profit_share_devices,profit_share_accessories,
          profit_share_repair_parts,profit_share_repairs,profit_share_transfers,profit_share_other,profit_share_all,
          agreement_start_date,agreement_end_date,agreement_terms,status,notes)
        VALUES (@name,@phone,@email,@share,@investment,
          @partnershipType,@profitDevices,@profitAccessories,
          @profitRepairParts,@profitRepairs,@profitTransfers,@profitOther,@profitAll,
          @startDate,@endDate,@terms,@status,@notes)
      `).run({
        name: partnerName,
        phone: (p.phone || '').trim() || null,
        email: (p.email || '').trim() || null,
        share: newShare,
        investment: investmentAmount,
        partnershipType: p.partnership_type || 'both',
        profitDevices: num(p.profit_share_devices, 0),
        profitAccessories: num(p.profit_share_accessories, 0),
        profitRepairParts: num(p.profit_share_repair_parts, 0),
        profitRepairs: num(p.profit_share_repairs, 0),
        profitTransfers: num(p.profit_share_transfers, 0),
        profitOther: num(p.profit_share_other, 0),
        profitAll: num(p.profit_share_all, 0),
        startDate: p.agreement_start_date || null,
        endDate: p.agreement_end_date || null,
        terms: p.agreement_terms || null,
        status: p.status || 'active',
        notes: p.notes || null,
      });

      const partnerId = Number(info.lastInsertRowid);

      if (investmentAmount > 0) {
        const w = this._walletFor(walletType, walletId);
        this.conn.prepare(`
          INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
          VALUES ('deposit', 'partner_investment', ?, 'استثمار شريك', ?, ?, ?, ?, 'partner', ?, 1, 0, ?)
        `).run(
          investmentAmount,
          `استثمار من الشريك: ${partnerName}`,
          payMethodOf(w.type), w.type, w.id,
          partnerId,
          username
        );

        this.conn.prepare(`
          INSERT INTO partner_transactions(partner_id, type, amount, description)
          VALUES (?, 'investment', ?, ?)
        `).run(partnerId, investmentAmount, 'استثمار افتتاحي عند إضافة الشريك');
      }

      return { ok: true, id: partnerId };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partners-update — db.js:16610
  // ══════════════════════════════════════════════════════════════════
  update(payload = {}) {
    const p = payload;
    const id = posInt(p.id, 'invalid_id');
    const cur = this.conn.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    if (!cur) throw new NotFoundError('partners', 'partner', 'not_found');

    const newShare = p.share_percentage !== null && p.share_percentage !== undefined
      ? Number(p.share_percentage) : cur.share_percentage;
    if (newShare < 0 || newShare > 100) {
      throw new ValidationError('partners', 'share_percentage', 'نسبة الشريك يجب أن تكون بين 0 و 100');
    }

    const otherShares = Number(this.conn.prepare(
      'SELECT COALESCE(SUM(share_percentage), 0) AS total FROM partners WHERE id != ?'
    ).get(id).total) || 0;
    if (otherShares + newShare > 100) {
      throw new ValidationError(
        'partners', 'share_percentage',
        `مجموع نسب الشركاء سيتجاوز 100%. نسب الشركاء الآخرين: ${otherShares}%، المتاح: ${100 - otherShares}%`
      );
    }

    // Audit-456: نسب توزيع الربح في التعديل كانت بلا سقف (الإضافة مقيدة).
    for (const k of ['profit_share_devices', 'profit_share_accessories', 'profit_share_repair_parts',
      'profit_share_repairs', 'profit_share_transfers', 'profit_share_other', 'profit_share_all']) {
      if (p[k] !== null && p[k] !== undefined) {
        const v = Number(p[k]);
        if (typeof p[k] === 'boolean' || Array.isArray(p[k])
          || !Number.isFinite(v) || v < 0 || v > 100) {
          throw new ValidationError('partners', k, 'نسبة توزيع الربح يجب أن تكون بين 0 و 100');
        }
      }
    }
    const pick = (key, curVal) => (p[key] !== null && p[key] !== undefined ? p[key] : curVal);
    const pickNum = (key, curVal) => (p[key] !== null && p[key] !== undefined ? Number(p[key]) : (curVal ?? 0));

    this.conn.prepare(`UPDATE partners SET
      name=@name,phone=@phone,email=@email,share_percentage=@share,investment_amount=@investment,
      partnership_type=@partnershipType,profit_share_devices=@profitDevices,profit_share_accessories=@profitAccessories,
      profit_share_repair_parts=@profitRepairParts,profit_share_repairs=@profitRepairs,profit_share_transfers=@profitTransfers,profit_share_other=@profitOther,profit_share_all=@profitAll,
      agreement_start_date=@startDate,agreement_end_date=@endDate,agreement_terms=@terms,status=@status,notes=@notes
      WHERE id=@id`).run({
      id,
      name: p.name !== null && p.name !== undefined ? String(p.name).trim() : cur.name,
      phone: p.phone !== null && p.phone !== undefined ? String(p.phone).trim() : cur.phone,
      email: p.email !== null && p.email !== undefined ? String(p.email).trim() : cur.email,
      share: newShare,
      // 🔒 مبلغ الاستثمار **لا يُعدَّل من هنا** — db.js:16645. التعديل كان يكتب
      //    الرقم على الشريك بلا قيد خزنة ولا قيد دفتر، فيظهر رصيد مفتوح وهمي
      //    ويُرفض الحذف. الزيادة من «معاملة جديدة ← استثمار» التي تسجّل الاثنين.
      investment: cur.investment_amount,
      partnershipType: pick('partnership_type', cur.partnership_type),
      profitDevices: pickNum('profit_share_devices', cur.profit_share_devices),
      profitAccessories: pickNum('profit_share_accessories', cur.profit_share_accessories),
      profitRepairParts: pickNum('profit_share_repair_parts', cur.profit_share_repair_parts),
      profitRepairs: pickNum('profit_share_repairs', cur.profit_share_repairs),
      profitTransfers: pickNum('profit_share_transfers', cur.profit_share_transfers),
      profitOther: pickNum('profit_share_other', cur.profit_share_other),
      profitAll: pickNum('profit_share_all', cur.profit_share_all),
      startDate: pick('agreement_start_date', cur.agreement_start_date),
      endDate: pick('agreement_end_date', cur.agreement_end_date),
      terms: pick('agreement_terms', cur.agreement_terms),
      status: pick('status', cur.status),
      notes: p.notes !== null && p.notes !== undefined ? String(p.notes) : cur.notes,
    });

    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partners-delete — db.js:16662
  // ══════════════════════════════════════════════════════════════════
  /**
   * الحذف يرفض رصيدًا مفتوحًا: صافي (استثمار − مسحوبات) ≠ ٠ يعني حسابات لم
   * تُسوَّ بعد، وحذفها يمحو أثر مال حقيقي. و`force` قرار أدمن صريح.
   *
   * و`safe_transactions` **لا تُمسّ**: هي السجل الدائم لما دخل وخرج فعلًا.
   */
  remove(payload = {}, actor = {}) {
    const p = payload;
    const id = posInt(p.id, 'invalid_id');
    const partner = this.conn.prepare('SELECT * FROM partners WHERE id = ?').get(id);
    if (!partner) throw new NotFoundError('partners', 'partner', 'الشريك غير موجود');

    const netBalance = (Number(partner.investment_amount) || 0) - (Number(partner.total_withdrawals) || 0);
    const force = p.force === true;

    if (!force && Math.abs(netBalance) > this._eps()) {
      const tail = netBalance > 0
        ? 'لازم تسجل سحب بقيمة الرصيد قبل الحذف.'
        : 'في سحوبات أكبر من الاستثمار — راجع المعاملات قبل الحذف.';
      throw new ValidationError(
        'partners', 'balance',
        `الشريك لسه عنده رصيد مفتوح: ${netBalance.toFixed(this._dp())} ج.م. ${tail}`
      );
    }

    this._tx(() => {
      this.conn.prepare('DELETE FROM partner_transactions WHERE partner_id = ?').run(id);
      this.conn.prepare('DELETE FROM partner_profit_distributions WHERE partner_id = ?').run(id);
      this.conn.prepare('DELETE FROM partners WHERE id = ?').run(id);
    });

    this._audit('PARTNER_DELETED', {
      partner_id: id,
      name: partner.name,
      investment_amount: partner.investment_amount,
      total_withdrawals: partner.total_withdrawals,
      net_balance: netBalance,
      force,
    }, actor.userId);

    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /partner-transactions — db.js:16712
  // ══════════════════════════════════════════════════════════════════
  transactions(url) {
    const partnerId = url.searchParams.get('partner_id');
    const page = url.searchParams.get('page');

    // Original: `if (partnerId)` on the raw string — '0'/'abc' filter to
    // Number(...) (0/NaN -> no rows), ''/absent means all. paginate clamps
    // pageSize to 10..200; paginatedJson nests pagination + hasNext/hasPrev.
    const hasPartner = !!partnerId;
    const pid = hasPartner ? Number(partnerId) : null;
    const where = hasPartner ? 'WHERE partner_id = ?' : '';
    const args = hasPartner ? [pid] : [];

    if (page) {
      const pg = Math.max(1, parseInt(page, 10) || 1);
      const pageSize = Math.min(200, Math.max(10, parseInt(url.searchParams.get('pageSize'), 10) || 50));
      const total = Number(this.conn.prepare(
        `SELECT COUNT(*) AS total FROM partner_transactions ${where}`
      ).get(...args).total) || 0;
      const data = this.conn.prepare(
        `SELECT * FROM partner_transactions ${where} ORDER BY id DESC LIMIT ? OFFSET ?`
      ).all(...args, pageSize, (pg - 1) * pageSize);
      return {
        data,
        pagination: {
          page: pg, pageSize, total,
          totalPages: Math.ceil(total / pageSize),
          hasNext: pg * pageSize < total, hasPrev: pg > 1,
        },
      };
    }

    return hasPartner
      ? this.conn.prepare('SELECT * FROM partner_transactions WHERE partner_id = ? ORDER BY id DESC').all(pid)
      : this.conn.prepare('SELECT * FROM partner_transactions ORDER BY id DESC LIMIT 500').all();
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-transaction-add — db.js:16740
  // ══════════════════════════════════════════════════════════════════
  /**
   * معاملة شريك + قيدها في الخزنة.
   *
   * ⚠️ `distribution_id` موجودة ⇒ **لا قيد خزنة**: صف التوزيع استحقاق لا كاش،
   *    والكاش يُكتب وقت `partner-distribution-pay` (وإلا خرج المال مرتين).
   *    و`profit_share` مرادف قديم لـ`profit_distribution` (CHECK العمود).
   */
  transactionAdd(payload = {}, actor = {}) {
    const p = payload;
    const partnerId = posInt(p.partner_id, 'invalid_partner_id');

    let txType = reqStr(p.type, 'type_required');
    if (txType === 'profit_share') txType = 'profit_distribution';
    txType = sanitizeEnum(txType, ['investment', 'withdrawal', 'profit_distribution'], null);
    if (!txType) throw new ValidationError('partners', 'type', 'نوع المعاملة غير صالح');

    if (!isValidMoney(p.amount, { positive: true })) {
      throw new ValidationError('partners', 'amount', 'invalid_amount');
    }
    const txAmount = posNum(p.amount, 'invalid_amount');
    const txDesc = (p.description || '').trim() || null;
    const walletType = sanitizeEnum(p.wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'invalid_wallet_id') : null;
    const username = actor.username || 'system';

    const partner = this.conn.prepare('SELECT name FROM partners WHERE id = ?').get(partnerId);
    if (!partner) throw new NotFoundError('partners', 'partner', 'الشريك غير موجود');

    return this._tx(() => {
      const info = this.conn.prepare(`
        INSERT INTO partner_transactions(partner_id,type,amount,description,distribution_id)
        VALUES (@partnerId,@type,@amount,@desc,@distId)
      `).run({
        partnerId, type: txType, amount: txAmount, desc: txDesc, distId: p.distribution_id || null,
      });
      const txId = Number(info.lastInsertRowid);

      const skipSafe = !!p.distribution_id;

      if (!skipSafe) {
        const w = this._walletFor(walletType, walletId);
        const method = payMethodOf(w.type);

        if (txType === 'investment') {
          this.conn.prepare(`
            INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
            VALUES ('deposit', 'partner_investment', ?, 'استثمار شريك', ?, ?, ?, ?, 'partner_transaction', ?, 1, 0, ?)
          `).run(
            txAmount,
            `استثمار من الشريك: ${partner.name}${txDesc ? ` - ${txDesc}` : ''}`,
            method, w.type, w.id, txId, username
          );
        } else {
          const isPayout = txType === 'profit_distribution';
          const cat = isPayout ? 'توزيع أرباح شريك' : 'سحب شريك';
          const desc = isPayout ? `توزيع أرباح للشريك: ${partner.name}` : `سحب الشريك: ${partner.name}`;
          this.conn.prepare(`
            INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
            VALUES ('withdrawal', ?, ?, ?, ?, ?, ?, ?, 'partner_transaction', ?, 1, 0, ?)
          `).run(
            isPayout ? 'partner_profit_payout' : 'partner_withdrawal',
            txAmount, cat,
            `${desc}${txDesc ? ` - ${txDesc}` : ''}`,
            method, w.type, w.id, txId, username
          );
        }
      }

      if (txType === 'withdrawal' || txType === 'profit_distribution') {
        this.conn.prepare(
          'UPDATE partners SET total_withdrawals = ROUND(COALESCE(total_withdrawals, 0) + ?, ?) WHERE id = ?'
        ).run(txAmount, this._dp(), partnerId);
      } else if (txType === 'investment') {
        this.conn.prepare(
          'UPDATE partners SET investment_amount = ROUND(COALESCE(investment_amount, 0) + ?, ?) WHERE id = ?'
        ).run(txAmount, this._dp(), partnerId);
      }

      return { ok: true, id: txId };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-confirm-distribution — db.js:17223
  // ══════════════════════════════════════════════════════════════════
  /**
   * تأكيد توزيع أرباح شهر — صفّ لكل شريك بحالته `pending`.
   *
   * والخصم من النصيب يُحسب **هنا من قاعدة البيانات** لا من الواجهة: الواجهة
   * قد تكون قديمة أو معدَّلة، والمسحوبات تحت الحساب مال حقيقي.
   */
  confirmDistribution(payload = {}) {
    const p = payload;
    const month = reqStr(p.month, 'month_required');
    const distributions = p.distributions;
    if (!distributions || !Array.isArray(distributions) || !distributions.length
      || distributions.length > 200) {
      throw new ValidationError('partners', 'distributions', 'distributions_required');
    }
    // Audit-456: شهر وهمي/نصيب سالب أو ضخم كان يُقيَّد ويُدفع، وفشل صف
    // متأخر كان يترك صفوفًا سابقة (partial write). تحقق الكل قبل أي كتابة.
    if (!partnerDraws.isMonth(month)) {
      throw new ValidationError('partners', 'month', 'شهر التوزيع غير صحيح (YYYY-MM)');
    }
    for (const dist of distributions) {
      const pid = dist && dist.partner_id;
      if (!pid || !this.conn.prepare('SELECT id FROM partners WHERE id = ?').get(pid)) {
        throw new ValidationError('partners', 'partner_id', 'الشريك غير موجود');
      }
      if (!isValidMoney(dist.total_share)) {
        throw new ValidationError('partners', 'total_share', 'نصيب الشريك غير صحيح');
      }
    }

    // Batch14 parity: original confirm is NOT transactional — a later
    // entry failure leaves earlier distributions created (quirk, flagged).
    {
      const results = [];

      for (const dist of distributions) {
        const existing = this.conn.prepare(
          'SELECT id FROM partner_profit_distributions WHERE partner_id = ? AND month = ?'
        ).get(dist.partner_id, month);

        if (existing) {
          results.push({ partner_id: dist.partner_id, status: 'already_exists' });
          continue;
        }

        const info = this.conn.prepare(`
          INSERT INTO partner_profit_distributions(
            partner_id, month, devices_sales_count, devices_profit,
            accessories_sales_count, accessories_profit,
            repair_parts_sales_count, repair_parts_profit, repairs_count, repairs_profit,
            transfers_count, transfers_profit,
            partner_devices_share, partner_accessories_share,
            partner_repair_parts_share, partner_repairs_share, partner_transfers_share,
            total_share, status, notes
          ) VALUES (
            @partnerId, @month, @devicesSalesCount, @devicesProfit,
            @accessoriesSalesCount, @accessoriesProfit,
            @repairPartsSalesCount, @repairPartsProfit, @repairsCount, @repairsProfit,
            @transfersCount, @transfersProfit,
            @partnerDevicesShare, @partnerAccessoriesShare,
            @partnerRepairPartsShare, @partnerRepairsShare, @partnerTransfersShare,
            @totalShare, 'pending', @notes
          )
        `).run({
          partnerId: dist.partner_id,
          month,
          devicesSalesCount: dist.devices_sales_count || 0,
          devicesProfit: dist.devices_profit || 0,
          accessoriesSalesCount: dist.accessories_sales_count || 0,
          accessoriesProfit: dist.accessories_profit || 0,
          repairPartsSalesCount: dist.repair_parts_sales_count ?? 0,
          repairPartsProfit: dist.repair_parts_profit ?? 0,
          repairsCount: dist.repairs_count ?? 0,
          repairsProfit: dist.repairs_profit ?? 0,
          transfersCount: dist.transfers_count ?? 0,
          transfersProfit: dist.transfers_profit ?? 0,
          partnerDevicesShare: dist.partner_devices_share || 0,
          partnerAccessoriesShare: dist.partner_accessories_share || 0,
          partnerRepairPartsShare: dist.partner_repair_parts_share ?? 0,
          partnerRepairsShare: dist.partner_repairs_share ?? 0,
          partnerTransfersShare: dist.partner_transfers_share ?? 0,
          totalShare: dist.total_share || 0,
          notes: dist.notes || `توزيع أرباح شهر ${month}`,
        });

        const distId = Number(info.lastInsertRowid);

        this.conn.prepare(`
          INSERT INTO partner_transactions(partner_id, type, amount, description, distribution_id)
          VALUES (?, 'profit_distribution', ?, ?, ?)
        `).run(dist.partner_id, dist.total_share ?? null, `توزيع أرباح شهر ${month}`, distId);

        // 💰 المسحوبات تحت الحساب والمرحّل يُخصمان من النصيب — والحساب من
        //    قاعدة البيانات لا من الواجهة.
        if (partnerDraws.isMonth(month)) {
          const st = partnerDraws.settlementFor(this.conn, dist.partner_id, month, dist.total_share || 0);
          this.conn.prepare(
            'UPDATE partner_profit_distributions SET draws_deducted = ?, carry_in = ?, net_payable = ? WHERE id = ?'
          ).run(st.draws_deducted, st.carry_in, st.net_payable, distId);
          if (st.draw_ids.length) {
            this.conn.prepare(
              `UPDATE partner_transactions SET settled_distribution_id = ?
                WHERE id IN (${st.draw_ids.map(() => '?').join(',')})`
            ).run(distId, ...st.draw_ids);
          }
        }

        results.push({ partner_id: dist.partner_id, distribution_id: distId, status: 'created' });
      }

      return { ok: true, results };
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-distribution-pay — db.js:17505
  // ══════════════════════════════════════════════════════════════════
  /**
   * دفع توزيع: هنا **يخرج المال** فعلًا.
   *
   *   • يُدفع **الصافي** (`net_payable`) لا النصيب — المسحوبات ظهرت كسحب
   *     مستقل، فدفع النصيب كاملًا يعدّها مرتين.
   *   • صافي ≤ ٠ (المسحوبات غطّت النصيب أو زادت) ⇒ يُقفل «مدفوع» **بلا قيد
   *     خزنة**: لا كاش يخرج.
   *   • حارس `reference_type='partner_distribution'` يمنع قيدًا ثانيًا لنفس
   *     التوزيع (وإلا خرج المال مرتين) — ويسامح صفًّا قديمًا مُرحّلًا بأداة
   *     `tools/partner-payout-backfill.js`.
   */
  distributionPay(payload = {}, actor = {}) {
    const p = payload;
    const id = posInt(p.id, 'invalid_id');

    const dist = this.conn.prepare(`
      SELECT d.*, pr.name AS partner_name
      FROM partner_profit_distributions d
      LEFT JOIN partners pr ON pr.id = d.partner_id
      WHERE d.id = ?
    `).get(id);
    if (!dist) throw new NotFoundError('partners', 'distribution', 'distribution_not_found');
    if (dist.status === 'paid') throw new ValidationError('partners', 'status', 'already_paid');
    if (dist.status === 'cancelled') throw new ValidationError('partners', 'status', 'التوزيع ملغي — مايتدفعش');

    const hasNet = dist.net_payable !== null && dist.net_payable !== undefined;
    const payAmount = hasNet
      ? Math.max(0, this._r(Number(dist.net_payable) || 0))
      : (Number(dist.total_share) || 0);
    if (!hasNet && payAmount <= 0) {
      throw new ValidationError('partners', 'amount', 'مبلغ التوزيع صفر — مفيش حاجة تتدفع');
    }

    const walletType = sanitizeEnum(p.wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'invalid_wallet_id') : null;
    const username = actor.username || 'system';

    return this._tx(() => {
      const w = this._walletFor(walletType, walletId);

      this.conn.prepare(`
        UPDATE partner_profit_distributions
        SET status='paid', paid_at=datetime('now', 'localtime'), paid_amount=?
        WHERE id=?
      `).run(payAmount, id);

      if (payAmount > 0) {
        const already = this.conn.prepare(`
          SELECT 1 FROM safe_transactions
          WHERE reference_type = 'partner_distribution' AND reference_id = ? AND deleted_at IS NULL
        `).get(id);

        if (!already) {
          this.conn.prepare(`
            INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
            VALUES ('withdrawal', 'partner_profit_payout', ?, 'توزيع أرباح شريك', ?, ?, ?, ?, 'partner_distribution', ?, 1, 0, ?)
          `).run(
            payAmount,
            `توزيع أرباح شهر ${dist.month} للشريك: ${dist.partner_name || `#${dist.partner_id}`}`,
            payMethodOf(w.type), w.type, w.id, id, username
          );
        }

        this.conn.prepare(
          'UPDATE partners SET total_withdrawals = ROUND(COALESCE(total_withdrawals, 0) + ?, ?) WHERE id = ?'
        ).run(payAmount, this._dp(), dist.partner_id);
      }

      return { ok: true };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-distribution-cancel — db.js:17583
  // ══════════════════════════════════════════════════════════════════
  /**
   * إلغاء توزيع لم يُدفع. صفّ الدفتر يُحذف، **والمسحوبات التي خصمها التوزيع
   * تعود غير مسوّاة** لتُخصم في التوزيع القادم — وإلا ضاع خصمها للأبد.
   */
  distributionCancel(payload = {}) {
    const id = posInt(payload.id, 'invalid_id');

    const dist = this.conn.prepare('SELECT * FROM partner_profit_distributions WHERE id = ?').get(id);
    if (!dist) throw new NotFoundError('partners', 'distribution', 'distribution_not_found');
    if (dist.status === 'paid') throw new ValidationError('partners', 'status', 'cannot_cancel_paid');

    return this._tx(() => {
      this.conn.prepare("UPDATE partner_profit_distributions SET status='cancelled' WHERE id=?").run(id);
      this.conn.prepare('DELETE FROM partner_transactions WHERE distribution_id=?').run(id);
      this.conn.prepare('UPDATE partner_transactions SET settled_distribution_id = NULL WHERE settled_distribution_id = ?').run(id);
      return { ok: true };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-monthly-draw-set — db.js:16427
  // ══════════════════════════════════════════════════════════════════
  monthlyDrawSet(payload = {}) {
    const p = payload;
    const pid = posInt(p.partner_id, 'invalid_partner_id');
    if (!this.conn.prepare('SELECT 1 FROM partners WHERE id = ?').get(pid)) {
      throw new NotFoundError('partners', 'partner_not_found', 'الشريك غير موجود');
    }

    const enabled = p.enabled === true || p.enabled === 1 || p.enabled === '1';
    const amount = Number(p.amount) || 0;
    const day = parseInt(p.day, 10);
    if (enabled && !(amount > 0)) throw new ValidationError('partners', 'amount', 'المبلغ الشهري لازم يكون أكبر من صفر');
    if (!(day >= 1 && day <= 31)) throw new ValidationError('partners', 'day', 'يوم الصرف من 1 لـ 31');

    this.conn.prepare(
      'UPDATE partners SET monthly_draw_enabled = ?, monthly_draw_amount = ?, monthly_draw_day = ? WHERE id = ?'
    ).run(enabled ? 1 : 0, this._r(Math.max(0, amount)), day, pid);

    return { ok: true };
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /partner-draws-due — db.js:16442
  // ══════════════════════════════════════════════════════════════════
  drawsDue() {
    return partnerDraws.dueDraws(this.conn);
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /partner-draws — db.js:16447
  // ══════════════════════════════════════════════════════════════════
  draws(url) {
    const pid = posInt(url.searchParams.get('partner_id'), 'invalid_partner_id');
    return this.conn.prepare(`
      SELECT pt.id, pt.amount, pt.draw_month, pt.description, pt.created_at, pt.settled_distribution_id,
             d.month AS settled_month
      FROM partner_transactions pt
      LEFT JOIN partner_profit_distributions d ON d.id = pt.settled_distribution_id
      WHERE pt.partner_id = ? AND pt.type = 'withdrawal' AND pt.draw_month IS NOT NULL
      ORDER BY pt.draw_month DESC, pt.id DESC
    `).all(pid);
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-draw-pay — db.js:16462
  // ══════════════════════════════════════════════════════════════════
  /**
   * صرف المسحوب الشهري: صفّ `withdrawal` بـ`draw_month` + **قيد خزنة خارج**.
   *
   * ومرة واحدة لكل شريك في الشهر (حارس 16477): صرفان لنفس الشهر يضاعف
   * المسحوب ويخصم مرتين من نصيب الشريك في التوزيع القادم.
   */
  drawPay(payload = {}, actor = {}) {
    const p = payload;
    const pid = posInt(p.partner_id, 'invalid_partner_id');
    const partner = this.conn.prepare('SELECT * FROM partners WHERE id = ?').get(pid);
    if (!partner) throw new NotFoundError('partners', 'partner_not_found', 'الشريك غير موجود');

    const month = p.month ? String(p.month) : partnerDraws.monthOf();
    if (!partnerDraws.isMonth(month)) throw new ValidationError('partners', 'month', 'الشهر غير صحيح (YYYY-MM)');

    const rawAmount = p.amount !== null && p.amount !== undefined && p.amount !== ''
      ? p.amount : partner.monthly_draw_amount;
    const amount = this._r(Number(rawAmount) || 0);
    if (!(amount > 0)) throw new ValidationError('partners', 'amount', 'المبلغ لازم يكون أكبر من صفر');

    const dup = this.conn.prepare(
      'SELECT 1 FROM partner_transactions WHERE partner_id = ? AND draw_month = ?'
    ).get(pid, month);
    if (dup) {
      throw new ConflictError('partners', `مسحوب شهر ${month} للشريك ${partner.name} اتصرف قبل كده`);
    }

    const walletType = sanitizeEnum(p.wallet_type, ['cash', 'mobile_wallet', 'bank'], 'cash');
    const walletId = p.wallet_id ? posInt(p.wallet_id, 'invalid_wallet_id') : null;
    const username = actor.username || 'system';
    const note = (p.notes || '').toString().trim();

    // الأصل (db.js:16513-16540): نوع المحفظة وطريقة الدفع من الطلب نفسه
    // لا من صف المحفظة — محفظة بنك صريحة مع wallet_type=cash تُسجَّل كاش.
    // التحقق الوحيد المضاف أمنيًا: المحفظة الصريحة لازم تكون من فرع
    // الجهاز وفعّالة (_walletFor) بدل ثقة الأصل العمياء في wallet_id.
    // وأخطاء المعاملة (حارس الرصيد السالب مثلًا) عندهم 400 بنص الخطأ
    // (db.js:16538) لا 500.
    try {
      return this._tx(() => {
      const w = this._walletFor(walletType, walletId);

      const info = this.conn.prepare(`
        INSERT INTO partner_transactions(partner_id, type, amount, description, draw_month)
        VALUES (?, 'withdrawal', ?, ?, ?)
      `).run(
        pid, amount,
        `مسحوب شهري تحت الحساب — ${month}${note ? ` — ${note}` : ''}`,
        month
      );
      const txId = Number(info.lastInsertRowid);

      this.conn.prepare(`
        INSERT INTO safe_transactions(type, sub_type, amount, category, description, payment_method, wallet_type, wallet_id, reference_type, reference_id, affects_capital, affects_profit, created_by)
        VALUES ('withdrawal', 'partner_profit_payout', ?, 'مسحوب شريك تحت الحساب', ?, ?, ?, ?, 'partner_transaction', ?, 1, 0, ?)
      `).run(
        amount,
        `مسحوب شهري للشريك: ${partner.name} — ${month}`,
        payMethodOf(walletType), walletType, w.id, txId, username
      );

      this.conn.prepare(
        'UPDATE partners SET total_withdrawals = ROUND(COALESCE(total_withdrawals, 0) + ?, ?) WHERE id = ?'
      ).run(amount, this._dp(), pid);

      this._audit('PARTNER_DRAW_PAID', {
        partner_id: pid, month, amount, wallet_type: walletType,
      }, actor.userId);

      return { ok: true, id: txId, month, amount };
      });
    } catch (e) {
      if (e instanceof BackendError) throw e;
      throw new ValidationError('partners', 'draw_pay', (e && e.message) || 'تعذّر صرف المسحوب');
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // POST /partner-draw-cancel — db.js:16503
  // ══════════════════════════════════════════════════════════════════
  /**
   * إلغاء مسحوب **لم يُخصم** من توزيع. القيد يُمسح من الخزنة (soft) ويُحذف
   * صفّ الدفتر، ويُنقص `total_withdrawals` بلا نزول تحت الصفر.
   *
   * ⚠️ ولو كان التوزيع قد خصمه، الإلغاء مرفوض: حذف الصف يجعل التوزيع يحمل
   *    `draws_deducted` بلا مسحوب مقابل — خصم بلا سبب.
   */
  drawCancel(payload = {}, actor = {}) {
    const id = posInt(payload.id, 'invalid_id');
    const row = this.conn.prepare(
      'SELECT * FROM partner_transactions WHERE id = ? AND draw_month IS NOT NULL'
    ).get(id);
    if (!row) throw new NotFoundError('partners', 'المسحوب غير موجود');
    if (row.settled_distribution_id) {
      throw new ValidationError('partners', 'المسحوب ده اتخصم في توزيع أرباح — ألغي التوزيع الأول');
    }

    const who = actor.username || 'system';

    return this._tx(() => {
      this.conn.prepare(
        `UPDATE safe_transactions SET deleted_at = datetime('now','localtime'), deleted_by = ?
          WHERE reference_type = 'partner_transaction' AND reference_id = ? AND deleted_at IS NULL`
      ).run(who, id);
      this.conn.prepare('DELETE FROM partner_transactions WHERE id = ?').run(id);
      this.conn.prepare(
        'UPDATE partners SET total_withdrawals = MAX(0, COALESCE(total_withdrawals, 0) - ?) WHERE id = ?'
      ).run(row.amount, row.partner_id);
      return { ok: true };
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // GET /partner-statement — db.js:17364
  // ══════════════════════════════════════════════════════════════════
  /**
   * كشف حساب الشريك — مصدر واحد للحركة والرصيد.
   *
   * الدلالة المعلَنة:
   *   • الرصيد يتحرك بالـ**كاش**: استثمار (+) · سحب (−) · توزيع **مدفوع** (−).
   *   • التوزيع **المعلّق** التزام لا حركة — سطر منفصل خارج الرصيد الجاري.
   *   • ⚠️ التوزيع مسجَّل **مرتين**: صفّ في `partner_transactions` وقت التأكيد
   *     وصفّ في `partner_profit_distributions` بحالته. عرض الاثنين = ازدواج،
   *     فتُستبعد صفوف الدفتر التي لها `distribution_id` ويُؤخذ التوزيع من
   *     جدوله بحالته وتاريخ دفعه الحقيقي.
   *   • المدفوع فعليًا (`paid_amount`) لا النصيب: المسحوبات ظهرت كسحب مستقل.
   */
  statement(url) {
    const pid = posInt(url.searchParams.get('id'), 'invalid_partner_id');
    const partner = this.conn.prepare('SELECT * FROM partners WHERE id = ?').get(pid);
    if (!partner) throw new NotFoundError('partners', 'partner', 'الشريك غير موجود');

    // stats.isoDate (db/stats.js:177): strict YYYY-MM-DD only, no slash/single-digit
    const iso = (v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const from = iso(url.searchParams.get('from'));
    const to = iso(url.searchParams.get('to'));

    // حدود الفترة كوسائط لا كنصّ مدمج — نفس النتيجة بلا تركيب SQL.
    const inRange = (col) => {
      let s = '';
      if (from) s += ` AND date(${col}) >= date(@from)`;
      if (to) s += ` AND date(${col}) <= date(@to)`;
      return s;
    };
    const args = { pid };
    if (from) args.from = from;
    if (to) args.to = to;

    const txRows = this.conn.prepare(`
      SELECT pt.id, pt.type, pt.amount, pt.description, pt.created_at AS at, pt.draw_month
      FROM partner_transactions pt
      WHERE pt.partner_id = @pid AND pt.distribution_id IS NULL
        AND pt.type IN ('investment','withdrawal') ${inRange('pt.created_at')}
      ORDER BY date(pt.created_at), pt.id
    `).all(args);

    const paidRows = this.conn.prepare(`
      SELECT d.id, 'distribution' AS type, COALESCE(d.paid_amount, d.total_share) AS amount, d.month, d.status,
             d.total_share, d.draws_deducted, d.carry_in,
             COALESCE(d.paid_at, d.created_at) AS at
      FROM partner_profit_distributions d
      WHERE d.partner_id = @pid AND d.status = 'paid' ${inRange('COALESCE(d.paid_at, d.created_at)')}
      ORDER BY date(at), d.id
    `).all(args);

    let opening = 0;
    if (from) {
      const beforeTx = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(CASE WHEN pt.type='investment' THEN pt.amount ELSE -pt.amount END), 0) AS net
        FROM partner_transactions pt
        WHERE pt.partner_id = @pid AND pt.distribution_id IS NULL
          AND pt.type IN ('investment','withdrawal')
          AND date(pt.created_at) < date(@from)
      `).get({ pid, from }).net) || 0;

      const beforeDist = Number(this.conn.prepare(`
        SELECT COALESCE(SUM(COALESCE(d.paid_amount, d.total_share)), 0) AS total
        FROM partner_profit_distributions d
        WHERE d.partner_id = @pid AND d.status = 'paid'
          AND date(COALESCE(d.paid_at, d.created_at)) < date(@from)
      `).get({ pid, from }).total) || 0;

      opening = this._r(beforeTx - beforeDist);
    }

    const merged = [...txRows, ...paidRows]
      .sort((a, b) => String(a.at).localeCompare(String(b.at)) || (a.id - b.id));

    let running = opening;
    const rows = merged.map((r) => {
      const amt = Number(r.amount) || 0;
      const signed = r.type === 'investment' ? amt : -amt;
      running = this._r(running + signed);

      let label;
      if (r.type === 'investment') label = 'استثمار';
      else if (r.type === 'withdrawal') {
        label = r.draw_month ? `مسحوب شهري تحت الحساب ${r.draw_month}` : 'سحب';
      } else {
        label = `توزيع أرباح ${r.month || ''}`.trim();
        const deducted = (Number(r.draws_deducted) || 0) + (Number(r.carry_in) || 0);
        if (deducted > 0) {
          label += ` (النصيب ${this._r(Number(r.total_share) || 0)} − مسحوبات ${this._r(deducted)})`;
        }
      }

      return {
        id: r.id,
        at: r.at,
        type: r.type,
        label,
        description: r.description || null,
        amount: amt,
        direction: signed >= 0 ? 'in' : 'out',
        balance: running,
      };
    });

    const pending = this.conn.prepare(`
      SELECT id, month, COALESCE(MAX(net_payable, 0), total_share) AS amount, created_at AS at
      FROM partner_profit_distributions
      WHERE partner_id = @pid AND status = 'pending' ORDER BY month DESC
    `).all({ pid });

    const cancelled = this.conn.prepare(`
      SELECT COUNT(*) AS c, COALESCE(SUM(total_share),0) AS total
      FROM partner_profit_distributions WHERE partner_id = @pid AND status = 'cancelled'
    `).get({ pid });

    const sum = (t) => rows.filter((r) => r.type === t).reduce((a, r) => a + r.amount, 0);

    return {
      partner: {
        id: partner.id,
        name: partner.name,
        phone: partner.phone,
        partnership_type: partner.partnership_type,
        shares: effectivePartnerShares(partner),
      },
      period: { from, to },
      opening_balance: opening,
      rows,
      summary: {
        investments: this._r(sum('investment')),
        withdrawals: this._r(sum('withdrawal')),
        distributions_paid: this._r(sum('distribution')),
        closing_balance: this._r(running),
        pending_distributions: this._r(pending.reduce((a, x) => a + (Number(x.amount) || 0), 0)),
        cancelled_count: Number(cancelled.c || 0),
        cancelled_total: this._r(cancelled.total),
        column_balance: this._r(
          (Number(partner.investment_amount) || 0) - (Number(partner.total_withdrawals) || 0)
        ),
      },
      pending,
    };
  }
}

module.exports = { PartnerBackend, effectivePartnerShares, payMethodOf, ALL_SHARE_CATS };
