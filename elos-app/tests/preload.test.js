'use strict';

/**
 * t71 — الجسر والمستند شيء واحد.
 *
 * المستند `docs/preload-surface.md` هو العقد، و`src/preload/preload.js` هو
 * تنفيذه. الاختبار يُحمّل الـpreload في vm ببديل `electron` (كما تُحمَّل
 * سكربتات الشِل بلا DOM)، ويقرأ ما عُرِّض فعلًا، ثم يقارنه بالمستند في
 * الاتجاهين. إضافة دالة بديلة بلا صفّ في المستند تُحمرّه، وحذف صفّ من
 * المستند بلا حذف الدالة يُحمرّه.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PRELOAD = path.join(ROOT, 'src', 'preload', 'preload.js');
const DOC = path.join(ROOT, 'docs', 'preload-surface.md');

/** يحمّل preload.js ويُرجع ما عُرِّض عبر contextBridge. */
function loadPreload() {
  const exposed = new Map();
  const sent = [];
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld(name, value) {
        assert.ok(!exposed.has(name), `«${name}» عُرِّض مرتين`);
        exposed.set(name, value);
      },
    },
    ipcRenderer: {
      send: (channel, payload) => sent.push({ channel, payload }),
      sendSync: (channel) => (channel === 'elos:app-version' ? '0.1.0' : channel === 'elos:platform' ? 'win32' : null),
      invoke: async () => null,
      on: () => {},
    },
  };

  const sandbox = {
    module: { exports: {} },
    console,
    require: (name) => {
      if (name === 'electron') return fakeElectron;
      throw new Error(`require غير متوقع في preload: ${name}`);
    },
  };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(PRELOAD, 'utf8'), sandbox, { filename: PRELOAD });

  return { exposed, sent };
}

/** يقرأ قسمًا من المستند بترويسته (`## …`) ويُرجع صفوف جدوله. */
function section(src, heading) {
  const start = src.indexOf(`## ${heading}`);
  assert.ok(start >= 0, `قسم «${heading}» غائب من المستند`);
  const rest = src.slice(start + heading.length + 3);
  const end = rest.indexOf('\n## ');
  return end >= 0 ? rest.slice(0, end) : rest;
}

function tableRows(markdown) {
  return markdown
    .split(/\r?\n/)
    .filter((line) => /^\|\s*[A-Za-z_]/.test(line))
    .map((line) => line.split('|').slice(1, -1).map((c) => c.trim()))
    .filter((cols) => cols.length >= 2 && !/^-+$/.test(cols[0]))
    // صفّ الترويسة نفسه (`| global | method | …`) ليس قيدًا
    .filter((cols) => cols[0] !== 'global');
}

test('t71 — مفاتيح preload = مفاتيح docs/preload-surface.md، لا زائد ولا ناقص', () => {
  // FIXTURE  src/preload/preload.js + docs/preload-surface.md
  // ADDS     (أ) كل صفّ في المستند له دالة بنفس الاسم في نفس الكائن
  //          (ب) كل دالة مُعرَّضة لها صفّ — لا اسم زائد
  //          (ج) القيم الثلاث، ومجموع النداءات المعلَن
  const { exposed } = loadPreload();
  const doc = fs.readFileSync(DOC, 'utf8');

  // ── الدوال من المستند ──
  const methodRows = tableRows(section(doc, 'الجدول'));
  assert.ok(methodRows.length > 0, 'جدول المستند فارغ');

  const documented = new Set();
  for (const [global, method, args, returns, site, calls] of methodRows) {
    const key = `${global}.${method}`;
    assert.ok(!documented.has(key), `صفّ مكرّر في المستند: ${key}`);
    assert.ok(args !== undefined && args !== '', `${key}: عمود الوسائط فارغ`);
    assert.ok(returns !== undefined && returns !== '', `${key}: عمود الإرجاع فارغ`);
    assert.match(site, /^[\w./-]+:\d+$/, `${key}: موقع النداء ليس file:line — «${site}»`);
    assert.match(calls, /^\d+$/, `${key}: عدد النداءات ليس رقمًا — «${calls}»`);
    documented.add(key);
  }

  // ── الدوال المُعرَّضة فعلًا ──
  const actual = new Set();
  for (const [global, value] of exposed) {
    if (value === null || typeof value !== 'object') continue; // قيمة لا كائن
    for (const method of Object.keys(value)) {
      actual.add(`${global}.${method}`);
      assert.strictEqual(typeof value[method], 'function', `${global}.${method} ليست دالة`);
    }
  }

  const missing = [...documented].filter((k) => !actual.has(k)).sort();
  const extra = [...actual].filter((k) => !documented.has(k)).sort();

  assert.deepStrictEqual(missing, [], `في المستند وليست في preload:\n${missing.join('\n')}`);
  assert.deepStrictEqual(extra, [], `في preload وليست في المستند:\n${extra.join('\n')}`);

  // ── القيم ──
  const valueRows = tableRows(section(doc, 'قيم لا دوال'));
  const documentedValues = valueRows.map((r) => r[0]).sort();
  const actualValues = [...exposed.entries()]
    .filter(([, v]) => v === null || typeof v !== 'object')
    .map(([k]) => k)
    .sort();
  assert.deepStrictEqual(actualValues, documentedValues, 'القيم المُعرَّضة ≠ قيم المستند');

  // ── الإجماليات المعلَنة = ما في الجدول ──
  const declaredMethods = Number(/دوال مختلفة \(global\.method\) \| \*\*(\d+)\*\*/.exec(doc)[1]);
  const declaredCalls = Number(/نداءات كلية \| \*\*(\d+)\*\*/.exec(doc)[1]);
  assert.strictEqual(declaredMethods, documented.size, 'عدد الدوال المعلَن ≠ صفوف الجدول');
  const sumCalls = methodRows.reduce((n, r) => n + Number(r[5]), 0);
  assert.strictEqual(declaredCalls, sumCalls, `مجموع النداءات المعلَن ${declaredCalls} ≠ ${sumCalls}`);
});
