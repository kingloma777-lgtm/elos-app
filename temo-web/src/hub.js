'use strict';
// Sync hub + encrypted backup backend.
//
// The one rule everything here follows: the server stores opaque ciphertext
// and metadata, and can open none of it. Encryption (AES-256-GCM) and the key
// live on the desktop; this file validates the *shape* of the encryption
// header (algorithm name, IV/tag lengths, ciphertext hash) and never sees,
// derives, or asks for plaintext or a key.
//
// Identity is the licence, exactly as in src/licence.js: key + device
// fingerprint, evaluated by src/device.js. The hub never binds or rebinds a
// device — binding is an act that belongs to /api/licence/activate, where the
// merchant is present. Only a device verdict of 'same' may use the hub, so a
// leaked key alone (unbound, or bound to another machine) gets nothing.
//
// account_id and branch_id always come from the licence row. A client may
// send a branch *label* (free text for screens); it may not name an account
// or a branch id, and anything it sends under those names is ignored for
// scoping (a mismatched branch_id is refused, to surface client bugs).
//
// Trial decision: an active trial MAY use the hub, with the smaller
// config.hub.trialQuotaBytes ceiling. A trial that cannot back up or sync
// proves nothing about the product; the smaller quota bounds abuse from
// farmed trials. Suspended/revoked/expired licences are refused outright —
// but note the offline rule still holds: a hub refusal is not a lock signal
// and must never stop the till selling (see API.md).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('./db');
const audit = require('./audit');
const device = require('./device');
const licences = require('./licence');
const config = require('./config');

const ApiError = licences.ApiError;

const ENC = 'aes-256-gcm';
const ENC_CHUNKED = 'aes-256-gcm-chunked-v1';
const IV_BYTES = 12; // GCM standard nonce; the only length accepted
const TAG_BYTES = 16; // full GCM tag; truncated tags are refused
// Self-describing chunked blob (desktop client/hub-crypto.js): magic, a JSON
// header (KDF params, salt, base nonce — metadata, no key material), then
// length-prefixed AES-256-GCM frames each carrying its own 16-byte tag.
const CHUNKED_MAGIC = Buffer.from('TMOHUB1\0', 'latin1');
const CHUNKED_MAX_HEADER = 64 * 1024;
const STORAGE_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bin$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{8,128}$/;

// ---------------------------------------------------------------------------
// Pure logic. Everything in this section runs without MariaDB and is unit
// tested in test/hub.test.js.
// ---------------------------------------------------------------------------

function isPositiveInt(value) {
  return Number.isSafeInteger(value) && value > 0;
}

/** Parse an id/cursor arriving as a string; null when it is not one. */
function parsePositiveInt(value) {
  if (typeof value === 'number') return isPositiveInt(value) ? value : null;
  if (typeof value !== 'string' || !/^\d{1,19}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return isPositiveInt(n) ? n : null;
}

function parseCursor(value) {
  if (value === undefined || value === null || value === '' || value === '0' || value === 0) return 0;
  return parsePositiveInt(value);
}

function parseLimit(value, fallback, max) {
  const n = parsePositiveInt(value);
  return n === null ? fallback : Math.min(n, max);
}

/** Trial gets the smaller ceiling; every other active plan the full one. */
function quotaForPlan(plan, hubCfg = config.hub) {
  return plan === 'trial'
    ? Math.min(hubCfg.quotaBytes, hubCfg.trialQuotaBytes)
    : hubCfg.quotaBytes;
}

/**
 * May `incomingBytes` land on top of `usedBytes`? `pruneBytes` are bytes the
 * retention pass is about to delete as part of the same upload, so a branch
 * at quota can still rotate its oldest backup out instead of being stuck.
 */
function quotaDecision({ usedBytes, incomingBytes, quotaBytes, pruneBytes = 0 }) {
  const projectedBytes = usedBytes - pruneBytes + incomingBytes;
  return {
    allowed: incomingBytes >= 0 && projectedBytes <= quotaBytes,
    usedBytes,
    incomingBytes,
    pruneBytes,
    projectedBytes,
    quotaBytes,
    remainingBytes: Math.max(0, quotaBytes - projectedBytes),
  };
}

/**
 * Rows retention deletes: everything past the newest `keepN`, newest decided
 * by (created_at, id) so same-second uploads still order deterministically.
 * Pure: returns the rows, deletes nothing.
 */
function selectRetentionPrune(rows, keepN) {
  const sorted = [...rows].sort((a, b) => {
    const byTime = new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    return byTime !== 0 ? byTime : Number(b.id) - Number(a.id);
  });
  return sorted.slice(Math.max(0, keepN));
}

/** Bytes that fall out of retention when one more backup is added. */
function retentionPruneBytes(existingRows, keepN) {
  if (keepN <= 1) {
    return existingRows.reduce((sum, r) => sum + Number(r.size_bytes || 0), 0);
  }
  return selectRetentionPrune(existingRows, keepN - 1)
    .reduce((sum, r) => sum + Number(r.size_bytes || 0), 0);
}

function invalidHeader(messageAr) {
  return new ApiError(400, 'INVALID_ENCRYPTION_HEADER', messageAr, { retryable: false });
}

/**
 * Strict base64/base64url decode. Buffer.from(..., 'base64') silently skips
 * invalid characters, which would let a malformed header decode to something
 * other than what the client sent — so the alphabet is checked first and the
 * decoded bytes must re-encode to the same value.
 */
function decodeBase64Strict(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidHeader('حقل ' + field + ' مطلوب بصيغة base64.');
  }
  const v = value.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v) || v.length % 4 === 1) {
    throw invalidHeader('حقل ' + field + ' مش base64 صالح.');
  }
  const buf = Buffer.from(v, 'base64');
  const canonical = buf.toString('base64');
  const canonicalUrl = buf.toString('base64url');
  // Padded input must be exactly canonical; unpadded may be either alphabet.
  const ok = v.includes('=')
    ? v === canonical
    : v === canonical.replace(/=+$/, '') || v === canonicalUrl;
  if (!ok) {
    throw invalidHeader('حقل ' + field + ' مش base64 صالح.');
  }
  return buf;
}

/**
 * Validate the encryption header without touching plaintext: algorithm name
 * is exact, IV is 12 bytes, tag is 16 bytes. Returns canonical base64 for
 * storage so a later download hands back byte-identical header values.
 */
