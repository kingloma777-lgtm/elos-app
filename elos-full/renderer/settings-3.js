  // ═══════════════════════════════════════════════════════════════
  // 💬 واتساب أوتوماتيك — لوحة الإعدادات (بتكلم main/whatsapp-service.js عبر window.elosWA)
  // ═══════════════════════════════════════════════════════════════
  let _waPanelInited = false;
  let _waLastStatus = null;
  const _waRemoteClient = localStorage.getItem('elos_mode') === 'client' && !!localStorage.getItem('elos_server_ip');
  const _waRemoteBridge = {
    getStatus: async () => {
      const res = await fetch('elos-db://wa-status');
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    onStatusUpdate: () => {}
  };

  // صفحة الإعدادات بتتحمّل جوه iframe، والـ preload bridge متعرّض على النافذة الأصلية.
  // بنجيب elosWA من window أو parent أو top (نفس نمط printBridge/authBridge فوق).
  function getWA() {
    // الجهاز الفرعي لا ينشئ جلسة Baileys ثانية؛ يقرأ الحالة الحية من الرئيسي.
    if (_waRemoteClient) return _waRemoteBridge;
    try { if (window.elosWA) return window.elosWA; } catch (e) {}
    try { if (window.parent && window.parent.elosWA) return window.parent.elosWA; } catch (e) {}
    try { if (window.top && window.top.elosWA) return window.top.elosWA; } catch (e) {}
    return null;
  }
  window.getWA = getWA; // متاحة للـ onclick في الجداول المولّدة

  async function initWhatsAppPanel() {
    const wa = getWA();
    if (!wa) {
      document.getElementById('waStatusLine').textContent = '⚠️ الخدمة غير متاحة (وضع العميل — بتشتغل على جهاز السيرفر فقط)';
      return;
    }
    await waLoadSettingsIntoForm();
    waRefreshStatus();
    if (!_waRemoteClient) waRefreshLists();
    if (!_waPanelInited) {
      _waPanelInited = true;
      wa.onStatusUpdate((s) => { _waLastStatus = s; waRenderStatus(s); });
      // تحديث دوري خفيف طالما اللوحة مفتوحة — يظهر سبب توقف الإرسال + حالة الطابور
      setInterval(() => {
        const panel = document.getElementById('whatsappPanel');
        if (panel && panel.classList.contains('active')) {
          waRefreshStatus();
          if (!_waRemoteClient) waRefreshLists();
        }
      }, 8000);
    }
  }

  async function waLoadSettingsIntoForm() {
    try {
      const res = await fetch('elos-db://settings?category=whatsapp');
      const s = res.ok ? await res.json() : {};
      document.getElementById('waRiskAccepted').checked = s.whatsappRiskAccepted === '1';
      document.getElementById('waEnabled').checked = s.whatsappEnabled === '1';
      document.getElementById('waMode').value = s.whatsappMode || 'inbound_first';
      document.getElementById('waAutoSend').checked = s.whatsappAutoSend === '1';
      document.getElementById('waKeyword').value = s.whatsappKeyword || 'فاتورة';
      document.getElementById('waDailyCap').value = s.whatsappDailyCap || '50';
      document.getElementById('waWarmup').checked = (s.whatsappWarmupEnabled || '1') === '1';
      document.getElementById('waMinDelay').value = s.whatsappMinDelaySec || '10';
      document.getElementById('waWindowStart').value = s.whatsappSendWindowStart != null ? s.whatsappSendWindowStart : '0';
      document.getElementById('waWindowEnd').value = s.whatsappSendWindowEnd || '24';
      document.getElementById('waNoReplyLimit').value = s.whatsappNoReplyLimit != null ? s.whatsappNoReplyLimit : '0';
      document.getElementById('waFooterText').value = s.whatsappFooterText || '';
      const fmtEl = document.getElementById('waInvoiceFormat');
      if (fmtEl) fmtEl.value = s.whatsappInvoiceFormat === 'image' ? 'image' : 'pdf';
      await debtLoadSettingsIntoForm();
    } catch (e) { console.error('[WA] load settings failed:', e); }
  }

  // 💸 تذكير المديونية — الإعدادات الأربعة (الافتراضي: القالب فاضي = الرسالة الجاهزة، 7 أيام، إرفاق، 20/يوم)
  async function debtLoadSettingsIntoForm() {
    if (!document.getElementById('debtTemplate')) return;
    try {
      const res = await fetch('elos-db://settings');
      const s = res.ok ? await res.json() : {};
      document.getElementById('debtTemplate').value = s.debtReminderTemplate || '';
      document.getElementById('debtCooldown').value = s.debtReminderCooldownDays != null && s.debtReminderCooldownDays !== '' ? s.debtReminderCooldownDays : '7';
      document.getElementById('debtDailyLimit').value = s.debtReminderDailyLimit || '20';
      const att = s.debtReminderAttachStatement;
      document.getElementById('debtAttach').checked = !(att === '0' || att === 'false' || att === false);
    } catch (e) { console.error('[WA] load debt settings failed:', e); }
  }

  async function saveDebtSettings() {
    try {
      const cd = parseInt(document.getElementById('debtCooldown').value, 10);
      const dl = parseInt(document.getElementById('debtDailyLimit').value, 10);
      const tpl = document.getElementById('debtTemplate').value;
      if (tpl.length > 2000) { showToast('نص الرسالة طويل — الحد 2000 حرف', 'warning'); return; }
      const payload = {
        debtReminderTemplate: tpl.trim(),
        debtReminderCooldownDays: String(Number.isFinite(cd) && cd >= 0 ? cd : 7),
        debtReminderDailyLimit: String(Number.isFinite(dl) && dl >= 1 ? dl : 20),
        debtReminderAttachStatement: document.getElementById('debtAttach').checked ? '1' : '0'
      };
      const res = await fetch('elos-db://settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!res.ok) throw new Error('فشل الحفظ');
      const msg = document.getElementById('debtSavedMsg');
      if (msg) { msg.style.display = 'block'; setTimeout(() => { msg.style.display = 'none'; }, 1500); }
    } catch (e) { showToast('تعذر حفظ إعدادات المديونية: ' + e.message, 'error'); }
  }

  async function saveWaSettings() {
    try {
      const riskOk = document.getElementById('waRiskAccepted').checked;
      const enabledEl = document.getElementById('waEnabled');
      // مفيش تفعيل من غير إقرار المخاطرة
      if (enabledEl.checked && !riskOk) {
        enabledEl.checked = false;
        showToast('⚠️ لازم توافق على إقرار المخاطرة الأول', 'warning');
      }
      const payload = {
        whatsappRiskAccepted: riskOk ? '1' : '0',
        whatsappEnabled: enabledEl.checked ? '1' : '0',
        whatsappMode: document.getElementById('waMode').value,
        whatsappAutoSend: document.getElementById('waAutoSend').checked ? '1' : '0',
        whatsappKeyword: document.getElementById('waKeyword').value.trim() || 'فاتورة',
        whatsappDailyCap: document.getElementById('waDailyCap').value || '50',
        whatsappWarmupEnabled: document.getElementById('waWarmup').checked ? '1' : '0',
        whatsappMinDelaySec: document.getElementById('waMinDelay').value || '10',
        whatsappSendWindowStart: document.getElementById('waWindowStart').value || '0',
        whatsappSendWindowEnd: document.getElementById('waWindowEnd').value || '24',
        whatsappNoReplyLimit: document.getElementById('waNoReplyLimit').value || '0',
        whatsappFooterText: document.getElementById('waFooterText').value,
        whatsappInvoiceFormat: document.getElementById('waInvoiceFormat')?.value === 'image' ? 'image' : 'pdf'
      };
      await fetch('elos-db://settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const msg = document.getElementById('waSettingsSavedMsg');
      msg.style.display = 'block';
      setTimeout(() => { msg.style.display = 'none'; }, 1500);
      // لو اتفعّلت الخدمة دلوقتي — ابدأ الاتصال
      { const wa = getWA(); if (enabledEl.checked && wa && !_waRemoteClient) wa.startPairing().then(waRenderStatus).catch(() => {}); }
      waRefreshStatus();
    } catch (e) { showToast('تعذر حفظ الإعدادات: ' + e.message, 'error'); }
  }

  async function waRefreshStatus() {
    const wa = getWA(); if (!wa) return;
    try { const s = await wa.getStatus(); _waLastStatus = s; waRenderStatus(s); } catch (e) {}
  }

  function waRenderStatus(s) {
    if (!s) return;
    const line = document.getElementById('waStatusLine');
    const qrBox = document.getElementById('waQrBox');
    const qrImg = document.getElementById('waQrImg');
    const pairBtn = document.getElementById('waPairBtn');
    const pauseBtn = document.getElementById('waPauseBtn');
    const logoutBtn = document.getElementById('waLogoutBtn');
    if (!line) return;

    const labels = {
      disconnected: '⚫ غير متصل',
      connecting: '🟡 جاري الاتصال…',
      waiting_qr: '📷 في انتظار مسح الـ QR',
      connected: '🟢 متصل',
      logged_out: '🔴 تم فك الربط من التليفون — اعمل ربط من جديد'
    };
    let txt = labels[s.status] || s.status;
    if (s.status === 'connected' && s.number) txt += ` — الرقم: ${s.number}`;
    if (s.paused) txt += ' | ⏸️ الإرسال متوقف مؤقتاً';
    // ⚠️ الرقم ده هو السقف **الفعلي** — وممكن يكون أقل من اللي المستخدم
    // كاتبه بسبب تدرّج الإحماء. من غير الشرح، الشكوى بتبقى «حاططه 50
    // وبيقف عند 10».
    txt += ` | اتبعت النهارده: ${s.sentToday}/${s.dailyCap}`;
    if (s.warmup && s.warmup.active) {
      txt += ` (إحماء — اليوم ${s.warmup.day + 1} من ${s.warmup.days}، سقفك ${s.warmup.configured})`;
    }
    if (s.pendingCount > 0) txt += ` | في الطابور: ${s.pendingCount}`;
    if (s.workerSkip) txt += ` | ⏳ ${s.workerSkip}`;
    line.textContent = txt;

    const capHint = document.getElementById('waCapHint');
    if (capHint) {
      const wu = s.warmup;
      capHint.textContent = !wu ? ''
        : !wu.enabled ? 'تدرّج الإحماء مقفول — السقف اللي فوق شغّال من أول يوم.'
        : wu.active ? `النهارده ${wu.cap} رسالة بس (إحماء — اليوم ${wu.day + 1} من ${wu.days})، وبعدين ${wu.configured}.`
        : 'الإحماء خلص — السقف اللي فوق شغّال بالكامل.';
      capHint.style.color = (wu && wu.active) ? 'var(--warning, #f59e0b)' : 'var(--text-secondary)';
    }

    if (s.status === 'waiting_qr' && s.qr) { qrBox.style.display = 'block'; qrImg.src = s.qr; }
    else { qrBox.style.display = 'none'; }

    pairBtn.style.display = (s.status === 'connected') ? 'none' : 'inline-block';
    logoutBtn.style.display = (s.status === 'connected') ? 'inline-block' : 'none';
    pauseBtn.style.display = (s.status === 'connected') ? 'inline-block' : 'none';
    pauseBtn.textContent = s.paused ? '▶️ استئناف الإرسال' : '⏸️ إيقاف مؤقت';
    pauseBtn.style.background = s.paused ? '#10b981' : '#f59e0b';
    if (_waRemoteClient) {
      pairBtn.style.display = 'none';
      logoutBtn.style.display = 'none';
      pauseBtn.style.display = 'none';
      txt += ' | مُدار من الجهاز الرئيسي';
      line.textContent = txt;
    }
  }

  async function waStartPairing() {
    if (_waRemoteClient) { showToast('اربط واتساب أو افصل الربط من الجهاز الرئيسي', 'info'); return; }
    const wa = getWA();
    if (!wa) { showToast('⚠️ خدمة واتساب مش متاحة — أعد تشغيل البرنامج أو تأكد إنك على جهاز السيرفر', 'error'); return; }
    const riskOk = document.getElementById('waRiskAccepted').checked;
    if (!riskOk) { showToast('⚠️ لازم توافق على إقرار المخاطرة الأول', 'warning'); return; }
    document.getElementById('waStatusLine').textContent = '🟡 جاري الاتصال…';
    try { const s = await wa.startPairing(); waRenderStatus(s); }
    catch (e) { showToast('تعذر بدء الربط: ' + e.message, 'error'); }
  }

  async function waLogout() {
    if (_waRemoteClient) { showToast('فك الربط متاح من الجهاز الرئيسي فقط', 'info'); return; }
    const wa = getWA(); if (!wa) return;
    if (!confirm('فك ربط واتساب ومسح الجلسة من الجهاز ده؟')) return;
    try { const s = await wa.logout(); waRenderStatus(s); showToast('تم فك الربط', 'success'); }
    catch (e) { showToast('تعذر فك الربط: ' + e.message, 'error'); }
  }

  async function waTogglePause() {
    if (_waRemoteClient) { showToast('التحكم في الإرسال متاح من الجهاز الرئيسي فقط', 'info'); return; }
    const wa = getWA(); if (!wa) return;
    try {
      const cur = _waLastStatus && _waLastStatus.paused;
      await wa.togglePause(!cur);
      waRefreshStatus();
    } catch (e) {}
  }

  const WA_STATUS_AR = {
    pending: '⏳ في الانتظار', sending: '📤 جاري الإرسال', sent: '✅ اتبعت',
    failed: '❌ فشلت', bad_phone: '📵 رقم غير صالح', no_whatsapp: '🚫 مفيش واتساب',
    cancelled: '🗑️ ملغية', skipped_no_reply: '⏭️ اتخطت (مفيش ردود)', circuit_breaker: '🛑 إيقاف تلقائي',
    conn_open: '🟢 تم الربط', conn_close: '🔌 انقطع الاتصال', send_error: '⚠️ خطأ إرسال', conn_reply: '💬 رد وارد'
  };

  // «إعادة» ممكن تترفض (مثلاً تذكير المديونية بيتعاد من صفحة المديونيات) — نعرض السبب بدل ما نسكت
  function waRetryDone(res) {
    if (res && res.success === false && res.error) showToast(res.error, 'warning');
    return waRefreshLists();
  }

  async function waRefreshLists() {
    const wa = getWA(); if (!wa) return;
    try {
      const [queue, logs] = await Promise.all([wa.queueList(50), wa.logList(100)]);
      const esc = (t) => String(t == null ? '' : t).replace(/[<>&"]/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;'}[c]));
      const qEl = document.getElementById('waQueueTable');
      document.getElementById('waQueueCount').textContent = `(${queue.filter(r => r.status === 'pending').length} في الانتظار)`;
      qEl.innerHTML = queue.length === 0 ? '<div style="color:var(--text-secondary)">الطابور فاضي</div>' :
        '<table style="width:100%;border-collapse:collapse">' +
        '<tr style="color:var(--text-secondary);font-size:12px"><th style="text-align:right;padding:6px">فاتورة</th><th style="text-align:right">العميل</th><th style="text-align:right">الرقم</th><th style="text-align:right">الحالة</th><th></th></tr>' +
        queue.map(r => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
          <td style="padding:6px">${esc(r.invoice_number || r.id)}</td>
          <td>${esc(r.customer_name || '-')}</td>
          <td dir="ltr">${esc(r.phone_e164 || r.phone_raw || '-')}</td>
          <td title="${esc(r.last_error || '')}">${WA_STATUS_AR[r.status] || esc(r.status)}</td>
          <td style="text-align:left;white-space:nowrap">
            ${['failed','cancelled','no_whatsapp'].includes(r.status) ? `<button class="btn" style="font-size:11px;padding:3px 8px" onclick="getWA().queueRetry(${r.id}).then(waRetryDone)">🔄 إعادة</button>` : ''}
            ${['pending','failed'].includes(r.status) ? `<button class="btn" style="font-size:11px;padding:3px 8px" onclick="getWA().queueCancel(${r.id}).then(waRefreshLists)">🗑️ إلغاء</button>` : ''}
          </td></tr>`).join('') + '</table>';

      const lEl = document.getElementById('waLogTable');
      lEl.innerHTML = logs.length === 0 ? '<div style="color:var(--text-secondary)">لا يوجد سجل بعد</div>' :
        '<table style="width:100%;border-collapse:collapse">' +
        '<tr style="color:var(--text-secondary);font-size:12px"><th style="text-align:right;padding:6px">الوقت</th><th style="text-align:right">فاتورة</th><th style="text-align:right">الرقم</th><th style="text-align:right">الحالة</th><th style="text-align:right">تفاصيل</th></tr>' +
        logs.map(r => `<tr style="border-top:1px solid rgba(255,255,255,0.06)">
          <td style="padding:6px;white-space:nowrap">${esc(r.created_at)}</td>
          <td>${esc(r.invoice_number || '-')}</td>
          <td dir="ltr">${esc(r.phone_e164 || '-')}</td>
          <td>${WA_STATUS_AR[r.status] || esc(r.status)}</td>
          <td style="color:var(--text-secondary)">${esc(r.detail || '')}</td></tr>`).join('') + '</table>';
    } catch (e) { console.error('[WA] refresh lists failed:', e); }
  }

