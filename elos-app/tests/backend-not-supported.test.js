'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { LocalBackend } = require('../src/backend/local');
const { CODES, NotSupportedError, UnknownRouteError } = require('../src/backend/errors');
const { DISABLED } = require('../src/backend/contract');
const { tempDir, dbPaths, cleanup } = require('./helpers');

function withBackend(fn) {
  const dir = tempDir('elos-notsup-');
  const { dbPath, metaPath } = dbPaths(dir);
  const app = new AppDatabase({ dbPath, metaPath });
  app.open();
  const backend = new LocalBackend({ db: app });
  try {
    return fn({ app, backend });
  } finally {
    backend.dispose();
    app.close();
    cleanup(dir);
  }
}

test('كل عملية غير منفّذة ترمي NotSupported — ولا واحدة ترجع undefined', () => {
  withBackend(({ backend }) => {
    assert.ok(DISABLED.length > 0, 'توجد عمليات معطّلة');

    for (const op of DISABLED) {
      let returned = false;
      let caught = null;
      try {
        const r = backend.call(op.route, {});
        if (r !== undefined) returned = true;
      } catch (e) {
        caught = e;
      }

      assert.strictEqual(returned, false, `${op.route} أعادت قيمة بدل أن ترمي`);
      assert.ok(caught, `${op.route} لم ترمِ شيئًا`);
      assert.ok(caught instanceof NotSupportedError, `${op.route} رمت نوعًا خاطئًا: ${caught.name}`);
      assert.strictEqual(caught.code, CODES.NOT_SUPPORTED, `${op.route} كود خاطئ`);
      assert.strictEqual(caught.details.route, op.route, `${op.route} لم تحمل مسارها`);
      assert.ok(caught.message.includes(op.route), `${op.route} رسالة لا تذكر المسار`);
    }
  });
});

test('رسالة NotSupported تحمل سببًا مفهومًا لا «غير معروف»', () => {
  withBackend(({ backend }) => {
    for (const op of DISABLED) {
      try {
        backend.call(op.route, {});
        assert.fail('كان يجب أن ترمي');
      } catch (e) {
        assert.ok(e.message.length > 30, `رسالة قصيرة جدًا في ${op.route}`);
        assert.ok(!/undefined|null|غير معروف/i.test(e.message), `رسالة مبهمة في ${op.route}: ${e.message}`);
        assert.strictEqual(e.details.feature, op.feature);
        assert.ok(e.details.reason && e.details.reason.length > 0);
      }
    }
  });
});

test('المسارات المركزية تحديدًا ترمي ولا تنجح', () => {
  withBackend(({ backend }) => {
    const central = [
      'license/activate', 'license/transfer', 'license/start-trial', 'license/machine-id',
      'cloud-backup/upload-now', 'restore/download', 'restore/claim', 'restore/cloud-list',
      'branch-sync/now', 'api/sync/check', 'auth/owner-reset/request', 'wa-enqueue',
    ];
    for (const route of central) {
      assert.throws(() => backend.call(route, {}), NotSupportedError, `${route} يجب أن ترمي`);
    }
  });
});

test('مسار غير موجود في العقد يرمي UnknownRoute لا NotSupported', () => {
  withBackend(({ backend }) => {
    assert.throws(
      () => backend.call('not/a/route', {}),
      (e) => e instanceof UnknownRouteError && e.code === CODES.UNKNOWN_ROUTE
    );
  });
});
