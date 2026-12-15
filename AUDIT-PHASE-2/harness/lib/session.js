'use strict';
/**
 * Prepares an isolated data dir for the rebuilt app: schema + one admin user +
 * one session, all through the project's own modules (src/db, src/main/auth).
 *
 * Only the temp dir is written. The project tree is untouched.
 * The session id is what the app's own `--capture-login` entry would inject.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const APP = 'D:/temo/elos-app';

function prepare({ user = 'AUDITOR', password = 'AuditPass123!', role = 'admin' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p2-ui-'));
  const data = path.join(root, 'data');
  const userDir = path.join(root, 'user');
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });

  const dbDir = path.join(data, 'db');
  fs.mkdirSync(dbDir, { recursive: true });
  const { AppDatabase } = require(path.join(APP, 'src/db'));
  const { createAuth } = require(path.join(APP, 'src/main/auth'));

  const appDb = new AppDatabase({ dbPath: path.join(dbDir, 'elos.db'), metaPath: path.join(dbDir, 'elos.meta.db') });
  appDb.open();
  const auth = createAuth({ app: appDb });
  auth.provision();
  const created = auth.createUser({ username: user, password, fullName: 'Auditor', role });
  const session = auth.createSession(created.id);
  appDb.close();

  return { root, data, userDir, sessionId: session.id, userId: created.id, username: user };
}

module.exports = { prepare };
