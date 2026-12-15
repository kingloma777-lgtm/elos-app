// ═══════════════════════════════════════════════════════════════════
// spa/branch-requests-badge.js — 🔔 شارة وإشعار طلبات الفروع (المرحلة 4)
// ───────────────────────────────────────────────────────────────────
// الطلبات بتوصل من فرع تاني عبر المزامنة (كل دقيقة)، ومفيش مركز إشعارات في
// البرنامج — فالشل بيسأل `branch-requests/incoming-count` كل 30 ثانية:
//   • رقم على «تحويلات الفروع» في القايمة الجانبية = طلبات مستنية ردنا.
//   • توست + صوت لما يوصل طلب **جديد** (last_id أكبر من آخر واحد شفناه).
// بيوقف نفسه لو المستخدم مالوش صلاحية (403) أو الراوت مش موجود (نسخة قديمة).
// `window.BranchReqBadge.refresh()` بتتنادى من صفحة التحويلات بعد أي رد.
// ═══════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  if (window.BranchReqBadge) return;

  const INTERVAL = 30000;
  const KEY = 'elos_branch_req_last_seen';
  let timer = null, stopped = false, lastCount = -1;

  function badgeEl() {
    let el = document.getElementById('navBadgeBranchReq');
    if (el) return el;
    const nav = document.querySelector('.nav-item[data-route="branch-transfers"]');
    if (!nav) return null;
    el = document.createElement('span');
    el.id = 'navBadgeBranchReq';
    el.className = 'nav-badge';
    el.style.display = 'none';
    el.title = 'طلبات بضاعة من فروع تانية مستنية ردك';
    nav.appendChild(el);
    return el;
  }

  function lastSeen() { try { return Number(localStorage.getItem(KEY)) || 0; } catch (_) { return 0; } }
  function setSeen(id) { try { localStorage.setItem(KEY, String(id || 0)); } catch (_) {} }

  async function refresh() {
    if (stopped) return null;
    let data = null;
    try {
      const res = await fetch('elos-db://branch-requests/incoming-count');
      if (res.status === 403 || res.status === 404) { stop(); return null; }
      if (!res.ok) return null;
      data = await res.json();
    } catch (_) { return null; }
    const count = Number(data && data.count) || 0;
    const lastId = Number(data && data.last_id) || 0;

    const el = badgeEl();
    if (el) {
      el.textContent = count;
      el.style.display = count > 0 ? '' : 'none';
    }

    // طلب جديد وصل؟ (أول قراءة بعد الفتح مابتزعّقش لو الطلب قديم ومتشاف)
    const seen = lastSeen();
    if (count > 0 && lastId > seen) {
      if (seen > 0 || lastCount >= 0) notifyNew(count);
      setSeen(lastId);
    } else if (count === 0 && lastId === 0 && seen === 0) {
      // مفيش حاجة
    }
    lastCount = count;
    return { count, lastId };
  }

  function notifyNew(count) {
    try { if (window.SoundFX && SoundFX.play) SoundFX.play('warning'); } catch (_) {}
    try {
      if (window.toast && window.toast.show) {
        window.toast.show({
          type: 'warning',
          title: '📨 طلب بضاعة من فرع تاني',
          message: count === 1 ? 'فيه طلب مستني ردك في «تحويلات الفروع»' : `فيه ${count} طلبات مستنية ردك في «تحويلات الفروع»`,
          duration: 10000,
          onClick: () => { try { if (window.router && router.navigate) router.navigate('branch-transfers'); else location.hash = '#/branch-transfers'; } catch (_) {} }
        });
      }
    } catch (_) {}
  }

  function start() {
    if (timer || stopped) return;
    refresh();
    timer = setInterval(refresh, INTERVAL);
  }
  function stop() { stopped = true; if (timer) { clearInterval(timer); timer = null; } const el = document.getElementById('navBadgeBranchReq'); if (el) el.style.display = 'none'; }

  window.BranchReqBadge = { start, stop, refresh, INTERVAL };

  // بيبدأ بعد ما الشل يجهّز (القايمة الجانبية موجودة بعد تحميل الصفحة)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 4000));
  else setTimeout(start, 4000);
})();

