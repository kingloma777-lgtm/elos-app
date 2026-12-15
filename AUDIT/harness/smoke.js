'use strict';
/** Smoke: both adapters boot, authenticate, and answer the same route. */
const ref = require('./lib/boot-ref');
const rebuilt = require('./lib/boot-new');

(async () => {
  for (const mod of [ref, rebuilt]) {
    const sys = mod.boot();
    console.log(`\n=== ${sys.name} === (${sys.dir})`);
    const login = await sys.loginAsAdmin();
    console.log('login:', login.status, JSON.stringify(login.json).slice(0, 160));
    for (const route of ['health', 'settings', 'clients', 'inventory']) {
      try {
        const out = await sys.call(route);
        console.log(route, '->', out.status, (out.text || '').slice(0, 150).replace(/\s+/g, ' '));
      } catch (e) {
        console.log(route, 'THREW', String(e.message).split('\n')[0]);
      }
    }
    sys.close();
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
