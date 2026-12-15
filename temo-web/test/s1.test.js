'use strict';
// S1 — the data model, including the one rule that shapes it: an account's
// expiry is derived from its branches and never stored twice.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const config = require('../src/config');

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

async function columns(table) {
  const rows = await h.db.all(
    `SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, DATA_TYPE AS type
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
    [config.db.database, table]
  );
  return rows;
}

test('S1.1 every specified table exists with its specified columns', async () => {
  const expected = {
    accounts: ['shop_name', 'owner_name', 'whatsapp', 'governorate', 'plan', 'status'],
    branches: ['account_id', 'name', 'licence_id', 'pairing_code', 'is_hq'],
    licences: [
      'branch_id',
      'plan',
      'started_at',
      'expires_at',
      'update_entitlement_until',
      'status',
      'licence_key',
      'activated_at',
      'device_fingerprint',
    ],
    addons: ['account_id', 'kind', 'seats', 'expires_at', 'status'],
    payments: ['account_id', 'amount_egp', 'method', 'reference', 'received_at', 'recorded_by'],
    audit: ['actor_id', 'account_id', 'action', 'detail', 'at'],
    releases: ['version', 'released_at', 'min_supported', 'forced'],
    leads: ['shop_name', 'whatsapp', 'governorate', 'source', 'created_at', 'state'],
  };

  for (const [table, cols] of Object.entries(expected)) {
    const found = (await columns(table)).map((c) => c.name);
    for (const col of cols) {
      assert.ok(found.includes(col), `${table}.${col} is missing (found: ${found.join(', ')})`);
    }
  }
});

test('S1.2 store_id is reserved on every table that could ever hold shop data', async () => {
  for (const table of ['accounts', 'branches', 'licences', 'addons', 'payments', 'audit', 'leads']) {
    const found = (await columns(table)).map((c) => c.name);
    assert.ok(found.includes('store_id'), `${table} must reserve store_id for the mobile app`);
  }
});

test('S1.3 a licence belongs to exactly one branch, and the account has no stored expiry', async () => {
  const indexes = await h.db.all(
    `SELECT INDEX_NAME AS name, COLUMN_NAME AS col, NON_UNIQUE AS non_unique
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'licences'`,
    [config.db.database]
  );
  const uniqueOnBranch = indexes.find((i) => i.col === 'branch_id' && Number(i.non_unique) === 0);
  assert.ok(uniqueOnBranch, 'licences.branch_id must be UNIQUE (one licence per branch)');

  const accountCols = (await columns('accounts')).map((c) => c.name);
  assert.ok(!accountCols.includes('expires_at'), 'accounts must not store its own expiry');
  assert.ok(!accountCols.includes('update_entitlement_until'));
});

test('S1.4 the database refuses a second licence on the same branch', async () => {
  const accountId = await h.seedAccount({
    shopName: 'ترخيص مكرر',
    branches: [{ name: 'فرع', expiresInDays: 30 }],
  });
  const branch = await h.db.one('SELECT id FROM branches WHERE account_id = ?', [accountId]);
  await assert.rejects(
    () =>
      h.db.q(
        `INSERT INTO licences (branch_id, plan, started_at, expires_at, status, licence_key)
         VALUES (?, 'annual', ?, ?, 'active', ?)`,
        [branch.id, new Date(), new Date(), h.domain.newLicenceKey()]
      ),
    /Duplicate entry/
  );
});

// The acceptance test for 1.2.
test('S1.5 two branches, one expired: the account view shows two different states', async () => {
  const accountId = await h.seedAccount({
    shopName: 'محل بفرعين',
    whatsapp: '01099887766',
    plan: 'annual',
    branches: [
      { name: 'الفرع الرئيسي', plan: 'annual', expiresInDays: 120 },
      { name: 'الفرع التاني', plan: 'annual', expiresInDays: -5 },
    ],
  });

  const rollup = await h.domain.accountRollup(accountId);
  h.domain.assertConsistent(rollup);

  assert.equal(rollup.branch_count, 2);
  assert.equal(rollup.paid_branches, 1);
  assert.equal(rollup.lapsed_branches, 1);
  assert.equal(rollup.sellable_branches, 1);
  assert.equal(rollup.derived_status, 'active');

  // The derived expiry is the furthest paid-through date, not an average and
  // not the expired branch's date.
  const activeBranch = await h.db.one(
    `SELECT l.expires_at FROM licences l JOIN branches b ON b.id = l.branch_id
     WHERE b.account_id = ? AND l.expires_at > UTC_TIMESTAMP()`,
    [accountId]
  );
  assert.equal(new Date(rollup.expiry).toISOString(), new Date(activeBranch.expires_at).toISOString());

  const branches = await h.domain.branchesOf(accountId);
  assert.deepEqual(
    branches.map((b) => b.state),
    ['active', 'expired']
  );

  // Nothing on the account row contradicts the branches: the only status the
  // account stores is its administrative one, and the derived one is computed.
  const row = await h.db.one('SELECT status FROM accounts WHERE id = ?', [accountId]);
  assert.equal(row.status, 'active');
  assert.equal(rollup.derived_status, 'active');
});

test('S1.6 when every branch lapses the account derives to expired, with no stored total', async () => {
  const accountId = await h.seedAccount({
    shopName: 'محل منتهي',
    branches: [
      { name: 'أ', expiresInDays: -1 },
      { name: 'ب', expiresInDays: -40 },
    ],
  });
  const rollup = await h.domain.accountRollup(accountId);
  h.domain.assertConsistent(rollup);
  assert.equal(rollup.sellable_branches, 0);
  assert.equal(rollup.derived_status, 'expired');
  assert.equal(rollup.lapsed_branches, 2);
});

test('S1.7 a lifetime branch makes the account lifetime even next to a dated one', async () => {
  const accountId = await h.seedAccount({
    shopName: 'مدى الحياة',
    branches: [
      { name: 'أ', plan: 'lifetime', expiresInDays: null },
      { name: 'ب', plan: 'annual', expiresInDays: 10 },
    ],
  });
  const rollup = await h.domain.accountRollup(accountId);
  h.domain.assertConsistent(rollup);
  assert.equal(rollup.expiry_kind, 'lifetime');
  assert.equal(rollup.expiry, null);
  assert.equal(rollup.derived_status, 'active');
  assert.equal(rollup.lifetime_branches, 1);
});

test('S1.8 an administrative suspension wins over a valid licence', async () => {
  const accountId = await h.seedAccount({
    shopName: 'موقوف إداريًا',
    status: 'suspended',
    branches: [{ name: 'أ', expiresInDays: 100 }],
  });
  const rollup = await h.domain.accountRollup(accountId);
  assert.equal(rollup.derived_status, 'suspended');
  assert.equal(rollup.paid_branches, 1); // the licence is still valid…
  assert.equal(rollup.sellable_branches, 1); // …at licence level
  assert.equal(rollup.selling_branches, 0); // …but nothing is selling
});