function validateEncHeader({ enc, iv, tag } = {}) {
  if (enc !== ENC) {
    throw invalidHeader('التشفير المطلوب aes-256-gcm بس.');
  }
  const ivBuf = decodeBase64Strict(iv, 'iv');
  const tagBuf = decodeBase64Strict(tag, 'tag');
  if (ivBuf.length !== IV_BYTES) throw invalidHeader('طول iv لازم يكون 12 بايت.');
  if (tagBuf.length !== TAG_BYTES) throw invalidHeader('طول tag لازم يكون 16 بايت.');
  return { enc: ENC, iv: ivBuf.toString('base64'), tag: tagBuf.toString('base64') };
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function isChunkedBlob(ciphertext) {
  return Buffer.isBuffer(ciphertext)
    && ciphertext.length > CHUNKED_MAGIC.length + 4
    && ciphertext.subarray(0, CHUNKED_MAGIC.length).equals(CHUNKED_MAGIC);
}

/**
 * Validate a TMOHUB1 chunked blob's structure without decrypting: magic,
 * header bounds and fields (algorithm, scrypt params, salt/base-nonce
 * lengths), then a frame walk proving the blob is neither truncated nor
 * padded and that frame plaintext lengths sum to the header's
 * plaintext_size. The GCM tags themselves can only be checked by the client
 * holding the key — that is the point of storing ciphertext.
 */
function validateChunkedBlob(ciphertext) {
  if (!isChunkedBlob(ciphertext)) {
    throw invalidHeader('البيانات مش بصيغة تشفير معروفة.');
  }
  const headerLen = ciphertext.readUInt32BE(CHUNKED_MAGIC.length);
  const headerStart = CHUNKED_MAGIC.length + 4;
  if (headerLen === 0 || headerLen > CHUNKED_MAX_HEADER
      || headerStart + headerLen > ciphertext.length) {
    throw invalidHeader('ترويسة التشفير مش صالحة.');
  }
  let header;
  try {
    header = JSON.parse(ciphertext.subarray(headerStart, headerStart + headerLen).toString('utf8'));
  } catch (_err) {
    throw invalidHeader('ترويسة التشفير مش صالحة.');
  }
  const kdf = header && header.kdf;
  const salt = kdf && typeof kdf.salt === 'string'
    ? (() => { try { return decodeBase64Strict(kdf.salt, 'salt'); } catch { return null; } })()
    : null;
  const baseNonce = header && typeof header.base_nonce === 'string'
    ? (() => { try { return decodeBase64Strict(header.base_nonce, 'base_nonce'); } catch { return null; } })()
    : null;
  const nOk = kdf && Number.isInteger(kdf.N) && kdf.N >= 1024 && kdf.N <= 1048576
    && (kdf.N & (kdf.N - 1)) === 0;
  if (!header || header.v !== 1 || header.alg !== 'AES-256-GCM'
      || !kdf || kdf.name !== 'scrypt' || !nOk
      || !Number.isInteger(kdf.r) || kdf.r < 1 || kdf.r > 32
      || !Number.isInteger(kdf.p) || kdf.p < 1 || kdf.p > 16
      || !salt || salt.length < 8 || salt.length > 64
      || !baseNonce || baseNonce.length !== IV_BYTES
      || !Number.isInteger(header.chunk_size)
      || header.chunk_size < 1024 || header.chunk_size > 16 * 1024 * 1024
      || !Number.isSafeInteger(header.plaintext_size) || header.plaintext_size < 0
      || !SHA256_RE.test(String(header.plaintext_sha256 || ''))) {
    throw invalidHeader('ترويسة التشفير مش صالحة.');
  }
  let offset = headerStart + headerLen;
  let plaintextBytes = 0;
  let frames = 0;
  while (offset < ciphertext.length) {
    if (offset + 4 > ciphertext.length) throw invalidHeader('البيانات المشفّرة ناقصة.');
    const frameLen = ciphertext.readUInt32BE(offset);
    offset += 4;
    if (frameLen < TAG_BYTES || frameLen > header.chunk_size + TAG_BYTES
        || offset + frameLen > ciphertext.length) {
      throw invalidHeader('البيانات المشفّرة ناقصة أو تالفة.');
    }
    const isFinal = offset + frameLen === ciphertext.length;
    if (!isFinal && frameLen !== header.chunk_size + TAG_BYTES) {
      throw invalidHeader('البيانات المشفّرة ناقصة أو تالفة.');
    }
    plaintextBytes += frameLen - TAG_BYTES;
    frames += 1;
    offset += frameLen;
  }
  if (frames === 0 || plaintextBytes !== header.plaintext_size) {
    throw invalidHeader('حجم البيانات المشفّرة مش مطابق لترويستها.');
  }
  return {
    enc: ENC_CHUNKED,
    iv: baseNonce.toString('base64'), // base nonce; per-chunk nonces derive from it
    tag: null, // each frame carries its own tag inside the blob
  };
}

/**
 * Validate one ciphertext blob against its header and (when the client sent
 * one) its claimed hash. Two accepted shapes: single-shot AES-256-GCM with
 * enc/iv/tag supplied alongside, or a self-describing TMOHUB1 chunked blob.
 * The hash is over the ciphertext, so checking it proves the bytes arrived
 * intact without opening them.
 */
function validateBlob({ enc, iv, tag, sha256 } = {}, ciphertext, maxBytes) {
  if (!Buffer.isBuffer(ciphertext) || ciphertext.length === 0) {
    throw new ApiError(400, 'EMPTY_BLOB', 'مفيش بيانات مشفّرة في الطلب.', { retryable: false });
  }
  if (ciphertext.length > maxBytes) {
    throw new ApiError(413, 'BLOB_TOO_LARGE', 'النسخة أكبر من الحد المسموح.', {
      retryable: false,
      extra: { max_bytes: maxBytes, size_bytes: ciphertext.length },
    });
  }
  let header;
  if (enc === ENC_CHUNKED || (!enc && !iv && !tag && isChunkedBlob(ciphertext))) {
    header = validateChunkedBlob(ciphertext);
  } else {
    header = validateEncHeader({ enc, iv, tag });
  }
  const digest = sha256Hex(ciphertext);
  if (sha256 !== undefined && sha256 !== null && sha256 !== '') {
    const claimed = String(sha256).trim().toLowerCase();
    if (!SHA256_RE.test(claimed) || claimed !== digest) {
      throw new ApiError(400, 'SHA256_MISMATCH', 'بصمة البيانات مش مطابقة للمحتوى.', {
        retryable: false,
      });
    }
  }
  return { ...header, sha256: digest, sizeBytes: ciphertext.length };
}

/** Free-text branch label for screens; control characters never survive. */
function cleanBranchLabel(value) {
  if (typeof value !== 'string') return null;
  const label = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  return label || null;
}

function cleanClientDate(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, 'INVALID_DATE', 'تاريخ ' + field + ' مش صالح.', { retryable: false });
  }
  // A clock a day ahead is a broken clock, not data worth storing as truth.
  if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    throw new ApiError(400, 'INVALID_DATE', 'تاريخ ' + field + ' في المستقبل.', { retryable: false });
  }
  return date;
}

/** Validate one sync envelope input (JSON form) into storable shape. */
function validateEnvelopeInput(input, hubCfg = config.hub) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ApiError(400, 'INVALID_ENVELOPE', 'مظروف المزامنة مش مظبوط.', { retryable: false });
  }
  const seq = parsePositiveInt(input.seq);
  if (seq === null) {
    throw new ApiError(400, 'INVALID_SEQ', 'رقم تسلسل المزامنة لازم يكون عدد موجب.', {
      retryable: false,
    });
  }
  // Canonical field is idempotency_key; client_id is accepted as the same
  // thing (the desktop client's envelope name for it).
  const rawKey = typeof input.idempotency_key === 'string'
    ? input.idempotency_key
    : input.client_id;
  const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!IDEMPOTENCY_RE.test(idempotencyKey)) {
    throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار مش صالح.', {
      retryable: false,
    });
  }
  // Canonical ciphertext_base64 (with enc/iv/tag alongside, or a TMOHUB1
  // blob); payload.enc carrying a TMOHUB1 blob is the desktop client's
  // wrapping and is accepted as the same ciphertext.
  const ciphertextB64 = typeof input.ciphertext_base64 === 'string'
    ? input.ciphertext_base64
    : input.payload && typeof input.payload === 'object'
      ? input.payload.enc
      : undefined;
  const ciphertext = decodeBase64Strict(ciphertextB64, 'ciphertext_base64');
  const blob = validateBlob(input, ciphertext, hubCfg.maxEnvelopeBytes);
  return { seq, idempotencyKey, ciphertext, ...blob };
}

/**
 * Monotonic-seq decision for one incoming envelope, given what is stored.
 *   accept    — new seq above everything stored for this branch
 *   duplicate — an exact retry (same idempotency key, or same seq) with
 *               identical bytes; safe to answer success without storing
 *   conflict  — seq/key reuse with different bytes, or a seq that goes
 *               backwards; the client has a bug or two writers share a seq
 */
function seqDecision({ existingByKey = null, existingBySeq = null, maxSeq = 0, incoming }) {
  const sameBytes = (row) => row && row.sha256 === incoming.sha256
    && Number(row.size_bytes) === incoming.sizeBytes;
  if (existingByKey) {
    return sameBytes(existingByKey) && Number(existingByKey.seq) === incoming.seq
      ? { action: 'duplicate', existing: existingByKey }
      : { action: 'conflict', reason: 'idempotency-key-reuse' };
  }
  if (existingBySeq) {
    return sameBytes(existingBySeq)
      ? { action: 'duplicate', existing: existingBySeq }
      : { action: 'conflict', reason: 'seq-reuse' };
  }
  if (incoming.seq <= maxSeq) return { action: 'conflict', reason: 'seq-not-monotonic' };
  // Audit-D78: قفزة seq عملاقة تسمّم الفرع للأبد (nextSeq الطبيعي يتعارض).
  if (incoming.seq > Number(maxSeq || 0) + 1000000) return { action: 'conflict', reason: 'seq-jump-too-large' };
  return { action: 'accept' };
}

// ---------------------------------------------------------------------------
// Sync envelope lifecycle: ack -> consumed -> cleanup.
//
// An envelope is required data for every OTHER branch of its account until
// that branch has applied it and acked a cursor at or past its id. Cleanup
// may delete it only when (a) every other branch has acked past it —
// vacuously true for a single-branch account, whose only consumer is a
// future branch and which is covered by (b) — and (b) it is at least
// config.hub.syncRetentionDays old, the grace window in which a joining or
// reconnecting branch can still replay history. Past that window the
// bootstrap path is a snapshot: restore a backup, adopt its sync_cursor,
// pull only newer envelopes. Pull reports the compaction floor so a
// branch behind it gets an explicit history_gap instead of silently
// applying newer changes on a stale base. Undelivered data for a branch
// that exists and has not acked is NEVER deleted, however old: a
// long-offline branch blocks cleanup (and eventually quota, with the
// blocking branches named in the error) rather than losing history.
// ---------------------------------------------------------------------------

/** Validate an ack body: { cursor } = highest envelope id applied locally. */
function validateAckInput(input = {}) {
  const raw = input.cursor !== undefined ? input.cursor : input.acked_cursor;
  // Missing is invalid, not 0: parseCursor's undefined->0 default is for
  // pull's `since`, and an ack must state what was applied.
  const cursor = raw === undefined || raw === null || raw === '' ? null : parseCursor(raw);
  if (cursor === null) {
    throw new ApiError(400, 'INVALID_CURSOR', 'مؤشر تأكيد المزامنة مش صالح.', {
      retryable: false,
    });
  }
  return { cursor };
}

/**
 * Ack decision, pure: monotonic (a stale/replayed ack never moves the
 * cursor backwards) and clamped to the account's current max envelope id
 * (acking ids that do not exist yet would make future envelopes born
 * deletable). The clamp is reported, not hidden.
 */
function ackDecision({ existingAcked = 0, requestedCursor = 0, accountMaxEnvelopeId = 0 }) {
  const clampedCursor = Math.min(Number(requestedCursor) || 0, Number(accountMaxEnvelopeId) || 0);
  const ackedCursor = Math.max(Number(existingAcked) || 0, clampedCursor);
  return {
    ackedCursor,
    advanced: ackedCursor > (Number(existingAcked) || 0),
    clamped: clampedCursor < (Number(requestedCursor) || 0),
  };
}

