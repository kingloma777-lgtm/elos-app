'use strict';
// Desktop hub client: encrypted backup upload/restore + sync relay + heartbeat.
//
// Contract (hub side built in parallel; see INTEGRATION.md for assumptions
// that must be confirmed against the live hub):
//   POST   /api/hub/backup                 octet-stream ciphertext body
//   GET    /api/hub/backups                -> { backups: [...] }
//   GET    /api/hub/backup/:id/download    -> ciphertext stream
//   DELETE /api/hub/backup/:id
//   POST   /api/hub/sync/push              { envelopes: [...] }
//   GET    /api/hub/sync/pull?since=<seq>  -> { envelopes: [...], next_cursor,
//                                               compacted_through, history_gap }
//   POST   /api/hub/sync/ack               { cursor } (applied up to cursor)
//   POST   /api/hub/heartbeat
//
// Auth mirrors client/licence-client.js: the licence key is the credential,
// HTTPS only (plain HTTP allowed solely for a localhost dev server), redirects
// are refused so the credential can never be forwarded to another host, and
// every call has a timeout. Difference: the hub takes the credential in
// headers (x-licence-key, x-device-fingerprint) because backup upload is a
// binary stream, not JSON. The key never appears in a URL.
//
// Error rule (opposite of licence decide(), on purpose): backup/sync must
// NEVER fake success. Every failure throws HubError (or is reported in the
// queue-flush result) with kind transport|http|integrity|validation, and
// local state (queue, cursor, restored file) only advances on verified
// success. Silence here would mean a merchant believes a backup exists when
// it does not.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Works both in desktop/ (./crypto) and copied into src-full/client/
// (./hub-crypto, to avoid shadowing node's crypto by name confusion).
const hubCrypto = require('./hub-crypto');

class HubError extends Error {
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = 'HubError';
    this.kind = kind; // transport | http | integrity | validation
    this.status = extra.status || null;
    this.code = extra.code || null;
    this.retryable = Boolean(extra.retryable);
    this.cause = extra.cause;
    // Structured hub fields callers act on (seq conflict reason, quota
    // blockers, compaction floor) — carried, never parsed from messages.
    this.reason = extra.reason || null;
    this.seq = extra.seq !== undefined ? extra.seq : null;
    this.serverMaxSeq = extra.server_max_seq !== undefined ? extra.server_max_seq : null;
    this.compactedThrough = extra.compacted_through !== undefined ? extra.compacted_through : null;
    this.blockingBranches = extra.blocking_branches || null;
  }
}

function computeBackoff(attempt, { baseMs = 1000, maxMs = 60000, random = Math.random } = {}) {
  const exp = Math.min(maxMs, baseMs * 2 ** attempt);
  return Math.round(exp / 2 + random() * (exp / 2)); // equal jitter
}

const sleepDefault = (ms) => new Promise((res) => setTimeout(res, ms));

// Snapshot-cursor helpers (backup restore wiring). A snapshot cursor is
// the hub envelope id up to which the restored DB state is known to
// include applied sync changes. Adoption is EXACT-SET, never max:
// restoring an older snapshot must re-pull the envelopes between the
// snapshot and the pre-restore cursor (apply is idempotent), while
// keeping the higher cursor would skip them silently forever.
function validSnapshotCursor(cursor) {
  return Number.isInteger(cursor) && cursor >= 0;
}

// Resolve the cursor to adopt from the archive header and/or the hub
// backup listing. Both known -> the minimum (lower only re-pulls;
// higher could skip). Neither known -> null (unknown, never invented).
// A malformed value is refused loudly, never treated as unknown.
function resolveSnapshotCursor(headerCursor, explicitCursor) {
  const known = [];
  for (const cursor of [headerCursor, explicitCursor]) {
    if (cursor === undefined || cursor === null) continue;
    if (!validSnapshotCursor(cursor)) {
      throw new HubError('validation', 'snapshot cursor must be a non-negative integer');
    }
    known.push(cursor);
  }
  return known.length ? Math.min(...known) : null;
}

