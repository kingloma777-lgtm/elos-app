'use strict';

/**
 * يبني شريحة أيقونات lucide داخل index.html بين علامتين.
 *
 * الأيقونات من lucide (رخصة ISC) — منزّلة محليًا، بلا شبكة وبلا مكتبة وقت
 * التشغيل: الشريحة <symbol> وتُستخدم بـ<use href="#i-name">. لا يوجد أي
 * http(s) في الملف الناتج، لأن xmlns يُحذف مع الإطار الخارجي.
 *
 * التشغيل: node tools/build-icons.js <مجلد الأيقونات> <index.html>
 */

const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || path.join(__dirname, '..', 'tmp', 'icons');
const target = process.argv[3] || path.join(__dirname, '..', 'src', 'renderer', 'index.html');

const START = '<!-- ICONS:START -->';
const END = '<!-- ICONS:END -->';

const files = fs.readdirSync(dir).filter((f) => f.endsWith('.svg')).sort();

const symbols = files.map((f) => {
  const name = f.replace(/\.svg$/, '');
  const raw = fs.readFileSync(path.join(dir, f), 'utf8');
  const body = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>[\s\S]*$/, '')
    .trim()
    .split('\n')
    .map((l) => '      ' + l.trim())
    .filter((l) => l.length > 0)
    .join('\n');
  return `    <symbol id="i-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">\n${body}\n    </symbol>`;
});

const block = [
  START,
  '  <svg class="icon-sprite" aria-hidden="true" focusable="false">',
  ...symbols,
  '  </svg>',
  '  ' + END,
].join('\n');

const html = fs.readFileSync(target, 'utf8');
const a = html.indexOf(START);
const b = html.indexOf(END);
if (a < 0 || b < 0) throw new Error('علامتا الأيقونات غير موجودتين في index.html');

fs.writeFileSync(target, html.slice(0, a) + block + html.slice(b + END.length), 'utf8');
console.log(`كُتبت ${symbols.length} أيقونة في ${target}`);
