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
  const row = await db.one('SELECT trial_ends_at FROM trial_claims WHERE licence_id = ?', [licenceId]);
  return row && row.trial_ends_at ? new Date(row.trial_ends_at) : null;
}

function effectiveStatus(licence, now = new Date()) {
  if (licence.account_status === 'suspended') return 'suspended';
  if (licence.account_status === 'closed') return 'revoked';
  if (licence.status === 'suspended' || licence.status === 'revoked') return licence.status;
  if (licence.status === 'expired') return 'expired';
  if (licence.plan === 'lifetime') return 'active';
  if (!licence.expires_at) return 'active';
  return new Date(licence.expires_at).getTime() > now.getTime() ? 'active' : 'expired';
}

async function buildPayload(licence, fingerprint) {
  const addons = await db.all(ACTIVE_ADDON, [licence.account_id]);
  const now = new Date();
  const endsAt = await trialEndsAt(licence.id);
  return {
    v: 1,
    kind: 'licence.answer',
    issued_at: now.toISOString(),
    server_time: now.toISOString(),
    status: effectiveStatus(licence, now),
    licence_id: licence.id,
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
  if (!licenceKey || !fingerprint) {
    throw new ApiError(400, 'MISSING_FIELDS', 'مطلوب مفتاح الترخيص وبصمة الجهاز.', {
      retryable: false,
    });
  }
  const licence = await loadLicenceByKey(String(licenceKey).trim().toUpperCase());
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

  const binding = {
    installId: installId ? String(installId).trim().slice(0, 64) : null,
    parts: device.serialise(hardware),
    fingerprint: fingerprint.slice(0, 128),
  };

  if (verdict.action === 'bind') {
    await db.q(
      `UPDATE licences
          SET device_fingerprint = ?, device_install_id = ?, device_parts = ?,
              activated_at = COALESCE(activated_at, UTC_TIMESTAMP())
        WHERE id = ?`,
      [binding.fingerprint, binding.installId, binding.parts, licence.id]
    );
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
    await db.q(
      'UPDATE licences SET device_install_id = ?, device_parts = ?, device_fingerprint = ? WHERE id = ?',
      [binding.installId, binding.parts, binding.fingerprint, licence.id]
    );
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
  if (!licenceKey) {
    throw new ApiError(400, 'MISSING_FIELDS', 'مطلوب مفتاح الترخيص.', { retryable: false });
  }
  const licence = await loadLicenceByKey(String(licenceKey).trim().toUpperCase());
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
  const fp = String(fingerprint || '').trim().slice(0, 128);
  if (fp.length < 8) {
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
    return { licence, payload: await buildPayload(licence, fp), reused: true };
  }

  const days = domain.planDays('trial');
  const started = new Date();
  const ends = domain.addDays(started, days);
  const licenceKey = domain.newLicenceKey();

  const ids = await db.tx(async (conn) => {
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
        installId ? String(installId).trim().slice(0, 64) : null,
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

  const licence = await loadLicenceById(ids.licenceId);
  return { licence, payload: await buildPayload(licence, fp), reused: false };
}

/**
 * Has this device already used its trial? Answered without leaking anything:
 * the caller either holds the fingerprint or holds the key.
 */
async function trialStatus({ fingerprint, licenceKey }) {
  const fp = fingerprint ? String(fingerprint).trim().slice(0, 128) : null;
  const claim = fp
    ? await db.one(
        `SELECT c.trial_ends_at, c.converted_at, c.started_at,
                l.status AS licence_status, l.expires_at, l.plan
         FROM trial_claims c JOIN licences l ON l.id = c.licence_id
         WHERE c.fingerprint = ?`,
        [fp]
      )
    : licenceKey
      ? await db.one(
          `SELECT c.trial_ends_at, c.converted_at, c.started_at,
                  l.status AS licence_status, l.expires_at, l.plan
           FROM trial_claims c
           JOIN licences l ON l.id = c.licence_id
           WHERE l.licence_key = ?`,
          [String(licenceKey).trim().toUpperCase()]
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
  const blocked = claim.licence_status === 'suspended' || claim.licence_status === 'revoked';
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
  buildPayload,
  effectiveStatus,
  loadLicenceByKey,
  loadLicenceById,
  cmpVersion,
  ApiError,
};
