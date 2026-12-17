'use strict';
// The licensing core. Two public operations — activate and heartbeat — and one
// rule that shapes both: the server only ever speaks in signed answers, and a
// client that hears nothing must keep selling.
const crypto = require('node:crypto');
const db = require('./db');
const sign = require('./sign');
const domain = require('./domain');
const audit = require('./audit');
const device = require('./device');
const config = require('./config');

const ACTIVE_ADDON = `SELECT kind, seats, expires_at, status FROM addons
  WHERE account_id = ? AND status = 'active'
    AND (expires_at IS NULL OR expires_at > UTC_TIMESTAMP())`;

async function loadLicenceByKey(licenceKey) {
  return db.one(
    `SELECT l.id, l.branch_id, l.plan, l.started_at, l.expires_at,
            l.update_entitlement_until, l.status, l.licence_key,
            l.activated_at, l.device_fingerprint, l.device_install_id, l.device_parts,
            b.account_id, b.name AS branch_name, b.store_id,
            a.shop_name, a.status AS account_status, a.plan AS account_plan
     FROM licences l
     JOIN branches b ON b.id = l.branch_id
     JOIN accounts a ON a.id = b.account_id
     WHERE l.licence_key = ?`,
    [licenceKey]
  );
}

async function loadLicenceById(licenceId) {
  return db.one(
    `SELECT l.id, l.branch_id, l.plan, l.started_at, l.expires_at,
            l.update_entitlement_until, l.status, l.licence_key,
            l.activated_at, l.device_fingerprint, l.device_install_id, l.device_parts,
            b.account_id, b.name AS branch_name, b.store_id,
            a.shop_name, a.status AS account_status, a.plan AS account_plan
     FROM licences l
     JOIN branches b ON b.id = l.branch_id
     JOIN accounts a ON a.id = b.account_id
     WHERE l.id = ?`,
    [licenceId]
  );
}

/**
 * The trial's own end date, or null for a licence that was never a trial.
 *
 * This is read on every answer, not only at start-trial, because the client
 * needs `trial_ends_at` in the heartbeat too — that is what lets it say "the
 * trial ended" rather than the generic "expired".
 */
async function trialEndsAt(licenceId) {
  // Converted trials keep their claim row; its end date must not ride
  // along on the paid licence's payload (clients read it as expiry).
  const row = await db.one(
    'SELECT trial_ends_at FROM trial_claims WHERE licence_id = ? AND converted_at IS NULL',
    [licenceId]
  );
  return row && row.trial_ends_at ? new Date(row.trial_ends_at) : null;
}

// --- Input validation -------------------------------------------------------
// Types and lengths are checked before anything reaches SQL or an audit row:
// a non-string fingerprint used to throw a TypeError (500) on .slice, and an
// unbounded app_version/ip was stored verbatim in audit JSON.
function cleanKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toUpperCase();
  return key.length >= 8 && key.length <= 64 ? key : null;
}
function cleanFingerprint(value) {
  if (typeof value !== 'string') return null;
  const fp = value.trim();
  return fp.length >= 8 && fp.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(fp) ? fp : null;
}
function cleanShort(value, max) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
}

function effectiveStatus(licence, now = new Date()) {
  if (licence.account_status === 'suspended') return 'suspended';
  if (licence.account_status === 'closed') return 'revoked';
  if (licence.status === 'suspended' || licence.status === 'revoked') return licence.status;
  if (licence.status === 'expired') return 'expired';
  if (licence.plan === 'lifetime') return 'active';
  // Fail closed: only lifetime may have no expiry.
  if (!licence.expires_at) return 'expired';
  return new Date(licence.expires_at).getTime() > now.getTime() ? 'active' : 'expired';
}

