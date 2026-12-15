'use strict';

/**
 * نطاقات المفاتيح — **جدول تخصيص صريح** بدل قاعدة الباقي.
 *
 * ما كان: `blockOwner(i) = i % 100` — الفرع يملك كل نطاق رقمه يطابق باقيه.
 * المشكلة أن هذا يفرض سقف ١٠٠ فرع، ويجعل هوية الفرع مشتقة من شكل المفتاح
 * الرقمي لا من سجل. و§3 من المواصفة تمنعه صراحة.
 *
 * ما صار: جدول `sync_id_blocks(branch_id, block_index)` هو مصدر الحقيقة.
 * النطاق يُخصَّص صراحةً، ولا أحد يملك نطاقًا لم يُخصَّص له. والبذر يحفظ
 * ملكية كل نطاق **مستخدم فعلًا** وفق القاعدة القديمة، فلا يُعاد ترقيم صفّ
 * واحد ولا يتغيّر معنى مفتاح قائم.
 *
 * حدّ لا يُخفى: حجم النطاق ١٠¹²، وأعلى مفتاح آمن ٩٫٠٠٧×١٠¹⁵ ⇒ ٩٠٠٠ نطاق
 * في الكون كله. فالسقف لم يختفِ، بل تحوّل من «١٠٠ فرع بنطاق ثابت لكل واحد»
 * إلى «٩٠٠٠ نطاق يوزّعها الـhub» (٩٠٠ فرعًا × ١٠ نطاقات، أو ٤٥٠٠ × ٢).
 * إزالة أي سقف تحتاج تغيير **نوع المفتاح** (نصّ/uuid)، وهي قرار منفصل.
 */

const { withTransaction } = require('../backend/tx');

const BLOCK = 1000000000000;          // 10¹²
const MAX_SAFE_ID = Number.MAX_SAFE_INTEGER;
const MAX_BLOCK_INDEX = Math.floor(MAX_SAFE_ID / BLOCK); // 9007

const DDL = `
  CREATE TABLE IF NOT EXISTS sync_id_blocks (
    branch_id   INTEGER NOT NULL,
    block_index INTEGER NOT NULL,
    allocated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    reason      TEXT,
    PRIMARY KEY (branch_id, block_index)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_id_blocks_unique ON sync_id_blocks(block_index);
`;

/** جدول النطاقات موجود؟ (قواعد قديمة قد لا تكون بُذرت بعد) */
function hasBlockTable(db) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sync_id_blocks'").get();
  } catch (_) { return false; }
}

function ensureIdBlockTable(db) {
  db.exec(DDL);
  return true;
}

/** الجداول التي تولّد مفاتيحها بنفسها */
function autoincrementTables(db) {
  try {
    return db.prepare(`
      SELECT name FROM sqlite_master
      WHERE type='table' AND name NOT LIKE 'sqlite_%' AND sql LIKE '%AUTOINCREMENT%'
    `).all().map((r) => r.name);
  } catch (_) { return []; }
}

function pkOf(db, table) {
  try {
    const pks = db.prepare(`PRAGMA table_info(${table})`).all().filter((c) => c.pk > 0);
    return pks.length === 1 ? pks[0].name : null;
  } catch (_) { return null; }
}

function blockOf(id) {
  const n = Number(id);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n / BLOCK);
}

/** القاعدة القديمة — تُستخدم **للبذر فقط**، لا للتحقق في وقت التشغيل */
function legacyOwner(blockIndex) {
  return blockIndex === 0 ? 1 : (blockIndex % 100);
}

/**
 * يبذر ملكية كل نطاق **مستخدم فعلًا**.
 *
 * لا يبذر ٩٠٠٠ صف: النطاقات الفارغة لا مالك لها، وتركها فارغة هو ما يتيح
 * تخصيصها لفرع جديد برقم أكبر من ١٠٠. ما يُبذر: النطاق ٠ (بيانات ما قبل
 * الفروع، للفرع ١) وكل نطاق فيه صفّ قائم — مقروءًا من أعلى مفتاح في كل جدول
 * ومن أصغر مفتاح أيضًا، لأن جدولًا قد يبدأ في نطاق وينتهي في آخر.
 *
 * idempotent: `INSERT OR IGNORE`، ولا يغيّر مالكًا موجودًا أبدًا.
 *
 * @returns {{seeded:number, blocks:number}}
 */
