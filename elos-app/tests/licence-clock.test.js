'use strict';

/**
 * بصمة الساعة — t180..t184
 *
 * القاعدة الوحيدة التي تحكم هذا الملف:
 *
 *   ساعةٌ راجعة للخلف ليست سرقة. تُجمَّد ساعة التجربة، ويستمر البيع.
 *
 * ولهذا لا يوجد في أي اختبار هنا سؤال «هل مُنع البيع؟» — لأن الجواب يجب أن
 * يكون لا في كل حالة. الذي يُختبر هو الوقت الفعّال، والتجميد، والتسجيل.
 */

const test = require('node:test');
const assert = require('node:assert');

const { AppDatabase } = require('../src/db');
const { createClockMark, TOLERANCE_MS, DAY_MS } = require('../src/backend/clock');
const { tempDir, dbPaths, cleanup } = require('./helpers');

const BASE = 1_700_000_000_000; // لحظة ثابتة: الاختبار لا يعتمد على ساعة الجهاز

function fresh(prefix = 'elos-clock-') {
  const dir = tempDir(prefix);
  const paths = dbPaths(dir);
  const app = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  app.open();
  return { dir, paths, app, clock: createClockMark({ app }) };
}

test('t180 — التراجع أكثر من عشر دقائق: الوقت الفعّال يتجمّد والبيع يستمر', () => {
  const { dir, app, clock } = fresh();
  try {
    const first = clock.observe(BASE);
    assert.strictEqual(first.highWater, BASE, 'أول رصد يبدأ من الساعة الحالية');
    assert.strictEqual(first.tampered, false);

    const forward = clock.observe(BASE + 60_000);
    assert.strictEqual(forward.highWater, BASE + 60_000, 'الساعة إلى الأمام ترفع الرقم');
    assert.strictEqual(forward.tampered, false);

    // ثلاث ساعات إلى الخلف: يتجاوز الهامش بعشرات الأضعاف.
    const back = clock.observe(BASE + 60_000 - 3 * 3600_000);

    assert.strictEqual(back.tampered, true, 'تراجع بهذا الحجم يُعدّ عبثًا');
    assert.strictEqual(back.highWater, BASE + 60_000, 'الرقم لا ينقص');
    assert.strictEqual(back.effectiveNow, BASE + 60_000, 'الوقت الفعّال يتجمّد عند الرقم');
    assert.strictEqual(back.behindBy, 3 * 3600_000);
    assert.strictEqual(back.sells, true, 'العبث لا يوقف البيع — الحارس لا يمسّ الدرج');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t181 — التراجع داخل الهامش: ليس عبثًا، ولا يمدّ التجربة', () => {
  const { dir, app, clock } = fresh();
  try {
    clock.observe(BASE);
    clock.observe(BASE + 60 * 60_000); // الرقم الآن + ساعة

    const small = clock.observe(BASE + 60 * 60_000 - 5 * 60_000); // خمس دقائق للخلف
    assert.strictEqual(small.tampered, false, 'خمس دقائق تفاوت طبيعي، لا سرقة');
    assert.strictEqual(small.highWater, BASE + 60 * 60_000);
    assert.strictEqual(
      small.effectiveNow,
      BASE + 60 * 60_000,
      'ومع ذلك الوقت الفعّال لا يرجع للخلف، فالتجربة لا تمتدّ بالتراجع الصغير'
    );

    // الحدّ نفسه: عشر دقائق بالضبط لا تُعدّ عبثًا (الشقّ ≤).
    const atEdge = clock.observe(BASE + 60 * 60_000 - TOLERANCE_MS);
    assert.strictEqual(atEdge.tampered, false, 'الحدّ نفسه داخل الهامش');

    // ودقيقة بعد الحدّ: عبث.
    const past = clock.observe(BASE + 60 * 60_000 - TOLERANCE_MS - 60_000);
    assert.strictEqual(past.tampered, true, 'ما بعد الحدّ عبث');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t182 — يُسجَّل مرة واحدة في النوبة، والساعة إلى الأمام ترفع التجميد', () => {
  const { dir, app, clock } = fresh();
  try {
    clock.observe(BASE);
    clock.observe(BASE + 2 * 3600_000);

    // نوبتان من العبث: ثلاث محاولات في نفس النوبة.
    clock.observe(BASE);
    clock.observe(BASE + 1000);
    clock.observe(BASE + 2000);

    let log = clock.events();
    assert.strictEqual(log.length, 1, 'النوبة الواحدة تُسجَّل مرة واحدة، لا مرة لكل نداء');
    assert.strictEqual(log[0].kind, 'clock.rollback');
    const detail = JSON.parse(log[0].detail);
    assert.ok(detail.behind_by_ms > TOLERANCE_MS);

    // ساعة سليمة إلى الأمام: التجميد يُرفع، لأن العطل زال.
    const recovered = clock.observe(BASE + 3 * 3600_000);
    assert.strictEqual(recovered.tampered, false);
    assert.strictEqual(recovered.frozenSince, null, 'التجميد يُرفع بعد ساعة سليمة');
    assert.strictEqual(recovered.highWater, BASE + 3 * 3600_000);

    // ونوبة جديدة تُسجَّل من جديد.
    clock.observe(BASE);
    log = clock.events();
    assert.strictEqual(log.length, 2, 'نوبة عبث جديدة = صف جديد');
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t183 — أيام التجربة تُحسب على الوقت الفعّال، فالرجوع لا يزيدها', () => {
  const { dir, app, clock } = fresh();
  try {
    const expiresAt = BASE + 10 * DAY_MS;
    clock.observe(BASE);

    const before = clock.trialDaysLeft(expiresAt, BASE + DAY_MS);
    assert.strictEqual(before, 9, 'يوم مضى من عشرة ⇒ تسعة');

    // المستخدم يرجع الساعة عشرين يومًا ليسترجع التجربة.
    const state = clock.observe(BASE + DAY_MS - 20 * DAY_MS);
    assert.strictEqual(state.tampered, true);

    const after = clock.trialDaysLeft(expiresAt, BASE + DAY_MS - 20 * DAY_MS);
    assert.strictEqual(after, 9, 'التجربة لم تزد يومًا واحدًا بالرجوع');

    // والتجربة المنتهية تبقى منتهية، وتُرجع صفرًا لا سالبًا.
    const dead = clock.trialDaysLeft(expiresAt, BASE + 40 * DAY_MS);
    assert.strictEqual(dead, 0);
  } finally {
    app.close();
    cleanup(dir);
  }
});

test('t184 — الرقم يبقى بعد إغلاق القاعدة وإعادة فتحها', () => {
  const dir = tempDir('elos-clock-persist-');
  const paths = dbPaths(dir);
  const first = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  first.open();
  try {
    createClockMark({ app: first }).observe(BASE);
  } finally {
    first.close();
  }

  const second = new AppDatabase({ dbPath: paths.dbPath, metaPath: paths.metaPath });
  second.open();
  try {
    const clock = createClockMark({ app: second });
    const read = clock.read();
    assert.strictEqual(read.highWater, BASE, 'الرقم محفوظ على القرص، لا في الذاكرة');

    // وتراجع بعد إعادة التشغيل لا يمرّ: الرقم لا يبدأ من جديد.
    const back = clock.observe(BASE - 5 * DAY_MS);
    assert.strictEqual(back.tampered, true, 'إعادة التشغيل ليست ثغرة');
    assert.strictEqual(back.effectiveNow, BASE);
    assert.strictEqual(back.sells, true);
  } finally {
    second.close();
    cleanup(dir);
  }
});
