'use strict';

/**
 * بذر حسابات المرحلة 13 في قاعدة التطوير.
 *
 * لا يكتب صفًّا بيده: يستعمل `createAuth` نفسها، فالتجزئة والملح والدور
 * تمرّ بنفس المسار الذي يمرّ به الدخول. وإن وُجد المستخدم لا يُلمس — لا
 * إعادة تعيين كلمة مرور صامتة.
 *
 * التشغيل: `node tools/seed-phase13.js [--data <dir>]`
 */

const path = require('path');
const { AppDatabase } = require('../src/db');
const { createAuth, seedDemoUsers, DEMO_USERS } = require('../src/main/auth');

function dataDir() {
  const i = process.argv.indexOf('--data');
  if (i >= 0) return process.argv[i + 1];
  return process.env.ELOS_DATA_DIR || path.join(__dirname, '..', 'data');
}

function main() {
  const base = path.join(dataDir(), 'db');
  const app = new AppDatabase({
    dbPath: path.join(base, 'elos.db'),
    metaPath: path.join(base, 'elos.meta.db'),
  });
  app.open();

  try {
    const auth = createAuth({ app });
    auth.provision();

    const roles = auth.roles().map((r) => r.name);
    const made = seedDemoUsers(auth);
    const users = DEMO_USERS.map((u) => {
      const row = auth.findUser(u.username);
      return { username: u.username, role: row ? row.role_name : null, branchId: row ? row.branch_id : null };
    });

    process.stdout.write(JSON.stringify({
      db: path.join(base, 'elos.db'),
      roles,
      created: made,
      users,
      sessions: app.db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get().n,
    }, null, 2) + '\n');
  } finally {
    try { app.close(); } catch (_e) { /* مقبض Windows */ }
  }
}

if (require.main === module) main();

module.exports = { dataDir };
