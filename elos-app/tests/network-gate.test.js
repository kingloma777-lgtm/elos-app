'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { scan } = require('../tools/check-network');
const { tempDir, cleanup } = require('./helpers');

const SRC = path.join(__dirname, '..', 'src');

test('بوابة الشبكة: src نظيف', () => {
  const r = scan(SRC);
  assert.deepStrictEqual(r.violations, [], 'يجب ألا توجد مخالفات في src');
  assert.ok(r.files > 0, 'يجب أن تفحص ملفات فعلًا');
});

test('بوابة الشبكة: تفشل عند حقن fetch في ملف خارج net', () => {
  const dir = tempDir('elos-gate-');
  try {
    fs.mkdirSync(path.join(dir, 'renderer'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'renderer', 'probe.js'),
      "'use strict';\nasync function go(){ return fetch('http://example.com'); }\nmodule.exports = { go };\n"
    );
    const r = scan(dir);
    assert.strictEqual(r.violations.length, 1);
    assert.strictEqual(r.violations[0].rule, 'fetch');
    assert.strictEqual(r.violations[0].line, 2);
  } finally { cleanup(dir); }
});

test('بوابة الشبكة: تفشل عند require لوحدة شبكية، وتنجح بعد إزالتها', () => {
  const dir = tempDir('elos-gate2-');
  try {
    fs.mkdirSync(path.join(dir, 'db'), { recursive: true });
    const f = path.join(dir, 'db', 'client.js');
    fs.writeFileSync(f, "'use strict';\nconst https = require('https');\nmodule.exports = https;\n");

    const bad = scan(dir);
    assert.strictEqual(bad.violations.length, 1);
    assert.strictEqual(bad.violations[0].rule, 'require-core-net');

    fs.writeFileSync(f, "'use strict';\nconst os = require('os');\nmodule.exports = os;\n");
    const good = scan(dir);
    assert.deepStrictEqual(good.violations, []);
  } finally { cleanup(dir); }
});

test('بوابة الشبكة: net/ مستثنى — الاتصال مسموح هناك وحده', () => {
  const dir = tempDir('elos-gate3-');
  try {
    fs.mkdirSync(path.join(dir, 'net'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'net', 'transport.js'),
      "'use strict';\nconst http = require('http');\nconst go = () => fetch('http://x');\nmodule.exports = { http, go };\n"
    );
    const r = scan(dir);
    assert.deepStrictEqual(r.violations, [], 'ملفات net/ لا تُخالف');
  } finally { cleanup(dir); }
});

test('بوابة الشبكة: ذكر الوحدة في نص أو تعليق ليس مخالفة', () => {
  const dir = tempDir('elos-gate4-');
  try {
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'docs', 'notes.js'),
      "'use strict';\n// الأصل يستخدم require('https') هنا\nconst evidence = \"db.js:3446 -> require('http')\";\nmodule.exports = { evidence };\n"
    );
    const r = scan(dir);
    assert.deepStrictEqual(r.violations, [], 'الشرح ليس استدعاءً');
  } finally { cleanup(dir); }
});
