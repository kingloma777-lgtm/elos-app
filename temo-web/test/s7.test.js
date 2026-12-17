'use strict';
// S7 — the operator's door: throttling that grows, and a second factor that is
// built from node:crypto alone.
//
// Five tests, one per claim the phase makes:
//   1. a per-address ceiling that locks and says how long
//   2. a per-username ceiling that locks one name without touching another
//   3. a lockout that grows with each further failure, and stops growing at 15m
//   4. enrolment that shows a secret and an otpauth URI, and refuses to confirm
//      on a wrong code
//   5. a confirmed factor that the password alone cannot satisfy, with recovery
//      codes that are single use
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const totp = require('../src/totp');
const throttle = require('../src/login-throttle');

const PASSWORD = 'OperatorPass!1';

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

// Every test starts from a clean slate: they all arrive from 127.0.0.1, so a
// leftover bucket from the previous test would be the test's own fault, not the
// product's.
async function resetThrottle() {
  await h.db.q('DELETE FROM login_throttle');
}

test('S7.1 ten failures from one address lock the address, and the 429 says for how long', async () => {
  await resetThrottle();
  await h.withServer(async (base) => {
    const c = h.client(base);

    // Failures one to nine are plain refusals; the tenth is the one that trips
    // the ceiling, and it is answered with the lock rather than with a 401 — the
    // person who caused it is told immediately, not on their next try.
    for (let i = 1; i <= 9; i += 1) {
      const res = await c.req('/op/login', {
        method: 'POST',
        form: { username: 'ghost' + i, password: 'wrong-password' },
      });
      assert.equal(res.status, 401, `attempt ${i} is a plain refusal, not yet a lock`);
    }

    const blocked = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'ghost10', password: 'wrong-password' },
    });
    assert.equal(blocked.status, 429);
    assert.ok(blocked.headers.get('retry-after'), 'a 429 must carry Retry-After');
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    // The body has to tell a human how long, not just say "no".
    assert.match(blocked.text, /استنى/);
    assert.match(blocked.text, /ثانية|دقيقة|دقايق/);

    // And the door stays shut for a name that was never involved.
    const after = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'someone-else', password: 'wrong-password' },
    });
    assert.equal(after.status, 429);
  });
});

test('S7.2 three failures on one username lock that name only', async () => {
  await resetThrottle();
  await h.createOperator('alice', PASSWORD);

  await h.withServer(async (base) => {
    const c = h.client(base);
    for (let i = 0; i < 3; i += 1) {
      await c.req('/op/login', { method: 'POST', form: { username: 'alice', password: 'nope-nope' } });
    }

    const locked = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'alice', password: PASSWORD },
    });
    assert.equal(locked.status, 429, 'the correct password does not open a locked name');
    assert.ok(Number(locked.headers.get('retry-after')) > 0);

    // A different name from the same address is untouched: the bucket is per
    // username, not a global counter.
    const other = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'bob', password: 'nope-nope' },
    });
    assert.equal(other.status, 401);
  });
});

test('S7.3 the lockout grows with each failure and is capped at fifteen minutes', async () => {
  // The curve itself, stated as numbers so a change to it is visible.
  assert.equal(throttle.lockSecondsFor(2, 3), 0, 'two failures do not lock');
  assert.equal(throttle.lockSecondsFor(3, 3), 30);
  assert.equal(throttle.lockSecondsFor(4, 3), 60);
  assert.equal(throttle.lockSecondsFor(5, 3), 120);
  assert.equal(throttle.lockSecondsFor(6, 3), 240);
  assert.equal(throttle.lockSecondsFor(20, 3), 900, 'capped at fifteen minutes');

  // And through the database, the second lock on the same bucket is longer.
  await resetThrottle();
  const first = await throttle.fail('user:grow', 3);
  const second = await throttle.fail('user:grow', 3);
  const third = await throttle.fail('user:grow', 3);
  assert.equal(first.locked, false);
  assert.equal(second.locked, false);
  assert.equal(third.locked, true);
  assert.equal(third.retryAfter, 30);

  const fourth = await throttle.fail('user:grow', 3);
  assert.ok(fourth.retryAfter > third.retryAfter, 'the next lock is longer than the first');
  assert.equal(fourth.retryAfter, 60);
});

