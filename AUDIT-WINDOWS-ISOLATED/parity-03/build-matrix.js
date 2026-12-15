'use strict';
/**
 * ELOS-PARITY-03 — بناء MASTER-FUNCTION-MATRIX.
 *
 * يقرأ original-functions.json (514 دالة أصلية) وnew-functions.json (106 مسارًا
 * جديدًا) ويصل بينهما بمطابقة المسار + الفعل، لا بالاسم.
 *
 * قاعدة صريحة من الموجز: «لا تعتبر Route موجودًا دليلًا على اكتمال الوظيفة،
 * ولا تطابق Schema دليلًا على تطابق العمليات.» فالحالة لا تُشتق من وجود
 * المسار وحده، بل من مقارنة مجموعات الجداول المكتوبة فعلًا في كل طرف.
 *
 * `EXACT_CODE_MATCH` لا تُمنح آليًا هنا. الآلة تمنح `ROUTE_PRESENT_UNVERIFIED`
 * حين يتطابق المسار والفعل والجداول، ثم تُرقّى يدويًا بعد مقارنة منطق
 * العمل سطرًا بسطر (انظر BUSINESS-LOGIC-COMPARISON.md). هذا يمنع أن يصبح
 * «الاسم نفسه» دليلًا.
 */

const fs = require('fs');
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';

const orig = require(`${OUT}/original-functions.json`);
const neu = require(`${OUT}/new-functions.json`);

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ── فهارس الجديد ───────────────────────────────────────────────────────
const newByRoute = new Map(); // route -> [rows]
for (const r of neu.rows) {
  if (!newByRoute.has(r.route)) newByRoute.set(r.route, []);
  newByRoute.get(r.route).push(r);
}
const newDynamic = neu.rows.filter((r) => r.kind === 'dynamic').map((r) => ({
  row: r, re: new RegExp(`^(?:${r.route})$`),
}));

/** مسبار من نمط الأصل: `\d+` → 0، `[^/]+` → x، `\w+` → w */
function probeOf(regexSource) {
  return String(regexSource)
    .replace(/^\^/, '').replace(/\$$/, '')
    .replace(/\\d\+/g, '0').replace(/\\d\{[^}]*\}/g, '0')
    .replace(/\[\^\/\]\+/g, 'x').replace(/\\w\+/g, 'w')
    .replace(/\\\//g, '/').replace(/\\\./g, '.')
    .replace(/\(\?:/g, '').replace(/\)/g, '');
}

/** كل مسارات الجديد التي قد تخدم مسارًا أصليًا. */
function candidatesFor(o) {
  const out = [];
  if (o.kind === 'exact') {
    for (const r of newByRoute.get(o.route) || []) out.push({ row: r, match: 'exact' });
    return out;
  }
  if (o.kind === 'prefix') {
    const pre = o.route.replace(/\/$/, '');
    const suf = (o.suffixes && o.suffixes[0]) || null;
    for (const r of neu.rows) {
      if (r.kind !== 'static') continue;
      if (!(r.route === pre || r.route.startsWith(`${pre}/`))) continue;
      // حارس بادئة بلاحقة (`repairs/` + `/adjustments`) يخصّ عملية فرعية
      // واحدة؛ لا يجوز أن يُطابق مسارًا عامًّا لا يحمل اللاحقة.
      if (suf && !r.route.endsWith(suf)) continue;
      out.push({ row: r, match: 'prefix-static' });
    }
    for (const d of newDynamic) {
      if (suf && !d.row.route.replace(/\\/g, '/').endsWith(suf)) continue;
      if (d.re.test(pre) || d.re.test(`${pre}/0`)) out.push({ row: d.row, match: 'prefix-dynamic' });
    }
    return out;
  }
  // regex
  const probe = probeOf(o.route);
  for (const r of newByRoute.get(probe) || []) out.push({ row: r, match: 'regex-probe' });
  for (const d of newDynamic) {
    if (d.re.test(probe)) out.push({ row: d.row, match: 'regex-dynamic' });
  }
  return out;
}

