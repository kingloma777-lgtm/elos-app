#!/usr/bin/env node
'use strict';
// Emits the `production` block of the desktop app's packaged key set
// (elos-app/config/licence-keys.json) from the public keys in this repo.
//
//   node scripts/key-manifest.js                 -> print to stdout
//   node scripts/key-manifest.js --out <file>    -> write to a file
//
// Two files are read:
//   config/licence-public.pem            the current signing key   (required)
//   config/licence-public.previous.pem   the previous key, kept while old
//                                        clients are still in the field (optional)
//
// The output is copied into the desktop repository by a human, on purpose:
// the desktop never reads its trust anchor over the network, and this script
// never writes into the other repository.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const outIndex = process.argv.indexOf('--out');
const outPath = outIndex !== -1 ? path.resolve(process.argv[outIndex + 1]) : null;

function kidOf(publicKey) {
  return crypto
    .createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex')
    .slice(0, 16);
}

function entry(file, role) {
  if (!fs.existsSync(file)) return null;
  const pem = fs.readFileSync(file, 'utf8').trim() + '\n';
  const key = crypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`${path.basename(file)} is ${key.asymmetricKeyType}, not Ed25519`);
  }
  return { kid: kidOf(key), role, publicKey: pem };
}

const current = entry(path.join(root, 'config', 'licence-public.pem'), 'current');
if (!current) {
  console.error('missing config/licence-public.pem — run `npm run keys` first');
  process.exit(1);
}

const previous = entry(path.join(root, 'config', 'licence-public.previous.pem'), 'previous');

// Order is trust order: current first. The client picks by kid, so order only
// matters for the human reading the file.
const production = previous ? [current, previous] : [current];

const manifest = { production };

const json = JSON.stringify(manifest, null, 2) + '\n';
if (outPath) {
  fs.writeFileSync(outPath, json);
  console.error(`wrote ${production.length} production key(s) to ${outPath}`);
} else {
  process.stdout.write(json);
}

console.error('');
for (const k of production) console.error(`  ${k.role.padEnd(8)} ${k.kid}`);
console.error('');
console.error('Merge the "production" array into elos-app/config/licence-keys.json.');
console.error('Ship that build BEFORE switching the server to a new signing key.');
