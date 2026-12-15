// ═══════════════════════════════════════════════════════════════════
// 📋 تقرير الاستيراد من Excel/CSV — صفحة المخازن (warehouses.html)
// ═══════════════════════════════════════════════════════════════════
// نفس شكل وأسباب تقرير استيراد الأجهزة في inventory.html (showDeviceImportReport):
// ملخص (اتضاف / اتخطّى / ماتضافش) + الأسباب متجمّعة + تحميل «الصفوف اللي مادخلتش»
// بنفس أعمدة الملف وعمود السبب في الآخر. استيراد المخازن كان بيقول «تم استيراد N»
// من غير ما يقول إيه اللي مادخلش وليه (والأجهزة كانت مابتدخلش أصلاً).
//
//   ElosImportReport.show({
//     kind: 'devices' | 'items',        // الأجهزة بتتجمّع بأسباب الـIMEI
//     unit: 'جهاز' | 'صنف' | 'أصل',
//     total, added,
//     errors:   [{ row, name, code, error, status?, network?, raw }],  // رد السيرفر
//     fileDups: [{ row, name, code, raw }],                             // متكرر في نفس الملف
//     header:   صف العناوين بتاع الملف,
//     onClose:  () => {}
//   })
(function (root) {
  'use strict';

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const REASONS = {
    devices: [
      { key: 'in_stock', icon: '♻️', title: 'موجود في المخزون قبل كده', tone: 'warning',
        hint: 'الـIMEI متسجل على جهاز في المخزون — غالباً الملف ده (أو جزء منه) اتستورد قبل كده. لو هو نفس الجهاز مش محتاج تعمل حاجة.',
        test: e => /موجود بالفعل في المخزون/.test(e.error) },
      { key: 'file_dup', icon: '📑', title: 'متكرر في نفس الملف', tone: 'warning',
        hint: 'نفس الـIMEI في أكتر من صف في الملف — دخل أول صف بس واتخطّى الباقي.' },
      { key: 'imei_same', icon: '🔁', title: 'IMEI 1 هو نفسه IMEI 2', tone: 'danger',
        hint: 'العمودين فيهم نفس الرقم — شيل التاني أو صحّحه.', test: e => /متطابقين/.test(e.error) },
      { key: 'missing', icon: '✏️', title: 'بيانات ناقصة', tone: 'danger',
        hint: 'نوع الجهاز (Device Type) والموديل (Model) مطلوبين في كل صف.', test: e => /مطلوب/.test(e.error) },
      { key: 'barcode', icon: '🏷️', title: 'الباركود مستخدم قبل كده', tone: 'danger',
        hint: 'الباركود اللي في الملف متسجل على جهاز تاني — سيبه فاضي والبرنامج يعمل واحد.', test: e => /الباركود/.test(e.error) },
      { key: 'busy', icon: '⏳', title: 'السيرفر كان مشغول', tone: 'danger',
        hint: 'السيرفر رفض من كتر الطلبات — استورد الملف اللي هيتحمّل من هنا تاني.', test: e => e.status === 429 || /Too many requests/i.test(e.error) },
      { key: 'network', icon: '📡', title: 'مشكلة اتصال', tone: 'danger',
        hint: 'الطلب ماوصلش للسيرفر — اتأكد من الشبكة وجرّب الصفوف دي تاني.', test: e => !!e.network },
      { key: 'other', icon: '❗', title: 'أسباب تانية', tone: 'danger', hint: 'السبب مكتوب جنب كل صف.', test: () => true },
    ],
    items: [
      { key: 'barcode', icon: '🏷️', title: 'الباركود مستخدم قبل كده', tone: 'warning',
        hint: 'الباركود اللي في الملف متسجل على صنف تاني — غالباً الصنف ده اتستورد قبل كده. لو صنف جديد سيب الباركود فاضي والبرنامج يعمل واحد.',
        test: e => /الباركود/.test(e.error) },
      { key: 'missing', icon: '✏️', title: 'بيانات ناقصة', tone: 'danger',
        hint: 'الاسم (أول عمود) مطلوب في كل صف.', test: e => /مطلوب/.test(e.error) },
      { key: 'busy', icon: '⏳', title: 'السيرفر كان مشغول', tone: 'danger',
        hint: 'السيرفر رفض من كتر الطلبات — استورد الملف اللي هيتحمّل من هنا تاني.', test: e => e.status === 429 || /Too many requests/i.test(e.error) },
      { key: 'network', icon: '📡', title: 'مشكلة اتصال', tone: 'danger',
        hint: 'الطلب ماوصلش للسيرفر — اتأكد من الشبكة وجرّب الصفوف دي تاني.', test: e => !!e.network },
      { key: 'other', icon: '❗', title: 'أسباب تانية', tone: 'danger', hint: 'السبب مكتوب جنب كل صف.', test: () => true },
    ],
  };

  /** التجميع والأرقام من غير DOM — tests/import-report.test.js */
  function summarize({ kind, total, added, errors, fileDups }) {
    const groups = (REASONS[kind] || REASONS.items).map(r => Object.assign({}, r, { items: [] }));
    const byKey = Object.fromEntries(groups.map(g => [g.key, g]));
    const dupGroup = byKey.file_dup || byKey.other;
    (fileDups || []).forEach(d => dupGroup.items.push(Object.assign({}, d, { error: d.error || 'متكرر في الملف' })));
    (errors || []).forEach(e => {
      const g = groups.find(x => x.key !== 'file_dup' && x.test && x.test(e));
      g.items.push(e);
    });
    const skipped = groups.filter(g => g.tone === 'warning').reduce((n, g) => n + g.items.length, 0);
    const failed = groups.filter(g => g.tone === 'danger').reduce((n, g) => n + g.items.length, 0);
    const notImported = groups.flatMap(g => g.items.map(it => Object.assign({}, it, { reason: g.title })));
    return { groups, skipped, failed, notImported, total: Number(total) || 0, added: Number(added) || 0 };
  }

  /** ملف اللي مادخلش = نفس أعمدة الملف + عمود السبب — يتصلّح ويتستورد تاني */
  function rejectsCsv(header, notImported) {
    const q = v => { const t = String(v == null ? '' : v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const width = (header || []).length;
    return [[...(header || []), 'سبب عدم الاستيراد'].map(q).join(',')]
      .concat(notImported.slice().sort((a, b) => a.row - b.row).map(it => {
        const raw = Array.from({ length: width }, (_, k) => ((it.raw || [])[k] != null ? (it.raw || [])[k] : ''));
        return [...raw, it.reason + (it.reason === 'أسباب تانية' ? ': ' + (it.error || '') : '')].map(q).join(',');
      })).join('\n');
  }

  function show(opts) {
    const o = opts || {};
    const kind = o.kind === 'devices' ? 'devices' : 'items';
    const unit = o.unit || (kind === 'devices' ? 'جهاز' : 'صنف');
    const s = summarize(Object.assign({}, o, { kind }));
    const fmtN = n => Number(n || 0).toLocaleString('en-US');
    const head = s.failed ? (s.added ? '⚠️ الاستيراد خلص مع شوية مشاكل' : `❌ مفيش ${unit} اتضاف`)
      : (s.added ? '✅ الاستيراد خلص' : `ℹ️ مفيش ${unit} جديد`);
    const lead = !s.added && s.skipped && !s.failed
      ? 'كل اللي في الملف موجود أصلاً — غالباً الملف ده اتستورد قبل كده.'
      : `من ${fmtN(s.total)} صف في الملف${o.target ? ` → «${esc(o.target)}»` : ''}`;
    const card = (label, n, color, bg) => `<div style="flex:1;min-width:110px;padding:12px;border-radius:12px;background:${bg};border:1px solid var(--border, var(--border-color));text-align:center;">
        <div style="font-size:24px;font-weight:800;color:${color};">${fmtN(n)}</div><div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">${label}</div></div>`;
    const SHOW = 200;
    const codeTitle = kind === 'devices' ? 'IMEI' : 'الباركود';
    const section = g => {
      if (!g.items.length) return '';
      const color = g.tone === 'warning' ? 'var(--warning)' : 'var(--danger)';
      const cell = 'padding:6px 8px;border-top:1px solid var(--border, var(--border-color));';
      const rows = g.items.slice(0, SHOW).map(it => `<tr>
          <td style="${cell}white-space:nowrap;">${esc(it.row)}</td>
          <td style="${cell}">${esc(it.name || '—')}</td>
          <td style="${cell}font-family:monospace;direction:ltr;text-align:right;">${esc(it.code || '—')}</td>
          ${g.key === 'other' ? `<td style="${cell}color:var(--text-secondary);">${esc(it.error || '')}</td>` : ''}
        </tr>`).join('');
      return `<details data-reason="${g.key}" style="margin-top:10px;border:1px solid var(--border, var(--border-color));border-inline-start:4px solid ${color};border-radius:10px;background:var(--bg-secondary);">
        <summary style="cursor:pointer;padding:10px 12px;font-weight:700;color:var(--text-primary);">
          ${g.icon} ${g.title} <span data-count style="color:${color};">(${fmtN(g.items.length)})</span>
          <div style="font-weight:400;font-size:12px;color:var(--text-secondary);margin-top:4px;">${g.hint}</div>
        </summary>
        <div style="max-height:220px;overflow:auto;padding:0 12px 10px;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;color:var(--text-primary);">
            <thead><tr style="color:var(--text-secondary);text-align:right;"><th style="padding:6px 8px;">صف</th><th style="padding:6px 8px;">${kind === 'devices' ? 'الموديل' : 'الاسم'}</th><th style="padding:6px 8px;">${codeTitle}</th>${g.key === 'other' ? '<th style="padding:6px 8px;">السبب</th>' : ''}</tr></thead>
            <tbody>${rows}</tbody>
          </table>
          ${g.items.length > SHOW ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:6px;">+ ${fmtN(g.items.length - SHOW)} صف تاني — كلهم في ملف «الصفوف اللي مادخلتش».</div>` : ''}
        </div></details>`;
    };

    document.getElementById('importReport')?.remove();
    const ov = document.createElement('div');
    ov.id = 'importReport';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px;';
    ov.innerHTML = `<div role="dialog" aria-modal="true" style="width:min(720px,100%);max-height:90vh;display:flex;flex-direction:column;background:var(--bg-tertiary, #fff);color:var(--text-primary);border:1px solid var(--border, var(--border-color));border-radius:16px;box-shadow:0 20px 50px rgba(0,0,0,.35);direction:rtl;">
        <div style="padding:16px 18px 8px;"><div data-head style="font-size:18px;font-weight:800;">${head}</div><div style="font-size:13px;color:var(--text-secondary);margin-top:4px;">${lead}</div></div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;padding:8px 18px;">
          ${card('اتضاف', s.added, 'var(--success)', 'rgba(34,197,94,.08)')}
          ${card('اتخطّى (موجود)', s.skipped, 'var(--warning)', 'rgba(245,158,11,.08)')}
          ${card('ماتضافش', s.failed, 'var(--danger)', 'rgba(239,68,68,.08)')}
        </div>
        <div style="overflow:auto;padding:0 18px 8px;flex:1;">${s.groups.map(section).join('')}</div>
        <div style="display:flex;gap:8px;justify-content:flex-start;flex-wrap:wrap;padding:12px 18px;border-top:1px solid var(--border, var(--border-color));">
          <button type="button" id="irOk" style="padding:9px 22px;border-radius:10px;border:0;background:var(--accent, var(--primary));color:#fff;font-weight:700;cursor:pointer;">تمام</button>
          ${s.notImported.length ? `<button type="button" id="irCsv" style="padding:9px 16px;border-radius:10px;border:1px solid var(--border, var(--border-color));background:var(--bg-secondary);color:var(--text-primary);cursor:pointer;">📥 تحميل الصفوف اللي مادخلتش (${fmtN(s.notImported.length)})</button>` : ''}
        </div></div>`;
    document.body.appendChild(ov);

    const close = () => { ov.remove(); if (typeof o.onClose === 'function') o.onClose(s); };
    ov.querySelector('#irOk').onclick = close;
    ov.addEventListener('click', e => { if (e.target === ov) close(); });
    root.__lastImportRejectsCsv = rejectsCsv(o.header, s.notImported);
    const csvBtn = ov.querySelector('#irCsv');
    if (csvBtn) csvBtn.onclick = () => {
      const blob = new Blob(['﻿' + root.__lastImportRejectsCsv], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'الصفوف_اللي_مادخلتش.csv';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    };
    ov.querySelector('#irOk').focus();
    return s;
  }

  const api = { show, summarize, rejectsCsv, REASONS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.ElosImportReport = api;
})(typeof window !== 'undefined' ? window : null);