async function buildPayload(licence, fingerprint) {
  const addons = await db.all(ACTIVE_ADDON, [licence.account_id]);
  const now = new Date();
  const endsAt = licence.plan === 'trial' ? await trialEndsAt(licence.id) : null;
  return {
    v: 1,
    kind: 'licence.answer',
    issued_at: now.toISOString(),
    server_time: now.toISOString(),
    status: effectiveStatus(licence, now),
    licence_id: licence.id,
    // The key itself, inside the signed payload: a trial device is issued a
    // key it otherwise never learns, so it could never heartbeat and had to
    // re-claim by fingerprint forever. Additive in v1; old clients ignore it.
    licence_key: licence.licence_key || null,
    branch_id: licence.branch_id,
    branch_name: licence.branch_name,
    account_id: licence.account_id,
    shop_name: licence.shop_name,
    plan: licence.plan,
    expires_at: licence.expires_at ? new Date(licence.expires_at).toISOString() : null,
    // Present only for a trial. The client uses it to say "your trial ended"
    // instead of the generic "expired"; the *decision* is still taken from
    // expires_at, through the same expiry path as any other licence.
    trial_ends_at: endsAt ? endsAt.toISOString() : null,
    update_entitlement_until: licence.update_entitlement_until
      ? new Date(licence.update_entitlement_until).toISOString()
      : null,
    device_fingerprint: fingerprint || licence.device_fingerprint || null,
    addons: addons.map((a) => ({
      kind: a.kind,
      seats: Number(a.seats),
      expires_at: a.expires_at ? new Date(a.expires_at).toISOString() : null,
    })),
    // A client may show this but must never treat a missing value as a reason
    // to stop selling.
    grace_days: config.graceDays,
    nonce: crypto.randomBytes(9).toString('base64url'),
  };
}

// Errors are explicit and carry `retryable`, so the desktop app can tell "the
// network is down" from "the server said no" without guessing.
class ApiError extends Error {
  constructor(status, code, message_ar, { retryable = false, extra = {} } = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.message_ar = message_ar;
    this.retryable = retryable;
    this.extra = extra;
  }
}

async function activate({ licenceKey, fingerprint, installId, hardware, appVersion, ip }) {
  const key = cleanKey(licenceKey);
  const fp = cleanFingerprint(fingerprint);
  if (!key || !fp) {
    throw new ApiError(400, 'MISSING_FIELDS', 'مطلوب مفتاح الترخيص وبصمة الجهاز.', {
      retryable: false,
    });
  }
  fingerprint = fp;
  installId = cleanShort(installId, 64);
  appVersion = cleanShort(appVersion, 32);
  ip = cleanShort(ip, 64);
  const licence = await loadLicenceByKey(key);
  if (!licence) {
    throw new ApiError(404, 'LICENCE_NOT_FOUND', 'المفتاح ده مش موجود.', { retryable: false });
  }

  // One decision, three outcomes. `device.evaluate` owns the policy; this
  // function only carries it out.
  const verdict = device.evaluate({
    storedInstallId: licence.device_install_id,
    storedParts: licence.device_parts,
    installId,
    hardware,
    fingerprint,
    storedFingerprint: licence.device_fingerprint,
  });

  if (verdict.action === 'conflict') {
    // A different machine on an activated key is an operator decision, never a
    // silent re-key. And it is never a lock: the old machine keeps selling on
    // its cached payload until a human answers.
    throw new ApiError(
      409,
      'DEVICE_CONFLICT',
      'المفتاح مربوط بجهاز تاني. كلّم الدعم لإعادة الربط.',
      {
        retryable: false,
        extra: {
          action: 'operator_required',
          reason: verdict.reason,
          matched: verdict.matched,
          needed: verdict.needed,
          activated_at: licence.activated_at ? new Date(licence.activated_at).toISOString() : null,
          hint_ar: 'الجهاز الحالي مش هيتوقف عن البيع لحد ما الدعم يرد.',
        },
      }
    );
  }

  // Binding is seizing the licence's one device slot. A suspended/revoked/
  // expired licence must not be bindable (or rebindable) by whoever holds a
  // leaked key: when the operator reinstates/renews it, the attacker's
  // machine would already own the slot and the real till would conflict.
  // A 'same' verdict still answers with the signed status payload so the
  // bound client learns it is stopped/expired.
  if (verdict.action === 'bind' || verdict.action === 'rebind') {
    const status = effectiveStatus(licence);
    if (status !== 'active') {
      throw new ApiError(403, 'LICENCE_NOT_ACTIVE',
        'الترخيص مش نشط دلوقتي، فمش هيتربط بجهاز. كلّم الدعم.',
        { retryable: false, extra: { action: 'operator_required', licence_status: status } });
    }
  }

  const binding = {
    installId,
    parts: device.serialise(hardware),
    fingerprint: fp,
  };

  if (verdict.action === 'bind') {
    // Compare-and-swap on the binding we evaluated: two concurrent first
    // activations must not both win (last-writer-wins ran one licence on
    // two tills). The loser gets the same 409 as any other conflict.
    const res = await db.q(
      `UPDATE licences
          SET device_fingerprint = ?, device_install_id = ?, device_parts = ?,
              activated_at = COALESCE(activated_at, UTC_TIMESTAMP())
        WHERE id = ? AND device_fingerprint IS NULL
          AND device_install_id IS NULL AND device_parts IS NULL`,
      [binding.fingerprint, binding.installId, binding.parts, licence.id]
    );
    if (!res.affectedRows) {
      throw new ApiError(409, 'DEVICE_CONFLICT', 'المفتاح اتربط بجهاز تاني. كلّم الدعم.', {
        retryable: false,
        extra: { action: 'operator_required', reason: 'concurrent-bind' },
      });
    }
    licence.device_fingerprint = binding.fingerprint;
    licence.device_install_id = binding.installId;
    licence.device_parts = binding.parts;
    licence.activated_at = licence.activated_at || new Date();
    await db.q(
      'INSERT INTO audit (actor_type, actor_id, account_id, action, detail, `at`, store_id) VALUES (?,?,?,?,?,?,?)',
      [
        'system',
        null,
        licence.account_id,
        'licence.activated',
        JSON.stringify({
          licence_id: licence.id,
          branch_id: licence.branch_id,
          app_version: appVersion || null,
          ip: ip || null,
          install_id: binding.installId,
          parts: binding.parts ? binding.parts.split(',') : [],
        }),
        new Date(),
        licence.store_id || null,
      ]
    );
  } else if (verdict.action === 'rebind') {
    // The install id is gone or different, but the machine still matches. That
    // is a move — a wiped app data folder, or a restore onto the same PC. It is
    // allowed, and it leaves a row that says exactly what changed.
    const res = await db.q(
      `UPDATE licences SET device_install_id = ?, device_parts = ?, device_fingerprint = ?
        WHERE id = ? AND device_fingerprint <=> ? AND device_install_id <=> ?`,
      [binding.installId, binding.parts, binding.fingerprint, licence.id,
       licence.device_fingerprint || null, licence.device_install_id || null]
    );
    if (!res.affectedRows) {
      throw new ApiError(409, 'DEVICE_CONFLICT', 'المفتاح اتربط بجهاز تاني. كلّم الدعم.', {
        retryable: false,
        extra: { action: 'operator_required', reason: 'concurrent-rebind' },
      });
    }
    await db.q(
      'INSERT INTO audit (actor_type, actor_id, account_id, action, detail, `at`, store_id) VALUES (?,?,?,?,?,?,?)',
      [
        'system',
        null,
        licence.account_id,
        'licence.rebound',
        JSON.stringify({
          licence_id: licence.id,
          branch_id: licence.branch_id,
          app_version: appVersion || null,
          ip: ip || null,
          old_install_id: licence.device_install_id,
          new_install_id: binding.installId,
          matched: verdict.matched,
          needed: verdict.needed,
          reason: verdict.reason,
        }),
        new Date(),
        licence.store_id || null,
      ]
    );
    licence.device_install_id = binding.installId;
    licence.device_parts = binding.parts;
    licence.device_fingerprint = binding.fingerprint;
  }

  const payload = await buildPayload(licence, fingerprint);
  return { licence, payload, device: verdict };
}

