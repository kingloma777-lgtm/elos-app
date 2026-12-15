// ═══════════════════════════════════════════════════════════════
// 🧾 مودال «بعد التوريد» — طباعة الفاتورة + الباركود في مكان واحد
//
// قبل كده كان فيه سؤالين ورا بعض (فاتورة؟ ← باركود؟) واللي يقول «لأ» على
// الأول مايرجعلوش. دلوقتي مودال واحد فيه زرار لكل حاجة، وبيفضل مفتوح بعد
// أي طباعة لحد ما المستخدم يقفله بنفسه (طلب أسامة 2026-11-03).
//
//   await ElosPostPurchase.open({
//     title: '✅ تم التوريد',
//     lines: ['🏪 المورد: ...', '📦 3 أصناف • الإجمالي ...'],
//     actions: [{ icon: '🖨️', label: 'طباعة الفاتورة', hint: 'حراري', run: async () => {...} }, ...]
//   });   // بيرجع لما المودال يتقفل
//
// z-index 9000: أقل من مودالات الباركود والمعاينة (10000+) فبتفتح فوقه.
// ═══════════════════════════════════════════════════════════════
(function () {
  'use strict';

  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function ensureStyle() {
    if (document.getElementById('elos-ppa-style')) return;
    const st = document.createElement('style');
    st.id = 'elos-ppa-style';
    st.textContent = `
      .ppa-ov{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px}
      .ppa-box{width:min(440px,100%);background:var(--bg-secondary,var(--card,#1e2430));color:var(--text-primary,var(--text,#e5e7eb));
        border:1px solid var(--border,#334155);border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.45);overflow:hidden;direction:rtl}
      .ppa-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--border,#334155)}
      .ppa-title{font-size:16px;font-weight:800}
      .ppa-x{background:none;border:0;color:inherit;font-size:20px;cursor:pointer;opacity:.7;line-height:1}
      .ppa-x:hover{opacity:1}
      .ppa-lines{padding:12px 18px 4px;font-size:13px;line-height:1.9;color:var(--text-secondary,#94a3b8)}
      .ppa-actions{display:flex;flex-direction:column;gap:10px;padding:12px 18px 6px}
      .ppa-btn{display:flex;align-items:center;gap:12px;width:100%;padding:12px 14px;border-radius:10px;cursor:pointer;text-align:right;
        border:1px solid var(--border,#334155);background:var(--bg-tertiary,rgba(148,163,184,.08));color:inherit;font:inherit;transition:border-color .15s,background .15s}
      .ppa-btn:hover:not([disabled]){border-color:var(--accent,#3b82f6);background:rgba(59,130,246,.08)}
      .ppa-btn[disabled]{opacity:.6;cursor:progress}
      .ppa-ic{font-size:22px;width:30px;text-align:center;flex-shrink:0}
      .ppa-txt{flex:1;min-width:0}
      .ppa-lbl{font-size:14px;font-weight:700}
      .ppa-hint{font-size:11.5px;color:var(--text-secondary,#94a3b8);margin-top:2px}
      .ppa-done{font-size:12px;font-weight:700;color:#16a34a;white-space:nowrap}
      .ppa-foot{padding:10px 18px 16px;display:flex;justify-content:flex-start}
      .ppa-close{padding:9px 22px;border-radius:9px;border:0;background:var(--accent,#3b82f6);color:#fff;font:inherit;font-weight:700;cursor:pointer}
    `;
    document.head.appendChild(st);
  }

  function open(opts) {
    opts = opts || {};
    const actions = (opts.actions || []).filter(a => a && typeof a.run === 'function');
    if (!actions.length) return Promise.resolve();
    ensureStyle();

    return new Promise((resolve) => {
      const ov = document.createElement('div');
      ov.className = 'ppa-ov';
      ov.innerHTML = `
        <div class="ppa-box" role="dialog" aria-modal="true">
          <div class="ppa-head">
            <div class="ppa-title">${esc(opts.title || '✅ تم الحفظ')}</div>
            <button type="button" class="ppa-x" data-close title="إغلاق">×</button>
          </div>
          ${(opts.lines || []).length ? `<div class="ppa-lines">${opts.lines.filter(Boolean).map(esc).join('<br>')}</div>` : ''}
          <div class="ppa-actions">
            ${actions.map((a, i) => `
              <button type="button" class="ppa-btn" data-i="${i}">
                <span class="ppa-ic">${esc(a.icon || '🖨️')}</span>
                <span class="ppa-txt"><div class="ppa-lbl">${esc(a.label)}</div>${a.hint ? `<div class="ppa-hint">${esc(a.hint)}</div>` : ''}</span>
                <span class="ppa-done" data-done></span>
              </button>`).join('')}
          </div>
          <div class="ppa-foot"><button type="button" class="ppa-close" data-close>تم ✓</button></div>
        </div>`;
      document.body.appendChild(ov);

      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        ov.remove();
        resolve();
      };
      // Esc يقفل بس لو مفيش مودال تاني فوقنا (معاينة الباركود مثلاً بتقفل نفسها بـEsc)
      const onKey = (e) => {
        if (e.key !== 'Escape') return;
        const top = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
        if (top && !ov.contains(top)) return;
        close();
      };
      document.addEventListener('keydown', onKey, true);
      ov.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));
      // الضغط برّه المودال مايقفلوش — عشان مايتقفلش بالغلط قبل ما يطبع اللي عايزه

      ov.querySelectorAll('.ppa-btn').forEach(btn => btn.addEventListener('click', async () => {
        const a = actions[Number(btn.dataset.i)];
        const done = btn.querySelector('[data-done]');
        btn.disabled = true;
        done.textContent = '⏳';
        try {
          // run بيرجّع false لو المستخدم لغى (مودال الباركود مثلاً) — مانعلّمش «تم»
          const r = await a.run();
          done.textContent = r === false ? '' : (a.doneText || '✓ تم');
        } catch (err) {
          done.textContent = '';
          if (typeof window.showToast === 'function') window.showToast('فشل: ' + (err && err.message || err), 'error');
        } finally {
          btn.disabled = false;
        }
      }));
    });
  }

  window.ElosPostPurchase = { open };
})();

