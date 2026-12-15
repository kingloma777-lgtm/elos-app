// login-update-check.js — فحص التحديث في شاشة الدخول
// بيقارن نسخة البرنامج بمانيفست version.json العام.

// ═══════════════════════════════════════
// 🔄 فحص التحديث (يقارن نسخة البرنامج بمانيفست version.json العام)
// ═══════════════════════════════════════
(function initUpdateCheck() {
  const SVG_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  const SVG_DL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';

  function openDownload(url) {
    if (url && window.authBridge && typeof window.authBridge.openExternal === 'function') {
      window.authBridge.openExternal(url);
    }
  }

  async function run() {
    try {
      if (!(window.authBridge && typeof window.authBridge.checkAppUpdate === 'function')) return;
      const r = await window.authBridge.checkAppUpdate();
      if (!r) return;

      // قفل إجباري — نسخة أقدم من الحد الأدنى المدعوم
      if (r.forceUpdate) {
        const notes = document.getElementById('updateOverlayNotes');
        if (notes && r.notes) notes.textContent = r.notes;
        const btn = document.getElementById('updateOverlayBtn');
        if (btn) btn.onclick = () => openDownload(r.downloadUrl);
        const ov = document.getElementById('updateOverlay');
        if (ov) ov.classList.add('show');
        return;
      }

      const chip = document.getElementById('updateChip');
      if (!chip) return;

      if (r.offline) {
        chip.style.display = 'none'; // فشل الاتصال → مانعرضش حاجة
      } else if (r.updateAvailable) {
        chip.className = 'update-chip available';
        chip.innerHTML = SVG_DL + '<span>يتوفّر تحديث' + (r.latest ? ' v' + r.latest : '') + ' — تحميل</span>';
        chip.style.display = 'flex';
        chip.onclick = () => openDownload(r.downloadUrl);
      } else {
        // 🔇 «✓ آخر إصدار» كانت بتظهر **كل يوم** وهي مالهاش أي فعل —
        //    خبر سار بيتكرر بيتحوّل لضوضاء. وأسوأ: كانت بتطبع رقم
        //    المانيفست، فلما النسخة المحلية تبقى أحدث من المنشور كانت
        //    بتقول «آخر إصدار (v3.2.4)» جنب فوتر مكتوب فيه 3.3.0.
        chip.style.display = 'none';
      }
    } catch (e) { /* تجاهل */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();

  // 🔢 المصدر **الوحيد** لرقم الإصدار على الشاشة (الفوتر).
  //    النسخة كاملة — «3.3.0» بتفرّق عن «3.3» لما تيجي تدعم عميل.
  function fillVersion() {
    const footer = document.getElementById('appVersion');
    if (!footer) return;

    const v = window.ELOS_APP_VERSION;
    if (v) { footer.textContent = String(v); return; }

    if (window.authBridge && window.authBridge.getAppVersion) {
      window.authBridge.getAppVersion()
        .then((ver) => { if (ver) footer.textContent = String(ver); })
        .catch(() => {});
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fillVersion);
  else fillVersion();
})();

