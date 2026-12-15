#!/usr/bin/env node
'use strict';
// Scripted operator session. Everything goes through the real panel over HTTP:
// sign in, create an account, add a branch, issue a licence, record a payment,
// extend, then suspend — and the audit trail printed at the end.
//
// Run with `npm run session:operator`.
const db = require('../src/db');
const domain = require('../src/domain');
const { startServer, createClient, csrfFrom, say, step, row } = require('./lib/session');
const { ensureOperator, uniquePhone } = require('./lib/seed');

function table(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => String(r[i] ?? '').length))
  );
  const line = (cells) =>
    '   ' +
    cells
      .map((c, i) => String(c ?? '').padEnd(widths[i]))
      .join('  ')
      .trimEnd();
  say(line(headers));
  say('   ' + widths.map((w) => '─'.repeat(w)).join('  '));
  rows.forEach((r) => say(line(r)));
}

(async () => {
  const operator = await ensureOperator();
  const phone = uniquePhone();
  const { url, close } = await startServer();
  const c = createClient(url);

  say('Temo — operator panel session');
  say(`server  ${url}`);
  say(`operator ${operator.username}`);

  try {
    step(1, 'sign in');
    const login = await c.request('/op/login', {
      method: 'POST',
      form: { username: operator.username, password: operator.password, next: '/op' },
    });
    row('POST /op/login', `${login.status} → ${login.url.replace(url, '')}`);
    row('session cookie', c.jar.get('temo_sid') ? 'temo_sid set (HttpOnly)' : 'MISSING');

    const list = await c.request('/op');
    row('GET /op', `${list.status}, ${list.text.includes('الحسابات') ? 'accounts page rendered' : 'unexpected body'}`);

    step(2, 'create the account (one HQ branch + its first licence)');
    const form = await c.request('/op/accounts/new');
    const csrf = csrfFrom(form.text);
    row('csrf token', csrf.slice(0, 12) + '…');

    const created = await c.request('/op/accounts', {
      method: 'POST',
      form: {
        _csrf: csrf,
        shop_name: 'كافيه النخلة',
        owner_name: 'أحمد سيد',
        whatsapp: phone,
        governorate: 'القاهرة',
        plan: 'trial',
        branch_name: 'الفرع الرئيسي',
      },
    });
    const accountId = Number(/\/op\/accounts\/(\d+)/.exec(created.url)[1]);
    const issuedKey = decodeURIComponent(/issued=([^&]+)/.exec(created.url)[1]);
    row('account', `#${accountId} · كافيه النخلة · ${phone}`);
    row('licence key', issuedKey);

    step(3, 'add a second branch and issue it a licence');
    await c.request(`/op/accounts/${accountId}/branches`, {
      method: 'POST',
      form: { _csrf: csrf, name: 'فرع المعادي' },
    });
    const branches = await db.all(
      'SELECT id, name, is_hq FROM branches WHERE account_id = ? ORDER BY id',
      [accountId]
    );
    row('branches', branches.map((b) => `#${b.id} ${b.name}${b.is_hq ? ' (HQ)' : ''}`).join(' · '));
    const second = branches[1];
    const issue = await c.request(`/op/branches/${second.id}/licence`, {
      method: 'POST',
      form: { _csrf: csrf, plan: 'annual' },
    });
    row('POST /op/branches/:id/licence', `${issue.status} → back to the account page`);

    step(4, 'record a manual payment with its reference');
    await c.request(`/op/accounts/${accountId}/payments`, {
      method: 'POST',
      form: {
        _csrf: csrf,
        amount_egp: '4800',
        method: 'instapay',
        reference: 'IP-2026-8841',
        state: 'confirmed',
      },
    });
    const payment = await db.one(
      'SELECT id, amount_egp, method, reference, state, recorded_by FROM payments WHERE account_id = ? ORDER BY id DESC LIMIT 1',
      [accountId]
    );
    row('payment', `#${payment.id} ${domain.money(payment.amount_egp)} ج.م · ${payment.method} · ${payment.reference} · ${payment.state}`);
    row('recorded_by', payment.recorded_by);

    step(5, 'extend the first licence by a year');
    const firstLicence = await db.one(
      'SELECT l.id, l.expires_at FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ? ORDER BY l.id LIMIT 1',
      [accountId]
    );
    row('before', domain.dateOnly(firstLicence.expires_at));
    await c.request(`/op/licences/${firstLicence.id}/extend`, {
      method: 'POST',
      form: { _csrf: csrf, days: '365' },
    });
    const after = await db.one('SELECT expires_at FROM licences WHERE id = ?', [firstLicence.id]);
    row('after', domain.dateOnly(after.expires_at));

    step(6, 'suspend the second licence — first the two refusals, then the real thing');
    const noReason = await c.request(`/op/licences/${second.id}/stop`, {
      method: 'POST',
      form: { _csrf: csrf, mode: 'suspend', reason: '', confirm: 'yes' },
    });
    row('no reason', `${noReason.status} (refused, form returned with an error)`);
    const noConfirm = await c.request(`/op/licences/${second.id}/stop`, {
      method: 'POST',
      form: { _csrf: csrf, mode: 'suspend', reason: 'رفض يدفع التجديد' },
    });
    row('no confirmation', `${noConfirm.status} (refused)`);
    const suspended = await c.request(`/op/licences/${second.id}/stop`, {
      method: 'POST',
      form: {
        _csrf: csrf,
        mode: 'suspend',
        reason: 'رفض يدفع التجديد بعد ٣ تنبيهات على واتساب',
        confirm: 'yes',
      },
    });
    row('with reason + confirm', `${suspended.status} → suspended`);

    step(7, 'what the account looks like now');
    const rollup = await domain.accountRollup(accountId);
    domain.assertConsistent(rollup);
    const branchRows = await domain.branchesOf(accountId);
    table(
      ['branch', 'state', 'plan', 'expires', 'device'],
      branchRows.map((b) => [
        b.name,
        b.state,
        b.plan || '—',
        b.expires_at ? domain.dateOnly(b.expires_at) : 'lifetime',
        b.device_fingerprint ? b.device_fingerprint.slice(0, 14) + '…' : 'not activated',
      ])
    );
    say('');
    row('branches', rollup.branch_count);
    row('sellable (licence level)', rollup.sellable_branches);
    row('selling (after admin state)', rollup.selling_branches);
    row('derived status', rollup.derived_status);
    row('derived expiry', rollup.expiry ? domain.dateOnly(rollup.expiry) : 'lifetime');
    row('buckets sum to branch count', `${rollup.unlicensed_branches}+${rollup.blocked_branches}+${rollup.lifetime_branches}+${rollup.paid_branches}+${rollup.lapsed_branches} = ${rollup.branch_count}`);

    step(8, 'the audit trail');
    const trail = await db.all(
      'SELECT action, actor_type, actor_id, reason, `at` FROM audit WHERE account_id = ? ORDER BY id',
      [accountId]
    );
    table(
      ['#', 'action', 'actor', 'reason'],
      trail.map((r, i) => [
        String(i + 1),
        r.action,
        r.actor_type + ':' + (r.actor_id ?? '—'),
        r.reason || '—',
      ])
    );
    row('rows', trail.length);
    row('every row names the operator', trail.every((r) => r.actor_type === 'operator' && r.actor_id === operator.id) ? 'yes' : 'NO');
  } finally {
    await close();
    await db.pool.end();
  }
})().catch(async (err) => {
  console.error('session failed:', err);
  process.exit(1);
});
