'use strict';
/** دورة حياة مظاريف المزامنة على سطح المكتب: ack بعد التطبيق فقط،
 * فجوة تاريخ صريحة بدل فقدان صامت، وإسقاط المُستهلَك وحده من الطابور. */
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { HubClient, HubError } = require('../src/main/hub-client');

function mockHub(handlers) {
  const calls = { ack: [], push: [], pull: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const json = (code, obj) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const parsed = body.length ? JSON.parse(body.toString('utf8')) : {};
      if (req.method === 'POST' && req.url === '/api/hub/sync/ack') {
        calls.ack.push(parsed.cursor);
        return handlers.ack ? handlers.ack(parsed, json) : json(200, { acked_cursor: parsed.cursor });
      }
      if (req.method === 'POST' && req.url === '/api/hub/sync/push') {
        calls.push.push(parsed.envelopes.map((e) => e.seq));
        return handlers.push(parsed, json);
      }
      if (req.method === 'GET' && req.url.startsWith('/api/hub/sync/pull')) {
        calls.pull += 1;
        const since = Number(new URL(req.url, 'http://x').searchParams.get('since') || 0);
        return handlers.pull(since, json);
      }
      return json(404, { code: 'NOT_FOUND' });
    });
  });
  return { server, calls };
}

async function setup(t, handlers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temo-hub-ack-'));
  const { server, calls } = mockHub(handlers);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const client = new HubClient({
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    licenceKey: 'KEY-1', deviceFingerprint: 'fp-1',
    deviceSecret: 'device-secret-0123456789abcdef',
    syncSecret: 'shared-branch-secret-0123456789',
    statePath: path.join(dir, 'state.json'), maxRetries: 0,
  });
  return { dir, client, calls };
}

// A wrapped envelope as the hub would return it, made by a peer client.
async function peerEnvelope(t, payload) {
  const { client } = await setup(t, {
    push: (parsed, json) => json(200, { accepted_count: parsed.envelopes.length }),
    pull: (since, json) => json(200, { envelopes: [], next_cursor: since, has_more: false }),
  });
  const wrapped = client._wrapEnvelope({ type: 'sync.changes', payload });
  return { id: 41, branch_id: 2, seq: wrapped.seq, ciphertext_base64: wrapped.payload.enc };
}

test('hub-ack: ack يُرسَل بعد التطبيق وحفظ المؤشر فقط', async (t) => {
  const env = await peerEnvelope(t, { changes: [{ tbl: 'clients', row_id: 1 }] });
  const { client, calls } = await setup(t, {
    push: (p, json) => json(200, { accepted_count: p.envelopes.length }),
    pull: (since, json) => json(200, since < 41
      ? { envelopes: [env], next_cursor: 41, has_more: false, compacted_through: 0, history_gap: false }
      : { envelopes: [], next_cursor: since, has_more: false, compacted_through: 0, history_gap: false }),
  });
  const seen = [];
  const out = await client.pullAndApply(async (e) => seen.push(e));
  assert.strictEqual(out.applied, 1);
  assert.strictEqual(seen[0].payload.changes[0].row_id, 1);
  assert.deepStrictEqual(calls.ack, [41]);
  assert.strictEqual(client.ackedCursor, 41);
  // دورة تالية بلا جديد: لا إعادة تسليم ولا ack مكرر.
  const again = await client.pullAndApply(async () => { throw new Error('must not redeliver'); });
  assert.strictEqual(again.applied, 0);
  assert.deepStrictEqual(calls.ack, [41]);
});

test('hub-ack: فشل التطبيق لا يقدّم المؤشر ولا يُرسل ack، وإعادة التسليم idempotent', async (t) => {
  const env = await peerEnvelope(t, { changes: [{ tbl: 'clients', row_id: 9 }] });
  const { client, calls } = await setup(t, {
    push: (p, json) => json(200, { accepted_count: p.envelopes.length }),
    pull: (since, json) => json(200, since < 41
      ? { envelopes: [env], next_cursor: 41, has_more: false }
      : { envelopes: [], next_cursor: since, has_more: false }),
  });
  const appliedIds = new Set();
  let effects = 0;
  const apply = async (e) => {
    if (!appliedIds.has(e.id)) { appliedIds.add(e.id); effects += 1; }
    if (effects === 1 && appliedIds.size === 1 && !apply.crashed) {
      apply.crashed = true;
      throw new Error('crash after apply, before cursor persist');
    }
  };
  await assert.rejects(() => client.pullAndApply(apply), /crash after apply/);
  assert.strictEqual(client.cursor, 0, 'المؤشر لم يتقدم');
  assert.deepStrictEqual(calls.ack, [], 'لا ack قبل نجاح التطبيق');
  // إعادة اتصال: نفس المظروف يُسلَّم ثانية، والأثر مرة واحدة.
  const out = await client.pullAndApply(apply);
  assert.strictEqual(out.applied, 1);
  assert.strictEqual(effects, 1, 'لا تكرار في الأثر');
  assert.strictEqual(client.cursor, 41);
  assert.deepStrictEqual(calls.ack, [41]);
});