/**
 * May this envelope be deleted now? `otherBranchAcks` is the acked_cursor
 * of every other branch of the account (0 for a branch that never acked).
 * Pure; the SQL in pruneConsumedEnvelopes encodes the same rule and the
 * tests pin both against each other.
 */
function envelopeConsumed({ envelopeId, createdAt, otherBranchAcks = [], now = new Date(), retentionDays = config.hub.syncRetentionDays }) {
  const id = Number(envelopeId);
  if (!otherBranchAcks.every((ack) => Number(ack) >= id)) return false;
  const ageMs = new Date(now).getTime() - new Date(createdAt).getTime();
  return ageMs >= Number(retentionDays) * 24 * 60 * 60 * 1000;
}

/** Branches still owed envelopes: ack behind the account's max envelope id. */
function syncBlockers({ branches = [], accountMaxEnvelopeId = 0 }) {
  return branches
    .filter((b) => Number(b.acked_cursor || 0) < Number(accountMaxEnvelopeId || 0))
    .map((b) => ({
      branch_id: Number(b.branch_id),
      acked_cursor: Number(b.acked_cursor || 0),
      lag_envelopes: Number(accountMaxEnvelopeId || 0) - Number(b.acked_cursor || 0),
    }));
}

/**
 * Auth policy as a pure decision, so it is testable without a database:
 * licence row + device verdict in, allow/refuse (with the exact error) out.
 */
function authDecision({ licence, verdict, now = new Date() }) {
  if (!licence) {
    return { ok: false, status: 404, code: 'LICENCE_NOT_FOUND', message_ar: 'المفتاح ده مش موجود.' };
  }
  if (verdict.action === 'conflict') {
    return {
      ok: false, status: 409, code: 'DEVICE_CONFLICT',
      message_ar: 'المفتاح مربوط بجهاز تاني. كلّم الدعم لإعادة الربط.',
      extra: { action: 'operator_required', reason: verdict.reason },
    };
  }
  if (verdict.action !== 'same') {
    // 'bind' / 'rebind': the hub never binds. Activate first, then sync.
    return {
      ok: false, status: 409, code: 'DEVICE_NOT_BOUND',
      message_ar: 'الجهاز لسه مش مربوط بالمفتاح. فعّل الترخيص الأول.',
      extra: { action: 'activate_first', reason: verdict.reason },
    };
  }
  const status = licences.effectiveStatus(licence, now);
  if (status !== 'active') {
    const codes = {
      suspended: 'LICENCE_SUSPENDED',
      revoked: 'LICENCE_REVOKED',
      expired: 'LICENCE_EXPIRED',
    };
    return {
      ok: false, status: 403, code: codes[status] || 'LICENCE_NOT_ACTIVE',
      message_ar: 'الترخيص مش نشط، فالمزامنة والنسخ الاحتياطي واقفين.',
      extra: { licence_status: status },
    };
  }
  return { ok: true, status, plan: licence.plan, isTrial: licence.plan === 'trial' };
}

/** Isolation predicate: a row is visible only to its own account. */
function ownsRow(row, accountId) {
  return Boolean(row) && Number(row.account_id) === Number(accountId);
}

function isSafeStorageName(name) {
  return typeof name === 'string' && STORAGE_NAME_RE.test(name);
}

/**
 * The only place a blob path is built. Every segment is server-generated or
 * a validated integer: account/branch ids from the licence row, kind from a
 * fixed set, storage name a UUID basename. Anything else throws, and the
 * resolved path is re-checked against the base as a second line of defence.
 */
function blobPath({ baseDir = config.hub.dataDir, accountId, branchId, kind, storageName }) {
  if (!isPositiveInt(Number(accountId)) || !isPositiveInt(Number(branchId))) {
    throw new ApiError(400, 'INVALID_ID', 'معرّف مش صالح.', { retryable: false });
  }
  if (kind !== 'backup' && kind !== 'sync') {
    throw new ApiError(400, 'INVALID_KIND', 'نوع بيانات مش صالح.', { retryable: false });
  }
  if (!isSafeStorageName(storageName)) {
    throw new ApiError(400, 'INVALID_STORAGE_NAME', 'اسم ملف مش صالح.', { retryable: false });
  }
  const base = path.resolve(baseDir);
  const full = path.resolve(base, String(Number(accountId)), String(Number(branchId)), kind, storageName);
  if (!full.startsWith(base + path.sep)) {
    throw new ApiError(400, 'INVALID_PATH', 'مسار مش صالح.', { retryable: false });
  }
  return full;
}

function validateHeartbeatInput(input = {}) {
  const appVersion = typeof input.app_version === 'string' && input.app_version.trim()
    ? input.app_version.trim().slice(0, 32)
    : null;
  let dbSizeBytes = null;
  if (input.db_size_bytes !== undefined && input.db_size_bytes !== null) {
    const n = Number(input.db_size_bytes);
    if (!Number.isSafeInteger(n) || n < 0 || n > 1024 * 1024 * 1024 * 1024) {
      throw new ApiError(400, 'INVALID_DB_SIZE', 'حجم قاعدة البيانات مش صالح.', { retryable: false });
    }
    dbSizeBytes = n;
  }
  let lastSyncSeq = null;
  if (input.last_sync_seq !== undefined && input.last_sync_seq !== null) {
    lastSyncSeq = parsePositiveInt(input.last_sync_seq);
    if (lastSyncSeq === null && Number(input.last_sync_seq) !== 0) {
      throw new ApiError(400, 'INVALID_SEQ', 'رقم تسلسل المزامنة مش صالح.', { retryable: false });
    }
    if (Number(input.last_sync_seq) === 0) lastSyncSeq = 0;
  }
  return {
    appVersion,
    dbSizeBytes,
    lastSyncSeq,
    lastSyncAt: cleanClientDate(input.last_sync_at, 'last_sync_at'),
    branchLabel: cleanBranchLabel(input.branch_label),
  };
}

// ---------------------------------------------------------------------------
// Database + disk operations. Every query below is scoped by the account_id
// taken from the licence row in authenticate() — never from the request.
// ---------------------------------------------------------------------------

function cleanShort(value, max) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

/**
 * Licence key + bound device, or a refusal. Reuses the exact verification
 * the licensing API uses (cleanKey/cleanFingerprint/device.evaluate/
 * effectiveStatus) so the hub can never be a softer door than activate.
 */
async function authenticate({ licenceKey, fingerprint, installId, hardware } = {}) {
  const key = licences.cleanKey(licenceKey);
  const fp = licences.cleanFingerprint(fingerprint);
  if (!key || !fp) {
    throw new ApiError(400, 'MISSING_FIELDS', 'مطلوب مفتاح الترخيص وبصمة الجهاز.', {
      retryable: false,
    });
  }
  const licence = await licences.loadLicenceByKey(key);
  const verdict = licence
    ? device.evaluate({
        storedInstallId: licence.device_install_id,
        storedParts: licence.device_parts,
        installId: cleanShort(installId, 64),
        hardware,
        fingerprint: fp,
        storedFingerprint: licence.device_fingerprint,
      })
    : { action: 'conflict', reason: 'unknown-key' };
  const decision = authDecision({ licence, verdict });
  if (!decision.ok) {
    throw new ApiError(decision.status, decision.code, decision.message_ar, {
      retryable: false,
      extra: decision.extra || {},
    });
  }
  return {
    licence,
    licenceId: licence.id,
    accountId: licence.account_id,
    branchId: licence.branch_id,
    branchName: licence.branch_name,
    plan: licence.plan,
    isTrial: decision.isTrial,
    quotaBytes: quotaForPlan(licence.plan),
    fingerprint: fp,
  };
}

/** A client naming a different branch than its licence is a bug: say so. */
function assertBranchMatches(auth, claimedBranchId) {
  if (claimedBranchId === undefined || claimedBranchId === null || claimedBranchId === '') return;
  if (parsePositiveInt(claimedBranchId) !== Number(auth.branchId)) {
    throw new ApiError(400, 'BRANCH_MISMATCH', 'الفرع المذكور مش فرع الترخيص ده.', {
      retryable: false,
    });
  }
}

async function accountUsage(accountId, conn) {
  const run = conn ? (sql, p) => conn.query(sql, p).then(([rows]) => rows) : db.q;
  const rows = await run(
    `SELECT
       (SELECT COALESCE(SUM(size_bytes), 0) FROM hub_backups WHERE account_id = ?) AS backup_bytes,
       (SELECT COALESCE(SUM(size_bytes), 0) FROM hub_sync_envelopes WHERE account_id = ?) AS sync_bytes,
       (SELECT COUNT(*) FROM hub_backups WHERE account_id = ?) AS backup_count,
       (SELECT COUNT(*) FROM hub_sync_envelopes WHERE account_id = ?) AS sync_count`,
    [accountId, accountId, accountId, accountId]
  );
  const row = rows[0] || {};
  const backupBytes = Number(row.backup_bytes || 0);
  const syncBytes = Number(row.sync_bytes || 0);
  return {
    backupBytes,
    syncBytes,
    usedBytes: backupBytes + syncBytes,
    backupCount: Number(row.backup_count || 0),
    syncCount: Number(row.sync_count || 0),
  };
}

