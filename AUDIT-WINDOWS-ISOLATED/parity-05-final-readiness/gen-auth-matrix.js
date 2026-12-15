'use strict';
/**
 * gen-auth-matrix.js — §3B
 * يبني AUTH-DEPENDENCY-MATRIX.csv لكل مسار مطلوب، ويفصل بين خمسة أنواع اعتماد
 * لا يجوز دمجها: جلسة، فرع، صلاحية، جدول مستخدمين، وحدة أخرى.
 *
 * قراءة فقط.
 */
const fs = require('fs');
const path = require('path');

const OUT = __dirname;
const RECON = path.join(__dirname, '..', 'parity-03-reconciliation');
const GEN = require('D:/temo/elos-app/src/main/authz.gen.json');
const ORIG = require('../parity-01/original-routes.json');

function parse(x) {
  const c = []; let cur = '', q = false;
  for (const ch of x) { if (ch === '"') { q = !q; continue; } if (ch === ',' && !q) { c.push(cur); cur = ''; continue; } cur += ch; }
  c.push(cur); return c;
}
const txt = fs.readFileSync(path.join(RECON, 'ROUTE-AND-MODULE-MAPPING.csv'), 'utf8').split(/\r?\n/).filter(Boolean);
const hdr = parse(txt[0]); const I = {}; hdr.forEach((k, i) => (I[k] = i));
const rows = txt.slice(1).map(parse).map((c) => ({
  name: c[I['Original Operation']],
  route: c[I['New Route']],
  module: c[I['Business Module']],
  methods: (c[I['Methods']] || 'GET').split('/').filter(Boolean),
  tables: (c[I['Required Tables']] || '').split(/\s+/).filter(Boolean),
}));

/* جداول الفرع — من مخطط الجديد */
const BRANCH_TABLES = new Set(`devices sales purchases cash_ledger clients suppliers safe_transactions safe_month_closings shift_closings employees employee_salaries employee_attendance attendance_sessions accessories accessory_movements warehouse_items warehouse_movements warehouse_transfers warehouse_transfer_receipts branch_item_requests branch_item_request_replies purchase_invoices purchase_returns repair_status_history client_payment_allocations inventory_cost_changes repair_events employee_advances employee_vacations repair_parts repair_ticket_parts repair_parts_movements repair_invoices repair_invoice_items repair_shift_closings payment_wallets purchase_invoice_items repair_parts_pos_sales money_transfers repair_tickets repair_day_closings stocktakes stocktake_items stocktake_adjustments reminders installment_plans installment_payments repair_payments transfer_wallets transfer_wallet_movements safe_transaction_edits client_adjustments employee_salary_deductions wallet_transactions employee_deductions technician_commissions damaged_items sales_commissions employee_targets employee_bonuses loyalty_transactions installment_collections sync_control transfer_shift_closings transfer_shift_closing_lines invoice_counters barcode_config user_shifts settings wallet_sms_transfers warehouses supplier_transactions sync_touch sync_touched_days sync_kpis_local cloud_members held_invoices purchase_orders`.split(/\s+/));

const USER_TABLES = new Set(['users', 'user_permissions', 'auth_users', 'auth_roles', 'auth_sessions']);

/* جداول الأصل لكل مسار */
const origTables = new Map();
for (const r of ORIG.routes) origTables.set(r.route, new Set([...(r.tables || []), ...(r.writes || [])]));

const PUBLIC = new Set(['login', 'health', 'license/status', 'license/machine-id', 'license/activate', 'license/start-trial', 'license/trial-status']);
const ACTION = { GET: 'read', POST: 'write', PUT: 'write', PATCH: 'write', DELETE: 'delete' };

/**
 * نطاق هوية المستخدمين — العمليات التي **موضوعها** المستخدم/الدور/الجلسة.
 * هذه وحدها يتوقف تنفيذها على اختيار `auth_*` مقابل `users`.
 * أما المسارات التي تلمس جدول `users` عرضًا (مثل shift-close الذي يحدّث
 * آخر ظهور) فلا يتوقف تنفيذها على القرار — الجدول يبقى مقروءًا ومكتوبًا.
 */
