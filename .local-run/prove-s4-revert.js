'use strict';

/**
 * إثبات الاسترجاع على الحيّ: نشر نسختين مختلفتين، ثم استرجاع الأولى ونشرها،
 * ورؤية الصفحة ترجع. المرة الأولى لم تُثبت شيئًا لأن السجل كان فيه نسخة واحدة
 * فقط (المحتوى الافتراضي لم يُنشر قط).
 */

const fs = require('node:fs');
const BASE = 'https://inseka.net';
const PASS = fs.readFileSync('D:/temo/.local-run/operator-live.pass', 'utf8').trim();

const jar = new Map();
async function req(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  let body = opts.body;
  if (opts.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(opts.form).toString();
  }
  const res = await fetch(BASE + path, { method: opts.method || 'GET', headers, body, redirect: 'manual' });
  for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
    const [pair] = c.split(';');
    const i = pair.indexOf('=');
    jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
}
const csrfOf = (h) => (/name="_csrf" value="([^"]+)"/.exec(h || '') || [])[1];
const headlineOf = (h) => ((/<h1>([\s\S]*?)<\/h1>/.exec(h) || [])[1] || '').trim();
const live = async () => headlineOf(await (await fetch(BASE + '/')).text());

async function publishHeadline(text) {
  const editor = await req('/op/content');
  const token = csrfOf(editor.text);
  await req('/op/content', { method: 'POST', form: { _csrf: token, hero_headline: text } });
  const saved = await req('/op/content');
  await req('/op/content/publish', { method: 'POST', form: { _csrf: csrfOf(saved.text) } });
  return live();
}

(async () => {
  const login = await req('/op/login', {
    method: 'POST',
    form: { username: 'owner', password: PASS, next: '/op' },
  });
  if (login.status !== 302) throw new Error('login ' + login.status);

  const A = 'النسخة أ — اختبار الاسترجاع';
  const B = 'النسخة ب — اختبار الاسترجاع';

  console.log('A live:', await publishHeadline(A));
  // رقم نسخة (أ) نأخذه فورًا: أحدث صفّ في السجل هو ما نُشر للتوّ.
  const afterA = await req('/op/content');
  const idA = [...afterA.text.matchAll(/name="version_id" value="(\d+)"/g)].map((m) => Number(m[1]))[0];
  console.log('A version row id:', idA);

  console.log('B live:', await publishHeadline(B));

  const editor = await req('/op/content');
  console.log('history rows now:', (editor.text.match(/name="version_id"/g) || []).length);

  const restored = await req('/op/content/restore', {
    method: 'POST',
    form: { _csrf: csrfOf(editor.text), version_id: idA },
  });
  console.log('restore:', restored.status);
  console.log('live before republish (must still be B):', await live());

  await req('/op/content/publish', { method: 'POST', form: { _csrf: csrfOf(restored.text) } });
  const final = await live();
  console.log('live after restore+publish:', final);
  console.log('REVERTED_TO_A:', final === A);
  process.exit(final === A ? 0 : 1);
})().catch((e) => {
  console.error('FAIL:', e.message);
  process.exit(1);
});