// Async on purpose: a backup blob is up to maxBlobBytes (200MiB) and a pull
// page up to ~16MiB — synchronous fs there stalls the single event loop for
// every other branch sharing the process.
async function writeBlob(auth, kind, ciphertext) {
  const storageName = crypto.randomUUID() + '.bin';
  const full = blobPath({
    accountId: auth.accountId, branchId: auth.branchId, kind, storageName,
  });
  await fs.promises.mkdir(path.dirname(full), { recursive: true, mode: 0o700 });
  // 'wx': a name collision must fail, never overwrite another blob.
  await fs.promises.writeFile(full, ciphertext, { mode: 0o600, flag: 'wx' });
  return { storageName, fullPath: full };
}

function removeBlobFile(accountId, branchId, kind, storageName) {
  try {
    fs.rmSync(blobPath({ accountId, branchId, kind, storageName }), { force: true });
  } catch (_err) {
    // Best effort: a leftover ciphertext file is inert (no key on the
    // server); a failed request because cleanup failed would be worse.
  }
}

function publicBackup(row) {
  return {
    id: Number(row.id),
    branch_id: Number(row.branch_id),
    branch_label: row.branch_label || null,
    device_fingerprint: row.device_fingerprint,
    idempotency_key: row.idempotency_key || null,
    enc: row.enc,
    iv: row.iv,
    tag: row.tag,
    sha256: row.sha256,
    size_bytes: Number(row.size_bytes),
    client_created_at: row.client_created_at ? new Date(row.client_created_at).toISOString() : null,
    // Snapshot fallback: cursor to adopt after restoring this backup.
    sync_cursor: row.sync_cursor === null || row.sync_cursor === undefined
      ? null : Number(row.sync_cursor),
    created_at: new Date(row.created_at).toISOString(),
  };
}

