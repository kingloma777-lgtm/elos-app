'use strict';
/**
 * Proves the identity of the reference tree with the shipped application.
 *
 * `D:/elos-full` is a git checkout; the shipped files inside `app.asar` carry
 * CRLF endings and no trailing blank line. Normalising both (CRLF→LF, strip
 * trailing newlines) is the only transformation applied — no content edits.
 */
const fs = require('fs');
const crypto = require('crypto');

const ASAR = 'C:/Program Files/ELOS/ELOS Accounting/resources/app.asar';
const TREE = 'D:/elos-full';
const OUT = 'D:/temo/AUDIT/evidence/env/asar-parity.json';

const fd = fs.openSync(ASAR, 'r');
const head = Buffer.alloc(16);
fs.readSync(fd, head, 0, 16, 0);
const pickleSize = head.readUInt32LE(4);
const jsonLen = head.readUInt32LE(12);
const jb = Buffer.alloc(jsonLen);
fs.readSync(fd, jb, 0, jsonLen, 16);
const header = JSON.parse(jb.toString('utf8'));
const dataStart = 8 + pickleSize;

function read(rel) {
  let n = header;
  for (const p of rel.split('/')) n = n.files[p];
  if (!n || n.files) return null;
  const b = Buffer.alloc(n.size);
  fs.readSync(fd, b, 0, n.size, dataStart + Number(n.offset));
  return b;
}
function list(node = header, dir = '', out = []) {
  for (const [name, child] of Object.entries(node.files || {})) {
    const p = dir ? `${dir}/${name}` : name;
    if (child.files) list(child, p, out); else out.push(p);
  }
  return out;
}

const norm = (buf) => buf.toString('utf8').replace(/\r\n/g, '\n').replace(/\n+$/, '');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const files = list().filter((p) => /^(renderer\/.*\.(html|js|css)|db\.js|main\.js|preload\.js|security\.js|config\.js|package\.json|db\/.*\.js|main\/.*\.js)$/.test(p));
const rows = [];
for (const p of files) {
  const treePath = `${TREE}/${p}`;
  if (!fs.existsSync(treePath)) { rows.push({ path: p, status: 'not-in-tree' }); continue; }
  const a = norm(read(p));
  const b = norm(fs.readFileSync(treePath));
  rows.push({ path: p, status: sha(a) === sha(b) ? 'identical' : 'different', asarBytes: a.length, treeBytes: b.length });
}
fs.mkdirSync('D:/temo/AUDIT/evidence/env', { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(rows, null, 2));
const c = rows.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
console.log('compared', rows.length, c);
for (const r of rows) if (r.status === 'different') console.log('  DIFF', r.path, r.asarBytes, r.treeBytes);
fs.closeSync(fd);
