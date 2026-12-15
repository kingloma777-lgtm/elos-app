'use strict';
// Uploads the three brand assets through the live panel, exactly the way the
// owner would: login → upload each slot → publish. Then reports what the live
// page actually says.
const fs = require('node:fs');
const path = require('node:path');
const BASE = 'https://inseka.net';
const PASS = fs.readFileSync('D:/temo/.local-run/operator-live.pass', 'utf8').trim();
const DIR = 'D:/temo/.local-run/brand';

const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

async function req(pathname, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (jar.size) headers.cookie = cookieHeader();
  const res = await fetch(BASE + pathname, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
    redirect: 'manual',
  });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
}

const csrfOf = (html) => {
  const m = /name="_csrf" value="([^"]+)"/.exec(html || '');
  return m ? m[1] : null;
};

async function upload(key, file, mime) {
  const bytes = fs.readFileSync(path.join(DIR, file));
  const form = new FormData();
  form.append('_csrf', global.__csrf);
  form.append('image', new Blob([bytes], { type: mime }), file);
  const res = await fetch(`${BASE}/op/content/image?key=${key}`, {
    method: 'POST',
    headers: { cookie: cookieHeader() },
    body: form,
    redirect: 'manual',
  });
  const text = await res.text();
  const ok = res.status === 303;
  console.log(`upload ${key}:`, res.status, ok ? 'ok' : text.slice(0, 200));
  return ok;
}

(async () => {
  const login = await req('/op/login', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'owner', password: PASS, next: '/op' }).toString(),
  });
  if (login.status !== 302) throw new Error('login failed ' + login.status);
  console.log('login ok');

  const editor = await req('/op/content');
  global.__csrf = csrfOf(editor.text);
  if (!global.__csrf) throw new Error('no csrf token in the editor');

  await upload('brand-wordmark', 'wordmark.webp', 'image/webp');
  await upload('brand-icon', 'icon.png', 'image/png');
  await upload('brand-share', 'share.jpg', 'image/jpeg');

  const publish = await req('/op/content/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: global.__csrf }).toString(),
  });
  console.log('publish:', publish.status);

  const live = await (await fetch(BASE + '/')).text();
  const pick = (re) => (re.exec(live) || [])[1] || null;
  console.log('wordmark:', pick(/class="brand-wordmark"[\s\S]{0,200}?src="([^"]+)"/));
  console.log('footer icon:', pick(/class="foot-icon"[\s\S]{0,120}?src="([^"]+)"/));
  console.log('og:image:', pick(/<meta property="og:image" content="([^"]+)"/));
  console.log('og:image:alt:', Boolean(/og:image:alt/.test(live)));
  console.log('text mark gone:', !live.includes('class="brand-mark"'));

  const icon = await fetch(BASE + '/brand/icon', { redirect: 'manual' });
  console.log('/brand/icon:', icon.status, '->', icon.headers.get('location'));
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
