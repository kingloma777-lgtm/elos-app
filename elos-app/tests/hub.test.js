'use strict';
/** عميل الهب: نسخة مشفرة + مزامنة + نبض، ضد هب محلي وقاعدة جديدة معزولة. */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const { HubClient } = require('../src/main/hub-client');
const { createHub, loadOrCreateSecret } = require('../src/main/hub');

function mockHub() {
  const backups = new Map();
  const envelopes = [];
  let nextId = 1;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (!req.headers['x-licence-key'] || !req.headers['x-device-fingerprint']) return json(400, { code: 'MISSING_FIELDS' });
      if (req.method === 'POST' && req.url === '/api/hub/backup') {
        const sha = crypto.createHash('sha256').update(body).digest('hex');
        if (sha !== req.headers['x-content-sha256']) return json(400, { code: 'SHA256_MISMATCH' });
        if (!body.subarray(0, 7).equals(Buffer.from('TMOHUB1'))) return json(400, { code: 'INVALID_ENCRYPTION_HEADER' });
        const idem = req.headers['x-idempotency-key'];
        for (const b of backups.values()) if (b.idem === idem) return json(200, { backup: { id: b.id, sha256: b.sha }, duplicate: true });
        const id = nextId++;
        backups.set(id, { id, idem, sha, body });
        return json(201, { backup: { id, sha256: sha, size_bytes: body.length } });
      }
      if (req.method === 'GET' && req.url === '/api/hub/backups') {
        return json(200, { backups: [...backups.values()].map((b) => ({ id: b.id, sha256: b.sha })) });
      }
      const dl = req.url.match(/^\/api\/hub\/backup\/(\d+)\/download$/);
      if (req.method === 'GET' && dl) {
        const b = backups.get(Number(dl[1]));
        if (!b) return json(404, { code: 'BACKUP_NOT_FOUND' });
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-sha256': b.sha });
        return res.end(b.body);
      }
      if (req.method === 'POST' && req.url === '/api/hub/sync/push') {
        const parsed = JSON.parse(body.toString('utf8'));
        let accepted = 0;
        for (const e of parsed.envelopes) {
          if (!e.payload || !e.payload.enc) return json(400, { code: 'PLAINTEXT_REFUSED' });
          if (envelopes.some((x) => x.idempotency_key === e.idempotency_key)) { accepted++; continue; }
          envelopes.push({ id: nextId++, branch_id: 2, seq: e.seq, idempotency_key: e.idempotency_key, ciphertext_base64: e.payload.enc });
          accepted++;
        }
        return json(200, { accepted_count: accepted, last_seq: envelopes.length });
      }
      if (req.method === 'GET' && req.url.startsWith('/api/hub/sync/pull')) {
        const since = Number(new URL(req.url, 'http://x').searchParams.get('since') || 0);
        const page = envelopes.filter((e) => e.id > since);
        return json(200, { envelopes: page, next_cursor: page.length ? page[page.length - 1].id : since, has_more: false });
      }
      if (req.method === 'POST' && req.url === '/api/hub/heartbeat') return json(200, { kind: 'hub.heartbeat', health: {} });
      return json(404, { code: 'NOT_FOUND' });
    });
  });
  return { server, backups, envelopes };
}

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-hub-test-'));
  const { server, backups, envelopes } = mockHub();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const mk = (branch) => new HubClient({
    baseUrl, licenceKey: `KEY-${branch}`, deviceFingerprint: `fp-${branch}`,
    deviceSecret: 'device-secret-0123456789abcdef', syncSecret: 'shared-branch-secret-0123456789',
    statePath: path.join(dir, `state-${branch}.json`), maxRetries: 0,
  });
  return { dir, baseUrl, backups, envelopes, mk };
}

