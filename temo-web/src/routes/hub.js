'use strict';
// Sync hub + encrypted backup endpoints, mounted at /api/hub.
//
// Auth is the licence key + bound device fingerprint, sent either as headers
// (required for GET/DELETE and for raw backup uploads, which have no JSON
// body) or as JSON body fields on POSTs — the same field names the licensing
// API uses. The key never travels in a query string: URLs end up in logs.
//
//   X-Temo-Licence-Key, X-Temo-Device-Fingerprint,
//   X-Temo-Install-Id, X-Temo-Hardware (comma-separated signal hashes),
//   X-Temo-App-Version
// The unprefixed spellings the desktop client uses (x-licence-key,
// x-device-fingerprint, x-install-id, x-hardware, x-app-version) are
// accepted as aliases everywhere the prefixed ones are.
//
// The one unauthenticated exception is branch join codes
// (POST /join-code/preview and /join-code/redeem, src/join-code.js): the
// new branch device has no licence yet, so the short human-typed code is
// the credential — tightly rate-limited per IP, uniform errors, one-time
// redeem. Issuing a code (POST /join-code) is HQ licence+device auth.
//
// Answers are plain JSON, not signed envelopes: a hub answer decides nothing
// about selling (the signed licence payload does that), and the data itself
// is client-encrypted ciphertext whose integrity the client checks with the
// GCM tag and sha256. A hub error is never a lock signal.
const fs = require('node:fs');
const express = require('express');
const hub = require('../hub');
const joinCode = require('../join-code');
const ratelimit = require('../ratelimit');
const { clientIp } = require('./api');

const router = express.Router();

// Per-minute ceilings by endpoint class. Writes move megabytes, so they are
// tighter; heartbeat is chatty by design. All reuse ratelimit.js buckets
// (hashed at rest, so no licence key is stored).
const LIMITS = {
  write: { ip: 30, key: 20 },
  read: { ip: 120, key: 60 },
  heartbeat: { ip: 60, key: 30 },
  // Issuing a join code invalidates the previous one for that branch, so
  // it is tighter than a generic write.
  joinCreate: { ip: 20, key: 10 },
  window: 60,
};

// Preview/redeem are unauthenticated (the new branch device has no licence
// yet) and the code is short enough to type, so guessing must be slow:
// 10 attempts per IP per 10 minutes on each endpoint, counted for unknown
// and malformed codes too. A legitimate join needs one of each.
const JOIN_UNAUTH_LIMIT = { limit: 10, windowSeconds: 600 };

function failure(res, err) {
  const status = err.status || 500;
  const body = {
    kind: 'error',
    code: err.code || 'INTERNAL',
    message_ar: err.message_ar || 'حصل خطأ عند السيرفر.',
    retryable: err.retryable === true,
    server_time: new Date().toISOString(),
    ...(err.extra || {}),
  };
  if (status >= 500 && err.code === 'OVERLOADED') {
    // Expected under saturation: retryable 503, no per-request log flood
    // (tens of thousands of lines during a collapse help nobody).
    body.code = 'OVERLOADED';
    body.retryable = true;
    res.set('Retry-After', '5');
  } else if (status >= 500) {
    console.error('[hub]', err);
    body.code = 'INTERNAL';
    body.retryable = true;
  }
  res.status(status).set('Cache-Control', 'no-store').json(body);
}

