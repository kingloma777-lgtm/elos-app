'use strict';
// Dashboard + payment-application unit tests. No MariaDB: pure computation
// plus a fake connection that honours the CAS semantics the SQL expresses.
process.env.NODE_ENV = 'test';
const test = require('node:test');
const assert = require('node:assert/strict');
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
const plans = require('../src/plans');
const nav = require('../src/nav');

const NOW = new Date('2026-12-15T12:00:00Z');
const DAY = 86400000;

// --- pure application math -------------------------------------------------
test('annual extends from future expiry, not from today', () => {
  const licence = { plan: 'annual', status: 'active', started_at: new Date(NOW - 100 * DAY), expires_at: new Date(NOW.getTime() + 50 * DAY) };
  const r = domain.computePaymentApplication({ plan: 'annual', licence, now: NOW });
  assert.equal(r.action, 'extended_annual');
  assert.equal(r.set.expires_at.getTime(), NOW.getTime() + 415 * DAY);
  assert.equal(r.set.status, 'active');
});

test('annual on lapsed licence extends from today and reactivates', () => {
  const licence = { plan: 'annual', status: 'expired', started_at: new Date(NOW - 400 * DAY), expires_at: new Date(NOW - 10 * DAY) };
  const r = domain.computePaymentApplication({ plan: 'annual', licence, now: NOW });
  assert.equal(r.set.expires_at.getTime(), NOW.getTime() + 365 * DAY);
  assert.equal(r.set.status, 'active');
});

test('annual converts a trial (started today, full year)', () => {
  const licence = { plan: 'trial', status: 'active', started_at: new Date(NOW - 3 * DAY), expires_at: new Date(NOW.getTime() + 4 * DAY) };
  const r = domain.computePaymentApplication({ plan: 'annual', licence, now: NOW });
  assert.equal(r.action, 'converted_to_annual');
  assert.equal(r.set.plan, 'annual');
  assert.equal(r.set.expires_at.getTime(), NOW.getTime() + 365 * DAY);
  assert.equal(r.prev.plan, 'trial');
});

test('lifetime converts and clears expiry; second lifetime is a flagged no-op', () => {
  const licence = { plan: 'annual', status: 'active', started_at: NOW, expires_at: new Date(NOW.getTime() + 10 * DAY) };
  const r = domain.computePaymentApplication({ plan: 'lifetime', licence, now: NOW });
  assert.equal(r.set.plan, 'lifetime');
  assert.equal(r.set.expires_at, null);
  assert.equal(r.set.update_entitlement_until.getTime(), NOW.getTime() + 365 * DAY);
  const again = domain.computePaymentApplication({ plan: 'lifetime', licence: { ...licence, plan: 'lifetime', expires_at: null }, now: NOW });
  assert.equal(again.kind, 'none');
  assert.equal(again.action, 'already_lifetime');
});

test('annual payment on lifetime / suspended / missing licence is refused', () => {
  assert.throws(
    () => domain.computePaymentApplication({ plan: 'annual', licence: { plan: 'lifetime', status: 'active', expires_at: null }, now: NOW }),
    (e) => e.code === 'PAYMENT_PLAN_CONFLICT'
  );
  assert.throws(
    () => domain.computePaymentApplication({ plan: 'annual', licence: { plan: 'annual', status: 'suspended', expires_at: NOW }, now: NOW }),
    (e) => e.code === 'LICENCE_NOT_EXTENDABLE'
  );
  assert.throws(
    () => domain.computePaymentApplication({ plan: 'annual', licence: null, now: NOW }),
    (e) => e.code === 'LICENCE_MISSING'
  );
  assert.throws(
    () => domain.computePaymentApplication({ plan: 'weekly', licence: {}, now: NOW }),
    (e) => e.code === 'PLAN_UNKNOWN'
  );
});

test('addon creates then extends from live expiry', () => {
  const created = domain.computePaymentApplication({ plan: 'addon:mobile_seat', addon: null, now: NOW });
  assert.equal(created.action, 'addon_created');
  assert.equal(created.set.expires_at.getTime(), NOW.getTime() + 365 * DAY);
  const live = { kind: 'mobile_seat', seats: 2, status: 'active', expires_at: new Date(NOW.getTime() + 30 * DAY) };
  const extended = domain.computePaymentApplication({ plan: 'addon:mobile_seat', addon: live, now: NOW });
  assert.equal(extended.action, 'addon_extended');
  assert.equal(extended.set.expires_at.getTime(), NOW.getTime() + 395 * DAY);
  assert.equal(extended.set.seats, 2);
});

