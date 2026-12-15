'use strict';
/**
 * ELOS-FULL-PARITY-01 — جرد عناصر الواجهة لكل شاشة.
 * قراءة فقط. يستخرج من HTML نفسه: الأزرار · الحقول · القوائم · الجداول
 * وأعمدتها · النوافذ المنبثقة · التبويبات · الفلاتر.
 *
 * هذا ما يطلبه البريف في §3.1: عناصر الشاشة، لا اسم الملف.
 */

const fs = require('fs');
const path = require('path');

const R = 'D:/temo/elos-app/src/renderer';
const OUT = 'D:/temo/AUDIT-WINDOWS-ISOLATED/parity-01';

const strip = (s) => String(s)
  .replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i'));
  return m ? m[1].trim() : '';
};

function analyse(file) {
  const p = path.join(R, file);
  const html = fs.readFileSync(p, 'utf8');

  // ── الأزرار ──
  const buttons = [];
  for (const m of html.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/gi)) {
    const tag = m[0].slice(0, m[0].indexOf('>') + 1);
    const label = strip(m[1]).slice(0, 40)
      || attr(tag, 'title') || attr(tag, 'aria-label') || attr(tag, 'id') || '(بلا نص)';
    buttons.push({
      label,
      id: attr(tag, 'id'),
      cls: attr(tag, 'class').slice(0, 40),
      disabled: /\bdisabled\b/i.test(tag),
    });
  }

  // ── الحقول ──
  const inputs = [];
  for (const m of html.matchAll(/<(input|textarea|select)\b[^>]*>/gi)) {
    const tag = m[0];
    inputs.push({
      kind: m[1].toLowerCase(),
      type: attr(tag, 'type') || (m[1].toLowerCase() === 'select' ? 'select' : ''),
      id: attr(tag, 'id'),
      name: attr(tag, 'name'),
      placeholder: attr(tag, 'placeholder'),
      required: /\brequired\b/i.test(tag),
    });
  }

  // ── خيارات القوائم ──
  const selects = [];
  for (const m of html.matchAll(/<select\b[^>]*>([\s\S]*?)<\/select>/gi)) {
    const tag = m[0].slice(0, m[0].indexOf('>') + 1);
    const opts = [...m[1].matchAll(/<option\b[^>]*>([\s\S]*?)<\/option>/gi)]
      .map((o) => strip(o[1])).filter(Boolean);
    selects.push({ id: attr(tag, 'id'), count: opts.length, sample: opts.slice(0, 5) });
  }

  // ── الجداول وأعمدتها ──
  const tables = [];
  for (const m of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const tag = m[0].slice(0, m[0].indexOf('>') + 1);
    const heads = [...m[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)]
      .map((h) => strip(h[1])).filter(Boolean);
    tables.push({ id: attr(tag, 'id'), cls: attr(tag, 'class').slice(0, 30), columns: heads });
  }

  // ── النوافذ المنبثقة ──
  const modals = [];
  for (const m of html.matchAll(/<div\b[^>]*class="[^"]*(?:modal|dialog|overlay|popup)[^"]*"[^>]*>/gi)) {
    const tag = m[0];
    modals.push({ id: attr(tag, 'id'), cls: attr(tag, 'class').slice(0, 50) });
  }

  // ── التبويبات ──
  const tabs = [];
  for (const m of html.matchAll(/<[a-z]+\b[^>]*class="[^"]*\btab\b[^"]*"[^>]*>([\s\S]*?)<\/[a-z]+>/gi)) {
    const t = strip(m[1]);
    if (t && t.length < 40) tabs.push(t);
  }

  // ── الفلاتر (عناصر تحمل data-filter أو class فيه filter) ──
  const filters = [...html.matchAll(/data-filter="([^"]*)"/gi)].map((m) => m[1]).slice(0, 20);

  return {
    file,
    buttons: buttons.length,
    inputs: inputs.length,
    selects: selects.length,
    tables: tables.length,
    tableColumns: tables.reduce((a, t) => a + t.columns.length, 0),
    modals: modals.length,
    tabs: [...new Set(tabs)].length,
    filters: filters.length,
    detail: { buttons, inputs, selects, tables, modals, tabLabels: [...new Set(tabs)], filters },
  };
}

const files = [];
for (const dir of [R, path.join(R, 'pages')]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.html')) files.push(dir === R ? f : `pages/${f}`);
  }
}

const all = files.map(analyse).filter((s) => s.buttons + s.inputs + s.tables + s.modals > 0);
all.sort((a, b) => (b.buttons + b.inputs + b.tableColumns) - (a.buttons + a.inputs + a.tableColumns));

const totals = all.reduce((a, s) => ({
  buttons: a.buttons + s.buttons,
  inputs: a.inputs + s.inputs,
  selects: a.selects + s.selects,
  tables: a.tables + s.tables,
  columns: a.columns + s.tableColumns,
  modals: a.modals + s.modals,
  tabs: a.tabs + s.tabs,
}), { buttons: 0, inputs: 0, selects: 0, tables: 0, columns: 0, modals: 0, tabs: 0 });

fs.writeFileSync(path.join(OUT, 'elements.json'), JSON.stringify({ totals, screens: all }, null, 2));

console.log('شاشات فيها عناصر:', all.length);
console.log('الإجمالي:', JSON.stringify(totals));
console.log('');
console.log('شاشة | أزرار | حقول | قوائم | جداول | أعمدة | نوافذ | تبويبات');
console.log(all.slice(0, 22).map((s) =>
  `  ${s.file.padEnd(26)} ${String(s.buttons).padStart(3)} | ${String(s.inputs).padStart(3)} | ${String(s.selects).padStart(2)} | ${String(s.tables).padStart(2)} | ${String(s.tableColumns).padStart(3)} | ${String(s.modals).padStart(2)} | ${s.tabs}`
).join('\n'));