async function uploadBackup(auth, {
  ciphertext, enc, iv, tag, sha256, branchLabel, clientCreatedAt, idempotencyKey, ip,
  syncCursor,
} = {}) {
  // Optional snapshot cursor; a malformed one is refused, never guessed,
  // because a restoring branch will trust it as "history up to here".
  const snapshotCursor = syncCursor === undefined || syncCursor === null || syncCursor === ''
    ? null
    : parseCursor(syncCursor);
  if (syncCursor !== undefined && syncCursor !== null && syncCursor !== ''
      && snapshotCursor === null) {
    throw new ApiError(400, 'INVALID_CURSOR', 'مؤشر مزامنة النسخة مش صالح.', { retryable: false });
  }
  const blob = validateBlob({ enc, iv, tag, sha256 }, ciphertext, config.hub.maxBlobBytes);
  const idemKey = idempotencyKey === undefined || idempotencyKey === null || idempotencyKey === ''
    ? null
    : String(idempotencyKey).trim();
  if (idemKey !== null && !IDEMPOTENCY_RE.test(idemKey)) {
    throw new ApiError(400, 'INVALID_IDEMPOTENCY_KEY', 'مفتاح عدم التكرار مش صالح.', {
      retryable: false,
    });
  }
  const label = cleanBranchLabel(branchLabel);
  const clientDate = cleanClientDate(clientCreatedAt, 'client_created_at');
  // Pre-checks before touching disk: writing a 200MB blob and only then
  // discovering quota/duplicate let an at-quota client churn the disk on
  // every retry. The in-transaction checks below stay authoritative.
  if (idemKey !== null) {
    const dup = await db.one(
      'SELECT * FROM hub_backups WHERE account_id = ? AND branch_id = ? AND idempotency_key = ?',
      [auth.accountId, auth.branchId, idemKey]
    );
    if (dup) {
      if (dup.sha256 !== blob.sha256 || Number(dup.size_bytes) !== blob.sizeBytes) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'مفتاح عدم التكرار مستخدم لنسخة مختلفة.', { retryable: false });
      }
      const usage0 = await accountUsage(auth.accountId);
      return {
        backup: publicBackup(dup), duplicate: true, prunedBackupIds: [],
        quota: { quota_bytes: auth.quotaBytes, used_bytes: usage0.usedBytes,
          remaining_bytes: Math.max(0, auth.quotaBytes - usage0.usedBytes), plan: auth.plan },
      };
    }
  }
  {
    const usage0 = await accountUsage(auth.accountId);
    const existing0 = await db.all(
      'SELECT id, size_bytes, created_at FROM hub_backups WHERE account_id = ? AND branch_id = ? ORDER BY created_at DESC, id DESC',
      [auth.accountId, auth.branchId]
    );
    const pre = quotaDecision({
      usedBytes: usage0.usedBytes, incomingBytes: blob.sizeBytes,
      quotaBytes: auth.quotaBytes,
      pruneBytes: retentionPruneBytes(existing0, config.hub.retentionPerBranch),
    });
    if (!pre.allowed) {
      throw new ApiError(413, 'QUOTA_EXCEEDED', 'مساحة النسخ الاحتياطي خلصت.', {
        retryable: false,
        extra: { quota_bytes: pre.quotaBytes, used_bytes: pre.usedBytes, size_bytes: blob.sizeBytes, plan: auth.plan },
      });
    }
  }
  const written = await writeBlob(auth, 'backup', ciphertext);
  let pruned = [];
  try {
    const result = await db.tx(async (conn) => {
      // Serialise per account: two concurrent uploads must not both pass a
      // quota check against the same starting usage.
      await conn.query('SELECT id FROM accounts WHERE id = ? FOR UPDATE', [auth.accountId]);
      const usage = await accountUsage(auth.accountId, conn);
      if (idemKey !== null) {
        // A retried upload (same key, identical bytes) returns the backup
        // that already landed instead of storing a second copy; the same
        // key with different bytes is a client bug and is refused.
        const [dup] = await conn.query(
          'SELECT id, sha256, size_bytes FROM hub_backups WHERE account_id = ? AND branch_id = ? AND idempotency_key = ?',
          [auth.accountId, auth.branchId, idemKey]
        );
        if (dup[0]) {
          if (dup[0].sha256 !== blob.sha256 || Number(dup[0].size_bytes) !== blob.sizeBytes) {
            throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'مفتاح عدم التكرار مستخدم لنسخة مختلفة.', {
              retryable: false,
            });
          }
          return {
            backupId: dup[0].id, duplicate: true,
            decision: quotaDecision({
              usedBytes: usage.usedBytes, incomingBytes: 0, quotaBytes: auth.quotaBytes,
            }),
          };
        }
      }
      const [existing] = await conn.query(
        'SELECT id, size_bytes, created_at, storage_name FROM hub_backups WHERE account_id = ? AND branch_id = ? ORDER BY created_at DESC, id DESC',
        [auth.accountId, auth.branchId]
      );
      const decision = quotaDecision({
        usedBytes: usage.usedBytes,
        incomingBytes: blob.sizeBytes,
        quotaBytes: auth.quotaBytes,
        pruneBytes: retentionPruneBytes(existing, config.hub.retentionPerBranch),
      });
      if (!decision.allowed) {
        throw new ApiError(413, 'QUOTA_EXCEEDED', 'مساحة النسخ الاحتياطي خلصت.', {
          retryable: false,
          extra: {
            quota_bytes: decision.quotaBytes,
            used_bytes: decision.usedBytes,
            size_bytes: blob.sizeBytes,
            plan: auth.plan,
          },
        });
      }
      const now = new Date();
      const [ins] = await conn.query(
        `INSERT INTO hub_backups
           (account_id, branch_id, licence_id, branch_label, device_fingerprint,
            idempotency_key, enc, iv, tag, sha256, size_bytes, storage_name,
            client_created_at, sync_cursor, created_at, store_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          auth.accountId, auth.branchId, auth.licenceId, label, auth.fingerprint, idemKey,
          blob.enc, blob.iv, blob.tag, blob.sha256, blob.sizeBytes,
          written.storageName, clientDate, snapshotCursor, now, auth.licence.store_id || null,
        ]
      );
      const backupId = ins.insertId;
      // Retention: keep the newest N for this branch, delete the rest in the
      // same transaction; files are unlinked after commit.
      const all = [{ id: backupId, size_bytes: blob.sizeBytes, created_at: now, storage_name: written.storageName },
        ...existing];
      pruned = selectRetentionPrune(all, config.hub.retentionPerBranch)
        .filter((row) => Number(row.id) !== Number(backupId));
      for (const row of pruned) {
        await conn.query('DELETE FROM hub_backups WHERE id = ? AND account_id = ?', [row.id, auth.accountId]);
      }
      await audit.record(conn, {
        actor_type: 'merchant',
        actor_id: auth.accountId,
        account_id: auth.accountId,
        action: 'hub.backup.uploaded',
        detail: {
          backup_id: Number(backupId), branch_id: auth.branchId, licence_id: auth.licenceId,
          size_bytes: blob.sizeBytes, sha256: blob.sha256, enc: blob.enc,
          pruned_backup_ids: pruned.map((r) => Number(r.id)), ip: cleanShort(ip, 64),
        },
        store_id: auth.licence.store_id || null,
      });
      return { backupId, now, decision, duplicate: false };
    });
    if (result.duplicate) {
      removeBlobFile(auth.accountId, auth.branchId, 'backup', written.storageName);
    }
    for (const row of pruned) {
      removeBlobFile(auth.accountId, auth.branchId, 'backup', row.storage_name);
    }
    const row = await db.one(
      'SELECT * FROM hub_backups WHERE id = ? AND account_id = ?',
      [result.backupId, auth.accountId]
    );
    return {
      backup: publicBackup(row),
      duplicate: result.duplicate === true,
      prunedBackupIds: pruned.map((r) => Number(r.id)),
      quota: {
        quota_bytes: auth.quotaBytes,
        used_bytes: result.decision.projectedBytes,
        remaining_bytes: result.decision.remainingBytes,
        plan: auth.plan,
      },
    };
  } catch (err) {
    removeBlobFile(auth.accountId, auth.branchId, 'backup', written.storageName);
    throw err;
  }
}

/**
 * Operator/merchant listing. accountId is required and is the scope; there
 * is deliberately no unscoped variant.
 */
async function listBackups(accountId, { branchId = null, limit = 100 } = {}) {
  if (!isPositiveInt(Number(accountId))) throw new Error('listBackups: accountId required');
  const params = [Number(accountId)];
  let sql = 'SELECT * FROM hub_backups WHERE account_id = ?';
  if (branchId !== null && branchId !== undefined) {
    if (!isPositiveInt(Number(branchId))) throw new Error('listBackups: branchId invalid');
    sql += ' AND branch_id = ?';
    params.push(Number(branchId));
  }
  sql += ' ORDER BY created_at DESC, id DESC LIMIT ?';
  params.push(parseLimit(limit, 100, 500));
  const rows = await db.all(sql, params);
  return rows.map(publicBackup);
}

function backupNotFound() {
  // Cross-account and nonexistent are the same answer on purpose: an id must
  // not become an oracle for whether another shop has a backup.
  return new ApiError(404, 'BACKUP_NOT_FOUND', 'النسخة دي مش موجودة.', { retryable: false });
}

async function getBackupForDownload(auth, backupId, ip) {
  const id = parsePositiveInt(backupId);
  if (id === null) throw backupNotFound();
  const row = await db.one(
    'SELECT * FROM hub_backups WHERE id = ? AND account_id = ?',
    [id, auth.accountId]
  );
  if (!ownsRow(row, auth.accountId)) throw backupNotFound();
  const fullPath = blobPath({
    accountId: row.account_id, branchId: row.branch_id, kind: 'backup',
    storageName: row.storage_name,
  });
  let stat;
  try {
    stat = fs.statSync(fullPath);
  } catch (_err) {
    throw new ApiError(410, 'BACKUP_BLOB_MISSING', 'ملف النسخة مش موجود على السيرفر.', {
      retryable: false,
    });
  }
  if (stat.size !== Number(row.size_bytes)) {
    throw new ApiError(410, 'BACKUP_BLOB_MISSING', 'ملف النسخة ناقص على السيرفر.', {
      retryable: false,
    });
  }
  await audit.log({
    actor_type: 'merchant',
    actor_id: auth.accountId,
    account_id: auth.accountId,
    action: 'hub.backup.downloaded',
    detail: {
      backup_id: Number(row.id), branch_id: Number(row.branch_id),
      licence_id: auth.licenceId, size_bytes: Number(row.size_bytes),
      ip: cleanShort(ip, 64),
    },
    store_id: auth.licence.store_id || null,
  });
  return { backup: publicBackup(row), filePath: fullPath, sizeBytes: stat.size };
}

async function deleteBackup(auth, backupId, ip) {
  const id = parsePositiveInt(backupId);
  if (id === null) throw backupNotFound();
  const row = await db.tx(async (conn) => {
    // Delete is own-branch only: downloading another branch's backup for a
    // restore is account-wide by design, destroying it is not.
    const [rows] = await conn.query(
      'SELECT * FROM hub_backups WHERE id = ? AND account_id = ? AND branch_id = ? FOR UPDATE',
      [id, auth.accountId, auth.branchId]
    );
    const found = rows[0] || null;
    if (!ownsRow(found, auth.accountId)) throw backupNotFound();
    await conn.query('DELETE FROM hub_backups WHERE id = ? AND account_id = ?', [id, auth.accountId]);
    await audit.record(conn, {
      actor_type: 'merchant',
      actor_id: auth.accountId,
      account_id: auth.accountId,
      action: 'hub.backup.deleted',
      detail: {
        backup_id: id, branch_id: Number(found.branch_id), licence_id: auth.licenceId,
        size_bytes: Number(found.size_bytes), ip: cleanShort(ip, 64),
      },
      store_id: auth.licence.store_id || null,
    });
    return found;
  });
  removeBlobFile(row.account_id, row.branch_id, 'backup', row.storage_name);
  return { id };
}

/**
 * Delete consumed envelopes for one account (or, with no accountId, a
 * bounded sweep across accounts for the cron tick). The SQL encodes
 * envelopeConsumed(): every other branch acked past the envelope AND the
 * retention grace has passed. Rows + tombstones + compaction floor move
 * in one transaction under the account row lock (the same lock push/ack
 * take, so cleanup can never race a push into deleting its envelope or an
 * ack into being read stale); ciphertext files are unlinked after commit.
 * Bounded by `limit` per account per pass: thousands of consumed
 * envelopes drain over successive passes, never in one giant delete.
 */
async function pruneConsumedEnvelopes({ accountId = null, limit = config.hub.syncCleanupBatch, now = new Date() } = {}) {
  const batch = Math.max(1, Math.min(Number(limit) || config.hub.syncCleanupBatch, 5000));
  const cutoff = new Date(now.getTime() - config.hub.syncRetentionDays * 24 * 60 * 60 * 1000);
  const tombstoneCutoff = new Date(now.getTime() - config.hub.syncTombstoneDays * 24 * 60 * 60 * 1000);
  let accountIds;
  if (accountId !== null && accountId !== undefined) {
    if (!isPositiveInt(Number(accountId))) throw new Error('pruneConsumedEnvelopes: accountId invalid');
    accountIds = [Number(accountId)];
  } else {
    const rows = await db.all(
      `SELECT DISTINCT account_id FROM hub_sync_envelopes
        WHERE created_at <= ? ORDER BY account_id ASC LIMIT 50`,
      [cutoff]
    );
    accountIds = rows.map((r) => Number(r.account_id));
  }
  const perAccount = [];
  let deleted = 0;
  let bytes = 0;
  let tombstonesPruned = 0;
  for (const acct of accountIds) {
    const result = await db.tx(async (conn) => {
      await conn.query('SELECT id FROM accounts WHERE id = ? FOR UPDATE', [acct]);
      const [candidates] = await conn.query(
        `SELECT e.id, e.branch_id, e.seq, e.idempotency_key, e.sha256,
                e.size_bytes, e.storage_name, e.store_id
           FROM hub_sync_envelopes e
          WHERE e.account_id = ? AND e.created_at <= ?
            AND NOT EXISTS (
              SELECT 1 FROM branches b
               WHERE b.account_id = e.account_id AND b.id <> e.branch_id
                 AND COALESCE((SELECT s.acked_cursor FROM hub_sync_branch_state s
                                WHERE s.branch_id = b.id), 0) < e.id)
          ORDER BY e.id ASC LIMIT ? FOR UPDATE`,
        [acct, cutoff, batch]
      );
      let floor = 0;
      for (const row of candidates) {
        await conn.query(
          `INSERT INTO hub_sync_tombstones
             (account_id, branch_id, envelope_id, seq, idempotency_key,
              sha256, size_bytes, consumed_at, store_id)
           VALUES (?,?,?,?,?,?,?,?,?)
           ON DUPLICATE KEY UPDATE consumed_at = VALUES(consumed_at)`,
          [acct, row.branch_id, row.id, row.seq, row.idempotency_key,
            row.sha256, row.size_bytes, now, row.store_id || null]
        );
        await conn.query(
          'DELETE FROM hub_sync_envelopes WHERE id = ? AND account_id = ?',
          [row.id, acct]
        );
        floor = Math.max(floor, Number(row.id));
      }
      if (candidates.length > 0) {
        await conn.query(
          `INSERT INTO hub_sync_compaction (account_id, compacted_through, updated_at)
           VALUES (?,?,?)
           ON DUPLICATE KEY UPDATE
             compacted_through = GREATEST(compacted_through, VALUES(compacted_through)),
             updated_at = VALUES(updated_at)`,
          [acct, floor, now]
        );
        const freed = candidates.reduce((sum, r) => sum + Number(r.size_bytes || 0), 0);
        await audit.record(conn, {
          actor_type: 'system',
          actor_id: acct,
          account_id: acct,
          action: 'hub.sync.compacted',
          detail: {
            deleted: candidates.length, bytes: freed, compacted_through: floor,
            retention_days: config.hub.syncRetentionDays,
          },
        });
      }
      const [tomb] = await conn.query(
        'DELETE FROM hub_sync_tombstones WHERE account_id = ? AND consumed_at < ? LIMIT ?',
        [acct, tombstoneCutoff, batch]
      );
      const [floorRows] = await conn.query(
        'SELECT compacted_through FROM hub_sync_compaction WHERE account_id = ?',
        [acct]
      );
      return {
        candidates,
        tombstonesPruned: tomb.affectedRows || 0,
        compactedThrough: floorRows[0] ? Number(floorRows[0].compacted_through) : 0,
      };
    });
    for (const row of result.candidates) {
      removeBlobFile(acct, row.branch_id, 'sync', row.storage_name);
    }
    const freed = result.candidates.reduce((sum, r) => sum + Number(r.size_bytes || 0), 0);
    deleted += result.candidates.length;
    bytes += freed;
    tombstonesPruned += result.tombstonesPruned;
    perAccount.push({
      account_id: acct,
      deleted: result.candidates.length,
      bytes: freed,
      compacted_through: result.compactedThrough,
      // A full batch means more may be waiting; caller loops next pass.
      has_more: result.candidates.length >= batch,
    });
  }
  return { deleted, bytes, tombstones_pruned: tombstonesPruned, accounts: perAccount };
}

/** Per-branch ack lag for one account: who still blocks cleanup/quota. */
async function syncLag(accountId) {
  if (!isPositiveInt(Number(accountId))) throw new Error('syncLag: accountId required');
  const acct = Number(accountId);
  const branches = await db.all(
    `SELECT b.id AS branch_id, COALESCE(s.acked_cursor, 0) AS acked_cursor,
            COALESCE(s.pushed_max_seq, 0) AS pushed_max_seq, s.acked_at
       FROM branches b
       LEFT JOIN hub_sync_branch_state s ON s.branch_id = b.id
      WHERE b.account_id = ? ORDER BY b.id ASC`,
    [acct]
  );
  const maxRow = await db.one(
    'SELECT COALESCE(MAX(id), 0) AS max_id FROM hub_sync_envelopes WHERE account_id = ?',
    [acct]
  );
  const floorRow = await db.one(
    'SELECT compacted_through FROM hub_sync_compaction WHERE account_id = ?',
    [acct]
  );
  const accountMaxEnvelopeId = Math.max(
    Number(maxRow.max_id || 0),
    floorRow ? Number(floorRow.compacted_through) : 0
  );
  return {
    account_max_envelope_id: accountMaxEnvelopeId,
    compacted_through: floorRow ? Number(floorRow.compacted_through) : 0,
    branches: branches.map((b) => ({
      branch_id: Number(b.branch_id),
      acked_cursor: Number(b.acked_cursor || 0),
      pushed_max_seq: Number(b.pushed_max_seq || 0),
      acked_at: b.acked_at ? new Date(b.acked_at).toISOString() : null,
    })),
    blocking_branches: syncBlockers({ branches, accountMaxEnvelopeId }),
  };
}

// ---------------------------------------------------------------------------
// Branch-state row + deadlock safety (release certification, worker B load):
// concurrent FIRST pushes/acks from different accounts deadlocked with
// ER_LOCK_DEADLOCK at the branch-state upsert. Cause: SELECT ... FOR UPDATE
// on a not-yet-existing hub_sync_branch_state row takes a gap lock on the
// primary-key index; a concurrent transaction holding its own gap lock then
// blocks the other's INSERT (insert-intention vs gap), and InnoDB kills one
// (500, retryable, ~0.1-2.1% of pushes in a fleet onboarding/reconnect wave).
// Same-account traffic never hit it: the account row lock serialises it.
//
// Fix, in order: (1) INSERT IGNORE the state row BEFORE the FOR UPDATE
// select, so the select locks a real row and no gap lock is ever taken on
// this table; concurrent inserts of different branch ids use compatible
// insert-intention locks. A rolled-back transaction takes its ignored row
// with it; a duplicates-only push leaves a harmless 0/0 row (the same values
// every LEFT JOIN already COALESCEs to). (2) Bounded retry of the whole
// idempotent operation on the two transient lock errors, as a belt for any
// remaining lock-ordering surprise: push retries re-check idempotency
// key/seq inside the new transaction and delete the failed attempt's blob
// files first, so a retry can neither duplicate an envelope nor orphan a
// blob. Non-lock errors (conflict, quota, validation) are never retried.
// ---------------------------------------------------------------------------

function isDeadlockError(err) {
  return !!err && (
    err.code === 'ER_LOCK_DEADLOCK' || err.code === 'ER_LOCK_WAIT_TIMEOUT' ||
    err.errno === 1213 || err.errno === 1205
  );
}

async function withDeadlockRetry(fn, { attempts = 3, baseDelayMs = 15 } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (!isDeadlockError(err) || attempt === attempts) throw err;
      const delay = baseDelayMs * 2 ** (attempt - 1) + Math.floor(Math.random() * baseDelayMs);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastErr;
}

async function ensureBranchStateRow(conn, auth) {
  await conn.query(
    `INSERT IGNORE INTO hub_sync_branch_state
       (branch_id, account_id, acked_cursor, pushed_max_seq, acked_at, updated_at, store_id)
     VALUES (?,?,0,0,NULL,?,?)`,
    [auth.branchId, auth.accountId, new Date(), auth.licence.store_id || null]
  );
}

/**
 * Record that this branch applied everything up to `cursor`. The client
 * sends this only after apply + local cursor persist, so an ack is proof
 * of consumption, not of download. Monotonic and clamped (ackDecision);
 * replaying the same ack is a no-op success (disconnect/reconnect safe).
 * A bounded cleanup pass for the account follows; its failure never
 * un-acks (reported in the answer, retried by push/cron).
 */
async function ackEnvelopes(auth, input, ip) {
  const { cursor } = validateAckInput(input || {});
  const now = new Date();
  const result = await withDeadlockRetry(() => db.tx(async (conn) => {
    await conn.query('SELECT id FROM accounts WHERE id = ? FOR UPDATE', [auth.accountId]);
    await ensureBranchStateRow(conn, auth);
    const [maxRows] = await conn.query(
      'SELECT COALESCE(MAX(id), 0) AS max_id FROM hub_sync_envelopes WHERE account_id = ?',
      [auth.accountId]
    );
    const [floorRows] = await conn.query(
      'SELECT compacted_through FROM hub_sync_compaction WHERE account_id = ?',
      [auth.accountId]
    );
    const [stateRows] = await conn.query(
      'SELECT acked_cursor, acked_at FROM hub_sync_branch_state WHERE branch_id = ? FOR UPDATE',
      [auth.branchId]
    );
    const ceiling = Math.max(
      Number(maxRows[0].max_id || 0),
      floorRows[0] ? Number(floorRows[0].compacted_through) : 0
    );
    const decision = ackDecision({
      existingAcked: stateRows[0] ? Number(stateRows[0].acked_cursor) : 0,
      requestedCursor: cursor,
      accountMaxEnvelopeId: ceiling,
    });
    await conn.query(
      `INSERT INTO hub_sync_branch_state
         (branch_id, account_id, acked_cursor, pushed_max_seq, acked_at, updated_at, store_id)
       VALUES (?,?,?,0,?,?,?)
       ON DUPLICATE KEY UPDATE
         account_id = VALUES(account_id),
         acked_cursor = GREATEST(acked_cursor, VALUES(acked_cursor)),
         acked_at = VALUES(acked_at),
         updated_at = VALUES(updated_at)`,
      [auth.branchId, auth.accountId, decision.ackedCursor,
        decision.advanced ? now : (stateRows[0] ? stateRows[0].acked_at : null), now,
        auth.licence.store_id || null]
    );
    return decision;
  }));
  let cleanup = null;
  let cleanupError = null;
  try {
    const pruned = await pruneConsumedEnvelopes({ accountId: auth.accountId, now });
    cleanup = {
      deleted: pruned.deleted,
      bytes: pruned.bytes,
      compacted_through: pruned.accounts[0] ? pruned.accounts[0].compacted_through : 0,
    };
  } catch (err) {
    cleanupError = err.code || err.message || 'cleanup_failed';
  }
  const lag = await syncLag(auth.accountId);
  return {
    branch_id: Number(auth.branchId),
    acked_cursor: result.ackedCursor,
    advanced: result.advanced,
    clamped: result.clamped,
    compacted_through: lag.compacted_through,
    blocking_branches: lag.blocking_branches,
    cleanup,
    ...(cleanupError ? { cleanup_error: cleanupError } : {}),
  };
}

async function pushEnvelopes(auth, inputs, ip) {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new ApiError(400, 'INVALID_ENVELOPE', 'مفيش مظاريف مزامنة في الطلب.', { retryable: false });
  }
  if (inputs.length > config.hub.maxEnvelopesPerPush) {
    throw new ApiError(400, 'TOO_MANY_ENVELOPES', 'عدد مظاريف المزامنة أكبر من الحد.', {
      retryable: false,
      extra: { max_envelopes: config.hub.maxEnvelopesPerPush },
    });
  }
  const envelopes = inputs.map((input) => validateEnvelopeInput(input));
  // Quota relief before refusing: if this push would cross quota, first
  // delete whatever every required branch has already consumed (bounded
  // pass). Undelivered envelopes are never touched by this — if quota is
  // held by a branch that has not acked, the push still refuses below and
  // names the blocking branches instead of silently dropping history.
  {
    const incomingBytes = envelopes.reduce((sum, e) => sum + e.sizeBytes, 0);
    const usage0 = await accountUsage(auth.accountId);
    if (usage0.usedBytes + incomingBytes > auth.quotaBytes) {
      await pruneConsumedEnvelopes({ accountId: auth.accountId }).catch(() => null);
    }
  }
  // Bounded deadlock retry around the whole attempt: `written` is
  // per-attempt so a deadlocked attempt's blob files are removed before
  // the retry writes fresh ones (no orphans, no duplicates: the retry
  // re-runs the idempotency-key/seq checks in its own transaction).
  return withDeadlockRetry(async () => {
  const written = [];
  try {
    const result = await db.tx(async (conn) => {
      await conn.query('SELECT id FROM accounts WHERE id = ? FOR UPDATE', [auth.accountId]);
      await ensureBranchStateRow(conn, auth);
      const usage = await accountUsage(auth.accountId, conn);
      const [maxRows] = await conn.query(
        'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM hub_sync_envelopes WHERE account_id = ? AND branch_id = ?',
        [auth.accountId, auth.branchId]
      );
      // Seq high-water survives cleanup: after every envelope of this
      // branch is consumed+deleted, MAX(seq) alone would reset to 0 and a
      // regressed client could reuse old seqs for different bytes.
      const [stateRows] = await conn.query(
        'SELECT pushed_max_seq FROM hub_sync_branch_state WHERE branch_id = ? FOR UPDATE',
        [auth.branchId]
      );
      const pushedMaxSeq = stateRows[0] ? Number(stateRows[0].pushed_max_seq || 0) : 0;
      let maxSeq = Math.max(Number(maxRows[0].max_seq || 0), pushedMaxSeq);
      const accepted = [];
      let newBytes = 0;
      for (const env of envelopes) {
        const [byKey] = await conn.query(
          'SELECT id, seq, sha256, size_bytes FROM hub_sync_envelopes WHERE account_id = ? AND branch_id = ? AND idempotency_key = ?',
          [auth.accountId, auth.branchId, env.idempotencyKey]
        );
        const [bySeq] = await conn.query(
          'SELECT id, seq, sha256, size_bytes FROM hub_sync_envelopes WHERE account_id = ? AND branch_id = ? AND seq = ?',
          [auth.accountId, auth.branchId, env.seq]
        );
        // Post-cleanup retry: the envelope is gone but its tombstone can
        // still prove an exact retry (same key/seq, identical bytes) and
        // answer duplicate instead of jamming the origin's offline queue.
        let tombByKey = null;
        let tombBySeq = null;
        if (!byKey[0] && !bySeq[0] && env.seq <= pushedMaxSeq) {
          const [tk] = await conn.query(
            `SELECT envelope_id AS id, seq, sha256, size_bytes FROM hub_sync_tombstones
              WHERE account_id = ? AND branch_id = ? AND idempotency_key = ?`,
            [auth.accountId, auth.branchId, env.idempotencyKey]
          );
          const [ts] = await conn.query(
            `SELECT envelope_id AS id, seq, sha256, size_bytes FROM hub_sync_tombstones
              WHERE account_id = ? AND branch_id = ? AND seq = ?`,
            [auth.accountId, auth.branchId, env.seq]
          );
          tombByKey = tk[0] || null;
          tombBySeq = ts[0] || null;
        }
        const decision = seqDecision({
          existingByKey: byKey[0] || tombByKey,
          existingBySeq: bySeq[0] || tombBySeq,
          maxSeq,
          incoming: env,
        });
        if (decision.action === 'conflict') {
          // Old seq, no envelope, no tombstone left: it was consumed and
          // compacted long ago. Named distinctly so the desktop can drop
          // exactly that queued envelope (reported) instead of blocking
          // every newer envelope behind it forever.
          const reason = decision.reason === 'seq-not-monotonic' && env.seq <= pushedMaxSeq
            ? 'seq-already-consumed'
            : decision.reason;
          throw new ApiError(409, 'SYNC_SEQ_CONFLICT', 'تسلسل المزامنة متعارض مع اللي على السيرفر.', {
            retryable: false,
            extra: { seq: env.seq, reason, server_max_seq: maxSeq },
          });
        }
        if (decision.action === 'duplicate') {
          accepted.push({
            seq: env.seq, id: Number(decision.existing.id), duplicate: true,
            ...((tombByKey || tombBySeq) && !byKey[0] && !bySeq[0] ? { consumed: true } : {}),
          });
          continue;
        }
        const quota = quotaDecision({
          usedBytes: usage.usedBytes + newBytes,
          incomingBytes: env.sizeBytes,
          quotaBytes: auth.quotaBytes,
        });
        if (!quota.allowed) {
          // Name who holds the quota: other branches that have not acked
          // (their undelivered envelopes are never deleted to make room),
          // so the operator's fix is reconnect/remove that branch or
          // raise quota — not a mystery refusal.
          const [branchRows] = await conn.query(
            `SELECT b.id AS branch_id, COALESCE(s.acked_cursor, 0) AS acked_cursor
               FROM branches b
               LEFT JOIN hub_sync_branch_state s ON s.branch_id = b.id
              WHERE b.account_id = ? AND b.id <> ? ORDER BY b.id ASC`,
            [auth.accountId, auth.branchId]
          );
          const [maxIdRows] = await conn.query(
            'SELECT COALESCE(MAX(id), 0) AS max_id FROM hub_sync_envelopes WHERE account_id = ?',
            [auth.accountId]
          );
          throw new ApiError(413, 'QUOTA_EXCEEDED', 'مساحة المزامنة خلصت.', {
            retryable: false,
            extra: {
              quota_bytes: auth.quotaBytes,
              used_bytes: usage.usedBytes + newBytes,
              sync_bytes: usage.syncBytes,
              plan: auth.plan,
              blocking_branches: syncBlockers({
                branches: branchRows,
                accountMaxEnvelopeId: Number(maxIdRows[0].max_id || 0),
              }),
            },
          });
        }
        const blob = await writeBlob(auth, 'sync', env.ciphertext);
        written.push(blob.storageName);
        const [ins] = await conn.query(
          `INSERT INTO hub_sync_envelopes
             (account_id, branch_id, licence_id, seq, idempotency_key,
              enc, iv, tag, sha256, size_bytes, storage_name, created_at, store_id)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            auth.accountId, auth.branchId, auth.licenceId, env.seq, env.idempotencyKey,
            env.enc, env.iv, env.tag, env.sha256, env.sizeBytes, blob.storageName,
            new Date(), auth.licence.store_id || null,
          ]
        );
        newBytes += env.sizeBytes;
        maxSeq = env.seq;
        accepted.push({ seq: env.seq, id: Number(ins.insertId), duplicate: false });
      }
      const fresh = accepted.filter((a) => !a.duplicate);
      if (fresh.length > 0) {
        // Persist the seq high-water in the same transaction as the
        // envelopes it describes; cleanup later deletes envelopes, never
        // this row.
        await conn.query(
          `INSERT INTO hub_sync_branch_state
             (branch_id, account_id, acked_cursor, pushed_max_seq, acked_at, updated_at, store_id)
           VALUES (?,?,0,?,NULL,?,?)
           ON DUPLICATE KEY UPDATE
             account_id = VALUES(account_id),
             pushed_max_seq = GREATEST(pushed_max_seq, VALUES(pushed_max_seq)),
             updated_at = VALUES(updated_at)`,
          [auth.branchId, auth.accountId, maxSeq, new Date(), auth.licence.store_id || null]
        );
        await audit.record(conn, {
          actor_type: 'merchant',
          actor_id: auth.accountId,
          account_id: auth.accountId,
          action: 'hub.sync.pushed',
          detail: {
            branch_id: auth.branchId, licence_id: auth.licenceId,
            count: fresh.length, bytes: newBytes,
            seq_from: fresh[0].seq, seq_to: fresh[fresh.length - 1].seq,
            ip: cleanShort(ip, 64),
          },
          store_id: auth.licence.store_id || null,
        });
      }
      return { accepted, maxSeq, usedBytes: usage.usedBytes + newBytes };
    });
    return {
      accepted: result.accepted,
      serverMaxSeq: result.maxSeq,
      quota: {
        quota_bytes: auth.quotaBytes,
        used_bytes: result.usedBytes,
        remaining_bytes: Math.max(0, auth.quotaBytes - result.usedBytes),
        plan: auth.plan,
      },
    };
  } catch (err) {
    for (const name of written) removeBlobFile(auth.accountId, auth.branchId, 'sync', name);
    throw err;
  }
  });
}