// --- refund reversal math --------------------------------------------------
test('refund of untouched annual conversion restores the trial snapshot', () => {
  const licence = { plan: 'annual', status: 'active', started_at: NOW, expires_at: new Date(NOW.getTime() + 365 * DAY) };
  const applied = {
    days: 365,
    expires_at: licence.expires_at.toISOString(),
    prev: { plan: 'trial', status: 'active', started_at: new Date(NOW - 3 * DAY).toISOString(), expires_at: new Date(NOW.getTime() + 4 * DAY).toISOString() },
  };
  const r = domain.computeRefundReversal({ plan: 'annual', licence, applied, now: NOW });
  assert.equal(r.action, 'restored_snapshot');
  assert.equal(r.set.plan, 'trial');
  assert.equal(r.set.expires_at.getTime(), NOW.getTime() + 4 * DAY);
});

test('refund with later stacked extension subtracts only its own span', () => {
  const licence = { plan: 'annual', status: 'active', started_at: NOW, expires_at: new Date(NOW.getTime() + 730 * DAY) };
  const applied = { days: 365, expires_at: new Date(NOW.getTime() + 365 * DAY).toISOString(), prev: { plan: 'annual' } };
  const r = domain.computeRefundReversal({ plan: 'annual', licence, applied, now: NOW });
  assert.equal(r.action, 'annual_reversed');
  assert.equal(r.set.expires_at.getTime(), NOW.getTime() + 365 * DAY);
  assert.equal(r.set.status, 'active');
});

test('refund of lifetime restores previous plan/expiry; expired if past', () => {
  const licence = { plan: 'lifetime', status: 'active', started_at: NOW, expires_at: null };
  const applied = {
    days: null, expires_at: null,
    prev: { plan: 'annual', started_at: new Date(NOW - 300 * DAY).toISOString(), expires_at: new Date(NOW - DAY).toISOString() },
  };
  const r = domain.computeRefundReversal({ plan: 'lifetime', licence, applied, now: NOW });
  assert.equal(r.action, 'lifetime_reversed');
  assert.equal(r.set.plan, 'annual');
  assert.equal(r.set.status, 'expired');
});

test('refund without applied record or after upgrade is manual review', () => {
  const licence = { plan: 'annual', status: 'active', expires_at: new Date(NOW.getTime() + 10 * DAY) };
  assert.equal(domain.computeRefundReversal({ plan: 'annual', licence, applied: null, now: NOW }).manual, true);
  const upgraded = { plan: 'lifetime', status: 'active', expires_at: null };
  const applied = { days: 365, expires_at: new Date(NOW.getTime() + 365 * DAY).toISOString(), prev: {} };
  assert.equal(domain.computeRefundReversal({ plan: 'annual', licence: upgraded, applied, now: NOW }).manual, true);
});

// --- plan parsing / options ------------------------------------------------
test('parsePaymentPlan prefers column, falls back to legacy note', () => {
  assert.equal(domain.parsePaymentPlan({ plan: 'lifetime', note: 'خطة annual' }), 'lifetime');
  assert.equal(domain.parsePaymentPlan({ plan: null, note: 'خطة annual لفرع الرئيسي' }), 'annual');
  assert.equal(domain.parsePaymentPlan({ note: 'خطة addon:mobile_seat' }), 'addon:mobile_seat');
  assert.equal(domain.parsePaymentPlan({ note: 'دفعة' }), null);
  assert.equal(domain.isPaymentPlan('addon:nope'), false);
});

test('paymentOptions come from charged prices; labels resolve', () => {
  // Merchant-facing options exclude the not-yet-live addon; operator view
  // (includeAddons) still lists it for legacy/manual records.
  assert.deepEqual(plans.paymentOptions().map((o) => o.key), ['annual', 'lifetime']);
  const opts = plans.paymentOptions({ includeAddons: true });
  assert.deepEqual(opts.map((o) => o.key), ['annual', 'lifetime', 'addon:mobile_seat']);
  assert.ok(opts.every((o) => o.amountEgp > 0));
  assert.equal(plans.planLabelAr('addon:mobile_seat'), opts[2].label_ar);
  assert.equal(plans.planLabelAr(null), 'غير محددة');
});

