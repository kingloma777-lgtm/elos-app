'use strict';
// S6 — the things that must NOT exist. These are guard tests: they fail if a
// future change quietly reintroduces a queue, a native dependency or a card
// handler.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walk(full, acc);
    } else if (entry.name.endsWith('.js')) {
      acc.push(full);
    }
  }
  return acc;
}

test('S6.1 NOT-BUILT.md names each excluded item with a reason', () => {
  const text = read('NOT-BUILT.md');
  const required = [
    /payment gateway/i,
    /mobile app backend/i,
    /sync relay/i,
    /cross-network/i,
  ];
  for (const re of required) assert.match(text, re);
  // Each item is one line that carries a reason, not just a name.
  const lines = text.split('\n').filter((l) => l.startsWith('- '));
  assert.ok(lines.length >= 4);
  for (const line of lines) {
    assert.ok(line.includes('—'), `each entry needs a reason: ${line.slice(0, 40)}…`);
    assert.ok(line.length > 80, `the reason must be a sentence: ${line.slice(0, 40)}…`);
  }
});

test('S6.2 no payment gateway or card library is a dependency', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const banned = /stripe|paymob|fawry|paypal|braintree|checkout\.com|square|hyperpay/i;
  for (const dep of deps) assert.ok(!banned.test(dep), `banned dependency: ${dep}`);
  assert.deepEqual(deps.sort(), ['ejs', 'express', 'mysql2', 'playwright-core']);
});

test('S6.3 nothing in src/ spawns work outside the request', () => {
  // src/public ships to the browser (landing animation timers live and die
  // with the page); the guard is about server/client-node work outside a
  // request, so browser assets are out of scope.
  const files = walk(path.join(ROOT, 'src'))
    .filter((f) => !f.includes(path.join('src', 'public') + path.sep))
    .concat(walk(path.join(ROOT, 'client')));
  const banned = [
    [/require\(['"]node:child_process['"]\)/, 'child_process'],
    [/require\(['"]node:worker_threads['"]\)/, 'worker_threads'],
    [/new Worker\(/, 'Worker'],
    [/socket\.io|websocket|ws\.Server/i, 'websocket'],
    [/require\(['"](?:redis|ioredis)['"]\)/, 'redis client'],
    [/setInterval\(/, 'setInterval (a daemon in disguise)'],
    [/bull|bee-queue|agenda/i, 'queue'],
  ];
  const hits = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [re, name] of banned) {
      if (re.test(text)) hits.push(`${path.relative(ROOT, file)}: ${name}`);
    }
  }
  assert.deepEqual(hits, [], hits.join('\n'));
});

test('S6.4 no installed dependency needs a compiler', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = Object.keys(pkg.dependencies);
  const offenders = [];
  for (const dep of deps) {
    const dir = path.join(ROOT, 'node_modules', dep);
    if (!fs.existsSync(dir)) continue;
    if (fs.existsSync(path.join(dir, 'binding.gyp'))) offenders.push(`${dep}: binding.gyp`);
    const natives = fs
      .readdirSync(dir, { recursive: true })
      .filter((f) => String(f).endsWith('.node'));
    if (natives.length) offenders.push(`${dep}: ${natives.length} compiled .node file(s)`);
  }
  assert.deepEqual(offenders, [], offenders.join('\n'));
});

test('S6.5 the deploy guide carries the exact host steps, including a five-minute cron', () => {
  const text = read('DEPLOY.md');
  assert.match(text, /app\.js/, 'startup file must be named');
  assert.match(text, /Setup Node\.js App/, 'the cPanel screen must be named');
  assert.match(text, /npm ci --omit=dev/);
  assert.match(text, /\*\/5 \* \* \* \*/, 'the cron line must be five-minute');
  assert.match(text, /cron\.js/);
  assert.match(text, /restart\.txt/, 'Passenger needs a restart step');
  // The forbidden cron frequencies are called out as well.
  assert.match(text, /minimum/i);
});

test('S6.6 the offline rule is written into the API document', () => {
  const text = read('API.md');
  assert.match(text, /offline/i);
  assert.match(text, /never lock|must not lock|keeps selling/i);
  assert.match(text, /signed/i);
  // One paragraph, not a footnote: it must mention both halves of the rule.
  assert.match(text, /expires_at|expiry/i);
});
