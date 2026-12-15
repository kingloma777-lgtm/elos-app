  async function loadMobileLinkStatus() {
    try {
      const res = await fetch('http://127.0.0.1:' + (window.ELOS_PORT || 48572) + '/mobile-link/status', {
        headers: { 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' }
      });
      const data = await res.json();
      const statusEl = document.getElementById('mobile-link-status');
      if (data.linked) {
        // ⚠️ البريد المولّد مش بريد المستخدم — عرضه كإنه بريده كان بيخلّي
        //    المالك يفتكر إنه مسجّل وهو مش مسجّل.
        const emailLine = data.isGenerated
          ? '<span style="color: var(--text-secondary); font-size: 13px;">معرّف مؤقت من البرنامج — سجّل بريدك من «البيانات ← بريد المحل»</span>'
          : `<span style="color: var(--text-secondary); font-size: 13px;">البريد: ${data.email}</span>`;
        statusEl.innerHTML = `
          <div style="padding: 12px; background: rgba(34,197,94,0.1); border: 1px solid rgba(34,197,94,0.3); border-radius: 10px; display: flex; justify-content: space-between; align-items: center;">
            <div>
              <span style="color: var(--success); font-weight: bold;">✅ مربوط بالموبايل</span>
              <br>${emailLine}
            </div>
            <button onclick="unlinkMobileApp()" style="padding: 8px 16px; background: rgba(239,68,68,0.15); color: #EF4444; border: 1px solid rgba(239,68,68,0.3); border-radius: 8px; cursor: pointer; font-size: 13px; font-family: inherit;">🔓 إلغاء الربط</button>
          </div>`;
        document.getElementById('generate-link-btn').textContent = '🔄 إعادة عرض QR Code';
      }
    } catch(e) {}
  }

  // ─────────────────────────────────────────
  // Mobile-link error UI helpers
  // ─────────────────────────────────────────
  function showMobileLinkError(technicalMessage) {
    const errBox = document.getElementById('mobile-link-error');
    const detailsBox = document.getElementById('mobile-link-error-details');
    const toggle = document.getElementById('mobile-link-error-toggle');
    if (errBox) errBox.style.display = 'block';
    if (detailsBox) {
      detailsBox.textContent = technicalMessage || 'No details';
      detailsBox.style.display = 'none';
    }
    if (toggle) toggle.textContent = '▼ تفاصيل تقنية للدعم';
  }
  function hideMobileLinkError() {
    const errBox = document.getElementById('mobile-link-error');
    if (errBox) errBox.style.display = 'none';
  }
  window.toggleMobileLinkErrorDetails = function() {
    const detailsBox = document.getElementById('mobile-link-error-details');
    const toggle = document.getElementById('mobile-link-error-toggle');
    if (!detailsBox || !toggle) return;
    const open = detailsBox.style.display !== 'none';
    detailsBox.style.display = open ? 'none' : 'block';
    toggle.textContent = open ? '▼ تفاصيل تقنية للدعم' : '▲ إخفاء التفاصيل التقنية';
  };

  // 🔐 هيدرز المسارات المحلية: توكن التشغيلة + جلسة المستخدم (المسارات دي للمدير بس — P3 D4)
  function mobileLinkHeaders(json) {
    const h = { 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' };
    const sid = localStorage.getItem('sessionId');
    if (sid) h['x-session-id'] = sid;
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }

  function drawMobileQr(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    document.getElementById('qr-canvas').innerHTML = qr.createImgTag(6, 16);
    document.getElementById('qr-container').style.display = 'block';
  }

  let _mobileQrTimer = null;
  // QR v2 (P3 §8.1): توكن 5 دقايق لمرة واحدة — مفيش إيميل ولا باسورد في الـ QR ولا على الشاشة (قرار 4)
  async function generateMobileLink() {
    const btn = document.getElementById('generate-link-btn');
    const originalLabel = '🔗 إنشاء رابط الربط';
    hideMobileLinkError();
    btn.disabled = true;
    btn.textContent = '⏳ جاري الإنشاء...';

    try {
      const port = window.ELOS_PORT || 48572;
      const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/generate', {
        method: 'POST',
        headers: mobileLinkHeaders(false)
      });
      const data = await res.json();

      if (!data.success) {
        showMobileLinkError(data.error || 'Unknown error');
        btn.textContent = originalLabel;
        btn.disabled = false;
        return;
      }

      const legacyBtn = `<button onclick="showLegacyMobileCredentials()" style="margin-top: 10px; padding: 6px 14px; background: transparent; color: var(--text-secondary); border: 1px dashed var(--border-color, rgba(148,163,184,0.4)); border-radius: 8px; cursor: pointer; font-size: 12px; font-family: inherit;">إظهار بيانات الدخول القديمة</button>`;
      if (_mobileQrTimer) { clearTimeout(_mobileQrTimer); _mobileQrTimer = null; }

      if (data.v2 && data.qr) {
        drawMobileQr(data.qr);
        const until = data.expiresAt ? new Date(data.expiresAt).toLocaleTimeString('ar-EG-u-nu-latn', { hour: '2-digit', minute: '2-digit' }) : '';
        document.getElementById('link-credentials').innerHTML = `
          <p><strong>امسح الكود من تطبيق ELOS على موبايلك.</strong></p>
          <p style="color: var(--text-secondary); font-size: 13px;">⏳ الكود لمرة واحدة وصالح 5 دقايق${until ? ` (لحد ${until})` : ''}. لو خلص دوس «إعادة عرض QR Code».</p>
          <p style="color: var(--text-secondary); font-size: 12px;">تطبيق الموبايل قديم ومش بيقرا الكود؟ حدّثه — أو استخدم البيانات القديمة (للضرورة بس).</p>
          ${legacyBtn}
        `;
        // التوكن بينتهي بعد 5 دقايق — نخفي الـ QR عشان محدش يمسح كود ميت
        _mobileQrTimer = setTimeout(() => {
          const c = document.getElementById('qr-canvas');
          if (c) c.innerHTML = '<div style="padding: 40px; color: var(--text-secondary);">⌛ الكود انتهى — دوس «إعادة عرض QR Code»</div>';
        }, 5 * 60 * 1000);
      } else {
        document.getElementById('qr-container').style.display = 'block';
        document.getElementById('qr-canvas').innerHTML = '';
        const why = data.reason === 'proxy_outdated' ? 'سيرفر المزامنة لسه ماتحدّثش للربط الآمن.'
          : (data.reason === 'no_token' ? 'الجهاز لسه ما سجّلش على خدمة المزامنة.' : 'مقدرناش نعمل كود ربط آمن دلوقتي.');
        document.getElementById('link-credentials').innerHTML = `
          <p style="color: var(--warning, #F59E0B);"><strong>⚠️ ${why}</strong> اتأكد من النت وجرّب تاني.</p>
          ${legacyBtn}
        `;
      }

      btn.textContent = '🔄 إعادة عرض QR Code';
      btn.disabled = false;

      loadMobileLinkStatus();
    } catch(e) {
      showMobileLinkError(e.message || String(e));
      btn.textContent = originalLabel;
      btn.disabled = false;
    }
  }

  // QR v1 القديم {u,e,p} — ورا تأكيد صريح (قرار 4)، لموبايل قديم مش بيفهم v2
  const _escMl = (v) => { const d = document.createElement('div'); d.textContent = v == null ? '' : String(v); return d.innerHTML; };
  window.showLegacyMobileCredentials = async function() {
    if (!confirm('بيانات الدخول القديمة فيها باسورد حساب المحل.\nأي حد يشوفها أو يصوّر الشاشة يقدر يدخل على حسابك من أي موبايل.\n\nاستخدمها بس لو تطبيق الموبايل قديم ومش بيقرا الكود الجديد. تكمل؟')) return;
    try {
      const port = window.ELOS_PORT || 48572;
      const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/legacy-credentials', {
        method: 'POST',
        headers: mobileLinkHeaders(false)
      });
      const data = await res.json();
      if (!data.success) { showMobileLinkError(data.error || 'Unknown error'); return; }
      if (_mobileQrTimer) { clearTimeout(_mobileQrTimer); _mobileQrTimer = null; }
      drawMobileQr(data.qr);
      document.getElementById('link-credentials').innerHTML = `
        <p style="color: var(--warning, #F59E0B); font-size: 13px;">⚠️ بيانات قديمة — اقفل الشاشة دي بعد ما تخلص، وحدّث تطبيق الموبايل في أقرب وقت.</p>
        <p><strong>البريد:</strong> <span dir="ltr">${_escMl(data.email)}</span></p>
        <p><strong>كلمة المرور:</strong> <span dir="ltr">${_escMl(data.password)}</span></p>
      `;
    } catch (e) {
      showMobileLinkError(e.message || String(e));
    }
  };

  // 📧 ربط بريد شخصي + كلمة مرور من اختيار المستخدم — الدخول على الموبايل بدون QR
  window.setPersonalLogin = async function() {
    const email = (document.getElementById('personal-email-input')?.value || '').trim().toLowerCase();
    const pass = document.getElementById('personal-pass-input')?.value || '';
    const pass2 = document.getElementById('personal-pass2-input')?.value || '';
    const out = document.getElementById('personal-login-result');
    const btn = document.getElementById('personal-login-btn');
    const fail = (m) => { if (out) out.innerHTML = `<span style="color:#EF4444;">✖ ${m}</span>`; };

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return fail('اكتب بريداً إلكترونياً صحيحاً');
    if (pass.length < 8 || !/[a-zA-Z]/.test(pass) || !/[0-9]/.test(pass)) return fail('كلمة المرور: 8 أحرف على الأقل وتحتوي حرفاً ورقماً على الأقل');
    if (pass !== pass2) return fail('تأكيد كلمة المرور غير متطابق');

    btn.disabled = true;
    const origLabel = btn.textContent;
    btn.textContent = '⏳ جاري الربط...';
    try {
      const port = window.ELOS_PORT || 48572;
      const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/set-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' },
        body: JSON.stringify({ email, password: pass })
      });
      const data = await res.json();
      if (!data.success) return fail(data.error || 'فشل ربط البريد');

      if (out) out.innerHTML = `<span style="color: var(--success);">✅ اتسجّل! بريد محلك بقى <b dir="ltr">${data.email}</b> — بيه تسترجع بياناتك، وبيه كمان تدخل على تطبيق الموبايل.</span>`;
      document.getElementById('personal-pass-input').value = '';
      document.getElementById('personal-pass2-input').value = '';

      // رجّع الوضع لـ«مربوط»: اللافتة تتحدّث والفورم يتخفي تاني
      if (typeof loadShopEmailStatus === 'function') loadShopEmailStatus();

      // إعادة رسم الـ QR (v2 — من غير باسورد) لمن يفضّل المسح بدل الكتابة
      if (document.getElementById('qr-container')?.style.display === 'block') generateMobileLink();
      loadMobileLinkStatus();
      loadShopEmailStatus();
    } catch (e) {
      fail(e.message || String(e));
    } finally {
      btn.disabled = false;
      btn.textContent = origLabel;
    }
  };

  async function unlinkMobileApp() {
    if (!confirm('هل أنت متأكد من إلغاء ربط الموبايل؟\nستحتاج لإعادة الربط مرة أخرى.')) return;

    try {
      const port = window.ELOS_PORT || 48572;
      const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/reset', {
        method: 'POST',
        headers: { 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' }
      });
      const data = await res.json();

      if (data.success) {
        document.getElementById('mobile-link-status').innerHTML = `
          <div style="padding: 12px; background: rgba(239,68,68,0.1); border: 1px solid rgba(239,68,68,0.3); border-radius: 10px;">
            <span style="color: #EF4444; font-weight: bold;">🔓 تم إلغاء الربط</span>
            <br><span style="color: var(--text-secondary); font-size: 13px;">يمكنك ربط جهاز جديد الآن</span>
          </div>`;
        document.getElementById('qr-container').style.display = 'none';
        document.getElementById('link-credentials').innerHTML = '';
        document.getElementById('generate-link-btn').textContent = '📱 إنشاء رابط الربط';
      }
    } catch(e) {
      alert('فشل إلغاء الربط: ' + e.message);
    }
  }

  async function linkByCode() {
    const codeInput = document.getElementById('link-code-input');
    const code = codeInput.value.trim().toUpperCase();
    const resultEl = document.getElementById('link-code-result');

    if (!code || code.length < 6) {
      resultEl.innerHTML = '<span style="color: #EF4444;">❌ الكود يجب أن يكون 6 أحرف على الأقل</span>';
      return;
    }

    resultEl.innerHTML = '<span style="color: var(--text-secondary);">⏳ جارٍ التحقق...</span>';

    try {
      const port = window.ELOS_PORT || 48572;
      const res = await fetch('http://127.0.0.1:' + port + '/mobile-link/link-by-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' },
        body: JSON.stringify({ code: code })
      });
      const data = await res.json();

      if (data.success) {
        resultEl.innerHTML = '<span style="color: var(--success);">✅ ' + data.message + '</span>';
        codeInput.value = '';
        loadMobileLinkStatus();
      } else {
        resultEl.innerHTML = '<span style="color: #EF4444;">❌ ' + (data.error || 'فشل الربط') + '</span>';
      }
    } catch(e) {
      resultEl.innerHTML = '<span style="color: #EF4444;">❌ خطأ: ' + e.message + '</span>';
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 📧 حالة بريد المحل — بوابة الاسترجاع
  // ─────────────────────────────────────────────────────────────
  // 🔴 الشاشة القديمة كانت بتقول «✅ مربوط بالموبايل» وتعرض البريد المولّد
  //    `shop_…@elos-mobile.app`. النطاق ده **مالوش صندوق وارد** — مجرد معرّف
  //    البرنامج بيعمله لنفسه أول إقلاع. فالمالك كان بيشوف علامة صح ويطمّن،
  //    وهو في الحقيقة مالوش أي طريق يسترجع بيه داتاه. الحالة هنا بتفرّق.
  // ✅ الحالة الطبيعية (بريد مربوط) مالهاش فعل مطلوب — فالفورم بيتخفي
  //    ويفضل زرار تغيير. الفورم الفاضي تحت لافتة «مسجّل» كان بيخلّي
  //    العميل يفتكر إن لسه مطلوب منه حاجة.
  function setShopEmailMode(linked) {
    const form = document.getElementById('shop-email-form');
    const actions = document.getElementById('shop-email-linked-actions');
    const cancel = document.getElementById('shop-email-cancel-btn');
    const btn = document.getElementById('personal-login-btn');
    if (form) form.style.display = linked ? 'none' : 'flex';
    if (actions) actions.style.display = linked ? 'flex' : 'none';
    if (cancel) cancel.style.display = linked ? 'inline-flex' : 'none';
    if (btn) btn.textContent = linked ? '💾 احفظ البريد الجديد' : '📧 سجّل البريد';
  }

  window.showShopEmailForm = function () {
    const form = document.getElementById('shop-email-form');
    const actions = document.getElementById('shop-email-linked-actions');
    if (form) form.style.display = 'flex';
    if (actions) actions.style.display = 'none';
    const input = document.getElementById('personal-email-input');
    if (input) input.focus();
  };

  window.hideShopEmailForm = function () {
    ['personal-email-input', 'personal-pass-input', 'personal-pass2-input'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const out = document.getElementById('personal-login-result');
    if (out) out.innerHTML = '';
    setShopEmailMode(true);
  };

  async function loadShopEmailStatus() {
    const el = document.getElementById('shop-email-status');
    if (!el) return;
    try {
      const res = await fetch('http://127.0.0.1:' + (window.ELOS_PORT || 48572) + '/mobile-link/status', {
        headers: { 'X-Elos-Local': window.ELOS_LOCAL_TOKEN || localStorage.getItem('ELOS_LOCAL_TOKEN') || '' }
      });
      const d = await res.json();
      if (d.recoveryReady) {
        el.innerHTML = `
          <div style="padding: 14px 16px; background: rgba(34,197,94,0.1); border: 1px solid rgba(34,197,94,0.3); border-radius: 10px;">
            <div style="color: var(--success); font-weight: bold;">✅ بريد المحل مسجّل</div>
            <div style="color: var(--text-secondary); font-size: 13px; margin-top: 4px;">
              <span dir="ltr">${d.email}</span> — تقدر تسترجع بياناتك بيه على جهاز جديد.
            </div>
          </div>`;
        setShopEmailMode(true);
      } else {
        el.innerHTML = `
          <div style="padding: 14px 16px; background: rgba(245,158,11,0.1); border: 1px solid rgba(245,158,11,0.35); border-radius: 10px;">
            <div style="color: #f59e0b; font-weight: bold;">⚠️ لسه ما سجّلتش بريد محلك</div>
            <div style="color: var(--text-secondary); font-size: 13px; margin-top: 4px; line-height: 1.7;">
              لو الجهاز ده باظ أو اتسرق، <b>مافيش حاجة تثبت إن المحل بتاعك</b> —
              والنسخ الاحتياطية اللي على نفس الجهاز بتروح معاه.
              ${d.isGenerated ? '<br>البرنامج عامل لنفسه معرّف مؤقت — ده مش بريد ومفيش حاجة بتوصله.' : ''}
            </div>
          </div>`;
        setShopEmailMode(false);
      }
    } catch (_) { el.innerHTML = ''; }
  }
  window.loadShopEmailStatus = loadShopEmailStatus;

  // ─────────────────────────────────────────────────────────────
  // ☁️ النسخة السحابية — الحالة والرفع الفوري
  // ─────────────────────────────────────────────────────────────
  // 🔴 الحالة مرئية بقصد: رفع بيفشل في صمت لشهور معناه محل فاكر نفسه محمي
  //    وهو مش محمي. آخر رفعة ناجحة إمتى، وآخر خطأ كان إيه — الاتنين هنا.
  async function loadCloudBackupStatus() {
    const el = document.getElementById('cloudBackupStatus');
    const btn = document.getElementById('cloudBackupBtn');
    if (!el) return;
    try {
      const res = await fetch('elos-db://cloud-backup/status');
      const d = await res.json();
      if (!d.configured) {
        el.innerHTML = '<span style="color:#f59e0b;">الجهاز لسه ما سجّلش على خدمة المزامنة — الرفع متوقف</span>';
        if (btn) btn.disabled = true;
        return;
      }
      if (btn) btn.disabled = false;
      if (d.lastAt) {
        const when = new Date(d.lastAt).toLocaleString('ar-EG-u-nu-latn');
        el.innerHTML = `آخر رفعة: <b>${when}</b>` +
          (d.lastStatus ? ` · <span style="color: var(--text-secondary);">${d.lastStatus}</span>` : '');
      } else {
        el.innerHTML = '<span style="color:#f59e0b;">لسه مافيش نسخة اترفعت</span>' +
          (d.lastStatus ? ` · ${d.lastStatus}` : '');
      }
    } catch (_) {
      el.textContent = 'تعذّر قراءة الحالة';
    }
  }
  window.loadCloudBackupStatus = loadCloudBackupStatus;

  window.cloudBackupNow = async function () {
    const btn = document.getElementById('cloudBackupBtn');
    const out = document.getElementById('cloudBackupResult');
    const orig = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري الرفع…'; }
    if (out) out.innerHTML = '<span style="color: var(--text-secondary);">بناخد نسخة طازة وبنرفعها…</span>';
    try {
      const res = await fetch('elos-db://cloud-backup/upload-now', { method: 'POST' });
      const d = await res.json();
      if (d.uploaded && d.photosStripped) {
        // النسخة كاملة عدّت السقف — اترفعت من غير صور شراء الأجهزة
        out.innerHTML = `<span style="color:#f59e0b;">⚠️ اترفعت من غير صور شراء الأجهزة (${(d.bytes / 1048576).toFixed(elosDp())} ميجا) — الاسترجاع من السحابة مش هيرجّع ${Number(d.strippedPhotos) || 0} صورة شراء؛ النسخة المحلية كاملة</span>`;
      } else if (d.uploaded) {
        out.innerHTML = `<span style="color: var(--success);">✅ اترفعت (${(d.bytes / 1048576).toFixed(elosDp())} ميجا)</span>`;
      } else if (d.reason === 'too_large') {
        out.innerHTML = `<span style="color:#EF4444;">✖ النسخة أكبر من الحد المسموح (${(d.bytes / 1048576).toFixed(1)} من ${(d.maxBytes / 1048576).toFixed(0)} ميجا) — كلّم الدعم</span>`;
      } else if (d.reason === 'not_configured') {
        out.innerHTML = '<span style="color:#f59e0b;">الجهاز مش مسجّل على خدمة المزامنة</span>';
      } else if (d.reason === 'empty_db') {
        out.innerHTML = '<span style="color:#f59e0b;">مفيش بيانات على الجهاز ده لسه — مفيش حاجة تترفع. لو بتسترجع محلك، نزّل النسخة السحابية الأول.</span>';
      } else {
        out.innerHTML = `<span style="color:#EF4444;">✖ ${d.error || d.reason || 'ما اترفعتش'}</span>`;
      }
    } catch (e) {
      out.innerHTML = `<span style="color:#EF4444;">✖ ${e.message || e}</span>`;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
      loadCloudBackupStatus();
    }
  };

  // ─────────────────────────────────────────────────────────────
  // ⏪ الرجوع لنسخة أقدم من السحابة
  // ─────────────────────────────────────────────────────────────
  // 🔴 ده **مش** «استرجاع محل». الجهاز مرخّص وعنده توكن، فالعملية دي
  //    مالهاش علاقة بالبريد ولا بحد النقلات — دي رجوع لنسخة من داتا
  //    نفس المحل. عشان كده مسارها هنا مش في شاشة التفعيل.
  function fmtWhen(at) {
    if (!at) return 'تاريخ غير معروف';
    try { return new Date(at).toLocaleString('ar-EG-u-nu-latn'); } catch (_) { return at; }
  }
  function fmtSize(b) {
    const n = Number(b || 0);
    return n ? (n / 1048576).toFixed(elosDp()) + ' ميجا' : '';
  }

  window.loadCloudRestoreList = async function () {
    const box = document.getElementById('cloudRestoreList');
    const msg = document.getElementById('cloudRestoreMsg');
    const btn = document.getElementById('cloudRestoreListBtn');
    if (!box) return;
    if (msg) msg.innerHTML = '';
    box.innerHTML = '<span style="color: var(--text-secondary); font-size:13px;">بنجيب القايمة…</span>';
    if (btn) btn.disabled = true;
    try {
      const res = await fetch('elos-db://restore/cloud-list');
      const d = await res.json();
      if (!d.success) {
        box.innerHTML = `<span style="color:#f59e0b;">${d.error || 'ما قدرناش نجيب القايمة'}</span>`;
        return;
      }
      const items = d.backups || [];
      if (!items.length) {
        box.innerHTML = '<span style="color:#f59e0b;">مافيش نسخ على السحابة لحد دلوقتي — ارفع نسخة الأول.</span>';
        return;
      }
      items.sort((x, y) => String(y.at || '').localeCompare(String(x.at || '')));
      box.innerHTML = items.map((f) => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px;
                    padding:9px 11px; margin-bottom:6px; border:1px solid var(--border);
                    border-radius:9px; background:var(--bg-secondary);">
          <div style="min-width:0;">
            <div style="font-size:13px; font-weight:600;">${fmtWhen(f.at)}</div>
            <div style="font-size:11.5px; color:var(--text-secondary); word-break:break-all;">
              ${f.name}${f.size ? ' · ' + fmtSize(f.size) : ''}
            </div>
          </div>
          <button class="btn btn-secondary" style="white-space:nowrap;"
                  onclick="cloudRestorePick('${String(f.name).replace(/'/g, "\'")}', ${d.branchId || 1})">
            ارجع لدي
          </button>
        </div>`).join('');
    } catch (e) {
      box.innerHTML = `<span style="color:#EF4444;">✖ ${e.message || e}</span>`;
    } finally {
      if (btn) btn.disabled = false;
    }
  };

  window.cloudRestorePick = async function (name, branchId) {
    const msg = document.getElementById('cloudRestoreMsg');
    // 🔴 تأكيد صريح: العملية دي بتستبدل قاعدة البيانات الحالية.
    //    التوقيع (message, title) — مش العكس.
    //    ومفيش fallback لـ`confirm()` الأصلي بقصد: بيجمّد الكتابة في إلكترون
    //    (اتشال من 12 موضع قبل كده). لو الهيلبر مش موجود، بنوقف بأمان.
    if (typeof window.showConfirm !== 'function') {
      if (msg) msg.innerHTML = '<span style="color:#EF4444;">مش قادر أعرض تأكيد — اقفل الصفحة وافتحها تاني.</span>';
      return;
    }
    const ok = await window.showConfirm(
      'هيتم استبدال بياناتك الحالية بالنسخة دي بعد إعادة تشغيل البرنامج. ' +
      'نسخة الجهاز الحالية بتتحفظ جنبها للرجوع، بس أي شغل بعد تاريخ النسخة دي مش هيبقى موجود.',
      'الرجوع لنسخة أقدم');
    if (!ok) return;

    if (msg) msg.innerHTML = '<span style="color: var(--text-secondary);">بننزّل النسخة ونفحصها…</span>';
    try {
      const res = await fetch('elos-db://restore/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId: branchId || 1, name }),
      });
      const d = await res.json();
      if (!d.success) {
        if (msg) msg.innerHTML = `<span style="color:#EF4444;">✖ ${d.error || 'ما نفعش'}</span>`;
        return;
      }
      if (msg) {
        msg.innerHTML = '<span style="color: var(--success);">✅ النسخة اتنزّلت واتفحصت — ' +
          'هتتركّب أول ما البرنامج يفتح تاني.</span> ' +
          '<button class="btn btn-primary" style="margin-inline-start:8px;" onclick="cloudRestoreRestart()">اقفل وافتح دلوقتي</button>';
      }
    } catch (e) {
      if (msg) msg.innerHTML = `<span style="color:#EF4444;">✖ ${e.message || e}</span>`;
    }
  };

  window.cloudRestoreRestart = function () {
    if (window.authBridge && typeof window.authBridge.restartApp === 'function') return window.authBridge.restartApp();
    if (window.authBridge && typeof window.authBridge.quitApp === 'function') return window.authBridge.quitApp();
    alert('اقفل البرنامج وافتحه عشان النسخة تتركّب.');
  };

  // ☁️ P1: «نضّف السحابة» على مرحلتين (مراجعة Fable C1-4): الزرار الأول بيكتب وقت الطلب
  //    (syncCloudCleanupRequestedAt) والمزامنة **بتعدّ بس**؛ لما العدّ يخلص بنعرض «لقينا N صف قديم»
  //    وزرار تأكيد تاني بيكتب syncCloudCleanupConfirmedAt = نفس وقت الطلب — ساعتها بس المسح بيبدأ.
  //    الصندوق كله للمدير بس: بيظهر لو راوت sync/cloud-accuracy رد 200 (السيرفر بيرفض غير المدير).
  const _esc = (v) => String(v == null ? '' : v).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const _cloudPost = async (payload) => {
    const res = await fetch('elos-db://settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || !r.success) throw new Error(r.error || 'ما اتحفظش');
    return r;
  };
  const CLEANUP_BLOCKED_AR = {
    too_new: 'الجهاز ده لسه متحدّث من أقل من أسبوع — الفحص هيبدأ لوحده بعد ما يكمّل أسبوع.',
    initial_sync: 'مستنيين أول مزامنة كاملة تخلص على الجهاز ده.',
    branch_sync: 'مستنيين مزامنة الفروع تلحق (الجهاز لسه بيستلم/بيبعت بيانات الفروع).',
  };

  function renderCloudCleanup(c) {
    const out = document.getElementById('cloud-cleanup-result');
    if (!out || !c) return;
    const phase = c.phase;
    if (!phase) { out.innerHTML = ''; return; }
    if (c.blocked && (phase === 'counting' || phase === 'deleting' || (phase === 'counted' && c.confirmed === c.request))) {
      out.innerHTML = `<span style="color: var(--text-secondary);">⏳ ${_esc(CLEANUP_BLOCKED_AR[c.blocked] || c.blocked)}</span>`;
      return;
    }
    const guarded = (c.guarded || []).length
      ? `<div style="color:#F59E0B;margin-top:4px;">⚠️ وقفنا من غير مسح في: ${_esc(c.guarded.join('، '))} (فرق كبير غريب — كلّم الدعم).</div>` : '';
    if (phase === 'counting') { out.innerHTML = `<span style="color: var(--text-secondary);">🔎 بنعدّ الصفوف القديمة في السحابة… (مفيش مسح لسه)</span>${guarded}`; return; }
    if (phase === 'counted') {
      if (c.confirmed === c.request) { out.innerHTML = '<span style="color: var(--success);">✅ اتأكّد — المسح هيبدأ مع المزامنة الجاية.</span>'; return; }
      out.innerHTML = `<div>🧾 لقينا <b>${Number(c.total) || 0}</b> صف قديم في السحابة اتمسح من البرنامج قبل التحديث.</div>${guarded}
        <button class="btn btn-danger" style="margin-top:8px;padding:8px 16px;border-radius:8px;cursor:pointer;font-family:inherit;" onclick="confirmCloudCleanup()">🗑️ أكّد مسح ${Number(c.total) || 0} صف</button>`;
      out.dataset.request = c.request || '';
      out.dataset.total = String(Number(c.total) || 0);
      return;
    }
    if (phase === 'deleting') { out.innerHTML = `<span style="color: var(--text-secondary);">🧹 بنمسح على دفعات… (فاضل في الطابور ${Number(c.pending_deletes) || 0})</span>${guarded}`; return; }
    if (phase === 'finished') { out.innerHTML = `<span style="color: var(--success);">✅ السحابة نضيفة${c.total ? ` — اتشال ${Number(c.total)} صف قديم` : ' — مالقيناش صفوف قديمة'}.</span>${guarded}`; return; }
    if (phase === 'unsupported') { out.innerHTML = '<span style="color: var(--text-secondary);">ℹ️ سيرفر المزامنة لسه مش بيدعم الفحص ده — هيشتغل بعد تحديث السيرفر.</span>'; return; }
    out.innerHTML = '';
  }

  window.requestCloudCleanup = async function () {
    const out = document.getElementById('cloud-cleanup-result');
    if (!confirm('هنعدّ الأول العمليات اللي في السحابة واتمسحت من البرنامج (من غير ما نمسح حاجة)، وبعدها هتأكّد بنفسك. نكمّل؟')) return;
    try {
      const p = (n) => String(n).padStart(2, '0');
      const d = new Date();
      const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      await _cloudPost({ syncCloudCleanupRequestedAt: stamp });
      if (out) out.innerHTML = '<span style="color: var(--success);">✅ العدّ هيبدأ مع المزامنة الجاية — ارجع هنا تشوف النتيجة وتأكّد.</span>';
    } catch (e) {
      if (out) out.innerHTML = `<span style="color:#EF4444;">✖ ${_esc(e.message || e)}</span>`;
    }
  };

  window.confirmCloudCleanup = async function () {
    const out = document.getElementById('cloud-cleanup-result');
    const request = out && out.dataset.request;
    const total = out && out.dataset.total;
    if (!request) return;
    if (!confirm(`هنمسح ${total} صف قديم من السحابة (اتمسحوا من البرنامج قبل كده). المسح من السحابة مالوش رجوع. متأكد؟`)) return;
    try {
      await _cloudPost({ syncCloudCleanupConfirmedAt: request });
      if (out) out.innerHTML = '<span style="color: var(--success);">✅ اتأكّد — المسح هيبدأ مع المزامنة الجاية وبيكمّل لوحده على دفعات.</span>';
    } catch (e) {
      if (out) out.innerHTML = `<span style="color:#EF4444;">✖ ${_esc(e.message || e)}</span>`;
    }
  };

  // 🏢 جهاز الإدارة بس: الفروع اللي يرفعها نيابة عنها (syncUploadForBranches — مقفول افتراضي).
  //    H2: فرع ليه ديسكتوب بيبلّغ إنه شغّال → الاختيار مقفول (مفيش كاتبين لنفس الفرع)، وفرع نشط
  //    من غير ديسكتوب ومش متعلّم → تحذير إن أرقامه مش بتتحدّث على الموبايل.
  //    LOW-1: فرع ديسكتوبه أقدم من 4.1.0 (حركاته بتوصل بس مابيعملش check-in) → ملاحظة هنا بس.
  function renderUploadBranches(state) {
    const box = document.getElementById('sync-upload-branches');
    const list = document.getElementById('sync-upload-branches-list');
    const warn = document.getElementById('sync-stale-branches-warning');
    const branches = (state && state.isHq && state.branches) || [];
    if (warn) {
      const stale = branches.filter(b => b.stale);
      warn.style.display = stale.length ? '' : 'none';
      warn.innerHTML = stale.map(b => `⚠️ فرع ${_esc(b.name)} مالوش ديسكتوب مربوط بالسحابة وأرقامه مش بتتحدّث — فعّل رفعه من هنا`).join('<br>');
    }
    if (!box || !list) return;
    if (!branches.length) { box.style.display = 'none'; return; }
    list.innerHTML = branches.map(b => {
      const note = b.has_desktop ? ` <span style="color: var(--text-secondary); font-size: 12px;">(ليه ديسكتوب شغّال${b.last_checkin ? ' — آخر ظهور ' + _esc(b.last_checkin) : ''})</span>`
        : b.old_desktop ? ` <span style="color: #F59E0B; font-size: 12px;">(فرع ${_esc(b.name)} ديسكتوبه قديم — حدّثه لـ 4.1.1 عشان أرقامه تظهر على الموبايل)</span>` : '';
      return `<label style="display:flex;align-items:center;gap:8px;margin:4px 0;cursor:${b.has_desktop ? 'not-allowed' : 'pointer'};">
          <input type="checkbox" data-branch="${Number(b.branch_id)}" ${b.uploading ? 'checked' : ''} ${b.has_desktop ? 'disabled' : ''}> ${_esc(b.name)}${note}
        </label>`;
    }).join('');
    list.querySelectorAll('input[type=checkbox]').forEach(cb => cb.addEventListener('change', async () => {
      const ids = [...list.querySelectorAll('input[type=checkbox]:checked:not(:disabled)')].map(x => Number(x.dataset.branch));
      try {
        await _cloudPost({ syncUploadForBranches: JSON.stringify(ids) });
        if (typeof showToast === 'function') showToast('اتحفظ ✅', 'success');
        loadSyncUploadBranches();
      } catch (e) { if (typeof showToast === 'function') showToast(e.message || 'ما اتحفظش', 'error'); }
    }));
    box.style.display = '';
  }

  async function loadSyncUploadBranches() {
    const box = document.getElementById('cloud-accuracy-box');
    if (!box) return;
    try {
      const u = window.currentUser || JSON.parse(localStorage.getItem('currentUser') || 'null');
      if (u && u.role && u.role !== 'admin') { box.style.display = 'none'; return; }
    } catch (_) { /* السيرفر هو الحكم */ }
    try {
      const res = await fetch('elos-db://sync/cloud-accuracy');
      if (!res.ok) { box.style.display = 'none'; return; }
      const state = await res.json();
      if (!state || !state.success) { box.style.display = 'none'; return; }
      box.style.display = '';
      renderCloudCleanup(state.cleanup);
      renderUploadBranches(state);
    } catch (_) { box.style.display = 'none'; }
  }

  // Load status when mobile / data tab is shown
  const origSwitchTab = window.switchTab;
  if (origSwitchTab) {
    window.switchTab = function(tab) {
      origSwitchTab(tab);
      if (tab === 'mobile' || tab === 'connection') { loadMobileLinkStatus(); loadSyncUploadBranches(); }
      if (tab === 'data' || tab === 'backup') { loadShopEmailStatus(); loadCloudBackupStatus(); }
    };
  }

