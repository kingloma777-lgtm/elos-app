'use strict';
// Chunked AES-256-GCM encryption for Temo hub backups.
//
// Wire format (all integers big-endian):
//   magic        8 bytes   "TMOHUB1\0"
//   header_len   uint32
//   header       JSON      { v, alg, kdf:{name,N,r,p,salt}, base_nonce,
//                            chunk_size, plaintext_size, plaintext_sha256,
//                            created_at }
//   frames       repeated: uint32 frame_len, ciphertext||tag(16)
//                frame_len counts ciphertext+tag. The last frame is the
//                final chunk (possibly empty, for empty / chunk-aligned
//                plaintext); there is no frame after it.
//
// Each chunk uses nonce = base_nonce XOR chunk_index (96-bit), and
// AAD = header_bytes || uint64(chunk_index) || final_flag(0|1). So chunks
// cannot be reordered, dropped, truncated, spliced from another backup, or
// have their header edited without GCM verification failing. The plaintext
// SHA-256 in the (authenticated) header is checked again after decryption.
//
// KEY MANAGEMENT — read this before shipping:
//   key = scrypt(licenceKey || 0x00 || deviceSecret, random salt)
//   * The hub server only ever sees ciphertext. It CANNOT decrypt a backup
//     and CANNOT recover one for a customer. There is no reset, no escrow,
//     no support override. That is the point, and also the risk.
//   * Losing EITHER the licence key or the device secret makes every backup
//     encrypted under them permanently unreadable. A dead disk that held the
//     only copy of the device secret therefore also kills the cloud backup
//     that was supposed to survive the dead disk — unless the secret (or a
//     recovery copy of it) is stored somewhere else.
//   * Restoring on a NEW device needs the SAME device secret, so the secret
//     must be exportable/transferable by the merchant (recovery key shown at
//     setup, printed/stored offline), or `deviceSecret` must in practice be
//     a merchant-held recovery secret rather than a hardware-bound value.
//     Do not bind it to hardware that cannot be reproduced after a failure.
//   * Licence rekey/transfer changes the licence half of the key material:
//     old backups become unreadable unless re-encrypted under the new key
//     before the old key is dropped.
//   * Anyone holding licence key + device secret can decrypt. Protect the
//     secret at rest with the OS keystore (Electron safeStorage / DPAPI on
//     Windows), never in the renderer, never in a plain settings row, never
//     sent to the hub.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAGIC = Buffer.from('TMOHUB1\0', 'latin1');
const TAG_LEN = 16;
const NONCE_LEN = 12;
const SALT_LEN = 16;
const DEFAULT_CHUNK_SIZE = 1024 * 1024;
const MAX_HEADER_LEN = 64 * 1024;
const SCRYPT = { N: 16384, r: 8, p: 1, keyLen: 32 };

class CryptoError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'CryptoError';
    this.code = code; // bad_format | tampered | wrong_key_or_tampered | integrity
  }
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

function deriveKey({ licenceKey, deviceSecret, salt, params } = {}) {
  if (!licenceKey || typeof licenceKey !== 'string') {
    throw new CryptoError('bad_format', 'licenceKey is required for key derivation');
  }
  if (!deviceSecret || (typeof deviceSecret !== 'string' && !Buffer.isBuffer(deviceSecret))) {
    throw new CryptoError('bad_format', 'deviceSecret is required for key derivation');
  }
  const p = { ...SCRYPT, ...(params || {}) };
  const material = Buffer.concat([
    Buffer.from(licenceKey, 'utf8'),
    Buffer.from([0]),
    Buffer.isBuffer(deviceSecret) ? deviceSecret : Buffer.from(deviceSecret, 'utf8'),
  ]);
  try {
    return crypto.scryptSync(material, salt, p.keyLen, {
      N: p.N, r: p.r, p: p.p, maxmem: 256 * 1024 * 1024,
    });
  } finally {
    material.fill(0);
  }
}

function resolveKey(opts, salt, kdfParams) {
  if (opts.key) {
    if (!Buffer.isBuffer(opts.key) || opts.key.length !== 32) {
      throw new CryptoError('bad_format', 'key must be a 32-byte Buffer');
    }
    return { key: opts.key, owned: false };
  }
  return {
    key: deriveKey({ licenceKey: opts.licenceKey, deviceSecret: opts.deviceSecret, salt, params: kdfParams }),
    owned: true,
  };
}

function chunkNonce(baseNonce, index) {
  const nonce = Buffer.from(baseNonce);
  let n = BigInt(index);
  for (let i = NONCE_LEN - 1; i >= NONCE_LEN - 8 && n > 0n; i--) {
    nonce[i] ^= Number(n & 0xffn);
    n >>= 8n;
  }
  return nonce;
}