/** اسم مقروء للمسار: `\d+` → `:id`، وشرطة النهاية تُبقى كما هي */
function routeLabel(r) {
  return String(r).replace(/\\d\+/g, ':id').replace(/\\\//g, '/').replace(/^\^|\$$/g, '');
}

// ── تصنيف ──────────────────────────────────────────────────────────────
/**
 * ترقيات ونزول بعد المقارنة السطرية في BUSINESS-LOGIC-COMPARISON.md §2.
 * الآلة تعطي `PRESENT_UNVERIFIED`؛ القارئ البشري يحسم. كل مدخل هنا له
 * مبرّر مكتوب في ذلك الملف — ولا مدخل بلا مبرّر.
 */
const OVERRIDES = {
  'GET settings': { status: 'RESULT_CONTRACT_DIFFERENT', note: 'لا تنقيح للمفاتيح الحساسة (mobile_link_*_token/password) — الأصل يحجبها لغير المدير' },
  'GET suppliers': { status: 'EXACT_CODE_MATCH', note: 'مطابقة سطرية كاملة: نفس الشروط والفلاتر والترقيم ومفاتيح stats' },
  'GET clients': { status: 'RESULT_CONTRACT_DIFFERENT', note: 'stats=true وfilter وpage تُهمَل؛ الرصيد يُحسب باستعلام لكل عميل (N+1)' },
  'GET profit-statement': { status: 'RESULT_CONTRACT_DIFFERENT', note: 'لا تقريب نقدي على أي رقم؛ مفتاح gross_margin زائد' },
  'POST sell': { status: 'PARTIAL_IMPLEMENTATION', note: 'كاش فقط؛ لا VAT ولا extra_fees ولا حد ائتمان ولا سياسة خسارة؛ لا كتابة clients (visit_count)' },
  'POST accessory-sale': { status: 'PARTIAL_IMPLEMENTATION', note: 'كاش فقط؛ remaining يُرسَل 0 بالبناء؛ لا خصم ولا ضريبة' },
  'POST return-sale': { status: 'PARTIAL_IMPLEMENTATION', note: 'لا safe_transactions؛ لا منع تكرار بمفتاح طلب؛ withdrew_from_safe ثابت 0' },
  'POST clients-add': { status: 'BUSINESS_LOGIC_DIFFERENT', note: 'opening_balance وcredit_limit يُسقطان؛ branch_id مثبَّت 1؛ كود الخطأ وموضع existing_client تغيّرا' },
  'GET safe-balance': { status: 'READ_ONLY', note: 'لا تهيئة تلقائية للمحافظ الافتراضية الناقصة (الأصل يُصلح نفسه)' },
};

const STATUS = {
  EXACT_CODE_MATCH: 'EXACT_CODE_MATCH',
  FUNCTION_MISSING: 'FUNCTION_MISSING',
  ROUTE_MISSING: 'ROUTE_MISSING',
  WRONG_METHOD: 'WRONG_METHOD',
  READ_ONLY: 'READ_ONLY',
  PARTIAL: 'PARTIAL_IMPLEMENTATION',
  LOGIC_DIFF: 'BUSINESS_LOGIC_DIFFERENT',
  DB_DIFF: 'DATABASE_MAPPING_DIFFERENT',
  RESULT_DIFF: 'RESULT_CONTRACT_DIFFERENT',
  ERR_DIFF: 'ERROR_HANDLING_DIFFERENT',
  DEP_MISSING: 'DEPENDENCY_MISSING',
  UNVERIFIED: 'PRESENT_UNVERIFIED',
};

function classify(o) {
  const cands = candidatesFor(o);
  if (!cands.length) {
    return {
      status: STATUS.ROUTE_MISSING,
      newRow: null, match: null,
      missingWork: `لا مسار مقابل. المطلوب: مسار ${o.method} يكتب ${o.writes.length ? o.writes.join(', ') : '(قراءة فقط)'}`,
      why: `لا مطابقة ${o.kind === 'regex' ? `للنمط ${o.route}` : `لمسار «${o.route}»`} بين ${neu.rows.length} مسارًا مسجَّلًا`,
    };
  }
  const sameMethod = cands.filter((c) => c.row.method === o.method);
  if (!sameMethod.length) {
    const alt = cands.map((c) => `${c.row.method} ${c.row.route}`).join(' · ');
    return {
      status: STATUS.WRONG_METHOD,
      newRow: cands[0].row, match: cands[0].match,
      missingWork: `المسار موجود بفعل ${cands.map((c) => c.row.method).join('/')} لا ${o.method}`,
      why: `المرشّحون: ${alt}`,
    };
  }
  // نُفضّل مرشحًا غير محجوب
  let open = sameMethod.filter((c) => !c.row.blocked);
  if (!open.length) {
    const b = sameMethod[0].row;
    return {
      status: STATUS.FUNCTION_MISSING,
      newRow: b, match: sameMethod[0].match,
      missingWork: `المسار مسجَّل لكنه محجوب صراحةً (${b.note || 'blocked'})`,
      why: `handler محجوب في elos-db.js:${b.line}`,
    };
  }
  // عند تعدّد المرشّحين (مسار بادئة يقابله أكثر من مسار) نختار صاحب أكبر
  // تقاطع في الجداول المكتوبة، ثم الأقرب في القراءة — لا الأول أبجديًا.
  if (open.length > 1) {
    const ow = new Set(o.writes); const or = new Set(o.tables);
    const score = (c) => {
      const w = c.row.writeTables.filter((t) => ow.has(t)).length;
      const r = c.row.readTables.filter((t) => or.has(t)).length;
      return w * 10 + r;
    };
    open = [...open].sort((a, b) => score(b) - score(a));
  }
  const pick = open[0].row;
  const origW = new Set(o.writes);
  const newW = new Set(pick.writeTables);
  const inter = [...origW].filter((t) => newW.has(t));
  const missingW = [...origW].filter((t) => !newW.has(t));
  const extraW = [...newW].filter((t) => !origW.has(t));

  // فرق القراءة — لا يغيّر الحالة، لكنه يُذكر: عمود يُقرأ من جدول آخر
  // قد يعني استعلامًا مختلفًا، أو مجرّد join إضافي.
  const origR = new Set(o.tables);
  const newR = new Set(pick.readTables.concat(pick.writeTables));
  const readMissing = [...origR].filter((t) => !newR.has(t));
  const readDelta = readMissing.length ? ` | قراءة ناقصة: ${readMissing.join(', ')}` : '';

  if (origW.size && !newW.size) {
    return {
      status: STATUS.READ_ONLY,
      newRow: pick, match: open[0].match,
      missingWork: `يقرأ فقط. يجب أن يكتب: ${missingW.join(', ')}`,
      why: `الأصل يكتب ${origW.size} جدولًا، الجديد لا يكتب شيئًا${readDelta}`,
    };
  }
  if (origW.size && missingW.length && inter.length) {
    return {
      status: STATUS.PARTIAL,
      newRow: pick, match: open[0].match,
      missingWork: `ينقص الكتابة في: ${missingW.join(', ')}${extraW.length ? ` | زائد: ${extraW.join(', ')}` : ''}`,
      why: `مشترك ${inter.length}/${origW.size}${readDelta}`,
    };
  }
  if (origW.size && !inter.length) {
    return {
      status: STATUS.DB_DIFF,
      newRow: pick, match: open[0].match,
      missingWork: `يكتب جداول مختلفة: ${extraW.join(', ') || '—'} بدل ${missingW.join(', ')}`,
      why: `لا جدول مشترك بين الطرفين${readDelta}`,
    };
  }
  if (missingW.length) {
    return {
      status: STATUS.PARTIAL,
      newRow: pick, match: open[0].match,
      missingWork: `ينقص: ${missingW.join(', ')}`,
      why: `مشترك ${inter.length}/${origW.size}${readDelta}`,
    };
  }
  // مسار + فعل + جداول متطابقة → يحتاج مقارنة منطق
  return {
    status: STATUS.UNVERIFIED,
    newRow: pick, match: open[0].match,
    missingWork: origW.size ? 'تحقّق من منطق العمل والتحقق وشكل الردّ' : 'تحقّق من الاستعلام والمجاميع',
    why: `المسار والفعل والجداول متطابقة (${[...newW].join(', ') || 'قراءة فقط'}) — المنطق لم يُقارن آليًا${readDelta}`,
  };
}

// ── بناء الصفوف ────────────────────────────────────────────────────────
const rows = orig.rows.map((o, i) => {
  const c = classify(o);
  const key = `${o.method} ${o.route}`;
  const ov = OVERRIDES[key];
  const finalStatus = ov ? ov.status : c.status;
  return {
    id: `F-${String(i + 1).padStart(3, '0')}`,
    domain: o.domain,
    origFn: `${o.method} ${o.route}${o.suffixes && o.suffixes.length ? `…${o.suffixes.join('|')}` : ''}`,
    origFile: 'db.js',
    origLine: o.line,
    origRoute: `${o.route}${o.suffixes && o.suffixes.length ? `…${o.suffixes.join('|')}` : ''}`,
    origMethod: o.method,
    origTables: o.tables.join(' '),
    origWrites: o.writes.join(' '),
    origInTx: o.inTx ? 'yes' : 'no',
    origLines: o.lines,
    newFn: c.newRow ? `${c.newRow.method} ${c.newRow.route}` : '',
    newFile: c.newRow ? 'src/main/elos-db.js' : '',
    newLine: c.newRow ? c.newRow.line : '',
    newRoute: c.newRow ? c.newRow.route : '',
    newMethod: c.newRow ? c.newRow.method : '',
    newTables: c.newRow ? c.newRow.readTables.concat(c.newRow.writeTables).join(' ') : '',
    newWrites: c.newRow ? c.newRow.writeTables.join(' ') : '',
    status: finalStatus,
    evidence: ov ? `مقارنة سطرية — ${ov.note}` : c.why,
    missingWork: ov ? ov.note : c.missingWork,
    dependencies: o.internal.join(' ') + (c.newRow && c.newRow.backend.length ? ` | new: ${c.newRow.backend.join(' ')}` : ''),
  };
});

const COLS = ['Function ID', 'Business Domain', 'Original Function', 'Original File/Line',
  'Original Route', 'Original Method', 'Original Tables', 'New Function', 'New File/Line',
  'New Route', 'New Method', 'New Tables', 'Status', 'Evidence', 'Missing Work', 'Dependencies'];

const cell = (v) => {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const lines = ['\uFEFF' + COLS.join(',')];
for (const r of rows) {
  lines.push([
    r.id, r.domain, r.origFn, `db.js:${r.origLine}`, r.origRoute, r.origMethod,
    r.origTables, r.newFn, r.newFile ? `${r.newFile}:${r.newLine}` : '',
    r.newRoute ? routeLabel(r.newRoute) : '', r.newMethod, r.newTables, r.status, r.evidence, r.missingWork, r.dependencies,
  ].map(cell).join(','));
}
fs.writeFileSync(`${OUT}/MASTER-FUNCTION-MATRIX.csv`, lines.join('\n'), 'utf8');

// ── إحصاء ──────────────────────────────────────────────────────────────
const byStatus = {};
for (const r of rows) byStatus[r.status] = (byStatus[r.status] || 0) + 1;
const byDomain = {};
for (const r of rows) {
  byDomain[r.domain] = byDomain[r.domain] || { total: 0, byStatus: {} };
  byDomain[r.domain].total += 1;
  byDomain[r.domain].byStatus[r.status] = (byDomain[r.domain].byStatus[r.status] || 0) + 1;
}

fs.writeFileSync(`${OUT}/matrix-stats.json`, JSON.stringify({
  generatedAt: new Date().toISOString(),
  total: rows.length,
  byStatus, byDomain,
  newRoutes: neu.rows.length,
  newWriteTables: neu.totals.writeTables,
  origWriteTables: [...new Set(orig.rows.flatMap((o) => o.writes))].sort(),
}, null, 2));

console.log('صفوف المصفوفة:', rows.length);
console.log('التوزيع:', JSON.stringify(byStatus, null, 1));
console.log('\nبالنطاق:');
for (const [d, v] of Object.entries(byDomain).sort((a, b) => b[1].total - a[1].total)) {
  console.log(` ${d.padEnd(14)} ${String(v.total).padStart(3)}  ${Object.entries(v.byStatus).map(([k, n]) => `${k}:${n}`).join(' ')}`);
}