/**
 * Pull other branches' envelopes after a server cursor (`since` = last
 * envelope id the client processed, 0 = from the beginning). The scan
 * includes the caller's own envelopes so the cursor advances past them
 * instead of rescanning them forever; they are filtered out of the answer.
 * Loop while `has_more` is true.
 */
async function pullEnvelopes(auth, { since = 0, limit = 100 } = {}, ip) {
  const cursor = parseCursor(since);
  if (cursor === null) {
    throw new ApiError(400, 'INVALID_CURSOR', 'مؤشر المزامنة مش صالح.', { retryable: false });
  }
  const pageLimit = parseLimit(limit, 100, 500);
  // Compaction floor: envelopes at or below it were consumed by every
  // branch that existed then and deleted. A cursor behind the floor has a
  // history gap — reported explicitly so the client restores a snapshot
  // (backup sync_cursor) instead of silently missing those changes.
  const floorRow = await db.one(
    'SELECT compacted_through FROM hub_sync_compaction WHERE account_id = ?',
    [auth.accountId]
  );
  const compactedThrough = floorRow ? Number(floorRow.compacted_through) : 0;
  const rows = await db.all(
    `SELECT * FROM hub_sync_envelopes
      WHERE account_id = ? AND id > ?
      ORDER BY id ASC LIMIT ?`,
    [auth.accountId, cursor, pageLimit + 1]
  );
  let hasMore = rows.length > pageLimit;
  const scanned = hasMore ? rows.slice(0, pageLimit) : rows;
  const envelopes = [];
  // Byte cap per page: 500 envelopes x 5MB read into memory + base64 was a
  // multi-GB response. Stop at ~16MB of ciphertext; has_more/next_cursor
  // then point at the last row actually scanned, so the client loops.
  const MAX_PULL_BYTES = 16 * 1024 * 1024;
  let pullBytes = 0;
  let scannedCount = scanned.length;
  for (let i = 0; i < scanned.length; i += 1) {
    const row = scanned[i];
    if (Number(row.branch_id) === Number(auth.branchId)) continue;
    if (envelopes.length > 0 && pullBytes + Number(row.size_bytes || 0) > MAX_PULL_BYTES) {
      scannedCount = i;
      break;
    }
    pullBytes += Number(row.size_bytes || 0);
    const fullPath = blobPath({
      accountId: row.account_id, branchId: row.branch_id, kind: 'sync',
      storageName: row.storage_name,
    });
    let ciphertext;
    try {
      ciphertext = await fs.promises.readFile(fullPath);
    } catch (_err) {
      // Skipping silently would leave a hole in the branch's history that
      // looks like success. Fail the pull; the client retries / restores.
      throw new ApiError(410, 'SYNC_BLOB_MISSING', 'ملف مزامنة ناقص على السيرفر.', {
        retryable: true,
        extra: { envelope_id: Number(row.id), branch_id: Number(row.branch_id), seq: Number(row.seq) },
      });
    }
    envelopes.push({
      id: Number(row.id),
      branch_id: Number(row.branch_id),
      seq: Number(row.seq),
      enc: row.enc,
      iv: row.iv,
      tag: row.tag,
      sha256: row.sha256,
      size_bytes: Number(row.size_bytes),
      ciphertext_base64: ciphertext.toString('base64'),
      created_at: new Date(row.created_at).toISOString(),
    });
  }
  const nextCursor = scannedCount > 0 ? Number(scanned[scannedCount - 1].id) : cursor;
  if (scannedCount < scanned.length) hasMore = true;
  if (envelopes.length > 0) {
    await audit.log({
      actor_type: 'merchant',
      actor_id: auth.accountId,
      account_id: auth.accountId,
      action: 'hub.sync.pulled',
      detail: {
        branch_id: auth.branchId, licence_id: auth.licenceId,
        count: envelopes.length, since: cursor, next_cursor: nextCursor,
        ip: cleanShort(ip, 64),
      },
      store_id: auth.licence.store_id || null,
    });
  }
  return {
    envelopes,
    nextCursor,
    hasMore,
    compactedThrough,
    historyGap: cursor < compactedThrough,
  };
}

