'use strict';
// S3 — the operator panel. The acceptance test is the audit trail: every action
// must leave a row naming the operator, and the destructive ones must refuse to
// happen without a confirmation and a reason.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

let op;

test.before(async () => {
  await h.freshDb();
  op = await h.createOperator('owner', 'OperatorPass!1');
});
test.after(async () => {
  await h.close();
});

test('S3.1 a scripted operator session: create, issue, pay, extend, suspend — all audited', async () => {
  await h.withServer(async (base) => {
    const c = h.client(base);

    // 1. Sign in.
    const login = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'owner', password: 'OperatorPass!1', next: '/op' },
    });
    assert.equal(login.status, 302);
    assert.equal(login.location, '/op');

    const list = await c.req('/op');
    assert.equal(list.status, 200);
    assert.match(list.text, /الحسابات/);

    // 2. Create an account (this also issues its first licence).
    const form = await c.req('/op/accounts/new');
    const csrf = c.csrf(form.text);
    assert.ok(csrf, 'the new-account form must carry a CSRF token');

    const created = await c.req('/op/accounts', {
      method: 'POST',
      form: {
        _csrf: csrf,
        shop_name: 'كافيه النخلة',
        owner_name: 'أحمد سيد',
        whatsapp: '01012345678',
        governorate: 'القاهرة',
        plan: 'trial',
        branch_name: 'الفرع الرئيسي',
      },
    });
    // Creation renders the account page with the issued key card (200),
    // it no longer redirects with the key in the URL.
    assert.equal(created.status, 200);
    const accountId = Number(/حساب #(\d+)/.exec(created.text)[1]);
    const issuedKey = /(TMO(?:-[0-9A-Z]{4}){5})/.exec(created.text)[1];
    assert.match(issuedKey, /^TMO(-[0-9A-Z]{4}){5}$/);

    // 3. Add a second branch and issue it a licence.
    const addBranch = await c.req(`/op/accounts/${accountId}/branches`, {
      method: 'POST',
      form: { _csrf: csrf, name: 'فرع المعادي' },
    });
    assert.equal(addBranch.status, 302);

    const branches = await h.db.all('SELECT id, name FROM branches WHERE account_id = ? ORDER BY id', [accountId]);
    assert.equal(branches.length, 2);

    const issue = await c.req(`/op/branches/${branches[1].id}/licence`, {
      method: 'POST',
      form: { _csrf: csrf, plan: 'annual' },
    });
    // Issuing renders the account page with the new key card, like creation.
    assert.equal(issue.status, 200);
    assert.match(issue.text, /TMO(?:-[0-9A-Z]{4}){5}/);

    // 4. Record a manual payment with its reference.
    const pay = await c.req(`/op/accounts/${accountId}/payments`, {
      method: 'POST',
      form: { _csrf: csrf, amount_egp: '4800', method: 'instapay', reference: 'IP-9931', state: 'confirmed', plan: 'annual', branch_id: String(branches[0].id) },
    });
    assert.equal(pay.status, 302);

    // 5. Extend the first licence by a year.
    const firstLicence = await h.db.one(
      'SELECT l.id, l.expires_at FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ? ORDER BY l.id LIMIT 1',
      [accountId]
    );
    const extend = await c.req(`/op/licences/${firstLicence.id}/extend`, {
      method: 'POST',
      form: { _csrf: csrf, days: '365' },
    });
    assert.equal(extend.status, 302);
    const extended = await h.db.one('SELECT expires_at FROM licences WHERE id = ?', [firstLicence.id]);
    assert.ok(
      new Date(extended.expires_at) > new Date(firstLicence.expires_at),
      'the expiry must move forward'
    );

    // 6. Suspension without a reason must be refused, with the form back.
    const confirmPage = await c.req(`/op/licences/${firstLicence.id}/stop?mode=suspend`);
    assert.equal(confirmPage.status, 200);
    assert.match(confirmPage.text, /السبب/);

    const noReason = await c.req(`/op/licences/${firstLicence.id}/stop`, {
      method: 'POST',
      form: { _csrf: csrf, mode: 'suspend', reason: '', confirm: 'yes' },
    });
    assert.equal(noReason.status, 422, 'an empty reason must not suspend anything');

    const noConfirm = await c.req(`/op/licences/${firstLicence.id}/stop`, {
      method: 'POST',
      form: { _csrf: csrf, mode: 'suspend', reason: 'رفض يدفع بعد ٣ تنبيهات' },
    });
    assert.equal(noConfirm.status, 422, 'the confirmation checkbox is required');

    const suspended = await c.req(`/op/licences/${firstLicence.id}/stop`, {
      method: 'POST',
      form: {
        _csrf: csrf,
        mode: 'suspend',
        reason: 'رفض يدفع بعد ٣ تنبيهات',
        confirm: 'yes',
      },
    });
    assert.equal(suspended.status, 302);

    const licenceRow = await h.db.one('SELECT status FROM licences WHERE id = ?', [firstLicence.id]);
    assert.equal(licenceRow.status, 'suspended');

    // 7. The audit trail.
    const trail = await h.db.all(
      'SELECT action, actor_type, actor_id, reason, detail FROM audit WHERE account_id = ? ORDER BY id',
      [accountId]
    );
    const actions = trail.map((r) => r.action);
    for (const expected of [
      'account.created',
      'licence.issued',
      'branch.created',
      'payment.recorded',
      'licence.extended',
      'licence.suspended',
    ]) {
      assert.ok(actions.includes(expected), `missing audit action: ${expected} (got ${actions.join(', ')})`);
    }
    for (const row of trail) {
      assert.equal(row.actor_type, 'operator');
      assert.equal(row.actor_id, op.id, `audit row ${row.action} must name the operator`);
    }
    const suspension = trail.find((r) => r.action === 'licence.suspended');
    assert.equal(suspension.reason, 'رفض يدفع بعد ٣ تنبيهات');

    // 8. Reactivation is also audited.
    const reactivate = await c.req(`/op/licences/${firstLicence.id}/reactivate`, {
      method: 'POST',
      form: { _csrf: csrf },
    });
    assert.equal(reactivate.status, 302);
    const reactivated = await h.db.one(
      "SELECT COUNT(*) AS n FROM audit WHERE account_id = ? AND action = 'licence.reactivated'",
      [accountId]
    );
    assert.equal(Number(reactivated.n), 1);
  });
});

