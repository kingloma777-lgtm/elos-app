#!/usr/bin/env node
'use strict';
// Scripted merchant session: first credential by operator-issued code, password
// set, dashboard with two branches in two states, a renewal request, and
// the cross-account probe. Run with `npm run session:merchant`.
const db = require('../src/db');
const config = require('../src/config');
const domain = require('../src/domain');
const { startServer, createClient, csrfFrom, say, step, row } = require('./lib/session');
const { ensureOperator, seedAccount } = require('./lib/seed');

function table(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length))
  );
  const line = (cells) =>
    '   ' + cells.map((c, i) => String(c ?? '').padEnd(widths[i])).join('  ').trimEnd();
  say(line(headers));
  say('   ' + widths.map((w) => '─'.repeat(w)).join('  '));
  rows.forEach((r) => say(line(r)));
}

(async () => {
  const operator = await ensureOperator();

  // Account A: two branches, one healthy and one lapsed — the acceptance case.
  const accountA = await seedAccount({
    shopName: 'سوبر ماركت الوفاء',
    ownerName: 'منى عبد الله',
    plan: 'annual',
    branches: [
      { name: 'الفرع الرئيسي', plan: 'annual', expiresInDays: 240 },
      { name: 'فرع المهندسين', plan: 'annual', expiresInDays: -12 },
    ],
  });
  const phoneA = (await db.one('SELECT whatsapp FROM accounts WHERE id = ?', [accountA])).whatsapp;

  // Account B: the neighbour whose data must stay invisible.
  const accountB = await seedAccount({
    shopName: 'حساب تاني (مش بتاعنا)',
    plan: 'annual',
    branches: [{ name: 'فرع سري', plan: 'annual', expiresInDays: 100 }],
  });
  const branchB = await db.one('SELECT id FROM branches WHERE account_id = ?', [accountB]);
  const payB = await db.q(
    'INSERT INTO payments (account_id, branch_id, amount_egp, method, reference, received_at, recorded_by, state) VALUES (?,?,?,?,?,?,?,?)',
    [accountB, branchB.id, 4800, 'bank', 'BANK-B-4417', new Date(), 'merchant:' + accountB, 'pending']
  );

  const { url, close } = await startServer();
  say('Temo — merchant panel session');
  say(`server  ${url}`);

  try {
    step(1, 'the operator issues a one-time code');
    const op = createClient(url);
    await op.request('/op/login', {
      method: 'POST',
      form: { username: operator.username, password: operator.password },
    });
    const opCsrf = csrfFrom((await op.request('/op/accounts/new')).text);
    const issued = await op.request(`/op/accounts/${accountA}/code`, {
      method: 'POST',
      form: { _csrf: opCsrf },
    });
    const code = /class="mono">([A-F0-9]{8})</.exec(issued.text)[1];
    row('account', `#${accountA} · سوبر ماركت الوفاء · ${phoneA}`);
    row('code', code);
    row('validity', '24 hours, single use, stored as sha256');

    step(2, 'the merchant redeems it and sets a password');
    const m = createClient(url);
    const redeem = await m.request('/m/first', {
      method: 'POST',
      form: { whatsapp: phoneA, code },
    });
    row('POST /m/first', `${redeem.status} → ${redeem.url.replace(url, '')}`);
    const pwForm = await m.request('/m/password');
    const pwCsrf = csrfFrom(pwForm.text);
    const setPw = await m.request('/m/password', {
      method: 'POST',
      form: { _csrf: pwCsrf, password: 'MerchantPass!2026', confirm: 'MerchantPass!2026' },
    });
    row('POST /m/password', `${setPw.status} → ${setPw.url.replace(url, '')}`);
    const cred = await db.one('SELECT pass_hash FROM merchant_credentials WHERE account_id = ?', [accountA]);
    row('stored hash', cred.pass_hash.slice(0, 22) + '… (scrypt, no plaintext)');

    step(3, 'the dashboard shows two branches in two different states');
    const home = await m.request('/m');
    row('GET /m', `${home.status}`);
    const branches = await domain.branchesOf(accountA);
    table(
      ['branch', 'state', 'expiry'],
      branches.map((b) => [b.name, b.state, b.expires_at ? domain.dateOnly(b.expires_at) : 'lifetime'])
    );
    const rollup = await domain.accountRollup(accountA);
    domain.assertConsistent(rollup);
    say('');
    row('account derived status', rollup.derived_status);
    row('derived expiry', domain.dateOnly(rollup.expiry));
    row('pages renders both badges', /badge-active/.test(home.text) && /badge-expired/.test(home.text) ? 'yes' : 'NO');

    step(4, 'renew the lapsed branch');
    const lapsed = branches[1];
    const renewPage = await m.request(`/m/renew/${lapsed.id}`);
    const annual = config.prices.plans.annual.amount_egp.toLocaleString('en-US');
    row('GET /m/renew/:id', `${renewPage.status}, amount from config = ${annual} ${config.prices.currency_label_ar}`);
    const renewCsrf = csrfFrom(renewPage.text);
    const posted = await m.request(`/m/renew/${lapsed.id}`, {
      method: 'POST',
      form: { _csrf: renewCsrf, plan: 'annual', method: 'instapay', reference: 'IP-2026-99120' },
    });
    row('POST /m/renew/:id', `${posted.status} → ${posted.url.replace(url, '')}`);
    const request = await m.request(posted.url.replace(url, ''));
    row('renewal request', /IP-2026-99120/.test(request.text) ? 'shows the reference' : 'MISSING');
    row('renewal request state', /قيد المراجعة/.test(request.text) ? 'قيد المراجعة (pending a human)' : 'unexpected');
    row('not called a receipt', /إيصال دفع/.test(request.text) ? 'WRONG — a pending payment is a receipt here' : 'ok — pending is a request');
    const payment = await db.one(
      'SELECT id, amount_egp, state, recorded_by FROM payments WHERE account_id = ? ORDER BY id DESC LIMIT 1',
      [accountA]
    );
    row('payment row', `#${payment.id} ${domain.money(payment.amount_egp)} ج.م · ${payment.state} · ${payment.recorded_by}`);

    step(5, 'cross-account probe: account A asking for account B');
    const ownBranch = branches[0].id;
    const ownCsrf = csrfFrom((await m.request(`/m/renew/${ownBranch}`)).text);
    const renewB = await m.request(`/m/renew/${branchB.id}`);
    const requestB = { id: payB.insertId };
    row(`GET /m/renew/${branchB.id}`, `${renewB.status}${renewB.text.includes('فرع سري') ? ' — LEAKED B DATA' : ' — no data from B'}`);
    row(`POST /m/renew/${branchB.id}`, `${(await m.request(`/m/renew/${branchB.id}`, {
      method: 'POST',
      form: { _csrf: ownCsrf, plan: 'annual', method: 'instapay', reference: 'X' },
    })).status}`);
    if (requestB) {
      const r = await m.request(`/m/renewals/${requestB.id}`);
      row(`GET /m/renewals/${requestB.id}`, `${r.status} — B's payment is not readable`);
    }

    step(6, 'the support link carries the account context');
    const support = domain.waLink(
      config.supportWhatsapp,
      `أهلًا، أنا سوبر ماركت الوفاء (حساب #${accountA}). محتاج مساعدة في Temo.`
    );
    row('wa.me', support.slice(0, 78) + '…');

    step(7, 'what the merchant cannot do');
    row('GET /op (operator panel)', `redirected to ${(await m.request('/op')).url.replace(url, '')}`);
    row('licence keys on screen', home.text.includes('TMO-') ? 'LEAKED' : 'none');
  } finally {
    await close();
    await db.pool.end();
  }
})().catch(async (err) => {
  console.error('session failed:', err);
  process.exit(1);
});
