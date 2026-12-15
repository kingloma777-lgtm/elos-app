// ═══════════════════════════════════════════════════════════════
// 📎 صور مرفقة بعملية شراء جهاز (بطاقة البائع) — مكوّن مشترك
//    بيستخدمه: نقطة البيع (شراء من زبون + استبدال)، صفحة المشتريات،
//    سجل المشتريات، وتفاصيل الجهاز في المخزون.
//    نفس نمط صور التذاكر في repairs.js: ضغط في المتصفح (≤1000px JPEG 0.7)
//    وتخزين data URLs. الباك: purchase-attachments.
// ═══════════════════════════════════════════════════════════════
(function () {
  'use strict';

  const MAX_COUNT = 6;
  const MAX_ONE = 2000000;     // حروف للصورة الواحدة
  const MAX_TOTAL = 8000000;   // حروف للمجموع
  const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,/i;

  const _state = {};           // key → [dataUrl]
  const _renderers = {};       // key → fn

  const T = {
    border: 'var(--ds-border-light, #2a3441)',
    text: 'var(--ds-text, #f1f5f9)',
    muted: 'var(--ds-text-secondary, #94a3b8)',
    brand: 'var(--ds-brand, #00BCD4)',
    card: 'var(--ds-bg-card, #1e2530)',
    danger: 'var(--ds-danger, #ef4444)',
    warning: 'var(--ds-warning, #f59e0b)',
    success: 'var(--ds-success, #10b981)'
  };

  function toast(msg, type) {
    if (typeof showToast === 'function') showToast(msg, type || 'info');
    else if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }

  function compress(dataUrl, cb) {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      const maxDim = 1000;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale); height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      try { cb(canvas.toDataURL('image/jpeg', 0.7)); } catch (e) { cb(dataUrl); }
    };
    img.onerror = () => cb(null);
    img.src = dataUrl;
  }

  // فحص الحدود قبل الإرسال — بيرجّع رسالة للمستخدم أو null لو تمام
  function check(arr) {
    arr = arr || [];
    if (arr.length > MAX_COUNT) return `الحد الأقصى ${MAX_COUNT} صور للعملية`;
    let total = 0;
    for (const d of arr) {
      if (typeof d !== 'string' || !DATA_URL_RE.test(d)) return 'فيه ملف مش صورة مدعومة (jpg أو png أو webp)';
      if (d.length > MAX_ONE) return 'فيه صورة حجمها كبير — امسحها وارفعها تاني';
      total += d.length;
    }
    if (total > MAX_TOTAL) return 'حجم الصور كبير — قلّل عدد الصور أو امسح واحدة';
    return null;
  }

  // قراءة ملفات → ضغط → إضافة للمصفوفة (callback لما تخلص كلها)
  function addFiles(fileList, arr, done) {
    const all = Array.from(fileList || []);
    const files = all.filter(f => f && /^image\//.test(f.type));
    if (all.length > files.length) toast(`اتجاهل ${all.length - files.length} ملف مش صورة`, 'warning');
    let pending = files.length;
    if (!pending) { if (done) done(); return; }
    const finish = () => { if (--pending === 0 && done) done(); };
    files.forEach(file => {
      if (arr.length >= MAX_COUNT) { toast(`الحد الأقصى ${MAX_COUNT} صور`, 'warning'); finish(); return; }
      const reader = new FileReader();
      reader.onload = e => {
        compress(e.target.result, out => {
          if (!out) toast('تعذّر قراءة الصورة', 'error');
          else if (arr.length >= MAX_COUNT) toast(`الحد الأقصى ${MAX_COUNT} صور`, 'warning');
          else if (out.length > MAX_ONE) toast('الصورة كبيرة حتى بعد الضغط — جرّب صورة تانية', 'warning');
          else arr.push(out);
          finish();
        });
      };
      reader.onerror = () => { toast('تعذّر قراءة الصورة', 'error'); finish(); };
      reader.readAsDataURL(file);
    });
  }

  function thumb(dataUrl, onView, onRemove) {
    const wrap = document.createElement('div');
    wrap.style.cssText = `position:relative;width:84px;height:84px;border-radius:8px;overflow:hidden;border:1px solid ${T.border};flex:0 0 auto;`;
    const img = document.createElement('img');
    img.src = dataUrl;
    img.alt = 'صورة مرفقة';
    img.style.cssText = 'width:100%;height:100%;object-fit:cover;cursor:zoom-in;display:block;';
    img.addEventListener('click', onView);
    wrap.appendChild(img);
    if (onRemove) {
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '✕';
      x.title = 'حذف الصورة';
      x.style.cssText = `position:absolute;top:3px;left:3px;width:22px;height:22px;border:none;border-radius:50%;background:${T.danger};color:#fff;font-size:11px;cursor:pointer;line-height:1;`;
      x.addEventListener('click', e => { e.stopPropagation(); onRemove(); });
      wrap.appendChild(x);
    }
    return wrap;
  }

  // تكبير الصورة — إغلاق بالضغط أو Esc
  function lightbox(dataUrl) {
    if (!DATA_URL_RE.test(dataUrl || '')) return;
    document.getElementById('epp-lightbox')?.remove();
    const box = document.createElement('div');
    box.id = 'epp-lightbox';
    box.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.88);z-index:100002;display:flex;align-items:center;justify-content:center;cursor:zoom-out;padding:24px;';
    const img = document.createElement('img');
    img.src = dataUrl;
    img.style.cssText = 'max-width:100%;max-height:100%;border-radius:10px;box-shadow:0 12px 48px rgba(0,0,0,0.6);';
    box.appendChild(img);
    const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const close = () => { box.remove(); document.removeEventListener('keydown', esc, true); };
    box.addEventListener('click', close);
    document.addEventListener('keydown', esc, true);
    document.body.appendChild(box);
  }

  // ───────────────────────────────────────────────────────────────
  // قسم الاختيار داخل فورم الشراء (اختياري)
  //   mount(container, key) → بيرسم الزرار والمعاينة، والحالة محفوظة تحت key
  // ───────────────────────────────────────────────────────────────
  function mount(container, key, opts) {
    if (!container) return;
    opts = opts || {};
    if (!_state[key]) _state[key] = [];
    container.innerHTML = '';
    container.style.cssText = (opts.compact ? 'margin-top:8px;' : 'margin-top:12px;');

    const head = document.createElement('div');
    head.style.cssText = `font-size:12px;font-weight:600;color:${T.text};margin-bottom:6px;`;
    head.textContent = '📎 صور مرفقة (بطاقة البائع) ';
    const opt = document.createElement('span');
    opt.style.cssText = `font-weight:400;color:${T.muted};font-size:11px;`;
    opt.textContent = '— اختياري';
    head.appendChild(opt);
    container.appendChild(head);

    const drop = document.createElement('div');
    drop.tabIndex = 0;
    drop.setAttribute('role', 'button');
    drop.style.cssText = `border:2px dashed ${T.border};border-radius:10px;padding:10px;text-align:center;cursor:pointer;font-size:12px;color:${T.muted};transition:border-color .15s;`;
    drop.textContent = '📷 اضغط لاختيار صور أو اسحبها هنا';
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.style.display = 'none';
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;';
    const count = document.createElement('div');
    count.style.cssText = `font-size:11px;color:${T.muted};margin-top:4px;`;
    container.append(drop, input, list, count);

    const render = () => {
      const arr = _state[key];
      list.innerHTML = '';
      arr.forEach((d, i) => list.appendChild(thumb(d, () => lightbox(d), () => { arr.splice(i, 1); render(); })));
      count.textContent = arr.length ? `${arr.length}/${MAX_COUNT} صور` : '';
    };
    _renderers[key] = render;

    drop.addEventListener('click', () => input.click());
    drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    input.addEventListener('change', e => { addFiles(e.target.files, _state[key], render); input.value = ''; });
    ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); drop.style.borderColor = T.brand; }));
    ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); e.stopPropagation(); drop.style.borderColor = ''; }));
    drop.addEventListener('drop', e => addFiles(e.dataTransfer && e.dataTransfer.files, _state[key], render));
    render();
  }

  function get(key) { return (_state[key] || []).slice(); }
  function clear(key) { _state[key] = []; if (_renderers[key]) _renderers[key](); }

  // ───────────────────────────────────────────────────────────────
  // نداءات الباك
  // ───────────────────────────────────────────────────────────────
  async function _errText(res) {
    let t = '';
    try { t = await res.text(); } catch (e) { /* تجاهل */ }
    try { const j = JSON.parse(t); return j.error || j.message || t; } catch (e) { return t; }
  }

  async function fetchFor({ purchaseId, deviceId }) {
    const q = purchaseId ? `purchase_id=${encodeURIComponent(purchaseId)}` : `device_id=${encodeURIComponent(deviceId)}`;
    const res = await fetch(`elos-db://purchase-attachments?${q}`);
    if (!res.ok) throw new Error((await _errText(res)) || 'مقدرناش نجيب الصور — جرّب تاني');
    return res.json();
  }

  // استبدال كامل — ids: رقم عملية أو مصفوفة أرقام
  async function save(ids, attachments) {
    const body = Array.isArray(ids) ? { purchase_ids: ids, attachments } : { purchase_id: ids, attachments };
    const res = await fetch('elos-db://purchase-attachments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error((await _errText(res)) || 'الصور ما اتحفظتش — جرّب تاني');
    return res.json();
  }

  // ───────────────────────────────────────────────────────────────
  // مودال عرض الصور (وإضافة/حذف لو canEdit)
  // ───────────────────────────────────────────────────────────────
  async function openViewer(opts) {
    const { purchaseId, deviceId, canEdit, title, onChange } = opts || {};
    document.getElementById('epp-viewer')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'epp-viewer';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:100001;display:flex;align-items:center;justify-content:center;padding:16px;';
    const box = document.createElement('div');
    box.style.cssText = `background:${T.card};color:${T.text};border:1px solid ${T.border};border-radius:14px;width:min(560px,100%);max-height:88vh;overflow-y:auto;padding:16px;direction:rtl;`;
    overlay.appendChild(box);

    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape' && !document.getElementById('epp-lightbox')) close(); };
    document.addEventListener('keydown', onKey);
    overlay.addEventListener('mousedown', e => { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);

    let data = null;
    let busy = false;

    const paint = (msg) => {
      box.innerHTML = '';
      const h = document.createElement('div');
      h.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;';
      const t = document.createElement('div');
      t.style.cssText = 'font-size:15px;font-weight:700;';
      t.textContent = '📎 ' + (title || 'صور مرفقة بالشراء');
      const x = document.createElement('button');
      x.type = 'button'; x.textContent = '✕'; x.title = 'إغلاق';
      x.style.cssText = `border:none;background:transparent;color:${T.muted};font-size:18px;cursor:pointer;`;
      x.addEventListener('click', close);
      h.append(t, x);
      box.appendChild(h);

      const note = (text, color) => {
        const n = document.createElement('div');
        n.style.cssText = `font-size:12px;color:${color || T.muted};margin-bottom:8px;`;
        n.textContent = text;
        box.appendChild(n);
      };

      if (msg) { note(msg, T.danger); }
      if (!data) { if (!msg) note('جاري التحميل...'); return; }
      if (!data.purchase_id) { note('الجهاز ده مالوش عملية شراء مسجلة، فمفيش صور تتضاف عليه.'); return; }

      const ids = Array.isArray(data.purchase_ids) ? data.purchase_ids : [data.purchase_id];
      if (ids.length > 1) note(`الصور دي مشتركة مع ${ids.length} أجهزة في نفس العملية.`, T.warning);

      const arr = data.attachments || [];
      const grid = document.createElement('div');
      grid.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;margin-bottom:10px;';
      if (!arr.length) {
        note(canEdit ? 'مفيش صور مرفقة — اضغط «إضافة صورة» لرفع بطاقة البائع.' : 'مفيش صور مرفقة بالشراء ده.');
      }
      arr.forEach((d, i) => {
        if (!DATA_URL_RE.test(d || '')) return;
        const el = thumb(d, () => lightbox(d), canEdit ? () => removeAt(i) : null);
        el.style.width = '120px'; el.style.height = '120px';
        grid.appendChild(el);
      });
      box.appendChild(grid);
      if (arr.length) note(`${arr.length}/${MAX_COUNT} صور — اضغط على الصورة لتكبيرها.`);

      if (canEdit) {
        const input = document.createElement('input');
        input.type = 'file'; input.accept = 'image/*'; input.multiple = true; input.style.display = 'none';
        input.addEventListener('change', e => { addPhotos(e.target.files); input.value = ''; });
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = '➕ إضافة صورة';
        btn.disabled = busy || arr.length >= MAX_COUNT;
        btn.style.cssText = `padding:8px 14px;border-radius:8px;border:1px solid ${T.brand};background:transparent;color:${T.brand};font-weight:600;cursor:pointer;font-size:13px;`;
        btn.addEventListener('click', () => input.click());
        box.append(btn, input);
      }
    };

    async function persist(next, okMsg) {
      const bad = check(next);
      if (bad) { toast(bad, 'warning'); return false; }
      busy = true; paint();
      try {
        const ids = (data.purchase_ids && data.purchase_ids.length) ? data.purchase_ids : [data.purchase_id];
        await save(ids, next);
        data.attachments = next;
        if (okMsg) toast(okMsg, 'success');
        if (typeof onChange === 'function') onChange(next.length, ids);
        busy = false; paint();
        return true;
      } catch (e) {
        busy = false; paint();
        toast(e.message, 'error');
        return false;
      }
    }

    function addPhotos(files) {
      if (!data || busy) return;
      const next = (data.attachments || []).slice();
      addFiles(files, next, () => {
        if (next.length === (data.attachments || []).length) return;
        persist(next, 'اتحفظت الصور');
      });
    }

    function removeAt(i) {
      if (!data || busy) return;
      const shared = (data.purchase_ids || []).length > 1;
      const q = shared ? 'الصورة دي مشتركة مع أجهزة تانية في نفس العملية — تتمسح منهم كلهم. متأكد؟' : 'حذف الصورة دي؟';
      if (!confirm(q)) return;
      const next = (data.attachments || []).slice();
      next.splice(i, 1);
      persist(next, 'اتمسحت الصورة');
    }

    paint();
    try {
      data = await fetchFor({ purchaseId, deviceId });
      paint();
    } catch (e) {
      paint(e.message);
    }
  }

  window.ElosPurchasePhotos = {
    MAX_COUNT, MAX_ONE, MAX_TOTAL,
    mount, get, clear, check, save, fetchFor, openViewer, lightbox
  };
})();

