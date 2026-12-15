'use strict';
// Asset fingerprints.
//
// The bug this guards: stylesheets were served with a seven-day cache and no
// version in the URL, so a browser that had visited before a deploy kept the
// old CSS for a week. It happened — the rebuilt panel looked old on the live
// site while the HTML was already new.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const assets = require('../src/assets');

const PASS = 'OperatorPass!1';

test.before(async () => {
  await h.freshDb();
});
test.after(async () => {
  await h.close();
});

async function signedIn(base) {
  await h.db.q('DELETE FROM sessions');
  const hash = await h.auth.hashPassword(PASS);
  const existing = await h.db.one('SELECT id FROM operators WHERE username = ?', ['owner']);
  if (existing) {
    await h.db.q('UPDATE operators SET pass_hash = ?, disabled = 0 WHERE id = ?', [hash, existing.id]);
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

test('P23.1 the landing page asks for versioned stylesheets and script', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    const app = assets.versionOf('app.css');
    const landing = assets.versionOf('landing.css');
    const script = assets.versionOf('app.js');

    assert.match(app, /^[a-f0-9]{10}$/, 'the version is a short content hash');
    assert.ok(html.includes(`/assets/app.css?v=${app}`), 'app.css carries its hash');
    assert.ok(html.includes(`/assets/landing.css?v=${landing}`), 'landing.css carries its hash');
    assert.ok(html.includes(`/assets/app.js?v=${script}`), 'app.js carries its hash');
    assert.ok(!html.includes('href="/assets/app.css"'), 'no unversioned stylesheet link is left');
  });
});

test('P23.2 the panels use the same versioned stylesheet', async () => {
  await h.withServer(async (base) => {
    const { c } = await signedIn(base);
    const editor = await c.req('/op/content');
    assert.equal(editor.status, 200);
    assert.ok(
      editor.text.includes(`/assets/app.css?v=${assets.versionOf('app.css')}`),
      'the panel gets the fingerprinted URL too'
    );
  });
});

test('P23.3 the fingerprinted URL still serves the file', async () => {
  await h.withServer(async (base) => {
    const res = await fetch(`${base}/assets/app.css?v=${assets.versionOf('app.css')}`);
    assert.equal(res.status, 200, 'a query string does not break static serving');
    const body = await res.text();
    assert.ok(body.length > 1000, 'and the stylesheet is really there');
    assert.match(res.headers.get('cache-control') || '', /max-age=/, 'still cacheable');
  });
});

test('P23.4 different files get different versions', async () => {
  const seen = new Set([assets.versionOf('app.css'), assets.versionOf('landing.css'), assets.versionOf('app.js')]);
  assert.equal(seen.size, 3, 'three files, three fingerprints');
});