// --- filters / pagination --------------------------------------------------
test('filter builders bind params and reject junk values', () => {
  const a = domain.buildAccountFilter({ search: 'a%b', status: 'active', plan: 'bogus' });
  assert.equal(a.where.length, 2);
  assert.ok(a.params[0].includes('a\\%b'));
  const p = domain.buildPaymentFilter({ state: 'pending', plan: 'annual', planColumn: true });
  assert.ok(p.where.join(' ').includes('p.plan = ?'));
  const p2 = domain.buildPaymentFilter({ plan: 'annual', planColumn: false });
  assert.ok(!p2.where.join(' ').includes('p.plan'));
  const au = domain.buildAuditFilter({ action: 'x; DROP', accountId: '12' });
  assert.equal(au.where.length, 1);
  assert.deepEqual(au.params, [12]);
  const l = domain.buildLicenceFilter({ expiringDays: '30' });
  assert.deepEqual(l.params, [30]);
});

test('pagination clamps page and per-page', () => {
  assert.deepEqual(domain.pagination({ page: 99, perPage: 25, total: 60 }), { page: 3, perPage: 25, pages: 3, total: 60, offset: 50 });
  assert.equal(domain.pagination({ page: -1, perPage: 10000, total: 0 }).perPage, 100);
  assert.equal(domain.pagination({}).pages, 1);
});

test('sanitizeHubRow strips blob/secret columns', () => {
  const out = domain.sanitizeHubRow({ id: 1, status: 'ok', data: 'x', token: 'y', size_bytes: 5 });
  assert.deepEqual(out, { id: 1, status: 'ok', size_bytes: 5 });
});

test('nav lists the dashboard pages for both panels', () => {
  const op = nav.op.map((i) => i.href);
  for (const href of ['/op', '/op/accounts', '/op/payments', '/op/licences', '/op/leads', '/op/content', '/op/audit', '/op/operators', '/op/diagnostics']) {
    assert.ok(op.includes(href), href);
  }
  const m = nav.merchant.map((i) => i.href);
  for (const href of ['/m', '/m/renew', '/m/history', '/m/backups', '/m/downloads', '/m/support', '/m/password']) {
    assert.ok(m.includes(href), href);
  }
});

// --- CAS apply/refund against a fake connection ----------------------------
function fakeConn(state) {
  return {
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, ' ');
      if (s.includes("UPDATE payments SET state = 'confirmed'")) {
        if (state.payment.state !== 'pending') return [{ affectedRows: 0 }];
        state.payment.state = 'confirmed';
        return [{ affectedRows: 1 }];
      }
      if (s.includes("UPDATE payments SET state = 'refunded'")) {
        if (state.payment.state !== 'confirmed') return [{ affectedRows: 0 }];
        state.payment.state = 'refunded';
        return [{ affectedRows: 1 }];
      }
      if (s.includes('FROM licences l JOIN branches')) return [[state.licence ? { ...state.licence } : undefined].filter(Boolean)];
      if (s.includes('UPDATE licences SET plan')) {
        Object.assign(state.licence, {
          plan: params[0], started_at: params[1], expires_at: params[2],
          update_entitlement_until: params[3], status: params[4],
        });
        return [{ affectedRows: 1 }];
      }
      if (s.includes('UPDATE accounts SET plan')) { state.accountPlan = params[0] === 'lifetime' || params[0] === 'annual' ? params[0] : state.accountPlan; return [{ affectedRows: 1 }]; }
      if (s.includes('FROM addons')) return [[state.addon].filter(Boolean)];
      if (s.includes('INSERT INTO addons')) {
        state.addon = { id: 9, account_id: params[0], kind: params[1], seats: params[2], expires_at: params[3], status: params[4] };
        return [{ insertId: 9 }];
      }
      if (s.includes('UPDATE addons')) { state.addon.expires_at = params[0]; state.addon.status = params[1]; return [{ affectedRows: 1 }]; }
      if (s.includes('FROM audit')) return [state.audit.filter((a) => a.action === 'payment.confirmed').map((a) => ({ detail: JSON.stringify(a.detail) }))];
      if (s.includes('INSERT INTO audit')) {
        state.audit.push({ action: params[3], detail: params[4] ? JSON.parse(params[4]) : null });
        return [{ insertId: state.audit.length }];
      }
      if (s.includes('information_schema')) return [state.planColumn ? [{ COLUMN_NAME: 'plan' }] : []];
      if (s.includes('INSERT INTO payments')) {
        state.insertedPayment = { sql: s, params };
        return [{ insertId: 42 }];
      }
      throw new Error('fakeConn: unexpected SQL: ' + s);
    },
  };
}