function chunkAad(headerBytes, index, isFinal) {
  const tail = Buffer.alloc(9);
  tail.writeBigUInt64BE(BigInt(index), 0);
  tail[8] = isFinal ? 1 : 0;
  return Buffer.concat([headerBytes, tail]);
}

function buildHeader({ salt, baseNonce, chunkSize, plaintextSize, plaintextSha256, kdfParams }) {
  return Buffer.from(JSON.stringify({
    v: 1,
    alg: 'AES-256-GCM',
    kdf: { name: 'scrypt', N: kdfParams.N, r: kdfParams.r, p: kdfParams.p, salt: salt.toString('base64') },
    base_nonce: baseNonce.toString('base64'),
    chunk_size: chunkSize,
    plaintext_size: plaintextSize,
    plaintext_sha256: plaintextSha256,
    created_at: new Date().toISOString(),
  }), 'utf8');
}

function encryptChunk(key, headerBytes, baseNonce, index, plaintext, isFinal) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, chunkNonce(baseNonce, index), { authTagLength: TAG_LEN });
  cipher.setAAD(chunkAad(headerBytes, index, isFinal));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const frame = Buffer.concat([ct, cipher.getAuthTag()]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(frame.length, 0);
  return Buffer.concat([len, frame]);
}

function decryptChunk(key, headerBytes, baseNonce, index, frame, isFinal) {
  if (frame.length < TAG_LEN) throw new CryptoError('tampered', `chunk ${index} too short`);
  const ct = frame.subarray(0, frame.length - TAG_LEN);
  const tag = frame.subarray(frame.length - TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, chunkNonce(baseNonce, index), { authTagLength: TAG_LEN });
  decipher.setAAD(chunkAad(headerBytes, index, isFinal));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    // GCM cannot distinguish wrong key from tampering; say so honestly.
    throw new CryptoError('wrong_key_or_tampered', `chunk ${index} failed authentication (wrong licence/device secret, or data was altered)`);
  }
}

function parseHeaderPrefix(buf) {
  if (buf.length < MAGIC.length + 4) throw new CryptoError('bad_format', 'file too short for hub backup header');
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new CryptoError('bad_format', 'not a Temo hub backup (bad magic)');
  const headerLen = buf.readUInt32BE(MAGIC.length);
  if (headerLen === 0 || headerLen > MAX_HEADER_LEN) throw new CryptoError('bad_format', 'implausible header length');
  return headerLen;
}

function parseHeader(headerBytes) {
  let header;
  try {
    header = JSON.parse(headerBytes.toString('utf8'));
  } catch {
    throw new CryptoError('bad_format', 'backup header is not valid JSON');
  }
  if (header.v !== 1 || header.alg !== 'AES-256-GCM' || !header.kdf || header.kdf.name !== 'scrypt') {
    throw new CryptoError('bad_format', 'unsupported backup format/version');
  }
  const salt = Buffer.from(header.kdf.salt || '', 'base64');
  const baseNonce = Buffer.from(header.base_nonce || '', 'base64');
  if (salt.length < 8 || baseNonce.length !== NONCE_LEN) throw new CryptoError('bad_format', 'backup header missing salt/nonce');
  if (!Number.isInteger(header.chunk_size) || header.chunk_size <= 0 || header.chunk_size > 64 * 1024 * 1024) {
    throw new CryptoError('bad_format', 'backup header has implausible chunk_size');
  }
  return { header, salt, baseNonce };
}

// ---- Buffer API (small payloads, e.g. optional sync-envelope encryption) ----

function encryptBuffer(plaintext, opts = {}) {
  if (!Buffer.isBuffer(plaintext)) plaintext = Buffer.from(plaintext);
  const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE;
  const salt = opts.salt || crypto.randomBytes(SALT_LEN);
  const baseNonce = crypto.randomBytes(NONCE_LEN);
  const kdfParams = { ...SCRYPT, ...(opts.kdfParams || {}) };
  const headerBytes = buildHeader({
    salt, baseNonce, chunkSize,
    plaintextSize: plaintext.length,
    plaintextSha256: sha256Buffer(plaintext),
    kdfParams,
  });
  const { key, owned } = resolveKey(opts, salt, kdfParams);
  try {
    const parts = [MAGIC];
    const len = Buffer.alloc(4);
    len.writeUInt32BE(headerBytes.length, 0);
    parts.push(len, headerBytes);
    let index = 0;
    if (plaintext.length === 0) {
      parts.push(encryptChunk(key, headerBytes, baseNonce, index, Buffer.alloc(0), true));
    } else {
      for (let off = 0; off < plaintext.length; off += chunkSize, index++) {
        const slice = plaintext.subarray(off, Math.min(off + chunkSize, plaintext.length));
        const isFinal = off + chunkSize >= plaintext.length;
        parts.push(encryptChunk(key, headerBytes, baseNonce, index, slice, isFinal));
      }
    }
    return Buffer.concat(parts);
  } finally {
    if (owned) key.fill(0);
  }
}

