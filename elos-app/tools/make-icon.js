// Generates build/icon.png (512x512) with no dependencies, so the
// installer icon lives in source as code instead of a binary blob.
// Temo identity: ink-teal ground, cream T, gold dot.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const S = 512;
const px = new Uint8Array(S * S * 4);
const INK = [10, 18, 21, 255];
const CREAM = [246, 242, 234, 255];
const GOLD = [215, 161, 60, 255];

function set(x, y, c) {
  if (x < 0 || y < 0 || x >= S || y >= S) return;
  const i = (y * S + x) * 4;
  px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = c[3];
}
function rect(x0, y0, x1, y1, c) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) set(x, y, c);
}

rect(0, 0, S, S, INK);
// Gold frame
rect(36, 36, 476, 46, GOLD); rect(36, 466, 476, 476, GOLD);
rect(36, 36, 46, 476, GOLD); rect(466, 36, 476, 476, GOLD);
// Letter T: top bar + stem
rect(146, 130, 366, 190, CREAM);
rect(226, 130, 286, 382, CREAM);
// Gold dot
for (let y = 356; y < 404; y++)
  for (let x = 356; x < 404; x++)
    if ((x - 380) ** 2 + (y - 380) ** 2 <= 24 ** 2) set(x, y, GOLD);

// Minimal PNG encoder (RGBA, filter 0 per scanline).
const crcTable = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
const raw = Buffer.alloc(S * (S * 4 + 1));
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  Buffer.from(px.buffer, y * S * 4, S * 4).copy(raw, y * (S * 4 + 1) + 1);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'build', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log('icon written:', out, png.length, 'bytes');