test('hub: نسخة SQLite جديدة تُرفع مشفرة وتُسترجع مطابقة', async (t) => {
  const { dir, mk, backups } = await setup(t);
  const dbPath = path.join(dir, 'fresh.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
  db.prepare('INSERT INTO t VALUES (1, ?)').run('بيعة');
  const snap = path.join(dir, 'snap.db');
  db.exec(`VACUUM INTO '${snap}'`);
  db.close();

  const client = mk(1);
  const up = await client.uploadBackup(snap, { label: 'daily' });
  assert.ok(up.id);
  const stored = [...backups.values()][0].body;
  assert.ok(!stored.includes(Buffer.from('بيعة')), 'النص الصريح لا يصل السيرفر');

  const restored = path.join(dir, 'restored.db');
  await client.downloadBackup(up.id, restored);
  const db2 = new DatabaseSync(restored, { readOnly: true });
  assert.strictEqual(db2.prepare('SELECT v FROM t WHERE id=1').get().v, 'بيعة');
  db2.close();
});

test('hub: سر خاطئ يفشل الاسترجاع ولا يلمس الوجهة', async (t) => {
  const { dir, mk, baseUrl } = await setup(t);
  const src = path.join(dir, 'a.txt');
  fs.writeFileSync(src, 'secret-data');
  const up = await mk(1).uploadBackup(src);
  const wrong = new HubClient({
    baseUrl, licenceKey: 'KEY-1', deviceFingerprint: 'fp-1',
    deviceSecret: 'wrong-secret-0123456789abcdef00', syncSecret: 'x'.repeat(32), maxRetries: 0,
  });
  const dest = path.join(dir, 'out.txt');
  await assert.rejects(() => wrong.downloadBackup(up.id, dest));
  assert.ok(!fs.existsSync(dest));
});

test('hub: مزامنة مشفرة بين فرعين بمفتاح مشترك وترخيص مختلف', async (t) => {
  const { mk, envelopes } = await setup(t);
  const a = mk(1);
  const b = mk(2);
  a.enqueueEnvelopes([{ type: 'sync.changes', payload: { changes: [{ tbl: 'clients', row_id: 5 }] } }]);
  const flush = await a.flushQueue();
  assert.strictEqual(flush.sent, 1);
  assert.strictEqual(flush.error, null);
  assert.ok(!JSON.stringify(envelopes).includes('clients'), 'المغلّف مشفر على السيرفر');
  const seen = [];
  const pull = await b.pullAndApply(async (env) => seen.push(env));
  assert.strictEqual(pull.applied, 1);
  assert.strictEqual(seen[0].type, 'sync.changes');
  assert.strictEqual(seen[0].payload.changes[0].row_id, 5);
  const again = await b.pullAndApply(async () => { throw new Error('must not redeliver'); });
  assert.strictEqual(again.applied, 0);
});

test('hub: بلا سر مزامنة يُرفض الإرسال بدل نص صريح', async (t) => {
  const { baseUrl } = await setup(t);
  const c = new HubClient({ baseUrl, licenceKey: 'K', deviceFingerprint: 'fp', deviceSecret: 'd'.repeat(32), maxRetries: 0 });
  assert.throws(() => c.enqueueEnvelopes([{ type: 'x', payload: {} }]), /syncSecret/);
});

test('hub: خدمة main تنبض وتُظهر الحالة، والسر يُولد مرة واحدة', async (t) => {
  const { dir, baseUrl } = await setup(t);
  const s1 = loadOrCreateSecret({ dataDir: dir });
  const s2 = loadOrCreateSecret({ dataDir: dir });
  assert.strictEqual(s1.secret, s2.secret);
  assert.strictEqual(s1.encryptedAtRest, false, 'بلا safeStorage العلم صريح');

  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE sync_outbox (seq INTEGER, sent_at TEXT)');
  const backend = () => ({
    app: { db },
    licence: {
      baseUrl,
      status: () => ({ licenceKey: 'KEY-1' }), // device-bound (exec-licence-updater)
      identity: () => ({ fingerprint: 'fp-1' }),
    },
  });
  const hub = createHub({ backend, dataDir: dir, appVersion: 'test' });
  await hub.heartbeat();
  const status = hub.getStatus();
  assert.strictEqual(status.lastHeartbeat.ok, true);
  assert.strictEqual(status.queued, 0);
  db.close();
});