function decryptBuffer(data, opts = {}) {
  if (!Buffer.isBuffer(data)) data = Buffer.from(data);
  const headerLen = parseHeaderPrefix(data);
  const headerStart = MAGIC.length + 4;
  if (data.length < headerStart + headerLen) throw new CryptoError('tampered', 'truncated backup header');
  const headerBytes = data.subarray(headerStart, headerStart + headerLen);
  const { header, salt, baseNonce } = parseHeader(headerBytes);
  const { key, owned } = resolveKey(opts, salt, header.kdf);
  try {
    const out = [];
    let off = headerStart + headerLen;
    let index = 0;
    let sawFinal = false;
    while (off < data.length) {
      if (sawFinal) throw new CryptoError('tampered', 'trailing data after final chunk');
      if (off + 4 > data.length) throw new CryptoError('tampered', 'truncated frame length');
      const frameLen = data.readUInt32BE(off);
      off += 4;
      if (frameLen < TAG_LEN || frameLen > header.chunk_size + TAG_LEN) {
        throw new CryptoError('tampered', `implausible frame length at chunk ${index}`);
      }
      if (off + frameLen > data.length) throw new CryptoError('tampered', `truncated chunk ${index}`);
      const isFinal = off + frameLen === data.length;
      // A non-final chunk must be exactly chunk_size; final may be shorter.
      // We don't know finality until we see EOF, which the AAD binds: trying
      // the wrong final flag fails authentication, so no ambiguity.
      out.push(decryptChunk(key, headerBytes, baseNonce, index, data.subarray(off, off + frameLen), isFinal));
      sawFinal = isFinal;
      off += frameLen;
      index++;
    }
    if (!sawFinal) throw new CryptoError('tampered', 'backup has no chunks (truncated)');
    const plaintext = Buffer.concat(out);
    if (plaintext.length !== header.plaintext_size) {
      throw new CryptoError('integrity', 'decrypted size does not match header');
    }
    if (sha256Buffer(plaintext) !== header.plaintext_sha256) {
      throw new CryptoError('integrity', 'decrypted SHA-256 does not match header');
    }
    if (opts.expectedSha256 && sha256Buffer(plaintext) !== opts.expectedSha256) {
      throw new CryptoError('integrity', 'decrypted SHA-256 does not match expected value');
    }
    return plaintext;
  } finally {
    if (owned) key.fill(0);
  }
}

// ---- Streaming file API (large DB files; never loads whole file) ----

async function encryptFile(srcPath, dstPath, opts = {}) {
  const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE;
  const stat = await fs.promises.stat(srcPath);
  if (!stat.isFile()) throw new CryptoError('bad_format', `not a file: ${srcPath}`);
  // First pass: plaintext hash for the authenticated header. Second pass
  // encrypts. If the file changes between passes the header hash will not
  // match the ciphertext content and restore will refuse it — fail-safe,
  // but callers should encrypt a quiesced snapshot (e.g. SQLite VACUUM INTO
  // output), never a live DB file being written.
  const plaintextSha256 = await sha256File(srcPath);
  const salt = crypto.randomBytes(SALT_LEN);
  const baseNonce = crypto.randomBytes(NONCE_LEN);
  const kdfParams = { ...SCRYPT, ...(opts.kdfParams || {}) };
  const headerBytes = buildHeader({
    salt, baseNonce, chunkSize,
    plaintextSize: stat.size, plaintextSha256, kdfParams,
  });
  const { key, owned } = resolveKey(opts, salt, kdfParams);
  const cipherHash = crypto.createHash('sha256');
  let ciphertextSize = 0;
  const out = fs.createWriteStream(dstPath, { flags: 'wx' });
  const write = async (buf) => {
    cipherHash.update(buf);
    ciphertextSize += buf.length;
    if (!out.write(buf)) await new Promise((res) => out.once('drain', res));
  };
  try {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(headerBytes.length, 0);
    await write(Buffer.concat([MAGIC, len, headerBytes]));
    let pending = Buffer.alloc(0);
    let index = 0;
    let seen = 0;
    for await (const chunk of fs.createReadStream(srcPath, { highWaterMark: chunkSize })) {
      seen += chunk.length;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      // Hold back the last full chunk: only EOF tells us which is final.
      while (pending.length > chunkSize) {
        await write(encryptChunk(key, headerBytes, baseNonce, index++, pending.subarray(0, chunkSize), false));
        pending = pending.subarray(chunkSize);
      }
    }
    if (seen !== stat.size) {
      throw new CryptoError('integrity', 'source file changed size while encrypting; refusing to produce a backup of a moving target');
    }
    await write(encryptChunk(key, headerBytes, baseNonce, index, pending, true));
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    return {
      plaintext_size: stat.size,
      plaintext_sha256: plaintextSha256,
      ciphertext_size: ciphertextSize,
      ciphertext_sha256: cipherHash.digest('hex'),
      chunk_size: chunkSize,
    };
  } catch (err) {
    out.destroy();
    await fs.promises.unlink(dstPath).catch(() => {});
    throw err;
  } finally {
    if (owned) key.fill(0);
  }
}

