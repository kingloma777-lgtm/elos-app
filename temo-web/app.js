'use strict';
// Passenger entry point. cPanel's "Setup Node.js App" loads this file as the
// application startup file and supplies the port through the environment.
//
// Keep this file tiny: it must work on Node 20+ with no build step, and the
// process must not fork, spawn a worker, or hold a timer.
const app = require('./src/app');
const config = require('./src/config');

const port = Number(process.env.PORT || config.port || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('[temo] invalid PORT, refusing to boot');
  process.exit(1);
}

const server = app.listen(port, () => {
  // Passenger captures stdout into the app's log file.
  console.log(
    `[temo] listening on ${port} · env=${config.env} · node=${process.version} · v${config.version}`
  );
});

server.on('error', (err) => {
  console.error('[temo] server error:', err.message);
  process.exit(1);
});
server.requestTimeout = 30000;
server.keepAliveTimeout = 5000;
server.headersTimeout = 10000;

// Shared hosting sends SIGTERM on restart; close cleanly so Passenger does not
// report a crashed app.
function shutdown(signal) {
  console.log(`[temo] ${signal} received, closing`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('unhandledRejection', (err) => console.error('[temo] unhandledRejection:', err && err.message));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = server;
