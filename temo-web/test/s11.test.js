'use strict';
// S4 — the operator can change their own password.
//
// The hole this closes: there was no route, so the password an operator was
// handed by somebody else stayed their password forever. What matters here is
// not that a form exists, but that the four rules hold: current password
// required, twelve characters, sessions rotated, an audit row written.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

const START = 'OperatorPass!1';
const NEW = 'A-longer-passphrase-19';

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

function csrfOf(html) {
  const m = html.match(/name="_csrf" value="([^"]+)"/);
  return m ? m[1] : null;
}

async function signedIn(base) {
  // Each test starts from a known state: the operator exists with START, and
  // no session from a previous test is still alive. Without this, S4.5's
  // rotation would leave the next test holding a dead cookie.
  await h.db.q('DELETE FROM sessions');
  const hash = await h.auth.hashPassword(START);
  const existing = await h.db.one('SELECT id FROM operators WHERE username = ?', ['owner']);
  if (existing) {
    await h.db.q('UPDATE operators SET pass_hash = ?, disabled = 0 WHERE id = ?', [hash, existing.id]);
  } else {
    await h.createOperator('owner', START);
  }

  const c = h.client(base);
  const login = await c.req('/op/login', {
    method: 'POST',
    form: { username: 'owner', password: START, next: '/op' },
  });
  assert.equal(login.status, 302, 'login must redirect');
  const page = await c.req('/op/password');
  assert.equal(page.status, 200, 'the page renders');
  return { c, token: csrfOf(page.text) };
}

test('S4.1 the page renders and carries a CSRF token', async () => {
  await h.withServer(async (base) => {
    const { token } = await signedIn(base);
    assert.ok(token && token.length > 10, 'csrf token present');
  });
});

test('S4.2 the current password is required — a wrong one is refused', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const res = await c.req('/op/password', {
      method: 'POST',
      form: { _csrf: token, current: 'not-the-password', next: NEW, confirm: NEW },
    });
    assert.equal(res.status, 400);

    // And nothing changed: the old password still works.
    const row = await h.db.one('SELECT pass_hash FROM operators WHERE username = ?', ['owner']);
    assert.equal(await h.auth.verifyPassword(START, row.pass_hash), true);
  });
});

test('S4.3 shorter than twelve characters is refused', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const res = await c.req('/op/password', {
      method: 'POST',
      form: { _csrf: token, current: START, next: 'short-pass1', confirm: 'short-pass1' },
    });
    assert.equal(res.status, 400);
    assert.match(res.text, /12/);
  });
});

test('S4.4 a mismatch is refused', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const res = await c.req('/op/password', {
      method: 'POST',
      form: { _csrf: token, current: START, next: NEW, confirm: NEW + 'x' },
    });
    assert.equal(res.status, 400);
  });
});

test('S4.5 success changes the hash, rotates sessions, and writes an audit row', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);
    const operator = await h.db.one('SELECT id FROM operators WHERE username = ?', ['owner']);

    const before = await h.db.q(
      'SELECT COUNT(*) AS n FROM sessions WHERE actor_type = ? AND actor_id = ?',
      ['operator', operator.id]
    );
    assert.ok(before[0].n >= 1, 'a session exists before the change');

    const res = await c.req('/op/password', {
      method: 'POST',
      form: { _csrf: token, current: START, next: NEW, confirm: NEW },
    });
    assert.equal(res.status, 200, 'success renders the page again');

    const row = await h.db.one('SELECT pass_hash FROM operators WHERE id = ?', [operator.id]);
    assert.equal(await h.auth.verifyPassword(NEW, row.pass_hash), true, 'new password works');
    assert.equal(await h.auth.verifyPassword(START, row.pass_hash), false, 'old password is dead');

    // Rotation: exactly one session survives — the fresh one.
    const after = await h.db.q(
      'SELECT COUNT(*) AS n FROM sessions WHERE actor_type = ? AND actor_id = ?',
      ['operator', operator.id]
    );
    assert.equal(after[0].n, 1, 'old sessions were revoked');

    const audit = await h.db.q(
      "SELECT action, detail FROM audit WHERE action = 'operator.password_changed' ORDER BY id DESC LIMIT 1"
    );
    assert.equal(audit.length, 1, 'an audit row was written');
    const detail = typeof audit[0].detail === 'string' ? JSON.parse(audit[0].detail) : audit[0].detail;
    assert.ok(detail.sessions_revoked >= 1, 'the audit row records what was revoked');

    // The new session still works.
    const dash = await c.req('/op');
    assert.equal(dash.status, 200, 'the rotated session is valid');
  });
});

test('S4.6 a POST without CSRF is refused', async () => {
  await h.withServer(async (base) => {
    const { c } = await signedIn(base);
    const res = await c.req('/op/password', {
      method: 'POST',
      form: { current: START, next: NEW, confirm: NEW },
    });
    assert.equal(res.status, 400);
    const row = await h.db.one('SELECT pass_hash FROM operators WHERE username = ?', ['owner']);
    assert.equal(await h.auth.verifyPassword(START, row.pass_hash), true, 'nothing changed');
  });
});
