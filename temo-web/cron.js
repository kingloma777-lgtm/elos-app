#!/usr/bin/env node
'use strict';
// Cron entry point. cPanel runs this every five minutes:
//   */5 * * * * /usr/local/bin/node /home/USER/temo-web/cron.js >> /home/USER/logs/temo-cron.log 2>&1
//
// It does the same work as POST /cron/tick, without HTTP, and exits. One short
// process, no daemon, no queue.
const db = require('./src/db');
const jobs = require('./src/jobs');

(async () => {
  try {
    const result = await jobs.tick('cron');
    console.log(JSON.stringify({ ok: true, ...result }));
    await db.pool.end();
    process.exit(0);
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    try {
      await db.pool.end();
    } catch {
      /* nothing useful to do */
    }
    process.exit(1);
  }
})();