function seedIdBlocks(db) {
  if (!hasBlockTable(db)) ensureIdBlockTable(db);

  const ins = db.prepare(
    'INSERT OR IGNORE INTO sync_id_blocks (branch_id, block_index, reason) VALUES (?, ?, ?)'
  );
  let seeded = 0;
  const seen = new Set();

  const add = (idx, why) => {
    if (idx == null || idx < 0 || idx > MAX_BLOCK_INDEX || seen.has(idx)) return;
    seen.add(idx);
    seeded += ins.run(legacyOwner(idx), idx, why).changes;
  };

  add(0, 'بيانات ما قبل الفروع — الفرع ١');

  for (const t of autoincrementTables(db)) {
    const pk = pkOf(db, t);
    if (!pk) continue;
    try {
      const r = db.prepare(`SELECT MIN(${pk}) AS lo, MAX(${pk}) AS hi FROM ${t}`).get();
      if (!r || r.hi == null) continue;
      add(blockOf(r.hi), `مستخدم في ${t}`);
      add(blockOf(r.lo), `مستخدم في ${t}`);
    } catch (_) { /* جدول بلا صفوف أو مفتاح غريب */ }
  }

  return { seeded, blocks: seen.size };
}

/**
 * مالك النطاق — من الجدول وحده.
 *
 * لا سقوط إلى قاعدة الباقي هنا عمدًا: لو سقطنا، لعادت القاعدة الممنوعة من
 * الباب الخلفي. النطاق غير المخصَّص لا مالك له، و`claimIdBlocks` يخصّصه.
 */
function ownerOfBlock(db, blockIndex) {
  if (!hasBlockTable(db)) return null;
  try {
    const r = db.prepare('SELECT branch_id FROM sync_id_blocks WHERE block_index = ?').get(blockIndex);
    return r ? Number(r.branch_id) : null;
  } catch (_) { return null; }
}

/** هل المفتاح من صنع هذا الفرع؟ — بالجدول لا بالباقي */
function idBelongsToBranch(db, id, branchId) {
  const idx = blockOf(id);
  if (idx == null) return false;
  const owner = ownerOfBlock(db, idx);
  return owner != null && owner === Number(branchId);
}

/** أعلى نطاق مخصَّص في القاعدة (أو -1) */
function highestBlock(db) {
  if (!hasBlockTable(db)) return -1;
  const r = db.prepare('SELECT MAX(block_index) AS m FROM sync_id_blocks').get();
  return r && r.m != null ? Number(r.m) : -1;
}

/**
 * يخصّص للفرع أول نطاق حر **فوق كل المخصَّص وفوق `floorIndex`**.
 *
 * فوق لا داخل: النطاق الحر تحت الأعلى قد يكون فيه صفوف من قاعدة أقدم لم
 * تُبذر (قاعدة نُسخت قبل الترقية). و`floorIndex` يمنع التراجع: لو كان
 * العدّاد في نطاق غير مملوك رقمه ٢، فلا يصح تخصيص نطاق ١ — المفاتيح
 * الجديدة ستكون **أصغر** من الموجودة، وهي عين المشكلة التي بُني الحجز لها.
 *
 * @returns {{blockIndex:number, start:number}|null} `null` = النطاقات خلصت
 */
function allocateBlock(db, branchId, floorIndex = 0) {
  const bid = Number(branchId);
  if (!Number.isInteger(bid) || bid < 1) throw new Error(`رقم فرع غير صالح «${branchId}»`);
  if (!hasBlockTable(db)) ensureIdBlockTable(db);

  let idx = Math.max(highestBlock(db) + 1, Number(floorIndex) || 0, 1);
  while (idx <= MAX_BLOCK_INDEX) {
    try {
      db.prepare('INSERT INTO sync_id_blocks (branch_id, block_index, reason) VALUES (?, ?, ?)')
        .run(bid, idx, 'تخصيص تلقائي');
      return { blockIndex: idx, start: idx * BLOCK };
    } catch (_) {
      // مُخصَّص لفرع آخر — نكمل فوقه
      idx += 1;
    }
  }
  return null;
}

