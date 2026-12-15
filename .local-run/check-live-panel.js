'use strict';
// Read-only check that the live panel still offers the screen-image uploads the
// owner will use to replace the placeholders. Nothing is written.
const fs = require('node:fs');
const BASE = 'https://inseka.net';
const PASS = fs.readFileSync('D:/temo/.local-run/operator-live.pass', 'utf8').trim();

const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

async function req(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (jar.size) headers.cookie = cookieHeader();
  let body = opts.body;
  if (opts.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  }
  const res = await fetch(BASE + path, { method: opts.method || 'GET', headers, body, redirect: 'manual' });
  const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const c of set) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
}

(async () => {
  const login = await req('/op/login', {
    method: 'POST',
    form: { username: 'owner', password: PASS, next: '/op' },
  });
  console.log('login:', login.status);
  if (login.status !== 302) throw new Error('login failed');

  const editor = await req('/op/content');
  console.log('editor:', editor.status, 'bytes:', editor.text.length);

  const uploadFields = (editor.text.match(/name="screen_image"/g) || []).length;
  const heroUpload = editor.text.includes('name="hero_image"');
  const keyFields = (editor.text.match(/name="screen_key"/g) || []).length;
  const hasPublish = /action="\/op\/content\/publish"/.test(editor.text);
  const hasPreview = editor.text.includes('/op/content/preview');

  console.log('screen image inputs:', uploadFields);
  console.log('screen key fields:', keyFields);
  console.log('hero image input:', heroUpload);
  console.log('publish button:', hasPublish);
  console.log('preview link:', hasPreview);
  console.log('topbar field:', editor.text.includes('name="topbar_text"'));
  console.log('upload endpoint declared:', /\/op\/content\/image\?key=/.test(editor.text));
})().catch((e) => {
  console.error('FAILED', e.message);
  process.exit(1);
});
