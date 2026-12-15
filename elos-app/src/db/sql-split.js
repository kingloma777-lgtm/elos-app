'use strict';

/**
 * تقسيم ملف SQL إلى بيانات مفردة.
 * يحترم: النصوص المفردة/المزدوجة، الأقواس، تعليقات --، وأجسام BEGIN…END
 * داخل CREATE TRIGGER (حيث توجد فواصل منقوطة كثيرة لا تنهي البيان).
 */

function splitStatements(text) {
  const out = [];
  let buf = '';
  let depth = 0;
  let inStr = null;
  let inComment = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inComment) {
      buf += ch;
      if (ch === '\n') inComment = false;
      continue;
    }
    if (inStr) {
      buf += ch;
      if (ch === inStr) {
        if (text[i + 1] === inStr) { buf += text[i + 1]; i++; } else inStr = null;
      }
      continue;
    }
    if (ch === '-' && text[i + 1] === '-') { inComment = true; buf += ch; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; buf += ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;

    buf += ch;

    if (ch === ';' && depth === 0) {
      const isTrigger = /^\s*(?:--[^\n]*\n\s*)*CREATE\s+TRIGGER/i.test(buf);
      if (isTrigger) {
        // لا ننهي التريجر إلا عند سطر «END;» وحده — CASE…END لا ينتهي بسطر مستقل.
        const line = buf.slice(buf.lastIndexOf('\n') + 1).trim();
        if (!/^END;$/i.test(line)) continue;
      }
      out.push(buf);
      buf = '';
    }
  }
  if (buf.trim()) out.push(buf);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** يستبعد CREATE TABLE sqlite_sequence — SQLite ينشئه تلقائيًا ويرفض إنشاءه يدويًا */
function isSqliteInternal(stmt) {
  return /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`\[]?sqlite_sequence/i.test(stmt);
}

module.exports = { splitStatements, isSqliteInternal };