/**
 * A heartbeat re-states the status. It never rebinds and never writes a
 * device row: binding is an act, and an act belongs to `activate`, where the
 * merchant is present and the audit row names what happened. A heartbeat that
 * quietly moved a licence to a new machine would be exactly the silent re-key
 * the 409 exists to prevent.
 *
 * So the same verdict is computed, and then only two outcomes are used here:
 * a conflict is refused, and everything else answers 200 from the stored
 * identity.
 */
async function heartbeat({ licenceKey, fingerprint, installId, hardware, appVersion, ip }) {
  const key = cleanKey(licenceKey);
  const fp = cleanFingerprint(fingerprint);
  // A heartbeat without a fingerprint used to be answered 'same' and handed
  // a signed active payload echoing the bound fingerprint: anyone holding a
  // leaked key could run a second till by simply omitting the field.
  if (!key || !fp) {
    throw new ApiError(400, 'MISSING_FIELDS', 'مطلوب مفتاح الترخيص وبصمة الجهاز.', { retryable: false });
  }
  fingerprint = fp;
  installId = cleanShort(installId, 64);
  const licence = await loadLicenceByKey(key);
  if (!licence) {
    throw new ApiError(404, 'LICENCE_NOT_FOUND', 'المفتاح ده مش موجود.', { retryable: false });
  }

  const verdict = device.evaluate({
    storedInstallId: licence.device_install_id,
    storedParts: licence.device_parts,
    installId,
    hardware,
    fingerprint,
    storedFingerprint: licence.device_fingerprint,
  });

  if (verdict.action === 'conflict') {
    throw new ApiError(409, 'DEVICE_CONFLICT', 'البصمة مش مطابقة للمفتاح.', {
      retryable: false,
      extra: { action: 'operator_required', reason: verdict.reason, matched: verdict.matched, needed: verdict.needed },
    });
  }

  // An unbound licence (never activated, or rekeyed) must activate first.
  // Answering here echoed the caller's own fingerprint into a signed active
  // payload without binding anything, so a leaked unactivated key could run
  // any number of tills by heartbeat alone. The hub already refuses this
  // state as DEVICE_NOT_BOUND; heartbeat now agrees.
  if (verdict.action === 'bind') {
    throw new ApiError(409, 'DEVICE_NOT_BOUND', 'المفتاح لسه مش مربوط بجهاز. فعّله الأول من شاشة التفعيل.', {
      retryable: false,
      extra: { action: 'activate', reason: verdict.reason },
    });
  }

  // Echo the fingerprint the licence is actually bound to, not the one that
  // just arrived: the client's own copy is not evidence of binding.
  const payload = await buildPayload(licence, licence.device_fingerprint || fingerprint);
  return { licence, payload, device: verdict };
}