test('confirm applies extension once; double-confirm is a no-op', async () => {
  const state = {
    payment: { id: 7, account_id: 3, branch_id: 5, amount_egp: 4800, plan: 'annual', state: 'pending' },
    licence: { id: 11, branch_id: 5, plan: 'trial', status: 'active', started_at: new Date(NOW - 2 * DAY), expires_at: new Date(NOW.getTime() + 5 * DAY) },
    audit: [],
  };
  const conn = fakeConn(state);
  const first = await domain.applyPayment(conn, state.payment, { actorId: 1, now: NOW });
  assert.equal(first.applied, true);
  assert.equal(first.convertedTrial, true);
  assert.equal(state.licence.plan, 'annual');
  assert.equal(state.licence.expires_at.getTime(), NOW.getTime() + 365 * DAY);
  assert.equal(state.audit.filter((a) => a.action === 'payment.confirmed').length, 1);

  const second = await domain.applyPayment(conn, state.payment, { actorId: 1, now: NOW });
  assert.equal(second.already, true);
  assert.equal(state.licence.expires_at.getTime(), NOW.getTime() + 365 * DAY, 'no double extension');
  assert.equal(state.audit.filter((a) => a.action === 'payment.confirmed').length, 1, 'no duplicate audit');
});

test('refund reverses the applied conversion; double-refund is a no-op', async () => {
  const state = {
    payment: { id: 7, account_id: 3, branch_id: 5, amount_egp: 4800, plan: 'annual', state: 'pending' },
    licence: { id: 11, branch_id: 5, plan: 'trial', status: 'active', started_at: new Date(NOW - 2 * DAY), expires_at: new Date(NOW.getTime() + 5 * DAY) },
    audit: [],
  };
  const conn = fakeConn(state);
  await domain.applyPayment(conn, state.payment, { actorId: 1, now: NOW });
  const refund = await domain.reversePayment(conn, state.payment, { actorId: 1, reason: 'طلب استرداد', now: NOW });
  assert.equal(refund.reversed, true);
  assert.equal(state.licence.plan, 'trial');
  assert.equal(state.licence.expires_at.getTime(), NOW.getTime() + 5 * DAY);
  const again = await domain.reversePayment(conn, state.payment, { actorId: 1, now: NOW });
  assert.equal(again.already, true);
});

test('confirm of plan-less legacy payment confirms money, flags plan_missing', async () => {
  const state = {
    payment: { id: 8, account_id: 3, branch_id: null, amount_egp: 100, plan: null, note: 'دفعة قديمة', state: 'pending' },
    licence: null,
    audit: [],
  };
  const out = await domain.applyPayment(fakeConn(state), state.payment, { actorId: 1, now: NOW });
  assert.equal(out.planMissing, true);
  assert.equal(state.payment.state, 'confirmed');
  assert.equal(state.audit[0].detail.plan_missing, true);
});

test('insertPayment tolerates missing plan column via note encoding', async () => {
  domain.resetPlanColumnCache();
  const state = { payment: {}, audit: [], planColumn: false };
  const id = await domain.insertPayment(fakeConn(state), {
    accountId: 3, branchId: 5, amount: 4800, method: 'instapay', reference: 'R1',
    recordedBy: 'merchant:3', plan: 'annual', note: 'خطة annual لفرع الرئيسي',
  });
  assert.equal(id, 42);
  assert.ok(!state.insertedPayment.sql.includes(', plan)'), 'no plan column in INSERT');
  assert.ok(String(state.insertedPayment.params.at(-1)).includes('annual'));

  domain.resetPlanColumnCache();
  const state2 = { payment: {}, audit: [], planColumn: true };
  await domain.insertPayment(fakeConn(state2), {
    accountId: 3, amount: 13500, method: 'bank', reference: 'R2',
    recordedBy: 'operator:owner', plan: 'lifetime',
  });
  assert.ok(state2.insertedPayment.sql.includes('plan'));
  assert.equal(state2.insertedPayment.params.at(-1), 'lifetime');
  domain.resetPlanColumnCache();
});
