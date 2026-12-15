'use strict';
/**
 * ELOS-PARITY-03 — خريطة وظائف الأصل.
 *
 * قراءة فقط. يبني على `original-routes.json` من الجولة السابقة ويضيف:
 *   · المجال التجاري لكل وظيفة (٢٦ مجالًا).
 *   · قواعد التحقق المستخدمة داخل المعالج.
 *   · هل العملية داخل معاملة صريحة.
 *   · الدوال الداخلية التي يناديها المعالج.
 */

const fs = require('fs');
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';

const dbSrc = fs.readFileSync('D:/elos-full/db.js', 'utf8');
const dbLines = dbSrc.split(/\r?\n/);
const prev = JSON.parse(fs.readFileSync('D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01/original-routes.json', 'utf8'));

// ── المجالات: قواعد صريحة بالبادئة/الكلمة، لا تخمين ────────────────
const DOMAINS = [
  ['SALES', /^(sell$|sell\/|pos-|sales|invoice|invoice-|cancel-sale|delete-sale|held-|quick-add|return-sale|return-invoice|return-lookup|edit-invoice-item|trade-in|buy-device)/],
  ['PURCHASES', /^(purchase|pos-purchase|bulk-purchase|supplier-return|accessory-purchase|repair-parts-purchase|item-purchases|item-ledger)/],
  ['INSTALLMENTS', /^installment/],
  ['CLIENTS', /^(clients|client-|loyalty|account-adjustment|debt|loans)/],
  ['SUPPLIERS', /^(suppliers|supplier-)/],
  ['EMPLOYEES', /^(employee|attendance|payroll|salary|advance|commission|technician-|lateness|my-sales-target)/],
  ['PARTNERS', /^(partners|partner-)/],
  ['SAFE', /^(safe-|cash-|check-cash|money-transfer|transfer|drawer|wallet|bank-account|payment-wallet|expense|shift-clos|shift-close|check-wallet)/],
  ['ACCOUNTS', /^(general-account|accounts|profit|vat|zakat|capital|balance|summary)/],
  ['WAREHOUSES', /^(warehouse|stocktake)/],
  ['ACCESSORIES', /^accessor/],
  ['DEVICES', /^(devices|device|inventory|archive|blacklist|barcode|check-imei|assets|qr|meta)/],
  ['INVENTORY', /^(repair-parts|damaged|shortage|product-search|item-location|fix-old-returns|old-returns|integrity-check)/],
  ['REPAIRS', /^(repairs|repair-)/],
  ['USERS', /^(users|user-|sessions|session|auth|current-user|permissions|verify-admin|api\/lock)/],
  ['BRANCHES', /^(branches|branch-|branch-scope)/],
  ['SETTINGS', /^(settings|setup|first-setup|clear-all-data|health|system-info|shop-email)/],
  ['REPORTS', /^(dashboard|reports|stats|export-csv|sales-general|purchase-invoices|purchases-feed)/],
  ['AUDIT', /^(audit-log)/],
  ['NOTIFICATIONS', /^(reminders|notification|wa-|whatsapp|marketing)/],
  ['BACKUP', /^(create-backup|backup|restore)/],
  ['LICENCE', /^(license)/],
  ['SYNC', /^(api\/sync|sync|cloud-|api\/network|network)/],
];

function domainOf(route) {
  // مسار بنمط (`^devices/\d+$`) يُحوَّل إلى شكل مقروء قبل التصنيف.
  const r = String(route).toLowerCase()
    .replace(/^\^/, '').replace(/\$$/, '')
    .replace(/\\d\+/g, '0').replace(/\\/g, '/');
  for (const [name, re] of DOMAINS) if (re.test(r)) return name;
  return 'OTHER';
}

// ── قواعد التحقق المستخدمة في الأصل ────────────────────────────────
const VALIDATORS = [
  'posInt', 'posNum', 'sanitizeEnum', 'sanitizeName', 'sanitizePhone', 'num(', 'int(',
  'requirePermission', 'branchScope', 'viewScope', 'getSessionFromRequest',
  'assertBranchAccess', 'requireAdmin', 'validateImei', 'readSetting',
];