async function recordHeartbeat(auth, input, ip) {
  const health = validateHeartbeatInput(input || {});
  const now = new Date();
  await db.q(
    `INSERT INTO hub_branch_health
       (branch_id, account_id, licence_id, branch_label, app_version,
        device_fingerprint, last_sync_at, last_sync_seq, db_size_bytes,
        last_ip, last_seen_at, store_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE
       account_id = VALUES(account_id), licence_id = VALUES(licence_id),
       branch_label = VALUES(branch_label), app_version = VALUES(app_version),
       device_fingerprint = VALUES(device_fingerprint),
       last_sync_at = VALUES(last_sync_at), last_sync_seq = VALUES(last_sync_seq),
       db_size_bytes = VALUES(db_size_bytes), last_ip = VALUES(last_ip),
       last_seen_at = VALUES(last_seen_at)`,
    [
      auth.branchId, auth.accountId, auth.licenceId, health.branchLabel,
      health.appVersion, auth.fingerprint, health.lastSyncAt, health.lastSyncSeq,
      health.dbSizeBytes, cleanShort(ip, 64), now, auth.licence.store_id || null,
    ]
  );
  return {
    branch_id: auth.branchId,
    branch_label: health.branchLabel,
    app_version: health.appVersion,
    last_sync_at: health.lastSyncAt ? health.lastSyncAt.toISOString() : null,
    last_sync_seq: health.lastSyncSeq,
    db_size_bytes: health.dbSizeBytes,
    last_seen_at: now.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Operator dashboard reads. Metadata only — no ciphertext, no keys, nothing
// that could be turned into shop contents. See HUB-API.md for signatures.
// ---------------------------------------------------------------------------

async function hubStats() {
  const row = await db.one(
    `SELECT
       (SELECT COUNT(*) FROM hub_backups) AS backup_count,
       (SELECT COALESCE(SUM(size_bytes), 0) FROM hub_backups) AS backup_bytes,
       (SELECT MAX(created_at) FROM hub_backups) AS last_backup_at,
       (SELECT COUNT(DISTINCT account_id) FROM hub_backups) AS backup_accounts,
       (SELECT COUNT(*) FROM hub_sync_envelopes) AS sync_count,
       (SELECT COALESCE(SUM(size_bytes), 0) FROM hub_sync_envelopes) AS sync_bytes,
       (SELECT MAX(created_at) FROM hub_sync_envelopes) AS last_sync_at,
       (SELECT COUNT(*) FROM hub_branch_health) AS branches_seen,
       (SELECT COUNT(*) FROM hub_branch_health
         WHERE last_seen_at > UTC_TIMESTAMP() - INTERVAL 24 HOUR) AS branches_seen_24h,
       (SELECT MAX(last_seen_at) FROM hub_branch_health) AS last_heartbeat_at`
  );
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  return {
    backups: {
      count: Number(row.backup_count || 0),
      bytes: Number(row.backup_bytes || 0),
      accounts: Number(row.backup_accounts || 0),
      last_at: iso(row.last_backup_at),
    },
    sync: {
      envelopes: Number(row.sync_count || 0),
      bytes: Number(row.sync_bytes || 0),
      last_at: iso(row.last_sync_at),
    },
    branches: {
      seen: Number(row.branches_seen || 0),
      seen_24h: Number(row.branches_seen_24h || 0),
      last_heartbeat_at: iso(row.last_heartbeat_at),
    },
    quota_bytes: config.hub.quotaBytes,
    trial_quota_bytes: config.hub.trialQuotaBytes,
    retention_per_branch: config.hub.retentionPerBranch,
  };
}

/** Every branch of the account, including ones that have never phoned home. */
async function branchHealth(accountId) {
  if (!isPositiveInt(Number(accountId))) throw new Error('branchHealth: accountId required');
  const rows = await db.all(
    `SELECT b.id AS branch_id, b.name AS branch_name, b.is_hq,
            h.branch_label, h.app_version, h.device_fingerprint,
            h.last_sync_at, h.last_sync_seq, h.db_size_bytes, h.last_ip,
            h.last_seen_at,
            COALESCE(bk.backup_count, 0) AS backup_count,
            COALESCE(bk.backup_bytes, 0) AS backup_bytes,
            bk.last_backup_at
       FROM branches b
       LEFT JOIN hub_branch_health h
         ON h.branch_id = b.id AND h.account_id = b.account_id
       LEFT JOIN (
         SELECT branch_id, COUNT(*) AS backup_count,
                SUM(size_bytes) AS backup_bytes, MAX(created_at) AS last_backup_at
           FROM hub_backups WHERE account_id = ? GROUP BY branch_id
       ) bk ON bk.branch_id = b.id
      WHERE b.account_id = ?
      ORDER BY b.is_hq DESC, b.id ASC`,
    [Number(accountId), Number(accountId)]
  );
  const iso = (v) => (v ? new Date(v).toISOString() : null);
  return rows.map((row) => ({
    branch_id: Number(row.branch_id),
    branch_name: row.branch_name,
    is_hq: Number(row.is_hq) === 1,
    branch_label: row.branch_label || null,
    app_version: row.app_version || null,
    device_fingerprint: row.device_fingerprint || null,
    last_sync_at: iso(row.last_sync_at),
    last_sync_seq: row.last_sync_seq === null ? null : Number(row.last_sync_seq),
    db_size_bytes: row.db_size_bytes === null ? null : Number(row.db_size_bytes),
    last_ip: row.last_ip || null,
    last_seen_at: iso(row.last_seen_at),
    backups: {
      count: Number(row.backup_count || 0),
      bytes: Number(row.backup_bytes || 0),
      last_at: iso(row.last_backup_at),
    },
  }));
}

module.exports = {
  // pure logic (unit tested without MariaDB)
  ENC,
  ENC_CHUNKED,
  IV_BYTES,
  TAG_BYTES,
  parsePositiveInt,
  parseCursor,
  parseLimit,
  quotaForPlan,
  quotaDecision,
  selectRetentionPrune,
  retentionPruneBytes,
  decodeBase64Strict,
  validateEncHeader,
  validateChunkedBlob,
  isChunkedBlob,
  validateBlob,
  validateEnvelopeInput,
  validateHeartbeatInput,
  cleanBranchLabel,
  cleanClientDate,
  seqDecision,
  validateAckInput,
  ackDecision,
  envelopeConsumed,
  syncBlockers,
  isDeadlockError,
  withDeadlockRetry,
  authDecision,
  ownsRow,
  isSafeStorageName,
  blobPath,
  sha256Hex,
  // operations
  authenticate,
  assertBranchMatches,
  accountUsage,
  uploadBackup,
  listBackups,
  getBackupForDownload,
  deleteBackup,
  pushEnvelopes,
  pullEnvelopes,
  ackEnvelopes,
  pruneConsumedEnvelopes,
  syncLag,
  recordHeartbeat,
  // operator dashboard
  hubStats,
  branchHealth,
};
