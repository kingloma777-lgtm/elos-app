'use strict';

/**
 * Official 4.3.1 schema package: Migrations 204, 206, 207 + hardened
 * Migration 73 (stranded repair_payments_new rescue). Migration 205 lives
 * in ./index.js (ensureRepairPartsArchive, batch 9) and is adopted as-is.
 *
 * Semantics mirror the reference exactly:
 *  - every step is failure-isolated: a throw is recorded in the returned
 *    failures list and boot continues (reference: recordMigrationFailure);
 *  - M204 clears terminal WhatsApp receipt_html on EVERY boot and VACUUMs
 *    only when freelist >= 50 MB and >= 25% of pages;
 *  - M206/M207 are CREATE IF NOT EXISTS only (0 existing rows changed),
 *    including the photo_names / hold_ref guard ALTERs and the one-time
 *    rebuild of a pre-'part' store_listings CHECK variant;
 *  - store tables are local-only (not branch-owned, not synced) and the
 *    13 store* settings keys are code-side defaults — no seed rows here;
 *  - tech_notify_outbox is NOT created here: the reference creates it
 *    lazily on first enqueue/flush (see src/main/tech-notify-outbox.js).
 */

function tableExists(db, name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
// The rebuild's node:sqlite wrapper has no better-sqlite3-style
// db.transaction(); run fn in one transaction (savepoint if nested).
function tx(db, fn) {
  const nested = db.inTransaction === true;
  db.exec(nested ? 'SAVEPOINT b11_schema' : 'BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec(nested ? 'RELEASE b11_schema' : 'COMMIT');
    return r;
  } catch (e) {
    try { db.exec(nested ? 'ROLLBACK TO b11_schema' : 'ROLLBACK'); } catch (_) { /* ignore */ }
    if (nested) { try { db.exec('RELEASE b11_schema'); } catch (_) { /* ignore */ } }
    throw e;
  }
}
function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

/* ── Migration 204: clear old WhatsApp receipt images ─────────────────── */
function migration204(db) {
  let cleared = 0;
  if (tableExists(db, 'whatsapp_send_queue')) {
    cleared += db.prepare(
      "UPDATE whatsapp_send_queue SET receipt_html = NULL WHERE receipt_html IS NOT NULL AND status IN ('sent','bad_phone')"
    ).run().changes;
  }
  if (tableExists(db, 'whatsapp_inbound_pending')) {
    cleared += db.prepare(
      "UPDATE whatsapp_inbound_pending SET receipt_html = NULL WHERE receipt_html IS NOT NULL AND status IN ('expired','queued')"
    ).run().changes;
  }
  // Guard is on the freelist itself, not on "cleared something now": if the
  // VACUUM failed once, the next boot retries; after success freelist is 0.
  const pageSize = Number(db.pragma('page_size', { simple: true })) || 4096;
  const pages = Number(db.pragma('page_count', { simple: true })) || 0;
  const free = Number(db.pragma('freelist_count', { simple: true })) || 0;
  const freeMb = Math.round((free * pageSize) / 1048576);
  let vacuumed = false;
  if (freeMb >= 50 && free * 4 >= pages) {
    try {
      db.exec('VACUUM');
      vacuumed = true;
    } catch (vErr) {
      console.error('[DB] VACUUM after whatsapp receipt cleanup failed:', vErr.message);
    }
  }
  return { cleared, freeMb, vacuumed };
}

/* ── Migration 206: store listing tables + cleanup triggers ───────────── */
function ensureStoreSchema(db) {
  const names = ['store_listings', 'store_listing_photos', 'store_branch_info'];
  const before = new Set(names.filter((n) => tableExists(db, n)));
  const LISTINGS_DDL = (name) => `CREATE TABLE IF NOT EXISTS ${name} (
    kind TEXT NOT NULL CHECK(kind IN ('sku','device','accessory','part')),
    item_key TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0,
    store_price REAL,
    description TEXT,
    photo_count INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (kind, item_key)
  )`;
  db.exec(LISTINGS_DDL('store_listings'));
  db.exec(`CREATE TABLE IF NOT EXISTS store_listing_photos (
    kind TEXT NOT NULL,
    item_key TEXT NOT NULL,
    attachments TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (kind, item_key)
  )`);
  // photo_names is deliberately NOT in the CREATE: added by ALTER on first
  // boot (fresh DBs too), exactly like the reference.
  if (!columnsOf(db, 'store_listings').has('photo_names')) {
    db.exec('ALTER TABLE store_listings ADD COLUMN photo_names TEXT');
  }
  // Pre-'part' CHECK variant (pre-release store build): rebuild once with
  // the same rows in one transaction; store triggers pointing at it are
  // dropped first and recreated below.
  const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='store_listings'").get();
  if (ddl && !/'part'/.test(ddl.sql)) {
    const prevLegacy = db.pragma('legacy_alter_table', { simple: true });
    db.pragma('legacy_alter_table = ON');
    try {
      tx(db, () => {
        for (const t of ['trg_store_device_deleted', 'trg_store_accessory_deleted', 'trg_store_device_left_stock']) {
          db.exec(`DROP TRIGGER IF EXISTS ${t}`);
        }
        db.exec('DROP TABLE IF EXISTS store_listings_new');
        db.exec(LISTINGS_DDL('store_listings_new'));
        db.exec('ALTER TABLE store_listings_new ADD COLUMN photo_names TEXT');
        const cols = 'kind, item_key, published, store_price, description, photo_count, updated_by, created_at, updated_at, photo_names';
        db.exec(`INSERT INTO store_listings_new (${cols}) SELECT ${cols} FROM store_listings`);
        db.exec('DROP TABLE store_listings');
        db.exec('ALTER TABLE store_listings_new RENAME TO store_listings');
      });
    } finally {
      db.pragma(`legacy_alter_table = ${prevLegacy ? 'ON' : 'OFF'}`);
    }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS store_branch_info (
    branch_id INTEGER PRIMARY KEY,
    visible INTEGER NOT NULL DEFAULT 1,
    address TEXT,
    hours TEXT,
    whatsapp TEXT,
    map_url TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_store_listings_published ON store_listings(kind, published)');

  // Hard-deleting a device/accessory/part removes its listing + photos
  // (sku listings have no single row to delete).
  const triggers = [];
  const cleanup = [
    ['devices', 'device', 'trg_store_device_deleted'],
    ['accessories', 'accessory', 'trg_store_accessory_deleted'],
    ['repair_parts', 'part', 'trg_store_part_deleted'],
  ];
  for (const [tbl, kind, trg] of cleanup) {
    if (!tableExists(db, tbl)) continue;
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trg)) triggers.push(trg);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${trg}
      AFTER DELETE ON ${tbl}
      BEGIN
        DELETE FROM store_listing_photos WHERE kind = '${kind}' AND item_key = CAST(OLD.id AS TEXT);
        DELETE FROM store_listings WHERE kind = '${kind}' AND item_key = CAST(OLD.id AS TEXT);
      END`);
  }
  // A used device leaving stock (sold/returned/scrapped/archived) loses its
  // listing + photos; if it returns to stock it is re-listed only by the
  // owner's decision, never automatically.
  if (tableExists(db, 'devices')) {
    const trg = 'trg_store_device_left_stock';
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name=?").get(trg)) triggers.push(trg);
    db.exec(`CREATE TRIGGER IF NOT EXISTS ${trg}
      AFTER UPDATE OF status ON devices
      WHEN NEW.status NOT IN ('in_stock', 'reserved') AND OLD.status IN ('in_stock', 'reserved')
      BEGIN
        DELETE FROM store_listing_photos WHERE kind = 'device' AND item_key = CAST(NEW.id AS TEXT);
        DELETE FROM store_listings WHERE kind = 'device' AND item_key = CAST(NEW.id AS TEXT);
      END`);
  }
  return { tables: names.filter((n) => !before.has(n)), triggers };
}

/* ── Migration 207: store reservation requests ────────────────────────── */
function ensureStoreRequestsSchema(db) {
  const existed = tableExists(db, 'store_requests');
  db.exec(`CREATE TABLE IF NOT EXISTS store_requests (
    id              TEXT PRIMARY KEY,
    code            TEXT NOT NULL,
    branch_id       INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK(kind IN ('sku','device','accessory')),
    item_key        TEXT NOT NULL,
    item_title      TEXT,
    item_price      REAL,
    customer_name   TEXT NOT NULL,
    customer_phone  TEXT NOT NULL,
    note            TEXT,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','expired')),
    status_reason   TEXT,
    created_at      TEXT,
    expires_at      TEXT,
    received_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    decided_at      TEXT,
    decided_by      INTEGER,
    decided_by_name TEXT,
    decision_note   TEXT,
    held_invoice_id INTEGER,
    hold_number     TEXT,
    hold_ref        TEXT,
    hold_expires_at TEXT,
    push_pending    INTEGER NOT NULL DEFAULT 0,
    push_error      TEXT,
    pushed_at       TEXT,
    updated_at      TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  // hold_ref guard ALTER for pre-release DBs (it is in the CREATE above).
  if (!columnsOf(db, 'store_requests').has('hold_ref')) {
    db.exec('ALTER TABLE store_requests ADD COLUMN hold_ref TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_store_requests_status ON store_requests(branch_id, status, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_store_requests_push ON store_requests(push_pending) WHERE push_pending = 1');
  db.exec('CREATE INDEX IF NOT EXISTS idx_store_requests_held ON store_requests(held_invoice_id) WHERE held_invoice_id IS NOT NULL');
  return { created: !existed };
}

/* ── Migration 73 (hardened): stranded repair_payments_new rescue ─────── */
function migration73(db) {
  const readLive = () =>
    db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='repair_payments'").get();
  // RENAME normally re-validates every trigger in the DB (touch triggers on
  // repair_tickets read repair_payments while it is dropped); legacy mode
  // renames without that validation.
  const renameNew = () => {
    const prev = db.pragma('legacy_alter_table', { simple: true });
    db.pragma('legacy_alter_table = ON');
    try { db.exec('ALTER TABLE repair_payments_new RENAME TO repair_payments'); }
    finally { db.pragma(`legacy_alter_table = ${prev ? 'ON' : 'OFF'}`); }
  };
  let rescued = 0;
  if (tableExists(db, 'repair_payments_new')) {
    const strandedRows = db.prepare('SELECT COUNT(*) AS n FROM repair_payments_new').get().n;
    const liveRows = readLive() ? db.prepare('SELECT COUNT(*) AS n FROM repair_payments').get().n : 0;
    if (liveRows === 0) {
      tx(db, () => {
        db.exec('DROP TABLE IF EXISTS repair_payments');
        renameNew();
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_repair_payments_ticket_id ON repair_payments(ticket_id);
          CREATE INDEX IF NOT EXISTS idx_repair_payments_created_at ON repair_payments(created_at);
        `);
      });
      rescued = strandedRows;
    } else if (strandedRows === 0) {
      db.exec('DROP TABLE repair_payments_new');
    } else {
      // Both tables hold money rows — no safe automatic choice. Throwing is
      // caught by the caller, recorded, and boot continues with this one
      // migration failed; nothing is deleted.
      throw new Error(
        `repair_payments_new has ${strandedRows} rows and repair_payments has ${liveRows} — needs support`
      );
    }
  }
  // Deferred-method rebuild: guard is on the thing actually removed (a CHECK
  // on method), so it runs once and never again; copy uses computed columns
  // so later-added columns (branch_id) survive. Copy+drop+rename is one
  // transaction: any failure leaves the original table in place.
  const live = readLive();
  const liveSql = (live && live.sql) || '';
  let rebuilt = false;
  if (/CHECK\s*\(\s*method/i.test(liveSql)) {
    const BASE_COLS = ['id', 'ticket_id', 'kind', 'amount', 'method', 'wallet_type',
      'wallet_id', 'note', 'created_by', 'created_at'];
    const extra = db.prepare('PRAGMA table_info(repair_payments)').all()
      .filter((c) => !BASE_COLS.includes(c.name));
    db.exec(`
      CREATE TABLE IF NOT EXISTS repair_payments_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL,
        kind TEXT CHECK(kind IN ('deposit','partial','final','refund')) NOT NULL DEFAULT 'partial',
        amount REAL NOT NULL,
        method TEXT DEFAULT 'cash',
        wallet_type TEXT,
        wallet_id INTEGER,
        note TEXT,
        created_by TEXT,
        created_at TEXT DEFAULT (datetime('now','localtime')),
        FOREIGN KEY(ticket_id) REFERENCES repair_tickets(id) ON DELETE CASCADE
      );
    `);
    for (const c of extra) {
      const nn = c.notnull ? ' NOT NULL' : '';
      const dflt = c.dflt_value != null ? ` DEFAULT ${c.dflt_value}` : '';
      db.exec(`ALTER TABLE repair_payments_new ADD COLUMN ${c.name} ${c.type || 'TEXT'}${nn}${dflt}`);
    }
    const cols = BASE_COLS.concat(extra.map((c) => c.name)).join(', ');
    tx(db, () => {
      db.exec(`
        INSERT INTO repair_payments_new (${cols}) SELECT ${cols} FROM repair_payments;
        DROP TABLE repair_payments;
      `);
      renameNew();
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_repair_payments_ticket_id ON repair_payments(ticket_id);
        CREATE INDEX IF NOT EXISTS idx_repair_payments_created_at ON repair_payments(created_at);
      `);
    });
    rebuilt = true;
  }
  return { rescued, rebuilt };
}

/**
 * Run the whole 4.3.1 schema package in reference order (M73 rescue first —
 * later steps assume repair_payments exists — then M204, M205 via the
 * injected ensure, M206, M207). Each step failure-isolated.
 * @returns {{failures: Array<{migration:string,error:string}>, results: object}}
 */
function runSchemaPackage431(db, { ensureRepairPartsArchive } = {}) {
  const failures = [];
  const results = {};
  const step = (name, fn) => {
    try { results[name] = fn(); }
    catch (e) {
      failures.push({ migration: name, error: e.message });
      console.error(`[DB] Migration ${name} error:`, e.message);
    }
  };
  step('73', () => migration73(db));
  step('204', () => migration204(db));
  if (ensureRepairPartsArchive) step('205', () => ensureRepairPartsArchive(db));
  step('206', () => ensureStoreSchema(db));
  step('207', () => ensureStoreRequestsSchema(db));
  return { failures, results };
}

module.exports = {
  migration73,
  migration204,
  ensureStoreSchema,
  ensureStoreRequestsSchema,
  runSchemaPackage431,
};