test('S3.2 re-keying a replaced PC clears the fingerprint and records why', async () => {
  await h.withServer(async (base) => {
    const c = h.client(base);
    await c.req('/op/login', {
      method: 'POST',
      form: { username: 'owner', password: 'OperatorPass!1' },
    });
    const csrf = c.csrf((await c.req('/op/accounts/new')).text);

    const accountId = await h.seedAccount({
      shopName: 'جهاز جديد',
      branches: [{ name: 'أ', expiresInDays: 60 }],
    });
    const licence = await h.db.one(
      'SELECT l.id FROM licences l JOIN branches b ON b.id = l.branch_id WHERE b.account_id = ?',
      [accountId]
    );
    await h.db.q('UPDATE licences SET device_fingerprint = ?, activated_at = ? WHERE id = ?', [
      'fp-old-machine',
      new Date(),
      licence.id,
    ]);

    const bad = await c.req(`/op/licences/${licence.id}/rekey`, {
      method: 'POST',
      form: { _csrf: csrf, reason: 'x' },
    });
    assert.equal(bad.status, 422);

    const ok = await c.req(`/op/licences/${licence.id}/rekey`, {
      method: 'POST',
      form: { _csrf: csrf, reason: 'الجهاز اتغير بعد الصيانة' },
    });
    assert.equal(ok.status, 302);

    const row = await h.db.one('SELECT device_fingerprint, activated_at FROM licences WHERE id = ?', [licence.id]);
    assert.equal(row.device_fingerprint, null);
    assert.equal(row.activated_at, null);

    const auditRow = await h.db.one(
      "SELECT detail, reason FROM audit WHERE action = 'licence.rekeyed' AND account_id = ?",
      [accountId]
    );
    assert.equal(auditRow.reason, 'الجهاز اتغير بعد الصيانة');
    assert.equal(auditRow.detail.old_fingerprint, 'fp-old-machine');
  });
});

