'use strict';

/**
 * t-TEMP — حرّاس تنظيف المجلدات المؤقتة (helpers.js).
 *
 * يعمل في عملية ابن معزولة بـELOS_TEST_TMP خاص، فلا يمسّ tmp/ الحقيقي
 * ولا يعتمد على حالة التشغيل الجاري. يثبّت: الكنس يحذف elos-* القديم
 * فقط، ويُبقي الحديث وغير المملوك والروابط، وcleanup() يرفض أي مسار
 * خارج tmp/elos-*، وtempDir() يفرض بادئة elos- القابلة للكنس.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

test('t-TEMP — الكنس والحارس يحذفان المملوك القديم فقط', () => {
  fs.mkdirSync(path.join(__dirname, '..', 'tmp'), { recursive: true });
  const sandbox = fs.mkdtempSync(path.join(__dirname, '..', 'tmp', 'elos-tempfix-'));
  try {
    const child = `
      'use strict';
      const fs = require('fs');
      const path = require('path');
      const root = process.env.ELOS_TEST_TMP;
      const old = new Date(Date.now() - 20 * 60 * 1000);
      const mk = (name, when, file) => {
        const dir = path.join(root, name);
        fs.mkdirSync(dir, { recursive: true });
        if (file) fs.writeFileSync(path.join(dir, file), 'x');
        if (file) fs.utimesSync(path.join(dir, file), when, when);
        fs.utimesSync(dir, when, when);
        return dir;
      };
      mk('elos-old-aaa', old, 'elos.db');            // قديم مملوك: يُحذف
      mk('elos-young-bbb', new Date(), 'elos.db');   // حديث: يبقى
      mk('keep-me', old, 'data.txt');                // غير مملوك: يبقى
      fs.writeFileSync(path.join(root, 'elos-file'), 'x'); // ملف لا مجلد: يبقى
      fs.utimesSync(path.join(root, 'elos-file'), old, old);
      // أب قديم وابن حديث (كتابة متداخلة جارية): يبقى
      const nested = mk('elos-nested-ccc', old, 'elos.db');
      const now = new Date();
      fs.utimesSync(path.join(nested, 'elos.db'), now, now);
      fs.utimesSync(nested, old, old);
      // رابط رمزي باسم مملوك يشير لخارج الجذر: لا يُتبع ولا يُحذف هدفه
      const outside = root + '-outside-target';
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
      let linkMade = true;
      try { fs.symlinkSync(outside, path.join(root, 'elos-link-ddd'), 'junction'); }
      catch (_) { linkMade = false; }

      const { tempDir, cleanup, sweepStale } = require(process.argv[1]);
      sweepStale();
      const weird = tempDir('weird-prefix-');
      const result = {
        oldGone: !fs.existsSync(path.join(root, 'elos-old-aaa')),
        youngKept: fs.existsSync(path.join(root, 'elos-young-bbb')),
        unownedKept: fs.existsSync(path.join(root, 'keep-me')),
        fileKept: fs.existsSync(path.join(root, 'elos-file')),
        nestedKept: fs.existsSync(nested),
        linkMade,
        linkTargetKept: fs.existsSync(path.join(outside, 'keep.txt')),
        weirdPrefixed: path.basename(weird).startsWith('elos-weird-prefix-'),
        cleanupOwned: cleanup(weird) === true && !fs.existsSync(weird),
        cleanupRefusesOutside: cleanup(outside) === false
          && fs.existsSync(path.join(outside, 'keep.txt')),
        cleanupRefusesUnowned: cleanup(path.join(root, 'keep-me')) === false
          && fs.existsSync(path.join(root, 'keep-me')),
      };
      console.log(JSON.stringify(result));
    `;
    const res = spawnSync(process.execPath, ['-e', child, path.join(__dirname, 'helpers.js')], {
      encoding: 'utf8',
      env: { ...process.env, ELOS_TEST_TMP: sandbox },
    });
    assert.strictEqual(res.status, 0, res.stderr);
    const r = JSON.parse(res.stdout.trim().split('\n').pop());
    assert.strictEqual(r.oldGone, true, 'old owned dir swept');
    assert.strictEqual(r.youngKept, true, 'young dir kept');
    assert.strictEqual(r.unownedKept, true, 'non-elos dir kept');
    assert.strictEqual(r.fileKept, true, 'elos-* file kept');
    assert.strictEqual(r.nestedKept, true, 'dir with young child kept');
    if (r.linkMade) assert.strictEqual(r.linkTargetKept, true, 'symlink target kept');
    assert.strictEqual(r.weirdPrefixed, true, 'tempDir forces elos- prefix');
    assert.strictEqual(r.cleanupOwned, true, 'cleanup removes owned dir');
    assert.strictEqual(r.cleanupRefusesOutside, true, 'cleanup refuses outside path');
    assert.strictEqual(r.cleanupRefusesUnowned, true, 'cleanup refuses non-elos dir');
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    fs.rmSync(sandbox + '-outside-target',
      { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
