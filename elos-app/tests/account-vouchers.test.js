'use strict';

/**
 * سندات الحسابات (account vouchers) — لا مسار محلي غير منفّذ.
 *
 * لا توجد كلمة `voucher` في الريندرر ولا في الأصل: «السندات» هنا هي
 * القيود اليدوية على حساب عميل/مورد (`account-adjustment-*`) وسندات
 * القبض/الصرف (`clients-payment` · `clients-payout` · `suppliers-payment`)
 * وما يتصل بها (الحسابات العامة، الحسابات البنكية، المحافظ، حركات
 * الخزنة، التحويلات). هذا الاختبار يحرس أمرين:
 *
 *   ١. كل مسار في العائلة مسجَّل **بفعله** في جداول `elos-db`
 *      (`ROUTES_METHOD` ← `ROUTES` ← `DYNAMIC`، نفس ترتيب `resolve`)
 *      ومعالجه دالة حقيقية — لا 501 ولا فعل ناقص على مسار موجود.
 *   ٢. كل نداء فعلي من الريندرر/`owned-ui` على العائلة يحسمه الموزِّع:
 *      كنسٌ واعٍ بالفعل، لأن `isRegistered` وحده لا يرى الفعل — مسار
 *      مسجَّل بـGET ويناديه الريندرر بـPOST كان سيمرّ منه ويسقط 501.
 *
 * سلوك المال نفسه (العزل، الثوابت، العكس عند الحذف) محروس في
 * `clients-payments.test.js` و`safe.test.js` و`wallets-drawer.test.js`.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { ROUTES, ROUTES_METHOD, DYNAMIC, ALIASES } = require('../src/main/elos-db');

/** نفس حسم `resolve` في elos-db.js: فعل إضافي ← ثابت ← بمعرّف. */
function resolves(route, method) {
  const name = ALIASES.get(route) || route;
  const byMethod = ROUTES_METHOD[`${method} ${name}`];
  if (byMethod) return byMethod;
  const fixed = ROUTES[name];
  if (fixed && (fixed.method === method || fixed.method === '*')) return fixed;
  for (const d of DYNAMIC) {
    if (d.method === method && d.re.test(name)) return { dynamic: d.key };
  }
  return null;
}

// العائلة كاملة بأفعالها — المعرّف `1` يمثّل مقطع الـDYNAMIC.
const VOUCHER_ROUTES = [
  // قيود يدوية على حساب عميل/مورد (قيد = سند تسوية)
  ['GET', 'account-adjustments'],
  ['POST', 'account-adjustment-add'],
  ['POST', 'account-adjustment-delete'],
  ['POST', 'account-receipt'],
  ['POST', 'account-disbursement'],
  // سندات قبض/صرف العملاء والموردين وسجلّها
  ['POST', 'clients-payment'],
  ['POST', 'clients-payout'],
  ['POST', 'suppliers-payment'],
  ['GET', 'supplier-payments'],
  ['GET', 'supplier-transactions'],
  ['GET', 'client-statement'],
  ['POST', 'client-statement'],
  // الحسابات العامة
  ['GET', 'general-accounts-summary'],
  ['GET', 'profit-statement'],
  // الحسابات البنكية والمحافظ
  ['GET', 'bank-accounts'],
  ['POST', 'bank-accounts'],
  ['POST', 'bank-accounts/sync-wallets'],
  ['GET', 'bank-accounts/1'],
  ['PUT', 'bank-accounts/1'],
  ['DELETE', 'bank-accounts/1'],
  ['GET', 'payment-wallets'],
  ['POST', 'payment-wallets'],
  ['GET', 'payment-wallets/1'],
  ['PUT', 'payment-wallets/1'],
  ['DELETE', 'payment-wallets/1'],
  // حركات الخزنة وقوالبها (سندات القبض/الصرف اليدوية)
  ['GET', 'safe-transactions'],
  ['POST', 'safe-transaction-add'],
  ['POST', 'safe-transaction-edit'],
  ['POST', 'safe-transaction-delete'],
  ['POST', 'safe-transactions-bulk-delete'],
  ['GET', 'safe-transaction-templates'],
  ['POST', 'safe-transaction-templates'],
  ['DELETE', 'safe-transaction-templates/1'],
  ['GET', 'safe-balance'],
  ['GET', 'cash-ledger'],
  ['POST', 'cash-ledger'],
  ['GET', 'wallet-transactions'],
  // تحويلات المحافظ
  ['GET', 'money-transfers'],
  ['GET', 'money-transfers-summary'],
  ['GET', 'transfer-wallets'],
  ['POST', 'transfer-wallet'],
  ['POST', 'transfer-wallet-adjust'],
  ['POST', 'transfer-wallet-delete'],
];

