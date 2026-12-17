#!/usr/bin/env node
'use strict';
// Checks the things the host cares about, before a deploy rather than after.
// Exit code 0 means every check passed. Run with `npm run preflight`.
const fs = require('node:fs');
const path = require('node:path');
// Loads .env the same way the app does, so the checks see the real values.
require('../src/config');

const ROOT = path.join(__dirname, '..');
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walk(full, acc);
    } else if (entry.name.endsWith('.js')) acc.push(full);
  }
  return acc;
}

// 1. Node version: the host runs 24, the code must not need anything newer.
const major = Number(process.versions.node.split('.')[0]);
check('node >= 20', major >= 20, `running ${process.version}`);

// 2. Startup file at the app root, and it listens.
const entry = path.join(ROOT, 'app.js');
const entryText = fs.existsSync(entry) ? fs.readFileSync(entry, 'utf8') : '';
check('app.js exists at the app root', fs.existsSync(entry));
check('app.js calls listen()', /app\.listen\(/.test(entryText));
check('cron.js exists', fs.existsSync(path.join(ROOT, 'cron.js')));

// 3. No native dependencies: nothing may need a compiler on the host.
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const offenders = [];
for (const dep of Object.keys(pkg.dependencies || {})) {
  const dir = path.join(ROOT, 'node_modules', dep);
  if (!fs.existsSync(dir)) continue;
  if (fs.existsSync(path.join(dir, 'binding.gyp'))) offenders.push(dep + ': binding.gyp');
  const natives = fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith('.node'));
  if (natives.length) offenders.push(dep + ': compiled binary');
}
check('no dependency needs compiling', offenders.length === 0, offenders.join(', '));

// 4. No work outside a request.
const banned = [
  [/require\(['"]node:child_process['"]\)/, 'child_process'],
  [/require\(['"]node:worker_threads['"]\)/, 'worker_threads'],
  [/setInterval\(/, 'setInterval'],
  [/require\(['"]redis['"]\)|require\(['"]ioredis['"]\)/, 'redis'],
  [/socket\.io|new WebSocket\(/, 'websocket'],
];
const spawn = [];
for (const file of walk(path.join(ROOT, 'src'))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const [re, label] of banned) {
    if (re.test(text)) spawn.push(`${path.relative(ROOT, file)}: ${label}`);
  }
}
check('no daemon, worker, queue or socket', spawn.length === 0, spawn.join(', '));

// 5. Secrets and keys.
const env = process.env;
check('APP_SECRET is set and long', (env.APP_SECRET || '').length >= 32, `${(env.APP_SECRET || '').length} chars`);
check('CRON_SECRET is set', Boolean(env.CRON_SECRET));
const pub = path.join(ROOT, 'config', 'licence-public.pem');
const priv = path.resolve(ROOT, env.LICENCE_PRIVATE_KEY_PATH || 'secrets/licence-private.pem');
check('licence public key present', fs.existsSync(pub), path.relative(ROOT, pub));
check('licence private key present', fs.existsSync(priv), path.relative(ROOT, priv));
if (process.platform === 'win32') {
  // NTFS has no POSIX mode bits; the check is meaningful on the Linux host only.
  console.log('SKIP  private key is not world-readable  — NTFS, checked on the host');
} else {
  check(
    'private key is not world-readable',
    !fs.existsSync(priv) || (fs.statSync(priv).mode & 0o077) === 0,
    fs.existsSync(priv) ? (fs.statSync(priv).mode & 0o777).toString(8) : 'missing'
  );
}

// 6. Database settings look like a cPanel database name.
check('DB_NAME is set', Boolean(env.DB_NAME), env.DB_NAME || 'unset');
check(
  'DB_HOST is localhost (shared hosting)',
  ['127.0.0.1', 'localhost'].includes(env.DB_HOST || '127.0.0.1'),
  env.DB_HOST || 'default'
);

// 7. Prices live in exactly one file.
const prices = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'prices.json'), 'utf8'));
check('config/prices.json parses', Boolean(prices.plans && prices.addons));
check(
  'no view hardcodes a price',
  !walk(path.join(ROOT, 'src', 'views'))
    .filter((f) => f.endsWith('.ejs'))
    .some((f) => {
      const t = fs.readFileSync(f, 'utf8');
      return Object.values(prices.plans).some(
        (p) => Number(p.amount_egp) > 0 && t.includes(String(p.amount_egp))
      );
    })
);

// 8. The cron line in the deploy guide is five-minute, not faster.
const deploy = fs.readFileSync(path.join(ROOT, 'DEPLOY.md'), 'utf8');
check('deploy guide has a five-minute cron', /\*\/5 \* \* \* \*/.test(deploy));
check('deploy guide does not use * * * * *', !/^\s*\* \* \* \* \*/m.test(deploy));

// 9. Mail: status/issue codes only, never a secret. 'off' is an honest
// supported state (reset answers 503); a half-configured live/sink mode is
// a deploy failure. No connection is opened here — scripts/mail-check.js
// --verify does the no-send SMTP check explicitly.
const mailer = require('../src/mailer');
const mailStatus = mailer.status();
check(
  'NODE_ENV is explicit and recognised',
  ['production', 'staging', 'development', 'test'].includes(
    String(env.NODE_ENV || '').trim().toLowerCase()
  ),
  'NODE_ENV=' + (env.NODE_ENV || 'unset')
    + ' (unset gets production-grade mail rules and no sink, but name it)'
);
check(
  'mail mode is coherent',
  mailStatus.mode === 'off' || mailStatus.configured,
  'mode=' + mailStatus.mode + ' environment=' + mailStatus.environment
    + (mailStatus.from_domain ? ' from_domain=' + mailStatus.from_domain : '')
    + (mailStatus.issues.length ? ' issues=' + mailStatus.issues.join(',') : '')
);

// 10. Tajawal copies the CSS references must actually be on disk; they are
// generated from the single tracked source in elos-app/src/assets/fonts/.
const { FILES: FONT_FILES, DEST: FONT_DEST } = require('./copy-fonts');
const missingFonts = FONT_FILES.filter((name) => !fs.existsSync(path.join(FONT_DEST, name)));
check(
  'Tajawal font copies present (npm run fonts)',
  missingFonts.length === 0,
  missingFonts.length ? 'missing: ' + missingFonts.join(', ') : FONT_FILES.length + ' files'
);

const failed = results.filter((r) => !r.ok);
console.log('');
console.log(`${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
