// ═══════════════════════════════════════════════════════════════════
// 📝 مسودة تلقائية لمودالات الفواتير (ElosDraft)
// ───────────────────────────────────────────────────────────────────
// فاتورة مشتريات في النص بتضيع لو البرنامج/الصفحة اتقفلت (طلب عملاء
// 2026-10-16). المودال بيتحفظ في localStorage بعد كل تعديل (debounce)،
// وعند فتح فاتورة **جديدة** بيسأل «تكمّل المسودة؟». المسودة بتتمسح بس لما
// الحفظ ينجح أو المستخدم يختار «ابدأ جديدة» — القفل بـ✕ بيسيبها.
// المفتاح بالمستخدم (جهاز واحد عليه أكتر من كاشير) واسم المودال.
// ═══════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

  function userKey() {
    try {
      const u = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || '{}') || {};
      return String(u.id || u.username || 'u');
    } catch (_) { return 'u'; }
  }
  const key = (name) => `elos_draft:${name}:${userKey()}`;

  const ElosDraft = {
    save(name, data) {
      try { localStorage.setItem(key(name), JSON.stringify({ at: Date.now(), data })); } catch (_) {}
    },
    load(name) {
      try {
        const raw = JSON.parse(localStorage.getItem(key(name)) || 'null');
        if (!raw || !raw.data) return null;
        if (Date.now() - (raw.at || 0) > MAX_AGE_MS) { this.clear(name); return null; }
        return raw;
      } catch (_) { return null; }
    },
    clear(name) {
      try { localStorage.removeItem(key(name)); } catch (_) {}
    },

    // خانات الهيدر: { id: value } — الـcheckbox بـchecked، والـradio بالاسم «radio:name»
    readFields(ids, radios) {
      const out = {};
      (ids || []).forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        out[id] = el.type === 'checkbox' ? !!el.checked : el.value;
      });
      (radios || []).forEach(n => {
        const r = document.querySelector(`input[type="radio"][name="${n}"]:checked`);
        if (r) out['radio:' + n] = r.value;
      });
      return out;
    },
    // بيكتب القيم من غير ما يطلق أحداث — المستدعي بيندَه دوال التحديث بنفسه
    // بالترتيب الصح (المورد قبل المحفظة إلخ). اختيار مش موجود في القايمة بيتساب.
    writeFields(map, onlyKeys) {
      Object.keys(map || {}).forEach(k => {
        if (onlyKeys && !onlyKeys.includes(k)) return;
        const v = map[k];
        if (k.startsWith('radio:')) {
          const r = document.querySelector(`input[type="radio"][name="${k.slice(6)}"][value="${CSS.escape(String(v))}"]`);
          if (r) r.checked = true;
          return;
        }
        const el = document.getElementById(k);
        if (!el) return;
        if (el.type === 'checkbox') { el.checked = !!v; return; }
        if (el.tagName === 'SELECT' && ![...el.options].some(o => o.value === String(v))) return;
        el.value = v == null ? '' : v;
      });
    },

    // حفظ تلقائي: أي input/change جوه المودال → snapshot() بعد delay.
    // snapshot بيرجّع null لو مفيش حاجة تستاهل (فاتورة فاضية) أو لو مش وقت
    // حفظ (تعديل فاتورة قديمة) — ساعتها مابنكتبش ولا بنمسح.
    bind(modalEl, name, snapshot, delay) {
      if (!modalEl || modalEl.__elosDraftBound) return;
      modalEl.__elosDraftBound = true;
      let t = null;
      const run = () => {
        t = null;
        try { const d = snapshot(); if (d) ElosDraft.save(name, d); } catch (_) {}
      };
      const schedule = () => { clearTimeout(t); t = setTimeout(run, delay || 800); };
      modalEl.addEventListener('input', schedule, true);
      modalEl.addEventListener('change', schedule, true);
      modalEl.addEventListener('click', (e) => { if (e.target.closest('button')) schedule(); }, true);
      return { flush: run };
    },

    // «فيه فاتورة متسابة من … — تكمّلها؟» → true = كمّل · false = ابدأ جديدة (والمسودة تتمسح)
    async ask(name, draft, what) {
      const mins = Math.max(1, Math.round((Date.now() - draft.at) / 60000));
      const ago = mins < 60 ? `${mins} دقيقة` : mins < 1440 ? `${Math.round(mins / 60)} ساعة` : `${Math.round(mins / 1440)} يوم`;
      const msg = `📝 فيه ${what || 'فاتورة'} متسابة من ${ago} ومااتحفظتش — تكمّلها من مكان ما وقفت؟`;
      const yes = typeof window.showConfirm === 'function'
        ? await window.showConfirm(msg, 'كمّل المسودة', 'ابدأ جديدة', 'info')
        : window.confirm(msg);
      if (!yes) ElosDraft.clear(name);
      return !!yes;
    }
  };

  window.ElosDraft = ElosDraft;
})();

