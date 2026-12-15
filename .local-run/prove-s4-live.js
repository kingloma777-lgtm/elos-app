'use strict';

/**
 * إثبات S4 على الموقع الحيّ: تعديل الهيرو من اللوحة، نشر، ثم رؤيته على
 * https://inseka.net من غير أي نشر ملفات. ثم استرجاع النسخة السابقة والنشر.
 *
 * كلمة السر تُقرأ من ملف ولا تُطبع.
 */

const fs = require('node:fs');
const BASE = 'https://inseka.net';
const PASS = fs.readFileSync('D:/temo/.local-run/operator-live.pass', 'utf8').trim();

const jar = new Map();
function cookieHeader() {
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}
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
  const text = await res.text();
  return { status: res.status, text, location: res.headers.get('location') };
}
const csrfOf = (html) => {
  const m = /name="_csrf" value="([^"]+)"/.exec(html || '');
  return m ? m[1] : null;
};

(async () => {
  // ١. دخول
  const login = await req('/op/login', { method: 'POST', form: { username: 'owner', password: PASS, next: '/op' } });
  console.log('login:', login.status, login.location || '');
  if (login.status !== 302) throw new Error('login failed');

  const editor = await req('/op/content');
  if (editor.status !== 200) throw new Error('editor ' + editor.status);
  const token = csrfOf(editor.text);
  console.log('editor 200, csrf:', Boolean(token));

  const before = await (await fetch(BASE + '/')).text();
  const beforeHeadline = (/<h1>([\s\S]*?)<\/h1>/.exec(before) || [])[1];
  console.log('live headline before:', JSON.stringify((beforeHeadline || '').trim().slice(0, 60)));

  // ٢. تعديل الهيرو من اللوحة (حفظ جزئي: بقية الحقول تُقرأ من المسوّدة)
  const stamp = new Date().toISOString().slice(11, 19);
  const newHeadline = `نظام كاشير لمحلات الموبيلات — تعديل ${stamp}`;
  const saved = await req('/op/content', { method: 'POST', form: { _csrf: token, hero_headline: newHeadline } });
  console.log('save draft:', saved.status);

  const stillOld = await (await fetch(BASE + '/')).text();
  console.log('live unchanged after save:', stillOld.includes(newHeadline) === false);

  // ٣. نشر
  const token2 = csrfOf(saved.text) || token;
  const published = await req('/op/content/publish', { method: 'POST', form: { _csrf: token2 } });
  console.log('publish:', published.status);

  const after = await (await fetch(BASE + '/')).text();
  const liveHeadline = (/<h1>([\s\S]*?)<\/h1>/.exec(after) || [])[1] || '';
  console.log('live headline after publish:', JSON.stringify(liveHeadline.trim().slice(0, 60)));
  console.log('PUBLISHED_LIVE:', liveHeadline.includes(newHeadline));

  // ٤. استرجاع أول نسخة منشورة
  const editor2 = await req('/op/content');
  const ids = [...editor2.text.matchAll(/name="version_id" value="(\d+)"/g)].map((m) => Number(m[1]));
  console.log('versions listed:', ids.length, ids.slice(0, 5));
  const first = ids[ids.length - 1]; // الأقدم
  const token3 = csrfOf(editor2.text);
  const restored = await req('/op/content/restore', { method: 'POST', form: { _csrf: token3, version_id: first } });
  console.log('restore:', restored.status);

  const token4 = csrfOf(restored.text) || token3;
  const republish = await req('/op/content/publish', { method: 'POST', form: { _csrf: token4 } });
  console.log('republish:', republish.status);

  const reverted = await (await fetch(BASE + '/')).text();
  const revertedHeadline = (/<h1>([\s\S]*?)<\/h1>/.exec(reverted) || [])[1] || '';
  console.log('live headline after restore:', JSON.stringify(revertedHeadline.trim().slice(0, 60)));
  console.log('REVERTED:', !revertedHeadline.includes(newHeadline));
  process.exit(0);
})().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});
