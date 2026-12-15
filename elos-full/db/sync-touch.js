// db/sync-touch.js
// ═══════════════════════════════════════════════════════════════════
// 🖐️ «الصفوف الملموسة» للمزامنة — P1 (docs/v5/P1-sync-accuracy-design.md 3.3–3.6)
// ═══════════════════════════════════════════════════════════════════
// الرفع التزايدي بيبص على created_at — فأي تعديل/حذف في المكان على جدول فلوس
// مالوش updated_at (توريد، درج، سداد مورد، شفت، بيعة اتغيّر بايعها…) ماكانش
// بيوصل غير في الـ full sync، وأي مرتجع على يوم أقدم من 7 أيام ماكانش بيوصل
// ملخص اليوم بتاعه أبداً (F3/F9).
//
// هنا triggers محلية بس (مفيش ALTER على أي جدول):
//   • sync_touch: صف لكل تعديل/حذف (وإدخال بتاريخ قديم) → دوال الرفع بتضيف
//     `OR id IN (SELECT local_id FROM sync_touch …)` فالتعديل يوصل الدورة الجاية.
//     client_id/supplier_id/ticket_id = الطرف اللي رصيده اتأثر (حتى بعد الحذف).
//   • sync_touched_days: الأيام **الأقدم من T−2** اللي ملخصها اتغيّر (الأيام
//     T..T−2 بتتحسب كل دورة أصلاً) → syncDailyStats بيعيد حسابها.
//   • sync_skipped_rows: الصفوف اللي البروكسي رفضها (F10) — مسجّلة بالاسم ومحاولة تاني.
//   • sync_kpis_local: آخر صف sync_kpis اتحسب لكل فرع (الحقيقة المحلية للمطابقة).
//
// الجداول دي **محلية**: مش في BRANCH_OWNED_TABLES ولا مزامنة الفروع، فحرّاس
// الملكية مالهمش دعوة بيها. الـtriggers AFTER ومابتعدّلش الجدول الأصلي.
// ═══════════════════════════════════════════════════════════════════

'use strict';

// الجداول اللي تعديلها بيغيّر رقم فلوس على الموبايل (القائمة في 3.3)
const TOUCH_TABLES = Object.freeze([
  'sales', 'accessory_movements', 'repair_parts_pos_sales', 'repair_payments', 'repair_tickets',
  'repair_ticket_parts', 'safe_transactions', 'cash_ledger', 'purchases', 'purchase_invoices',
  'supplier_transactions', 'shift_closings', 'money_transfers', 'devices', 'client_payment_allocations',
  'inventory_cost_changes', 'employee_attendance', 'suppliers',
]);

// 🌿 «اللمس عند السحب» (SPEC-fix-branch-pull-upload-gap.md): جداول بترتفع تزايدي
// بالتاريخ ومالهاش triggers هنا. صف فرعي بيتعدّل على جهاز تاني (الإدارة غالباً)
// بيوصلني بمزامنة الفروع بتاريخه الأصلي — لو أقدم من آخر رفع عندي ماحدش بيرفعه.
// فـ applyRemote (db/sync-engine.js) بيسجّل له صف sync_touch، ودالة الرفع بتلقطه.
// أسماء **محلية** (جملة FROM في دالة الرفع). ممنوع تتحط في TOUCH_TABLES أو يتعملها
// triggers: التعديل المحلي بيحرّك التاريخ أصلاً، والـtriggers هتكتب sync_touched_days كمان.
const PULL_TOUCH_TABLES = Object.freeze([
  'client_adjustments', 'employees', 'payment_wallets', 'accessories', 'repair_parts',
  'repair_day_closings', 'repair_shift_closings', 'installment_plans', 'installment_payments',
  'user_shifts', 'safe_month_closings',
]);

// أعمدة الأيام: أي عمود منهم موجود بيعلّم يومه (قبل وبعد التعديل)
const DAY_COLUMNS = ['created_at', 'returned_at', 'delivered_at', 'closed_at', 'updated_at', 'date'];
// updated_at بيتعلّم يومه في الأجهزة بس (التالف بيتحسب بيوم آخر تعديل — computeProfitStatement)
const UPDATED_AT_DAY_TABLES = new Set(['devices']);

// v2 (مراجعة Fable M2): repair_payments/repair_ticket_parts بياخدوا فرعهم من التذكرة الأب
const TRIGGER_VERSION = 'v2';
// جداول تفاصيل الصيانة: الفرع الحقيقي = فرع التذكرة (ختم الصف نفسه ممكن يكون 0/قديم)
const PARENT_TICKET_TABLES = new Set(['repair_payments', 'repair_ticket_parts']);
const OLD_ENOUGH = "date('now','localtime','-2 days')";

function ensureSyncTouchTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_touch (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      table_name TEXT NOT NULL,
      local_id INTEGER NOT NULL,
      op TEXT NOT NULL,
      day TEXT,
      branch_id INTEGER,
      client_id INTEGER,
      supplier_id INTEGER,
      ticket_id INTEGER,
      touched_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_sync_touch_tbl ON sync_touch(table_name, touched_at);
    CREATE INDEX IF NOT EXISTS idx_sync_touch_at ON sync_touch(touched_at);
    CREATE TABLE IF NOT EXISTS sync_touched_days (
      branch_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      touched_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      PRIMARY KEY (branch_id, day)
    );
    CREATE TABLE IF NOT EXISTS sync_skipped_rows (
      table_name TEXT NOT NULL,
      local_id INTEGER NOT NULL,
      error TEXT,
      first_seen_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      last_attempt_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 1,
      resolved_at TEXT,
      PRIMARY KEY (table_name, local_id)
    );
    CREATE TABLE IF NOT EXISTS sync_kpis_local (
      branch_id INTEGER PRIMARY KEY,
      row_json TEXT NOT NULL,
      row_hash TEXT,
      computed_at TEXT NOT NULL,
      uploaded_at TEXT
    );
  `);
}

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

/** تعبير الطرف (عميل/مورد/تذكرة) من صف NEW/OLD — أو NULL */
function partyExpr(table, cols, ref, kind) {
  const has = (c) => cols.includes(c);
  if (kind === 'client') {
    if (table === 'clients') return `${ref}.id`;
    if (table === 'safe_transactions') return `CASE WHEN ${ref}.reference_type IN ('client_payment','client_payout') THEN ${ref}.reference_id END`;
    if (table === 'cash_ledger') return `CASE WHEN ${ref}.ref LIKE 'client_payment_%' THEN CAST(substr(${ref}.ref, 16) AS INTEGER) END`;
    if (table === 'repair_payments' || table === 'repair_ticket_parts') return `(SELECT rt.client_id FROM repair_tickets rt WHERE rt.id = ${ref}.ticket_id)`;
    return has('client_id') ? `${ref}.client_id` : 'NULL';
  }
  if (kind === 'supplier') {
    if (table === 'suppliers') return `${ref}.id`;
    if (table === 'cash_ledger') return `CASE WHEN ${ref}.ref LIKE 'supplier_payment_%' THEN CAST(substr(${ref}.ref, 18) AS INTEGER) END`;
    return has('supplier_id') ? `${ref}.supplier_id` : 'NULL';
  }
  // ticket
  if (table === 'repair_tickets') return `${ref}.id`;
  return has('ticket_id') ? `${ref}.ticket_id` : 'NULL';
}

/** SELECTs للأيام اللي الصف ده بيأثر عليها (لـ sync_touched_days) */
function daySelects(table, cols, refs) {
  const parts = [];
  for (const ref of refs) {
    for (const c of DAY_COLUMNS) {
      if (!cols.includes(c)) continue;
      if (c === 'updated_at' && !UPDATED_AT_DAY_TABLES.has(table)) continue;
      parts.push(`SELECT date(${ref}.${c}) AS d`);
    }
    // الصيانة: تكلفة القطع ونصيب التذكرة بيتحسبوا على أيام **تحصيلها**
    if (table === 'repair_tickets' || table === 'repair_ticket_parts') {
      const tid = table === 'repair_tickets' ? `${ref}.id` : `${ref}.ticket_id`;
      parts.push(`SELECT date(rpx.created_at) AS d FROM repair_payments rpx WHERE rpx.ticket_id = ${tid}`);
    }
  }
  return parts.join(' UNION ');
}

function branchExpr(cols, ref, table) {
  if (PARENT_TICKET_TABLES.has(table) && cols.includes('ticket_id')) {
    const parent = `(SELECT rtb.branch_id FROM repair_tickets rtb WHERE rtb.id = ${ref}.ticket_id)`;
    return cols.includes('branch_id')
      ? `COALESCE(${parent}, NULLIF(${ref}.branch_id, 0), 0)`
      : `COALESCE(${parent}, 0)`;
  }
  return cols.includes('branch_id') ? `COALESCE(${ref}.branch_id, 0)` : '0';
}

/** الفروع اللي يومها بيتعلّم (لجداول الصيانة: فرع التذكرة + ختم الصف لو مختلف — زيادة إعادة حساب أرخص من يوم ناقص) */
function branchSelects(cols, ref, table) {
  const main = `SELECT ${branchExpr(cols, ref, table)} AS b`;
  if (PARENT_TICKET_TABLES.has(table) && cols.includes('branch_id')) {
    return `${main} UNION SELECT COALESCE(${ref}.branch_id, 0) WHERE COALESCE(${ref}.branch_id, 0) <> 0`;
  }
  return main;
}

function triggerSql(table, cols, op) {
  const name = `trg_sync_touch_${TRIGGER_VERSION}_${op.toLowerCase()}_${table}`;
  const evt = op === 'I' ? 'INSERT' : op === 'U' ? 'UPDATE' : 'DELETE';
  const ref = op === 'D' ? 'OLD' : 'NEW';
  const refs = op === 'U' ? ['NEW', 'OLD'] : [ref];
  const days = daySelects(table, cols, refs);
  const firstDay = cols.includes('created_at') ? `date(${ref}.created_at)` : (cols.includes('closed_at') ? `date(${ref}.closed_at)` : 'NULL');
  // الإدخال: بس لو بتاريخ قديم (الصف الجديد بتاريخه الحالي بيلقطه created_at > lastSync أصلاً)
  const when = op === 'I'
    ? (cols.includes('created_at') ? `WHEN NEW.created_at < datetime('now','localtime','-10 minutes')` : null)
    : '';
  if (when === null) return null;
  const touchRow = `INSERT INTO sync_touch (table_name, local_id, op, day, branch_id, client_id, supplier_id, ticket_id)
      VALUES (${q(table)}, ${ref}.id, '${op}', ${firstDay}, ${branchExpr(cols, ref, table)},
              ${partyExpr(table, cols, ref, 'client')}, ${partyExpr(table, cols, ref, 'supplier')}, ${partyExpr(table, cols, ref, 'ticket')});`;
  const dayRows = days ? `
      INSERT INTO sync_touched_days (branch_id, day, done, touched_at)
      SELECT bb.b, dd.d, 0, datetime('now','localtime') FROM (${days}) dd, (${branchSelects(cols, ref, table)}) bb
      WHERE dd.d IS NOT NULL AND dd.d < ${OLD_ENOUGH}
      ON CONFLICT(branch_id, day) DO UPDATE SET done = 0, touched_at = excluded.touched_at;` : '';
  return { name, sql: `CREATE TRIGGER ${name} AFTER ${evt} ON ${table} ${when}
    BEGIN
      ${touchRow}
      ${dayRows}
    END;` };
}

/** الجداول + الـtriggers. idempotent: الـtrigger الموجود بنفس الإصدار مابيتعادش. */
function ensureSyncTouch(db) {
  ensureSyncTouchTables(db);
  const all = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_sync_touch_%'").all().map(r => r.name);
  const current = `trg_sync_touch_${TRIGGER_VERSION}_`;
  const existing = new Set(all.filter(n => n.startsWith(current)));
  let made = 0;
  db.transaction(() => {
    // إصدار أقدم من الـtriggers → يتشال (وإلا كل تعديل بيتسجّل مرتين بمنطقين مختلفين)
    for (const n of all) if (!n.startsWith(current)) db.exec(`DROP TRIGGER IF EXISTS "${n.replace(/"/g, '')}"`);
    for (const t of TOUCH_TABLES) {
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      if (!cols.length || !cols.includes('id')) continue;
      for (const op of ['I', 'U', 'D']) {
        const tr = triggerSql(t, cols, op);
        if (!tr || existing.has(tr.name)) continue;
        db.exec(tr.sql);
        made++;
      }
    }
  })();
  return made;
}

/** صيانة: سجل اللمس أقدم من 14 يوم مالوش لازمة (الـcursor بيتقدّم كل دورة) */
function pruneSyncTouch(db) {
  try {
    db.prepare("DELETE FROM sync_touch WHERE touched_at < datetime('now','localtime','-14 days')").run();
    db.prepare("DELETE FROM sync_touched_days WHERE done = 1 AND touched_at < datetime('now','localtime','-14 days')").run();
    db.prepare("DELETE FROM sync_skipped_rows WHERE resolved_at IS NOT NULL AND resolved_at < datetime('now','localtime','-30 days')").run();
  } catch (_) { /* قاعدة قبل الترقية */ }
}

module.exports = { TOUCH_TABLES, PULL_TOUCH_TABLES, ensureSyncTouch, ensureSyncTouchTables, pruneSyncTouch, TRIGGER_VERSION };

