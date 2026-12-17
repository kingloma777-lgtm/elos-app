'use strict';
// Web identity redesign: approved desktop template tokens, local fonts,
// per-item icons, dropdown sidebar, dark theme, reduced motion.
// Presentation assertions only — routes/fields/handlers are covered elsewhere.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('identity tokens: dark green / cream / copper, no old ink-teal anywhere', () => {
  for (const f of ['src/public/app.css', 'src/public/landing.css', 'src/public/demo-store.css']) {
    const css = read(f);
    assert.ok(css.includes('#0a2e2a'), f + ' dark green');
    assert.ok(css.includes('#f6f2ea'), f + ' cream');
    assert.ok(css.includes('#d7a13c'), f + ' copper');
    assert.ok(!css.includes('#0a1215'), f + ' old ink-teal gone');
    assert.ok(css.includes('prefers-color-scheme: dark'), f + ' dark theme');
    assert.ok(css.includes('prefers-reduced-motion'), f + ' reduced motion');
  }
  const app = read('src/public/app.css');
  assert.ok(!app.includes('--paper: #faf7f2'), 'panel paper is the approved cream');
  assert.ok(app.includes('--gold: #d7a13c'), 'copper token, not the old #a97c28');
  for (const f of ['mock-pos.svg', 'mock-stock.svg', 'mock-repairs.svg', 'mock-safe.svg', 'mock-reports.svg', 'favicon.svg']) {
    assert.ok(!read('src/public/' + f).includes('#0a1215'), f + ' recoloured');
  }
  assert.ok(read('src/views/partials/head.ejs').includes('content="#0a2e2a"'), 'theme-color');
  const mail = read('src/mail-templates.js');
  assert.ok(mail.includes('#0a2e2a') && !mail.includes('#0a1215'), 'mail identity');
});

test('fonts are local Tajawal + Kufi-first headings, no CDN', () => {
  const app = read('src/public/app.css');
  assert.ok(app.includes("@font-face{font-family:'Tajawal'"), 'local @font-face');
  assert.ok(app.includes("url('fonts/tajawal-arabic-400.woff2')"), 'relative local path');
  assert.ok(app.includes('"Noto Kufi Arabic"'), 'Kufi first for headings/buttons');
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(app + read('src/public/landing.css')), 'no font CDN');
  // One tracked font source in the repo (desktop assets); the web copies
  // under src/public/fonts/ are git-ignored output of `npm run fonts`.
  const { FILES, SOURCE, DEST } = require('../scripts/copy-fonts');
  assert.equal(FILES.length, 10, 'five weights, arabic + latin');
  for (const name of FILES) {
    const tracked = path.join(SOURCE, name);
    assert.ok(fs.statSync(tracked).size > 4000, tracked + ' tracked source');
    assert.equal(fs.readFileSync(tracked).subarray(0, 4).toString(), 'wOF2', name + ' is woff2');
    const copy = path.join(DEST, name);
    if (fs.existsSync(copy)) {
      assert.ok(fs.readFileSync(copy).equals(fs.readFileSync(tracked)), name + ' copy matches source');
    }
  }
  assert.ok(read('.gitignore').includes('src/public/fonts/*.woff2'), 'web font copies stay uncommitted');
  assert.ok(fs.existsSync(path.join(ROOT, 'src/public/fonts/OFL.txt')), 'font licence kept');
});

test('every nav item has its own icon; sidebar groups are dropdowns', () => {
  const nav = require('../src/nav');
  const icons = read('src/views/partials/icon.ejs');
  for (const list of [nav.op, nav.merchant]) {
    const names = list.map((i) => i.icon);
    // /op and /m homes share "home" across panels; within a panel, unique
    // except password which appears once per panel.
    assert.equal(new Set(names).size, names.length, 'unique icons per panel: ' + names.join(','));
    for (const name of names) assert.ok(icons.includes(name + ':') || icons.includes("'" + name + "':"), 'icon drawn: ' + name);
  }
  const head = read('src/views/partials/panel-head.ejs');
  assert.ok(head.includes('<details class="nav-section"'), 'group dropdowns');
  assert.ok(head.includes('panel-topbar'), 'shared header title/user');
  assert.ok(read('src/public/app.css').includes('.nav-section > summary'), 'dropdown styled');
});

test('panel pages all close with panel-foot; m/password shell is consistent', () => {
  for (const dir of ['src/views/op', 'src/views/m']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      const src = read(path.join(dir, f));
      if (src.includes('panel-head')) {
        assert.ok(src.includes('panel-foot'), dir + '/' + f + ' has panel-foot');
      }
    }
  }
  const pw = read('src/views/m/password.ejs');
  assert.ok(pw.includes('panel-head') && pw.includes('auth-card'), 'panel when set, auth on first set');
  assert.equal((pw.match(/action="\/m\/password"/g) || []).length, 2, 'same form in both shells');
});
