'use strict';
/**
 * Phase 1 — isolated snapshots of both databases.
 *
 * Never touches the source files: opens read-only and uses SQLite's online
 * backup API (better-sqlite3 `.backup()`), which reads through the WAL and
 * produces a consistent single-file copy.
 */
const fs = require('fs');
const path = require('path');

const Database = require('D:/ELOS_Data/node_modules/better-sqlite3');

const AUDIT = 'D:/temo/AUDIT';
const OUT = path.join(AUDIT, 'evidence', 'db');

const SOURCES = [
  { key: 'original', file: 'D:/ELOS_Data/elos.db' },
  { key: 'new', file: 'D:/temo/elos-app/data/db/elos.db' },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const s of SOURCES) {
    const dest = path.join(OUT, `${s.key}.snapshot.db`);
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    const db = new Database(s.file, { readonly: true, fileMustExist: true });
    const pageCount = db.pragma('page_count', { simple: true });
    const tables = db.prepare("select count(*) c from sqlite_master where type='table'").get().c;
    await db.backup(dest);
    db.close();
    const st = fs.statSync(dest);
    const check = new Database(dest, { readonly: true });
    const integrity = check.pragma('integrity_check', { simple: true });
    const tables2 = check.prepare("select count(*) c from sqlite_master where type='table'").get().c;
    check.close();
    console.log(JSON.stringify({
      key: s.key, source: s.file, sourcePages: pageCount, sourceTables: tables,
      snapshot: dest, bytes: st.size, tables: tables2, integrity,
    }));
  }
})().catch((e) => { console.error(e); process.exit(1); });
