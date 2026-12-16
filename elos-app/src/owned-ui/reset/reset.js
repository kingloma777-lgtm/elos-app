'use strict';
/* استعادة كلمة المرور بكود بريدي — يُحقن من main.js المملوك في login.html
   وقت التقديم فقط؛ ملف البائع على القرص لا يُلمس.
   دوال البائع (ownerReset*) كانت تنادي خادمًا محليًا غير موجود عندنا؛
   هنا تُستبدل بنفس الأسماء والعناصر، لكن التنفيذ عبر resetBridge/IPC:
   الشبكة في عملية main وحدها إلى خادم تيمو، ولا توكن يصل لهذه الصفحة. */
(function () {
  function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
  }
  function validCode(code) {
    return /^\d{6}$/.test(String(code || '').trim());
  }
  function policyError(password) {
    const p = String(password == null ? '' : password);
    if (p.length < 8 || p.length > 128 || !/[a-zA-Z]/.test(p) || !/[0-9]/.test(p)) {
      return 'كلمة المرور: 8 أحرف على الأقل (بحد أقصى 128) وفيها حرف ورقم';
    }
    return null;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { validEmail, validCode, policyError };
    return;
  }

  function el(id) { return document.getElementById(id); }
  function msg(text, kind) {
    const box = el('resetMsg');
    if (!box) return;
    box.textContent = text || '';
    box.style.color = kind === 'err' ? '#ef4444' : (kind === 'ok' ? '#22c55e' : '');
  }
  function bridge() {
    return (window.resetBridge && window.resetBridge.request) ? window.resetBridge : null;
  }
  const NO_BRIDGE = 'الاستعادة بالبريد غير متاحة في النسخة دي. كلّم دعم تيمو أو صاحب المحل.';
  // نص الشاشة عبر overlay مملوك (ملف البائع لا يُلمس): الوجهة بريد صاحب
  // المحل المؤكد عند تيمو، لا «بريد المحل» المحلي بتاع ربط الموبايل.
  (function ownerEmailText() {
    const input = el('resetEmail');
    if (input) input.placeholder = 'بريد صاحب المحل المؤكد';
    const lead = document.querySelector('#forgotModal .reset-lead');
    if (lead) {
      lead.innerHTML = 'هنبعت كود على <b>بريد صاحب المحل المؤكد</b> عند تيمو، '
        + 'وبيه تغيّر كلمة مرور المستخدم على الجهاز ده. <b>محتاج إنترنت</b>. '
        + 'الكود صالح ١٠ دقائق ولمرة واحدة، ومتشاركهوش مع أي حد.';
    }
    document.querySelectorAll('#forgotModal .auth-modal-text').forEach((node) => {
      if (node.textContent.includes('بريد محل مسجّل')) {
        node.textContent = 'مالكش بريد صاحب محل مؤكد؟ كلّم دعم تيمو عبر واتساب لتسجيله وتأكيده.';
      }
    });
  })();

  window.ownerResetRequest = async function () {
    const email = (el('resetEmail').value || '').trim().toLowerCase();
    const btn = el('resetSendBtn');
    if (!validEmail(email)) return msg('اكتب بريد صحيح', 'err');
    if (!bridge()) return msg(NO_BRIDGE, 'err');
    btn.disabled = true;
    msg('بنبعت الكود…');
    try {
      const d = await window.resetBridge.request(email);
      if (!d || !d.ok) return msg((d && d.error) || 'ما قدرناش نبعت الكود دلوقتي.', 'err');
      // رسالة محايدة بقصد — ما بتقولش إن البريد مسجّل ولا لأ.
      msg(d.message || 'لو البريد ده هو بريد صاحب المحل المؤكد عندنا، هيوصله كود خلال دقايق.', 'ok');
      el('resetStep2').style.display = 'block';
      el('resetCode').focus();
    } catch (_e) {
      msg('مافيش اتصال. الاستعادة محتاجة إنترنت؛ الدخول بالاسم وكلمة المرور شغّال عادي.', 'err');
    } finally {
      btn.disabled = false;
    }
  };

  window.ownerResetVerify = async function () {
    const email = (el('resetEmail').value || '').trim().toLowerCase();
    const code = (el('resetCode').value || '').trim();
    if (!validEmail(email)) return msg('اكتب بريد صحيح', 'err');
    if (!validCode(code)) return msg('الكود 6 أرقام', 'err');
    if (!bridge()) return msg(NO_BRIDGE, 'err');
    msg('بنتأكد من الكود…');
    try {
      const d = await window.resetBridge.verify(email, code);
      if (!d || !d.ok) return msg((d && d.error) || 'الكود غير صحيح أو انتهت صلاحيته.', 'err');
      const sel = el('resetUser');
      sel.innerHTML = '';
      (d.admins || []).forEach((a) => {
        const opt = document.createElement('option');
        opt.value = String(a.id);
        opt.textContent = a.displayName || a.username;
        sel.appendChild(opt);
      });
      el('resetStep3').style.display = (d.admins || []).length ? 'block' : 'none';
      msg(d.message || 'اتأكدنا منك. اختار الحساب وحط كلمة مرور جديدة.', 'ok');
    } catch (_e) {
      msg('مافيش اتصال. الاستعادة محتاجة إنترنت؛ الدخول بالاسم وكلمة المرور شغّال عادي.', 'err');
    }
  };

  window.ownerResetApply = async function () {
    const p1 = el('resetPass').value || '';
    const p2 = el('resetPass2').value || '';
    const userId = el('resetUser').value;
    const policy = policyError(p1);
    if (policy) return msg(policy, 'err');
    if (p1 !== p2) return msg('تأكيد كلمة المرور مش مطابق', 'err');
    if (!userId) return msg('اختار الحساب الأول', 'err');
    if (!bridge()) return msg(NO_BRIDGE, 'err');
    msg('بنغيّر كلمة المرور…');
    try {
      const d = await window.resetBridge.apply(userId, p1);
      if (!d || !d.ok) return msg((d && d.error) || 'ما نفعش تغيير كلمة المرور.', 'err');
      el('resetPass').value = '';
      el('resetPass2').value = '';
      el('resetCode').value = '';
      msg(`✓ اتغيّرت. ادخل بـ «${d.username}» وكلمة المرور الجديدة.`, 'ok');
      setTimeout(() => {
        const modal = el('forgotModal');
        if (modal) modal.classList.remove('show');
      }, 2500);
    } catch (_e) {
      msg('مافيش اتصال بعملية التطبيق. حاول تاني.', 'err');
    }
  };
})();
