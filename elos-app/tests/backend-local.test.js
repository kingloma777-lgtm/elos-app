'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { LocalBackend } = require('../src/backend/local');
const { CODES, ValidationError, ForbiddenError } = require('../src/backend/errors');
const { BASELINE, tempDir, dbPaths, cleanup } = require('./helpers');

/** يفتح قاعدة حقيقية + backend فوقها */
function withBackend(fn) {
  const dir = tempDir('elos-backend-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const backend = new LocalBackend({ db: app });
  try {
    return fn({ app, backend, dir });
  } finally {
    backend.dispose();
    app.close();
    cleanup(dir);
  }
}

const ADMIN = { sessionId: 's-admin', userId: 1, username: 'مدير', role: 'admin' };
const CLERK = { sessionId: 's-clerk', userId: 2, username: 'موظف', role: 'user' };

// ══════════════════════════════════════════════════════════════════
// الشبكة المحلية
// ══════════════════════════════════════════════════════════════════
test('localIps: يعيد عناوين IPv4 حقيقية غير داخلية', () => {
  withBackend(({ backend }) => {
    const r = backend.network.localIps();
    assert.ok(Array.isArray(r.ips), 'ips مصفوفة');
    for (const ip of r.ips) {
      assert.strictEqual(typeof ip.name, 'string');
      assert.match(ip.address, /^\d{1,3}(\.\d{1,3}){3}$/, 'عنوان IPv4');
      assert.notStrictEqual(ip.address, '127.0.0.1', 'لا loopback');
    }
  });
});

test('currentConfig: يعلن الوضع المحلي بصدق، بلا حقول شبكية مزيفة', () => {
  withBackend(({ backend }) => {
    const r = backend.network.currentConfig();
    assert.strictEqual(r.mode, 'local');
    assert.strictEqual(r.isNetworkMode, false);
    assert.strictEqual(r.clientMode, false);
    assert.strictEqual(r.port, null);
    assert.strictEqual(r.serverIP, null);
  });
});

test('ping: يعيد اسم الجهاز وإصدار التطبيق ووقتًا صالحًا', () => {
  withBackend(({ backend }) => {
    const r = backend.network.ping();
    assert.strictEqual(r.success, true);
    assert.strictEqual(typeof r.serverName, 'string');
    assert.ok(r.serverName.length > 0);
    assert.strictEqual(r.version, require('../package.json').version);
    assert.ok(!Number.isNaN(Date.parse(r.timestamp)), 'timestamp صالح');
  });
});

// ══════════════════════════════════════════════════════════════════
// الأقفال — على قاعدة حقيقية
// ══════════════════════════════════════════════════════════════════
test('الأقفال: حجز ثم تجديد ثم تعارض ثم تحرير', () => {
  withBackend(({ backend }) => {
    const res = 'devices';
    const id = 42;

    const a1 = backend.locks.acquire({ resourceType: res, resourceId: id, session: ADMIN });
    assert.strictEqual(a1.acquired, true);
    assert.strictEqual(a1.lockId, 'devices:42');

    // نفس الجلسة: تجديد لا تعارض
    const a2 = backend.locks.acquire({ resourceType: res, resourceId: id, session: ADMIN });
    assert.strictEqual(a2.acquired, true);
    assert.strictEqual(a2.message, 'تم تجديد القفل');

    // جلسة أخرى: رفض صريح مع اسم الحاجز
    const a3 = backend.locks.acquire({ resourceType: res, resourceId: id, session: CLERK });
    assert.strictEqual(a3.acquired, false);
    assert.strictEqual(a3.lockedBy, 'مدير');
    assert.ok(a3.lockedAt > 0);

    // موظف لا يحرّر قفل غيره
    const r1 = backend.locks.release({ resourceType: res, resourceId: id, session: CLERK });
    assert.strictEqual(r1.released, false);

    // المسؤول يحرّر
    const r2 = backend.locks.release({ resourceType: res, resourceId: id, session: ADMIN });
    assert.strictEqual(r2.released, true);

    // بعد التحرير: غير مقفول
    assert.deepStrictEqual(backend.locks.check({ resourceType: res, resourceId: id }), { locked: false });
  });
});

test('الأقفال: check يعيد بيانات القفل الحقيقي', () => {
  withBackend(({ backend }) => {
    backend.locks.acquire({ resourceType: 'clients', resourceId: 7, session: CLERK });
    const c = backend.locks.check({ resourceType: 'clients', resourceId: 7 });
    assert.strictEqual(c.locked, true);
    assert.strictEqual(c.lockedBy, 'موظف');
    assert.ok(c.expiresAt > Date.now());
  });
});

test('الأقفال: list للمسؤول فقط، ويعيد ما هو قائم فعلًا', () => {
  withBackend(({ backend }) => {
    backend.locks.acquire({ resourceType: 'clients', resourceId: 1, session: ADMIN });
    backend.locks.acquire({ resourceType: 'devices', resourceId: 2, session: ADMIN });

    const all = backend.locks.list({ session: ADMIN });
    assert.strictEqual(all.count, 2);
    assert.deepStrictEqual(all.locks.map((l) => `${l.resourceType}:${l.resourceId}`).sort(), ['clients:1', 'devices:2']);
    for (const l of all.locks) {
      assert.ok(l.remainingTime > 0);
      assert.strictEqual(l.username, 'مدير');
    }

    assert.throws(
      () => backend.locks.list({ session: CLERK }),
      (e) => e instanceof ForbiddenError && e.code === CODES.FORBIDDEN
    );
  });
});

test('الأقفال: مدخلات ناقصة ترمي خطأً واضحًا لا نتيجة صامتة', () => {
  withBackend(({ backend }) => {
    assert.throws(
      () => backend.locks.acquire({ resourceId: 1, session: ADMIN }),
      (e) => e instanceof ValidationError && e.code === CODES.INVALID_INPUT && e.details.field === 'resourceType'
    );
    assert.throws(
      () => backend.locks.acquire({ resourceType: 'x', session: ADMIN }),
      (e) => e.code === CODES.INVALID_INPUT && e.details.field === 'resourceId'
    );
    assert.throws(
      () => backend.locks.acquire({ resourceType: 'x', resourceId: 1 }),
      (e) => e.code === CODES.INVALID_INPUT && e.details.field === 'session'
    );
    assert.throws(
      () => backend.locks.check({ resourceType: 'x' }),
      (e) => e.code === CODES.INVALID_INPUT
    );
  });
});

// ══════════════════════════════════════════════════════════════════
// واتساب
// ══════════════════════════════════════════════════════════════════
test('wa-status: يعيد «غير مهيّأ» بصدق، ولا يدّعي اتصالًا', () => {
  withBackend(({ backend }) => {
    const s = backend.whatsapp.status();
    assert.strictEqual(s.ok, true);
    assert.strictEqual(s.connected, false, 'لا اتصال — القيمة صادقة لا ناجحة');
    assert.strictEqual(s.status, 'disabled');
    assert.strictEqual(s.reason, 'not_configured');
  });
});

// ══════════════════════════════════════════════════════════════════
// التوجيه
// ══════════════════════════════════════════════════════════════════
test('call: يوجّه العمليات المنفّذة إلى تنفيذها الحقيقي', () => {
  withBackend(({ backend }) => {
    assert.strictEqual(backend.call('api/network/current-config').mode, 'local');
    assert.strictEqual(backend.call('api/network/ping').success, true);
    assert.strictEqual(backend.call('api/lock/acquire', { resourceType: 'a', resourceId: 1, session: ADMIN }).acquired, true);
    assert.strictEqual(backend.call('api/lock/list', { session: ADMIN }).count, 1);
    assert.strictEqual(backend.call('wa-status').connected, false);
  });
});

// ══════════════════════════════════════════════════════════════════
// صفر نجاح وهمي — حارس ضد الانحدار
// ══════════════════════════════════════════════════════════════════
test('لا عملية منفّذة تدّعي حالة خارجية لم تحدث', () => {
  // مفاتيح ادعاء: لو ظهرت بقيمة صادقة في مخرجات أي عملية، فهي نجاح وهمي.
  const CLAIMS = ['activated', 'licensed', 'licenseValid', 'synced', 'uploaded',
    'sent', 'delivered', 'connected', 'registered', 'paired'];

  withBackend(({ backend }) => {
    const inputs = {
      'api/lock/acquire': { resourceType: 'a', resourceId: 1, session: ADMIN },
      'api/lock/release': { resourceType: 'a', resourceId: 1, session: ADMIN },
      'api/lock/check': { resourceType: 'a', resourceId: 1 },
      'api/lock/list': { session: ADMIN },
    };

    for (const op of require('../src/backend/contract').IMPLEMENTED) {
      const out = backend.call(op.route, inputs[op.route] || {});
      const flat = JSON.stringify(out);
      for (const claim of CLAIMS) {
        const re = new RegExp(`"${claim}"\\s*:\\s*(true|"ok"|"yes"|"connected"|"active")`, 'i');
        assert.ok(!re.test(flat), `${op.route} تدّعي «${claim}» بلا أساس: ${flat}`);
      }
    }
  });
});
