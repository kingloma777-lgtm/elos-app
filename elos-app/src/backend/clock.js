'use strict';

/**
 * بصمة الساعة — أعلى وقت رُصد، لا ينقص أبدًا.
 *
 * القاعدة التي يحميها هذا الملف:
 *
 *   ساعةٌ راجعة للخلف **ليست سرقة**. بطارية CMOS ميتة، أو مستخدم ضبط
 *   التوقيت يدويًا، أو تحديث ويندوز أزاح الساعة ساعتين — كلها أعطال، لا
 *   قرصنة. والردّ عليها أن تُجمَّد ساعة **التجربة**، لا أن يُغلق الصندوق.
 *
 * لذلك هذه الوحدة لا تستطيع منع بيعة، ولا تحاول: لا تُرجع قرارًا بالمنع،
 * بل تُرجع وقتًا فعّالًا. من يستدعيها ليساوي عليه التجربة والترخيص، ويبيع
 * في كل الأحوال.
 *
 * الآلية: كل مرة نرى فيها ساعةً، نخزّن الأكبر. الرقم لا ينقص. وحين تأتي
 * ساعةٌ أقدم من الرقم بأكثر من عشر دقائق، نعتبرها عبثًا:
 *   · الوقت الفعّال يصير الرقم نفسه (فالتجربة لا تمتدّ بالرجوع)،
 *   · يُسجَّل الحدث مرة واحدة في بداية كل نوبة عبث،
 *   · والبيع يستمر — الحارس لا يمسّ الدرج.
 */

const TOLERANCE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS licence_clock (
     id           INTEGER PRIMARY KEY CHECK (id = 1),
     high_water   INTEGER NOT NULL,
     frozen_since INTEGER,
     updated_at   INTEGER NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS licence_events (
     id     INTEGER PRIMARY KEY AUTOINCREMENT,
     kind   TEXT    NOT NULL,
     detail TEXT,
     at     INTEGER NOT NULL
   )`,
];

function createClockMark({ app, now: injected }) {
  const conn = app.db.conn || app.db;
  const now = injected || (() => Date.now());
  let provisioned = false;

  function provision() {
    if (provisioned) return;
    for (const sql of SCHEMA) conn.prepare(sql).run();
    provisioned = true;
  }

  function read() {
    provision();
    const row = conn
      .prepare('SELECT high_water, frozen_since, updated_at FROM licence_clock WHERE id = 1')
      .get();
    if (!row) return null;
    return {
      highWater: Number(row.high_water),
      frozenSince: row.frozen_since === null ? null : Number(row.frozen_since),
      updatedAt: Number(row.updated_at),
    };
  }

  function record(kind, detail, at) {
    conn
      .prepare('INSERT INTO licence_events (kind, detail, at) VALUES (?,?,?)')
      .run(kind, detail === undefined ? null : JSON.stringify(detail), at);
  }

  function write(highWater, frozenSince, at) {
    conn
      .prepare(
        `INSERT INTO licence_clock (id, high_water, frozen_since, updated_at) VALUES (1,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           high_water   = excluded.high_water,
           frozen_since = excluded.frozen_since,
           updated_at   = excluded.updated_at`
      )
      .run(highWater, frozenSince, at);
  }

  /**
   * يرصد ساعةً ويعيد الوقت الفعّال.
   *
   * @param {number} [at] الوقت المرصود بالمللي ثانية (افتراضيًا ساعة الجهاز)
   * @returns {{at:number, highWater:number, effectiveNow:number, tampered:boolean,
   *            behindBy:number, frozenSince:number|null, sells:boolean}}
   */
  function observe(at) {
    const seen = Number.isFinite(at) ? Number(at) : now();
    const row = read();

    // أول مرة: الساعة الحالية هي البداية. لا عبث ولا حكم.
    if (!row) {
      write(seen, null, seen);
      return {
        at: seen,
        highWater: seen,
        effectiveNow: seen,
        tampered: false,
        behindBy: 0,
        frozenSince: null,
        sells: true,
      };
    }

    // ساعة إلى الأمام: الرقم يتقدّم. وتُرفع التجميدة إن كانت قائمة، لأن
    // العطل زال.
    if (seen > row.highWater) {
      write(seen, null, seen);
      return {
        at: seen,
        highWater: seen,
        effectiveNow: seen,
        tampered: false,
        behindBy: 0,
        frozenSince: null,
        sells: true,
      };
    }

    const behindBy = row.highWater - seen;

    // التراجع داخل هامش العشر دقائق: تفاوت طبيعي بين قراءتين، لا عبث.
    // الوقت الفعّال يبقى الرقم الأعلى، فلا تمتدّ التجربة بالتراجع الصغير.
    if (behindBy <= TOLERANCE_MS) {
      return {
        at: seen,
        highWater: row.highWater,
        effectiveNow: row.highWater,
        tampered: false,
        behindBy,
        frozenSince: row.frozenSince,
        sells: true,
      };
    }

    // تراجع يتجاوز الهامش: تجميد ساعة التجربة، وتسجيل النوبة مرة واحدة.
    const freshEpisode = row.frozenSince === null;
    const frozenSince = freshEpisode ? seen : row.frozenSince;
    write(row.highWater, frozenSince, seen);
    if (freshEpisode) {
      record(
        'clock.rollback',
        { seen, highWater: row.highWater, behind_by_ms: behindBy },
        seen
      );
    }

    return {
      at: seen,
      highWater: row.highWater,
      effectiveNow: row.highWater,
      tampered: true,
      behindBy,
      frozenSince,
      sells: true,
    };
  }

  /**
   * أيام التجربة المتبقية على الوقت الفعّال.
   * انتهت ← صفر. لا تُرجع سالبًا، ولا تمنع بيعًا.
   */
  function trialDaysLeft(expiresAt, at) {
    if (expiresAt === null || expiresAt === undefined) return null;
    const state = observe(at);
    const left = Number(expiresAt) - state.effectiveNow;
    return left <= 0 ? 0 : Math.ceil(left / DAY_MS);
  }

  function events(limit = 50) {
    provision();
    return conn
      .prepare('SELECT id, kind, detail, at FROM licence_events ORDER BY id DESC LIMIT ?')
      .all(Number(limit) || 50);
  }

  return { provision, read, observe, trialDaysLeft, events, TOLERANCE_MS };
}

module.exports = { createClockMark, TOLERANCE_MS, DAY_MS };
