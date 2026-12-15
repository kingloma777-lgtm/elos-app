'use strict';
/**
 * A — 514 (حرّاس الأصل في db.js) مقابل 515 (أزواج مسار×فعل التي تناديها الواجهة).
 * مجموعتان مختلفتان: الأولى «سطح الخلفية»، الثانية «سطح الاستخدام».
 * التطبيع إلزامي: نداءات الواجهة تحمل query string وقوالب `${…}`.
 */
const fs = require('fs');
const P1 = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';
const P3 = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-03';

const orig = require(`${P3}/original-functions.json`);
const calls = require(`${P1}/calls.json`);

const probeOf = (s) => String(s)
  .replace(/^\^/, '').replace(/\$$/, '')
  .replace(/\\d\+/g, '0').replace(/\\\//g, '/').replace(/\\\./g, '.')
  .replace(/\[\^\/\]\+/g, 'x').replace(/\\w\+/g, 'w');

/** نداء الواجهة → مفتاح مطابقة: بلا query، بلا قالب، بلا شرطة نهاية */
function normCalled(r) {
  let s = String(r).split('?')[0];
  s = s.replace(/\$\{[^}]*\}/g, '0');
  s = s.replace(/\/+$/, '');
  return s;
}

const guards = orig.rows.map((r) => ({
  key: `${r.method} ${r.route}`,
  method: r.method, route: r.route, kind: r.kind,
  probe: r.kind === 'exact' ? r.route.replace(/\/+$/, '')
    : r.kind === 'regex' ? probeOf(r.route).replace(/\/+$/, '')
      : r.route.replace(/\/+$/, ''),
  line: r.line, domain: r.domain, writes: r.writes,
}));

// فهرس: method+probe → حرّاس
const byKey = new Map();
for (const g of guards) {
  const k = `${g.method} ${g.probe}`;
  if (!byKey.has(k)) byKey.set(k, []);
  byKey.get(k).push(g);
}
// أنماط regex للحرّاس
const regexGuards = guards.filter((g) => g.kind === 'regex')
  .map((g) => ({ g, re: new RegExp(`^(?:${g.route})$`) }));
const prefixGuards = guards.filter((g) => g.kind === 'prefix');

const called = calls.routes.map((r) => {
  const p = normCalled(r.route);
  return { key: `${r.method} ${r.route}`, method: r.method, raw: r.route, probe: p, status: r.status };
});

const matched = []; const onlyCalled = []; const methodMiss = [];
for (const c of called) {
  const exact = byKey.get(`${c.method} ${c.probe}`);
  if (exact) { matched.push({ ...c, guard: exact[0].key, how: 'exact' }); continue; }

  const dyn = regexGuards.filter((x) => x.g.method === c.method && x.re.test(c.probe));
  if (dyn.length) { matched.push({ ...c, guard: dyn[0].g.key, how: 'dynamic' }); continue; }

  const pre = prefixGuards.filter((g) => g.method === c.method && c.probe.startsWith(g.probe));
  if (pre.length) { matched.push({ ...c, guard: pre[0].key, how: 'prefix' }); continue; }

  // هل يوجد حارس بنفس المسار وفعل آخر؟
  const anyMethod = guards.filter((g) => g.probe === c.probe
    || (g.kind === 'regex' && new RegExp(`^(?:${g.route})$`).test(c.probe))
    || (g.kind === 'prefix' && c.probe.startsWith(g.probe)));
  if (anyMethod.length) methodMiss.push({ ...c, guard: anyMethod.map((g) => g.key).join(' | ') });
  else onlyCalled.push(c);
}

// حرّاس لا تناديها الواجهة
const touched = new Set(matched.map((m) => m.guard));
const neverCalled = guards.filter((g) => !touched.has(g.key));

const byDomain = {};
for (const g of neverCalled) byDomain[g.domain] = (byDomain[g.domain] || 0) + 1;

const out = {
  guards: guards.length, called: called.length,
  matched: matched.length,
  onlyCalledCount: onlyCalled.length,
  methodMissCount: methodMiss.length,
  neverCalledCount: neverCalled.length,
  onlyCalled, methodMiss,
  neverCalled: neverCalled.map((g) => ({ key: g.key, kind: g.kind, line: g.line, domain: g.domain, writes: g.writes.length })),
  neverCalledByDomain: byDomain,
};
fs.writeFileSync('recon-a.json', JSON.stringify(out, null, 2));

console.log('حرّاس الأصل:', out.guards, '| نداءات الواجهة:', out.called);
console.log('مطابقة:', out.matched, '| بلا حارس:', out.onlyCalledCount, '| فعل مختلف:', out.methodMissCount, '| حارس لا يُنادَى:', out.neverCalledCount);
console.log('\n— تُنادى بلا حارس —');
for (const c of onlyCalled) console.log('  ', c.key, '|', c.status);
console.log('\n— فعل مختلف —');
for (const c of methodMiss) console.log('  ', c.key, '→', c.guard);
console.log('\n— حرّاس بلا نداء (بالمجال) —');
console.log(JSON.stringify(byDomain));
