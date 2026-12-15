'use strict';

/**
 * دفتر الدرج — قراءة فقط، بلا جدول ولا عمود جديد.
 *
 * ما تعرضه شاشة «الدفتر» هو ما في `cash_ledger` حرفًا: كل صف نقدي لليوم،
 * بمحفظته ومرجعه ونوعه. لا تجميع مخترع ولا رصيد محسوب في الواجهة.
 *
 * «اليوم» هنا هو يوم القاعدة المحلي، لا يوم الجهاز: الصفوف تُكتب بـ
 * `datetime('now','localtime')`، فالتصفية بـ `date(created_at)` على نفس
 * الساعة. لو حُسب اليوم في جافاسكربت لاختلف عند منتصف الليل وفي المناطق
 * التي تعبر التوقيت الصيفي.
 */

const { ValidationError } = require('./errors');
const { moneyDp, roundMoney } = require('./money');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @param {{prepare: Function}} conn اتصال مفتوح
 * @param {{date?: string|null}} [opts] تاريخ بصيغة YYYY-MM-DD؛ غائب ⇒ اليوم
 */
function dayLedger(conn, { date = null } = {}) {
  const dp = moneyDp(conn);

  const raw = date === null || date === undefined ? '' : String(date).trim();
  if (raw && !DAY.test(raw)) {
    throw new ValidationError('ledger', 'date', '«date» يجب أن تكون بصيغة YYYY-MM-DD');
  }

  // اليوم الفعلي كما تراه القاعدة — لا كما يراه الجهاز.
  const today = conn.prepare("SELECT date('now','localtime') d").get().d;

  // الافتراضي: اليوم. وإن كان اليوم فارغًا (محل مغلق، أو أول الصباح قبل أول
  // بيع) نعرض آخر يوم فيه حركة — دفتر فارغ تمامًا يبدو كعطل، لا كيوم بلا بيع.
  // والتاريخ يُعاد دائمًا مع الصفوف حتى يُعرض، لا يُترك ضمنيًا.
  let shown = raw || today;
  let fallback = false;

  if (!raw) {
    const hasToday = conn.prepare('SELECT 1 x FROM cash_ledger WHERE date(created_at) = ? LIMIT 1').get(today);
    if (!hasToday) {
      const last = conn.prepare(
        'SELECT date(created_at) d FROM cash_ledger ORDER BY date(created_at) DESC LIMIT 1'
      ).get();
      if (last && last.d) {
        shown = last.d;
        fallback = true;
      }
    }
  }

  const rows = conn.prepare(
    `SELECT c.id, c.kind, c.amount, c.ref, c.note,
            c.wallet_type, c.wallet_id, c.branch_id, c.created_at,
            w.name AS wallet_name
       FROM cash_ledger c
       LEFT JOIN payment_wallets w ON w.id = c.wallet_id
      WHERE date(c.created_at) = ?
      ORDER BY c.id`
  ).all(shown);

  let totalIn = 0;
  let totalOut = 0;
  for (const r of rows) {
    if (r.kind === 'in') totalIn += Number(r.amount);
    else totalOut += Number(r.amount);
  }

  return {
    date: shown,
    today,
    fallback,
    rows: rows.map((r) => ({
      id: Number(r.id),
      kind: r.kind,
      amount: Number(r.amount),
      ref: r.ref,
      note: r.note,
      walletId: r.wallet_id === null ? null : Number(r.wallet_id),
      walletName: r.wallet_name || null,
      walletType: r.wallet_type,
      branchId: Number(r.branch_id),
      at: r.created_at,
    })),
    totals: {
      count: rows.length,
      in: roundMoney(totalIn, dp),
      out: roundMoney(totalOut, dp),
      net: roundMoney(totalIn - totalOut, dp),
    },
    dp,
  };
}

module.exports = { dayLedger };
