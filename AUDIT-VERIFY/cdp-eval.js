'use strict';
// Usage: node cdp-eval.js <url-substring> <expression>
const { CDP } = require('D:/ELOS-UI-CAPTURE-INTERNAL/_scratch/cdp.js');
const PORT = 9223;
async function main() {
  const [needle, expression] = process.argv.slice(2);
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const t = list.find(x => x.url.includes(needle));
  if (!t) throw new Error('no target: ' + list.map(x => x.url).join(', '));
  const c = new CDP(t.webSocketDebuggerUrl, 20000);
  await c.connect();
  await c.send('Runtime.enable');
  const out = await c.evaluate(`(async () => { return (${expression}); })()`, true);
  console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2));
  c.close();
}
main().catch(e => { console.error('EVAL_FAILED:', e.message); process.exit(1); });
