'use strict';

/**
 * P0 — أساس الصحة: لا نجاح وهمي، ونسخة واحدة.
 *
 * الحادثة التي يمنعها هذا الملف: لوحة «الاتصال والأجهزة» كانت تعرض «تم حظر
 * الجهاز» بعد نداء على مسار غير مسجَّل. الموزّع كان يردّ `{ok:true}` لأي
 * كتابة غير معروفة و`[]` لأي قراءة غير معروفة، والواجهة تقرأ الاثنين
 * «نجاحًا». المستخدم رأى تأكيدًا لعمل لم يحدث، ولم يكن هناك ما يكذّبه.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createElosDb } = require('../src/main/elos-db');

const ROOT = path.join(__dirname, '..');

// مالك: `resources['*']` تعني كل مورد — نفس ما يمنحه `authz` للمالك.
const OWNER = { resources: { '*': { read: true, write: true, delete: true } } };

function makeHandler() {
  const hits = [];
  const handle = createElosDb({
    backend: () => ({
      app: {},
      views: null,
      slice: {},
      returns: {},
      devices: {},
      clients: {},
      inventory: {},
      auth: {
        userCount: () => 1,
        session: (id) => (id === 'sid' ? { userId: 1, username: 't', branchId: 0, permissions: OWNER } : null),
      },
    }),
    counter: (route, method, kind) => hits.push({ route, method, kind }),
  });
  return { handle, hits };
}

const req = (route, method = 'GET', body = null) => ({
  url: `elos-db://${route}`,
  method,
  text: async () => (body === null ? '' : JSON.stringify(body)),
  headers: new Map([['x-session-id', 'sid']]),
});

test('P0.1 قراءة من مسار غير مسجَّل تفشل 501 ولا تعيد مصفوفة فارغة', async () => {
  const { handle } = makeHandler();
  // exec-lan: connected-clients صارت منفّذة؛ غير المسجَّل حقًّا يبقى 501.
  const res = await handle(req('api/network/no-such-route'));
  assert.strictEqual(res.status, 501, 'لا 200 ولا 503 — مسار غير موجود');

  const body = await res.json();
  assert.strictEqual(body.code, 'NOT_IMPLEMENTED');
  assert.strictEqual(body.route, 'api/network/no-such-route', 'الردّ يسمّي المسار');
  assert.ok(!Array.isArray(body), 'لم يعد مصفوفة فارغة تُقرأ «لا أجهزة»');
});

test('P0.2 كتابة على مسار غير مسجَّل تفشل 501 ولا تعيد ok:true', async () => {
  const { handle } = makeHandler();
  const res = await handle(req('api/network/no-such-action', 'POST', { machineId: 'x' }));
  assert.strictEqual(res.status, 501);

  const body = await res.json();
  assert.strictEqual(body.code, 'NOT_IMPLEMENTED');
  assert.notStrictEqual(body.ok, true, 'لا تأكيد لعمل لم يحدث');
});

test('P0.3 العدّاد يميّز المنفَّذ من غيره', async () => {
  const { handle, hits } = makeHandler();

  await handle(req('health'));
  assert.deepStrictEqual(hits.at(-1), { route: 'health', method: 'GET', kind: 'implemented' });

  await handle(req('api/network/no-such-route'));
  assert.deepStrictEqual(hits.at(-1), { route: 'api/network/no-such-route', method: 'GET', kind: 'stub' });
});

test('P0.4 المسار المسجَّل ما زال يعمل كما كان', async () => {
  const { handle } = makeHandler();
  const res = await handle(req('health'));
  assert.strictEqual(res.status, 200);
  // windows-fix: شكل health عند الأصل {status:'ok', timestamp} —
  // لا {ok,service} المخترع قديمًا.
  const body = await res.json();
  assert.deepStrictEqual(Object.keys(body).sort(), ['status', 'timestamp']);
  assert.strictEqual(body.status, 'ok');
  assert.ok(Number.isFinite(body.timestamp) && body.timestamp > 0, 'timestamp رقمي');
});

test('P0.5 لا توجد قيمة محايدة في المصدر', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'elos-db.js'), 'utf8');
  assert.ok(!/const neutral\s*=/.test(src), 'الدالة المحايدة أُزيلت');
  assert.ok(!/json\(neutral\(/.test(src), 'لا نداء عليها');
  assert.ok(/const notImplemented\s*=/.test(src), 'البديل الصريح موجود');
});

test('P0.6 نسخة واحدة: القفل والحدث والحرس موجودة', async () => {
  // ملفات المستودع بـCRLF، والمقارنة النصية الحرفية تنهار عليه.
  // نُسوّي النهايات مرة واحدة هنا بدلًا من تسريب `\r` في كل نمط.
  const src = fs.readFileSync(path.join(ROOT, 'src', 'main', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

  assert.ok(/requestSingleInstanceLock\(\)/.test(src), 'القفل مطلوب');
  assert.ok(/app\.on\('second-instance'/.test(src), 'النسخة الثانية تعيد الأولى للمقدمة');

  const guard = src.indexOf('if (!HAS_SINGLE_INSTANCE) return;');
  const ready = src.indexOf('app.whenReady()');
  assert.ok(guard > ready, 'الحرس داخل whenReady، بعد بدايته');

  // الخاسر يخرج قبل أن يفتح قاعدة: `app.quit()` يجب أن يسبق `openDatabase`.
  const quit = src.indexOf('if (!HAS_SINGLE_INSTANCE) {\n  app.quit();');
  const open = src.indexOf('function openDatabase()');
  assert.ok(quit > 0, 'كتلة الخروج موجودة بنصّها المتوقَّع');
  assert.ok(open > 0, 'openDatabase معرَّفة');
  assert.ok(quit < open, 'الخروج يسبق تعريف فتح القاعدة');
});