function header(req, name) {
  const value = req.get(name);
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Auth material from headers first, then JSON body fields. */
function authInput(req) {
  const body = req.body && !Buffer.isBuffer(req.body) ? req.body : {};
  return {
    licenceKey: header(req, 'x-temo-licence-key') || header(req, 'x-licence-key')
      || body.key || body.licence_key || null,
    fingerprint: header(req, 'x-temo-device-fingerprint')
      || header(req, 'x-device-fingerprint')
      || body.device_fingerprint || body.fingerprint || null,
    installId: header(req, 'x-temo-install-id') || header(req, 'x-install-id')
      || body.install_id || null,
    hardware: header(req, 'x-temo-hardware') || header(req, 'x-hardware')
      || body.hardware || null,
  };
}

async function guard(req, res, cls) {
  const { licenceKey } = authInput(req);
  const limits = LIMITS[cls];
  const result = await ratelimit.check({
    ip: 'hub-' + cls + ':' + clientIp(req),
    key: licenceKey ? 'hub-' + cls + ':k:' + String(licenceKey).slice(0, 64) : null,
    ipLimit: limits.ip,
    keyLimit: limits.key,
    windowSeconds: LIMITS.window,
  });
  if (!result.allowed) {
    res.set('Retry-After', String(result.retryAfter));
    res.status(429).set('Cache-Control', 'no-store').json({
      kind: 'error',
      code: 'RATE_LIMITED',
      message_ar: 'محاولات كتير في وقت قصير. جرّب تاني بعد شوية.',
      retryable: true,
      blocked_by: result.blockedBy,
      retry_after_s: result.retryAfter,
      server_time: new Date().toISOString(),
    });
    return false;
  }
  return true;
}

async function authenticate(req) {
  return hub.authenticate(authInput(req));
}

function answer(res, status, payload) {
  res.status(status).set('Cache-Control', 'no-store').json({
    ...payload,
    server_time: new Date().toISOString(),
  });
}

// Percent-encoded branch labels ride in a header on raw uploads (Arabic text
// is not header-safe raw); a malformed escape falls back to the raw value and
// hub.cleanBranchLabel still strips control characters.
function decodeLabel(value) {
  if (!value) return null;
  try {
    return decodeURIComponent(value);
  } catch (_err) {
    return value;
  }
}

// POST /api/hub/backup — upload one encrypted backup.
// Raw form (large backups): Content-Type application/octet-stream, body is
// the ciphertext, header carries X-Temo-Enc / X-Temo-Iv / X-Temo-Tag /
// X-Temo-Sha256 / X-Temo-Branch-Label (percent-encoded) /
// X-Temo-Client-Created-At. JSON form (small backups): ciphertext_base64
// plus the same fields in the body, capped by the hub JSON body limit.
router.post('/backup', async (req, res) => {
  try {
    if (!(await guard(req, res, 'write'))) return;
    const auth = await authenticate(req);
    let input;
    if (Buffer.isBuffer(req.body)) {
      input = {
        ciphertext: req.body,
        // enc/iv/tag may be omitted when the body is a self-describing
        // TMOHUB1 chunked blob; hub.validateBlob tells the shapes apart.
        enc: header(req, 'x-temo-enc'),
        iv: header(req, 'x-temo-iv'),
        tag: header(req, 'x-temo-tag'),
        sha256: header(req, 'x-temo-sha256') || header(req, 'x-content-sha256'),
        branchLabel: decodeLabel(
          header(req, 'x-temo-branch-label') || header(req, 'x-backup-label')
        ),
        clientCreatedAt: header(req, 'x-temo-client-created-at'),
        // Snapshot cursor for the restore fallback (see hub.uploadBackup).
        syncCursor: header(req, 'x-temo-sync-cursor') || header(req, 'x-sync-cursor'),
        idempotencyKey: header(req, 'x-temo-idempotency-key')
          || header(req, 'x-idempotency-key'),
      };
      hub.assertBranchMatches(auth, header(req, 'x-temo-branch-id'));
    } else {
      const body = req.body || {};
      hub.assertBranchMatches(auth, body.branch_id);
      input = {
        ciphertext: hub.decodeBase64Strict(body.ciphertext_base64, 'ciphertext_base64'),
        enc: body.enc,
        iv: body.iv,
        tag: body.tag,
        sha256: body.sha256,
        branchLabel: body.branch_label || body.label,
        clientCreatedAt: body.client_created_at,
        syncCursor: body.sync_cursor,
        idempotencyKey: body.idempotency_key || header(req, 'x-idempotency-key'),
      };
    }
    const result = await hub.uploadBackup(auth, { ...input, ip: clientIp(req) });
    answer(res, result.duplicate ? 200 : 201, {
      kind: 'hub.backup',
      backup: result.backup,
      duplicate: result.duplicate,
      pruned_backup_ids: result.prunedBackupIds,
      quota: result.quota,
    });
  } catch (err) {
    failure(res, err);
  }
});

// GET /api/hub/backups — this account's backups, all its branches, newest
// first. Optional ?branch_id= filters within the account; ?limit= caps.
router.get('/backups', async (req, res) => {
  try {
    if (!(await guard(req, res, 'read'))) return;
    const auth = await authenticate(req);
    let branchId = null;
    if (req.query.branch_id !== undefined) {
      branchId = hub.parsePositiveInt(req.query.branch_id);
      if (branchId === null) {
        return failure(res, Object.assign(new Error('INVALID_BRANCH'), {
          status: 400, code: 'INVALID_BRANCH', message_ar: 'معرّف الفرع مش صالح.',
        }));
      }
    }
    const backups = await hub.listBackups(auth.accountId, {
      branchId,
      limit: hub.parseLimit(req.query.limit, 100, 500),
    });
    const usage = await hub.accountUsage(auth.accountId);
    answer(res, 200, {
      kind: 'hub.backups',
      branch_id: auth.branchId,
      backups,
      quota: {
        quota_bytes: auth.quotaBytes,
        used_bytes: usage.usedBytes,
        backup_bytes: usage.backupBytes,
        sync_bytes: usage.syncBytes,
        remaining_bytes: Math.max(0, auth.quotaBytes - usage.usedBytes),
        plan: auth.plan,
      },
    });
  } catch (err) {
    failure(res, err);
  }
});

// GET /api/hub/backup/:id/download — ciphertext bytes plus the encryption
// header needed to open them on the client. Own account only; a backup from
// another account is a 404, identical to a nonexistent id.
router.get('/backup/:id/download', async (req, res) => {
  try {
    if (!(await guard(req, res, 'read'))) return;
    const auth = await authenticate(req);
    const { backup, filePath, sizeBytes } = await hub.getBackupForDownload(
      auth, req.params.id, clientIp(req)
    );
    res.status(200).set({
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(sizeBytes),
      'Content-Disposition': 'attachment; filename="temo-backup-' + backup.id + '.bin"',
      'Cache-Control': 'no-store',
      'X-Temo-Backup-Id': String(backup.id),
      'X-Temo-Branch-Id': String(backup.branch_id),
      'X-Temo-Enc': backup.enc,
      ...(backup.iv ? { 'X-Temo-Iv': backup.iv } : {}),
      ...(backup.tag ? { 'X-Temo-Tag': backup.tag } : {}),
      'X-Temo-Sha256': backup.sha256,
      'X-Content-Sha256': backup.sha256,
    });
    const stream = fs.createReadStream(filePath);
    stream.on('error', (err) => {
      console.error('[hub] download stream', err.message);
      if (!res.headersSent) failure(res, err);
      else res.destroy(err);
    });
    stream.pipe(res);
  } catch (err) {
    failure(res, err);
  }
});

// DELETE /api/hub/backup/:id — own account only, same 404 rule.
router.delete('/backup/:id', async (req, res) => {
  try {
    if (!(await guard(req, res, 'write'))) return;
    const auth = await authenticate(req);
    const result = await hub.deleteBackup(auth, req.params.id, clientIp(req));
    answer(res, 200, { kind: 'hub.backup.deleted', id: result.id });
  } catch (err) {
    failure(res, err);
  }
});

// POST /api/hub/sync/push — encrypted change envelopes for this branch.
// Body: { envelopes: [{ seq, idempotency_key, enc, iv, tag, sha256,
// ciphertext_base64 }, ...] } in ascending seq order (a single envelope may
// also be sent as the body itself). Retries with the same idempotency key
// and identical bytes answer duplicate:true instead of storing twice.
router.post('/sync/push', async (req, res) => {
  try {
    if (!(await guard(req, res, 'write'))) return;
    const auth = await authenticate(req);
    const body = req.body || {};
    hub.assertBranchMatches(auth, body.branch_id);
    const inputs = Array.isArray(body.envelopes) ? body.envelopes : [body];
    const result = await hub.pushEnvelopes(auth, inputs, clientIp(req));
    answer(res, 200, {
      kind: 'hub.sync.push',
      branch_id: auth.branchId,
      accepted: result.accepted,
      accepted_count: result.accepted.length,
      server_max_seq: result.serverMaxSeq,
      last_seq: result.serverMaxSeq,
      quota: result.quota,
    });
  } catch (err) {
    failure(res, err);
  }
});

// GET /api/hub/sync/pull?since=<cursor>&limit=<n> — other branches'
// envelopes for this account after the cursor (0 = from the beginning).
// Loop while has_more, persisting next_cursor after applying each page.
router.get('/sync/pull', async (req, res) => {
  try {
    if (!(await guard(req, res, 'read'))) return;
    const auth = await authenticate(req);
    const result = await hub.pullEnvelopes(auth, {
      since: req.query.since,
      limit: req.query.limit,
    }, clientIp(req));
    answer(res, 200, {
      kind: 'hub.sync.pull',
      branch_id: auth.branchId,
      envelopes: result.envelopes,
      next_cursor: result.nextCursor,
      has_more: result.hasMore,
      // Compaction floor + explicit gap signal: history_gap means the
      // caller's cursor is behind envelopes already consumed by every
      // then-existing branch and deleted; restore a snapshot (adopt its
      // sync_cursor) instead of applying on a stale base.
      compacted_through: result.compactedThrough,
      history_gap: result.historyGap,
      snapshot_required: result.historyGap,
    });
  } catch (err) {
    failure(res, err);
  }
});

// POST /api/hub/sync/ack — this branch applied everything up to `cursor`.
// Sent by the desktop only after apply + local cursor persist; monotonic
// and clamped server-side, so replays/reconnects are safe no-ops. Acking
// is what eventually lets cleanup delete envelopes (after every other
// branch acked + the retention grace); it never deletes undelivered data.
router.post('/sync/ack', async (req, res) => {
  try {
    if (!(await guard(req, res, 'write'))) return;
    const auth = await authenticate(req);
    const body = req.body || {};
    hub.assertBranchMatches(auth, body.branch_id);
    const result = await hub.ackEnvelopes(auth, body, clientIp(req));
    answer(res, 200, { kind: 'hub.sync.ack', ...result });
  } catch (err) {
    failure(res, err);
  }
});

// POST /api/hub/heartbeat — branch health metadata only: app version, last
// sync time/seq, database size, branch label. Nothing about sales.
router.post('/heartbeat', async (req, res) => {
  try {
    if (!(await guard(req, res, 'heartbeat'))) return;
    const auth = await authenticate(req);
    const body = req.body || {};
    hub.assertBranchMatches(auth, body.branch_id);
    const health = await hub.recordHeartbeat(auth, {
      ...body,
      app_version: body.app_version || header(req, 'x-temo-app-version')
        || header(req, 'x-app-version'),
    }, clientIp(req));
    answer(res, 200, { kind: 'hub.heartbeat', health });
  } catch (err) {
    failure(res, err);
  }
});

// Per-IP guard for the unauthenticated join-code endpoints. Same 429 shape
// as guard() above; bucket names are hashed at rest by ratelimit.js.
async function joinUnauthGuard(req, res, action) {
  const hit = await ratelimit.hit(
    'hub-join-' + action + '-ip:' + clientIp(req),
    JOIN_UNAUTH_LIMIT.limit,
    JOIN_UNAUTH_LIMIT.windowSeconds
  );
  if (hit.allowed) return true;
  res.set('Retry-After', String(hit.resetIn));
  res.status(429).set('Cache-Control', 'no-store').json({
    kind: 'error',
    code: 'RATE_LIMITED',
    message_ar: 'محاولات كتير في وقت قصير. جرّب تاني بعد شوية.',
    retryable: true,
    blocked_by: 'ip',
    retry_after_s: hit.resetIn,
    server_time: new Date().toISOString(),
  });
  return false;
}

// POST /api/hub/join-code — HQ desktop issues a branch join code.
// Licence + bound device auth as everywhere on the hub, and the licence's
// branch must be the HQ branch (is_hq=1) or 403 HQ_ONLY.
// Body: { code, local_branch_id, branch_name, shop_name,
// payload_ciphertext } (+ auth fields/headers). Only HMAC-SHA256(code) is
// stored, never the code; the payload is opaque desktop-encrypted
// ciphertext. Issuing invalidates prior unused codes for the same
// account + local_branch_id. 24h expiry.
router.post('/join-code', async (req, res) => {
  try {
    if (!(await guard(req, res, 'joinCreate'))) return;
    const auth = await authenticate(req);
    const body = req.body && !Buffer.isBuffer(req.body) ? req.body : {};
    const result = await joinCode.createJoinCode(auth, body, clientIp(req));
    answer(res, 201, { kind: 'hub.join_code', ...result });
  } catch (err) {
    failure(res, err);
  }
});

// POST /api/hub/join-code/preview — unauthenticated, tight rate limit.
// Body: { code }. Returns branchId/branchName/shopName/expiresAt (plus
// snake_case aliases) for a live code WITHOUT consuming it, so the new
// device can show "you are about to join X" before committing. Unknown,
// malformed, expired, used and invalidated codes all answer the identical
// 404 JOIN_CODE_INVALID.
router.post('/join-code/preview', async (req, res) => {
  try {
    if (!(await joinUnauthGuard(req, res, 'preview'))) return;
    const body = req.body && !Buffer.isBuffer(req.body) ? req.body : {};
    const result = await joinCode.previewJoinCode(body.code, clientIp(req));
    answer(res, 200, { kind: 'hub.join_code.preview', ...result });
  } catch (err) {
    failure(res, err);
  }
});

// POST /api/hub/join-code/redeem — unauthenticated, tight rate limit.
// Body: { code }. Atomically consumes the code exactly once and returns
// payload_ciphertext + the preview metadata. A second redeem, an expired
// code and an unknown code are the identical 404 JOIN_CODE_INVALID.
router.post('/join-code/redeem', async (req, res) => {
  try {
    if (!(await joinUnauthGuard(req, res, 'redeem'))) return;
    const body = req.body && !Buffer.isBuffer(req.body) ? req.body : {};
    const result = await joinCode.redeemJoinCode(body.code, clientIp(req));
    answer(res, 200, { kind: 'hub.join_code.redeemed', ...result });
  } catch (err) {
    failure(res, err);
  }
});

module.exports = router;
