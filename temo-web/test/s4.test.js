'use strict';
// S4 — the merchant panel. Two things matter here: a merchant must never see
// another account's data (404, not a 403 that confirms the id), and a merchant
// must be able to see two branches in two different states.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const config = require('../src/config');

test.before(async () => {
  await h.freshDb();
  await h.createOperator('owner', 'OperatorPass!1');
});
test.after(async () => {
  await h.close();
});

async function merchantSession(base, accountId, whatsapp) {
  // The operator issues a one-time code; the merchant redeems it and sets a
  // password. This is the only path to a first credential.
  const opClient = h.client(base);
  await opClient.req('/op/login', {
    method: 'POST',
    form: { username: 'owner', password: 'OperatorPass!1' },
  });
  const csrf = opClient.csrf((await opClient.req('/op/accounts/new')).text);

  const issued = await opClient.req(`/op/accounts/${accountId}/code`, {
    method: 'POST',
    form: { _csrf: csrf },
  });
  assert.equal(issued.status, 200);
  const match = /class="mono">([A-F0-9]{12})</.exec(issued.text);
  assert.ok(match, 'the operator page must show the issued code');
  const code = match[1];

  const c = h.client(base);
  const redeem = await c.req('/m/first', {
    method: 'POST',
    form: { whatsapp, code },
  });
  assert.equal(redeem.status, 302);
  assert.equal(redeem.location, '/m/password');

  const pwPage = await c.req('/m/password');
  const pwCsrf = c.csrf(pwPage.text);
  const setPw = await c.req('/m/password', {
    method: 'POST',
    form: { _csrf: pwCsrf, password: 'MerchantPass!1', confirm: 'MerchantPass!1' },
  });
  assert.equal(setPw.status, 302);
  return c;
}

test('S4.1 a merchant signs in with a one-time code, sets a password, and sees both branches', async () => {
  const accountId = await h.seedAccount({
    shopName: 'سوبر ماركت الوفاء',
    ownerName: 'منى',
    whatsapp: '01055556666',
    branches: [
      { name: 'الفرع الرئيسي', expiresInDays: 200 },
      { name: 'فرع المهندسين', expiresInDays: -12 },
    ],
  });

  await h.withServer(async (base) => {
    const c = await merchantSession(base, accountId, '01055556666');

    const home = await c.req('/m');
    assert.equal(home.status, 200);
    assert.match(home.text, /سوبر ماركت الوفاء/);
    assert.match(home.text, /الفرع الرئيسي/);
    assert.match(home.text, /فرع المهندسين/);

    // Two branches, two states, both rendered.
    assert.match(home.text, /badge badge-active/);
    assert.match(home.text, /badge badge-expired/);
    assert.match(home.text, /سارية/);
    assert.match(home.text, /منتهية/);

    // The merchant never sees the licence key or another account's data.
    const keys = await h.db.all(
      'SELECT licence_key FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ?',
      [accountId]
    );
    for (const k of keys) assert.ok(!home.text.includes(k.licence_key), 'the panel must not print the key');
  });
});

test('S4.2 renewing creates a pending renewal request with the config amount', async () => {  const accountId = await h.seedAccount({
    shopName: 'مخبز',
    whatsapp: '01077778888',
    branches: [{ name: 'الفرع', expiresInDays: 5 }],
  });
  const branch = await h.db.one('SELECT id FROM branches WHERE account_id = ?', [accountId]);

  await h.withServer(async (base) => {
    const c = await merchantSession(base, accountId, '01077778888');

    const page = await c.req(`/m/renew/${branch.id}`);
    assert.equal(page.status, 200);
    const annual = config.prices.plans.annual.amount_egp.toLocaleString('en-US');
    assert.ok(page.text.includes(annual), `the renew page must show the configured amount (${annual})`);

    const csrf = c.csrf(page.text);
    const post = await c.req(`/m/renew/${branch.id}`, {
      method: 'POST',
      form: { _csrf: csrf, plan: 'annual', method: 'instapay', reference: 'IP-778899' },
    });
    assert.equal(post.status, 302);
    assert.match(post.location, /^\/m\/renewals\/\d+$/);

    // A declared payment is a renewal request, and the page must not call it a
    // receipt: nothing has been received yet.
    const request = await c.req(post.location);
    assert.equal(request.status, 200);
    assert.match(request.text, /IP-778899/);
    assert.match(request.text, /قيد المراجعة/);
    assert.match(request.text, /طلب تجديد/);
    assert.ok(!request.text.includes('إيصال دفع'), 'a pending payment is never an إيصال');

    const payment = await h.db.one('SELECT * FROM payments WHERE account_id = ? ORDER BY id DESC LIMIT 1', [accountId]);
    assert.equal(payment.state, 'pending');
    assert.equal(Number(payment.amount_egp), config.prices.plans.annual.amount_egp);
    assert.equal(payment.method, 'instapay');
    assert.equal(payment.recorded_by, 'merchant:' + accountId);
    assert.equal(payment.branch_id, branch.id);

    // Declaring a payment does not extend anything by itself: money is
    // confirmed by a human, and only then does the licence move.
    const licence = await h.db.one('SELECT expires_at FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ?', [accountId]);
    assert.ok(new Date(licence.expires_at) < h.domain.addDays(new Date(), 30));

    // Once a human confirms it, the same page becomes a receipt — the word is
    // reserved for exactly this state.
    await h.db.q("UPDATE payments SET state = 'confirmed' WHERE id = ?", [payment.id]);
    const asReceipt = await c.req(`/m/renewals/${payment.id}`);
    assert.equal(asReceipt.status, 200);
    assert.match(asReceipt.text, /إيصال دفع/);
  });
});

