'use strict';
/** منع وميض التصميم القديم: حقن عرضي في <head> وقت التقديم لكل
 *  صفحة HTML — خلفية هوية وإخفاء جسم وإظهار بعد DOMContentLoaded،
 *  مع إظهار أمان CSS/JS حتى لا تبقى صفحة مخفية أبدًا. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');

test('anti-fouc: حقن في head قبل أي محتوى وبخلفية الهوية', () => {
  assert.ok(main.includes("'<style id=\"temo-anti-fouc\">'"));
  assert.ok(main.includes('html{background:#f6f2ea}'));
  assert.ok(main.includes('html[data-theme="dark"]{background:#0a2e2a}'));
  assert.ok(main.includes('body{opacity:0!important'));
  assert.ok(main.includes('html.temo-ready body{opacity:1!important'));
  assert.ok(main.includes('html.match(/<head[^>]*>/i)'));
});

test('anti-fouc: إظهار بعد DOMContentLoaded وإطارين + أمان مزدوج', () => {
  assert.ok(main.includes('document.addEventListener("DOMContentLoaded"'));
  assert.ok(main.includes('requestAnimationFrame(function(){requestAnimationFrame(reveal);})'));
  assert.ok(main.includes('setTimeout(reveal,1600)'));
  assert.ok(main.includes('@keyframes temo-fouc-fallback{to{opacity:1}}'));
  assert.ok(main.includes('animation:temo-fouc-fallback 0s 1.6s forwards'));
});

test('anti-fouc: كل استجابات HTML مغلفة ولا حقن مكرر', () => {
  const wrapped = (main.match(/new Response\(injectAntiFouc\(html\)/g) || []).length;
  assert.strictEqual(wrapped, 12, 'كل فروع تقديم HTML');
  assert.ok(main.includes("rel.endsWith('.html') ? injectAntiFouc(servedText)"));
  assert.ok(main.includes("if (html.includes('temo-anti-fouc')) return html;"));
  assert.ok(!main.includes('new Response(html,'), 'لا فرع HTML بلا حقن');
});

test('anti-fouc: تحميل مسبق لخطوط Tajawal الأساسية من نفس الأصل', () => {
  assert.ok(main.includes('rel="preload" as="font"'));
  assert.ok(main.includes('app://elos/assets/fonts/tajawal-arabic-400.woff2'));
  assert.ok(main.includes('app://elos/assets/fonts/tajawal-arabic-700.woff2'));
  for (const w of [400, 700]) {
    assert.ok(fs.existsSync(path.join(
      ROOT, 'src/assets/fonts', `tajawal-arabic-${w}.woff2`)));
  }
});
