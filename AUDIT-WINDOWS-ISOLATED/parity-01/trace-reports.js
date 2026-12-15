'use strict';
/**
 * ELOS-PARITY-02 — ربط كل جدول تقرير بالمسارات التي تغذّيه.
 * قراءة فقط. يستخدم نفس منطق ربط العناصر.
 */

const fs = require('fs');
const path = require('path');
const R = 'D:/temo/elos-app/src/renderer';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

const html = fs.readFileSync(path.join(R, 'reports.html'), 'utf8');

// جداول التقرير: id + الأعمدة + أقرب عنوان سابق
const tables = [];
for (const m of html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)) {
  const id = (m[1].match(/\bid\s*=\s*"([^"]*)"/) || [])[1]
    || (m[2].match(/<tbody[^>]*\bid\s*=\s*"([^"]*)"/i) || [])[1]
    || '';
  const cols = [...m[2].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)]
    .map((h) => h[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const before = html.slice(0, m.index);
  const head = [...before.matchAll(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/gi)].pop();
  const title = head ? head[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  tables.push({ id, title, columns: cols.length, colNames: cols.slice(0, 8), line: html.slice(0, m.index).split('\n').length });
}

// سكربتات التقارير
const scripts = fs.readdirSync(R).filter((f) => /^reports.*\.js$/.test(f)).concat(['js/invoice-edit.js', 'general-accounts.js', 'vat-report.js', 'tax-estimator.js']);
const sources = scripts.map((f) => ({ file: f, text: fs.readFileSync(path.join(R, f), 'utf8') }));

function matchBrace(text, open) {
  let d = 0; let q = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (q) { if (ch === '\\') { i += 1; continue; } if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { q = ch; continue; }
    if (ch === '{') d += 1; else if (ch === '}') { d -= 1; if (d === 0) return i; }
  }
  return -1;
}
function enclosing(text, idx) {
  const before = text.slice(0, idx);
  const m = [...before.matchAll(/(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*)?\(/g)].pop();
  return m ? (m[1] || m[2]) : '';
}
function bodyOf(text, name) {
  for (const re of [new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`, 'g'), new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(?:async\\s*)?(?:function\\s*)?\\(`, 'g')]) {
    const m = re.exec(text);
    if (!m) continue;
    const b = text.indexOf('{', m.index);
    const e = matchBrace(text, b);
    if (e > 0) return text.slice(b, e + 1);
  }
  return '';
}

const rows = [];
for (const t of tables) {
  if (!t.id) { rows.push({ ...t, handler: '', routes: [] }); continue; }
  let handler = '';
  let file = '';
  for (const s of sources) {
    if (s.text.includes(`getElementById('${t.id}')`) || s.text.includes(`'#${t.id}'`) || s.text.includes(`"#${t.id}"`)) {
      const at = Math.min(
        ...[`getElementById('${t.id}')`, `'#${t.id}'`, `"#${t.id}"`]
          .map((n) => (s.text.includes(n) ? s.text.indexOf(n) : Infinity)),
      );
      handler = enclosing(s.text, at);
      file = s.file;
      if (handler) break;
    }
  }
  let body = handler ? bodyOf(fs.readFileSync(path.join(R, file), 'utf8'), handler) : '';
  let routes = [];
  const collect = (txt) => {
    const out = [];
    for (const m of txt.matchAll(/fetch\s*\(\s*(['"`])elos-db:\/\/([^'"`]*)\1/g)) {
      const tail = txt.slice(m.index, m.index + 400);
      const mm = tail.match(/method\s*:\s*['"`]([A-Za-z]+)['"`]/);
      out.push(`${mm ? mm[1].toUpperCase() : 'GET'} ${m[2]}`);
    }
    for (const m of txt.matchAll(/\bapi\s*\.\s*(get|post|put|delete)\s*\(\s*(['"`])([^'"`]*)\2/g)) {
      out.push(`${m[1].toUpperCase()} ${m[3]}`);
    }
    return out;
  };
  routes = collect(body);
  // الدالة ترسم فقط؛ الجالب هو من يناديها. نصعد مستوى واحدًا.
  if (!routes.length && handler) {
    for (const src of sources) {
      const re = new RegExp(`\\b${handler}\\s*\\(`, 'g');
      for (const m of src.text.matchAll(re)) {
        const fn = enclosing(src.text, m.index);
        if (!fn || fn === handler) continue;
        const b = bodyOf(src.text, fn);
        const r = collect(b);
        if (r.length) { routes = r; body = b; file = src.file; handler = `${handler} ← ${fn}`; break; }
      }
      if (routes.length) break;
    }
  }
  const _unused = [];
  for (const m of body.matchAll(/fetch\s*\(\s*(['"`])elos-db:\/\/([^'"`]*)\1/g)) {
    const tail = body.slice(m.index, m.index + 400);
    const mm = tail.match(/method\s*:\s*['"`]([A-Za-z]+)['"`]/);
    routes.push(`${mm ? mm[1].toUpperCase() : 'GET'} ${m[2]}`);
  }
  rows.push({ ...t, file, handler, routes: [...new Set(routes)] });
}

fs.writeFileSync(path.join(OUT, 'report-tables.json'), JSON.stringify({ count: rows.length, tables: rows }, null, 2));
console.log('جداول في reports.html:', rows.length);
for (const r of rows) console.log(`  ${String(r.columns).padStart(3)} عمود | ${(r.id || '(بلا id)').padEnd(26)} | ${r.handler || '—'} | ${r.routes.join(', ') || '—'}`);
