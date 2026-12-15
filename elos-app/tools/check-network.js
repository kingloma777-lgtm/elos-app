'use strict';

/**
 * بوابة الشبكة — تفشل إذا ظهر أي وصول للشبكة خارج مجلد net/.
 *
 * الممنوع: require لـ http/https/net/tls/dgram · fetch · WebSocket · XMLHttpRequest · axios.
 * المسموح: كل شيء داخل src/net/ — وهو المجلد الوحيد الذي يُسمح له بالاتصال،
 *          وفي هذه المرحلة هو فارغ عمدًا.
 *
 * الاستخدام:
 *   node tools/check-network.js [مجلد الفحص]
 * الخروج: 0 = نظيف · 1 = توجد مخالفات
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..', 'src'));
const ALLOWED_DIR = path.join(ROOT, 'net');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'tmp', 'data']);

/**
 * الشجرة المُستضافة — استثناء معلَن لا مخفي.
 *
 * `src/renderer` ليست كودنا: هي ريندررهم منسوخًا بايتًا ببايت (207 ملفًا،
 * بصماتها في tools/vendor-manifest.json وt70). ولا تصلح لفحص ثابت أصلًا:
 * فيها 42 ملفًا يحمل `http`، و`employees.js:4787` يحمّل من CDN،
 * و`js/license-screen.js:1211` ينادي `http://ip:port` في وضع العميل.
 * بوابة نصّية عليها كانت ستبقى حمراء إلى الأبد، أو تُشترى بحذف قواعد.
 *
 * الضمانة انتقلت إلى مكانها الصحيح: **وقت التشغيل**. كل طلب http/https/ws
 * يُلغى في `session.webRequest.onBeforeRequest` (main.js)، وورقة خطوط
 * Google وحدها تُعترض إلى القرص. t72 يُقلع التطبيق ويثبت أن لا طلب خرج،
 * وt74 يثبت أن كل `fetch` في الشجرة إلى `elos-db://` أو نسبي.
 */
const VENDORED_DIR = path.join(ROOT, 'renderer');

// ── الأنماط ───────────────────────────────────────────────────────
const RULES = [
  {
    id: 'require-core-net',
    re: /require\s*\(\s*['"](?:node:)?(?:http|https|net|tls|dgram|http2)['"]\s*\)/g,
    label: 'require لوحدة شبكية',
  },
  {
    id: 'import-core-net',
    re: /from\s+['"](?:node:)?(?:http|https|net|tls|dgram|http2)['"]/g,
    label: 'import لوحدة شبكية',
  },
  {
    id: 'fetch',
    re: /\bfetch\s*\(/g,
    label: 'fetch',
  },
  {
    id: 'websocket',
    re: /\bnew\s+WebSocket\b|\bWebSocket\s*\(/g,
    label: 'WebSocket',
  },
  {
    id: 'xhr',
    re: /\bXMLHttpRequest\b/g,
    label: 'XMLHttpRequest',
  },
  {
    id: 'axios',
    re: /require\s*\(\s*['"]axios['"]\s*\)|from\s+['"]axios['"]/g,
    label: 'axios',
  },
];

// ── جمع الملفات ───────────────────────────────────────────────────
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(p, out);
    } else if (/\.(js|cjs|mjs|ts|jsx|tsx|html)$/.test(e.name)) {
      out.push(p);
    }
  }
  return out;
}

const isAllowedIn = (rootDir, file) => {
  const rel = path.relative(rootDir, file);
  return rel === 'net' || rel.startsWith('net' + path.sep);
};

/** هل الملف داخل الشجرة المُستضافة؟ تُطبع في التقرير، ولا تُفحص. */
const isVendored = (file) => {
  const rel = path.relative(VENDORED_DIR, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * قناع الكود: مصفوفة بحجم الملف، true حيث الحرف كودٌ فعلي (لا تعليق ولا نص).
 * ضروري لأن شاهدًا مثل "db.js:3446 → require('http')" نصٌّ لا استدعاء —
 * وبوابة تُنبّه على شرح أسوأ من بوابة غائبة.
 */
function codeMask(src) {
  const mask = new Uint8Array(src.length);
  let i = 0;
  const n = src.length;
  // مكدّس للقوالب: عند ${ نعود للكود، وعند } نرجع للنص
  const stack = [];

  const mark = (from, to) => { for (let k = from; k < to && k < n; k++) mask[k] = 1; };

  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];

    if (c === '/' && c2 === '/') {
      let j = src.indexOf('\n', i);
      if (j < 0) j = n;
      i = j;
      continue;
    }
    if (c === '/' && c2 === '*') {
      let j = src.indexOf('*/', i + 2);
      i = j < 0 ? n : j + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === quote) { j++; break; }
        if (quote === '`' && src[j] === '$' && src[j + 1] === '{') {
          stack.push('tpl');
          j += 2;
          break;
        }
        j++;
      }
      i = j;
      continue;
    }
    if (c === '}' && stack.length && stack[stack.length - 1] === 'tpl') {
      stack.pop();
      // نكمل داخل القالب حتى نهايته
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === '`') { j++; break; }
        if (src[j] === '$' && src[j + 1] === '{') { stack.push('tpl'); j += 2; break; }
        j++;
      }
      i = j;
      continue;
    }

    mask[i] = 1;
    i++;
  }
  return mask;
}

function scan(rootDir = ROOT) {
  const all = walk(rootDir);
  const files = all.filter((f) => !isVendored(f));
  const violations = [];

  for (const file of files) {
    if (isAllowedIn(rootDir, file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const mask = codeMask(raw);
    const lineStarts = [0];
    for (let k = 0; k < raw.length; k++) if (raw[k] === '\n') lineStarts.push(k + 1);
    const lineOf = (idx) => {
      let lo = 0, hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1;
      }
      return lo + 1;
    };

    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      let m;
      while ((m = rule.re.exec(raw))) {
        const at = m.index;
        // مخالفة فقط لو كان موضع المطابقة كودًا فعليًا
        if (!mask[at]) continue;
        const ln = lineOf(at);
        violations.push({
          file: path.relative(path.join(__dirname, '..'), file).replace(/\\/g, '/'),
          line: ln,
          rule: rule.id,
          label: rule.label,
          snippet: raw.split(/\r?\n/)[ln - 1].trim().slice(0, 120),
        });
      }
    }
  }

  violations.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));
  return { files: files.length, vendored: all.length - files.length, violations };
}

function main() {
  const { files, vendored, violations } = scan();

  console.log('── بوابة الشبكة ──');
  console.log('  المجلد :', path.relative(path.join(__dirname, '..'), ROOT).replace(/\\/g, '/') || '.');
  console.log('  الملفات:', files);
  console.log('  المستثنى: net/');
  console.log(`  الشجرة المُستضافة (لا تُفحص، والضمانة وقت التشغيل): ${vendored} ملفًا`);

  if (violations.length === 0) {
    console.log('  ✔ لا يوجد أي وصول للشبكة خارج net/');
    process.exit(0);
  }

  console.log(`  ✖ ${violations.length} مخالفة:`);
  for (const v of violations) {
    console.log(`     · ${v.file}:${v.line}  [${v.label}]  ${v.snippet}`);
  }
  process.exit(1);
}

if (require.main === module) main();

module.exports = { scan, RULES, ALLOWED_DIR, ROOT, codeMask };
