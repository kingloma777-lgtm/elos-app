'use strict';
// Device identity on the server side.
//
// The client sends three things: `device_fingerprint` (a hash of the hardware
// signals), `install_id` (a random 128-bit number created at first run), and
// `hardware` (the individual signal hashes, so the server can count how many
// still match instead of comparing everything to everything).
//
// The rule this file encodes:
//
//   A fingerprint never refuses a sale and never locks anything. It decides
//   one thing only: whether this answer may bind the licence to this machine,
//   or whether a human has to look.
//
// Two identities are checked because one is not enough:
//
//   · install id alone — copying the app data folder to another PC moves the
//     licence, because the copied folder carries the install id.
//   · hardware alone    — a RAM upgrade looks like a new machine.
//
// So: the install id says "same installation", the hardware says "same
// machine", and both must agree. When the install id is gone (app data wiped,
// or a restore onto the same PC) but the hardware still matches, the server
// rebinds and writes an audit row — that is a move, not a copy.

const crypto = require('node:crypto');

// How many signal hashes must match for "same machine". With three signals
// (hostname, cpu, memory) two is "closely enough": a renamed PC, or one with
// more RAM, still matches. One is not: hostname alone is a guess, and a copy of
// the data folder onto a similar laptop would clear it.
const MIN_EVIDENCE = 2;
const MAX_PARTS = 6;
const PART_RE = /^[0-9a-f]{16,64}$/;

/** Normalise what the client sent into a list of signal hashes. */
function parts(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const item of list) {
    const part = String(item || '').trim().toLowerCase();
    if (PART_RE.test(part) && !out.includes(part)) out.push(part);
    if (out.length >= MAX_PARTS) break;
  }
  return out;
}

function overlap(stored, incoming) {
  const set = new Set(stored);
  return incoming.reduce((n, part) => n + (set.has(part) ? 1 : 0), 0);
}

/**
 * What should happen to this licence on this request.
 *
 * @returns {{action:'same'|'bind'|'rebind'|'conflict', reason:string,
 *            matched:number, needed:number}}
 */
function evaluate({
  storedInstallId,
  storedParts,
  installId,
  hardware,
  fingerprint,
  storedFingerprint,
}) {
  const incoming = parts(hardware);
  const stored = parts(storedParts);

  // A client from before install ids existed sends only a fingerprint. Compare
  // it exactly, as the API always has. No scoring: there is no evidence to
  // score, and inventing some would let any two machines match.
  if (incoming.length === 0) {
    if (!storedFingerprint && !storedInstallId && stored.length === 0) {
      // Never bound. A legacy client still has to be able to bind, or it could
      // never activate at all.
      return { action: 'bind', reason: 'legacy-first-bind', matched: 0, needed: MIN_EVIDENCE };
    }
    // Missing evidence is not matching evidence: a heartbeat/activate that
    // omits the fingerprint must not inherit the bound identity.
    if (!fingerprint || !storedFingerprint || storedFingerprint !== String(fingerprint).trim()) {
      return { action: 'conflict', reason: 'fingerprint', matched: 0, needed: MIN_EVIDENCE };
    }
    return { action: 'same', reason: 'legacy', matched: 0, needed: MIN_EVIDENCE };
  }

  const matched = overlap(stored, incoming);
  const enough = matched >= MIN_EVIDENCE;

  // Truly never bound: no fingerprint, no install id, no stored parts.
  if (!storedInstallId && !storedFingerprint && stored.length === 0) {
    return { action: 'bind', reason: 'first-bind', matched, needed: MIN_EVIDENCE };
  }
  // Bound before install ids were recorded (legacy bind / trial without an
  // install id). Arbitrary hardware must not overwrite that binding: require
  // the stored fingerprint to match, or enough stored parts to overlap.
  if (!storedInstallId) {
    const fpMatches = Boolean(fingerprint && storedFingerprint &&
      storedFingerprint === String(fingerprint).trim());
    if (fpMatches || enough) {
      return { action: 'rebind', reason: 'legacy-upgrade', matched, needed: MIN_EVIDENCE };
    }
    return { action: 'conflict', reason: 'hardware', matched, needed: MIN_EVIDENCE };
  }

  const sameInstall = Boolean(installId) && String(installId) === String(storedInstallId);

  if (sameInstall) {
    // Same installation, but the hardware does not corroborate it: the data
    // folder was copied onto another machine. The licence stays where it was.
    if (stored.length > 0 && !enough) {
      return { action: 'conflict', reason: 'hardware', matched, needed: MIN_EVIDENCE };
    }
    return { action: 'same', reason: 'install-id', matched, needed: MIN_EVIDENCE };
  }

  // The install id is gone or different. If the machine still looks like the
  // same machine, this is a move — rebind, and leave a trail.
  if (enough) {
    return { action: 'rebind', reason: 'hardware', matched, needed: MIN_EVIDENCE };
  }
  return { action: 'conflict', reason: 'hardware', matched, needed: MIN_EVIDENCE };
}

/** Only hashes leave the client, and only hashes are stored here. */
function serialise(list) {
  const clean = parts(list);
  return clean.length ? clean.join(',') : null;
}

function newInstallId() {
  return crypto.randomBytes(16).toString('hex');
}

module.exports = { MIN_EVIDENCE, parts, overlap, evaluate, serialise, newInstallId };