// Read + validate a hub state file without a client (boot-time restore
// runs before licence/DB exist). Absent file -> fresh state. Corrupt or
// misshapen file throws: overwriting it would drop the outbound queue.
function readHubStateFile(statePath) {
  if (!statePath || !fs.existsSync(statePath)) {
    return { cursor: 0, ackedCursor: 0, queue: [], nextSeq: 1 };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch (err) {
    throw new HubError('validation', `hub state file is corrupt: ${statePath}`, { cause: err });
  }
  if (!parsed || !validSnapshotCursor(parsed.cursor) || !Array.isArray(parsed.queue)
    || (parsed.nextSeq !== undefined && (!Number.isInteger(parsed.nextSeq) || parsed.nextSeq < 1))
    || (parsed.ackedCursor !== undefined && !validSnapshotCursor(parsed.ackedCursor))) {
    throw new HubError('validation', `hub state file has unexpected shape: ${statePath}`);
  }
  return { nextSeq: 1, ackedCursor: 0, ...parsed };
}

// Adopt a restored snapshot's cursor into the state file, atomically.
// ackedCursor drops to at most the snapshot cursor so the branch
// re-acks after re-pull (a fresh device keeps acked=0, so its snapshot
// ack reaches the hub and envelope cleanup can proceed). The outbound
// queue and nextSeq are preserved exactly.
function adoptSnapshotCursorFile(statePath, cursor) {
  if (!validSnapshotCursor(cursor)) {
    throw new HubError('validation', 'snapshot cursor must be a non-negative integer');
  }
  if (!statePath) throw new HubError('validation', 'hub state path is required to adopt a snapshot cursor');
  const state = readHubStateFile(statePath);
  state.cursor = cursor;
  state.ackedCursor = Math.min(state.ackedCursor || 0, cursor);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(tmp, statePath);
  return { cursor: state.cursor, ackedCursor: state.ackedCursor };
}

class HubClient {
  constructor({
    baseUrl,
    licenceKey,
    deviceFingerprint,
    deviceSecret, // backup key material; see crypto.js key-management notes
    appVersion = null,
    statePath = null, // JSON file for sync cursor + offline queue
    syncSecret = null, // optional shared secret: E2E-encrypt sync payloads
    fetchImpl = null,
    timeoutMs = 30000,
    uploadTimeoutMs = 10 * 60 * 1000,
    maxRetries = 3,
    baseDelayMs = 1000,
    sleep = sleepDefault,
    random = Math.random,
  } = {}) {
    if (!baseUrl) throw new HubError('validation', 'baseUrl is required');
    if (!licenceKey) throw new HubError('validation', 'licenceKey is required');
    if (!deviceFingerprint) throw new HubError('validation', 'deviceFingerprint is required');
    const url = new URL(baseUrl);
    const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !local) {
      throw new HubError('validation', 'refusing to send licence key over plain HTTP (insecure_base_url)');
    }
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.licenceKey = licenceKey;
    this.deviceFingerprint = deviceFingerprint;
    this.deviceSecret = deviceSecret || null;
    this.appVersion = appVersion;
    this.statePath = statePath;
    this.syncSecret = syncSecret;
    this.fetchImpl = fetchImpl || globalThis.fetch;
    if (typeof this.fetchImpl !== 'function') throw new HubError('validation', 'no fetch implementation available');
    this.timeoutMs = timeoutMs;
    this.uploadTimeoutMs = uploadTimeoutMs;
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.sleep = sleep;
    this.random = random;
    this._state = null;
    this._flushInFlight = null;
    this._pullInFlight = null;
  }

  // ---- local state: sync cursor + offline queue, atomic JSON writes ----

  _loadState() {
    if (this._state) return this._state;
    let state = { cursor: 0, ackedCursor: 0, queue: [], nextSeq: 1 };
    if (this.statePath && fs.existsSync(this.statePath)) {
      // A corrupt state file must surface, not silently reset the cursor
      // (resetting would re-apply history) or drop queued envelopes.
      const raw = fs.readFileSync(this.statePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Number.isInteger(parsed.cursor) || parsed.cursor < 0 || !Array.isArray(parsed.queue)
        || (parsed.nextSeq !== undefined && (!Number.isInteger(parsed.nextSeq) || parsed.nextSeq < 1))
        || (parsed.ackedCursor !== undefined
          && (!Number.isInteger(parsed.ackedCursor) || parsed.ackedCursor < 0))) {
        throw new HubError('validation', `hub state file has unexpected shape: ${this.statePath}`);
      }
      state = { nextSeq: 1, ackedCursor: 0, ...parsed };
    }
    this._state = state;
    return state;
  }

  _saveState() {
    if (!this.statePath) return;
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.tmp-${crypto.randomBytes(6).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(this._state), { mode: 0o600 });
    fs.renameSync(tmp, this.statePath);
  }

  get cursor() {
    return this._loadState().cursor;
  }

  get ackedCursor() {
    return this._loadState().ackedCursor || 0;
  }

  // Snapshot fallback: after restoring a backup whose sync_cursor is
  // known, adopt it as the pull cursor so only newer envelopes are
  // pulled (the next sync acks it). Explicit caller action only, and
  // only after the restore actually applied — never at download/stage
  // time. Exact-set (see helpers above): an older snapshot re-pulls
  // the difference instead of skipping it. ackedCursor drops to at
  // most the snapshot cursor so the re-pull is re-acked.
  adoptSnapshotCursor(cursor) {
    if (!validSnapshotCursor(cursor)) {
      throw new HubError('validation', 'snapshot cursor must be a non-negative integer');
    }
    const state = this._loadState();
    state.cursor = cursor;
    state.ackedCursor = Math.min(state.ackedCursor || 0, cursor);
    this._saveState();
    return { cursor: state.cursor, ackedCursor: state.ackedCursor };
  }

  get queuedCount() {
    return this._loadState().queue.length;
  }

  // ---- transport ----

  _headers(extra = {}) {
    return {
      'x-licence-key': this.licenceKey,
      'x-device-fingerprint': this.deviceFingerprint,
      ...(this.appVersion ? { 'x-app-version': this.appVersion } : {}),
      ...extra,
    };
  }

  async _request(method, urlPath, { body, headers, timeoutMs, streamBody = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs || this.timeoutMs);
    try {
      const init = {
        method,
        headers: this._headers(headers),
        redirect: 'error',
        signal: controller.signal,
      };
      if (body !== undefined) init.body = body;
      if (streamBody) init.duplex = 'half'; // required by Node fetch for stream bodies
      return await this.fetchImpl(this.baseUrl + urlPath, init);
    } catch (err) {
      throw new HubError(
        'transport',
        err && err.name === 'AbortError' ? `hub request timed out: ${method} ${urlPath}` : `hub unreachable: ${method} ${urlPath}: ${err && err.message}`,
        { retryable: true, cause: err }
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async _json(method, urlPath, payload, opts = {}) {
    const res = await this._request(method, urlPath, {
      body: payload === undefined ? undefined : JSON.stringify(payload),
      headers: payload === undefined ? {} : { 'content-type': 'application/json' },
      ...opts,
    });
    const text = await res.text();
    if (text.length > 16 * 1024 * 1024) throw new HubError('integrity', 'hub response too large');
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    if (res.status < 200 || res.status >= 300) {
      throw new HubError('http', `hub ${method} ${urlPath} failed: HTTP ${res.status}${json && json.code ? ` (${json.code})` : ''}`, {
        status: res.status,
        code: (json && json.code) || null,
        retryable: res.status === 429 || res.status >= 500 || Boolean(json && json.retryable),
        reason: (json && json.reason) || null,
        seq: json ? json.seq : null,
        server_max_seq: json ? json.server_max_seq : null,
        compacted_through: json ? json.compacted_through : null,
        blocking_branches: (json && json.blocking_branches) || null,
      });
    }
    if (json === null) {
      throw new HubError('integrity', `hub ${method} ${urlPath} returned HTTP ${res.status} with a non-JSON body; not treating as success`, { status: res.status });
    }
    return json;
  }

  // Retry transport errors, 429 and 5xx with exponential backoff + jitter.
  // 4xx (auth, validation) is never retried: it will not fix itself.
  async _withRetry(fn, { retries } = {}) {
    const max = retries === undefined ? this.maxRetries : retries;
    let lastErr;
    for (let attempt = 0; attempt <= max; attempt++) {
      try {
        return await fn(attempt);
      } catch (err) {
        lastErr = err;
        const retryable = err instanceof HubError && err.retryable;
        if (!retryable || attempt === max) throw err;
        await this.sleep(computeBackoff(attempt, { baseMs: this.baseDelayMs, random: this.random }));
      }
    }
    throw lastErr;
  }

  _requireDeviceSecret() {
    if (!this.deviceSecret) {
      throw new HubError('validation', 'deviceSecret is required for backup encryption/decryption (see crypto.js key management)');
    }
  }

  // ---- heartbeat ----

  async heartbeat(meta = {}) {
    const json = await this._json('POST', '/api/hub/heartbeat', {
      device_fingerprint: this.deviceFingerprint,
      app_version: this.appVersion,
      ...meta,
    });
    return json;
  }

  // ---- backup ----

  // Encrypts srcPath (a quiesced snapshot, e.g. SQLite VACUUM INTO output —
  // never a live DB file) to a temp ciphertext, uploads it streamed with its
  // SHA-256 and an idempotency key that is stable across retries of this
  // call, so a retry after a lost response cannot create a duplicate backup.
  async uploadBackup(srcPath, { label = null, idempotencyKey = null, syncCursor = null } = {}) {
    this._requireDeviceSecret();
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'temo-hub-'));
    const cipherPath = path.join(tmpDir, 'backup.tmh');
    try {
      const enc = await hubCrypto.encryptFile(srcPath, cipherPath, {
        licenceKey: this.licenceKey,
        deviceSecret: this.deviceSecret,
      });
      const idem = idempotencyKey || `bk-${crypto.randomUUID()}`;
      const json = await this._withRetry(async () => {
        const res = await this._request('POST', '/api/hub/backup', {
          body: fs.createReadStream(cipherPath),
          streamBody: true,
          timeoutMs: this.uploadTimeoutMs,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(enc.ciphertext_size),
            'x-content-sha256': enc.ciphertext_sha256,
            'x-idempotency-key': idem,
            // Snapshot cursor: a branch restoring this backup adopts it
            // and pulls only newer envelopes (compaction fallback).
            ...(Number.isInteger(syncCursor) && syncCursor >= 0
              ? { 'x-sync-cursor': String(syncCursor) } : {}),
            ...(label ? { 'x-backup-label': encodeURIComponent(label) } : {}),
          },
        });
        const text = await res.text();
        let body = null;
        try { body = JSON.parse(text); } catch { body = null; }
        if (res.status < 200 || res.status >= 300) {
          throw new HubError('http', `backup upload failed: HTTP ${res.status}${body && body.code ? ` (${body.code})` : ''}`, {
            status: res.status,
            code: (body && body.code) || null,
            retryable: res.status === 429 || res.status >= 500 || Boolean(body && body.retryable),
          });
        }
        const backup = body && (body.backup || body);
        if (!backup || !(backup.id || backup.backup_id)) {
          throw new HubError('integrity', 'hub accepted upload but returned no backup id; not treating as success', { status: res.status });
        }
        const echoedSha = backup.sha256 || backup.ciphertext_sha256 || backup.content_sha256;
        if (echoedSha && echoedSha !== enc.ciphertext_sha256) {
          throw new HubError('integrity', 'hub echoed a different ciphertext SHA-256 than was uploaded; backup on server does not match local ciphertext', { status: res.status });
        }
        return backup;
      });
      return {
        id: json.id || json.backup_id,
        ciphertext_sha256: enc.ciphertext_sha256,
        ciphertext_size: enc.ciphertext_size,
        plaintext_sha256: enc.plaintext_sha256,
        plaintext_size: enc.plaintext_size,
        idempotency_key: idem,
        server: json,
      };
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async listBackups() {
    const json = await this._json('GET', '/api/hub/backups');
    const backups = Array.isArray(json) ? json : json.backups;
    if (!Array.isArray(backups)) {
      throw new HubError('integrity', 'hub backup list response has no backups array; not treating as empty list');
    }
    return backups;
  }

  async deleteBackup(id) {
    if (!id) throw new HubError('validation', 'backup id is required');
    return this._json('DELETE', `/api/hub/backup/${encodeURIComponent(id)}`);
  }

  // Downloads ciphertext to a temp file, verifies ciphertext SHA-256 (when
  // the server provides one), decrypts to a second temp file verifying GCM
  // + plaintext SHA-256, and only then moves plaintext to destPath. Any
  // failure leaves destPath untouched.
  async downloadBackup(id, destPath, { expectedCiphertextSha256 = null, expectedPlaintextSha256 = null, overwrite = false } = {}) {
    this._requireDeviceSecret();
    if (!id) throw new HubError('validation', 'backup id is required');
    if (!overwrite && fs.existsSync(destPath)) {
      throw new HubError('validation', `refusing to overwrite existing file: ${destPath}`);
    }
    const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'temo-hub-'));
    const cipherPath = path.join(tmpDir, 'backup.tmh');
    const plainTmp = path.join(tmpDir, 'backup.plain');
    try {
      const res = await this._request('GET', `/api/hub/backup/${encodeURIComponent(id)}/download`, {
        timeoutMs: this.uploadTimeoutMs,
      });
      if (res.status < 200 || res.status >= 300) {
        const text = await res.text().catch(() => '');
        let code = null;
        try { code = JSON.parse(text).code; } catch { /* keep null */ }
        throw new HubError('http', `backup download failed: HTTP ${res.status}${code ? ` (${code})` : ''}`, {
          status: res.status, code, retryable: res.status === 429 || res.status >= 500,
        });
      }
      const serverSha = (res.headers && typeof res.headers.get === 'function' && res.headers.get('x-content-sha256')) || null;
      const hash = crypto.createHash('sha256');
      let size = 0;
      const out = fs.createWriteStream(cipherPath, { flags: 'wx' });
      try {
        for await (const chunk of res.body) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          hash.update(buf);
          size += buf.length;
          if (size > 2200 * 1024 * 1024) throw new HubError('integrity', 'backup download exceeds size cap');
          if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
        }
        await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
      } catch (err) {
        out.destroy();
        if (err instanceof HubError) throw err;
        throw new HubError('transport', `backup download stream failed: ${err.message}`, { retryable: true, cause: err });
      }
      const ciphertextSha256 = hash.digest('hex');
      const expectedCipher = expectedCiphertextSha256 || serverSha;
      if (expectedCipher && ciphertextSha256 !== expectedCipher) {
        throw new HubError('integrity', 'downloaded ciphertext SHA-256 does not match expected value; refusing to decrypt');
      }
      let dec;
      try {
        dec = await hubCrypto.decryptFile(cipherPath, plainTmp, {
          licenceKey: this.licenceKey,
          deviceSecret: this.deviceSecret,
          expectedSha256: expectedPlaintextSha256 || undefined,
        });
      } catch (err) {
        throw new HubError('integrity', `backup decryption/integrity check failed: ${err.message}`, { code: err.code || null, cause: err });
      }
      await fs.promises.mkdir(path.dirname(path.resolve(destPath)), { recursive: true });
      // rename across filesystems can fail; copy+unlink fallback, still only
      // after full verification above.
      try {
        await fs.promises.rename(plainTmp, destPath);
      } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        await fs.promises.copyFile(plainTmp, destPath);
        await fs.promises.unlink(plainTmp).catch(() => {});
      }
      return {
        id,
        path: destPath,
        ciphertext_sha256: ciphertextSha256,
        ciphertext_size: size,
        plaintext_sha256: dec.plaintext_sha256,
        plaintext_size: dec.plaintext_size,
        created_at: dec.created_at,
      };
    } finally {
      await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Restore over targetPath (e.g. the live DB path). The replacement happens
  // only after download + decrypt + integrity verification, via a staging
  // file in the target's own directory and an atomic rename. The previous
  // file is kept as `<target>.pre-restore-<timestamp>` unless disabled.
  // CALLER MUST stop/close the database first: replacing a DB file under an
  // open SQLite connection corrupts state regardless of this client.
  async restoreBackup(id, targetPath, { keepPreRestoreCopy = true, ...downloadOpts } = {}) {
    const dir = path.dirname(path.resolve(targetPath));
    await fs.promises.mkdir(dir, { recursive: true });
    const staging = path.join(dir, `.restore-staging-${crypto.randomBytes(6).toString('hex')}`);
    try {
      const result = await this.downloadBackup(id, staging, downloadOpts);
      let preRestorePath = null;
      if (keepPreRestoreCopy && fs.existsSync(targetPath)) {
        preRestorePath = `${targetPath}.pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        await fs.promises.copyFile(targetPath, preRestorePath);
      }
      await fs.promises.rename(staging, targetPath);
      return { ...result, path: targetPath, pre_restore_path: preRestorePath };
    } catch (err) {
      await fs.promises.unlink(staging).catch(() => {});
      throw err;
    }
  }

  // ---- sync relay ----

  _wrapEnvelope(env) {
    if (!env || typeof env !== 'object' || !env.type) {
      throw new HubError('validation', 'sync envelope requires a type');
    }
    if (!this.syncSecret) {
      throw new HubError('validation', 'syncSecret is required: the hub refuses plaintext sync envelopes');
    }
    const state = this._loadState();
    const seq = Number.isInteger(env.seq) && env.seq > 0 ? env.seq : state.nextSeq;
    state.nextSeq = Math.max(state.nextSeq, seq + 1);
    // Key material is the shared branch secret only (constant label, not the
    // per-branch licence key): every branch of the account must decrypt.
    const plain = Buffer.from(JSON.stringify({
      type: env.type,
      created_at: env.created_at || new Date().toISOString(),
      payload: env.payload === undefined ? null : env.payload,
    }), 'utf8');
    const enc = hubCrypto.encryptBuffer(plain, {
      licenceKey: 'temo-sync-v1',
      deviceSecret: this.syncSecret,
    });
    return {
      seq,
      idempotency_key: env.client_id || crypto.randomUUID(),
      payload: { enc: enc.toString('base64') },
      sha256: hubCrypto.sha256Buffer(enc),
    };
  }

  _unwrapEnvelope(env) {
    const b64 = env && (env.ciphertext_base64 || (env.payload && env.payload.enc));
    if (!b64) {
      throw new HubError('integrity', `sync envelope ${env && (env.id || env.seq)} has no ciphertext; refusing to apply it as data`);
    }
    if (!this.syncSecret) {
      throw new HubError('integrity', `sync envelope ${env.id || env.seq} is encrypted but no syncSecret is configured`);
    }
    try {
      const plain = hubCrypto.decryptBuffer(Buffer.from(b64, 'base64'), {
        licenceKey: 'temo-sync-v1',
        deviceSecret: this.syncSecret,
      });
      const inner = JSON.parse(plain.toString('utf8'));
      return { id: env.id, branch_id: env.branch_id, seq: env.seq, type: inner.type, created_at: inner.created_at, payload: inner.payload };
    } catch (err) {
      throw new HubError('integrity', `sync envelope ${env.id || env.seq} failed decryption: ${err.message}`, { cause: err });
    }
  }

  async pushEnvelopes(envelopes) {
    if (!Array.isArray(envelopes) || envelopes.length === 0) {
      throw new HubError('validation', 'pushEnvelopes requires a non-empty array');
    }
    const wrapped = envelopes.map((e) => this._wrapEnvelope(e));
    this._saveState();
    const json = await this._withRetry(() => this._json('POST', '/api/hub/sync/push', {
      device_fingerprint: this.deviceFingerprint,
      envelopes: wrapped,
    }));
    const accepted = json.accepted_count !== undefined ? json.accepted_count : (typeof json.accepted === 'number' ? json.accepted : (Array.isArray(json.accepted) ? json.accepted.length : (Array.isArray(json.results) ? json.results.length : undefined)));
    if (accepted === undefined) {
      throw new HubError('integrity', 'hub sync push response does not say how many envelopes were accepted; not treating as success');
    }
    if (accepted !== wrapped.length) {
      throw new HubError('integrity', `hub accepted ${accepted} of ${wrapped.length} sync envelopes; treating the batch as not fully delivered`, { code: 'PARTIAL_ACCEPT' });
    }
    return { accepted, last_seq: json.last_seq !== undefined ? json.last_seq : (json.seq !== undefined ? json.seq : null), results: json.results || null, envelopes: wrapped };
  }

  // Queue envelopes durably first; delivery is flushQueue()'s job. This is
  // the offline path: enqueue never touches the network and never pretends
  // the hub has the data.
  enqueueEnvelopes(envelopes) {
    if (!Array.isArray(envelopes) || envelopes.length === 0) {
      throw new HubError('validation', 'enqueueEnvelopes requires a non-empty array');
    }
    const state = this._loadState();
    const wrapped = envelopes.map((e) => this._wrapEnvelope(e));
    state.queue.push(...wrapped);
    this._saveState();
    return { queued: wrapped.length, queue_size: state.queue.length };
  }

  // Pushes the offline queue in batches. Only hub-acknowledged envelopes are
  // removed. On failure the remainder stays queued and the error is returned
  // in the result (sent count is exact) — never swallowed, never faked.
  async flushQueue(opts = {}) {
    if (this._flushInFlight) return this._flushInFlight;
    this._flushInFlight = this._flushQueueInner(opts)
      .finally(() => { this._flushInFlight = null; });
    return this._flushInFlight;
  }

  async _pushRaw(batch) {
    // Already wrapped at enqueue time; push raw to avoid re-wrapping
    // (which would mint new client_ids and defeat hub-side dedupe).
    const json = await this._withRetry(() => this._json('POST', '/api/hub/sync/push', {
      device_fingerprint: this.deviceFingerprint,
      envelopes: batch,
    }));
    const accepted = json.accepted_count !== undefined ? json.accepted_count : (typeof json.accepted === 'number' ? json.accepted : (Array.isArray(json.accepted) ? json.accepted.length : (Array.isArray(json.results) ? json.results.length : undefined)));
    if (accepted !== batch.length) {
      throw new HubError('integrity', `hub accepted ${accepted} of ${batch.length} queued envelopes; keeping the whole batch queued`, { code: 'PARTIAL_ACCEPT' });
    }
    return json;
  }

  async _flushQueueInner({ batchSize = 100 } = {}) {
    batchSize = Number(batchSize);
    if (!Number.isInteger(batchSize) || batchSize < 1) batchSize = 100;
    batchSize = Math.min(batchSize, 500);
    const state = this._loadState();
    let sent = 0;
    const dropped = [];
    const removeQueued = (item) => {
      const ix = state.queue.indexOf(item);
      if (ix >= 0) state.queue.splice(ix, 1);
    };
    while (state.queue.length > 0) {
      const batch = state.queue.slice(0, batchSize);
      try {
        await this._pushRaw(batch);
      } catch (err) {
        // One poisoned envelope must not jam the queue: a seq conflict
        // splits the batch and retries singly. Only an envelope the hub
        // proves was already consumed+compacted (seq-already-consumed:
        // delivered long ago, response lost, tombstone expired) is
        // dropped — and reported in `dropped`, never silently. Any other
        // conflict keeps its envelope queued and stops the flush.
        if (!(err instanceof HubError) || err.code !== 'SYNC_SEQ_CONFLICT') {
          return { sent, remaining: state.queue.length, dropped, error: err };
        }
        let progressed = false;
        for (const item of batch) {
          try {
            await this._pushRaw([item]);
            removeQueued(item);
            sent += 1;
            progressed = true;
            this._saveState();
          } catch (singleErr) {
            if (singleErr instanceof HubError && singleErr.code === 'SYNC_SEQ_CONFLICT'
                && singleErr.reason === 'seq-already-consumed') {
              removeQueued(item);
              dropped.push({ seq: item.seq, reason: singleErr.reason, server_max_seq: singleErr.serverMaxSeq });
              progressed = true;
              this._saveState();
              continue;
            }
            return { sent, remaining: state.queue.length, dropped, error: singleErr };
          }
        }
        if (!progressed) return { sent, remaining: state.queue.length, dropped, error: err };
        continue;
      }
      // Remove exactly the acknowledged objects, wherever they now sit.
      for (const item of batch) removeQueued(item);
      sent += batch.length;
      this._saveState();
    }
    return { sent, remaining: 0, dropped, error: null };
  }

  // Ack applied cursor to the hub. Only ever called after apply + local
  // cursor persist; the hub clamps/monotonic-guards it, so replaying an
  // ack after a disconnect is a safe no-op. Failure is returned, not
  // thrown into the apply path: ackedCursor stays behind and the next
  // sync retries, so cleanup simply waits — never deletes early.
  async ackSync(cursor = this.cursor) {
    if (!Number.isInteger(cursor) || cursor < 0) {
      throw new HubError('validation', 'ack cursor must be a non-negative integer');
    }
    const state = this._loadState();
    if (cursor <= (state.ackedCursor || 0)) {
      return { acked_cursor: state.ackedCursor, advanced: false, skipped: true };
    }
    const json = await this._withRetry(() => this._json('POST', '/api/hub/sync/ack', {
      device_fingerprint: this.deviceFingerprint,
      cursor,
    }));
    const acked = Number.isInteger(json.acked_cursor) ? json.acked_cursor : cursor;
    state.ackedCursor = Math.max(state.ackedCursor || 0, acked);
    this._saveState();
    return json;
  }

  async pullEnvelopes({ since, limit = 500 } = {}) {
    const from = since === undefined ? this.cursor : since;
    if (!Number.isInteger(from) || from < 0) throw new HubError('validation', 'since cursor must be a non-negative integer');
    limit = Number(limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new HubError('validation', 'limit must be an integer between 1 and 1000');
    }
    const json = await this._withRetry(() =>
      this._json('GET', `/api/hub/sync/pull?since=${encodeURIComponent(from)}&limit=${encodeURIComponent(limit)}`));
    const envelopes = Array.isArray(json) ? json : json.envelopes;
    if (!Array.isArray(envelopes)) {
      throw new HubError('integrity', 'hub sync pull response has no envelopes array; not treating as "nothing new"');
    }
    let nextCursor = json.next_cursor !== undefined ? json.next_cursor
      : (json.last_seq !== undefined ? json.last_seq : null);
    if (nextCursor === null) {
      // Derive from max seq; if envelopes carry no seq either, we cannot
      // advance safely — surface it instead of guessing.
      const seqs = envelopes.map((e) => e.seq).filter((s) => Number.isInteger(s));
      if (envelopes.length > 0 && seqs.length !== envelopes.length) {
        throw new HubError('integrity', 'hub sync pull returned envelopes without seq and no next_cursor; cannot advance cursor safely');
      }
      nextCursor = seqs.length ? Math.max(...seqs) : from;
    }
    if (!Number.isInteger(nextCursor) || nextCursor < from) {
      throw new HubError('integrity', `hub sync pull returned implausible next_cursor ${nextCursor} for since=${from}`);
    }
    // Audit-D78: one poison envelope must not block sync forever. Quarantine
    // it (reported, cursor advances past the page), apply the rest.
    const good = [];
    const quarantined = [];
    for (const e of envelopes) {
      try { good.push(this._unwrapEnvelope(e)); }
      catch (err) { quarantined.push({ id: e && e.id, seq: e && e.seq, branch_id: e && e.branch_id, error: err.message }); }
    }
    return {
      envelopes: good, quarantined, next_cursor: nextCursor, since: from,
      has_more: Boolean(json.has_more) || envelopes.length >= limit,
      compacted_through: Number.isInteger(json.compacted_through) ? json.compacted_through : 0,
      history_gap: Boolean(json.history_gap || json.snapshot_required),
    };
  }

  // Pull + apply + only then persist the cursor. If applyFn throws, the
  // cursor stays put and the same envelopes will be redelivered next time:
  // at-least-once delivery, so applyFn MUST be idempotent (dedupe on
  // client_id / seq).
  async pullAndApply(applyFn, opts = {}) {
    if (this._pullInFlight) return this._pullInFlight;
    this._pullInFlight = this._pullAndApplyInner(applyFn, opts)
      .finally(() => { this._pullInFlight = null; });
    return this._pullInFlight;
  }

  async _pullAndApplyInner(applyFn, { limit = 500 } = {}) {
    if (typeof applyFn !== 'function') throw new HubError('validation', 'pullAndApply requires an apply function');
    const page = await this.pullEnvelopes({ limit });
    const { envelopes, quarantined, next_cursor, since, has_more } = page;
    // History gap: envelopes between our cursor and the compaction floor
    // were consumed by every then-existing branch and deleted. Applying
    // newer changes on this stale base could resurrect deleted rows, so
    // refuse loudly: restore a snapshot and adoptSnapshotCursor() its
    // sync_cursor, then pull again. Cursor does not advance.
    if (page.history_gap) {
      throw new HubError(
        'integrity',
        `sync history gap: cursor ${since} is behind compacted history through ${page.compacted_through}; restore a snapshot and adopt its sync_cursor before syncing`,
        { code: 'SYNC_HISTORY_GAP', compacted_through: page.compacted_through }
      );
    }
    let skipped = 0;
    for (const env of envelopes) {
      const r = await applyFn(env);
      if (r && Array.isArray(r.skipped)) skipped += r.skipped.length;
    }
    const state = this._loadState();
    state.cursor = next_cursor;
    this._saveState();
    // Ack only after apply + cursor persist (quarantined envelopes are
    // included: the cursor already advances past them by design, D78).
    // Ack failure does not un-apply: ackedCursor stays behind and the
    // next sync re-acks; hub cleanup simply waits.
    let ack = null;
    let ackError = null;
    try {
      ack = await this.ackSync(next_cursor);
    } catch (err) {
      ackError = err;
    }
    return {
      applied: envelopes.length, quarantined: quarantined || [], skipped,
      has_more: Boolean(has_more), cursor: next_cursor, since,
      acked_cursor: this.ackedCursor,
      ...(ackError ? { ack_error: ackError } : {}),
      ...(ack && ack.blocking_branches ? { blocking_branches: ack.blocking_branches } : {}),
    };
  }

  async syncOnce(applyFn, opts = {}) {
    const flush = await this.flushQueue(opts);
    if (flush.error) return { flush, pull: null, error: flush.error };
    const pull = await this.pullAndApply(applyFn, opts);
    return { flush, pull, error: null };
  }
}

module.exports = {
  HubClient, HubError, computeBackoff,
  validSnapshotCursor, resolveSnapshotCursor, readHubStateFile, adoptSnapshotCursorFile,
};