test('S7.4 enrolment shows a secret and an otpauth URI, and only a correct code confirms it', async () => {
  await resetThrottle();
  const operator = await h.createOperator('enrol', PASSWORD);

  await h.withServer(async (base) => {
    const c = h.client(base);
    await c.req('/op/login', { method: 'POST', form: { username: 'enrol', password: PASSWORD } });

    const before = await c.req('/op/totp');
    assert.equal(before.status, 200);
    assert.match(before.text, /ابدأ التفعيل/);

    const csrf = c.csrf(before.text);
    assert.ok(csrf, 'the enrolment page carries a CSRF token');

    const started = await c.req('/op/totp/start', { method: 'POST', form: { _csrf: csrf, password: PASSWORD } });
    assert.equal(started.status, 302);

    const row = await h.db.one(
      'SELECT secret_b32, confirmed_at FROM operator_totp WHERE operator_id = ?',
      [operator.id]
    );
    assert.ok(row && row.secret_b32, 'a secret exists');
    assert.equal(row.confirmed_at, null, 'but it is not confirmed yet');

    const shown = await c.req('/op/totp');
    assert.match(shown.text, /otpauth:\/\/totp\//, 'the URI an authenticator scans is shown');
    assert.ok(
      shown.text.includes(totp.grouped(row.secret_b32)),
      'the secret is shown in groups a human can retype'
    );

    // A wrong code must not confirm anything.
    const valid = totp.totp(row.secret_b32);
    const wrong = valid === '000000' ? '111111' : '000000';
    const bad = await c.req('/op/totp/confirm', {
      method: 'POST',
      form: { _csrf: csrf, code: wrong },
    });
    assert.equal(bad.status, 422);
    const still = await h.db.one(
      'SELECT confirmed_at FROM operator_totp WHERE operator_id = ?',
      [operator.id]
    );
    assert.equal(still.confirmed_at, null, 'an unconfirmed secret stays unenforced');

    // The right code confirms and yields exactly ten recovery codes, hashed.
    const good = await c.req('/op/totp/confirm', {
      method: 'POST',
      form: { _csrf: csrf, code: totp.totp(row.secret_b32) },
    });
    assert.equal(good.status, 200);
    assert.match(good.text, /أكواد الاسترجاع/);

    const codes = await h.db.all(
      'SELECT code_hash FROM operator_recovery_codes WHERE operator_id = ?',
      [operator.id]
    );
    assert.equal(codes.length, 10);
    for (const code of codes) {
      assert.match(code.code_hash, /^[0-9a-f]{64}$/, 'recovery codes are stored as hashes');
    }
  });
});

test('S7.5 with the factor on, the password alone is not enough, and a recovery code works once', async () => {
  await resetThrottle();
  const operator = await h.createOperator('second', PASSWORD);

  // Enrol directly, so this test is about the login flow and not about enrolment.
  const secret = totp.generateSecret();
  await h.db.q(
    'INSERT INTO operator_totp (operator_id, secret_b32, confirmed_at, last_step, created_at) VALUES (?,?,?,NULL,?)',
    [operator.id, secret, new Date(), new Date()]
  );
  const codes = totp.generateRecoveryCodes(10);
  for (const code of codes) {
    await h.db.q(
      'INSERT INTO operator_recovery_codes (operator_id, code_hash, used_at, created_at) VALUES (?,?,NULL,?)',
      [operator.id, totp.hashRecoveryCode(code), new Date()]
    );
  }

  await h.withServer(async (base) => {
    const c = h.client(base);

    // Password accepted, but no session is handed out — only the half-way state.
    const step1 = await c.req('/op/login', {
      method: 'POST',
      form: { username: 'second', password: PASSWORD },
    });
    assert.equal(step1.status, 302);
    assert.match(step1.location, /^\/op\/login\/2fa/);

    const stillOut = await c.req('/op');
    assert.equal(stillOut.status, 302, 'a password alone does not open the panel');

    const form = await c.req('/op/login/2fa');
    assert.equal(form.status, 200);

    const wrong = await c.req('/op/login/2fa', { method: 'POST', form: { code: '000000' } });
    assert.equal(wrong.status, 401);

    const good = await c.req('/op/login/2fa', {
      method: 'POST',
      form: { code: totp.totp(secret) },
    });
    assert.equal(good.status, 302);
    assert.equal(good.location, '/op');

    // A recovery code gets in exactly once.
    const c2 = h.client(base);
    await c2.req('/op/login', { method: 'POST', form: { username: 'second', password: PASSWORD } });
    const firstUse = await c2.req('/op/login/2fa', { method: 'POST', form: { code: codes[0] } });
    assert.equal(firstUse.status, 302);

    const c3 = h.client(base);
    await c3.req('/op/login', { method: 'POST', form: { username: 'second', password: PASSWORD } });
    const secondUse = await c3.req('/op/login/2fa', { method: 'POST', form: { code: codes[0] } });
    assert.equal(secondUse.status, 401, 'the same recovery code must not work twice');
  });
});
