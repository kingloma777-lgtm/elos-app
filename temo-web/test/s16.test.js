'use strict';
// One sidebar, everywhere.
//
// The bug this guards: the operator nav was copy-pasted into twelve templates
// and the copies drifted. Only the content editor's copy linked to the content
// editor, the password page and 2FA — so /op, the page the panel opens on,
// offered no way to reach the site editor at all. It read as an old panel
// because the things the panel can now do were not in it.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const nav = require('../src/nav');

const PASS = 'OperatorPass!1';

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

async function signedIn(base) {
  await h.db.q('DELETE FROM sessions');
  const existing = await h.db.one('SELECT id FROM operators WHERE username = ?', ['owner']);
  if (existing) {
    await h.db.q('UPDATE operators SET disabled = 0 WHERE id = ?', [existing.id]);
  } else {
    await h.createOperator('owner', PASS);
  }
  const c = h.client(base);
  const login = await c.req('/op/login', {
    method: 'POST',
    form: { username: 'owner', password: PASS, next: '/op' },
  });
  assert.equal(login.status, 302, 'login must redirect');
  return { c };
}

// Every operator page that renders on its own, without an id in the URL.
const PAGES = ['/op', '/op/leads', '/op/content', '/op/releases', '/op/diagnostics', '/op/password', '/op/totp'];

test('P24.1 every operator page carries the whole sidebar', async () => {
  await h.withServer(async (base) => {
    const { c } = await signedIn(base);
    for (const path of PAGES) {
      const res = await c.req(path);
      assert.equal(res.status, 200, `${path} must render`);
      for (const item of nav.op) {
        assert.ok(res.text.includes(`href="${item.href}"`), `${path} must link to ${item.href}`);
      }
    }
  });
});

test('P24.2 the panel front page reaches the site editor', async () => {
  await h.withServer(async (base) => {
    const { c } = await signedIn(base);
    const home = await c.req('/op');
    assert.ok(home.text.includes('href="/op/content"'), '/op must offer the content editor');
    assert.ok(home.text.includes('الصفحة'), 'and name it in Arabic');
  });
});

test('P24.3 the open page is marked active, the others are not', async () => {
  await h.withServer(async (base) => {
    const { c } = await signedIn(base);
    const res = await c.req('/op/content');
    assert.match(res.text, /href="\/op\/content" class="is-active"/, 'the current item is the only active one');
    const active = res.text.match(/class="is-active"/g) || [];
    assert.equal(active.length, 1, 'exactly one active item');
  });
});

test('P24.4 the sidebar is not copied into the templates any more', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(__dirname, '..', 'src', 'views', 'op');
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.ejs')) continue;
    const body = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.ok(!/nav: \s*\[/.test(body), `${name} still carries its own copy of the sidebar`);
  }
});