const IDENTITY = /^(users|user-(?!shift)|sessions?$|session$|session-|auth\/|verify-admin|setup\/|login$|logout$)/;

function resourceFor(route, method) {
  const key = String(route || '');
  const entry = GEN.routes[`${method} ${key}`] || GEN.routes[key];
  if (entry) {
    if (entry.session) return { resource: 'SESSION', source: 'session' };
    const first = (entry.requires || [])[0];
    if (first && first.res) return { resource: first.res[0], source: 'registry' };
  }
  for (const [prefix, res] of GEN.prefixRules) if (key === prefix || key.startsWith(prefix)) return { resource: res, source: 'prefix' };
  return { resource: 'UNKNOWN', source: 'unmapped' };
}

const out = [];
const stats = { session: 0, branch: 0, perm: 0, unknown: 0, q2: 0, authzGap: 0, none: 0 };

for (const r of rows) {
  const probe = r.route.replace(/\$+$/, '').replace(/:id/g, '1');
  const tables = origTables.get(r.name) || new Set(r.tables);
  const isPublic = PUBLIC.has(r.route);
  const needsBranch = [...tables].some((t) => BRANCH_TABLES.has(t));
  const needsUserTables = [...tables].some((t) => USER_TABLES.has(t)) || r.module === 'users';
  for (const m of r.methods) {
    const info = resourceFor(probe, m);
    const sessionReq = isPublic ? 'NO' : 'YES';
    const branchReq = needsBranch ? 'YES' : 'NO';
    const permReq = info.resource;
    const authStarDep = IDENTITY.test(r.route) ? 'YES' : 'NO';
    const usersDep = needsUserTables ? 'YES' : 'NO';
    let blocker = 'NONE';
    if (authStarDep === 'YES') blocker = (info.resource === 'UNKNOWN' && !isPublic) ? 'Q2_USERS_MODEL+AUTHZ_MAP' : 'Q2_USERS_MODEL';
    else if (info.resource === 'UNKNOWN' && !isPublic) blocker = 'AUTHZ_MAP_MISSING';
    if (isPublic) blocker = 'NONE';
    if (sessionReq === 'YES') stats.session++;
    if (branchReq === 'YES') stats.branch++;
    if (info.resource === 'UNKNOWN') stats.unknown++;
    if (blocker === 'Q2_USERS_MODEL') stats.q2++;
    if (blocker.startsWith('AUTHZ')) stats.authzGap++;
    if (blocker === 'NONE') stats.none++;
    out.push([r.route, m, sessionReq, branchReq, permReq, info.source, authStarDep, usersDep, blocker]);
  }
}

const lines = [['Route', 'HTTP Method', 'Session Required', 'Branch Required', 'Permission Required', 'Permission Source', 'auth_* Dependency', 'users Dependency', 'Actual Blocker'].join(',')];
for (const o of out) lines.push(o.map((x) => (String(x).includes(',') ? `"${x}"` : x)).join(','));
fs.writeFileSync(path.join(OUT, 'AUTH-DEPENDENCY-MATRIX.csv'), lines.join('\n'), 'utf8');

console.log('AUTH-DEPENDENCY-MATRIX.csv:', out.length, 'صفاً');
console.log('يحتاج جلسة      :', stats.session);
console.log('يحتاج فرعًا     :', stats.branch);
console.log('صلاحية UNKNOWN  :', stats.unknown);
console.log('حاجز Q2 فقط     :', stats.q2);
console.log('حاجز خريطة authz:', stats.authzGap);
console.log('بلا حاجز        :', stats.none);
const byBlocker = {};
for (const o of out) byBlocker[o[8]] = (byBlocker[o[8]] || 0) + 1;
console.log('توزيع الحواجز:', JSON.stringify(byBlocker));
