'use strict';
const fs = require('fs');
const path = require('path');
const R = 'D:/temo/elos-app/src/renderer';

const files = [];
(function walk(d, b = '') {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const rel = b ? `${b}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!['assets', 'icons', 'libs'].includes(e.name)) walk(path.join(d, e.name), rel); }
    else if (e.name.endsWith('.html')) files.push(rel);
  }
}(R));

let total = 0;
const rows = [];
for (const f of files) {
  const h = fs.readFileSync(path.join(R, f), 'utf8');
  const forms = [...h.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/gi)];
  if (!forms.length) continue;
  const info = forms.map((m) => {
    const id = (m[1].match(/\bid\s*=\s*"([^"]*)"/) || [])[1] || '';
    const onsubmit = (m[1].match(/\bonsubmit\s*=\s*"([^"]*)"/) || [])[1] || '';
    const action = (m[1].match(/\baction\s*=\s*"([^"]*)"/) || [])[1] || '';
    const inputs = [...m[2].matchAll(/<(input|select|textarea)\b[^>]*>/gi)].length;
    const req = [...m[2].matchAll(/<(input|select|textarea)\b[^>]*\brequired\b[^>]*>/gi)].length;
    return { id, onsubmit, action, inputs, req };
  });
  total += forms.length;
  rows.push({ file: f, forms: info.length, detail: info });
}
console.log('نماذج <form>:', total, 'في', rows.length, 'شاشة');
for (const r of rows.sort((a, b) => b.forms - a.forms).slice(0, 14)) {
  console.log(`  ${r.file.padEnd(26)} ${r.forms}`);
  for (const d of r.detail.slice(0, 3)) {
    console.log(`      id=${d.id || '—'} onsubmit=${d.onsubmit || '—'} action=${d.action || '—'} حقول=${d.inputs} مطلوب=${d.req}`);
  }
}
// النماذج التي تعتمد على زر بدل submit
const noSubmit = rows.flatMap((r) => r.detail.filter((d) => !d.onsubmit && !d.action));
console.log('\nنماذج بلا onsubmit/action (تُرسل بزر onclick):', noSubmit.length);
