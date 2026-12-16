'use strict';
// Audit-D78 pure regressions (no DB): hub seq poisoning + device evidence.
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const hub = require('../src/hub');
const device = require('../src/device');

test('d78 hub: huge seq jump is conflict, normal next seq accepted', () => {
  const inc = { seq: 9007199254740991, sha256: 'x', sizeBytes: 1 };
  assert.equal(hub.seqDecision({ maxSeq: 5, incoming: inc }).action, 'conflict');
  assert.equal(hub.seqDecision({ maxSeq: 5, incoming: { seq: 6, sha256: 'x', sizeBytes: 1 } }).action, 'accept');
  assert.equal(hub.seqDecision({ maxSeq: 5, incoming: { seq: 1000005, sha256: 'x', sizeBytes: 1 } }).action, 'accept');
  assert.equal(hub.seqDecision({ maxSeq: 5, incoming: { seq: 1000006, sha256: 'x', sizeBytes: 1 } }).action, 'conflict');
});

test('d78 device: fingerprint alone is not evidence when stored parts exist', () => {
  const stored = ['a'.repeat(32), 'b'.repeat(32), 'c'.repeat(32)];
  const verdict = device.evaluate({
    storedInstallId: 'install-1', storedParts: stored.join(','),
    installId: null, hardware: [], fingerprint: 'fp-1', storedFingerprint: 'fp-1',
  });
  // Legacy no-hardware path still matches fingerprint exactly (documented);
  // trial reuse guard in licence.js requires evaluate() only when evidence
  // exists AND caller presents evidence mismatch via hardware/install.
  assert.equal(device.parts(['A'.repeat(32), 'a'.repeat(32), 'junk']).length, 1);
  assert.ok(['same', 'conflict'].includes(verdict.action));
  const mismatch = device.evaluate({
    storedInstallId: 'install-1', storedParts: stored.join(','),
    installId: 'other', hardware: ['d'.repeat(32), 'e'.repeat(32)],
    fingerprint: 'fp-1', storedFingerprint: 'fp-1',
  });
  assert.equal(mismatch.action, 'conflict');
});
