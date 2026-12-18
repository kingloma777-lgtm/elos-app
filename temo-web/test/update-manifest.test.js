'use strict';
// Signed update manifest: only a release with sha512+size on the channel
// is signable; anything else is an honest 404, never an unsigned answer.
const h = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

before(async () => { await h.freshDb(); });
after(async () => { await h.close(); }); // else the pool keeps the runner alive

test('update manifest: 404 until a signable release, then a verifiable envelope', async () => {
  await h.withServer(async (base) => {
    const none = await fetch(base + '/api/update/manifest?channel=stable&current=1.0.0');
    assert.equal(none.status, 404);

    // Download-info-only release (no sha512/size): still not signable.
    await h.db.q(
      'INSERT INTO releases (version, released_at, min_supported, forced, url, sha256, created_at) VALUES (?,?,?,?,?,?,?)',
      ['1.1.0', new Date(), '1.0.0', 0, 'https://downloads.example.com/Temo-Setup-1.1.0.exe', 'a'.repeat(64), new Date()]
    );
    assert.equal((await fetch(base + '/api/update/manifest?channel=stable')).status, 404);

    const installer = Buffer.alloc(4096, 3);
    const sha512 = crypto.createHash('sha512').update(installer).digest('hex');
    await h.db.q(
      `INSERT INTO releases (version, released_at, min_supported, forced, url, sha256,
                             sha512, size, channel, file_name, notes, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ['1.2.0', new Date(), '1.0.0', 0, 'https://downloads.example.com/Temo-Setup-1.2.0.exe',
       'b'.repeat(64), sha512, installer.length, 'stable', 'Temo-Setup-1.2.0.exe', 'notes', new Date()]
    );

    const res = await fetch(base + '/api/update/manifest?channel=stable&current=1.0.0');
    assert.equal(res.status, 200);
    const envelope = await res.json();
    assert.equal(envelope.alg, 'Ed25519');
    assert.ok(envelope.kid && envelope.payload && envelope.sig);
    const payload = JSON.parse(Buffer.from(envelope.payload, 'base64url').toString('utf8'));
    assert.equal(payload.kind, 'update.manifest');
    assert.equal(payload.version, '1.2.0');
    assert.equal(payload.sha512, sha512);
    assert.equal(payload.size, installer.length);
    assert.equal(payload.channel, 'stable');

    // Another channel sees nothing signable.
    assert.equal((await fetch(base + '/api/update/manifest?channel=beta')).status, 404);
  });
});
