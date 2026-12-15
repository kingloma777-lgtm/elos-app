'use strict';
// Brand assets — the three logos the panel owns.
//
// What this file has to prove:
//
//   1. Each of the three slots is uploadable from the panel and renders in the
//      place it belongs to: the wordmark in the header, the square icon as the
//      favicon and in the footer, the share card in og:image.
//   2. Uploading only touches the draft; the live page keeps the old brand
//      until publish, like every other image.
//   3. With nothing uploaded the page still has a brand: the text mark and the
//      drawn favicon. No empty <img>, no broken icon.
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const config = require('../src/config');
const siteContent = require('../src/site-content');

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
  const page = await c.req('/op/content');
  assert.equal(page.status, 200, 'the editor renders');
  return { c, token: c.csrf(page.text) };
}

function multipartBody(boundary, filename, bytes, csrf) {
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\n`),
    Buffer.from('Content-Disposition: form-data; name="_csrf"\r\n\r\n'),
    Buffer.from(String(csrf)),
    Buffer.from(`\r\n--${boundary}\r\n`),
    Buffer.from(`Content-Disposition: form-data; name="image"; filename="${filename}"\r\n`),
    Buffer.from('Content-Type: application/octet-stream\r\n\r\n'),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 '),
  Buffer.alloc(24, 0x22),
]);

async function upload(c, token, key, filename, bytes) {
  const boundary = '----temoBrandBoundary';
  return c.req(`/op/content/image?key=${key}`, {
    method: 'POST',
    raw: multipartBody(boundary, filename, bytes, token),
    contentType: `multipart/form-data; boundary=${boundary}`,
  });
}

test('P22.1 the three brand slots are offered in the editor', async () => {
  await h.withServer(async (base) => {
    const { c } = await signedIn(base);
    const editor = await c.req('/op/content');
    for (const key of ['brand-wordmark', 'brand-icon', 'brand-share']) {
      assert.ok(
        editor.text.includes(`/op/content/image?key=${key}`),
        `the editor offers an upload for ${key}`
      );
    }
    for (const field of ['brand_wordmark', 'brand_icon', 'brand_share']) {
      assert.ok(editor.text.includes(`name="${field}"`), `${field} is editable as a path`);
    }
  });
});

test('P22.2 with no logo uploaded the page keeps the text mark and the drawn icon', async () => {
  await h.withServer(async (base) => {
    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('class="brand-mark"'), 'the text mark renders');
    assert.ok(!html.includes('class="brand-wordmark"'), 'and no empty image is drawn');
    assert.ok(html.includes('href="/brand/icon"'), 'the tab icon goes through the stable path');

    const icon = await fetch(base + '/brand/icon', { redirect: 'manual' });
    assert.equal(icon.status, 302, 'the icon path redirects');
    assert.equal(icon.headers.get('location'), '/assets/favicon.svg', 'to the drawn default');
  });
});

test('P22.3 an uploaded wordmark replaces the text mark, on publish only', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);

    const res = await upload(c, token, 'brand-wordmark', 'wordmark.webp', WEBP);
    assert.equal(res.status, 303, 'the upload redirects back to the editor');

    const draft = await siteContent.getDraft();
    assert.match(
      draft.content.brand.wordmark,
      /^\/assets\/uploads\/[a-f0-9]{16}\.webp$/,
      'the path is generated from the bytes, not supplied'
    );

    const beforePublish = await (await fetch(base + '/')).text();
    assert.ok(!beforePublish.includes('class="brand-wordmark"'), 'the live page is unchanged');

    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });
    const afterPublish = await (await fetch(base + '/')).text();
    assert.ok(afterPublish.includes('class="brand-wordmark"'), 'the wordmark renders in the header');
    assert.ok(afterPublish.includes(draft.content.brand.wordmark), 'with the uploaded file');
    assert.ok(!afterPublish.includes('class="brand-mark"'), 'the text mark steps aside');
    assert.ok(afterPublish.includes('alt="تيمو"'), 'and it carries an accessible name');
  });
});

test('P22.4 the square icon becomes the tab icon and the footer mark', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);

    const res = await upload(c, token, 'brand-icon', 'icon.webp', WEBP);
    assert.equal(res.status, 303);
    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });

    const draft = await siteContent.getDraft();
    const icon = draft.content.brand.icon;
    assert.match(icon, /^\/assets\/uploads\/[a-f0-9]{16}\.webp$/);

    const html = await (await fetch(base + '/')).text();
    assert.ok(html.includes('class="foot-icon"'), 'the footer shows the square mark');
    assert.ok(html.includes(`src="${icon}"`), 'and it is the uploaded file');

    const redirect = await fetch(base + '/brand/icon', { redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get('location'), icon, 'the tab icon now points at it');
  });
});

test('P22.5 the share card becomes an absolute og:image with alt text', async () => {
  await h.withServer(async (base) => {
    const { c, token } = await signedIn(base);

    const res = await upload(c, token, 'brand-share', 'share.webp', WEBP);
    assert.equal(res.status, 303);
    await c.req('/op/content/publish', { method: 'POST', form: { _csrf: token } });

    const draft = await siteContent.getDraft();
    const share = draft.content.brand.share;
    const html = await (await fetch(base + '/')).text();

    const og = /<meta property="og:image" content="([^"]+)"/.exec(html);
    assert.ok(og, 'og:image is present once a share card exists');
    assert.equal(og[1], config.publicUrl + share, 'and it is an absolute URL, not a path');
    assert.ok(
      /<meta property="og:image:alt" content="[^"]+"/.test(html),
      'with alt text for the card'
    );
    assert.ok(html.includes('"@type":"Organization"'), 'and the organisation data names the logo');
  });
});

test('P22.6 a brand path cannot be pointed at someone else\'s server', async () => {
  const next = siteContent.normalise({
    brand: { wordmark: 'https://evil.example/x.webp', icon: '/assets/../secret.png', share: 'data:image/png;base64,AA' },
  });
  assert.equal(next.brand.wordmark, '', 'an external URL is refused');
  assert.equal(next.brand.icon, '', 'a traversal path is refused');
  assert.equal(next.brand.share, '', 'a data: URI is refused');
});