// ── الدوال الداخلية المعروفة (خدمات مركّبة) ─────────────────────────
const INTERNAL = [
  'computeProfitStatement', 'stats.finalize', 'stats.statsSelect', 'recalcClientBalance',
  'applySale', 'reverseSale', 'recordSafeTransaction', 'updateWalletBalance',
  'logAudit', 'nextInvoiceNumber', 'withTransaction', 'db.transaction',
];

function analyseHandler(h) {
  const from = Math.max(0, h.line - 1);
  const to = Math.min(dbLines.length, from + Math.max(h.lines || 20, 20));
  const body = dbLines.slice(from, to).join('\n');
  const validators = VALIDATORS.filter((v) => body.includes(v));
  const internal = INTERNAL.filter((v) => body.includes(v));
  const inTx = /\.transaction\(|BEGIN IMMEDIATE/.test(body);
  const hasRollback = /ROLLBACK/.test(body);

  // حارس البادئة لا يميّز العمليات الفرعية بنفسه:
  //   `route.startsWith('repairs/') && route.endsWith('/adjustments')`
  // بلا التقاط `endsWith` تصير ست عمليات مختلفة صفًّا واحدًا مكرَّرًا
  // باسم `repairs/`، فتُطابَق كلها بمسار `repairs/:id` زورًا.
  const guard = dbLines[from] || '';
  const suffixes = [...guard.matchAll(/endsWith\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  const sub = [...guard.matchAll(/route\.split\(\s*['"]\/['"]\s*\)\[(\d+)\]/g)].map((m) => m[1]);

  return { validators, internal, inTx, hasRollback, guard: guard.trim(), suffixes, sub };
}

const rows = [];
for (const r of prev.routes) {
  for (const h of (r.handlers || [])) {
    for (const method of h.methods) {
      const a = analyseHandler(h);
      rows.push({
        domain: domainOf(r.route),
        route: r.route,
        kind: r.kind,
        method,
        line: h.line,
        lines: h.lines,
        tables: h.tables || [],
        writes: h.writes || [],
        validators: a.validators,
        internal: a.internal,
        inTx: a.inTx,
        hasRollback: a.hasRollback,
        guard: a.guard,
        suffixes: a.suffixes,
        sub: a.sub,
      });
    }
  }
}

rows.sort((x, y) => x.domain.localeCompare(y.domain) || x.line - y.line);

const byDomain = {};
for (const r of rows) {
  byDomain[r.domain] = byDomain[r.domain] || { functions: 0, writing: 0, inTx: 0, tables: new Set() };
  byDomain[r.domain].functions += 1;
  if (r.writes.length) byDomain[r.domain].writing += 1;
  if (r.inTx) byDomain[r.domain].inTx += 1;
  r.tables.forEach((t) => byDomain[r.domain].tables.add(t));
}

const out = {
  generatedAt: new Date().toISOString(),
  total: rows.length,
  domains: Object.entries(byDomain).map(([k, v]) => ({
    domain: k, functions: v.functions, writing: v.writing, inTx: v.inTx, tables: [...v.tables].sort(),
  })).sort((a, b) => b.functions - a.functions),
  rows,
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(`${OUT}/original-functions.json`, JSON.stringify(out, null, 2));

console.log('وظائف أصلية (مسار×فعل):', rows.length);
console.log('داخل معاملة صريحة:', rows.filter((r) => r.inTx).length, '| تكتب:', rows.filter((r) => r.writes.length).length);
console.log('');
console.log('مجال | وظائف | كاتبة | معاملة | جداول');
for (const d of out.domains) {
  console.log(`  ${d.domain.padEnd(14)} ${String(d.functions).padStart(3)} | ${String(d.writing).padStart(3)} | ${String(d.inTx).padStart(3)} | ${d.tables.length}`);
}