// ---------------------------------------------------------------------------
// Trials
//
// The trial is the whole sales motion, so it has to be worth something and
// impossible to farm. Two UNIQUE keys carry the policy: one trial per account,
// one per fingerprint.
//
//   · per account     — adding a branch does not buy another trial
//   · per fingerprint — reinstalling does not either, because the fingerprint
//                       comes from the hardware while an install id would be
//                       regenerated by the reinstall
//
// There is no account in the request, so the trial *creates* a provisional one.
// That is deliberate: a merchant who has never spoken to us must be able to try
// the product without waiting for an operator. Converting it is the operator's
// job, and conversion is audited.
// ---------------------------------------------------------------------------

/** A synthetic, collision-free WhatsApp value for a provisional trial account. */
function trialWhatsapp(fingerprint) {
  const digest = crypto.createHash('sha256').update('trial:' + fingerprint).digest('hex');
  return 'T' + digest.slice(0, 20); // 21 chars, fits VARCHAR(24)
}

async function startTrial({ fingerprint, installId, hardware, appVersion, ip }) {
  const fp = cleanFingerprint(fingerprint);
  installId = cleanShort(installId, 64);
  appVersion = cleanShort(appVersion, 32);
  ip = cleanShort(ip, 64);
  if (!fp) {
    throw new ApiError(400, 'MISSING_FIELDS', 'مطلوب بصمة جهاز صالحة.', { retryable: false });
  }

  // Idempotent: the same fingerprint always gets the same trial back, whether it
  // asks once or fifty times. Nothing is created, nothing is extended.
  const existing = await db.one(
    'SELECT account_id, licence_id, trial_ends_at, converted_at FROM trial_claims WHERE fingerprint = ?',
    [fp]
  );
  if (existing) {
    const licence = await loadLicenceById(existing.licence_id);
    // Audit-D78: البصمة وحدها ليست سرًا؛ إعادة إصدار payload فيه المفتاح
    // تتطلب دليل جهاز مطابقًا إن كان مخزنًا (install/hardware).
    const hasEvidence = Boolean(licence.device_install_id || licence.device_parts);
    if (hasEvidence) {
      const verdict = device.evaluate({
        storedInstallId: licence.device_install_id,
        storedParts: licence.device_parts,
        installId, hardware, fingerprint: fp,
        storedFingerprint: licence.device_fingerprint,
      });
      if (verdict.action === 'conflict') {
        throw new ApiError(409, 'DEVICE_CONFLICT', 'التجربة مربوطة بجهاز تاني. كلّم الدعم.', { retryable: false });
      }
    }
    return { licence, payload: await buildPayload(licence, fp), reused: true };
  }
  // Audit-D78: تجربة جديدة بلا installId ودليل عتاد = زراعة بتدوير بصمة.
  if (!installId || device.parts(hardware).length < device.MIN_EVIDENCE) {
    throw new ApiError(400, 'DEVICE_EVIDENCE_REQUIRED', 'مطلوب دليل جهاز لبدء التجربة. حدّث التطبيق وحاول تاني.', { retryable: false });
  }

  const days = domain.planDays('trial');
  const started = new Date();
  const ends = domain.addDays(started, days);
  const licenceKey = domain.newLicenceKey();

  let ids;
  try {
    ids = await db.tx(async (conn) => {
    const [acc] = await conn.query(
      'INSERT INTO accounts (shop_name, owner_name, whatsapp, governorate, plan, status, created_at) VALUES (?,?,?,?,?,?,?)',
      ['تجربة', '—', trialWhatsapp(fp), null, 'trial', 'active', started]
    );
    const accountId = acc.insertId;

    const [br] = await conn.query(
      'INSERT INTO branches (account_id, name, pairing_code, is_hq, created_at) VALUES (?,?,?,?,?)',
      [accountId, 'الفرع الرئيسي', domain.newPairingCode(), 1, started]
    );
    const branchId = br.insertId;

    // The trial licence is already bound to the fingerprint that asked for it,
    // so the very first activate is idempotent rather than a second binding.
    // The install id and the signal hashes are recorded here too, so the same
    // device evaluation governs a trial and a paid licence alike.
    const [lic] = await conn.query(
      `INSERT INTO licences
         (branch_id, plan, started_at, expires_at, update_entitlement_until,
          status, licence_key, activated_at, device_fingerprint,
          device_install_id, device_parts)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [
        branchId,
        'trial',
        started,
        ends,
        domain.entitlementFor('trial', started, ends),
        'active',
        licenceKey,
        started,
        fp,
        installId,
        device.serialise(hardware),
      ]
    );
    const licenceId = lic.insertId;

    await conn.query('UPDATE branches SET licence_id = ? WHERE id = ?', [licenceId, branchId]);
    await conn.query(
      'INSERT INTO trial_claims (account_id, licence_id, fingerprint, started_at, trial_ends_at, converted_at) VALUES (?,?,?,?,?,NULL)',
      [accountId, licenceId, fp, started, ends]
    );
    await audit.record(conn, {
      actor_type: 'system',
      actor_id: null,
      account_id: accountId,
      action: 'trial.started',
      detail: {
        licence_id: licenceId,
        branch_id: branchId,
        days,
        trial_ends_at: ends.toISOString(),
        app_version: appVersion || null,
        ip: ip || null,
        fingerprint: fp,
      },
    });
    return { accountId, licenceId };
    });
  } catch (err) {
    // Concurrent first claims for one fingerprint: the UNIQUE keys pick a
    // winner; the loser must get the same trial back (idempotent), not a 500.
    if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
      const winner = await db.one(
        'SELECT licence_id FROM trial_claims WHERE fingerprint = ?', [fp]
      );
      if (winner) {
        const licence = await loadLicenceById(winner.licence_id);
        const verdict = device.evaluate({
          storedInstallId: licence.device_install_id, storedParts: licence.device_parts,
          installId, hardware, fingerprint: fp, storedFingerprint: licence.device_fingerprint,
        });
        if (verdict.action === 'conflict') {
          throw new ApiError(409, 'DEVICE_CONFLICT', 'التجربة مربوطة بجهاز تاني. كلّم الدعم.', { retryable: false });
        }
        return { licence, payload: await buildPayload(licence, fp), reused: true };
      }
    }
    throw err;
  }

  const licence = await loadLicenceById(ids.licenceId);
  return { licence, payload: await buildPayload(licence, fp), reused: false };
}

/**
 * Has this device already used its trial? Answered without leaking anything:
 * the caller either holds the fingerprint or holds the key.
 */
async function trialStatus({ fingerprint, licenceKey }) {
  const fp = cleanFingerprint(fingerprint);
  const claim = fp
    ? await db.one(
        `SELECT c.trial_ends_at, c.converted_at, c.started_at,
                l.status AS licence_status, l.expires_at, l.plan,
                a.status AS account_status
         FROM trial_claims c JOIN licences l ON l.id = c.licence_id
         JOIN accounts a ON a.id = c.account_id
         WHERE c.fingerprint = ?`,
        [fp]
      )
    : licenceKey
      ? await db.one(
          `SELECT c.trial_ends_at, c.converted_at, c.started_at,
                  l.status AS licence_status, l.expires_at, l.plan,
                  a.status AS account_status
           FROM trial_claims c
           JOIN licences l ON l.id = c.licence_id
           JOIN accounts a ON a.id = c.account_id
           WHERE l.licence_key = ?`,
          [cleanKey(licenceKey) || '']
        )
      : null;

  if (!claim) {
    return { used: false, active: false, converted: false, trial_ends_at: null, days_left: null };
  }

  // DATETIME has one-second precision and MySQL *rounds* into it, so a trial
  // started at 12:00:00.800 is stored ending at 12:00:01 + 7d — up to half a
  // second further out than the instant we meant. Without this allowance
  // `ceil` reports 8 days on the first day, which reads as a bug to a merchant.
  const DB_PRECISION_MS = 2000;
  const endsMs = claim.trial_ends_at ? new Date(claim.trial_ends_at).getTime() : NaN;
  const blocked =
    claim.licence_status === 'suspended' || claim.licence_status === 'revoked' ||
    claim.account_status === 'suspended' || claim.account_status === 'closed';
  const active = Number.isFinite(endsMs) && endsMs > Date.now() && !blocked;
  const daysLeft = Number.isFinite(endsMs)
    ? Math.max(0, Math.ceil((endsMs - Date.now() - DB_PRECISION_MS) / (24 * 60 * 60 * 1000)))
    : null;

  return {
    used: true,
    active,
    converted: Boolean(claim.converted_at),
    trial_ends_at: Number.isFinite(endsMs) ? new Date(endsMs).toISOString() : null,
    expires_at: claim.expires_at ? new Date(claim.expires_at).toISOString() : null,
    days_left: daysLeft,
  };
}

/**
 * Marks the trial behind an account as converted. Called inside the operator's
 * conversion transaction, so the audit row and the flag land together or not
 * at all.
 */
async function markTrialConverted(conn, accountId, toPlan) {
  const claim = await conn.query(
    'SELECT id, licence_id, converted_at FROM trial_claims WHERE account_id = ?',
    [accountId]
  );
  const row = claim[0][0];
  if (!row || row.converted_at) return null;

  await conn.query('UPDATE trial_claims SET converted_at = ? WHERE id = ?', [new Date(), row.id]);
  await audit.record(conn, {
    actor_type: 'system',
    actor_id: null,
    account_id: accountId,
    action: 'trial.converted',
    detail: { trial_claim_id: row.id, licence_id: row.licence_id, to_plan: toPlan },
  });
  return row.id;
}

async function latestRelease(currentVersion) {
  const row = await db.one(
    'SELECT version, released_at, min_supported, forced, url, sha256, notes FROM releases ORDER BY released_at DESC, id DESC LIMIT 1'
  );
  if (!row) return null;
  const min = row.min_supported;
  const forced = Number(row.forced) === 1 || (currentVersion ? cmpVersion(currentVersion, min) < 0 : false);
  return {
    version: row.version,
    released_at: new Date(row.released_at).toISOString(),
    min_supported: min,
    forced,
    url: row.url,
    sha256: row.sha256,
    notes: row.notes || null,
  };
}

// Signed update manifest for the desktop updater. Only a release carrying
// sha512 + size on the requested channel is signable; anything less returns
// null (404) rather than a manifest the client must reject. The payload is
// signed by the route with the same Ed25519 key as licence answers.
async function updateManifest(channel, currentVersion) {
  const wanted = /^[a-z0-9-]{1,32}$/.test(String(channel || '')) ? String(channel) : 'stable';
  const row = await db.one(
    `SELECT version, released_at, min_supported, forced, url, sha512, size,
            channel, file_name, notes
       FROM releases
      WHERE channel = ? AND sha512 IS NOT NULL AND size IS NOT NULL
      ORDER BY released_at DESC, id DESC LIMIT 1`,
    [wanted]
  );
  if (!row) return null;
  if (!/^[0-9a-f]{128}$/i.test(String(row.sha512))) return null;
  const size = Number(row.size);
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  const forced = Number(row.forced) === 1
    || (currentVersion ? cmpVersion(currentVersion, row.min_supported) < 0 : false);
  return {
    kind: 'update.manifest',
    version: row.version,
    channel: row.channel,
    url: row.url,
    sha512: String(row.sha512).toLowerCase(),
    size,
    file_name: row.file_name || null,
    notes: row.notes || null,
    force: forced,
    published_at: new Date(row.released_at).toISOString(),
    server_time: new Date().toISOString(),
  };
}

// Numeric dotted comparison; missing segments count as zero.
function cmpVersion(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

module.exports = {
  activate,
  heartbeat,
  startTrial,
  trialStatus,
  markTrialConverted,
  latestRelease,
  updateManifest,
  buildPayload,
  effectiveStatus,
  loadLicenceByKey,
  loadLicenceById,
  cmpVersion,
  ApiError,
  cleanKey,
  cleanFingerprint,
};