async function decryptFile(srcPath, dstPath, opts = {}) {
  if (!opts.overwrite && fs.existsSync(dstPath)) {
    throw new CryptoError('bad_format', `refusing to overwrite existing file: ${dstPath}`);
  }
  const tmpPath = `${dstPath}.partial-${crypto.randomBytes(6).toString('hex')}`;
  const plainHash = crypto.createHash('sha256');
  let header = null;
  let headerBytes = null;
  let baseNonce = null;
  let key = null;
  let owned = false;
  let plaintextSize = 0;
  const out = fs.createWriteStream(tmpPath, { flags: 'wx' });
  const write = async (buf) => {
    plainHash.update(buf);
    plaintextSize += buf.length;
    if (!out.write(buf)) await new Promise((res) => out.once('drain', res));
  };
  try {
    let buf = Buffer.alloc(0);
    let stage = 'prefix'; // prefix -> header -> frames
    let headerLen = 0;
    let index = 0;
    // Frames are decrypted one behind the read head: a frame is only known
    // non-final once bytes exist after it; the last frame at EOF is final.
    let heldFrame = null;
    const flushHeld = async (isFinal) => {
      if (!heldFrame) return;
      const pt = decryptChunk(key, headerBytes, baseNonce, index++, heldFrame, isFinal);
      heldFrame = null;
      await write(pt);
    };
    for await (const chunk of fs.createReadStream(srcPath, { highWaterMark: 1024 * 1024 })) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        if (stage === 'prefix') {
          if (buf.length < MAGIC.length + 4) break;
          headerLen = parseHeaderPrefix(buf);
          buf = buf.subarray(MAGIC.length + 4);
          stage = 'header';
        } else if (stage === 'header') {
          if (buf.length < headerLen) break;
          headerBytes = Buffer.from(buf.subarray(0, headerLen));
          buf = buf.subarray(headerLen);
          const parsed = parseHeader(headerBytes);
          header = parsed.header;
          baseNonce = parsed.baseNonce;
          ({ key, owned } = resolveKey(opts, parsed.salt, header.kdf));
          stage = 'frames';
        } else {
          if (buf.length < 4) break;
          const frameLen = buf.readUInt32BE(0);
          if (frameLen < TAG_LEN || frameLen > header.chunk_size + TAG_LEN) {
            throw new CryptoError('tampered', `implausible frame length at chunk ${index}`);
          }
          if (buf.length < 4 + frameLen) break;
          const frame = Buffer.from(buf.subarray(4, 4 + frameLen));
          buf = buf.subarray(4 + frameLen);
          await flushHeld(false); // a following frame exists => held was not final
          heldFrame = frame;
        }
      }
    }
    if (stage !== 'frames') throw new CryptoError('tampered', 'truncated backup (incomplete header)');
    if (buf.length !== 0) throw new CryptoError('tampered', 'truncated final chunk');
    if (!heldFrame) throw new CryptoError('tampered', 'backup has no chunks (truncated)');
    await flushHeld(true);
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    const plaintextSha256 = plainHash.digest('hex');
    if (plaintextSize !== header.plaintext_size) {
      throw new CryptoError('integrity', 'decrypted size does not match header');
    }
    if (plaintextSha256 !== header.plaintext_sha256) {
      throw new CryptoError('integrity', 'decrypted SHA-256 does not match header');
    }
    if (opts.expectedSha256 && plaintextSha256 !== opts.expectedSha256) {
      throw new CryptoError('integrity', 'decrypted SHA-256 does not match expected value');
    }
    // Only now, fully verified, does anything appear at dstPath.
    await fs.promises.rename(tmpPath, dstPath);
    return {
      plaintext_size: plaintextSize,
      plaintext_sha256: plaintextSha256,
      created_at: header.created_at,
      path: dstPath,
    };
  } catch (err) {
    out.destroy();
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw err;
  } finally {
    if (owned && key) key.fill(0);
  }
}

module.exports = {
  CryptoError,
  deriveKey,
  encryptBuffer,
  decryptBuffer,
  encryptFile,
  decryptFile,
  sha256Buffer,
  sha256File,
  DEFAULT_CHUNK_SIZE,
  // exposed for tests / format inspection; contains no secret material
  _internals: { MAGIC, parseHeaderPrefix, parseHeader },
};