test('S3.3 a refund is refused outside the 30-day window and recorded inside it', async () => {
  await h.withServer(async (base) => {
    const c = h.client(base);
    await c.req('/op/login', {
      method: 'POST',
      form: { username: 'owner', password: 'OperatorPass!1' },
    });
    const csrf = c.csrf((await c.req('/op/accounts/new')).text);

    const accountId = await h.seedAccount({ shopName: 'استرداد', branches: [{ name: 'أ', expiresInDays: 10 }] });
    const recent = await h.db.q(
      'INSERT INTO payments (account_id, amount_egp, method, reference, received_at, recorded_by, state) VALUES (?,?,?,?,?,?,?)',
      [accountId, 4800, 'instapay', 'IP-1', new Date(), 'operator:owner', 'confirmed']
    );
    const old = await h.db.q(
      'INSERT INTO payments (account_id, amount_egp, method, reference, received_at, recorded_by, state) VALUES (?,?,?,?,?,?,?)',
      [accountId, 4800, 'instapay', 'IP-0', h.domain.addDays(new Date(), -40), 'operator:owner', 'confirmed']
    );

    const latePage = await c.req(`/op/payments/${old.insertId}/refund`);
    assert.equal(latePage.status, 200);
    assert.match(latePage.text, /مش متاح/, 'the page must say the window has passed');

    const late = await c.req(`/op/payments/${old.insertId}/refund`, {
      method: 'POST',
      form: { _csrf: csrf, reason: 'طلب استرداد متأخر', confirm: 'yes' },
    });
    assert.equal(late.status, 422);

    const okRefund = await c.req(`/op/payments/${recent.insertId}/refund`, {
      method: 'POST',
      form: { _csrf: csrf, reason: 'الترخيص ما اشتغلش على الجهاز', confirm: 'yes' },
    });
    assert.equal(okRefund.status, 302);

    const paid = await h.db.one('SELECT state FROM payments WHERE id = ?', [recent.insertId]);
    assert.equal(paid.state, 'refunded');
    const untouched = await h.db.one('SELECT state FROM payments WHERE id = ?', [old.insertId]);
    assert.equal(untouched.state, 'confirmed');
  });
});

test('S3.3b refund age: MySQL DATETIME rounding must not make a payment -1 days old', () => {
  // DATETIME is second-precision: MariaDB truncates fractional seconds,
  // MySQL 8.4 rounds them, so a payment recorded "now" can read back up
  // to half a second in the future on MySQL. That is age 0, not -1.
  const now = new Date('2026-12-18T04:06:41.000Z');
  assert.equal(h.domain.refundAgeDays(new Date(now.getTime() + 500), now), 0);
  assert.equal(h.domain.refundAgeDays(new Date(now.getTime() + 1999), now), 0);
  // A genuinely future-dated payment stays negative (still refused).
  assert.ok(h.domain.refundAgeDays(new Date(now.getTime() + 86400000), now) < 0);
  assert.equal(h.domain.refundAgeDays(now, now), 0);
  assert.equal(h.domain.refundAgeDays(new Date(now.getTime() - 30 * 86400000), now), 30);
  assert.equal(h.domain.refundAgeDays(new Date(now.getTime() - 31 * 86400000), now), 31);
});

test('S3.4 the operator panel is closed to anyone without a session', async () => {
  await h.withServer(async (base) => {
    const c = h.client(base);
    const res = await c.req('/op');
    assert.equal(res.status, 302);
    assert.match(res.location, /^\/op\/login/);

    const bad = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'owner', password: 'wrong-password' },
    });
    assert.equal(bad.status, 401);
  });
});

test('S3.5 a POST without a CSRF token is refused', async () => {
  await h.withServer(async (base) => {
    const c = h.client(base);
    await c.req('/op/login', {
      method: 'POST',
      form: { username: 'owner', password: 'OperatorPass!1' },
    });
    const res = await c.req('/op/accounts', {
      method: 'POST',
      form: { shop_name: 'بدون توكن', owner_name: 'x', whatsapp: '01011112222', plan: 'trial' },
    });
    assert.equal(res.status, 400);
  });
});