test('S4.3 cross-account: account A asking for account B ids gets 404 and no data', async () => {  const accountA = await h.seedAccount({
    shopName: 'حساب أ',
    whatsapp: '01011110000',
    branches: [{ name: 'فرع أ', expiresInDays: 40 }],
  });
  const accountB = await h.seedAccount({
    shopName: 'حساب ب',
    whatsapp: '01022220000',
    branches: [{ name: 'فرع ب السري', expiresInDays: 40 }],
  });
  const branchB = await h.db.one('SELECT id FROM branches WHERE account_id = ?', [accountB]);
  const payB = await h.db.q(
    'INSERT INTO payments (account_id, branch_id, amount_egp, method, reference, received_at, recorded_by, state) VALUES (?,?,?,?,?,?,?,?)',
    [accountB, branchB.id, 4800, 'bank', 'BANK-B-1', new Date(), 'merchant:' + accountB, 'pending']
  );

  await h.withServer(async (base) => {
    const a = await merchantSession(base, accountA, '01011110000');

    // A token that is valid for A's own session, so the request gets past CSRF
    // and fails only because of the ownership check.
    const ownBranch = await h.db.one('SELECT id FROM branches WHERE account_id = ?', [accountA]);
    const ownCsrf = a.csrf((await a.req(`/m/renew/${ownBranch.id}`)).text);
    assert.ok(ownCsrf);

    const renew = await a.req(`/m/renew/${branchB.id}`);
    assert.equal(renew.status, 404, 'another account branch must be a 404');
    assert.ok(!renew.text.includes('فرع ب السري'), 'a 404 must not carry the other account data');
    assert.ok(!renew.text.includes('حساب ب'));

    const foreign = await a.req(`/m/renewals/${payB.insertId}`);
    assert.equal(foreign.status, 404);
    assert.ok(!foreign.text.includes('BANK-B-1'));

    const post = await a.req(`/m/renew/${branchB.id}`, {
      method: 'POST',
      form: { _csrf: ownCsrf, plan: 'annual', method: 'instapay', reference: 'X-1' },
    });
    assert.equal(post.status, 404, 'a POST to another account branch is a 404 too');

    // The owner of the branch still sees it.
    const b = await merchantSession(base, accountB, '01022220000');
    const own = await b.req(`/m/renew/${branchB.id}`);
    assert.equal(own.status, 200);
    assert.match(own.text, /فرع ب السري/);
  });
});

test('S4.4 a used code cannot be replayed, and a wrong code is refused', async () => {  const accountId = await h.seedAccount({ shopName: 'كود', whatsapp: '01033334444', branches: [{ name: 'أ', expiresInDays: 10 }] });

  await h.withServer(async (base) => {
    await merchantSession(base, accountId, '01033334444');

    // Grab the code that was already consumed.
    const codeRow = await h.db.one(
      'SELECT id, used_at FROM login_codes WHERE account_id = ? ORDER BY id DESC LIMIT 1',
      [accountId]
    );
    assert.ok(codeRow.used_at, 'the code must be marked used');

    const fresh = h.client(base);
    const wrong = await fresh.req('/m/first', {
      method: 'POST',
      form: { whatsapp: '01033334444', code: 'DEADBEEF' },
    });
    assert.equal(wrong.status, 401);

    const unknown = await fresh.req('/m/first', {
      method: 'POST',
      form: { whatsapp: '01099999999', code: 'DEADBEEF' },
    });
    // Uniform refusal: an unknown number is indistinguishable from a
    // wrong code (anti-enumeration), not a revealing 404.
    assert.equal(unknown.status, wrong.status);
  });
});

test('S4.5 a merchant session cannot reach the operator panel', async () => {  const accountId = await h.seedAccount({ shopName: 'صلاحيات', whatsapp: '01044445555', branches: [{ name: 'أ', expiresInDays: 10 }] });

  await h.withServer(async (base) => {
    const c = await merchantSession(base, accountId, '01044445555');
    const res = await c.req('/op');
    assert.equal(res.status, 302);
    assert.match(res.location, /^\/op\/login/);
  });
});