test('سندات الحسابات: كل مسار في العائلة مسجَّل بفعله ومعالجه دالة', () => {
  for (const [method, route] of VOUCHER_ROUTES) {
    const spec = resolves(route, method);
    assert.ok(spec, `${method} ${route} غير مسجَّل — سيسقط 501`);
    if (!spec.dynamic) {
      assert.strictEqual(typeof spec.run, 'function', `${method} ${route} بلا معالج`);
    }
  }
});

// ── كنس الريندرر: كل نداء فعلي على العائلة يجب أن يحسم ──────────────
// بادئات العائلة مثبّتة في أول المسار: `repairs/:id/payments` و
// `repairs/:id/create-adjustment` عائلة تذاكر الصيانة لا سندات الحسابات.
const FAMILY = /^(account-adjustment|account-receipt|account-disbursement|clients-payment|clients-payout|suppliers-payment|supplier-payments|supplier-transactions|client-statement|general-accounts|profit-statement|bank-accounts|payment-wallets|safe-transaction|safe-balance|cash-ledger|wallet-transactions|money-transfers|transfer-wallet)/;
const ROOT = path.join(__dirname, '..');

function rendererFiles() {
  const files = [];
  for (const dir of ['src/renderer', 'src/owned-ui']) {
    (function walk(d) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) { if (e.name !== 'libs') walk(full); }
        else if (/\.(js|html)$/.test(e.name)) files.push(full);
      }
    })(path.join(ROOT, dir));
  }
  return files;
}

/** نافذة النداء تقريبًا (توازن أقواس) لالتقاط `method:` من خياراته. */
function callWindow(src, start) {
  let depth = 0;
  let i = start;
  for (; i < src.length && i < start + 4000; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

function normRoute(raw) {
  let r = raw.replace(/^elos-db:\/\//, '');
  let depth = 0;
  let cut = r.length;
  for (let i = 0; i < r.length; i++) {
    if (r[i] === '{') depth++;
    else if (r[i] === '}') depth--;
    else if (r[i] === '?' && depth === 0) { cut = i; break; }
  }
  r = r.slice(0, cut).replace(/\$\{[^}]*\}/g, '0');
  // `'elos-db://safe-transaction-templates/' + id` — المعرّف ملحوق بالجمع
  if (r.endsWith('/')) r += '0';
  return r.replace(/^\/+|\/+$/g, '').toLowerCase();
}

test('سندات الحسابات: كل نداء ريندرر على العائلة يحسمه الموزِّع بفعله', () => {
  const callRe = /\b(fetch|api|apiFn|apiRequest|req|request|API\.(get|post|put|delete|patch))\s*\(\s*(['"`])((?:(?!\3).)*)\3/g;
  const unresolved = [];
  let seen = 0;
  for (const file of rendererFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file);
    for (const m of src.matchAll(callRe)) {
      const fn = m[1];
      const raw = m[4];
      let route;
      if (raw.startsWith('elos-db://')) route = normRoute(raw);
      else if (/^\$\{[^}]*\}\//.test(raw)) route = normRoute(raw.replace(/^\$\{[^}]*\}\//, ''));
      else if (fn === 'fetch') continue;
      else route = normRoute(raw);
      if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(route) || !FAMILY.test(route)) continue;
      let method = 'GET';
      if (fn.startsWith('API.')) method = fn.slice(4).toUpperCase();
      else {
        const mm = /method\s*:\s*['"](GET|POST|PUT|DELETE|PATCH)['"]/i
          .exec(callWindow(src, m.index));
        if (mm) method = mm[1].toUpperCase();
      }
      seen++;
      if (!resolves(route, method)) {
        const line = src.slice(0, m.index).split('\n').length;
        unresolved.push(`${method} ${route} @ ${rel}:${line}`);
      }
    }
  }
  assert.ok(seen >= 40, `الكنس التقط ${seen} نداءً فقط — الكاشف مكسور لا العائلة فارغة`);
  assert.deepStrictEqual(unresolved, [], 'نداءات سندات لا يحسمها الموزِّع (501)');
});