test('hub-ack: فشل ack لا يُلغي التطبيق ويُعاد في الدورة التالية', async (t) => {
  const env = await peerEnvelope(t, { changes: [] });
  let ackAttempts = 0;
  const { client, calls } = await setup(t, {
    push: (p, json) => json(200, { accepted_count: p.envelopes.length }),
    ack: (parsed, json) => {
      ackAttempts += 1;
      return ackAttempts === 1
        ? json(500, { code: 'INTERNAL', retryable: true })
        : json(200, { acked_cursor: parsed.cursor });
    },
    pull: (since, json) => json(200, since < 41
      ? { envelopes: [env], next_cursor: 41, has_more: false }
      : { envelopes: [], next_cursor: since, has_more: false }),
  });
  const out = await client.pullAndApply(async () => {});
  assert.strictEqual(out.applied, 1);
  assert.ok(out.ack_error, 'فشل ack مُعلَن لا مخفي');
  assert.strictEqual(client.cursor, 41);
  assert.strictEqual(client.ackedCursor, 0, 'ackedCursor يبقى خلفًا فلا حذف مبكر على الهب');
  const next = await client.pullAndApply(async () => {});
  assert.strictEqual(next.applied, 0);
  assert.strictEqual(client.ackedCursor, 41, 'أُعيد ack بعد إعادة الاتصال');
  assert.deepStrictEqual(calls.ack, [41, 41]);
});

test('hub-ack: فجوة التاريخ ترفض التطبيق صراحة حتى تبنّي مؤشر snapshot', async (t) => {
  const env = await peerEnvelope(t, { changes: [{ tbl: 'clients', row_id: 3 }] });
  const { client, calls } = await setup(t, {
    push: (p, json) => json(200, { accepted_count: p.envelopes.length }),
    pull: (since, json) => json(200, since < 100
      ? {
          envelopes: [env], next_cursor: 141, has_more: false,
          compacted_through: 100, history_gap: true, snapshot_required: true,
        }
      : { envelopes: [], next_cursor: since, has_more: false, compacted_through: 100, history_gap: false }),
  });
  let applied = 0;
  await assert.rejects(
    () => client.pullAndApply(async () => { applied += 1; }),
    (e) => e instanceof HubError && e.code === 'SYNC_HISTORY_GAP' && e.compactedThrough === 100
  );
  assert.strictEqual(applied, 0, 'لا تطبيق على قاعدة قديمة');
  assert.strictEqual(client.cursor, 0);
  assert.deepStrictEqual(calls.ack, []);
  // استرجاع snapshot بمؤشر 100 ثم مزامنة عادية.
  client.adoptSnapshotCursor(100);
  const out = await client.pullAndApply(async () => { applied += 1; });
  assert.strictEqual(out.cursor, 100);
  assert.throws(() => client.adoptSnapshotCursor(-1), HubError);
});

test('hub-ack: مظروف مُستهلَك قديم يُسقَط مُعلَنًا ولا يجمّد الطابور', async (t) => {
  const { client, calls } = await setup(t, {
    push: (parsed, json) => {
      if (parsed.envelopes.some((e) => e.seq === 1)) {
        return json(409, {
          code: 'SYNC_SEQ_CONFLICT', reason: 'seq-already-consumed', seq: 1, server_max_seq: 5,
        });
      }
      return json(200, { accepted_count: parsed.envelopes.length });
    },
    pull: (since, json) => json(200, { envelopes: [], next_cursor: since, has_more: false }),
  });
  client.enqueueEnvelopes([
    { type: 'sync.changes', seq: 1, payload: { changes: [] } },
    { type: 'sync.changes', seq: 6, payload: { changes: [] } },
  ]);
  const flush = await client.flushQueue();
  assert.strictEqual(flush.error, null);
  assert.strictEqual(flush.sent, 1, 'الجديد وصل رغم القديم');
  assert.strictEqual(flush.remaining, 0);
  assert.deepStrictEqual(flush.dropped, [{ seq: 1, reason: 'seq-already-consumed', server_max_seq: 5 }]);
  assert.deepStrictEqual(calls.push, [[1, 6], [1], [6]], 'الدفعة قُسّمت عند التعارض');
});

test('hub-ack: تعارض seq حقيقي يبقي المظروف في الطابور ولا يُسقَط', async (t) => {
  const { client } = await setup(t, {
    push: (parsed, json) => json(409, {
      code: 'SYNC_SEQ_CONFLICT', reason: 'seq-reuse', seq: parsed.envelopes[0].seq, server_max_seq: 5,
    }),
    pull: (since, json) => json(200, { envelopes: [], next_cursor: since, has_more: false }),
  });
  client.enqueueEnvelopes([{ type: 'sync.changes', seq: 2, payload: { changes: [] } }]);
  const flush = await client.flushQueue();
  assert.ok(flush.error);
  assert.strictEqual(flush.error.reason, 'seq-reuse');
  assert.strictEqual(flush.remaining, 1, 'لا إسقاط صامت لبيانات غير مُسلَّمة');
  assert.deepStrictEqual(flush.dropped, []);
});
