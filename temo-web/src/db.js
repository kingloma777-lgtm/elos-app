'use strict';
// One connection pool, no ORM. Shared hosting gives us a small process and a
// small connection budget, so the pool is deliberately tiny.
const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  connectionLimit: config.db.connectionLimit,
  waitForConnections: true,
  // Bounded queue + connect timeout: fail fast with a retryable error
  // instead of unbounded in-memory queueing collapse under sync bursts
  // (hundreds of branches aligning on the 5-minute timer).
  queueLimit: 200,
  connectTimeout: 10000,
  timezone: 'Z',
  charset: 'utf8mb4_unicode_ci',
  supportBigNumbers: true,
  // DATETIME comes back as a JS Date in UTC, which is what every formatter wants.
  dateStrings: false,
});

// Pool exhaustion is overload, not a server bug: surface it as a retryable
// 503 with a stable code so routes answer honestly (and do not log a full
// stack per rejected request, which amplifies the overload it reports).
function mapPoolError(err) {
  if (err && /queue limit reached/i.test(String(err.message || ''))) {
    const overloaded = new Error('الخدمة مشغولة دلوقتي. جرّب تاني بعد شوية.');
    overloaded.status = 503;
    overloaded.code = 'OVERLOADED';
    overloaded.retryable = true;
    overloaded.message_ar = overloaded.message;
    return overloaded;
  }
  return err;
}

async function q(sql, params = []) {
  try {
    const [rows] = await pool.query(sql, params);
    return normalise(rows);
  } catch (err) {
    throw mapPoolError(err);
  }
}

// ---------------------------------------------------------------------------
// JSON columns are a portability trap, and this is the one place it is handled.
//
// MySQL 8 has a native JSON type and the driver hands back a parsed object.
// MariaDB 11 has no such type: `JSON` is an alias for LONGTEXT, so the very same
// query hands back a *string*. Any code doing `row.detail.something` therefore
// works on MySQL and silently yields `undefined` on the host.
//
// Found exactly that way: two tests passed locally and failed on MariaDB 11.4.
// Normalising here means no caller ever has to know which engine answered.
// ---------------------------------------------------------------------------
const JSON_COLUMNS = new Set(['detail']);

function normalise(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const column of JSON_COLUMNS) {
      const value = row[column];
      if (typeof value !== 'string') continue; // already an object (MySQL) or null
      const first = value.trimStart()[0];
      if (first !== '{' && first !== '[') continue;
      try {
        row[column] = JSON.parse(value);
      } catch (_err) {
        // Leave it as text rather than throwing: a malformed audit detail must
        // not make the diagnostics page fail to render.
      }
    }
  }
  return rows;
}

async function one(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0] || null;
}

async function all(sql, params = []) {
  return q(sql, params);
}

// A transaction helper: either everything lands or nothing does.
async function tx(fn) {
  let conn;
  try {
    conn = await pool.getConnection();
  } catch (err) {
    throw mapPoolError(err);
  }
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {
      /* rollback failure must not mask the original error */
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function ping() {
  const row = await one('SELECT 1 AS ok');
  return row && row.ok === 1;
}

module.exports = { pool, q, one, all, tx, ping, mapPoolError };
