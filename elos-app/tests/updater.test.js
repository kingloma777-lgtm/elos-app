'use strict';

/**
 * المحدّث — بيان موقّع، تنزيل باستئناف، تثبيت، تأكيد/تراجع.
 * خادم محلي حقيقي ومفتاح Ed25519 صناعي في الذاكرة؛ لا مفتاح إنتاج
 * ولا شبكة خارجية.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const { createUpdater, compareVersions, verifyManifest } = require('../src/backend/updater');
const { createKeySet, kidOf } = require('../src/backend/trust');
const { tempDir, cleanup } = require('./helpers');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const KID = kidOf(publicKey);
const trust = createKeySet([
  { kid: KID, publicKey: publicKey.export({ type: 'spki', format: 'pem' }) },
]);
const INSTALLER = Buffer.alloc(200000, 7);
const SHA512 = crypto.createHash('sha512').update(INSTALLER).digest('hex');

function sign(payload, key = privateKey) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return {
    alg: 'Ed25519',
    kid: key === privateKey ? KID : kidOf(crypto.createPublicKey(key)),
    payload: body,
    sig: crypto.sign(null, Buffer.from(body, 'utf8'), key).toString('base64url'),
  };
}

function manifestFor(base, patch = {}) {
  return {
    kind: 'update.manifest', version: '1.1.0', channel: 'stable',
    url: base + '/installer.exe', sha512: SHA512, size: INSTALLER.length,
    file_name: 'Temo-Setup-1.1.0.exe', notes: 'إصلاحات', force: false,
    published_at: new Date().toISOString(), ...patch,
  };
}

/** خادم صناعي: manifest قابل للتبديل، وتنزيل يدعم Range وقطعًا مقصودًا. */
async function server() {
  const state = { manifest: null, cutAfter: null, ranges: [] };
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/api/update/manifest')) {
      if (!state.manifest) { res.writeHead(404); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(state.manifest));
    }
    if (req.url.startsWith('/installer.exe')) {
      const range = /^bytes=(\d+)-$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0;
      state.ranges.push(start);
      const body = INSTALLER.subarray(start);
      res.writeHead(range ? 206 : 200, { 'content-length': body.length });
      if (state.cutAfter !== null) {
        const cut = state.cutAfter;
        state.cutAfter = null;
        res.write(body.subarray(0, cut), () => req.socket.destroy());
        return;
      }
      return res.end(body);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, state, base: `http://127.0.0.1:${srv.address().port}` };
}

function updater(dir, base, patch = {}) {
  return createUpdater({
    dataDir: dir, currentVersion: '1.0.0', trust, baseUrl: base, ...patch,
  });
}

test('updater: مقارنة نسخ وتخفيض وقناة مرفوضان قبل أي تنزيل', () => {
  assert.strictEqual(compareVersions('1.1.0', '1.0.0'), 1);
  assert.strictEqual(compareVersions('1.0.0', '1.0.0'), 0);
  assert.strictEqual(compareVersions('0.9.9', '1.0.0'), -1);
  assert.strictEqual(compareVersions('1.1.0-beta', '1.1.0'), -1);
  const base = 'http://127.0.0.1:9';
  assert.strictEqual(verifyManifest(manifestFor(base, { version: '0.9.0' }),
    { currentVersion: '1.0.0', channel: 'stable' }).reason, 'downgrade-refused');
  assert.strictEqual(verifyManifest(manifestFor(base, { channel: 'beta' }),
    { currentVersion: '1.0.0', channel: 'stable' }).reason, 'channel-mismatch');
  assert.strictEqual(verifyManifest(manifestFor(base, { url: 'http://example.com/x.exe' }),
    { currentVersion: '1.0.0', channel: 'stable' }).reason, 'invalid-url');
});

test('updater: اكتشاف موقّع، توقيع غريب مرفوض، غياب بيان وأوفلاين صادقان', async () => {
  const dir = tempDir('elos-updater-');
  const { srv, state, base } = await server();
  try {
    const up = updater(dir, base);
    assert.strictEqual((await up.check()).outcome, 'no-manifest');

    const stranger = crypto.generateKeyPairSync('ed25519');
    state.manifest = sign(manifestFor(base), stranger.privateKey);
    const rejected = await up.check();
    assert.strictEqual(rejected.outcome, 'rejected');
    assert.strictEqual(rejected.updateAvailable, false);

    state.manifest = sign(manifestFor(base));
    const found = await up.check();
    assert.strictEqual(found.outcome, 'available');
    assert.strictEqual(found.latest, '1.1.0');
    assert.strictEqual(found.updateAvailable, true);
    assert.strictEqual(found.downloadUrl, null, 'لا تنزيل متصفح خارج التحقق');

    state.manifest = sign(manifestFor(base, { version: '1.0.0' }));
    assert.strictEqual((await up.check()).outcome, 'up-to-date');
  } finally { srv.close(); cleanup(dir); }

  const dir2 = tempDir('elos-updater-');
  try {
    const offline = await updater(dir2, 'http://127.0.0.1:1').check();
    assert.strictEqual(offline.outcome, 'offline');
    assert.strictEqual(offline.updateAvailable, false);
  } finally { cleanup(dir2); }
});

