'use strict';
// Licence issuance handover: the operator must always be able to find, issue,
// reveal, copy and regenerate a client's key. No MariaDB: pure helpers, a
// fake connection, and template assertions for the obvious Arabic flow.
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'mysql2/promise') {
    return {
      createPool: () => ({
        query: async () => [[], []],
        getConnection: async () => ({ query: async () => [[], []], release() {} }),
        end: async () => {},
      }),
    };
  }
  return origLoad.call(this, request, ...rest);
};
const domain = require('../src/domain');
const nav = require('../src/nav');
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('licence search covers shop, whatsapp, branch and key', () => {
  const f = domain.buildLicenceFilter({ search: 'النور' });
  assert.equal(f.params.length, 5);
  assert.ok(f.where.join(' ').includes('a.shop_name LIKE ?'));
  assert.ok(f.where.join(' ').includes('l.licence_key LIKE ?'));
  assert.deepEqual(domain.buildLicenceFilter({}).params, []);
});

test('share text is a complete client handover', () => {
  const text = domain.licenceShareText({
    shopName: 'محل النور',
    branchName: 'الفرع الرئيسي',
    planLabel: 'سنوي',
    expiresAt: new Date('2027-12-16T00:00:00Z'),
    licenceKey: 'TMO-AAAA-BBBB-CCCC-DDDD-EEEE',
  });
  assert.ok(text.includes('TMO-AAAA-BBBB-CCCC-DDDD-EEEE'));
  assert.ok(text.includes('محل النور'));
  assert.ok(text.includes('سنوي'));
  assert.ok(text.includes('2027-12-16'));
  assert.ok(text.includes('شاشة التفعيل'));
});

test('issueLicence honours custom duration and rejects junk', async () => {
  const calls = [];
  const conn = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('INSERT INTO licences')) return [{ insertId: 9 }];
      return [{ affectedRows: 1 }];
    },
  };
  const before = Date.now();
  const licence = await domain.issueLicence(conn, { branchId: 3, plan: 'annual', durationDays: 90 });
  const days = Math.round((licence.expires_at.getTime() - before) / 86400000);
  assert.equal(days, 90);
  assert.match(licence.licence_key, /^TMO-/);
  await assert.rejects(
    domain.issueLicence(conn, { branchId: 3, plan: 'lifetime', durationDays: 90 }),
    (e) => e.code === 'LICENCE_DURATION_INVALID'
  );
  await assert.rejects(
    domain.issueLicence(conn, { branchId: 3, plan: 'annual', durationDays: 0 }),
    (e) => e.code === 'LICENCE_DURATION_INVALID'
  );
});

test('regenerate replaces key and clears device binding only', async () => {
  let sqlSeen = '';
  const conn = {
    async query(sql) {
      sqlSeen = sql.replace(/\s+/g, ' ');
      return [{ affectedRows: 1 }];
    },
  };
  const key = await domain.regenerateLicenceKey(conn, { id: 4 });
  assert.match(key, /^TMO-/);
  assert.ok(sqlSeen.includes('licence_key = ?'));
  assert.ok(sqlSeen.includes('device_fingerprint = NULL'));
  assert.ok(!sqlSeen.includes('expires_at ='));
  assert.ok(!sqlSeen.includes('status ='));
});

test('dashboard makes issuance obvious everywhere', () => {
  assert.ok(nav.op.some((i) => i.href === '/op/licences/issue' && i.label.includes('إصدار مفتاح')));
  for (const rel of [
    'src/views/op/home.ejs',
    'src/views/op/accounts.ejs',
    'src/views/op/licences.ejs',
    'src/views/op/account.ejs',
  ]) {
    assert.ok(read(rel).includes('/op/licences/issue'), rel);
    assert.ok(read(rel).includes('إصدار مفتاح ترخيص'), rel);
  }
  const account = read('src/views/op/account.ejs');
  assert.ok(account.includes('عرض / نسخ المفتاح'));
  assert.ok(account.includes('توليد مفتاح جديد'));
  assert.ok(account.includes('/reveal'));
  assert.ok(account.includes('/regenerate'));
  const cards = read('src/views/partials/licence-key-cards.ejs');
  assert.ok(cards.includes('نسخ المفتاح'));
  assert.ok(cards.includes('إرسال واتساب للعميل'));
  assert.ok(cards.includes('data-print'));
  const issue = read('src/views/op/issue-licence.ejs');
  assert.ok(issue.includes('عميل جديد'));
  assert.ok(issue.includes('عميل موجود'));
  assert.ok(issue.includes('إصدار مفتاح الترخيص'));
  const fresh = read('src/views/op/new-account.ejs');
  assert.ok(fresh.includes('branch_count'));
  assert.ok(fresh.includes('duration_days'));
});

test('operator routes reveal/regenerate/issue are owner POSTs with audit', () => {
  const routes = read('src/routes/operator.js');
  for (const needle of [
    "'/licences/issue'",
    "'/licences/:id(\\\\d+)/reveal'",
    "'/licences/:id(\\\\d+)/regenerate'",
    'licence.key_revealed',
    'licence.key_regenerated',
    'issuedKeys',
  ]) {
    assert.ok(routes.includes(needle), needle);
  }
  // Branch issuance must render the key, never redirect and lose it.
  const branchRoute = routes.slice(routes.indexOf("'/branches/:id"), routes.indexOf("'/licences/issue'"));
  assert.ok(branchRoute.includes('issuedKeys'));
  assert.ok(!branchRoute.includes("res.redirect('/op/accounts/' + branch.account_id);\n  })"));
});
