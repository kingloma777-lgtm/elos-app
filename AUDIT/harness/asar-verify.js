'use strict';
/**
 * Minimal ASAR reader — enough to prove that the source tree in D:/elos-full is
 * the code that actually ships inside the installed app.asar.
 *
 * Format: [u32 4][u32 pickleSize][u32 jsonSize][u32 jsonLen][json][blobs...]
 */
const fs = require('fs');
const crypto = require('crypto');

const ASAR = 'C:/Program Files/ELOS/ELOS Accounting/resources/app.asar';

function loadAsar(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const pickleSize = head.readUInt32LE(4);
  const jsonLen = head.readUInt32LE(12);
  const jsonBuf = Buffer.alloc(jsonLen);
  fs.readSync(fd, jsonBuf, 0, jsonLen, 16);
  const header = JSON.parse(jsonBuf.toString('utf8'));
  const dataStart = 8 + pickleSize;
  function read(rel) {
    let node = header;
    for (const part of rel.split('/')) node = node.files[part];
    if (!node || node.files) return null;
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, dataStart + Number(node.offset));
    return buf;
  }
  function list(dir = '', node = header, out = []) {
    for (const [name, child] of Object.entries(node.files || {})) {
      const p = dir ? `${dir}/${name}` : name;
      if (child.files) list(p, child, out); else out.push({ path: p, size: child.size });
    }
    return out;
  }
  return { read, list, close: () => fs.closeSync(fd) };
}

const asar = loadAsar(ASAR);
const entries = asar.list();
const html = entries.filter((e) => /^renderer\/[^/]+\.html$/.test(e.path));
console.log('files in asar:', entries.length);
console.log('renderer html in asar:', html.length);

const REF = 'D:/elos-full/renderer';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
let same = 0; let diff = 0; const missing = [];
for (const e of html) {
  const name = e.path.replace('renderer/', '');
  const refPath = `${REF}/${name}`;
  if (!fs.existsSync(refPath)) { missing.push(name); continue; }
  const a = asar.read(e.path);
  const b = fs.readFileSync(refPath);
  if (sha(a) === sha(b)) same += 1; else { diff += 1; console.log('DIFF', name, a.length, b.length); }
}
console.log(`identical: ${same}  different: ${diff}  not-in-tree: ${missing.length}`);
if (missing.length) console.log('not in tree:', missing.join(', '));

// a couple of backend files too
for (const p of ['db.js', 'main.js', 'preload.js', 'package.json']) {
  const a = asar.read(p);
  const b = fs.readFileSync(`D:/elos-full/${p}`);
  console.log(p, sha(a) === sha(b) ? 'identical' : 'DIFF', a.length);
}
asar.close();