test('updater: انقطاع يترك جزئيًا، الاستئناف يكمل، والبصمة تحسم', async () => {
  const dir = tempDir('elos-updater-');
  const { srv, state, base } = await server();
  try {
    state.manifest = sign(manifestFor(base));
    const up = updater(dir, base);
    await up.check();
    state.cutAfter = 50000;
    const cut = await up.download();
    assert.strictEqual(cut.ok, false);
    assert.strictEqual(cut.outcome, 'interrupted');
    const part = path.join(dir, 'updates', 'Temo-Setup-1.1.0.exe.part');
    assert.ok(fs.existsSync(part) && fs.statSync(part).size > 0, 'الجزئي باقٍ للاستئناف');
    assert.strictEqual(up.status().state, 'download-interrupted');

    const done = await up.download();
    assert.strictEqual(done.ok, true, JSON.stringify(done));
    assert.strictEqual(done.outcome, 'staged');
    assert.ok(state.ranges.some((r) => r > 0), 'الاستئناف طلب Range من حيث وقف');
    assert.ok(!fs.existsSync(part));
    assert.strictEqual(
      crypto.createHash('sha512').update(fs.readFileSync(done.path)).digest('hex'), SHA512);
  } finally { srv.close(); cleanup(dir); }
});

test('updater: بصمة فاسدة تُرفض وتُحذف، وعبث بالمُجهَّز يمنع التثبيت', async () => {
  const dir = tempDir('elos-updater-');
  const { srv, state, base } = await server();
  try {
    state.manifest = sign(manifestFor(base, {
      sha512: crypto.createHash('sha512').update('غيره').digest('hex'),
    }));
    const up = updater(dir, base);
    await up.check();
    const bad = await up.download();
    assert.strictEqual(bad.outcome, 'rejected');
    assert.strictEqual(bad.reason, 'sha512-mismatch');
    assert.ok(!fs.existsSync(path.join(dir, 'updates', 'Temo-Setup-1.1.0.exe')));

    state.manifest = sign(manifestFor(base));
    await up.check();
    const staged = await up.download();
    assert.strictEqual(staged.ok, true);
    fs.appendFileSync(staged.path, 'x');
    const refused = await up.install();
    assert.strictEqual(refused.ok, false);
    assert.strictEqual(refused.reason, 'staged-tampered');
    assert.ok(!fs.existsSync(staged.path), 'المُعبث به حُذف لا ثُبّت');
  } finally { srv.close(); cleanup(dir); }
});

test('updater: تثبيت يشغّل المتحقق منه، والإقلاع يؤكد أو يعلن التراجع', async () => {
  const dir = tempDir('elos-updater-');
  const { srv, state, base } = await server();
  try {
    state.manifest = sign(manifestFor(base));
    const spawned = [];
    const spawnImpl = (file, args) => { spawned.push({ file, args }); return { unref() {} }; };
    const up = updater(dir, base, { spawnImpl, platform: 'win32' });
    await up.check();
    await up.download();
    const installing = await up.install();
    assert.strictEqual(installing.ok, true);
    assert.strictEqual(spawned.length, 1);
    assert.deepStrictEqual(spawned[0].args, ['/S']);
    assert.strictEqual(up.status().pendingVersion, '1.1.0');

    // إقلاع بالنسخة القديمة: التثبيت لم يقع — تراجع معلن، لا نجاح مختلق.
    const rolled = updater(dir, base, { spawnImpl }).confirmOnBoot();
    assert.strictEqual(rolled.outcome, 'rollback');
    assert.strictEqual(rolled.state, 'install-failed-rollback');

    // إعادة التثبيت ثم إقلاع بالجديدة: تأكيد.
    await up.install();
    const confirmed = updater(dir, base, { currentVersion: '1.1.0', spawnImpl }).confirmOnBoot();
    assert.strictEqual(confirmed.outcome, 'confirmed');
    assert.strictEqual(confirmed.previousVersion, '1.0.0');
    assert.strictEqual(confirmed.updateAvailable, false);
  } finally { srv.close(); cleanup(dir); }
});

test('updater: tampered update-state cannot swap the installer', async () => {
  const dir = tempDir('elos-updater-');
  const { srv, state, base } = await server();
  try {
    state.manifest = sign(manifestFor(base));
    const spawned = [];
    const spawnImpl = (file, args) => { spawned.push({ file, args }); return { unref() {} }; };
    const up = updater(dir, base, { spawnImpl, platform: 'win32' });
    await up.check();

    // Attacker with write access to userData rewrites the plain manifest
    // copy to point at their own installer. Download must ignore it and
    // use the signed envelope, so the staged bytes are the signed ones.
    const statePath = path.join(dir, 'updates', 'update-state.json');
    const tampered = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    tampered.manifest = {
      ...tampered.manifest,
      url: base + '/evil.exe',
      sha512: crypto.createHash('sha512').update('evil').digest('hex'),
      size: 4,
      fileName: 'evil.exe',
    };
    fs.writeFileSync(statePath, JSON.stringify(tampered));
    const staged = await up.download();
    assert.strictEqual(staged.ok, true, JSON.stringify(staged));
    assert.strictEqual(path.basename(staged.path), 'Temo-Setup-1.1.0.exe');
    assert.strictEqual(
      crypto.createHash('sha512').update(fs.readFileSync(staged.path)).digest('hex'), SHA512);

    // Rewriting stagedPath to nominate another file is refused outright.
    const tampered2 = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    tampered2.stagedPath = path.join(dir, 'evil.exe');
    fs.writeFileSync(statePath, JSON.stringify(tampered2));
    const refused = await up.install();
    assert.strictEqual(refused.ok, false);
    assert.strictEqual(refused.reason, 'staged-path-untrusted');
    assert.strictEqual(spawned.length, 0);
  } finally { srv.close(); cleanup(dir); }
});