/**
 * هل العدّاد ما زال داخل نطاق يملكه الفرع؟
 *
 * إن كان نعم: لا شيء يُعمل (القاعدة القديمة كانت تفحص هذا أيضًا).
 * وإن لا: يُخصَّص نطاق جديد فوق الكل، ويُنقل العدّاد إليه.
 *
 * @returns {{start:number, blockIndex:number, allocated:boolean}}
 */
function nextOwnedBlockStart(db, base, branchId) {
  const bid = Number(branchId);
  const b = Number(base) || 0;

  if (b > 0 && idBelongsToBranch(db, b, bid)) {
    return { start: b, blockIndex: blockOf(b), allocated: false };
  }
  if (b === 0 && bid === 1) {
    // قاعدة فارغة: الفرع ١ يبقى في النطاق ٠ (المدى القديم [1, 10¹²))
    return { start: 0, blockIndex: 0, allocated: false };
  }

  const got = allocateBlock(db, bid, blockOf(b) + 1);
  if (!got) return { start: null, blockIndex: null, allocated: false };
  return { start: got.start, blockIndex: got.blockIndex, allocated: true };
}

/**
 * يحجز نطاقًا للفرع في الجداول المطلوبة (أو كلها).
 *
 * @param {object} db
 * @param {number} branchId
 * @param {string[]} [onlyTables]
 * @returns {{seeded:number, tables:number, exhausted:string[]}}
 */
function claimIdBlocks(db, branchId, onlyTables) {
  const bid = Number(branchId);
  if (!Number.isInteger(bid) || bid < 1) throw new Error(`رقم فرع غير صالح «${branchId}»`);
  if (!hasBlockTable(db)) ensureIdBlockTable(db);

  const tables = onlyTables && onlyTables.length ? [...onlyTables] : autoincrementTables(db);
  const exhausted = [];
  let moved = 0;

  const run = () => {
    const getSeq = db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?');
    const updSeq = db.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?');
    const insSeq = db.prepare('INSERT INTO sqlite_sequence(name, seq) VALUES(?, ?)');

    for (const table of tables) {
      const pk = pkOf(db, table);
      if (!pk) continue;
      let maxId = 0;
      try { maxId = Number(db.prepare(`SELECT COALESCE(MAX(${pk}), 0) AS m FROM ${table}`).get().m) || 0; }
      catch (_) { continue; }

      const row = getSeq.get(table);
      const base = Math.max(maxId, row ? Number(row.seq) || 0 : 0);

      const next = nextOwnedBlockStart(db, base, bid);
      if (next.start == null) { exhausted.push(table); continue; }
      if (next.start === base) continue;                 // ما زال يملك نطاقه

      if (row) updSeq.run(next.start, table);
      else insSeq.run(table, next.start);
      moved++;
    }
    return moved;
  };

  const seeded = db.inTransaction ? run() : withTransaction(db, run);
  if (exhausted.length) {
    console.error(
      `[SYNC] ⛔ نطاقات المفاتيح خلصت للفرع ${bid} في: ${exhausted.join(', ')} — ` +
      'لازم تدخّل قبل أي كتابة جديدة'
    );
  }
  return { seeded, tables: tables.length, exhausted };
}

/**
 * يضمن أن العدّاد في نطاق مملوك — تُنادى عند الإقلاع وعند الربط.
 * البذر أولًا (ملكية ما هو مستخدم)، ثم الحجز.
 *
 * @returns {{seeded:number, tables:number, exhausted:string[], blocks:number}}
 */
function seedBranchIdRanges(db, branchId) {
  const seed = seedIdBlocks(db);
  const claimed = claimIdBlocks(db, branchId);
  return { ...claimed, blocks: seed.blocks };
}

module.exports = {
  BLOCK, MAX_BLOCK_INDEX, BRANCH_ID_BLOCK: BLOCK,
  hasBlockTable, ensureIdBlockTable, seedIdBlocks, ownerOfBlock, idBelongsToBranch,
  allocateBlock, nextOwnedBlockStart, claimIdBlocks, seedBranchIdRanges, blockOf, legacyOwner,
};
