// db/debt-reminder.js — تذكير المديونية على واتساب (صفحة المديونيات)
//
// الفكرة: المبلغ وكشف الحساب **مايتخزنوش وقت الإضافة للطابور** — بيتبنوا لحظة الإرسال
// الفعلي في كل محاولة (renderAtSend من main/whatsapp-service.js)، والعميل اللي سدد في
// النص الرسالة بتاعته بتتلغي بحالة واضحة. الطابور ممكن يطول أيام (حد يومي)، فلو اتبنى
// الكشف وقت الإضافة كان هيوصل برقم قديم.
//
// المسارين:
//   • عميل واحد  → صف مباشر في whatsapp_send_queue (origin='debt_reminder') زي فاتورة يدوية.
//   • أكتر من عميل → حملة واتساب نوعها 'debt_reminder' (مضخة الحملات بتحطها في الطابور
//     واحدة واحدة والطابور فاضي — الفواتير أولوية، وحد يومي خاص بالحملة يسيب مكان لها).
//
// الجداول محلية (مش من جداول الفروع): جلسة الواتساب على سيرفر الفرع، والعميل تبع فرع واحد.
// «آخر تذكير» مش جدول جديد — بيتقري من الطابور نفسه (مصدر الحقيقة).
'use strict';

const ctx = require('./context');
const { moneyDp, roundMoney } = require('./money');
const ElosCountry = require('../renderer/js/country.js');
const StatementBuilder = require('../renderer/js/client-statement-builder.js');
const { clientStatementData } = require('./client-statement');

const DEBT_EPS = 0.005;              // نفس فلتر «عليهم فلوس» في قايمة العملاء (filter=debt)
const ORIGIN = 'debt_reminder';      // whatsapp_send_queue.origin
const KIND = 'debt_reminder';        // whatsapp_campaigns.kind
const MAX_BULK = 5000;

const DEFAULT_TEMPLATE = 'أهلاً {الاسم} 👋\n'
  + 'ده تذكير ودي من {المحل} إن الرصيد المستحق على حسابك: *{المبلغ}*.\n'
  + 'لو سددت خلاص، تجاهل الرسالة دي.\n\n'
  + '{{WA_CLOSING}}';
const DEFAULT_CLOSING = 'شكراً لتعاملكم معنا 🙏'; // نفس shared.js (elosSendWhatsApp)
const DEFAULT_COOLDOWN_DAYS = 7;
const DEFAULT_DAILY_LIMIT = 20;

// ───────────────────────────── Migration 198 ─────────────────────────────
// ALTER ADD COLUMN بس — مفيش صفوف بتتكتب. التشغيل التاني مابيعملش حاجة.
const M198_COLUMNS = [
  ['whatsapp_campaigns', 'kind', `TEXT NOT NULL DEFAULT 'marketing'`],
  ['whatsapp_campaigns', 'options_json', 'TEXT'],
  ['whatsapp_campaign_recipients', 'client_id', 'INTEGER'],
  ['whatsapp_send_queue', 'client_id', 'INTEGER'],
  ['whatsapp_send_queue', 'render_json', 'TEXT'],
  ['whatsapp_send_queue', 'amount_snapshot', 'REAL'],
];

