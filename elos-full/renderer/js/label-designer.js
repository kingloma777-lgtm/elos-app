/**
 * label-designer.js — مصمّم ملصق المنتجات (إعدادات ← طابعة الباركود والملصقات).
 *
 * الترتيب بالصفوف مش x/y حر: كل صف فيه لحد 4 عناصر جنب بعض، والمستخدم بيسحب
 * العنصر بين الصفوف (HTML5 drag&drop) أو بيستخدم أزرار ↑↓←→ للمس.
 * الحالة هنا بس؛ الحفظ بيمشي من saveAllSettings في settings.js (المفتاح labelLayout،
 * نص JSON أو '' = الملصق القديم) والتحميل بيعدّي على ElosLabelDesigner.init().
 */
(function () {
  'use strict';

  const BS = () => window.BarcodeService;
  const MAX_ROWS = 8, MAX_CELLS = 4;

  const SAMPLES = {
    device: { id: 7, type: 'Apple', model: 'iPhone 13', storage: '128GB', color: 'Blue', condition: 'used', battery_health: 88, battery_cycles: 320, short_code: '100123', expected_price: 25000 },
    accessory: { id: 3, name: 'جراب سيليكون', short_code: '500001', sale_price: 150 },
    // قطع الغيار بتتطبع كـ«إكسسوار» والاسم «الفئة | القطعة» (repair-parts.js)
    part: { id: 5, name: 'شاشات | شاشة Samsung A54 أصلي', category: 'شاشات', short_code: '700045', price: 1600 }
  };
  // نوع الطباعة لكل عيّنة (القطعة = accessory زي ما بتتطبع فعلاً)
  const SAMPLE_TYPE = { device: 'device', accessory: 'accessory', part: 'accessory' };

  const state = {
    enabled: false,
    layout: null,          // { w, h, rows:[{line, cells:[{el,fs,b,al,box,h}]}] }
    sel: null,             // مرجع الخلية المختارة
    sample: 'device',
    customSize: false,     // اختار «مقاس مخصص» حتى لو الأرقام لسه مطابقة لمقاس جاهز
    drag: null
  };
  let root = null, saveTimer = null, styleDone = false;

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const toast = (m, t) => { try { (window.showToast || (() => {}))(m, t || 'info'); } catch (_) {} };

  function h(tag, attrs, kids) {
    const e = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    (kids || []).forEach(c => c && e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return e;
  }

  function injectStyle() {
    if (styleDone) return; styleDone = true;
    const s = document.createElement('style');
    // ألوان من متغيرات الصفحة عشان الداكن والفاتح يشتغلوا
    s.textContent = `
.ld-card{margin-top:14px;padding:14px;border:1px solid var(--border);border-radius:12px;background:var(--bg-tertiary)}
.ld-card h4{margin:0 0 4px;font-size:15px;color:var(--text-primary)}
.ld-hint{font-size:12px;color:var(--text-secondary);margin-bottom:10px}
.ld-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}
.ld-chip-btn,.ld-btn{border:1px solid var(--border);background:var(--bg-primary);color:var(--text-primary);border-radius:8px;padding:5px 10px;font-size:12px;cursor:pointer;font-family:inherit}
.ld-chip-btn.on{border-color:var(--accent);background:var(--accent);color:#fff}
.ld-btn:hover{border-color:var(--accent)}
.ld-btn.danger{color:var(--danger)}
.ld-small{width:70px!important;padding:5px 8px!important}
.ld-body{display:flex;flex-direction:column;gap:12px}
.ld-rowbox label,.ld-props label{width:auto!important;margin:0!important;display:inline-flex!important;align-items:center;gap:4px;white-space:nowrap}
.ld-rowbox input[type=checkbox],.ld-props input[type=checkbox]{width:auto!important;height:auto!important;margin:0}
.ld-stage-wrap{background:var(--bg-primary);border:1px dashed var(--border);border-radius:10px;padding:12px;display:flex;flex-direction:column;align-items:center;gap:6px;overflow:auto}
.ld-sticker{background:#fff;color:#000;box-shadow:0 1px 6px rgba(0,0,0,.35);position:relative;direction:ltr;flex:none}
.ld-sticker>*{transform:scale(2);transform-origin:top left}
.ld-cap{font-size:12px;color:var(--text-secondary)}
.ld-warn{color:var(--danger);font-size:12px;font-weight:600}
.ld-rows{display:flex;flex-direction:column;gap:6px}
.ld-rowbox{display:flex;align-items:center;gap:6px;padding:5px;border:1px solid var(--border);border-radius:8px;background:var(--bg-primary)}
.ld-rowbox.over{border-color:var(--accent);background:rgba(99,102,241,.12)}
.ld-handle{cursor:grab;color:var(--text-secondary);font-size:16px;padding:0 4px;user-select:none}
.ld-cells{flex:1;display:flex;gap:5px;flex-wrap:wrap;min-height:30px;align-items:center}
.ld-chip{display:inline-flex;align-items:center;gap:4px;padding:4px 8px;border-radius:7px;border:1px solid var(--border);background:var(--bg-tertiary);color:var(--text-primary);font-size:12px;cursor:grab;user-select:none}
.ld-chip.sel{border-color:var(--accent);box-shadow:0 0 0 2px rgba(99,102,241,.35)}
.ld-chip.over{outline:2px solid var(--accent)}
.ld-x{cursor:pointer;color:var(--danger);font-weight:700;padding:0 2px}
.ld-drop{border:1px dashed var(--border);border-radius:8px;padding:8px;text-align:center;font-size:12px;color:var(--text-secondary);margin-top:6px}
.ld-drop.over{border-color:var(--accent);color:var(--accent)}
.ld-props{margin-top:10px;padding:10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-primary)}
.ld-props label{font-size:12px;color:var(--text-secondary);display:inline-flex;align-items:center;gap:4px}
`;
    document.head.appendChild(s);
  }

  // ── الحفظ ────────────────────────────────────────────
  function currentValue() {
    if (!state.enabled || !state.layout) return '';
    const n = BS().normalizeLabelLayout(state.layout);
    return n ? JSON.stringify(n) : '';
  }
  // الحفظ التلقائي وقت التعديل بيبعت labelLayout لوحده (الراوت بيحدّث المفتاح ده بس) —
  // saveAllSettings كانت بتعيد كل الإعدادات + سجل مراجعة + تحديث الشل مع كل سحبة.
  async function saveLayoutOnly() {
    const v = currentValue();
    try {
      const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
      s.labelLayout = v;
      localStorage.setItem('appSettings', JSON.stringify(s));
    } catch (_) {}
    try {
      await fetch('elos-db://settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labelLayout: v }) });
    } catch (_) { /* الـlocalStorage اتحفظ — والحفظ الكامل الجاي هيبعته */ }
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; saveLayoutOnly(); }, 600);
  }
  async function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const f = window.saveAllSettings || (typeof saveAllSettings === 'function' ? saveAllSettings : null);
    if (f) await f();
  }

  // ── منطق الصفوف ──────────────────────────────────────
  function newCell(el) {
    return { el, fs: 9, b: false, al: 'center', box: false, h: 26 };
  }
  function prune() { state.layout.rows = state.layout.rows.filter(r => r.cells.length); }
  function locate(cell) {
    const rows = state.layout.rows;
    for (let r = 0; r < rows.length; r++) { const c = rows[r].cells.indexOf(cell); if (c >= 0) return { r, c }; }
    return null;
  }
  function usedEls() { return new Set(state.layout.rows.flatMap(r => r.cells.map(c => c.el))); }

  // نقل خلية (موجودة أو جديدة من البالتة) لصف/مكان — row=null يعني صف جديد
  function placeCell(cell, targetRow, idx, newRowAt) {
    const rows = state.layout.rows;
    const src = locate(cell);
    const srcRow = src ? rows[src.r] : null;
    if (targetRow && targetRow !== srcRow && targetRow.cells.length >= MAX_CELLS) { toast('الصف ممتلي (أقصى حد 4 عناصر)', 'error'); return false; }
    if (!targetRow && rows.length >= MAX_ROWS && !(srcRow && srcRow.cells.length === 1)) { toast('أقصى حد 8 صفوف', 'error'); return false; }
    if (src) {
      srcRow.cells.splice(src.c, 1);
      if (srcRow === targetRow && src.c < idx) idx--;
    }
    if (!targetRow) {
      targetRow = { line: false, cells: [] };
      // مكان الصف الجديد بالمرجع مش بالرقم عشان حذف الصف الفاضي مايزحزحوش
      const before = newRowAt;
      const at = before == null ? rows.length : rows.indexOf(before);
      rows.splice(at < 0 ? rows.length : at, 0, targetRow);
      idx = 0;
    }
    targetRow.cells.splice(Math.max(0, Math.min(idx, targetRow.cells.length)), 0, cell);
    prune();
    state.sel = cell;
    return true;
  }
  function moveRow(row, toIdx) {
    const rows = state.layout.rows;
    const from = rows.indexOf(row);
    if (from < 0) return;
    rows.splice(from, 1);
    rows.splice(Math.max(0, Math.min(toIdx > from ? toIdx - 1 : toIdx, rows.length)), 0, row);
  }

  function changed(full) {
    if (full) renderEditor();
    renderPreview();
    scheduleSave();
  }

  // ── المعاينة ─────────────────────────────────────────
  function renderPreview() {
    const wrap = root && root.querySelector('.ld-stage-wrap');
    if (!wrap) return;
    wrap.textContent = '';
    const L = state.layout && BS().normalizeLabelLayout(state.layout);
    if (!L) { wrap.appendChild(h('div', { class: 'ld-cap', text: 'ضيف عنصر عشان تظهر المعاينة' })); return; }
    let lab;
    try {
      lab = BS().renderLabelHTML({ ...SAMPLES[state.sample] }, { labelProfile: 'FULL', type: SAMPLE_TYPE[state.sample] || 'device', layout: L, showPrice: true, showShopName: true });
    } catch (e) { wrap.appendChild(h('div', { class: 'ld-warn', text: 'تعذّر رسم المعاينة' })); return; }
    const st = h('div', { class: 'ld-sticker' });
    st.appendChild(lab);
    wrap.appendChild(st);
    const warn = h('div', { class: 'ld-warn', style: 'display:none', text: '⚠️ فيه عناصر طالعة برّه الملصق — صغّر الخط أو شيل عنصر' });
    wrap.appendChild(h('div', { class: 'ld-cap', text: `${L.w} × ${L.h} مم (معاينة ×2)` }));
    wrap.appendChild(warn);
    // بعد ما يتحط في الصفحة نقيس (الـscale بيكبّر الملصق ×2 من غير ما يغيّر قياسه في الطباعة)
    // التاب ممكن يكون مخفي وقت الرسم (offsetWidth=0) فنحسب المقاس من الملّي
    const w = lab.offsetWidth || Math.round(L.w * BS().LABEL_PX_PER_MM), hh = lab.offsetHeight || Math.round(L.h * BS().LABEL_PX_PER_MM);
    st.style.width = (w * 2) + 'px'; st.style.height = (hh * 2) + 'px';
    const box = lab.getBoundingClientRect(), tol = 3;
    if (!box.width) return; // مخفي — هنعيد القياس لما يظهر
    const tight = lab.getAttribute && lab.getAttribute('data-barcode-tight');
    if (tight) {
      wrap.appendChild(h('div', { class: 'ld-warn', text: tight === 'overflow'
        ? '⚠️ الكود أطول من عرض الملصق — كبّر المقاس'
        : '⚠️ الكود طويل على المقاس ده فالخطوط رفيعة — ممكن السكانر مايقراهوش، كبّر المقاس لو تقدر' }));
    }
    let bad = lab.scrollHeight > lab.clientHeight + 1 || lab.scrollWidth > lab.clientWidth + 1;
    lab.querySelectorAll('[data-row],[data-el]').forEach(n => {
      const r = n.getBoundingClientRect();
      if (r.width && (r.bottom > box.bottom + tol || r.right > box.right + tol || r.left < box.left - tol || r.top < box.top - tol)) bad = true;
    });
    warn.style.display = bad ? '' : 'none';
  }

  // ── الواجهة ──────────────────────────────────────────
  function chipEl(row, cell) {
    const name = BS().LABEL_ELEMENTS[cell.el].name;
    const chip = h('div', { class: 'ld-chip' + (state.sel === cell ? ' sel' : ''), draggable: 'true', title: 'اسحب أو اضغط للتعديل' }, [
      name,
      h('span', { class: 'ld-x', text: '×', title: 'شيل', onclick: (e) => { e.stopPropagation(); const p = locate(cell); row.cells.splice(p.c, 1); prune(); if (state.sel === cell) state.sel = null; changed(true); } })
    ]);
    chip.addEventListener('click', () => { state.sel = cell; renderEditor(); });
    chip.addEventListener('dragstart', (e) => { state.drag = { t: 'chip', cell }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', cell.el); e.stopPropagation(); });
    chip.addEventListener('dragend', () => { state.drag = null; clearOver(); });
    chip.addEventListener('dragover', (e) => { if (state.drag && state.drag.t !== 'row') { e.preventDefault(); e.stopPropagation(); chip.classList.add('over'); } });
    chip.addEventListener('dragleave', () => chip.classList.remove('over'));
    chip.addEventListener('drop', (e) => {
      if (!state.drag || state.drag.t === 'row') return;
      e.preventDefault(); e.stopPropagation();
      dropCell(row, row.cells.indexOf(cell));
    });
    return chip;
  }
  function clearOver() { root && root.querySelectorAll('.over').forEach(n => n.classList.remove('over')); }

  function dropCell(row, idx, newRowBefore) {
    const d = state.drag; state.drag = null;
    if (!d) return;
    const cell = d.t === 'pal' ? newCell(d.el) : d.cell;
    if (placeCell(cell, row, idx, newRowBefore)) changed(true); else renderEditor();
  }

  function rowBox(row, i) {
    const rows = state.layout.rows;
    const cells = h('div', { class: 'ld-cells' }, row.cells.map(c => chipEl(row, c)));
    const handle = h('span', { class: 'ld-handle', text: '⠿', draggable: 'true', title: 'اسحب لترتيب الصف' });
    const box = h('div', { class: 'ld-rowbox' }, [
      handle, cells,
      h('label', { class: 'ld-chip-btn', title: 'خط تحت الصف' }, [
        h('input', { type: 'checkbox', checked: row.line ? true : null, onchange: (e) => { row.line = e.target.checked; changed(false); } }), ' خط تحت الصف'
      ]),
      h('button', { type: 'button', class: 'ld-btn', text: '↑', disabled: i === 0 ? true : null, onclick: () => { moveRow(row, i - 1); changed(true); } }),
      h('button', { type: 'button', class: 'ld-btn', text: '↓', disabled: i === rows.length - 1 ? true : null, onclick: () => { moveRow(row, i + 2); changed(true); } }),
      h('button', { type: 'button', class: 'ld-btn danger', text: '🗑', title: 'احذف الصف', onclick: () => { if (row.cells.includes(state.sel)) state.sel = null; rows.splice(i, 1); changed(true); } })
    ]);
    handle.addEventListener('dragstart', (e) => { state.drag = { t: 'row', row }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'row'); });
    handle.addEventListener('dragend', () => { state.drag = null; clearOver(); });
    const ok = () => !!state.drag;
    box.addEventListener('dragover', (e) => { if (ok()) { e.preventDefault(); box.classList.add('over'); } });
    box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) box.classList.remove('over'); });
    box.addEventListener('drop', (e) => {
      if (!ok()) return;
      e.preventDefault();
      if (state.drag.t === 'row') { const r = state.drag.row; state.drag = null; moveRow(r, i + (rows.indexOf(r) < i ? 1 : 0)); changed(true); }
      else dropCell(row, row.cells.length);
    });
    return box;
  }

  function propsPanel() {
    const cell = state.sel;
    const pos = cell && locate(cell);
    if (!pos) return h('div', { class: 'ld-hint', text: 'اضغط على عنصر عشان تعدّل خطه ومحاذاته.' });
    const row = state.layout.rows[pos.r];
    const num = (val, min, max, step, cb) => h('input', { type: 'number', class: 'form-input ld-small', value: String(val), min: String(min), max: String(max), step: String(step),
      oninput: (e) => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) { cb(Math.min(max, Math.max(min, n))); changed(false); } } });
    const kids = [h('div', { style: 'font-weight:700;margin-bottom:6px;font-size:13px', text: 'خصائص: ' + BS().LABEL_ELEMENTS[cell.el].name })];
    const line = h('div', { class: 'ld-row' });
    if (cell.el === 'barcode') {
      line.appendChild(h('label', null, ['طول الخطوط', num(cell.h, 12, 80, 1, v => { cell.h = v; })]));
    } else {
      line.appendChild(h('label', null, ['حجم الخط', num(cell.fs, 5, 30, 0.5, v => { cell.fs = v; })]));
      line.appendChild(h('label', null, [h('input', { type: 'checkbox', checked: cell.b ? true : null, onchange: (e) => { cell.b = e.target.checked; changed(false); } }), 'عريض']));
      if (cell.el === 'price') line.appendChild(h('label', null, [h('input', { type: 'checkbox', checked: cell.box ? true : null, onchange: (e) => { cell.box = e.target.checked; changed(false); } }), 'برواز']));
      const al = h('div', { class: 'ld-row', style: 'margin:0' });
      [['start', 'يمين'], ['center', 'وسط'], ['end', 'شمال']].forEach(([v, t]) =>
        al.appendChild(h('button', { type: 'button', class: 'ld-chip-btn' + (cell.al === v ? ' on' : ''), text: t, onclick: () => { cell.al = v; changed(true); } })));
      line.appendChild(al);
    }
    kids.push(line);
    kids.push(h('div', { class: 'ld-row' }, [
      h('button', { type: 'button', class: 'ld-btn', text: '→ لليمين', onclick: () => { if (pos.c > 0) { row.cells.splice(pos.c, 1); row.cells.splice(pos.c - 1, 0, cell); changed(true); } } }),
      h('button', { type: 'button', class: 'ld-btn', text: '← لليسار', onclick: () => { if (pos.c < row.cells.length - 1) { row.cells.splice(pos.c, 1); row.cells.splice(pos.c + 1, 0, cell); changed(true); } } })
    ]));
    return h('div', { class: 'ld-props' }, kids);
  }

  function sizeControls() {
    const L = state.layout, sizes = BS().LABEL_SIZES;
    const preset = sizes.findIndex(s => s.w === L.w && s.h === L.h);
    const idx = state.customSize ? -1 : preset;
    const sel = h('select', { class: 'form-input', style: 'width:auto', onchange: (e) => {
      if (e.target.value === 'custom') { state.customSize = true; renderEditor(); return; }
      state.customSize = false;
      const s = sizes[+e.target.value]; L.w = s.w; L.h = s.h; changed(true);
    } }, sizes.map((s, i) => h('option', { value: String(i), selected: idx === i ? true : null, text: `${s.w} × ${s.h} مم` })).concat([
      h('option', { value: 'custom', selected: idx < 0 ? true : null, text: 'مقاس مخصص' })
    ]));
    const kids = [h('span', { class: 'ld-cap', text: 'المقاس:' }), sel];
    if (idx < 0) {
      const mk = (key, lo, hi) => h('input', { type: 'number', class: 'form-input ld-small', value: String(L[key]), min: String(lo), max: String(hi),
        onchange: (e) => { const n = parseFloat(e.target.value); L[key] = Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : L[key])); e.target.value = L[key]; changed(false); } });
      kids.push(mk('w', 20, 100), h('span', { text: '×' }), mk('h', 10, 80), h('span', { class: 'ld-cap', text: 'مم (عرض × ارتفاع)' }));
    }
    return h('div', { class: 'ld-row' }, kids);
  }

  function renderEditor() {
    const ed = root.querySelector('.ld-editor');
    if (!ed) return;
    ed.textContent = '';
    if (!state.enabled || !state.layout) { ed.style.display = 'none'; return; }
    ed.style.display = '';
    if (state.sel && !locate(state.sel)) state.sel = null;
    const rows = state.layout.rows;

    // قوالب
    const tpl = h('div', { class: 'ld-row' }, [h('span', { class: 'ld-cap', text: 'قوالب جاهزة:' })].concat(
      Object.entries(BS().LABEL_TEMPLATES).map(([k, t]) => h('button', { type: 'button', class: 'ld-chip-btn', text: t.name, onclick: () => {
        const n = BS().normalizeLabelLayout({ w: state.layout.w, h: state.layout.h, rows: clone(t.rows) });
        state.layout.rows = n.rows; state.sel = null; changed(true);
      } }))));

    // صفوف
    const list = h('div', { class: 'ld-rows' }, rows.map((r, i) => rowBox(r, i)));
    const newRow = h('div', { class: 'ld-drop', text: '+ صف جديد (اسحب عنصر هنا)' });
    newRow.addEventListener('dragover', (e) => { if (state.drag && state.drag.t !== 'row') { e.preventDefault(); newRow.classList.add('over'); } });
    newRow.addEventListener('dragleave', () => newRow.classList.remove('over'));
    newRow.addEventListener('drop', (e) => { if (state.drag && state.drag.t !== 'row') { e.preventDefault(); dropCell(null, 0, null); } });

    // عناصر متاحة
    const used = usedEls();
    const free = Object.entries(BS().LABEL_ELEMENTS).filter(([k]) => !used.has(k));
    const pal = h('div', { class: 'ld-row' }, [h('span', { class: 'ld-cap', text: 'عناصر متاحة:' })].concat(free.length
      ? free.map(([k, v]) => {
          const c = h('div', { class: 'ld-chip', draggable: 'true', title: 'اسحبها لصف أو اضغط لإضافتها كصف جديد', text: '+ ' + v.name });
          c.addEventListener('dragstart', (e) => { state.drag = { t: 'pal', el: k }; e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData('text/plain', k); });
          c.addEventListener('dragend', () => { state.drag = null; clearOver(); });
          c.addEventListener('click', () => { if (placeCell(newCell(k), null, 0, null)) changed(true); });
          return c;
        })
      : [h('span', { class: 'ld-cap', text: 'كل العناصر مستخدمة' })]));

    ed.appendChild(tpl);
    ed.appendChild(sizeControls());
    ed.appendChild(list);
    ed.appendChild(newRow);
    ed.appendChild(pal);
    ed.appendChild(propsPanel());
  }

  function build() {
    injectStyle();
    root.textContent = '';
    const sw = h('input', { type: 'checkbox', id: 'labelDesignerEnabled', checked: state.enabled ? true : null, onchange: (e) => {
      state.enabled = e.target.checked;
      if (state.enabled && !state.layout) {
        const n = BS().normalizeLabelLayout({ w: 38, h: 25, rows: clone(BS().LABEL_TEMPLATES.classic.rows) });
        state.layout = n;
      }
      render(); scheduleSave();
    } });
    const head = h('div', { class: 'toggle-group', style: 'margin-bottom:8px' }, [
      h('div', null, [h('div', { class: 'toggle-label', text: 'استخدم تصميم مخصص' }), h('div', { class: 'toggle-desc', text: 'مقفول = الملصق الأصلي زي ما هو' })]),
      h('label', { class: 'toggle-switch' }, [sw, h('span', { class: 'toggle-slider' })])
    ]);
    const sampleBtns = h('div', { class: 'ld-row' }, [
      h('span', { class: 'ld-cap', text: 'عيّنة:' }),
      ...[['device', 'جهاز'], ['accessory', 'إكسسوار'], ['part', 'قطعة غيار']].map(([v, t]) => h('button', { type: 'button', class: 'ld-chip-btn' + (state.sample === v ? ' on' : ''), text: t, onclick: () => { state.sample = v; render(); } }))
    ]);
    const actions = h('div', { class: 'ld-row' }, [
      h('button', { type: 'button', class: 'ld-btn', text: '🖨️ طباعة تجربة', onclick: printTest }),
      h('button', { type: 'button', class: 'ld-btn danger', text: '↩️ رجوع للتصميم الأصلي', onclick: resetToOriginal })
    ]);
    const body = h('div', { class: 'ld-body ld-editor-body' }, [
      h('div', null, [sampleBtns, h('div', { class: 'ld-stage-wrap' }), actions]),
      h('div', { class: 'ld-editor' })
    ]);
    root.appendChild(h('div', { class: 'ld-card' }, [
      h('h4', { text: '🎨 تصميم ملصق المنتجات' }),
      h('div', { class: 'ld-hint', text: 'بيطبّق على ملصقات المنتجات (أجهزة / إكسسوارات / قطع غيار) — مش على الملصق المقسوم ولا ملصق الصيانة.' }),
      head, body
    ]));
    root.querySelector('.ld-editor-body').style.display = state.enabled ? '' : 'none';
    renderEditor(); renderPreview();
  }
  function render() { build(); }

  async function printTest() {
    try {
      await flushSave(); // الطباعة بتقرا التصميم المحفوظ
      await BS().printLabels([{ ...SAMPLES.device }], { type: 'device', copies: 1 });
    } catch (e) { toast('تعذّرت الطباعة: ' + (e && e.message || e), 'error'); }
  }
  async function resetToOriginal() {
    const msg = 'ترجع للملصق الأصلي وتمسح التصميم المخصص؟';
    const ok = window.showConfirm ? await window.showConfirm(msg, 'رجوع للأصلي', 'إلغاء', 'danger') : window.confirm(msg);
    if (!ok) return;
    state.enabled = false; state.layout = null; state.sel = null;
    render();
    await flushSave();
    toast('✅ رجع الملصق الأصلي', 'success');
  }

  window.ElosLabelDesigner = {
    // settings = appSettings المحمّلة
    init(settings) {
      root = document.getElementById('labelDesignerRoot');
      if (!root || !BS() || !BS().normalizeLabelLayout) return;
      // تعديل لسه ماتحفظش (إعادة تحميل الإعدادات من storage event بتاع إطار تاني) —
      // نسيب الحالة الحالية بدل ما نرجع للمحفوظ
      if (saveTimer && root.childNodes.length) return;
      const n = BS().normalizeLabelLayout(settings && settings.labelLayout);
      state.enabled = !!n; state.layout = n; state.sel = null;
      state.customSize = !!n && !BS().LABEL_SIZES.some(s => s.w === n.w && s.h === n.h);
      build();
      // لو التاب كان مخفي وقت البناء نعيد المعاينة أول ما يظهر (القياس محتاج عرض فعلي)
      if (window.IntersectionObserver && !root._ldIO) {
        root._ldIO = new IntersectionObserver((en) => { if (en.some(x => x.isIntersecting) && state.layout) renderPreview(); });
        root._ldIO.observe(root);
      }
    },
    // قيمة الحفظ: نص JSON أو '' — null لو المودول مش شغال (settings.js يحافظ على القديم)
    getValue() { return root ? currentValue() : null; }
  };
})();

