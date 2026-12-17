#!/usr/bin/env node
'use strict';
// Tajawal woff2 files have ONE tracked source in this repo:
// elos-app/src/assets/fonts/ (desktop). temo-web serves copies from
// src/public/fonts/, which are git-ignored build output — never commit a
// second binary copy. Run `npm run fonts` after cloning the full repo
// (or before zipping temo-web for the host). If the copies are already
// present (zip deploy), this is a no-op.
const fs = require('node:fs');
const path = require('node:path');

const DEST = path.join(__dirname, '..', 'src', 'public', 'fonts');
const SOURCE = path.join(__dirname, '..', '..', 'elos-app', 'src', 'assets', 'fonts');
const FILES = [400, 500, 700, 800, 900].flatMap((w) => [
  `tajawal-arabic-${w}.woff2`,
  `tajawal-latin-${w}.woff2`,
]);

function isWoff2(file) {
  try {
    return fs.readFileSync(file).subarray(0, 4).toString() === 'wOF2';
  } catch {
    return false;
  }
}

function copyFonts() {
  fs.mkdirSync(DEST, { recursive: true });
  const missing = [];
  for (const name of FILES) {
    const dest = path.join(DEST, name);
    if (isWoff2(dest)) continue;
    const source = path.join(SOURCE, name);
    if (!isWoff2(source)) {
      missing.push(name);
      continue;
    }
    fs.copyFileSync(source, dest);
  }
  return missing;
}

if (require.main === module) {
  const missing = copyFonts();
  if (missing.length) {
    console.error(
      'Missing Tajawal fonts: ' + missing.join(', ') +
      '\nTracked source is elos-app/src/assets/fonts/ — clone the full repo ' +
      'or ship src/public/fonts/ with the deploy zip.'
    );
    process.exit(1);
  }
  console.log('Tajawal fonts ready in src/public/fonts/ (' + FILES.length + ' files)');
}

module.exports = { copyFonts, FILES, DEST, SOURCE };