function ensureDebtReminderColumns(db) {
  const added = [];
  for (const [t, c, type] of M198_COLUMNS) {
    const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(t);
    if (!exists) continue; // قاعدة أقدم من Migration 114/119 — الجداول نفسها بتتعمل قبلنا
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(x => x.name);
    if (!cols.includes(c)) { db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${type}`); added.push(`${t}.${c}`); }
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_queue_client ON whatsapp_send_queue(client_id, origin) WHERE client_id IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wa_camp_recip_client ON whatsapp_campaign_recipients(client_id) WHERE client_id IS NOT NULL`);
  return added;
}

// ───────────────────────────── الإعدادات ─────────────────────────────
function readSettings(db) {
  const rs = (k) => ctx.readSetting(k, db);
  const tpl = String(rs('debtReminderTemplate') || '').trim();
  const cd = parseInt(rs('debtReminderCooldownDays'), 10);
  const att = rs('debtReminderAttachStatement');
  const dl = parseInt(rs('debtReminderDailyLimit'), 10);
  return {
    template: tpl || DEFAULT_TEMPLATE,
    cooldown_days: Number.isFinite(cd) && cd >= 0 ? cd : DEFAULT_COOLDOWN_DAYS,
    attach_statement: att == null || att === '' ? true : !(att === '0' || att === 'false'),
    daily_limit: Number.isFinite(dl) && dl >= 1 ? dl : DEFAULT_DAILY_LIMIT,
  };
}

function shopSettings(db) {
  const rs = (k) => ctx.readSetting(k, db);
  return {
    country: rs('country') || '', currency: rs('currency') || '',
    companyName: rs('companyName') || '', companyPhone: rs('companyPhone') || '',
    companyAddress: rs('companyAddress') || '', printerFooterMessage: rs('printerFooterMessage') || '',
    printerShowDetails: rs('printerShowDetails'), whatsappFooterText: rs('whatsappFooterText') || '',
  };
}

// ───────────────────────────── تنسيق ─────────────────────────────
function fmtMoney(n, settings) {
  const dp = moneyDp();
  const v = Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return `${v} ${ElosCountry.currencySymbol(settings || {})}`;
}

function normalizePhone(raw, settings) {
  const r = ElosCountry.normalizePhone(raw, ElosCountry.get(settings || {}));
  return { ok: !!(r && r.ok), e164: r && r.ok ? r.e164 : null };
}

/** {الاسم} {المبلغ} {المحل} + {{WA_CLOSING}} (نص ختام الرسالة من إعدادات واتساب) */
function renderText(template, vars, settings) {
  const s = settings || {};
  const closing = String(s.whatsappFooterText || '').trim() || DEFAULT_CLOSING;
  let t = String(template || DEFAULT_TEMPLATE);
  t = t.split('{الاسم}').join(vars.name || 'عميلنا العزيز')
       .split('{المبلغ}').join(vars.amount || '')
       .split('{المحل}').join(vars.shop || '')
       .split('{{WA_CLOSING}}').join(closing);
  return ElosCountry.relabelCurrency(t.trim(), s);
}

function esc(x) {
  return String(x == null ? '' : x).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const ROW_TYPE_AR = {
  opening: 'رصيد افتتاحي', sale: 'بيع جهاز', accessory_sale: 'بيع إكسسوار', repair_part_sale: 'بيع قطعة غيار',
  repair_service: 'صيانة', prepaid: 'مدفوع مقدم', deferred_transfer: 'تحويل آجل', return: 'مرتجع',
  payment: 'تحصيل', payout: 'دفع للعميل', adjustment: 'قيد يدوي', purchase: 'شراء منه',
};

/**
 * كشف الحساب A4 (data-elos-paper="a4" → الـworker بيطبعه صفحة A4 حقيقية).
 * نفس شكل buildCurrentClientStatementWhatsAppHTML (renderer/clients.html) — بس من
 * صفوف printableStatement (نفس صفوف الشاشة والطباعة) مش من DOM الشاشة.
 */
function statementHtml(client, printable, settings) {
  const s = settings || {};
  const m = (n) => fmtMoney(n, s);
  const sum = printable.summary || {};
  const bal = Number(sum.currentBalance) || 0;
  const status = bal > DEBT_EPS ? 'مستحق على العميل' : bal < -DEBT_EPS ? 'رصيد لصالح العميل' : 'الحساب متعادل';
  const shop = esc(s.companyName || 'ELOS');
  const day = (d) => esc(String(d || '').slice(0, 10));
  const rows = (printable.rows || []).map((r, i) => `<tr><td>${i + 1}</td><td>${day(r.date)}</td><td>${esc(ROW_TYPE_AR[r.type] || r.type || '')}</td>`
    + `<td style="text-align:right">${esc(r.description || '')}</td>`
    + `<td class="debit">${r.debit ? esc(m(r.debit)) : '-'}</td><td class="credit">${r.credit ? esc(m(r.credit)) : '-'}</td>`
    + `<td>${r.isPurchase ? '-' : esc(m(r.balance))}</td></tr>`).join('');
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const phone = esc(s.companyPhone || ''), addr = esc(s.companyAddress || '');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
@page{size:A4;margin:12mm}*{box-sizing:border-box}body{font-family:Cairo,"Segoe UI",Tahoma,Arial,sans-serif;color:#172033;margin:0;background:#fff;font-size:12px;padding:12mm}
.head{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #2563eb;padding-bottom:14px;margin-bottom:16px}.brand{font-size:22px;font-weight:900;color:#2563eb}.muted,.label{color:#64748b;font-size:9px}
.client{display:grid;grid-template-columns:2fr 1fr 2fr;gap:12px;background:#f8fafc;border:1px solid #dbe3ef;border-radius:10px;padding:13px;margin-bottom:13px}.value{display:block;font-weight:800;font-size:13px;margin-top:3px}
.summary{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:16px}.card{border:1px solid #dbe3ef;border-top:3px solid #2563eb;border-radius:9px;padding:10px}.pay{border-top-color:#10b981}.ret{border-top-color:#f59e0b}.bal{border-top-color:#8b5cf6;background:#f7f4ff}.card strong{display:block;font-size:14px;margin-top:4px}.status{font-size:9px;color:#64748b;margin-top:3px}
h2{font-size:14px;margin:0 0 8px}table{width:100%;border-collapse:collapse;table-layout:fixed}thead{display:table-header-group}th{background:#1e293b;color:#fff;padding:8px 5px;font-size:10px}td{padding:7px 5px;border:1px solid #e2e8f0;text-align:center;font-size:9.5px;overflow-wrap:anywhere}tbody tr:nth-child(even){background:#f8fafc}tr{break-inside:avoid}.debit{color:#dc2626;font-weight:700}.credit{color:#059669;font-weight:700}
.foot{text-align:center;color:#64748b;border-top:1px solid #e2e8f0;margin-top:18px;padding-top:10px;font-size:9px}
</style></head><body><div data-elos-paper="a4">
<div class="head"><div><div class="brand">${shop}</div><div class="muted">كشف حساب عميل</div>${phone ? `<div class="muted" dir="ltr">📞 ${phone}</div>` : ''}${addr ? `<div class="muted">📍 ${addr}</div>` : ''}</div><div><strong>الفترة</strong><div class="muted">من بداية الحساب إلى ${today}</div></div></div>
<div class="client"><div><span class="label">اسم العميل</span><span class="value">${esc(client.name || 'عميل')}</span></div><div><span class="label">الهاتف</span><span class="value" dir="ltr">${esc(client.phone || 'غير مسجل')}</span></div><div><span class="label">العنوان</span><span class="value">${esc(client.address || 'غير مسجل')}</span></div></div>
<div class="summary"><div class="card"><span class="label">إجمالي المبيعات</span><strong>${esc(m(sum.totalSales))}</strong></div><div class="card pay"><span class="label">إجمالي المدفوعات</span><strong>${esc(m(sum.totalPayments))}</strong></div>${Number(sum.totalReturns) > 0 ? `<div class="card ret"><span class="label">إجمالي المرتجعات</span><strong>${esc(m(sum.totalReturns))}</strong></div>` : ''}<div class="card bal"><span class="label">صافي الرصيد</span><strong>${esc(m(bal))}</strong><div class="status">${status}</div></div></div>
<h2>تفاصيل الحركات</h2><table><thead><tr><th style="width:5%">#</th><th style="width:12%">التاريخ</th><th style="width:12%">النوع</th><th>البيان</th><th style="width:13%">عليه</th><th style="width:13%">دفع</th><th style="width:13%">الرصيد</th></tr></thead><tbody>${rows || '<tr><td colspan="7">لا توجد حركات</td></tr>'}</tbody></table>
<div class="foot"><strong style="display:block;color:#172033;font-size:11px;margin-bottom:4px;">${esc(s.printerFooterMessage || 'شكراً لتعاملكم معنا')}</strong>كشف صادر من ${shop}${phone || addr ? ` — ${[phone, addr].filter(Boolean).join(' — ')}` : ''}<br>${esc(now.toLocaleString('ar-EG-u-nu-latn'))}</div>
</div></body></html>`;
}

// ───────────────────────────── الرصيد ─────────────────────────────
function balanceSql() { return require('../db').clientBalanceSQL('c'); }

function clientBalance(db, clientId) {
  const r = db.prepare(`SELECT ${balanceSql()} AS balance FROM clients c WHERE c.id = ?`).get(Number(clientId));
  return r ? Number(r.balance) || 0 : null;
}

/** الكشف لحظة الإرسال — نفس داتا راوت client-statement ونفس صفوف الشاشة */
function buildStatement(db, clientId, settings) {
  const data = clientStatementData(db, clientId, {});
  if (!data || data.error) throw new Error((data && data.error) || 'تعذر تجهيز كشف الحساب');
  const printable = StatementBuilder.printableStatement(data, data.client, {
    showItemDetails: String(settings.printerShowDetails) !== 'false',
    money: (n) => fmtMoney(n, settings),
  });
  return { data, printable, html: ElosCountry.relabelCurrency(statementHtml(data.client, printable, settings), settings) };
}

/**
 * 🔑 قلب المتطلب: بيتنادى من الـworker قبل **كل محاولة** إرسال لصف origin='debt_reminder'.
 *   → { cancel: 'سبب' }  الصف يتلغي (cancelled) — مش فشل إرسال
 *   → { text, html|null, amount, phone, name }  الرسالة المبنية دلوقتي
 */
function renderAtSend(db, row) {
  let spec = {};
  try { spec = JSON.parse(row.render_json || '{}') || {}; } catch (_) { spec = {}; }
  const cfg = readSettings(db);
  const s = shopSettings(db);
  const clientId = Number(row.client_id);
  if (!clientId) return { cancel: 'اتلغت: الرسالة مش مربوطة بعميل' };
  const c = db.prepare(`SELECT id, name, phone, is_active, branch_id FROM clients WHERE id = ?`).get(clientId);
  if (!c || Number(c.is_active) !== 1) return { cancel: 'اتلغت: العميل اتحذف' };
  if (Number(c.branch_id) !== Number(ctx.currentBranchId(db))) return { cancel: 'اتلغت: العميل مش من فرع الجهاز' };
  const bal = clientBalance(db, clientId);
  if (!(bal > DEBT_EPS)) return { cancel: `اتلغت: العميل سدد (الرصيد ${fmtMoney(bal, s)})`, paid: true, amount: roundMoney(bal || 0) };
  const ph = normalizePhone(c.phone, s);
  if (!ph.ok) return { cancel: 'اتلغت: رقم العميل مش صالح' };
  const amount = roundMoney(bal);
  const text = renderText(spec.template || cfg.template,
    { name: (c.name || '').trim(), amount: fmtMoney(amount, s), shop: s.companyName || '' }, s);
  const attach = spec.attach_statement === undefined ? cfg.attach_statement : !!spec.attach_statement;
  const html = attach ? buildStatement(db, clientId, s).html : null;
  return { text, html, amount, phone: ph.e164, name: c.name || null };
}

/** فحص سريع قبل ما المضخة تحط مستلم حملة في الطابور (من غير بناء الكشف) */
/**
 * opts.joinedAt = وقت إضافة المستلم للحملة (whatsapp_campaign_recipients.created_at).
 * 🔁 منع التكرار وقت المضخة: لو العميل/رقمه عليه تذكير مديونية تاني في الطابور، أو
 *    اتبعتله تذكير **بعد** ما دخل الحملة (مثلاً «إعادة» يدوية أو إرسال مباشر وهو مستني)،
 *    المستلم ده مايتبعتلوش تاني. المقارنة بوقت الإضافة بالذات عشان اللي اتضاف بـ
 *    force_cooldown بسبب تذكير **أقدم** من الإضافة يفضل يتبعت (قرار صاحب المحل وقتها).
 */
function precheck(db, clientId, opts) {
  const o = opts || {};
  const s = shopSettings(db);
  const c = db.prepare(`SELECT id, name, phone, is_active, branch_id FROM clients WHERE id = ?`).get(Number(clientId));
  if (!c || Number(c.is_active) !== 1) return { ok: false, reason: 'اتلغت: العميل اتحذف' };
  if (Number(c.branch_id) !== Number(ctx.currentBranchId(db))) return { ok: false, reason: 'اتلغت: العميل مش من فرع الجهاز' };
  const bal = clientBalance(db, c.id);
  if (!(bal > DEBT_EPS)) return { ok: false, reason: `اتلغت: العميل سدد قبل الإرسال (الرصيد ${fmtMoney(bal, s)})` };
  const ph = normalizePhone(c.phone, s);
  if (!ph.ok) return { ok: false, reason: 'اتلغت: رقم العميل مش صالح' };
  try {
    const busy = db.prepare(`SELECT 1 FROM whatsapp_send_queue
      WHERE origin = '${ORIGIN}' AND status IN ('pending','sending') AND (phone_e164 = ? OR client_id = ?) LIMIT 1`).get(ph.e164, c.id);
    if (busy) return { ok: false, reason: 'اتلغت: فيه تذكير تاني للرقم ده في الطابور' };
    if (o.joinedAt) {
      const recent = db.prepare(`SELECT sent_at FROM whatsapp_send_queue
        WHERE origin = '${ORIGIN}' AND status = 'sent' AND sent_at IS NOT NULL AND (phone_e164 = ? OR client_id = ?)
          AND datetime(sent_at) > datetime(?) ORDER BY sent_at DESC LIMIT 1`).get(ph.e164, c.id, o.joinedAt);
      if (recent) return { ok: false, reason: `اتلغت: اتبعتله تذكير قريب (${String(recent.sent_at).slice(0, 16)})` };
    }
  } catch (_) { /* قاعدة قبل Migration 198 */ }
  return { ok: true, phone: ph.e164, name: c.name || null, balance: bal };
}

// ───────────────────────────── آخر تذكير ─────────────────────────────
/**
 * Map(client_id → { last_sent_at, cooldown_until, in_cooldown, pending, last_status, last_error, last_at })
 *   • فترة المنع من آخر رسالة **اتبعتت فعلاً** (sent_at).
 *   • pending = فيه رسالة في الطابور (pending/sending) أو مستلم مستني في حملة مديونية
 *     نشطة/موقوفة — دي مابتتكررش أبداً حتى بالتأكيد.
 */
function reminderState(db, cooldownDays) {
  const d = Math.max(0, Number(cooldownDays) || 0);
  const map = new Map();
  const get = (id) => { let e = map.get(id); if (!e) { e = { last_sent_at: null, cooldown_until: null, in_cooldown: false, pending: false, last_status: null, last_error: null, last_at: null }; map.set(id, e); } return e; };
  try {
    db.prepare(`
      SELECT client_id, MAX(sent_at) AS last_sent,
             datetime(MAX(sent_at), '+' || @d || ' days') AS until,
             CASE WHEN datetime(MAX(sent_at), '+' || @d || ' days') > datetime('now','localtime') THEN 1 ELSE 0 END AS in_cd
      FROM whatsapp_send_queue WHERE origin = '${ORIGIN}' AND client_id IS NOT NULL AND status = 'sent' AND sent_at IS NOT NULL
      GROUP BY client_id`).all({ d }).forEach(r => {
      const e = get(r.client_id); e.last_sent_at = r.last_sent; e.cooldown_until = r.until; e.in_cooldown = !!r.in_cd && d > 0;
    });
    db.prepare(`SELECT DISTINCT client_id FROM whatsapp_send_queue
      WHERE origin = '${ORIGIN}' AND client_id IS NOT NULL AND status IN ('pending','sending')`).all()
      .forEach(r => { get(r.client_id).pending = true; });
    db.prepare(`SELECT DISTINCT r.client_id FROM whatsapp_campaign_recipients r
      JOIN whatsapp_campaigns c ON c.id = r.campaign_id
      WHERE c.kind = '${KIND}' AND c.status IN ('active','paused') AND r.status IN ('pending','queued') AND r.client_id IS NOT NULL`).all()
      .forEach(r => { get(r.client_id).pending = true; });
    // آخر حالة (عشان «اتلغت: سدد» تبان في الصفحة) — آخر صف طابور، أو مستلم اتلغى قبل الطابور
    db.prepare(`SELECT q.client_id, q.status, q.last_error, COALESCE(q.sent_at, q.created_at) AS at
      FROM whatsapp_send_queue q
      JOIN (SELECT client_id, MAX(id) mid FROM whatsapp_send_queue WHERE origin = '${ORIGIN}' AND client_id IS NOT NULL GROUP BY client_id) x ON x.mid = q.id`).all()
      .forEach(r => { const e = get(r.client_id); e.last_status = r.status; e.last_error = r.last_error; e.last_at = r.at; });
    db.prepare(`SELECT r.client_id, r.status, r.last_error, r.created_at AS at FROM whatsapp_campaign_recipients r
      JOIN (SELECT r2.client_id, MAX(r2.id) mid FROM whatsapp_campaign_recipients r2 JOIN whatsapp_campaigns c2 ON c2.id = r2.campaign_id
            WHERE c2.kind = '${KIND}' AND r2.client_id IS NOT NULL AND r2.queue_id IS NULL GROUP BY r2.client_id) x ON x.mid = r.id`).all()
      .forEach(r => { const e = get(r.client_id); if (!e.last_at || String(r.at) > String(e.last_at)) { e.last_status = r.status === 'pending' ? 'pending' : r.status; e.last_error = r.last_error; e.last_at = r.at; } });
  } catch (_) { /* قاعدة قبل Migration 198 */ }
  return map;
}

/**
 * نفس الحالة بس **بالرقم** (phone_e164) — عميلين بنفس الرقم = نفس الشخص. من كل صفوف
 * طابور المديونية ومستلمين حملات المديونية النشطة/الموقوفة، مش من صفوف البحث بس.
 *   Map(e164 → { pendingClients:Set, last_sent_at, cooldown_until, in_cooldown, last_sent_client })
 */
function phoneState(db, cooldownDays) {
  const d = Math.max(0, Number(cooldownDays) || 0);
  const map = new Map();
  const get = (p) => { let e = map.get(p); if (!e) { e = { pendingClients: new Set(), last_sent_at: null, cooldown_until: null, in_cooldown: false, last_sent_client: null }; map.set(p, e); } return e; };
  try {
    db.prepare(`SELECT phone_e164 AS p, client_id FROM whatsapp_send_queue
      WHERE origin = '${ORIGIN}' AND phone_e164 IS NOT NULL AND status IN ('pending','sending')`).all()
      .forEach(r => get(r.p).pendingClients.add(Number(r.client_id) || 0));
    db.prepare(`SELECT r.phone_e164 AS p, r.client_id FROM whatsapp_campaign_recipients r
      JOIN whatsapp_campaigns c ON c.id = r.campaign_id
      WHERE c.kind = '${KIND}' AND c.status IN ('active','paused') AND r.status IN ('pending','queued')`).all()
      .forEach(r => get(r.p).pendingClients.add(Number(r.client_id) || 0));
    db.prepare(`SELECT q.phone_e164 AS p, q.client_id, q.sent_at,
             datetime(q.sent_at, '+' || @d || ' days') AS until,
             CASE WHEN datetime(q.sent_at, '+' || @d || ' days') > datetime('now','localtime') THEN 1 ELSE 0 END AS in_cd
      FROM whatsapp_send_queue q
      JOIN (SELECT phone_e164, MAX(sent_at) ms FROM whatsapp_send_queue
            WHERE origin = '${ORIGIN}' AND status = 'sent' AND sent_at IS NOT NULL AND phone_e164 IS NOT NULL GROUP BY phone_e164) x
        ON x.phone_e164 = q.phone_e164 AND x.ms = q.sent_at
      WHERE q.origin = '${ORIGIN}' AND q.status = 'sent'`).all({ d }).forEach(r => {
      const e = get(r.p);
      e.last_sent_at = r.sent_at; e.cooldown_until = r.until; e.in_cooldown = !!r.in_cd && d > 0; e.last_sent_client = Number(r.client_id) || 0;
    });
  } catch (_) { /* قاعدة قبل Migration 198 */ }
  return map;
}

/** بيضيف بيانات الرقم والتذكير لصفوف المديونين (من db.js) */
function annotate(db, rows, opts) {
  const s = shopSettings(db);
  const cfg = readSettings(db);
  const state = reminderState(db, cfg.cooldown_days);
  const phones = phoneState(db, cfg.cooldown_days);
  const me = Number(ctx.currentBranchId(db));
  return rows.map(r => {
    const ph = normalizePhone(r.phone, s);
    const st = state.get(r.id) || {};
    const ps = ph.ok ? phones.get(ph.e164) : null;
    const id = Number(r.id);
    // تذكير معلّق لعميل **تاني** على نفس الرقم
    const pendingOther = ps ? [...ps.pendingClients].find(x => x !== id) : undefined;
    // فترة المنع بالرقم: آخر تذكير اتبعت للرقم ده (لأي عميل)
    const phoneCd = !!(ps && ps.in_cooldown && ps.last_sent_client !== id);
    const ownCd = !!st.in_cooldown;
    const until = [ownCd ? st.cooldown_until : null, phoneCd ? ps.cooldown_until : null].filter(Boolean).sort().pop() || null;
    return Object.assign({}, r, {
      phone_ok: ph.ok, phone_e164: ph.e164,
      own_branch: Number(r.branch_id) === me,
      last_reminder_at: st.last_at || null, last_reminder_status: st.last_status || null, last_reminder_error: st.last_error || null,
      last_sent_at: (phoneCd && (!st.last_sent_at || String(ps.last_sent_at) > String(st.last_sent_at))) ? ps.last_sent_at : (st.last_sent_at || null),
      in_cooldown: ownCd || phoneCd, cooldown_until: until, cooldown_by_phone: phoneCd && !ownCd,
      pending_reminder: !!st.pending,
      phone_pending_other: pendingOther !== undefined, phone_pending_client_id: pendingOther !== undefined ? (pendingOther || null) : null,
    });
  });
}

/**
 * تخطيط الإرسال — السيرفر بيقرر لوحده مين مؤهل (مابيثقش في الواجهة).
 * rows = مديونين فرع الجهاز من db.js (debtorRows بـownOnly) بعد annotate.
 */
function plan(rows, { clientIds, all, excludeIds, force }) {
  const want = all ? null : new Set((clientIds || []).map(Number));
  const excl = new Set((excludeIds || []).map(Number));
  const eligible = [];
  const skipped = { bad_phone: [], cooldown: [], pending: [], not_debtor: [], other_branch: [], duplicate_phone: [] };
  // الرقم المكرر جوه نفس الدفعة (عميلين بنفس الرقم في الاختيار)؛ المعلّق وفترة المنع
  // بالرقم بييجوا من annotate (phoneState) على كل الطابور، مش على صفوف البحث بس.
  const seenPhone = new Map();
  const byId = new Map(rows.map(r => [Number(r.id), r]));
  if (want) for (const id of want) if (!byId.has(id)) skipped.not_debtor.push({ id });
  for (const r of rows) {
    const id = Number(r.id);
    if (want && !want.has(id)) continue;
    if (excl.has(id)) continue;
    const brief = { id, name: r.name };
    if (!r.own_branch) { skipped.other_branch.push(brief); continue; }
    if (!r.phone_ok) { skipped.bad_phone.push(brief); continue; }
    if (r.pending_reminder) { skipped.pending.push(brief); continue; }
    if (r.phone_pending_other) { skipped.duplicate_phone.push(Object.assign(brief, { same_as: r.phone_pending_client_id, reason: 'pending' })); continue; }
    if (r.in_cooldown && !force) { skipped.cooldown.push(Object.assign(brief, { last_sent_at: r.last_sent_at, cooldown_until: r.cooldown_until, by_phone: !!r.cooldown_by_phone })); continue; }
    if (seenPhone.has(r.phone_e164)) { skipped.duplicate_phone.push(Object.assign(brief, { same_as: seenPhone.get(r.phone_e164) })); continue; }
    seenPhone.set(r.phone_e164, id);
    eligible.push(r);
  }
  return { eligible, skipped };
}

// ───────────────────────────── الحد اليومي ─────────────────────────────
// على **كل** تذكيرات المديونية (كل الحملات + المباشر) — مش لكل حملة: حملة 20 خلصت
// وبعدها حملة جديدة في نفس اليوم كانت بتبعت 20 تانيين.
function dailyLimit(db) { return Math.max(1, readSettings(db).daily_limit); }
function sentToday(db) {
  try {
    return db.prepare(`SELECT COUNT(*) n FROM whatsapp_send_queue
      WHERE origin = '${ORIGIN}' AND status = 'sent' AND date(sent_at) = date('now','localtime')`).get().n;
  } catch (_) { return 0; }
}
/** آخر مرة مضخة المديونية حطت رسالة (من أي حملة مديونية) — للمباعدة */
function lastCampaignEnqueueAt(db) {
  try { return db.prepare(`SELECT MAX(last_enqueued_at) t FROM whatsapp_campaigns WHERE kind = '${KIND}'`).get().t || null; }
  catch (_) { return null; }
}

module.exports = {
  dailyLimit, sentToday, lastCampaignEnqueueAt, phoneState,
  DEBT_EPS, ORIGIN, KIND, MAX_BULK, DEFAULT_TEMPLATE, DEFAULT_CLOSING, DEFAULT_COOLDOWN_DAYS, DEFAULT_DAILY_LIMIT,
  ensureDebtReminderColumns, readSettings, shopSettings, fmtMoney, normalizePhone, renderText, statementHtml,
  clientBalance, buildStatement, renderAtSend, precheck, reminderState, annotate, plan,
};

