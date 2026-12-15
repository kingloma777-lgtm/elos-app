    // ═══════════════════════════════════════════════════════════════
    // ⚙️ ELOS SETTINGS SYSTEM v2.1
    // ═══════════════════════════════════════════════════════════════

    let currentTab = 'general';

    // ═══════════════════════════════════════════════════════════════
    // 🎯 TAB SWITCHING
    // ═══════════════════════════════════════════════════════════════
    // ملاحظة: خريطة رؤوس الأقسام بقت `SECTIONS` تحت — `TAB_META` القديمة
    // كانت مدخل لكل لوحة، والدمج خلاها بلا استعمال فاتشالت.

    // alias قديم للتوافق (لو في أي استدعاء متبقّي)
    function openSetting(tabName) { switchTab(tabName); }
    function backToSettings() {}

    // ═══════════════════════════════════════════════════════════════
    // 🗂️ الأقسام: 16 لوحة داخل 9 مداخل
    // ═══════════════════════════════════════════════════════════════
    // المشكلة المقيسة: 16 مدخل بوزن واحد ومحتوى بأوزان مختلفة تمامًا —
    // «الطباعة» فيها 34 عنصر تحكم و«الصيانة» فيها **واحد** و«حول البرنامج»
    // **صفر**. النتيجة إن المستخدم بيفتح قسم فيلاقيه فاضي ويفتكر الصفحة
    // مكسورة، وبيلف على 16 مدخل عشان يلاقي إعداد.
    //
    // ⚠️ التنفيذ **ما بينقلش أي HTML**: كل لوحة بتفضل مكانها بالحرف وبكل
    // الـids بتاعتها، واللي بيتغير هو **مين بيتعرض مع مين**. نقل الماركب
    // كان معناه احتمال ضياع إعداد بالصمت في ملف 1,747 سطر.
    const SECTIONS = {
      general:    { icon: '🏢', title: 'عام',                title2: 'هوية المحل والمظهر',
                    desc: 'اسم المحل والشعار والعملة والتاريخ والثيم وحجم الخط',
                    panels: ['general', 'appearance'] },
      printing:   { icon: '🖨️', title: 'الطباعة',            desc: 'الطابعة الحرارية و A4 والباركود — كل نوع فاتورة لوحده',
                    panels: ['printing'] },
      invoices:   { icon: '🧾', title: 'الفواتير',            desc: 'ترقيم الفواتير وفواتير الصيانة والمعاينة',
                    panels: ['invoices'] },
      wallets:    { icon: '💳', title: 'المحافظ والحسابات',   desc: 'المحافظ الإلكترونية والحسابات البنكية والتحويلات',
                    panels: ['wallets'] },
      operations: { icon: '⚙️', title: 'سياسات التشغيل',      desc: 'حدود المخزون وسياسات الصيانة والتنبيهات',
                    panels: ['inventory', 'repairs', 'notifications'] },
      whatsapp:   { icon: '💬', title: 'واتساب',              desc: 'الإرسال التلقائي للفواتير وقوالب رسائل الصيانة',
                    panels: ['whatsapp', 'messaging'] },
      connection: { icon: '🌐', title: 'الاتصال والأجهزة',     desc: 'وضع الشبكة والأجهزة المتصلة وربط الموبايل',
                    panels: ['network', 'mobile'] },
      data:       { icon: '💾', title: 'البيانات',            desc: 'النسخ الاحتياطي والاستعادة وحذف البيانات',
                    panels: ['backup', 'danger'] },
      license:    { icon: '🔑', title: 'الترخيص والبرنامج',   desc: 'معلومات الترخيص والتفعيل والإصدار والدعم',
                    panels: ['license', 'about'] },
    };

    // لوحة → القسم اللي بيحتويها (عشان النداءات القديمة والروابط المباشرة
    // زي `switchTab('appearance')` تفضل شغالة).
    const PANEL_SECTION = {};
    Object.entries(SECTIONS).forEach(([key, s]) => s.panels.forEach(p => { PANEL_SECTION[p] = key; }));

    // محمّلات كل لوحة — كانت شروط `if` على اسم التبويب، وبقت خريطة عشان
    // القسم اللي فيه أكتر من لوحة يشغّل محمّلاتها كلها.
    const PANEL_LOADERS = {
      wallets:       () => { loadWallets(); loadBankAccounts(); },
      invoices:      () => loadInvoiceSettings(),
      network:       () => { loadNetworkSettings(); loadConnectedClients(); loadPairing(); },
      backup:        () => loadBackupHistory(),
      license:       () => { loadLicenseInfo(); loadMachineId(); },
      messaging:     () => initWaTemplateSection(),
      whatsapp:      () => initWhatsAppPanel(),
      appearance:    () => syncThemeButtons(),
    };

    function switchTab(name) {
      // يقبل مفتاح قسم أو مفتاح لوحة قديم
      const sectionKey = SECTIONS[name] ? name : PANEL_SECTION[name];
      const section = SECTIONS[sectionKey];
      if (!section) return;

      currentTab = sectionKey;

      for (const p of section.panels) {
        const load = PANEL_LOADERS[p];
        if (load) { try { load(); } catch (e) { Logger?.warn?.('[Settings] loader failed:', p, e); } }
      }

      document.querySelectorAll('.nav-item').forEach(item => {
        item.classList.toggle('active', item.dataset.tab === sectionKey);
      });

      const headIcon = document.getElementById('contentHeadIcon');
      const headTitle = document.getElementById('contentHeadTitle');
      const headDesc = document.getElementById('contentHeadDesc');
      if (headIcon) headIcon.textContent = section.icon;
      if (headTitle) headTitle.textContent = section.title;
      if (headDesc) headDesc.textContent = section.desc;

      // كل لوحات القسم بتتعرض فوق بعض بترتيب التعريف
      document.querySelectorAll('.panel').forEach(panel => panel.classList.remove('active'));
      for (const p of section.panels) {
        document.getElementById(p + 'Panel')?.classList.add('active');
      }

      const content = document.querySelector('.settings-content');
      section.panels.forEach((panelKey, index) => {
        const panel = document.getElementById(panelKey + 'Panel');
        if (!panel) return;
        panel.dataset.sectionPanelCount = String(section.panels.length);
        panel.dataset.sectionPanelPosition = String(index + 1);
      });
      if (content) content.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }

    // ── تبديل الثيم (فاتح/غامق) ──
    function setAppTheme(theme) {
      if (window.ThemeSync && typeof window.ThemeSync.setTheme === 'function') {
        window.ThemeSync.setTheme(theme);
      } else {
        document.documentElement.setAttribute('data-theme', theme);
        try { localStorage.setItem('elos_theme', theme); } catch(e){}
      }
      // إبلاغ النافذة الأم/الإطارات لمزامنة الثيم
      try { window.dispatchEvent(new CustomEvent('themechange', { detail: { theme } })); } catch(e){}
      try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'theme-change', theme }, '*'); } catch(e){}
      syncThemeButtons();
      showToast(theme === 'light' ? '☀️ تم تفعيل الوضع الفاتح' : '🌙 تم تفعيل الوضع الغامق', 'success');
    }

    function syncThemeButtons() {
      const current = (window.ThemeSync && window.ThemeSync.getTheme)
        ? window.ThemeSync.getTheme()
        : (document.documentElement.getAttribute('data-theme') || 'dark');
      const dark = document.getElementById('themeBtnDark');
      const light = document.getElementById('themeBtnLight');
      if (dark) dark.classList.toggle('active', current !== 'light');
      if (light) light.classList.toggle('active', current === 'light');
    }

    // ── فلترة عناصر الشريط الجانبي بالبحث ──
    let settingsPanelSearchIndex = null;

    // الفهرس بقى **لكل قسم** بدمج نص كل لوحاته — من غير كده البحث بكلمة
    // موجودة في لوحة مدموجة (زي «حافز الفني» جوه «سياسات التشغيل») مايلاقيش
    // حاجة، لأن الفهرس القديم كان بيدوّر على لوحة اسمها زي اسم المدخل.
    function getSettingsPanelSearchIndex() {
      if (settingsPanelSearchIndex) return settingsPanelSearchIndex;
      settingsPanelSearchIndex = new Map();
      Object.entries(SECTIONS).forEach(([key, section]) => {
        const text = section.panels
          .map(p => document.getElementById(p + 'Panel')?.innerText || '')
          .join(' ')
          .toLowerCase();
        settingsPanelSearchIndex.set(key, text);
      });
      return settingsPanelSearchIndex;
    }

    function filterSettingsNav(q) {
      const term = (q || '').trim().toLowerCase();
      const panelSearchIndex = getSettingsPanelSearchIndex();
      let anyVisible = false;
      document.querySelectorAll('#settingsNav .nav-item').forEach(item => {
        const label = (item.querySelector('.nav-item-label')?.textContent || '').toLowerCase();
        const keywords = (item.dataset.search || '').toLowerCase();
        const panelText = panelSearchIndex.get(item.dataset.tab) || '';
        const match = !term || label.includes(term) || keywords.includes(term) || panelText.includes(term);
        item.style.display = match ? '' : 'none';
        if (match) anyVisible = true;
      });
      // إخفاء عناوين المجموعات الفارغة
      document.querySelectorAll('#settingsNav .nav-group').forEach(group => {
        const hasVisible = Array.from(group.querySelectorAll('.nav-item')).some(i => i.style.display !== 'none');
        const title = group.querySelector('.nav-group-title');
        if (title) title.style.display = hasVisible ? '' : 'none';
      });
      const empty = document.getElementById('navEmpty');
      if (empty) empty.style.display = anyVisible ? 'none' : 'block';
    }

    // ═══════════════════════════════════════════════════════════════
    // 💾 SAVE SETTINGS
    // ═══════════════════════════════════════════════════════════════
    async function saveGeneralSettings() {
      await saveAllSettings();
      showToast('تم حفظ الإعدادات العامة', 'success');
    }

    // ✅ حفظ إعدادات الطابعة الحرارية
    // 🔗 تفعيل/تعطيل صفحة متابعة الصيانة — الحفظ العادي + تسجيل المحل على خدمة
//    المزامنة لو أول مرة (الصفحة بتقرا من السحابة). أدمن بس (الراوت بيرفض غيره).
async function onRepairTrackToggle() {
  const cb = document.getElementById('repairTrackEnabled');
  const on = !!cb?.checked;
  const g = document.getElementById('repairTrackShowCostGroup');
  if (g) g.style.opacity = on ? '1' : '.5';
  if (!on && document.getElementById('repairTrackShowCost')) document.getElementById('repairTrackShowCost').checked = false;
  await savePrinterSettings();
  if (!on) return;
  try {
    const r = await fetch('elos-db://repair-track/enable', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'فشل التفعيل');
    if (d.provisioned) showToast('✅ صفحة المتابعة شغّالة — التذاكر بتتزامن للسحابة دلوقتي', 'success');
    else showToast('⚠️ الإعداد اتحفظ لكن تسجيل المحل على الخدمة فشل — اتأكد من الإنترنت وجرّب تاني' + (d.error ? ' (' + d.error + ')' : ''), 'warning');
  } catch (e) {
    showToast('⚠️ ' + (e.message || 'فشل تفعيل صفحة المتابعة'), 'warning');
  }
}

// ═══════════════════════════════════════════════════════════════
// 📍 أرقام وعناوين إضافية للمحل — صفوف (اسم اختياري + قيمة + مسح)
// ═══════════════════════════════════════════════════════════════
function _extraContactsParse(raw) {
  let o = raw;
  if (typeof raw === 'string') { try { o = JSON.parse(raw); } catch (_) { o = null; } }
  o = o || {};
  return { phones: Array.isArray(o.phones) ? o.phones : [], addresses: Array.isArray(o.addresses) ? o.addresses : [] };
}
function _extraContactRow(kind, item) {
  const row = document.createElement('div');
  row.className = 'extra-contact-row';
  row.style.cssText = 'display:flex;gap:8px;margin-top:6px;align-items:center';
  const label = document.createElement('input');
  label.type = 'text'; label.className = 'form-input'; label.dataset.role = 'label';
  label.placeholder = kind === 'phones' ? 'الاسم (مثلاً: واتساب)' : 'الاسم (مثلاً: فرع المعادي)';
  label.style.cssText = 'flex:0 0 32%';
  label.value = (item && item.label) || '';
  const value = document.createElement('input');
  value.type = kind === 'phones' ? 'tel' : 'text'; value.className = 'form-input'; value.dataset.role = 'value';
  value.placeholder = kind === 'phones' ? '01xxxxxxxxx' : 'الشارع - المنطقة - المدينة';
  if (kind === 'phones') value.dir = 'ltr';
  value.style.cssText = 'flex:1';
  value.value = (item && item.value) || '';
  const del = document.createElement('button');
  del.type = 'button'; del.className = 'btn btn-secondary btn-sm'; del.textContent = '🗑️'; del.title = 'مسح';
  del.onclick = () => { row.remove(); savePrinterSettings(); };
  label.onchange = value.onchange = () => savePrinterSettings();
  row.append(label, value, del);
  return row;
}
function renderExtraContacts(raw) {
  const data = _extraContactsParse(raw);
  [['phones', 'extraPhonesList'], ['addresses', 'extraAddressesList']].forEach(([kind, id]) => {
    const box = document.getElementById(id);
    if (!box) return;
    box.innerHTML = '';
    data[kind].forEach(it => box.appendChild(_extraContactRow(kind, it)));
  });
}
window.addExtraContact = function (kind) {
  const box = document.getElementById(kind === 'phones' ? 'extraPhonesList' : 'extraAddressesList');
  if (!box) return;
  const row = _extraContactRow(kind, null);
  box.appendChild(row);
  row.querySelector('[data-role="value"]').focus();
};
// الصفوف الفاضية مابتتحفظش — نص JSON فاضي = مفيش إضافات
function readExtraContacts() {
  const read = (id) => Array.from(document.querySelectorAll('#' + id + ' .extra-contact-row')).map(r => ({
    label: (r.querySelector('[data-role="label"]')?.value || '').trim(),
    value: (r.querySelector('[data-role="value"]')?.value || '').trim()
  })).filter(x => x.value);
  const phones = read('extraPhonesList'), addresses = read('extraAddressesList');
  // الصفحة لسه ماتحمّلتش الصفوف (مفيش القسم) → نسيب القيمة المحفوظة زي ما هي
  if (!document.getElementById('extraPhonesList')) {
    try { return JSON.parse(localStorage.getItem('appSettings') || '{}').companyExtraContacts || ''; } catch (_) { return ''; }
  }
  return (phones.length || addresses.length) ? JSON.stringify({ phones, addresses }) : '';
}

// 🖨️ لون الهوية ملوش لازمة في الأبيض والأسود → بيظهر مع «ملون» بس
function toggleA4AccentColor() {
  const g = document.getElementById('a4AccentColorGroup');
  if (g) g.style.display = document.getElementById('a4ColorMode')?.value === 'color' ? '' : 'none';
}
window.toggleA4AccentColor = toggleA4AccentColor;

async function savePrinterSettings() {
      togglePrinterDeviceGroup();
      await saveAllSettings();
      showToast('✅ تم حفظ إعدادات الطابعة', 'success');
    }

    // إظهار/إخفاء قائمة اختيار الطابعة
    function togglePrinterDeviceGroup(forceReload = false) {
      const silentMode = document.getElementById('printerSilentMode')?.checked;
      const deviceGroup = document.getElementById('printerDeviceGroup');
      if (deviceGroup) {
        deviceGroup.style.display = silentMode ? 'block' : 'none';
        // نحمل القائمة فقط لو أول مرة أو طلب تحديث
        const select = document.getElementById('printerDeviceName');
        const hasOptions = select && select.options.length > 1;
        if (silentMode && (!hasOptions || forceReload)) loadPrintersList();
      }
    }

    // الحصول على printBridge من أي سياق متاح
    function getPrintBridge() {
      if (window.printBridge) return window.printBridge;
      try { if (window.parent && window.parent.printBridge) return window.parent.printBridge; } catch(e) {}
      try { if (window.top && window.top.printBridge) return window.top.printBridge; } catch(e) {}
      return null;
    }

    // تحميل قائمة الطابعات المتاحة
    async function loadPrintersList() {
      const select = document.getElementById('printerDeviceName');
      if (!select) return;

      select.innerHTML = '<option value="">⏳ جاري البحث عن الطابعات...</option>';

      try {
        let printers = [];
        const pb = getPrintBridge();

        if (pb) {
          // مباشرة عبر printBridge
          printers = await pb.getPrinters();
        } else {
          // Fallback: جلب من localStorage (يتم حفظها من صفحة POS)
          const cached = localStorage.getItem('_cachedPrinters');
          if (cached) {
            printers = JSON.parse(cached);
            console.log('[PRINTERS] Using cached printers from localStorage');
          }
        }

        // حفظ في localStorage للاستخدام لاحقاً
        if (printers && printers.length > 0) {
          localStorage.setItem('_cachedPrinters', JSON.stringify(printers));
        }

        if (!printers || printers.length === 0) {
          // لو مفيش طابعات، اسمح بالإدخال يدوي
          select.innerHTML = '<option value="">-- اكتب اسم الطابعة يدوياً --</option>';
          // أضف حقل إدخال يدوي
          showManualPrinterInput();
          return;
        }

        select.innerHTML = '<option value="">-- اختر الطابعة --</option>';
        printers.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.name;
          opt.textContent = p.name + (p.isDefault ? ' ⭐ (افتراضية)' : '');
          select.appendChild(opt);
        });

        // استعادة الطابعة المحفوظة
        const saved = select.getAttribute('data-saved') || '';
        if (saved) {
          select.value = saved;
          if (!select.value) {
            const opt = document.createElement('option');
            opt.value = saved;
            opt.textContent = saved + ' ✓';
            select.appendChild(opt);
            select.value = saved;
          }
        }

        // إخفاء الإدخال اليدوي لو كان ظاهر
        const manualInput = document.getElementById('printerManualInput');
        if (manualInput) manualInput.style.display = 'none';

      } catch (e) {
        console.error('[PRINTERS] Error:', e);
        select.innerHTML = '<option value="">-- اكتب اسم الطابعة --</option>';
        showManualPrinterInput();
      }
    }

    // ✅ إظهار/إخفاء طابعة الباركود
    function toggleBarcodePrinterGroup(forceReload = false) {
      const silentMode = document.getElementById('barcodePrinterSilentMode')?.checked;
      const group = document.getElementById('barcodePrinterDeviceGroup');
      if (group) {
        group.style.display = silentMode ? 'block' : 'none';
        const select = document.getElementById('barcodePrinterDeviceName');
        const hasOptions = select && select.options.length > 1;
        if (silentMode && (!hasOptions || forceReload)) loadBarcodePrintersList();
      }
    }

    // تحميل طابعات الباركود
    async function loadBarcodePrintersList() {
      const select = document.getElementById('barcodePrinterDeviceName');
      if (!select) return;
      select.innerHTML = '<option value="">⏳ جاري البحث...</option>';
      try {
        const cached = localStorage.getItem('_cachedPrinters');
        const printers = cached ? JSON.parse(cached) : [];
        if (!printers.length) { select.innerHTML = '<option value="">⚠️ افتح نقطة البيع أولاً</option>'; showManualBarcodePrinterInput(); return; }
        select.innerHTML = '<option value="">-- اختر الطابعة --</option>';
        printers.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.name;
          opt.textContent = p.name + (p.isDefault ? ' ⭐' : '');
          select.appendChild(opt);
        });
        const saved = select.getAttribute('data-saved') || '';
        if (saved) { select.value = saved; if (!select.value) { const opt = document.createElement('option'); opt.value = saved; opt.textContent = saved + ' ✓'; select.appendChild(opt); select.value = saved; } }
      } catch (e) { select.innerHTML = '<option value="">-- اكتب الاسم يدوي --</option>'; showManualBarcodePrinterInput(); }
    }

    // 📄 إظهار/إخفاء خيارات فاتورة A4 حسب المقاس المختار (بيع أو صيانة)
    function toggleA4Group() {
      const on = document.getElementById('posInvoicePaper')?.value === 'a4'
        || document.getElementById('repairInvoicePaper')?.value === 'a4';
      const g = document.getElementById('a4OptionsGroup');
      if (!g) return;
      g.style.display = on ? 'block' : 'none';
      const sel = document.getElementById('a4PrinterDeviceName');
      if (on && sel && sel.options.length <= 1) loadA4PrintersList();
    }

    // تحميل قائمة الطابعات لخانة طابعة A4
    async function loadA4PrintersList() {
      const select = document.getElementById('a4PrinterDeviceName');
      if (!select) return;
      select.innerHTML = '<option value="">⏳ جاري البحث...</option>';
      try {
        let printers = [];
        const pb = getPrintBridge();
        if (pb) printers = await pb.getPrinters();
        if ((!printers || !printers.length)) {
          const cached = localStorage.getItem('_cachedPrinters');
          printers = cached ? JSON.parse(cached) : [];
        }
        select.innerHTML = '<option value="">-- نافذة الطباعة العادية --</option>';
        (printers || []).forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.name;
          opt.textContent = p.name + (p.isDefault ? ' ⭐' : '');
          select.appendChild(opt);
        });
        const saved = select.getAttribute('data-saved') || '';
        if (saved) {
          select.value = saved;
          if (!select.value) {
            const opt = document.createElement('option');
            opt.value = saved; opt.textContent = saved + ' ✓';
            select.appendChild(opt); select.value = saved;
          }
        }
      } catch (e) {
        select.innerHTML = '<option value="">-- نافذة الطباعة العادية --</option>';
      }
    }

    // 🔓 درج الكاش: قائمة الطابعات (مستقلة عن «طباعة مباشرة» — الدرج محتاج طابعة
    // متحددة حتى لو الفواتير بتطلع بنافذة الويندوز، وإلا الأمر بيروح للافتراضية)
    async function loadCashDrawerPrintersList() {
      const select = document.getElementById('cashDrawerPrinter');
      if (!select) return;
      select.innerHTML = '<option value="">⏳ جاري البحث...</option>';
      let printers = [];
      try {
        const pb = getPrintBridge();
        if (pb) printers = await pb.getPrinters();
        if (!printers || !printers.length) {
          const cached = localStorage.getItem('_cachedPrinters');
          printers = cached ? JSON.parse(cached) : [];
        }
      } catch (e) { printers = []; }
      select.innerHTML = '<option value="">-- نفس طابعة الإيصالات --</option>';
      (printers || []).forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = p.name + (p.isDefault ? ' ⭐' : '');
        select.appendChild(opt);
      });
      const saved = select.getAttribute('data-saved') || '';
      if (saved) {
        select.value = saved;
        if (!select.value) {
          const opt = document.createElement('option');
          opt.value = saved; opt.textContent = saved + ' ✓';
          select.appendChild(opt); select.value = saved;
        }
      }
    }

    function toggleCashDrawerCustom() {
      const g = document.getElementById('cashDrawerCustomGroup');
      if (g) g.style.display = document.getElementById('cashDrawerCommand')?.value === 'custom' ? 'block' : 'none';
    }

    // تجربة بالقيم اللي في الشاشة دلوقتي (قبل/من غير الحفظ)
    async function testCashDrawer() {
      const out = document.getElementById('cashDrawerTestResult');
      const pb = getPrintBridge();
      if (!pb || typeof pb.openCashDrawer !== 'function') {
        if (out) out.textContent = '⚠️ تجربة الدرج متاحة من التطبيق المكتبي بس';
        return;
      }
      const drawerPrinter = document.getElementById('cashDrawerPrinter')?.value || '';
      const receiptPrinter = document.getElementById('printerDeviceName')?.value || '';
      if (out) out.textContent = '⏳ بنبعت الأمر...';
      try {
        const res = await pb.openCashDrawer({
          deviceName: drawerPrinter || receiptPrinter || '',
          command: document.getElementById('cashDrawerCommand')?.value || 'both',
          custom: document.getElementById('cashDrawerCustom')?.value || ''
        });
        if (!out) return;
        if (res?.success) {
          out.innerHTML = '✅ الأمر اتبعت للطابعة: <b></b>. لو الدرج مافتحش: اتأكد إن دي الطابعة اللي فيشة الدرج فيها، أو جرّب أمر تاني من القايمة.';
          out.querySelector('b').textContent = res.printerName || '(الافتراضية)';
        } else {
          out.textContent = '❌ ' + (res?.error || 'تعذّر فتح الدرج') + (res?.printerName ? ' — الطابعة: ' + res.printerName : '');
        }
      } catch (e) {
        if (out) out.textContent = '❌ ' + (e?.message || e);
      }
    }

    function showManualBarcodePrinterInput() {
      let c = document.getElementById('barcodePrinterManualInput');
      if (c) { c.style.display = 'block'; return; }
      c = document.createElement('div'); c.id = 'barcodePrinterManualInput'; c.style.cssText = 'margin-top:8px;';
      const savedName = JSON.parse(localStorage.getItem('appSettings') || '{}').barcodePrinterDeviceName || '';
      c.innerHTML = `<input type="text" id="barcodePrinterManualName" class="form-input" placeholder="مثال: Xprinter XP-233B" value="${savedName}" onchange="document.getElementById('barcodePrinterDeviceName').innerHTML='<option value=\\''+this.value+'\\'>'+this.value+'</option>';document.getElementById('barcodePrinterDeviceName').value=this.value;savePrinterSettings();">`;
      document.getElementById('barcodePrinterDeviceGroup').appendChild(c);
    }

    // إدخال يدوي لاسم الطابعة
    function showManualPrinterInput() {
      let container = document.getElementById('printerManualInput');
      if (container) { container.style.display = 'block'; return; }

      container = document.createElement('div');
      container.id = 'printerManualInput';
      container.style.cssText = 'margin-top: 8px;';
      container.innerHTML = `
        <label class="form-label" style="font-size: 12px;">✍️ اكتب اسم الطابعة (كما يظهر في الويندوز)</label>
        <input type="text" id="printerManualName" class="form-input" placeholder="مثال: XP-58C"
               value="${localStorage.getItem('appSettings') ? (JSON.parse(localStorage.getItem('appSettings')).printerDeviceName || '') : ''}"
               onchange="document.getElementById('printerDeviceName').innerHTML='<option value=\\''+this.value+'\\'>'+this.value+'</option>';document.getElementById('printerDeviceName').value=this.value;savePrinterSettings();">
      `;
      document.getElementById('printerDeviceGroup').appendChild(container);
    }

    // ✅ حفظ تلقائي لإعدادات المخزون عند تغيير أي toggle أو قيمة
    async function autoSaveInventorySettings() {
      await saveAllSettings();
      showToast('✅ تم حفظ إعدادات المخزون', 'success');
    }

    // 🏷️ تسعير تلقائي بنسبة ربح (js/auto-price.js) — إعداد شركة واحد بنص JSON
    function autoPricingCountry() {
      return window.ElosCountry
        ? window.ElosCountry.codeFrom({ country: document.getElementById('country')?.value, currency: document.getElementById('currency')?.value })
        : 'EG';
    }
    function readAutoPricing() {
      const pct = (id) => {
        const el = document.getElementById(id);
        const s = String(el?.value ?? '').trim();
        if (s === '') return null;
        const n = Number(s);
        if (!isFinite(n) || n < 0 || n > 1000) { if (el) el.value = ''; return null; }
        return n;
      };
      const r = document.getElementById('autoPricingRound')?.value || 'none';
      return {
        enabled: document.getElementById('autoPricingEnabled')?.checked === true,
        devices: pct('autoPricingDevices'),
        accessories: pct('autoPricingAccessories'),
        repair_parts: pct('autoPricingRepairParts'),
        round: r === 'none' ? 'none' : Number(r)
      };
    }
    function fillAutoPricing(raw) {
      if (!window.ElosAutoPrice || !document.getElementById('autoPricingEnabled')) return;
      const c = window.ElosAutoPrice.normalize(raw, autoPricingCountry());
      document.getElementById('autoPricingEnabled').checked = c.enabled;
      const put = (id, v) => { const el = document.getElementById(id); if (el) el.value = v === null ? '' : v; };
      put('autoPricingDevices', c.devices);
      put('autoPricingAccessories', c.accessories);
      put('autoPricingRepairParts', c.repair_parts);
      document.getElementById('autoPricingRound').value = c.round ? String(c.round) : 'none';
      toggleAutoPricingFields();
    }
    function toggleAutoPricingFields() {
      const g = document.getElementById('autoPricingFields');
      if (g) g.style.opacity = document.getElementById('autoPricingEnabled')?.checked ? '1' : '0.5';
    }
    async function autoSaveAutoPricing() {
      toggleAutoPricingFields();
      await saveAllSettings();
      const c = readAutoPricing();
      showToast(c.enabled
        ? '✅ اتحفظ — سعر البيع هيتملا تلقائي من سعر الشراء للبضاعة الجديدة'
        : '✅ اتحفظ — التسعير التلقائي مقفول', 'success');
    }

    // 🧾 ضريبة القيمة المضافة
    function toggleVatFields() {
      const on = document.getElementById('vatEnabled')?.checked;
      const g = document.getElementById('vatFieldsGroup');
      if (g) g.style.opacity = on ? '1' : '0.5';
    }
    async function autoSaveVatSettings() {
      toggleVatFields();
      const rateEl = document.getElementById('vatRate');
      if (rateEl && !(Number(rateEl.value) > 0)) rateEl.value = 14;
      await saveAllSettings();
      const on = document.getElementById('vatEnabled')?.checked;
      showToast(on
        ? `✅ اتحفظ — الضريبة ${rateEl?.value || 14}% هتتضاف على المبيعات الجديدة والفاتورة هتطلع ضريبية`
        : '✅ اتحفظ — ضريبة القيمة المضافة مقفولة', 'success');
    }

    // 🛡️ سياسة الرصيد السالب للخزنة والمحافظ
    async function autoSaveSafeNegativePolicy() {
      await saveAllSettings();
      const v = document.getElementById('safeNegativePolicy')?.value;
      showToast(v === 'allow_warn'
        ? '✅ اتحفظ — الخزنة والمحافظ ممكن تنزل تحت الصفر مع تحذير'
        : '✅ اتحفظ — أي عملية تخلّي الخزنة أو المحفظة بالسالب هتترفض', 'success');
    }

    async function autoSaveRepairSettings() {
      await saveAllSettings();
      showToast('✅ تم حفظ إعدادات الصيانة', 'success');
    }

    // 📅 أسبوع الرواتب — بيتحفظ لوحده زي الصيانة
    async function autoSavePayrollSettings() {
      await saveAllSettings();
      showToast('✅ تم حفظ إعدادات الرواتب', 'success');
    }

    // 🔴 لوحة الإشعارات كانت **بتضيّع التغيير بالصمت**: الخمس توجلات مالهاش
    // زر حفظ ولا معالج تغيير، وقيمها بتتجمّع جوه `saveAllSettings()` — اللي
    // بتتنده من **أقسام تانية** بس. يعني المستخدم يقلب توجل ويقفل الصفحة
    // فيضيع، أو يحفظ حاجة في «عام» فيتحفظ من غير ما يطلبه.
    // مقيس: قلب `salesNotif` من false لـtrue ← إعادة تحميل بلا حفظ ← رجع false.
    // بقت بتحفظ زي المخزون والصيانة — والتلاتة دلوقتي في نفس القسم.
    async function autoSaveNotificationSettings() {
      await saveAllSettings();
      showToast('✅ تم حفظ إعدادات الإشعارات', 'success');
    }

    // ⭐ نسبة الاسترداد الفعلية لكل فئة — بتوضّح للمستخدم المعدلات بتعني إيه
    function updateLoyaltyRateHint() {
      const hint = document.getElementById('loyaltyRateHint');
      if (!hint) return;
      const pv = Number(document.getElementById('loyaltyPointValueEgp')?.value || 0);
      const pct = (perPoint) => {
        const r = Number(perPoint || 0);
        return (r > 0 && pv > 0) ? ((pv / r) * 100).toFixed(elosDp()) + '%' : '—';
      };
      const dev = pct(document.getElementById('loyaltyEgpPerPointDevices')?.value);
      const acc = pct(document.getElementById('loyaltyEgpPerPointAccessories')?.value);
      const rep = pct(document.getElementById('loyaltyEgpPerPointRepairs')?.value);
      hint.innerHTML = `نسبة الاسترداد الفعلية: الأجهزة <b>${dev}</b> · الإكسسوارات <b>${acc}</b> · الصيانة <b>${rep}</b>`;
    }

    async function autoSaveLoyaltySettings() {
      updateLoyaltyRateHint();
      await saveAllSettings();
      showToast('✅ تم حفظ إعدادات نقاط الولاء', 'success');
    }

    // ⭐ تقليم قيم الولاء قبل الحفظ وكتابة القيمة الفعلية في الخانة — القيم
    //    الغلط (صفر/سالب) كانت بتتحفظ وتتعرض بينما الباك اند يستبدلها صامتاً
    //    بالافتراضي، فصاحب المحل يشوف رقم والنظام يشتغل برقم تاني
    const LOYALTY_FIELD_NAMES = {
      loyaltyEgpPerPointDevices: 'معدل نقاط الأجهزة',
      loyaltyEgpPerPointAccessories: 'معدل نقاط الإكسسوارات',
      loyaltyEgpPerPointRepairs: 'معدل نقاط قطع الغيار',
      loyaltyPointValueEgp: 'قيمة النقطة',
      loyaltyMaxRedeemPercent: 'أقصى نسبة استبدال',
      loyaltyMinRedeemPoints: 'أقل رصيد للاستبدال'
    };

    function clampLoyaltyInput(id, def, min, max, integer) {
      const el = document.getElementById(id);
      let n = Number(el?.value);
      if (!Number.isFinite(n) || n < min) n = def;
      if (max != null && n > max) n = max;
      if (integer) n = Math.floor(n);
      if (el && String(el.value) !== String(n)) {
        el.value = n;
        showToast(`⭐ «${LOYALTY_FIELD_NAMES[id] || id}» اتظبطت على ${n}`, 'warning', 3500);
      }
      return String(n);
    }

    async function saveAllSettings() {
      const settings = {
        // General
        companyName: document.getElementById('companyName').value,
        companyLogo: document.getElementById('companyLogo').value,
        currency: document.getElementById('currency').value,
        // 🌍 الدولة (renderer/js/country.js) — كود الموبايل، الرقم المدني، طرق الدفع…
        country: document.getElementById('country')?.value || (window.ElosCountry ? window.ElosCountry.codeFrom(JSON.parse(localStorage.getItem('appSettings') || '{}')) : 'EG'),
        dateFormat: document.getElementById('dateFormat').value,

        // 🏪 طريقة الشغل — بتخفي أقسام (js/workspace-scope.js · pos.js)
        businessType: document.getElementById('businessType')?.value || 'both',
        branchMode: document.getElementById('branchMode')?.value || 'multi',
        wholesaleEnabled: (document.getElementById('wholesaleEnabled')?.value || 'true') === 'true',
        // 📦 تجميع الأجهزة المتشابهة في كارت واحد في نقطة البيع (عرض بس)
        posGroupDevices: (document.getElementById('posGroupDevices')?.value || 'false') === 'true',
        // 🔢 البيع بالكمية للأجهزة (م4 — docs/device-qty-plan.md)
        deviceQtyMode: (document.getElementById('deviceQtyMode')?.value || 'false') === 'true',
    posSellerPick: (document.getElementById('posSellerPick')?.value || 'false') === 'true',

        // System
        lowStockAlert: document.getElementById('lowStockAlert').checked,
        stockThreshold: document.getElementById('stockThreshold').value,
        preventNegativeStock: document.getElementById('preventNegativeStock').checked,
        lossSalePolicy: document.getElementById('lossSalePolicy')?.value || 'allow_warn',
        // 🛡️ الرصيد السالب في الخزنة والمحافظ (db/safe-negative-guard.js)
        safeNegativePolicy: document.getElementById('safeNegativePolicy')?.value || 'block',
        // 🧾 ضريبة القيمة المضافة على المبيعات
        vatEnabled: document.getElementById('vatEnabled')?.checked || false,
        vatRate: (() => { const v = Number(document.getElementById('vatRate')?.value); return (isFinite(v) && v > 0 && v <= 100) ? v : 14; })(),
        vatNumber: (document.getElementById('vatNumber')?.value || '').trim(),
        // 🏷️ تسعير تلقائي بنسبة ربح — نص JSON (الراوت بيخزّن القيم نصوص)
        ...(document.getElementById('autoPricingEnabled') ? { autoPricing: JSON.stringify(readAutoPricing()) } : {}),

        // 🔧 Repairs
        repairCommissionTiming: document.getElementById('repairCommissionTiming')?.value || 'delivered',
        // 📅 أول يوم في أسبوع الرواتب (الموظفين الأسبوعيين — js/pay-week.js)
        ...(document.getElementById('payrollWeekStart') ? { payrollWeekStart: String(document.getElementById('payrollWeekStart').value || '6') } : {}),

        // ⭐ نقاط الولاء — بنفس حدود الباك اند (numSetting بيرفض ≤ صفر)
        loyaltyEnabled: document.getElementById('loyaltyEnabled')?.checked || false,
        loyaltyEgpPerPointDevices: clampLoyaltyInput('loyaltyEgpPerPointDevices', 100, 0.01),
        loyaltyEgpPerPointAccessories: clampLoyaltyInput('loyaltyEgpPerPointAccessories', 20, 0.01),
        loyaltyEgpPerPointRepairs: clampLoyaltyInput('loyaltyEgpPerPointRepairs', 50, 0.01),
        loyaltyPointValueEgp: clampLoyaltyInput('loyaltyPointValueEgp', 0.5, 0.01),
        loyaltyMaxRedeemPercent: clampLoyaltyInput('loyaltyMaxRedeemPercent', 50, 1, 100, true),
        loyaltyMinRedeemPoints: clampLoyaltyInput('loyaltyMinRedeemPoints', 1, 1, null, true),

        // 🖨️ Printer Settings
        printerSilentMode: document.getElementById('printerSilentMode')?.checked || false,
        printerDeviceName: document.getElementById('printerDeviceName')?.value || '',
        barcodePrinterSilentMode: document.getElementById('barcodePrinterSilentMode')?.checked || false,
        barcodePrinterDeviceName: document.getElementById('barcodePrinterDeviceName')?.value || '',
        printerPaperWidth: document.getElementById('printerPaperWidth')?.value || '80',
        printerFontSize: document.getElementById('printerFontSize')?.value || 'normal',
        printerSilentBodyWidth: document.getElementById('printerSilentBodyWidth')?.value || '',
        printerAutoCut: document.getElementById('printerAutoCut')?.checked || false,
        // 🔓 درج الكاش (فاضي/both = السلوك القديم بالظبط)
        cashDrawerPrinter: document.getElementById('cashDrawerPrinter')?.value || '',
        cashDrawerCommand: document.getElementById('cashDrawerCommand')?.value || 'both',
        cashDrawerCustom: (document.getElementById('cashDrawerCustom')?.value || '').trim(),
        posReceiptTemplate: document.getElementById('posReceiptTemplate')?.value || 'template1',
        posReceiptLanguage: document.getElementById('posReceiptLanguage')?.value || 'ar',
        // 🔢 صيغة الأرقام على كل الفواتير المطبوعة (receipt-builder.js)
        invoiceDigits: document.getElementById('invoiceDigits')?.value === 'arabic' ? 'arabic' : 'latin',

        // 📄 A4 (ورق كبير)
        posInvoicePaper: document.getElementById('posInvoicePaper')?.value || 'thermal',
        a4ColorMode: document.getElementById('a4ColorMode')?.value || 'mono',
        a4AccentColor: document.getElementById('a4AccentColor')?.value || '#1d4ed8',
        a4PrinterDeviceName: document.getElementById('a4PrinterDeviceName')?.value || '',
        a4InvoiceTerms: document.getElementById('a4InvoiceTerms')?.value || '',
        a4HideSignature: document.getElementById('a4HideSignature')?.checked || false,
        a4HideHeaderTax: document.getElementById('a4HideHeaderTax')?.checked || false,
        companyPhone: document.getElementById('companyPhone')?.value || '',
        companyAddress: document.getElementById('companyAddress')?.value || '',
        // 📍 أرقام وعناوين إضافية (فروع/واتساب) — نص JSON (ElosShopContacts)
        companyExtraContacts: readExtraContacts(),
        printerFooterMessage: document.getElementById('printerFooterMessage')?.value || 'شكراً لتعاملكم معنا',
        printerShowDetails: document.getElementById('printerShowDetails')?.checked !== false,
        printerShowSeller: document.getElementById('printerShowSeller')?.checked !== false,
        printerShowClientBalance: document.getElementById('printerShowClientBalance')?.checked !== false,

        // 🔧 Repair Receipt Settings
        repairReceiptTemplate: document.getElementById('repairReceiptTemplate')?.value || 'template1',
        // 🔗 صفحة متابعة الصيانة للعميل (مقفولة افتراضيًا، والتكلفة مقفولة لحد ما المحل يفتحها)
        repairTrackEnabled: document.getElementById('repairTrackEnabled')?.checked === true,
        repairTrackShowCost: document.getElementById('repairTrackShowCost')?.checked === true,
        repairReceiptLanguage: document.getElementById('repairReceiptLanguage')?.value || 'ar',
        repairInvoicePaper: document.getElementById('repairInvoicePaper')?.value || 'thermal',
        repairLabelSize: document.getElementById('repairLabelSize')?.value || '38x25',
        repairLabelStyle: document.getElementById('repairLabelStyle')?.value || 'modern',
        repairLabelOffsetMm: document.getElementById('repairLabelOffsetMm')?.value || '',
        repairReceiptNote: document.getElementById('repairReceiptNote')?.value || '',
        repairWarrantyTerms: document.getElementById('repairWarrantyTerms')?.value || '',
        // 🛡️ مدة الضمان الافتراضية بالأيام (0 = من غير ضمان)
        repairWarrantyDays: String(Math.min(3650, Math.max(0, parseInt(document.getElementById('repairWarrantyDays')?.value || '0', 10) || 0))),
        repairInvoiceFooter: document.getElementById('repairInvoiceFooter')?.value || '',

        // Notifications
        notifications: document.getElementById('notifications').checked,
        sounds: document.getElementById('sounds').checked,
        reminderNotif: document.getElementById('reminderNotif').checked,
        salesNotif: document.getElementById('salesNotif').checked,
        stockNotif: document.getElementById('stockNotif').checked,

        // Backup
        autoBackup: document.getElementById('autoBackup').checked,

        // 🧾 Invoice Template Settings (removed - using thermal printer settings instead)
      };

      // ✅ الحفاظ على الإعدادات المحفوظة من أقسام أخرى (مثل قالب واتساب الصيانة)
      const existingSettings = JSON.parse(localStorage.getItem('appSettings') || '{}');
      if (existingSettings.waRepairTemplate) {
        settings.waRepairTemplate = existingSettings.waRepairTemplate;
      }
      // 🎨 تصميم الملصق: قيمة المصمّم ('' = الأصلي)، ولو المودول مش محمّل نحافظ على القديم
      {
        const _ld = window.ElosLabelDesigner ? window.ElosLabelDesigner.getValue() : null;
        if (_ld !== null) settings.labelLayout = _ld;
        else if (existingSettings.labelLayout) settings.labelLayout = existingSettings.labelLayout;
      }
      // 💱 رمز العملة قبل الحفظ — لو اتغيّر بنعرض على المستخدم إعادة التشغيل
      //    (currency-relabel.js بيقرا الرمز مرة واحدة وقت التحميل).
      const _curBefore = (typeof window.ELOS_CURRENCY?.symbolOf === 'function')
        ? window.ELOS_CURRENCY.symbolOf(existingSettings.currency) : (existingSettings.currency || 'ج.م');
      const _countryBefore = window.ElosCountry ? window.ElosCountry.codeFrom(existingSettings) : 'EG';

      // ✅ حفظ في localStorage (للوصول السريع)
      localStorage.setItem('appSettings', JSON.stringify(settings));
      // 🔊 إعداد «الأصوات» وزرار الكتم السريع في نقطة البيع حالة واحدة (SoundFX في shared.js)
      try { localStorage.setItem('app_sounds', settings.sounds === false ? 'off' : 'on'); } catch (_) {}
      updateHeaderWithSettings(settings);

      // 🔴 إخفاء الأقسام لازم يتطبّق **دلوقتي**.
      //    من غير النداء ده، العميل بيغيّر «نشاط المحل» ويحفظ ومايحصلش
      //    أي حاجة — الأقسام مابتتخفيش غير بعد ما يقفل البرنامج ويفتحه،
      //    فالإعداد بيبان «مش شغال».
      //    الصفحة دي بتتحمّل جوه إطار، والشل (اللي فيه القايمة) هو الأب.
      try {
        const shell = window.top || window.parent || window;
        if (shell.ELOS_SCOPE && typeof shell.ELOS_SCOPE.refresh === 'function') {
          shell.ELOS_SCOPE.refresh();
        } else if (shell.dispatchEvent) {
          shell.dispatchEvent(new Event('elos:scope-changed'));
        }
      } catch (_) { /* إطار من أصل مختلف — الشل هيطبّق عند التحميل الجاي */ }

      // ✅ حفظ في قاعدة البيانات عبر API
      try {
        const res = await fetch('elos-db://settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settings)
        });

        if (!res.ok) {
          const errorText = await res.text();
          console.warn('[SETTINGS] Failed to save to database:', errorText);
          // لا نوقف العملية، فقط ننبه
        } else {
          const data = await res.json();
          console.log('[SETTINGS] Saved to database:', data);
        }
      } catch (error) {
        console.error('[SETTINGS] Error saving to database:', error);
        // لا نوقف العملية، فقط ننبه
      }

      // ✅ تحديث شريط الـ SPA فوراً (الاسم واللوجو) بدون إعادة تشغيل
      try {
        if (window.parent !== window && typeof window.parent.refreshCompanyInfo === 'function') {
          window.parent.refreshCompanyInfo();
        }
      } catch (e) {
        console.warn('[SETTINGS] Could not refresh parent company info:', e);
      }

      // 💱 العملة اتغيّرت → عرض إعادة التشغيل. الرمز بيتبدّل في الواجهة عن طريق
      //    currency-relabel.js اللي بيقرا الإعداد مرة واحدة وقت تحميل الشل، فالصفحات
      //    المفتوحة بتفضل بالرمز القديم لحد ما البرنامج يتفتح تاني.
      try {
        const _curAfter = (typeof window.ELOS_CURRENCY?.symbolOf === 'function')
          ? window.ELOS_CURRENCY.symbolOf(settings.currency) : (settings.currency || 'ج.م');
        const _countryAfter = window.ElosCountry ? window.ElosCountry.codeFrom(settings) : 'EG';
        if (_curAfter !== _curBefore || _countryAfter !== _countryBefore) await offerRestartForCurrency(_curAfter, _countryAfter !== _countryBefore ? _countryAfter : null);
      } catch (e) {
        console.warn('[SETTINGS] currency restart prompt failed:', e);
      }
    }

    // 🔁 إعادة تشغيل بعد تغيير العملة — الصفحة دي جوه إطار، والـpreload (authBridge)
    //    عند الشل بس، فبنبعت له رسالة `elos-restart-app` (نفس مسار إعداد الشبكة).
    async function offerRestartForCurrency(symbol, countryCode) {
      // الصفحة دي مابتحمّلش currency-relabel.js فمفيش ELOS_CURRENCY هنا — خريطة أسماء محلية
      const NAMES = { 'ج.م': 'جنيه مصري', 'ر.س': 'ريال سعودي', 'د.إ': 'درهم إماراتي', 'د.ك': 'دينار كويتي', '$': 'دولار أمريكي', '€': 'يورو' };
      const name = (window.ELOS_CURRENCY?.NAMES?.[symbol]) || NAMES[symbol] || symbol;
      const cp = (countryCode && window.ElosCountry) ? window.ElosCountry.get(countryCode) : null;
      const what = cp ? `الدولة (${cp.flag} ${cp.name}) والعملة (${name})` : `العملة الجديدة (${name})`;
      return offerRestart(`تم حفظ ${what}`, 'الرمز الجديد هيظهر بعد إعادة تشغيل البرنامج');
    }

    async function offerRestart(savedMsg, laterMsg) {
      const ok = (typeof showConfirm === 'function')
        ? await showConfirm(
            `${savedMsg}.
عشان التغيير يظهر في كل شاشات البرنامج لازم إعادة تشغيل.

إعادة التشغيل دلوقتي؟`,
            '🔁 إعادة التشغيل الآن', 'لاحقاً', 'info')
        : confirm(savedMsg + '. إعادة تشغيل البرنامج الآن لتطبيقها؟');
      if (!ok) {
        if (typeof showToast === 'function') showToast(laterMsg, 'warning', 5000);
        return;
      }
      try {
        if (window.authBridge && typeof window.authBridge.restartApp === 'function') {
          window.authBridge.restartApp();
        } else if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'elos-restart-app' }, '*');
        } else if (window.electron?.ipcRenderer) {
          window.electron.ipcRenderer.send('app:restart');
        }
      } catch (e) {
        console.error('[SETTINGS] restart failed:', e);
        if (typeof showToast === 'function') showToast('تعذّر إعادة التشغيل تلقائياً — اقفل البرنامج وافتحه', 'error', 6000);
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 📥 LOAD SETTINGS
    // ═══════════════════════════════════════════════════════════════
    async function loadSettings() {
      // ✅ محاولة جلب الإعدادات من قاعدة البيانات أولاً
      let settings = {};
      try {
        const res = await fetch('elos-db://settings');
        if (res.ok) {
          const dbSettings = await res.json();
          // ✅ الحفاظ على قالب واتساب من localStorage إذا لم يكن موجوداً في قاعدة البيانات
          const existingLocal = JSON.parse(localStorage.getItem('appSettings') || '{}');
          // دمج الإعدادات من قاعدة البيانات
          settings = { ...settings, ...dbSettings };
          if (!settings.waRepairTemplate && existingLocal.waRepairTemplate) {
            settings.waRepairTemplate = existingLocal.waRepairTemplate;
          }
          // حفظ في localStorage للوصول السريع
          localStorage.setItem('appSettings', JSON.stringify(settings));
        }
      } catch (error) {
        console.warn('[SETTINGS] Could not load from database, using localStorage:', error);
      }

      // ✅ إذا لم توجد إعدادات في قاعدة البيانات، استخدم localStorage
      if (Object.keys(settings).length === 0) {
        const saved = localStorage.getItem('appSettings');
        if (saved) {
          settings = JSON.parse(saved);
        } else {
          if (window.ElosLabelDesigner) window.ElosLabelDesigner.init({}); // المصمّم يظهر حتى من غير إعدادات
          fillAutoPricing(null); // التقريب الافتراضي حسب الدولة
          return; // لا توجد إعدادات
        }
      }
      
      // General
      if (settings.companyName) document.getElementById('companyName').value = settings.companyName;
      if (settings.companyLogo) {
        document.getElementById('companyLogo').value = settings.companyLogo;
        document.getElementById('logoPreview').innerHTML = `<img src="${settings.companyLogo}">`;
      }
      // العملاء القدام عندهم كود ISO متخزّن — نحوّله للرمز عشان القايمة تلاقيه
      if (settings.currency) {
        const _sym = (window.ELOS_CURRENCY && window.ELOS_CURRENCY.symbolOf)
          ? window.ELOS_CURRENCY.symbolOf(settings.currency)
          : ({ EGP: 'ج.م', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', USD: '$', EUR: '€' }[String(settings.currency).trim().toUpperCase()] || settings.currency);
        document.getElementById('currency').value = _sym;
      }
      // 🌍 الدولة: المتسجّلة، أو المستنتجة من العملة للعملاء القدام
      if (window.ElosCountry && document.getElementById('country')) {
        document.getElementById('country').value = window.ElosCountry.codeFrom(settings);
      }
      if (settings.dateFormat) document.getElementById('dateFormat').value = settings.dateFormat;

      // الغياب = الافتراضي الواسع (كل الأقسام ظاهرة) — العميل القديم
      // مايتفاجئش بقايمة ناقصة بعد التحديث.
      // 🧵 نوع المحل — للعرض بس، من الترخيص (js/industry.js)
      const _ind = document.getElementById('industry');
      if (_ind && window.ELOS_INDUSTRY) _ind.value = window.ELOS_INDUSTRY.current();
      const _bt = document.getElementById('businessType');
      if (_bt) _bt.value = settings.businessType || 'both';
      const _bm = document.getElementById('branchMode');
      if (_bm) _bm.value = settings.branchMode || 'multi';
      const _we = document.getElementById('wholesaleEnabled');
      if (_we) _we.value = (settings.wholesaleEnabled === false || settings.wholesaleEnabled === 'false') ? 'false' : 'true';
      const _gd = document.getElementById('posGroupDevices');
      if (_gd) _gd.value = (settings.posGroupDevices === true || settings.posGroupDevices === 'true') ? 'true' : 'false';
      const _dq = document.getElementById('deviceQtyMode');
      if (_dq) _dq.value = (settings.deviceQtyMode === true || settings.deviceQtyMode === 'true') ? 'true' : 'false';
      const _sp = document.getElementById('posSellerPick');
      if (_sp) _sp.value = (settings.posSellerPick === true || settings.posSellerPick === 'true') ? 'true' : 'false';

      // System (المخزون فقط)
      document.getElementById('lowStockAlert').checked = settings.lowStockAlert !== false;
      if (settings.stockThreshold) document.getElementById('stockThreshold').value = settings.stockThreshold;
      document.getElementById('preventNegativeStock').checked = settings.preventNegativeStock !== false;
      if (document.getElementById('lossSalePolicy')) document.getElementById('lossSalePolicy').value = settings.lossSalePolicy || 'allow_warn';
      if (document.getElementById('safeNegativePolicy')) document.getElementById('safeNegativePolicy').value = settings.safeNegativePolicy === 'allow_warn' ? 'allow_warn' : 'block';
      // 🧾 ضريبة القيمة المضافة
      if (document.getElementById('vatEnabled')) document.getElementById('vatEnabled').checked = settings.vatEnabled === true || settings.vatEnabled === 'true';
      if (document.getElementById('vatRate')) document.getElementById('vatRate').value = (Number(settings.vatRate) > 0) ? Number(settings.vatRate) : 14;
      if (document.getElementById('vatNumber')) document.getElementById('vatNumber').value = settings.vatNumber || '';
      toggleVatFields();
      // 🏷️ تسعير تلقائي (مش متسجّل → مقفول، والتقريب الافتراضي حسب الدولة)
      fillAutoPricing(settings.autoPricing);

      // 🔧 Repairs
      // 📅 أسبوع الرواتب (مش متسجّل → السبت)
      if (document.getElementById('payrollWeekStart')) {
        const ws = Number(settings.payrollWeekStart);
        document.getElementById('payrollWeekStart').value = (Number.isInteger(ws) && ws >= 0 && ws <= 6) ? String(ws) : '6';
      }
      if (document.getElementById('repairCommissionTiming')) {
        document.getElementById('repairCommissionTiming').value = settings.repairCommissionTiming || 'delivered';
      }

      // ⭐ نقاط الولاء (الـAPI بيرجّع 'true'/'false' كنص أو boolean)
      if (document.getElementById('loyaltyEnabled')) {
        document.getElementById('loyaltyEnabled').checked =
          settings.loyaltyEnabled === true || settings.loyaltyEnabled === 'true';
        const loyaltyDefaults = {
          loyaltyEgpPerPointDevices: '100',
          loyaltyEgpPerPointAccessories: '20',
          loyaltyEgpPerPointRepairs: '50',
          loyaltyPointValueEgp: '0.5',
          loyaltyMaxRedeemPercent: '50',
          loyaltyMinRedeemPoints: '1'
        };
        Object.entries(loyaltyDefaults).forEach(([key, def]) => {
          const el = document.getElementById(key);
          if (el) el.value = settings[key] != null && settings[key] !== '' ? settings[key] : def;
        });
        updateLoyaltyRateHint();
      }

      // 🖨️ Printer Settings
      if (document.getElementById('printerSilentMode')) {
        document.getElementById('printerSilentMode').checked = settings.printerSilentMode || false;
        togglePrinterDeviceGroup();
      }
      if (document.getElementById('barcodePrinterSilentMode')) {
        document.getElementById('barcodePrinterSilentMode').checked = settings.barcodePrinterSilentMode || false;
        if (document.getElementById('barcodePrinterDeviceName') && settings.barcodePrinterDeviceName) {
          document.getElementById('barcodePrinterDeviceName').setAttribute('data-saved', settings.barcodePrinterDeviceName);
        }
        toggleBarcodePrinterGroup();
      }
      if (document.getElementById('printerDeviceName') && settings.printerDeviceName) {
        // سيتم تعيينها بعد تحميل قائمة الطابعات
        document.getElementById('printerDeviceName').setAttribute('data-saved', settings.printerDeviceName);
      }
      if (settings.printerSilentMode) {
        loadPrintersList();
      }
      if (document.getElementById('printerPaperWidth')) {
        document.getElementById('printerPaperWidth').value = settings.printerPaperWidth || '80';
      }
      if (document.getElementById('printerFontSize')) {
        document.getElementById('printerFontSize').value = settings.printerFontSize || 'normal';
      }
      if (document.getElementById('printerSilentBodyWidth')) {
        document.getElementById('printerSilentBodyWidth').value = settings.printerSilentBodyWidth || '';
      }
      if (document.getElementById('printerAutoCut')) {
        document.getElementById('printerAutoCut').checked = settings.printerAutoCut || false;
      }
      if (document.getElementById('cashDrawerPrinter')) {
        document.getElementById('cashDrawerPrinter').setAttribute('data-saved', settings.cashDrawerPrinter || '');
        loadCashDrawerPrintersList();
      }
      if (document.getElementById('cashDrawerCommand')) {
        document.getElementById('cashDrawerCommand').value = settings.cashDrawerCommand || 'both';
        if (!document.getElementById('cashDrawerCommand').value) document.getElementById('cashDrawerCommand').value = 'both';
      }
      if (document.getElementById('cashDrawerCustom')) {
        document.getElementById('cashDrawerCustom').value = settings.cashDrawerCustom || '';
      }
      toggleCashDrawerCustom();
      if (document.getElementById('posReceiptTemplate')) {
        document.getElementById('posReceiptTemplate').value = settings.posReceiptTemplate || 'template1';
      }
      if (document.getElementById('posReceiptLanguage')) {
        document.getElementById('posReceiptLanguage').value = settings.posReceiptLanguage || 'ar';
      }
      if (document.getElementById('invoiceDigits')) {
        document.getElementById('invoiceDigits').value = settings.invoiceDigits === 'arabic' ? 'arabic' : 'latin';
      }
      // 📄 إعدادات الورق الكبير A4
      if (document.getElementById('posInvoicePaper')) {
        document.getElementById('posInvoicePaper').value = settings.posInvoicePaper || 'thermal';
      }
      if (document.getElementById('a4AccentColor')) {
        document.getElementById('a4AccentColor').value = settings.a4AccentColor || '#1d4ed8';
      }
      if (document.getElementById('a4ColorMode')) {
        document.getElementById('a4ColorMode').value = settings.a4ColorMode === 'color' ? 'color' : 'mono';
        toggleA4AccentColor();
      }
      if (document.getElementById('a4InvoiceTerms')) {
        document.getElementById('a4InvoiceTerms').value = settings.a4InvoiceTerms || '';
      }
      if (document.getElementById('a4HideSignature')) {
        document.getElementById('a4HideSignature').checked = settings.a4HideSignature === true;
      }
      if (document.getElementById('a4HideHeaderTax')) {
        document.getElementById('a4HideHeaderTax').checked = settings.a4HideHeaderTax === true;
      }
      if (document.getElementById('a4PrinterDeviceName') && settings.a4PrinterDeviceName) {
        document.getElementById('a4PrinterDeviceName').setAttribute('data-saved', settings.a4PrinterDeviceName);
      }
      toggleA4Group();
      if (document.getElementById('companyPhone')) {
        document.getElementById('companyPhone').value = settings.companyPhone || '';
      }
      if (document.getElementById('companyAddress')) {
        document.getElementById('companyAddress').value = settings.companyAddress || '';
      }
      renderExtraContacts(settings.companyExtraContacts);
      if (document.getElementById('printerFooterMessage')) {
        document.getElementById('printerFooterMessage').value = settings.printerFooterMessage || 'شكراً لتعاملكم معنا';
      }
      if (document.getElementById('printerShowSeller')) {
        document.getElementById('printerShowSeller').checked = settings.printerShowSeller !== false && settings.printerShowSeller !== 'false';
      }
      if (document.getElementById('printerShowClientBalance')) {
        document.getElementById('printerShowClientBalance').checked = settings.printerShowClientBalance !== false && settings.printerShowClientBalance !== 'false';
      }
      if (document.getElementById('printerShowDetails')) {
        document.getElementById('printerShowDetails').checked = settings.printerShowDetails !== false;
      }

      // 🔧 Repair Receipt Settings
      if (document.getElementById('repairReceiptTemplate')) {
        document.getElementById('repairReceiptTemplate').value = settings.repairReceiptTemplate || 'template1';
      }
      if (document.getElementById('repairTrackEnabled')) {
        const on = settings.repairTrackEnabled === true || settings.repairTrackEnabled === 'true';
        document.getElementById('repairTrackEnabled').checked = on;
        document.getElementById('repairTrackShowCost').checked = on && (settings.repairTrackShowCost === true || settings.repairTrackShowCost === 'true');
        const g = document.getElementById('repairTrackShowCostGroup');
        if (g) g.style.opacity = on ? '1' : '.5';
      }
      if (document.getElementById('repairReceiptLanguage')) {
        document.getElementById('repairReceiptLanguage').value = settings.repairReceiptLanguage || 'ar';
      }
      if (document.getElementById('repairInvoicePaper')) {
        document.getElementById('repairInvoicePaper').value = settings.repairInvoicePaper || 'thermal';
      }
      if (document.getElementById('repairLabelOffsetMm')) {
        document.getElementById('repairLabelOffsetMm').value = settings.repairLabelOffsetMm || '';
      }
      if (document.getElementById('repairLabelSize')) {
        document.getElementById('repairLabelSize').value = settings.repairLabelSize || '38x25';
      }
      if (document.getElementById('repairLabelStyle')) {
        document.getElementById('repairLabelStyle').value = settings.repairLabelStyle || 'modern';
      }
      if (window.ElosLabelDesigner) window.ElosLabelDesigner.init(settings);
      if (document.getElementById('repairReceiptNote')) {
        document.getElementById('repairReceiptNote').value = settings.repairReceiptNote || '';
      }
      if (document.getElementById('repairWarrantyTerms')) {
        document.getElementById('repairWarrantyTerms').value = settings.repairWarrantyTerms || '';
      }
      if (document.getElementById('repairWarrantyDays')) {
        const _wd = parseInt(settings.repairWarrantyDays || '0', 10) || 0;
        document.getElementById('repairWarrantyDays').value = _wd > 0 ? String(_wd) : '';
      }
      if (document.getElementById('repairInvoiceFooter')) {
        document.getElementById('repairInvoiceFooter').value = settings.repairInvoiceFooter || '';
      }

      // Notifications
      document.getElementById('notifications').checked = settings.notifications !== false;
      document.getElementById('sounds').checked = settings.sounds !== false;
      document.getElementById('reminderNotif').checked = settings.reminderNotif !== false;
      document.getElementById('salesNotif').checked = settings.salesNotif !== false;
      document.getElementById('stockNotif').checked = settings.stockNotif !== false;
      
      // Backup
      document.getElementById('autoBackup').checked = settings.autoBackup || false;

      // 💱 Transfer Settings
      loadTransferSettings();

      updateHeaderWithSettings(settings);
      updateBackupStatus();
    }

    // 💱 Load transfer settings from DB
    async function loadTransferSettings() {
      try {
        const res = await fetch('elos-db://settings');
        if (!res.ok) return;
        const data = await res.json();
        // data can be object with keys
        const s = data || {};

        const typeEl = document.getElementById('transferCommissionType');
        if (typeEl && s.transferCommissionType) typeEl.value = s.transferCommissionType;

        const types = ['vodafone_cash', 'etisalat_cash', 'orange_cash', 'we_pay', 'instapay', 'other'];
        types.forEach(t => {
          const el = document.getElementById('transferRate_' + t);
          const key = 'transferCommissionRate_' + t;
          if (el && s[key] !== undefined) el.value = s[key];
        });
      } catch (e) {
        console.warn('[SETTINGS] Error loading transfer settings:', e);
      }
    }

    // 💱 Save transfer settings
    async function saveTransferSettings() {
      try {
        const commType = document.getElementById('transferCommissionType')?.value || 'per_1000';
        const types = ['vodafone_cash', 'etisalat_cash', 'orange_cash', 'we_pay', 'instapay', 'other'];

        const settings = {
          transferCommissionType: commType
        };

        types.forEach(t => {
          const el = document.getElementById('transferRate_' + t);
          if (el) settings['transferCommissionRate_' + t] = el.value;
        });

        const res = await fetch('elos-db://settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(settings)
        });

        if (!res.ok) throw new Error(await res.text());

        showToast('تم حفظ إعدادات التحويلات بنجاح', 'success');
      } catch (e) {
        console.error('[SETTINGS] Error saving transfer settings:', e);
        showToast('فشل حفظ إعدادات التحويلات: ' + e.message, 'error');
      }
    }

    function updateHeaderWithSettings(settings) {
      const brandEl = document.querySelector('.brand');
      const logoEl = document.querySelector('.logo');
      
      if (settings.companyName && brandEl) {
        brandEl.textContent = settings.companyName;
        if (/[؀-ۿ]/.test(settings.companyName)) {
          brandEl.style.fontFamily = '"Tajawal", "Cairo", sans-serif';
          brandEl.style.letterSpacing = '0';
        }
      }
      
      if (settings.companyLogo && logoEl) {
        const img = document.createElement('img');
        img.src = settings.companyLogo;
        img.style.cssText = 'width:40px;height:40px;object-fit:contain;border-radius:8px;';
        logoEl.replaceWith(img);
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 🖼️ LOGO UPLOAD
    // ═══════════════════════════════════════════════════════════════
    document.getElementById('companyLogoFile')?.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      
      if (!file.type.startsWith('image/')) {
        showToast('يرجى اختيار صورة فقط', 'error');
        return;
      }
      
      if (file.size > 2 * 1024 * 1024) {
        showToast('حجم الصورة كبير جداً (الحد 2MB)', 'error');
        return;
      }
      
      const reader = new FileReader();
      reader.onload = (event) => {
        const base64 = event.target.result;
        document.getElementById('companyLogo').value = base64;
        document.getElementById('logoPreview').innerHTML = `<img src="${base64}">`;
        showToast('تم رفع الشعار بنجاح', 'success');
      };
      reader.readAsDataURL(file);
    });

    function resetLogo() {
      document.getElementById('companyLogo').value = '';
      document.getElementById('companyLogoFile').value = '';
      document.getElementById('logoPreview').innerHTML = '<span style="font-size: 32px; opacity: 0.3;">🖼️</span>';
      showToast('تم إزالة الشعار', 'success');
    }

    // ═══════════════════════════════════════════════════════════════
    // 📦 BACKUP FUNCTIONS
    // ═══════════════════════════════════════════════════════════════
    function getAuthBridge() {
      return window.authBridge || (window.parent && window.parent.authBridge) || null;
    }
    async function createBackup() {
      const btn = document.getElementById('createBackupBtn');
      if (btn) btn.disabled = true;
      const resultBox = document.getElementById('backupResultBox');
      if (resultBox) resultBox.style.display = 'none';

      let customPath = null;
      const authBridge = getAuthBridge();
      if (authBridge && typeof authBridge.showBackupSaveDialog === 'function') {
        try {
          const d = await authBridge.showBackupSaveDialog();
          if (d.canceled) {
            showToast('تم الإلغاء', 'info');
            if (btn) btn.disabled = false;
            return;
          }
          if (d.filePath) customPath = d.filePath;
        } catch (e) {
          console.warn('[BACKUP] Save dialog not available:', e);
        }
      }

      showToast('جاري إنشاء النسخة الاحتياطية...', 'info');

      try {
        const options = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
        if (customPath) options.body = JSON.stringify({ customPath });
        const res = await fetch('elos-db://create-backup', options);
        const data = await res.json();

        if (data.success) {
          showToast('تم إنشاء النسخة الاحتياطية بنجاح ✅', 'success');
          localStorage.setItem('lastBackup', new Date().toISOString());
          await updateBackupStatus();
          const pathForDisplay = data.pathForDisplay || data.file || '';
          const pathEl = document.getElementById('backupResultPath');
          const copyBtn = document.getElementById('copyBackupPathBtn');
          if (pathEl) pathEl.textContent = pathForDisplay;
          if (resultBox) resultBox.style.display = 'block';
          if (copyBtn) {
            copyBtn.onclick = () => {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(pathForDisplay).then(() => showToast('تم نسخ المسار', 'success')).catch(() => {});
              }
            };
          }
          loadBackupHistory();
        } else {
          showToast('فشل إنشاء النسخة: ' + (data.error || 'خطأ غير معروف'), 'error');
        }
      } catch (error) {
        console.error('[BACKUP] Error:', error);
        showToast('خطأ في إنشاء النسخة الاحتياطية', 'error');
      }
      if (btn) btn.disabled = false;
    }

    async function restoreBackup() {
      const ok = await showConfirm('استعادة النسخة الاحتياطية ستستبدل قاعدة البيانات الحالية بكل البيانات الموجودة في الملف المختار.\n\nهل تريد المتابعة؟', 'استعادة نسخة احتياطية');
      if (!ok) return;
      const authBridge = getAuthBridge();
      if (!authBridge || typeof authBridge.showRestoreBackupDialog !== 'function') {
        showToast('الاستعادة غير متاحة من هذه الواجهة.', 'error');
        return;
      }
      try {
        const result = await authBridge.showRestoreBackupDialog();
        if (result.canceled) {
          showToast('تم الإلغاء', 'info');
          return;
        }
        if (!result.success) {
          showToast(result.error || 'فشلت الاستعادة', 'error');
          return;
        }
        showToast('جاري إعادة تشغيل البرنامج لاستكمال الاستعادة...', 'info');
      } catch (e) {
        console.error('[RESTORE]', e);
        showToast('خطأ أثناء الاستعادة: ' + (e.message || 'خطأ غير معروف'), 'error');
      }
    }

    async function loadBackupHistory() {
      const container = document.getElementById('backupHistoryList');
      if (!container) return;
      try {
        const res = await fetch('elos-db://backup-history');
        const data = await res.json();
        if (data.success && Array.isArray(data.history) && data.history.length > 0) {
          container.innerHTML = data.history.map((h, i) => `
            <div style="display: flex; align-items: center; gap: 12px; padding: 10px 12px; background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; margin-bottom: 8px;">
              <span style="font-weight: 700; color: var(--accent); min-width: 24px;">#${i + 1}</span>
              <span style="font-size: 13px; color: var(--text-secondary);">${h.date || '-'}</span>
              <span style="font-weight: 600;">${h.username || 'نظام'}</span>
              <span style="font-size: 12px; color: var(--text-muted); word-break: break-all; flex: 1;" title="${(h.file || '').replace(/"/g, '&quot;')}">${h.file ? (h.file.length > 50 ? '...' + h.file.slice(-47) : h.file) : '-'}</span>
            </div>
          `).join('');
        } else {
          container.innerHTML = '<div style="color: var(--text-secondary); font-size: 13px;">لا يوجد سجل نسخ احتياطية بعد.</div>';
        }
      } catch (e) {
        container.innerHTML = '<div style="color: var(--text-secondary); font-size: 13px;">تعذر تحميل السجل.</div>';
      }
    }

    async function updateBackupStatus() {
      try {
        // جلب المعلومات الحقيقية من السيرفر
        const res = await fetch('elos-db://system-info');
        const data = await res.json();

        // تحديث حجم قاعدة البيانات
        document.getElementById('dbSize').textContent = data.dbSize;

        // تحديث معلومات الباكب
        if (data.lastBackup) {
          const date = new Date(data.lastBackup);
          const now = new Date();
          const diff = now - date;
          const hours = Math.floor(diff / 3600000);

          let statusText, fullText;
          if (hours < 1) {
            statusText = 'الآن';
            fullText = 'منذ دقائق';
          } else if (hours < 24) {
            statusText = `${hours}س`;
            fullText = `منذ ${hours} ساعة`;
          } else {
            const days = Math.floor(hours / 24);
            statusText = `${days}ي`;
            fullText = `منذ ${days} يوم`;
          }

          document.getElementById('lastBackupDate').textContent = fullText + ` (${data.backupCount} نسخة)`;
        } else {
          document.getElementById('lastBackupDate').textContent = 'لم يتم بعد';
        }

      } catch (error) {
        console.warn('[SETTINGS] Could not fetch system info:', error);
        // Fallback للقيم المحلية
        const lastBackup = localStorage.getItem('lastBackup');
        if (lastBackup) {
          const date = new Date(lastBackup);
          const now = new Date();
          const diff = now - date;
          const hours = Math.floor(diff / 3600000);

          const statusText = hours < 1 ? 'الآن' : hours < 24 ? `${hours}س` : `${Math.floor(hours / 24)}ي`;
          document.getElementById('lastBackupDate').textContent = statusText;
        }
      }
    }

    // باركود حقيقي للمعاينة (receipt-builder بيدوّر على generateBarcodeSVG عالمياً)
    function generateBarcodeSVG(text) {
      try {
        if (typeof BarcodeService !== 'undefined') return BarcodeService.generateCode128SVG(text, 200, 40);
      } catch (e) {}
      return '<div style="font-family:monospace;font-size:12px;font-weight:900;letter-spacing:2px">' + text + '</div>';
    }

    // ═══════════════════════════════════════════════════════════════
    // 👁️ معاينة شكل فاتورة نقطة البيع (بالقالب واللغة المختارين)
    // ═══════════════════════════════════════════════════════════════
    function previewPosReceipt() {
      saveAllSettings(); // نحفظ الاختيار أولاً عشان buildReceiptHTML يقراه
      if (typeof window.buildReceiptHTML !== 'function') {
        showToast('مولّد الفاتورة غير محمّل', 'error');
        return;
      }
      const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
      const en = s.posReceiptLanguage === 'en';

      // بيانات تجريبية للمعاينة
      const sample = {
        invoiceNumber: 'INV-000123',
        customerName: en ? 'Sample Customer' : 'عميل تجريبي',
        customerPhone: '0100 000 0000',
        items: [
          { name: en ? 'iPhone 13 128GB' : 'آيفون 13 ‏128 جيجا', price: 18150, qty: 1, details: en ? 'Blue • Used' : 'أزرق • مستعمل', imei: '350000000000001' },
          { name: en ? 'Screen Protector' : 'لزقة حماية', price: 300, qty: 2 }
        ],
        subtotal: 18450,
        totalDiscount: 150,
        total: 18300,
        paymentMethod: 'cash',
        paidAmount: 18300,
        remaining: 0
      };
      const html = window.buildReceiptHTML(sample);
      const isA4 = !!(window.isA4InvoiceHTML && window.isA4InvoiceHTML(html));

      let m = document.getElementById('posReceiptPreviewModal');
      if (m) m.remove();
      m = document.createElement('div');
      m.id = 'posReceiptPreviewModal';
      m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:100000;display:flex;justify-content:center;align-items:center;padding:20px;';
      m.innerHTML =
        '<div style="background:#fff;border-radius:12px;max-width:' + (isA4 ? '640px' : '380px') + ';width:100%;max-height:90vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 25px 80px rgba(0,0,0,0.6)">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:#2563eb;color:#fff"><span style="font-weight:bold;font-size:15px">👁️ معاينة الفاتورة</span><button id="closePosPrev" style="background:rgba(255,255,255,.2);border:none;color:#fff;width:30px;height:30px;border-radius:50%;cursor:pointer;font-size:18px">&times;</button></div>' +
        '<div id="posPrevArea" style="flex:1;overflow:auto;background:#fff"></div>' +
        '<div style="padding:12px 16px;background:#f1f5f9;border-top:1px solid #e2e8f0"><button id="closePosPrev2" style="width:100%;padding:12px;border:none;background:#10b981;color:#fff;border-radius:8px;cursor:pointer;font-weight:bold;font-size:15px">تم</button></div>' +
        '</div>';
      document.body.appendChild(m);

      if (isA4) {
        window.mountA4Preview(m.querySelector('#posPrevArea'), html);
      } else {
        const iframe = document.createElement('iframe');
        iframe.style.cssText = 'width:100%;border:none;background:#fff;min-height:400px';
        m.querySelector('#posPrevArea').appendChild(iframe);
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        doc.open(); doc.write(html); doc.close();
        const adj = () => { try { iframe.style.height = Math.min(doc.body.scrollHeight + 20, 520) + 'px'; } catch (e) {} };
        iframe.onload = adj; setTimeout(adj, 120);
      }

      m.querySelector('#closePosPrev').onclick = () => m.remove();
      m.querySelector('#closePosPrev2').onclick = () => m.remove();
      m.onclick = (e) => { if (e.target === m) m.remove(); };
    }

    // 👁️ معاينة شكل فاتورة الصيانة (بالقالب واللغة المختارين)
    function previewRepairInvoice() {
      saveAllSettings();
      if (typeof window.buildRepairInvoiceHTML !== 'function') {
        showToast('مولّد الفاتورة غير محمّل', 'error');
        return;
      }
      const s = JSON.parse(localStorage.getItem('appSettings') || '{}');
      const en = s.repairReceiptLanguage === 'en';

      const sample = {
        invoiceNo: 'REP-000045', ticketNo: '128',
        customerName: en ? 'Sample Customer' : 'عميل تجريبي',
        customerPhone: '0100 000 0000',
        deviceModel: en ? 'iPhone 12 Pro' : 'آيفون 12 برو',
        issueDescription: en ? 'Screen replacement + charging port' : 'تغيير الشاشة + سماعة الشحن',
        parts: [
          { name: en ? 'Original Screen' : 'شاشة أصلية', qty: 1, unitPrice: 1200 },
          { name: en ? 'Charging Port' : 'سماعة شحن', qty: 1, unitPrice: 150 }
        ],
        serviceFee: 250, totalCost: 1600, discountAmount: 100, discountInfo: '',
        finalTotal: 1500,
        payments: [{ kind: 'deposit', method: 'cash', amount: 800 }],
        totalPaid: 800, remaining: 700, warrantyDays: 14
      };
      const html = window.buildRepairInvoiceHTML(sample);
      const isA4 = !!(window.isA4InvoiceHTML && window.isA4InvoiceHTML(html));

      let m = document.getElementById('repairPreviewModal');
      if (m) m.remove();
      m = document.createElement('div');
      m.id = 'repairPreviewModal';
      m.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:100000;display:flex;justify-content:center;align-items:center;padding:20px;';
      m.innerHTML =
        '<div style="background:#fff;border-radius:12px;max-width:' + (isA4 ? '640px' : '380px') + ';width:100%;max-height:90vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 25px 80px rgba(0,0,0,0.6)">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;background:#2563eb;color:#fff"><span style="font-weight:bold;font-size:15px">👁️ معاينة فاتورة الصيانة</span><button id="closeRepPrev" style="background:rgba(255,255,255,.2);border:none;color:#fff;width:30px;height:30px;border-radius:50%;cursor:pointer;font-size:18px">&times;</button></div>' +
        '<div id="repPrevArea" style="flex:1;overflow:auto;background:#fff"></div>' +
        '<div style="padding:12px 16px;background:#f1f5f9;border-top:1px solid #e2e8f0"><button id="closeRepPrev2" style="width:100%;padding:12px;border:none;background:#10b981;color:#fff;border-radius:8px;cursor:pointer;font-weight:bold;font-size:15px">تم</button></div>' +
        '</div>';
      document.body.appendChild(m);

      if (isA4) {
        window.mountA4Preview(m.querySelector('#repPrevArea'), html);
      } else {
        const iframe = document.createElement('iframe');
        iframe.style.cssText = 'width:100%;border:none;background:#fff;min-height:400px';
        m.querySelector('#repPrevArea').appendChild(iframe);
        const doc = iframe.contentDocument || iframe.contentWindow.document;
        doc.open(); doc.write(html); doc.close();
        const adj = () => { try { iframe.style.height = Math.min(doc.body.scrollHeight + 20, 520) + 'px'; } catch (e) {} };
        iframe.onload = adj; setTimeout(adj, 120);
      }

      m.querySelector('#closeRepPrev').onclick = () => m.remove();
      m.querySelector('#closeRepPrev2').onclick = () => m.remove();
      m.onclick = (e) => { if (e.target === m) m.remove(); };
    }

    // ═══════════════════════════════════════════════════════════════
    // 🖨️ TEST PRINT
    // ═══════════════════════════════════════════════════════════════
    function testPrint() {
      // حفظ الإعدادات أولاً
      saveAllSettings();

      const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
      const paperWidth = settings.printerPaperWidth === '58' ? '48mm' : '72mm';

      const fontSizes = {
        small: { header: '12px', normal: '9px', small: '8px' },
        normal: { header: '14px', normal: '10px', small: '9px' },
        large: { header: '16px', normal: '11px', small: '10px' },
        xlarge: { header: '19px', normal: '13px', small: '12px' }
      };
      const fonts = fontSizes[settings.printerFontSize] || fontSizes.normal;

      const printWindow = window.open('', '_blank', 'width=400,height=500');

      if (!printWindow) {
        showToast('يرجى السماح بالنوافذ المنبثقة للطباعة', 'error');
        return;
      }

      printWindow.document.write(`
        <!DOCTYPE html>
        <html dir="rtl" lang="ar">
        <head>
          <meta charset="UTF-8">
          <title>طباعة تجريبية</title>
          <style>
            * { margin: 0; padding: 0; box-sizing: border-box; }
            @page { size: ${settings.printerPaperWidth || '80'}mm auto; margin: 0; }
            body {
              font-family: 'Arial', 'Tahoma', sans-serif;
              width: ${paperWidth};
              max-width: ${paperWidth};
              margin: 0 auto;
              padding: 4mm;
              background: #fff;
              color: #000;
              font-size: ${fonts.normal};
              line-height: 1.4;
            }
            .header { text-align: center; padding-bottom: 8px; border-bottom: 1px dashed #000; margin-bottom: 8px; }
            .shop-name { font-size: ${fonts.header}; font-weight: bold; margin-bottom: 4px; }
            .shop-info { font-size: ${fonts.small}; color: #333; }
            .test-box { border: 1px dashed #666; padding: 10px; margin: 10px 0; text-align: center; }
            .footer { text-align: center; padding-top: 8px; border-top: 1px dashed #000; margin-top: 8px; font-size: ${fonts.small}; }
            .info-row { display: flex; justify-content: space-between; padding: 4px 0; font-size: ${fonts.normal}; }
            @media print { .no-print { display: none !important; } }
            @media screen {
              body { margin: 20px auto; box-shadow: 0 0 10px rgba(0,0,0,0.1); padding: 15px; }
              .print-btn { position: fixed; top: 10px; left: 10px; padding: 10px 20px; background: #2563eb; color: white; border: none; border-radius: 4px; cursor: pointer; }
            }
          </style>
        </head>
        <body>
          <button class="print-btn no-print" onclick="window.print()">🖨️ طباعة</button>

          <div class="header">
            <div class="shop-name">${settings.companyName || ElosBrand.fallback()}</div>
            ${settings.companyPhone ? `<div class="shop-info">📞 ${settings.companyPhone}</div>` : ''}
            ${settings.companyAddress ? `<div class="shop-info">📍 ${settings.companyAddress}</div>` : ''}
          </div>

          <div class="test-box">
            ═══ طباعة تجريبية ═══<br>
            TEST PRINT<br>
            <small>${new Date().toLocaleString('ar-EG-u-nu-latn')}</small>
          </div>

          <div class="info-row">
            <span>عرض الورقة:</span>
            <span>${settings.printerPaperWidth || '80'}mm</span>
          </div>
          <div class="info-row">
            <span>حجم الخط:</span>
            <span>${settings.printerFontSize === 'small' ? 'صغير' : settings.printerFontSize === 'large' ? 'كبير' : settings.printerFontSize === 'xlarge' ? 'ضخم' : 'متوسط'}</span>
          </div>
          <div class="info-row">
            <span>إظهار التفاصيل:</span>
            <span>${settings.printerShowDetails !== false ? 'نعم' : 'لا'}</span>
          </div>

          <div class="footer">
            ${settings.printerFooterMessage || 'شكراً لتعاملكم معنا'}
          </div>

          <scr` + `ipt>
            window.onafterprint = function() {
              setTimeout(function() { window.close(); }, 500);
            };
          </scr` + `ipt>
        </body>
        </html>
      `);

      printWindow.document.close();
      showToast('تم فتح نافذة الطباعة التجريبية', 'success');
    }

    // ═══════════════════════════════════════════════════════════════
    // 🗑️ DANGER ZONE
    // ═══════════════════════════════════════════════════════════════
    const fmtBytes = (n) => {
      n = Number(n) || 0;
      if (n < 1024) return n + ' بايت';
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' ك.بايت';
      return (n / 1024 / 1024).toFixed(1) + ' م.بايت';
    };

    // 🗑️ مسح الذاكرة المؤقتة — بيمسح فعلاً: كاش Chromium + كاش الكود من الـmain
    // process، وكاش صفحات الـSPA في النافذة الأب. مابيمسّش أي بيانات: قاعدة
    // البيانات على بارتيشن منفصل، والجلسة في localStorage مش في الكاش.
    async function clearCache() {
      const ok = await showConfirm(
        'هيتمسح كاش الواجهة والصور المؤقتة عشان التطبيق يحمّل أحدث نسخة من الملفات.\n\nمافيش أي بيانات هتتأثر.',
        'مسح الذاكرة المؤقتة', { confirmText: 'امسح' });
      if (!ok) return;

      showToast('جاري المسح...', 'info');
      let freedText = '';
      try {
        const res = await bridgeCall('clearAppCache');
        if (res && res.ok) freedText = ' — اتفضّى ' + fmtBytes(res.freed);
        else if (res && res.error) throw new Error(res.error);
      } catch (e) {
        showToast('فشل مسح كاش التطبيق: ' + (e.message || e), 'error');
        return;
      }

      // كاش صفحات الـSPA (نُسخ الـHTML المحفوظة في الذاكرة)
      try {
        const top = window.top || window.parent;
        if (top && top.pageLoader && typeof top.pageLoader.clearCache === 'function') {
          top.pageLoader.clearCache();
        }
      } catch (_) {}

      showToast('تم مسح الذاكرة المؤقتة' + freedText, 'success');
    }

    // 🔄 إعادة تعيين تفضيلات العرض المحلية على الجهاز ده — مش إعدادات المحل.
    // إعدادات المحل (الاسم/الطباعة/الضريبة...) متخزّنة في الداتابيز ومابتتلمسش
    // هنا؛ الزرار ده للثيم وحجم الخط والتفضيلات المحفوظة محليًا.
    async function resetSettings() {
      const LOCAL_PREF_KEYS = ['appSettings', 'elos-theme', 'elos_theme', 'elos-font-scale', 'posPriceMode'];
      const present = LOCAL_PREF_KEYS.filter(k => localStorage.getItem(k) !== null);
      const ok = await showConfirm(
        'هيترجع الثيم وحجم الخط والتفضيلات المحفوظة على الجهاز ده للوضع الافتراضي.\n\n' +
        'إعدادات المحل (الاسم · الطباعة · الضريبة · الفروع) **مش** هتتأثر — دي في قاعدة البيانات.\n\n' +
        (present.length ? `المفاتيح اللي هتترجع: ${present.join(' · ')}` : 'مفيش تفضيلات محلية محفوظة أصلاً.'),
        'إعادة تعيين تفضيلات العرض', { confirmText: 'إعادة التعيين' });
      if (!ok) return;
      LOCAL_PREF_KEYS.forEach(k => localStorage.removeItem(k));
      location.reload();
    }

    // 💀 حذف جميع البيانات — العملية الحقيقية. السيرفر بياخد نسخة احتياطية
    // إجبارية الأول، ولو فشلت مابيحذفش حاجة. العبارة الحرفية شرط على السيرفر
    // كمان — الواجهة مش الحارس الوحيد.
    async function clearAllData() {
      const PHRASE = 'حذف جميع البيانات';
      const ok1 = await showConfirm(
        'العملية دي بتفضّي بيانات المحل كلها: المبيعات · المشتريات · المخزون · ' +
        'العملاء · الموردين · الشركاء · الصيانة · الخزينة · حركات الموظفين.\n\n' +
        'اللي بيفضل: المستخدمين وصلاحياتهم · إعدادات المحل · تصنيفات المصروف · ' +
        'المحافظ والمخازن · كشف الموظفين.\n\n' +
        'هتتاخد نسخة احتياطية تلقائيًا قبل الحذف.',
        'حذف جميع البيانات', { danger: true, confirmText: 'فهمت، كمّل' });
      if (!ok1) return;

      // ⚠️ التوقيع (message, defaultValue, title, opts) — الخانة تفضل **فاضية**،
      // ملّيها بالعبارة بيلغي الحارس أصلاً.
      const typed = await showPrompt(
        `دي خطوة ما فيهاش رجوع.\n\nاكتب العبارة دي بالظبط عشان تأكد:\n\n${PHRASE}`,
        '', 'تأكيد نهائي', { placeholder: PHRASE, confirmText: 'احذف نهائيًا' });
      if (typed === null) return;
      if (String(typed).trim() !== PHRASE) {
        showToast('العبارة مش مطابقة — اتلغت العملية', 'error');
        return;
      }

      showToast('جاري أخذ نسخة احتياطية ثم الحذف...', 'warning');
      try {
        const res = await fetch('elos-db://clear-all-data', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirm: PHRASE })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'فشلت العملية');

        await showAlert(
          `اتمسح ${data.rowsDeleted.toLocaleString('en-US')} صف من ${data.tablesCleared} جدول.\n\n` +
          `النسخة الاحتياطية اتحفظت في:\n${data.backupFile}\n\n` +
          (data.cloudReset === 'scheduled' ? 'بيانات تطبيق الموبايل هتتمسح هي كمان مع أول مزامنة.\n\n' : '') +
          'التطبيق هيقفل دلوقتي — افتحه تاني عشان تبدأ من جديد.',
          'تم الحذف');
        try { await bridgeCall('restartApp'); } catch (_) { (window.top || window).location.href = './login.html'; }
      } catch (e) {
        showToast('فشل الحذف: ' + (e.message || e), 'error');
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 🔔 TOAST
    // ═══════════════════════════════════════════════════════════════
    function showToast(message, type = 'success') {
      document.querySelectorAll('.toast').forEach(t => t.remove());
      
      const toast = document.createElement('div');
      toast.className = `toast ${type}`;
      toast.innerHTML = `<span>${type === 'success' ? '✓' : type === 'error' ? '✕' : type === 'warning' ? '⚠' : 'ℹ'}</span> ${message}`;
      document.body.appendChild(toast);
      
      setTimeout(() => {
        toast.style.animation = 'toastIn 0.3s reverse';
        setTimeout(() => toast.remove(), 300);
      }, 3000);
    }

    // ═══════════════════════════════════════════════════════════════
    // 🔑 LICENSE INFO
    // ═══════════════════════════════════════════════════════════════
    async function loadLicenseInfo() {
      try {
        const res = await fetch('elos-db://license/status');
        const data = await res.json();

        if (data.valid) {
          document.getElementById('licenseStatus').innerHTML = '✅ مفعّل';
          document.getElementById('licenseStatus').style.color = 'var(--success)';
          document.getElementById('licenseType').textContent = data.type || 'تجاري';

          if (data.key) {
            document.getElementById('licenseKey').textContent = data.key;
          }
          if (data.businessName) {
            document.getElementById('licenseName').textContent = data.businessName;
          } else {
            document.getElementById('licenseName').textContent = '---';
          }
          if (data.activationDate) {
            document.getElementById('licenseActivation').textContent = new Date(data.activationDate).toLocaleDateString('ar-EG-u-nu-latn');
          } else {
            document.getElementById('licenseActivation').textContent = '---';
          }
          // تاريخ الانتهاء - قد يكون "مدى الحياة" أو تاريخ فعلي
          if (data.expiryDate) {
            if (data.expiryDate === 'مدى الحياة' || data.isLifetime) {
              document.getElementById('licenseExpiry').textContent = '♾️ مدى الحياة';
              document.getElementById('licenseExpiry').style.color = 'var(--success)';
            } else {
              document.getElementById('licenseExpiry').textContent = new Date(data.expiryDate).toLocaleDateString('ar-EG-u-nu-latn');
            }
          } else {
            document.getElementById('licenseExpiry').textContent = '---';
          }
        } else {
          document.getElementById('licenseStatus').innerHTML = '⚠️ غير مفعّل';
          document.getElementById('licenseStatus').style.color = 'var(--warning)';
        }
      } catch (error) {
        console.warn('[LICENSE] Could not fetch license info:', error);
      }
    }

    // 🔑 تفعيل/ترقية ترخيص جديد من الإعدادات (تحويل تجربة → مدفوع وانت شغّال)
    async function activateNewLicense() {
      const input = document.getElementById('newLicenseKey');
      const btn = document.getElementById('activateLicenseBtn');
      const msg = document.getElementById('activateLicenseMsg');
      const key = (input.value || '').trim();
      msg.style.display = 'block';
      if (!key) {
        msg.style.color = 'var(--warning)';
        msg.textContent = '⚠️ من فضلك الصق كود التفعيل أولاً.';
        return;
      }
      const oldLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'جاري التفعيل…';
      msg.style.color = 'var(--text-secondary)';
      msg.textContent = 'جاري التحقق من الكود…';
      try {
        const res = await fetch('elos-db://license/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ licenseKey: key })
        });
        const data = await res.json();
        if (data && data.valid) {
          msg.style.color = 'var(--success)';
          msg.textContent = '✅ تم تفعيل الترخيص بنجاح' + (data.typeName ? ' (' + data.typeName + ')' : '') + '. جاري إعادة تشغيل البرنامج لتطبيق الترخيص…';
          input.value = '';
          try { loadLicenseInfo(); } catch (e) {}
          // إعادة تشغيل عشان كل أجزاء البرنامج تتحدّث بالترخيص الجديد (بدل التجربة)
          setTimeout(() => {
            bridgeCall('restartApp').catch(() => location.reload());
          }, 1600);
        } else {
          msg.style.color = 'var(--danger)';
          msg.textContent = '❌ ' + ((data && data.error) || 'كود التفعيل غير صالح أو غير مخصص لهذا الجهاز.');
          btn.disabled = false;
          btn.textContent = oldLabel;
        }
      } catch (e) {
        msg.style.color = 'var(--danger)';
        msg.textContent = '❌ حصل خطأ أثناء التفعيل. تأكد من الكود وحاول تاني.';
        btn.disabled = false;
        btn.textContent = oldLabel;
      }
    }

    // 🆔 تحميل معرّف الجهاز لعرضه (العميل بينسخه ويبعته للدعم)
    async function loadMachineId() {
      const el = document.getElementById('machineIdValue');
      if (!el) return;
      try {
        const res = await fetch('elos-db://license/machine-id');
        const data = await res.json();
        el.textContent = (data && data.machineId) ? data.machineId : 'غير متاح';
      } catch (e) {
        el.textContent = 'غير متاح';
      }
    }

    // 📋 نسخ معرّف الجهاز للحافظة
    async function copyMachineId() {
      const el = document.getElementById('machineIdValue');
      const btn = document.getElementById('copyMachineIdBtn');
      const text = el ? (el.textContent || '').trim() : '';
      if (!text || text === 'جاري التحميل…' || text === 'غير متاح') return;
      let ok = false;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          ok = true;
        } else { throw new Error('no clipboard api'); }
      } catch (e) {
        try {
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          ok = document.execCommand('copy');
          document.body.removeChild(ta);
        } catch (e2) { ok = false; }
      }
      if (btn) {
        const old = btn.textContent;
        btn.textContent = ok ? '✅ تم النسخ' : '⚠️ انسخه يدوياً';
        setTimeout(() => { btn.textContent = old; }, 1800);
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 💳 WALLETS MANAGEMENT
    // ═══════════════════════════════════════════════════════════════

    // تحميل المحافظ الافتراضية المحمية
    async function loadDefaultWallets() {
      try {
        const res = await fetch('elos-db://payment-wallets?active_only=false');
        if (!res.ok) throw new Error(await res.text());
        const allWallets = await res.json();
        const defaultWallets = allWallets.filter(w => w.is_default === 1);

        const listEl = document.getElementById('defaultWalletsList');
        if (!listEl) return;

        const typeIcons = { 'cash': '💵', 'mobile_wallet': '📱', 'bank': '🏦' };
        const typeNames = { 'cash': 'كاش سائل', 'mobile_wallet': 'محفظة إلكترونية', 'bank': 'حساب بنكي' };

        listEl.innerHTML = defaultWallets.map(w => `
          <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 12px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: center;">
            <div style="display: flex; align-items: center; gap: 12px;">
              <span style="font-size: 24px;">${typeIcons[w.type] || '💳'}</span>
              <div>
                <div style="font-weight: 700; font-size: 14px;">${window.escapeHtml ? window.escapeHtml(w.name) : w.name}</div>
                <div style="font-size: 11px; color: var(--text-secondary);">${typeNames[w.type] || w.type}</div>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="background: var(--success); color: white; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 600;">🔒 افتراضي</span>
              <button class="btn btn-secondary" style="font-size: 11px; padding: 6px 12px;" onclick="editWallet(${w.id})">✏️ تعديل الاسم</button>
            </div>
          </div>
        `).join('');

        if (defaultWallets.length === 0) {
          listEl.innerHTML = '<div style="text-align: center; padding: 16px; color: var(--warning);">⚠️ لا توجد محافظ افتراضية - سيتم إنشاؤها تلقائياً عند تحديث الصفحة</div>';
        }
      } catch (error) {
        console.error('[WALLETS] Load default wallets error:', error);
      }
    }

    async function loadWallets() {
      // تحميل المحافظ الافتراضية أولاً
      await loadDefaultWallets();

      try {
        const res = await fetch('elos-db://payment-wallets?active_only=false');
        if (!res.ok) throw new Error(await res.text());
        const allWallets = await res.json();
        // عرض المحافظ الإلكترونية غير الافتراضية فقط
        const wallets = allWallets.filter(w => w.type === 'mobile_wallet' && !w.is_default);

        const listEl = document.getElementById('walletsList');
        if (!listEl) return;

        if (wallets.length === 0) {
          listEl.innerHTML = '<div style="text-align: center; padding: 40px; color: var(--text-secondary);">لا توجد محافظ إلكترونية إضافية. اضغط «إضافة محفظة إلكترونية» لإنشاء محفظة جديدة.</div>';
          return;
        }

        listEl.innerHTML = wallets.map(w => `
          <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 12px;">
            <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
              <div>
                <div style="font-weight: 700; font-size: 14px; margin-bottom: 4px;">${window.escapeHtml ? window.escapeHtml(w.name) : w.name}</div>
                <div style="font-size: 12px; color: var(--text-secondary);">
                  ${w.provider ? String(w.provider).replace(/_/g, ' ') : 'محفظة إلكترونية'}${w.phone_number ? ' • ' + w.phone_number : ''}
                </div>
              </div>
              <div style="display: flex; gap: 8px;">
                ${!w.is_active ? '<span style="background: var(--danger); color: white; padding: 4px 8px; border-radius: 4px; font-size: 11px;">معطل</span>' : ''}
              </div>
            </div>
            <div style="display: flex; gap: 8px; margin-top: 12px;">
              <button class="btn btn-secondary" style="flex: 1; font-size: 12px; padding: 8px;" onclick="editWallet(${w.id})">✏️ تعديل</button>
              <button class="btn btn-danger" style="flex: 1; font-size: 12px; padding: 8px;" onclick="deleteWallet(${w.id})">🗑️ حذف</button>
            </div>
          </div>
        `).join('');
      } catch (error) {
        console.error('[WALLETS] Load error:', error);
        showToast('فشل تحميل المحافظ', 'error');
      }
    }

    async function loadBankAccounts() {
      try {
        // ✅ مزامنة المحافظ للحسابات البنكية أولاً (إنشاء محافظ للحسابات التي ليس لها محافظ)
        try {
          await fetch('elos-db://bank-accounts/sync-wallets', { method: 'POST' });
        } catch (syncErr) {
          console.warn('[BANK-ACCOUNTS] Sync error (non-critical):', syncErr);
        }

        const listEl = document.getElementById('bankAccountsList');
        if (!listEl) return;

        // المحفظة الأساسية للحسابات البنكية (افتراضي) — تظهر دائماً ولا تختفي
        let defaultBankHtml = '';
        try {
          const wRes = await fetch('elos-db://payment-wallets?active_only=false');
          if (wRes.ok) {
            const allW = await wRes.json();
            const defaultBank = allW.find(w => w.type === 'bank' && w.is_default);
            if (defaultBank) {
              defaultBankHtml = `
                <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 12px;">
                  <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
                    <div>
                      <div style="font-weight: 700; font-size: 14px;">${defaultBank.name}</div>
                      <div style="font-size: 12px; color: var(--text-secondary);">المحفظة الأساسية للحسابات البنكية</div>
                    </div>
                    <span style="background: var(--success); color: white; padding: 4px 8px; border-radius: 4px; font-size: 11px;">افتراضي</span>
                  </div>
                  <div style="font-size: 12px; color: var(--text-muted);">تُستخدم في النظام تلقائياً عند اختيار الدفع بالبنك. لا يمكن حذفها.</div>
                </div>`;
            }
          }
        } catch (e) { /* ignore */ }

        const res = await fetch('elos-db://bank-accounts?active_only=false');
        if (!res.ok) throw new Error(await res.text());
        const accounts = await res.json();
        
        const accountsHtml = accounts.length === 0
          ? '<div style="text-align: center; padding: 24px; color: var(--text-secondary); font-size: 13px;">لا توجد حسابات بنكية مضافة. استخدم الزر أعلاه لإضافة حساب.</div>'
          : accounts.map(a => `
          <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 12px;">
            <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
              <div>
                <div style="font-weight: 700; font-size: 14px; margin-bottom: 4px;">${a.bank_name}</div>
                <div style="font-size: 12px; color: var(--text-secondary);">
                  ${a.account_number}
                  ${a.account_name ? ` • ${a.account_name}` : ''}
                  ${a.branch_name ? ` • ${a.branch_name}` : ''}
                </div>
              </div>
              <div style="display: flex; gap: 8px;">
                ${a.is_default ? '<span style="background: var(--success); color: white; padding: 4px 8px; border-radius: 4px; font-size: 11px;">افتراضي</span>' : ''}
                ${!a.is_active ? '<span style="background: var(--danger); color: white; padding: 4px 8px; border-radius: 4px; font-size: 11px;">معطل</span>' : ''}
              </div>
            </div>
            <div style="display: flex; gap: 8px; margin-top: 12px;">
              <button class="btn btn-secondary" style="flex: 1; font-size: 12px; padding: 8px;" onclick="editBankAccount(${a.id})">✏️ تعديل</button>
              <button class="btn btn-danger" style="flex: 1; font-size: 12px; padding: 8px;" onclick="deleteBankAccount(${a.id})">🗑️ حذف</button>
            </div>
          </div>
        `).join('');

        listEl.innerHTML = defaultBankHtml + accountsHtml;
      } catch (error) {
        console.error('[BANK-ACCOUNTS] Load error:', error);
        showToast('فشل تحميل الحسابات البنكية', 'error');
      }
    }

    async function openWalletModal(walletId = null) {
      const modal = document.getElementById('walletModal');
      const form = document.getElementById('walletForm');
      const title = document.getElementById('walletModalTitle');
      
      // Reset form
      form.reset();
      document.getElementById('walletId').value = '';
      document.getElementById('walletType').value = 'mobile_wallet';
      document.getElementById('walletIsActive').checked = true;
      document.getElementById('walletIsDefault').checked = false;
      
      // Hide all conditional fields
      document.getElementById('walletProviderGroup').style.display = 'none';
      document.getElementById('walletPhoneGroup').style.display = 'none';
      document.getElementById('bankNameGroup').style.display = 'none';
      document.getElementById('accountNumberGroup').style.display = 'none';
      
      if (walletId) {
        // Edit mode
        title.textContent = 'تعديل المحفظة';
        try {
          const res = await fetch(`elos-db://payment-wallets/${walletId}`);
          if (!res.ok) throw new Error(await res.text());
          const wallet = await res.json();
          
          document.getElementById('walletId').value = wallet.id;
          document.getElementById('walletType').value = wallet.type || 'mobile_wallet';
          document.getElementById('walletName').value = wallet.name || '';
          document.getElementById('walletProvider').value = wallet.provider || '';
          document.getElementById('walletPhone').value = wallet.phone_number || '';
          document.getElementById('bankName').value = wallet.bank_name || '';
          document.getElementById('accountNumber').value = wallet.account_number || '';
          document.getElementById('walletNotes').value = wallet.notes || '';
          document.getElementById('walletIsDefault').checked = wallet.is_default || false;
          document.getElementById('walletIsActive').checked = wallet.is_active !== false;
          
          updateWalletFormFields();
        } catch (error) {
          showToast('فشل تحميل بيانات المحفظة: ' + error.message, 'error');
          return;
        }
      } else {
        // Add mode (نوع افتراضي: محفظة إلكترونية — نُظهر حقول المزود ورقم المحفظة)
        title.textContent = 'إضافة محفظة إلكترونية';
        updateWalletFormFields();
      }
      
      modal.style.display = 'flex';
    }

    function closeWalletModal() {
      document.getElementById('walletModal').style.display = 'none';
    }

    function updateWalletFormFields() {
      const walletType = document.getElementById('walletType').value;
      
      // Hide all fields first
      document.getElementById('walletProviderGroup').style.display = 'none';
      document.getElementById('walletPhoneGroup').style.display = 'none';
      document.getElementById('bankNameGroup').style.display = 'none';
      document.getElementById('accountNumberGroup').style.display = 'none';
      
      if (walletType === 'mobile_wallet') {
        document.getElementById('walletProviderGroup').style.display = 'block';
        document.getElementById('walletPhoneGroup').style.display = 'block';
      } else if (walletType === 'bank') {
        document.getElementById('bankNameGroup').style.display = 'block';
        document.getElementById('accountNumberGroup').style.display = 'block';
      }
    }

    async function saveWallet(event) {
      event.preventDefault();
      
      const walletId = document.getElementById('walletId').value;
      const walletType = document.getElementById('walletType').value;
      const walletName = document.getElementById('walletName').value.trim();
      const phoneNumber = document.getElementById('walletPhone').value.trim();
      
      if (!walletType || !walletName) {
        showToast('الرجاء إدخال جميع الحقول المطلوبة', 'error');
        return;
      }
      if (walletType === 'mobile_wallet' && !phoneNumber) {
        showToast('رقم المحفظة / الهاتف إلزامي للمحفظة الإلكترونية', 'error');
        return;
      }
      
      const walletData = {
        type: walletType,
        name: walletName,
        provider: document.getElementById('walletProvider').value || null,
        phone_number: phoneNumber || null,
        bank_name: document.getElementById('bankName').value.trim() || null,
        account_number: document.getElementById('accountNumber').value.trim() || null,
        notes: document.getElementById('walletNotes').value.trim() || null,
        is_default: document.getElementById('walletIsDefault').checked,
        is_active: document.getElementById('walletIsActive').checked
      };
      
      try {
        const url = walletId 
          ? `elos-db://payment-wallets/${walletId}`
          : 'elos-db://payment-wallets';
        const method = walletId ? 'PUT' : 'POST';
        
        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(walletData)
        });
        
        if (!res.ok) throw new Error(await res.text());
        
        showToast(walletId ? 'تم تحديث المحفظة بنجاح' : 'تم إضافة المحفظة بنجاح', 'success');
        closeWalletModal();
        loadWallets();
        notifyWalletsUpdated();
      } catch (error) {
        showToast('فشل حفظ المحفظة: ' + error.message, 'error');
      }
    }

    // 💳 إشعار باقي الصفحات (نقطة البيع/الخزينة/…) إن قائمة المحافظ اتغيّرت.
    //    حدث الـ storage بيوصل لكل الفريمات التانية — من غيره المحفظة الجديدة
    //    ماكانتش تظهر غير بعد إعادة تشغيل البرنامج (صفحة POS بتفضل حيّة في الذاكرة).
    function notifyWalletsUpdated() {
      try { localStorage.setItem('wallets_updated', String(Date.now())); } catch (e) {}
    }

    function editWallet(walletId) {
      openWalletModal(walletId);
    }

    async function deleteWallet(walletId) {
      // Check if wallet is default (protected)
      try {
        const checkRes = await fetch(`elos-db://payment-wallets/${walletId}`);
        if (checkRes.ok) {
          const wallet = await checkRes.json();
          if (wallet.is_default === 1) {
            showToast('لا يمكن حذف المحفظة الافتراضية - محمية من الحذف', 'error');
            return;
          }
        }
      } catch (e) { /* continue with deletion attempt */ }

      const ok = await showConfirm('هل أنت متأكد من حذف هذه المحفظة؟', 'حذف المحفظة', { danger: true });
      if (!ok) return;

      try {
        const res = await fetch(`elos-db://payment-wallets/${walletId}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await res.text());
        showToast('تم حذف المحفظة بنجاح', 'success');
        loadWallets();
        notifyWalletsUpdated();
      } catch (error) {
        showToast('فشل حذف المحفظة: ' + error.message, 'error');
      }
    }

    async function openBankAccountModal(accountId = null) {
      const modal = document.getElementById('bankAccountModal');
      const form = document.getElementById('bankAccountForm');
      const title = document.getElementById('bankAccountModalTitle');
      
      // Reset form
      form.reset();
      document.getElementById('bankAccountId').value = '';
      document.getElementById('bankAccountIsActive').checked = true;
      document.getElementById('bankAccountIsDefault').checked = false;
      
      if (accountId) {
        // Edit mode
        title.textContent = 'تعديل الحساب البنكي';
        try {
          const res = await fetch(`elos-db://bank-accounts/${accountId}`);
          if (!res.ok) throw new Error(await res.text());
          const account = await res.json();
          
          document.getElementById('bankAccountId').value = account.id;
          document.getElementById('bankAccountBankName').value = account.bank_name || '';
          document.getElementById('bankAccountNumber').value = account.account_number || '';
          document.getElementById('bankAccountName').value = account.account_name || '';
          document.getElementById('bankAccountBranch').value = account.branch_name || '';
          document.getElementById('bankAccountIban').value = account.iban || '';
          document.getElementById('bankAccountNotes').value = account.notes || '';
          document.getElementById('bankAccountIsDefault').checked = account.is_default || false;
          document.getElementById('bankAccountIsActive').checked = account.is_active !== false;
        } catch (error) {
          showToast('فشل تحميل بيانات الحساب: ' + error.message, 'error');
          return;
        }
      } else {
        // Add mode
        title.textContent = 'إضافة حساب بنكي جديد';
      }
      
      modal.style.display = 'flex';
    }

    function closeBankAccountModal() {
      document.getElementById('bankAccountModal').style.display = 'none';
    }

    async function saveBankAccount(event) {
      event.preventDefault();
      
      const accountId = document.getElementById('bankAccountId').value;
      const bankName = document.getElementById('bankAccountBankName').value.trim();
      const accountNumber = document.getElementById('bankAccountNumber').value.trim();
      
      if (!bankName || !accountNumber) {
        showToast('الرجاء إدخال جميع الحقول المطلوبة', 'error');
        return;
      }
      
      const accountData = {
        bank_name: bankName,
        account_number: accountNumber,
        account_name: document.getElementById('bankAccountName').value.trim() || null,
        branch_name: document.getElementById('bankAccountBranch').value.trim() || null,
        iban: document.getElementById('bankAccountIban').value.trim() || null,
        notes: document.getElementById('bankAccountNotes').value.trim() || null,
        is_default: document.getElementById('bankAccountIsDefault').checked,
        is_active: document.getElementById('bankAccountIsActive').checked
      };
      
      try {
        const url = accountId 
          ? `elos-db://bank-accounts/${accountId}`
          : 'elos-db://bank-accounts';
        const method = accountId ? 'PUT' : 'POST';
        
        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(accountData)
        });
        
        if (!res.ok) throw new Error(await res.text());
        
        showToast(accountId ? 'تم تحديث الحساب البنكي بنجاح' : 'تم إضافة الحساب البنكي بنجاح', 'success');
        closeBankAccountModal();
        loadBankAccounts();
        // الحساب البنكي بينشئ محفظة مرتبطة تلقائياً → لازم باقي الصفحات تعرف
        notifyWalletsUpdated();
      } catch (error) {
        showToast('فشل حفظ الحساب البنكي: ' + error.message, 'error');
      }
    }

    function editBankAccount(accountId) {
      openBankAccountModal(accountId);
    }
    
    // Close modals on backdrop click
    document.getElementById('walletModal')?.addEventListener('click', function(e) {
      if (e.target === this) closeWalletModal();
    });
    
    document.getElementById('bankAccountModal')?.addEventListener('click', function(e) {
      if (e.target === this) closeBankAccountModal();
    });

    async function deleteBankAccount(accountId) {
      const ok = await showConfirm('هل أنت متأكد من حذف هذا الحساب البنكي؟', 'حذف الحساب البنكي', { danger: true });
      if (!ok) return;
      
      try {
        const res = await fetch(`elos-db://bank-accounts/${accountId}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await res.text());
        showToast('تم حذف الحساب البنكي بنجاح', 'success');
        loadBankAccounts();
        notifyWalletsUpdated();
      } catch (error) {
        showToast('فشل حذف الحساب البنكي: ' + error.message, 'error');
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 🧾 INVOICE SETTINGS FUNCTIONS
    // ═══════════════════════════════════════════════════════════════
    async function loadInvoiceSettings() {
      try {
        // ✅ جلب عدادات الفواتير
        const res = await fetch('elos-db://invoice-counters');
        if (!res.ok) throw new Error(await res.text());
        const counters = await res.json();

        // أسماء أنواع الفواتير بالعربية
        const typeNames = {
          'sale': 'مبيعات الأجهزة',
          'accessory_sale': 'مبيعات الإكسسوارات',
          'purchase': 'مشتريات',
          'return': 'مرتجعات',
          'repair': 'إصلاحات'
        };

        // عرض قائمة العدادات
        const countersList = document.getElementById('invoiceCountersList');
        if (countersList) {
          countersList.innerHTML = counters.map(counter => {
            const nextNumber = (counter.last_number || 0) + 1;
            const formattedNext = String(nextNumber).padStart(counter.padding || 6, '0');
            const nextInvoiceNumber = `${counter.prefix}${formattedNext}`;

            return `
              <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 10px; padding: 16px; margin-bottom: 12px;">
                <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 12px;">
                  <div>
                    <div style="font-weight: 700; font-size: 14px; margin-bottom: 4px;">${typeNames[counter.type] || counter.type}</div>
                    <div style="font-size: 12px; color: var(--text-secondary);">
                      النوع: <code>${counter.type}</code> • آخر رقم: ${counter.last_number || 0}
                    </div>
                  </div>
                </div>

                <div style="display: grid; grid-template-columns: 2fr 1fr; gap: 12px; margin-bottom: 12px;">
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label" style="font-size: 12px;">Prefix (البادئة)</label>
                    <input type="text"
                           id="counterPrefix_${counter.type}"
                           class="form-input"
                           value="${counter.prefix || ''}"
                           placeholder="مثال: SAL-"
                           oninput="markCounterDirty('${counter.type}')"
                           style="font-family: monospace;">
                  </div>
                  <div class="form-group" style="margin-bottom: 0;">
                    <label class="form-label" style="font-size: 12px;">Padding (عدد الأرقام)</label>
                    <input type="number"
                           id="counterPadding_${counter.type}"
                           class="form-input"
                           value="${counter.padding || 6}"
                           min="3"
                           max="10"
                           oninput="markCounterDirty('${counter.type}')">
                  </div>
                </div>

                <!-- تحذير التغيير غير المحفوظ. اللوحة دي **مافيهاش حفظ تلقائي**
                     (بعكس الطباعة والمخزون)، وكل عدّاد له زر حفظ خاص بيروح
                     للسيرفر. من غير المؤشر ده المستخدم بيكتب بادئة ويسيب
                     الصفحة فتضيع بالصمت — متحقق منه بالقياس. -->
                <div id="counterDirty_${counter.type}" style="display:none;align-items:center;gap:6px;margin-bottom:10px;font-size:12px;color:var(--warning,#f59e0b);">
                  <span>●</span><span>فيه تغيير لسه ما اتحفظش — دوس «حفظ»</span>
                </div>

                <div style="background: rgba(59,130,246,0.1); border: 1px solid rgba(59,130,246,0.2); border-radius: 8px; padding: 12px; margin-bottom: 12px;">
                  <div style="font-size: 11px; color: var(--text-secondary); margin-bottom: 4px;">رقم الفاتورة القادم</div>
                  <div style="font-size: 16px; font-weight: 700; font-family: monospace; color: var(--accent);">${nextInvoiceNumber}</div>
                </div>

                <div class="action-buttons">
                  <button class="btn btn-success" style="flex: 1; font-size: 12px; padding: 8px;" onclick="saveInvoiceCounter('${counter.type}')">
                    💾 حفظ
                  </button>
                  <button class="btn btn-secondary" style="flex: 1; font-size: 12px; padding: 8px;" onclick="resetInvoiceCounter('${counter.type}')">
                    🔄 إعادة تعيين
                  </button>
                </div>
              </div>
            `;
          }).join('') || '<div style="text-align: center; padding: 40px; color: var(--text-secondary);">لا توجد عدادات</div>';
        }

        // عرض معاينة أرقام الفواتير
        const previewList = document.getElementById('invoicePreviewList');
        if (previewList) {
          previewList.innerHTML = counters.map(counter => {
            const nextNumber = (counter.last_number || 0) + 1;
            const formattedNext = String(nextNumber).padStart(counter.padding || 6, '0');
            const nextInvoiceNumber = `${counter.prefix}${formattedNext}`;

            return `
              <div style="background: var(--bg-tertiary); border: 1px solid var(--border); border-radius: 8px; padding: 12px; margin-bottom: 8px;">
                <div style="font-size: 11px; color: var(--text-secondary); margin-bottom: 4px;">${typeNames[counter.type] || counter.type}</div>
                <div style="font-size: 14px; font-weight: 700; font-family: monospace; color: var(--accent);">${nextInvoiceNumber}</div>
              </div>
            `;
          }).join('') || '<div style="text-align: center; padding: 20px; color: var(--text-secondary);">لا توجد بيانات</div>';
        }

      } catch (error) {
        console.error('[INVOICE-SETTINGS] Error loading:', error);
        showToast('فشل تحميل إعدادات الفواتير', 'error');
      }
    }

    async function saveInvoiceCounter(type) {
      try {
        const prefix = document.getElementById(`counterPrefix_${type}`).value.trim();
        const padding = parseInt(document.getElementById(`counterPadding_${type}`).value) || 6;

        if (!prefix) {
          showToast('الرجاء إدخال Prefix', 'error');
          return;
        }

        if (padding < 3 || padding > 10) {
          showToast('Padding يجب أن يكون بين 3 و 10', 'error');
          return;
        }

        const res = await fetch(`elos-db://invoice-counters/${type}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prefix, padding })
        });

        if (!res.ok) throw new Error(await res.text());

        showToast('تم حفظ الإعدادات بنجاح ✅', 'success');
        clearCounterDirty(type);
        await loadInvoiceSettings(); // إعادة تحميل للعرض
      } catch (error) {
        console.error('[INVOICE-SETTINGS] Error saving:', error);
        showToast('فشل حفظ الإعدادات: ' + error.message, 'error');
      }
    }

    // مؤشّر «تغيير غير محفوظ» لكل عدّاد — اللوحة دي مافيهاش حفظ تلقائي
    function markCounterDirty(type) {
      const el = document.getElementById(`counterDirty_${type}`);
      if (el) el.style.display = 'flex';
    }
    function clearCounterDirty(type) {
      const el = document.getElementById(`counterDirty_${type}`);
      if (el) el.style.display = 'none';
    }

    async function resetInvoiceCounter(type) {
      const ok = await showConfirm('هل أنت متأكد من إعادة تعيين عداد الفواتير؟ سيتم ضبط آخر رقم إلى 0.', 'إعادة تعيين العداد', { confirmText: 'نعم، إعادة التعيين' });
      if (!ok) return;

      try {
        const res = await fetch(`elos-db://invoice-counters/${type}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ last_number: 0 })
        });

        if (!res.ok) throw new Error(await res.text());

        showToast('تم إعادة تعيين العداد بنجاح ✅', 'success');
        await loadInvoiceSettings(); // إعادة تحميل للعرض
      } catch (error) {
        console.error('[INVOICE-SETTINGS] Error resetting:', error);
        showToast('فشل إعادة التعيين: ' + error.message, 'error');
      }
    }

    // ═══════════════════════════════════════════════════════════════
    // 💬 WHATSAPP TEMPLATE - قالب واتساب الصيانة
    // ═══════════════════════════════════════════════════════════════

    const WA_TEMPLATE_VARS = [
      { key: '{customer_name}', label: 'اسم العميل', example: 'أحمد محمد' },
      { key: '{ticket_no}', label: 'رقم التذكرة', example: 'R-202603-000019' },
      { key: '{company_name}', label: 'اسم الشركة', example: 'ELOS' },
      { key: '{device}', label: 'الجهاز', example: 'Samsung A54' },
      { key: '{device_brand}', label: 'الماركة', example: 'Samsung' },
      { key: '{device_model}', label: 'الموديل', example: 'A54' },
      { key: '{status}', label: 'الحالة', example: 'جاهز للتسليم' },
      { key: '{repair_result}', label: 'نتيجة الصيانة (تم التصليح / لم يتم التصليح / العميل رفض الإصلاح) — بتتحدد من التذكرة نفسها (تاب الحالة)، ولو متسابة تلقائي بتتحسب من حالة التذكرة. مع «لم يتم التصليح» أو «العميل رفض الإصلاح» السبب المكتوب في التذكرة بيتضاف لوحده («… — السبب: …»)', example: 'تم التصليح' },
      { key: '{total_cost}', label: 'التكلفة قبل الخصم', example: '500' },
      { key: '{discount}', label: 'الخصم — السطر كله بيختفي من الرسالة لو التذكرة من غير خصم', example: '50' },
      { key: '{final_total}', label: 'المطلوب بعد الخصم — السطر بيختفي لو مفيش خصم (بيبقى زي التكلفة)', example: '450' },
      { key: '{warranty}', label: 'مدة الضمان — السطر بيختفي لو مفيش ضمان على التذكرة', example: '30 يوم من تاريخ التسليم' },
      { key: '{remaining}', label: 'المتبقي', example: '200' },
      { key: '{paid}', label: 'المدفوع', example: '300' },
      { key: '{issue}', label: 'العطل', example: 'الشاشة مكسورة' },
      { key: '{tech_name}', label: 'الفني', example: 'محمد' },
      { key: '{date}', label: 'تاريخ اليوم', example: new Date().toLocaleDateString('ar-EG-u-nu-latn') },
    ];

    // (لازم يفضل مطابق لـWA_DEFAULT_TEMPLATE_REPAIR في repairs.js — print-golden بيتأكد)
    const WA_DEFAULT_TEMPLATE = `السلام عليكم {customer_name}
من {company_name}

تحديث حالة جهازك:
📱 الجهاز: {device}
🔖 رقم التذكرة: {ticket_no}
📌 الحالة: {status}
🔧 النتيجة: {repair_result}
💰 التكلفة: {total_cost} ج.م
🏷️ الخصم: {discount} ج.م
✅ بعد الخصم: {final_total} ج.م
🛡️ الضمان: {warranty}

شكراً لثقتكم 🙏`;
    // الافتراضيات القديمة اللي المحفوظ المطابق لها بالحرف بيترقّى (الأول / الخصم فوق /
    // من غير الضمان): ElosRepairWarranty.PREV_DEFAULTS في js/repair-warranty-text.js

    function initWaTemplateSection() {
      const varsContainer = document.getElementById('waTemplateVars');
      const textarea = document.getElementById('waRepairTemplate');
      if (!varsContainer || !textarea) return;

      // بناء أزرار المتغيرات
      varsContainer.innerHTML = WA_TEMPLATE_VARS.map(v => `
        <button type="button" onclick="insertWaVar('${v.key}')"
          style="padding:4px 10px;border-radius:6px;border:1px solid rgba(37,211,102,0.3);background:rgba(37,211,102,0.08);color:#128c7e;font-size:11px;font-weight:600;cursor:pointer;font-family:monospace;transition:all 0.2s;"
          onmouseover="this.style.background='rgba(37,211,102,0.2)'"
          onmouseout="this.style.background='rgba(37,211,102,0.08)'"
          title="${v.label}: ${v.example}">
          ${v.key}
        </button>
      `).join('');

      // تحميل القالب المحفوظ — فاضي أو افتراضي قديم بالحرف (أي حلقة في السلسلة:
      // الأول / الخصم فوق / من غير الضمان) → الافتراضي الحالي (موبايلات أو خياطة)
      const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
      // 🧵 افتراضي الخياطة (نفس WA_DEFAULT_TEMPLATE_REPAIR_SEWING في repairs.js)
      const defaultTpl = (window.ELOS_INDUSTRY && ELOS_INDUSTRY.current() === 'sewing')
        ? ElosRepairWarranty.toSewing(WA_DEFAULT_TEMPLATE) : WA_DEFAULT_TEMPLATE;
      textarea.value = ElosRepairWarranty.resolveTemplate(settings.waRepairTemplate, defaultTpl);

      // تحديث المعاينة عند التعديل
      textarea.addEventListener('input', updateWaPreview);
      updateWaPreview();
    }

    window.insertWaVar = function(varKey) {
      const textarea = document.getElementById('waRepairTemplate');
      if (!textarea) return;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const text = textarea.value;
      textarea.value = text.substring(0, start) + varKey + text.substring(end);
      textarea.selectionStart = textarea.selectionEnd = start + varKey.length;
      textarea.focus();
      updateWaPreview();
    };

    function updateWaPreview() {
      const textarea = document.getElementById('waRepairTemplate');
      const preview = document.getElementById('waTemplatePreview');
      if (!textarea || !preview) return;

      let text = textarea.value;
      WA_TEMPLATE_VARS.forEach(v => {
        text = text.replace(new RegExp(v.key.replace(/[{}]/g, '\\$&'), 'g'),
          `<span style="background:rgba(37,211,102,0.2);padding:1px 4px;border-radius:3px;font-weight:600;">${v.example}</span>`);
      });
      preview.innerHTML = text;
    }

    window.saveWaTemplate = async function() {
      const textarea = document.getElementById('waRepairTemplate');
      if (!textarea) return;
      const settings = JSON.parse(localStorage.getItem('appSettings') || '{}');
      settings.waRepairTemplate = textarea.value;
      localStorage.setItem('appSettings', JSON.stringify(settings));

      // ✅ حفظ في قاعدة البيانات أيضاً حتى لا يضيع القالب عند إعادة تحميل الإعدادات
      try {
        await fetch('elos-db://settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(settings)
        });
      } catch (e) {
        console.warn('[SETTINGS] Could not save WA template to database:', e);
      }

      showToast('تم حفظ قالب رسالة الواتساب ✅', 'success');
    };

    window.resetWaTemplate = function() {
      const textarea = document.getElementById('waRepairTemplate');
      if (textarea) {
        textarea.value = WA_DEFAULT_TEMPLATE;
        updateWaPreview();
      }
    };

    // ═══════════════════════════════════════════════════════════════
    // 🌐 NETWORK SETTINGS
    // ═══════════════════════════════════════════════════════════════

    // 🔗 جسر authBridge للإطار الفرعي — يطلب من app.html (اللي عنده authBridge) ينفّذ.
    function bridgeCall(method, ...args) {
      if (window.authBridge && typeof window.authBridge[method] === 'function') {
        try { return Promise.resolve(window.authBridge[method](...args)); } catch (e) { return Promise.reject(e); }
      }
      return new Promise((resolve, reject) => {
        const id = 'b' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
        const onMsg = (e) => {
          if (e.data && e.data.type === 'elos-bridge-result' && e.data.id === id) {
            window.removeEventListener('message', onMsg);
            if (e.data.ok) resolve(e.data.result); else reject(new Error(e.data.error || 'bridge error'));
          }
        };
        window.addEventListener('message', onMsg);
        (window.top || window.parent).postMessage({ type: 'elos-bridge-call', id, method, args }, '*');
        setTimeout(() => { window.removeEventListener('message', onMsg); reject(new Error('bridge timeout')); }, 8000);
      });
    }

    // حالة الشبكة عبر الجسر
    async function getNetworkStateSafe() {
      try {
        const res = await bridgeCall('getNetworkState');
        if (res && res.state) return res.state;
      } catch (_) {}
      return { mode: 'standalone', port: 48572 };
    }

    async function loadNetworkSettings() {
      try {
        // مصدر الحقيقة الموحّد: حالة الشبكة عبر الجسر (client-config.json + الدور)
        let state = await getNetworkStateSafe();

        const port = state.port || 48572;

        // عرض حالة الشبكة
        const statusDiv = document.getElementById('networkStatus');
        let modeText = 'مستقل';
        let modeIcon = '📱';
        let modeColor = '#8b5cf6';
        let detail = `المنفذ: ${port}`;

        if (state.mode === 'client') {
          modeText = 'عميل (جهاز فرعي)';
          modeIcon = '💻';
          modeColor = '#3b82f6';
          detail = `متصل بالسيرفر الرئيسي: ${state.serverIP || ''}:${state.serverPort || port}`;
        } else {
          // مستقل أو سيرفر — السيرفر يسمع على الشبكة دايماً، فنعرض عدد الأجهزة المتصلة فعلاً
          let clientCount = 0;
          try {
            const cr = await fetch('elos-db://api/network/connected-clients');
            if (cr.ok) { const cd = await cr.json(); clientCount = cd.count || 0; }
          } catch (_) {}

          if (state.mode === 'server' || clientCount > 0) {
            modeText = 'سيرفر (جهاز رئيسي)';
            modeIcon = '🖥️';
            modeColor = '#10b981';
            detail = `المنفذ: ${port} | الأجهزة الفرعية المسجَّلة: ${clientCount}`;
          } else {
            detail = `المنفذ: ${port} | لا توجد أجهزة فرعية مسجَّلة`;
          }
        }

        statusDiv.innerHTML = `
          <div style="position:relative; display:flex; align-items:center; gap:18px; padding:20px 22px; border-radius:16px; overflow:hidden;
                      background: linear-gradient(135deg, color-mix(in srgb, ${modeColor} 16%, transparent), rgba(0,0,0,0.25));
                      border:1px solid color-mix(in srgb, ${modeColor} 35%, transparent);">
            <div style="position:absolute; inset:0 auto 0 0; width:4px; background:${modeColor};"></div>
            <div style="width:64px; height:64px; border-radius:18px; display:flex; align-items:center; justify-content:center; font-size:2rem;
                        background: color-mix(in srgb, ${modeColor} 22%, transparent); border:1px solid color-mix(in srgb, ${modeColor} 40%, transparent);">${modeIcon}</div>
            <div style="flex:1;">
              <div style="display:flex; align-items:center; gap:10px;">
                <span style="font-size:1.35rem; font-weight:800; color:${modeColor};">${modeText}</span>
                <span style="width:9px; height:9px; border-radius:50%; background:${modeColor}; box-shadow:0 0 0 4px color-mix(in srgb, ${modeColor} 25%, transparent);"></span>
              </div>
              <div style="color: var(--text-secondary); font-size: 0.9rem; margin-top: 6px;">${detail}</div>
            </div>
          </div>
        `;

        // جلب عناوين IP
        const ipsRes = await fetch('elos-db://api/network/local-ips');
        const ipsData = await ipsRes.json();

        const ipsList = document.getElementById('localIPsList');
        if (ipsData.ips && ipsData.ips.length > 0) {
          ipsList.innerHTML = `
            <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px;">
              ${ipsData.ips.map(ip => `
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 12px 15px; background: rgba(0,0,0,0.2); border-radius: 8px; border: 1px solid var(--border);">
                  <div>
                    <span style="font-family: monospace; font-size: 1rem; color: var(--text-primary);">${ip.address}:${port}</span>
                    <span style="color: var(--text-secondary); font-size: 0.8rem; margin-right: 10px;">(${ip.name})</span>
                  </div>
                  <button onclick="copyToClipboard('${ip.address}:${port}')" class="btn btn-secondary" style="padding: 5px 12px; font-size: 0.8rem;">📋 نسخ</button>
                </div>
              `).join('')}
            </div>
          `;
        } else {
          ipsList.innerHTML = '<div style="text-align: center; color: var(--text-secondary);">لم يتم العثور على عناوين IP</div>';
        }

      } catch (error) {
        console.error('[NETWORK] Error loading settings:', error);
        document.getElementById('networkStatus').innerHTML = `
          <div style="text-align: center; color: var(--danger);">
            خطأ في تحميل إعدادات الشبكة
          </div>
        `;
      }
    }

    // وقت نسبي مختصر (منذ ...)
    function relTime(iso) {
      if (!iso) return 'غير معروف';
      const diff = Date.now() - new Date(iso).getTime();
      if (isNaN(diff)) return 'غير معروف';
      const s = Math.floor(diff / 1000);
      if (s < 60) return 'الآن';
      const m = Math.floor(s / 60);
      if (m < 60) return `منذ ${m} دقيقة`;
      const h = Math.floor(m / 60);
      if (h < 24) return `منذ ${h} ساعة`;
      const d = Math.floor(h / 24);
      return `منذ ${d} يوم`;
    }

    async function loadConnectedClients() {
      const box = document.getElementById('connectedClientsList');
      if (!box) return;
      try {
        // على الجهاز الفرعي القائمة مالهاش معنى (دي قائمة الرئيسي)
        const mode = (await getNetworkStateSafe()).mode;
        if (mode === 'client') {
          box.innerHTML = '<div style="text-align:center; color: var(--text-secondary); padding:15px;">هذا جهاز فرعي متصل بجهاز رئيسي — إدارة الأجهزة تتم من الجهاز الرئيسي.</div>';
          return;
        }

        const res = await fetch('elos-db://api/network/connected-clients');
        const data = await res.json();
        const clients = (data && data.clients) || [];

        if (clients.length === 0) {
          box.innerHTML = '<div style="text-align:center; color: var(--text-secondary); padding:15px;">لا توجد أجهزة فرعية مسجَّلة بعد.</div>';
          return;
        }

        box.innerHTML = clients.map(c => {
          const online = c.online;
          const blocked = c.blocked;
          const dot = blocked ? '#9ca3af' : (online ? '#10b981' : '#ef4444');
          const statusTxt = blocked ? 'محظور' : (online ? 'متصل الآن' : 'غير متصل');
          const mid = (c.machineId || '').replace(/'/g, '');
          const nameEsc = (c.clientName || 'جهاز فرعي').replace(/"/g, '&quot;');
          return `
            <div style="display:flex; align-items:center; gap:12px; padding:12px 15px; margin-bottom:8px; background: rgba(0,0,0,0.2); border-radius:8px; border:1px solid var(--border); ${blocked ? 'opacity:.65;' : ''}">
              <span style="width:10px; height:10px; border-radius:50%; background:${dot}; flex-shrink:0;" title="${statusTxt}"></span>
              <div style="flex:1; min-width:0;">
                <div style="font-weight:bold; color:var(--text-primary);">${nameEsc} ${blocked ? '🚫' : ''}</div>
                <div style="color:var(--text-secondary); font-size:0.8rem; margin-top:3px;">
                  ${statusTxt} • آخر اتصال: ${relTime(c.lastConnected)}${c.lastIP ? ' • ' + c.lastIP : ''}
                </div>
                <div style="color:var(--text-secondary); font-size:0.7rem; font-family:monospace; margin-top:2px; opacity:.7; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${mid}</div>
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0;">
                <button class="btn btn-secondary" style="padding:5px 10px; font-size:0.8rem;" onclick="renameClient('${mid}', &quot;${nameEsc}&quot;)">✏️</button>
                <button class="btn btn-secondary" style="padding:5px 10px; font-size:0.8rem;" onclick="blockClient('${mid}', ${blocked ? 'false' : 'true'})">${blocked ? '✅ فك' : '🚫 حظر'}</button>
                <button class="btn btn-danger" style="padding:5px 10px; font-size:0.8rem;" onclick="removeClient('${mid}')">🗑️</button>
              </div>
            </div>`;
        }).join('');
      } catch (error) {
        console.error('[NETWORK] loadConnectedClients error:', error);
        box.innerHTML = '<div style="text-align:center; color: var(--danger); padding:15px;">تعذّر تحميل قائمة الأجهزة</div>';
      }
    }

    async function _clientAction(route, payload, okMsg) {
      try {
        const res = await fetch('elos-db://' + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (data && data.success) {
          if (okMsg) showToast(okMsg, 'success');
          loadConnectedClients();
          loadNetworkSettings();
          return true;
        }
        showToast((data && data.error) || 'فشل تنفيذ العملية', 'error');
        return false;
      } catch (e) {
        showToast('خطأ: ' + e.message, 'error');
        return false;
      }
    }

    async function renameClient(machineId, currentName) {
      const name = await showPrompt('اسم الجهاز الفرعي:', currentName || '', 'إعادة تسمية الجهاز', { placeholder: 'مثال: كاشير 2' });
      if (name === null) return;
      const trimmed = name.trim();
      if (!trimmed) { showToast('الاسم مطلوب', 'error'); return; }
      _clientAction('api/network/rename-client', { machineId, clientName: trimmed }, 'تم تغيير الاسم');
    }

    async function blockClient(machineId, blocked) {
      const msg = blocked
        ? 'حظر هذا الجهاز الفرعي؟ لن يستطيع الاتصال بالجهاز الرئيسي.'
        : 'فك الحظر عن هذا الجهاز الفرعي؟';
      const ok = await showConfirm(msg, blocked ? 'حظر جهاز' : 'فك الحظر', { danger: blocked, confirmText: blocked ? 'نعم، احظر' : 'نعم، فك الحظر' });
      if (!ok) return;
      _clientAction('api/network/block-client', { machineId, blocked }, blocked ? 'تم حظر الجهاز' : 'تم فك الحظر');
    }

    async function removeClient(machineId) {
      const ok = await showConfirm('إزالة هذا الجهاز من القائمة؟ (لو فضل وضعه فرعي هيتسجّل تاني عند الاتصال)', 'إزالة جهاز', { danger: true, confirmText: 'إزالة' });
      if (!ok) return;
      _clientAction('api/network/remove-client', { machineId }, 'تمت الإزالة');
    }

    // اختيار العنوان الأساسي (يفضّل Ethernet ثم أول عنوان غير داخلي)
    function pickPrimaryIP(ips) {
      if (!ips || !ips.length) return null;
      const eth = ips.find(i => /ethernet|إيثرنت|en0|eth/i.test(i.name));
      return (eth || ips[0]).address;
    }

    async function loadPairing() {
      const section = document.getElementById('pairingSection');
      if (!section) return;
      try {
        const state = await getNetworkStateSafe();

        // الجهاز الفرعي مايعرضش قسم الربط (هو نفسه فرعي)
        if (state.mode === 'client') { section.style.display = 'none'; return; }
        section.style.display = '';

        const port = state.port || 48572;
        let ips = [];
        try {
          const r = await fetch('elos-db://api/network/local-ips');
          const d = await r.json();
          ips = d.ips || [];
        } catch (_) {}

        const primary = pickPrimaryIP(ips);
        const address = primary ? `${primary}:${port}` : `—`;
        document.getElementById('pairingAddress').textContent = address;

        const copyBtn = document.getElementById('pairingCopyBtn');
        if (copyBtn && primary) copyBtn.onclick = () => copyToClipboard(address);

        // رمز QR (لو المكتبة محمّلة) — يحوي العنوان
        const qrBox = document.getElementById('pairingQR');
        if (qrBox) {
          qrBox.innerHTML = '';
          if (primary && typeof qrcode === 'function') {
            try {
              const qr = qrcode(0, 'M');
              qr.addData(`http://${address}`);
              qr.make();
              qrBox.innerHTML = qr.createImgTag(5, 12);
            } catch (_) { qrBox.innerHTML = '<span style="color:#888;font-size:12px;">—</span>'; }
          } else {
            qrBox.innerHTML = '<span style="color:#888;font-size:12px;">—</span>';
          }
        }

        loadFirewallStatus();
        loadPairingPin();
      } catch (e) {
        console.error('[NETWORK] loadPairing error:', e);
      }
    }

    async function loadPairingPin() {
      const el = document.getElementById('pairingPinValue');
      if (!el) return;
      try {
        const res = await fetch('elos-db://api/network/pairing-pin');
        const data = await res.json();
        const pin = (data && data.pin) ? data.pin : '••••••';
        el.textContent = pin;
        const copyBtn = document.getElementById('pinCopyBtn');
        if (copyBtn) copyBtn.onclick = () => copyToClipboard(pin);
        const regenBtn = document.getElementById('pinRegenBtn');
        if (regenBtn) regenBtn.onclick = regeneratePin;
      } catch (e) {
        el.textContent = '••••••';
      }
    }

    async function regeneratePin() {
      const ok = await showConfirm('توليد رمز إقران جديد سيُبطل الرمز الحالي. الأجهزة المتصلة حالياً لن تتأثر — الرمز مطلوب فقط عند ربط جهاز جديد.', 'رمز إقران جديد', { confirmText: 'توليد رمز جديد' });
      if (!ok) return;
      try {
        const res = await fetch('elos-db://api/network/pairing-pin/regenerate', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
        });
        const data = await res.json();
        if (data && data.success) {
          document.getElementById('pairingPinValue').textContent = data.pin;
          showToast('تم توليد رمز إقران جديد ✅', 'success');
        } else {
          showToast((data && data.error) || 'تعذّر توليد الرمز', 'error');
        }
      } catch (e) {
        showToast('خطأ: ' + e.message, 'error');
      }
    }

    async function loadFirewallStatus() {
      const row = document.getElementById('firewallRow');
      if (!row) return;
      try {
        const st = await bridgeCall('getFirewallStatus').catch(() => null);
        if (!st || !st.supported) { row.innerHTML = ''; return; }

        if (st.exists) {
          row.innerHTML = `<div style="color:#10b981; font-size:0.9rem;">🛡️ المنفذ ${st.port || 48572} مفتوح في جدار الحماية</div>`;
        } else {
          row.innerHTML = `
            <div style="color:#f59e0b; font-size:0.9rem; margin-bottom:8px;">⚠️ المنفذ ${st.port || 48572} غير مفتوح في جدار الحماية — قد يمنع الأجهزة الفرعية من الاتصال</div>
            <button id="fwOpenBtn" class="btn btn-primary" style="padding:8px 16px; font-size:0.85rem;">🔓 فتح المنفذ في جدار الحماية</button>`;
          const btn = document.getElementById('fwOpenBtn');
          if (btn) btn.onclick = openFirewall;
        }
      } catch (e) {
        row.innerHTML = '';
      }
    }

    async function openFirewall() {
      const btn = document.getElementById('fwOpenBtn');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري الفتح (وافق على طلب الصلاحية)…'; }
      try {
        const res = await bridgeCall('openFirewallPort');
        if (res && res.success) {
          showToast('تم فتح المنفذ في جدار الحماية ✅', 'success');
        } else {
          showToast((res && res.error) || 'تعذّر فتح المنفذ', 'error');
        }
      } catch (e) {
        showToast('خطأ: ' + e.message, 'error');
      }
      loadFirewallStatus();
    }

    function openNetworkSetup() {
      window.location.href = 'network-setup.html';
    }

    // fetch مع مهلة زمنية (عشان الاختبار مايعلّقش لو السيرفر مش رادّ)
    async function fetchWithTimeout(url, ms) {
      const raw = window._originalFetch || window.fetch;
      if (typeof AbortController === 'undefined') return raw(url);
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), ms || 6000);
      try { return await raw(url, { signal: ctrl.signal }); }
      finally { clearTimeout(t); }
    }

    async function testNetworkConnection() {
      const state = await getNetworkStateSafe();

      if (state.mode === 'client' && state.serverIP) {
        // اختبار الوصول للسيرفر الرئيسي مباشرةً (تجاوز إعادة التوجيه)
        showToast('جاري اختبار الاتصال بالسيرفر الرئيسي...', 'info');
        const sp = state.serverPort || state.port || 48572;
        try {
          const ping = await fetchWithTimeout(`http://${state.serverIP}:${sp}/api/network/ping`, 6000);
          const pd = await ping.json();
          if (pd && pd.success) {
            showToast(`تم الاتصال بنجاح بـ ${pd.serverName || state.serverIP} ✅`, 'success');
          } else {
            showToast('السيرفر استجاب باستجابة غير متوقعة.', 'error');
          }
        } catch (error) {
          // فشل الوصول → قائمة تشخيص واضحة
          await showAlert(
            `تعذّر الوصول للجهاز الرئيسي على ${state.serverIP}:${sp}\n\n` +
            `راجع التالي:\n` +
            `• الجهاز الرئيسي شغّال والبرنامج مفتوح عليه؟\n` +
            `• الجهازان على نفس الشبكة (نفس الراوتر/الـWi-Fi)؟\n` +
            `• جدار الحماية على الجهاز الرئيسي يسمح بالمنفذ ${sp}؟\n` +
            `   (من الجهاز الرئيسي: إعدادات ← الشبكة ← فتح المنفذ في جدار الحماية)\n` +
            `• عنوان الـIP صحيح ولم يتغيّر؟`,
            'فشل الاتصال بالجهاز الرئيسي'
          );
        }
      } else {
        // الجهاز الرئيسي: اختبار السيرفر المحلي + تذكير بمشاركة العنوان
        try {
          const pingRes = await fetchWithTimeout('http://127.0.0.1:48572/api/network/ping', 5000);
          const pingData = await pingRes.json();
          if (pingData && pingData.success) {
            showToast('السيرفر المحلي يعمل ✅ — جاهز لاستقبال الأجهزة الفرعية', 'success');
          } else {
            showToast('السيرفر المحلي لا يستجيب', 'error');
          }
        } catch (error) {
          showToast('السيرفر المحلي لا يستجيب: ' + error.message, 'error');
        }
      }
    }

    function copyToClipboard(text) {
      navigator.clipboard.writeText(text).then(() => {
        showToast('تم نسخ العنوان: ' + text, 'success');
      }).catch(() => {
        // Fallback
        const input = document.createElement('input');
        input.value = text;
        document.body.appendChild(input);
        input.select();
        document.execCommand('copy');
        document.body.removeChild(input);
        showToast('تم نسخ العنوان: ' + text, 'success');
      });
    }

    // ═══════════════════════════════════════════════════════════════
    // 🚀 INITIALIZATION
    // ═══════════════════════════════════════════════════════════════
    (function init() {
      console.log('⚙️ ELOS Settings System - Initializing...');

      // المصدر الكانوني من preload، مع localStorage كنسخة احتياطية للـ iframe.
      try {
        const _v = window.ELOS_APP_VERSION || localStorage.getItem('ELOS_APP_VERSION');
        if (_v) {
          const mm = 'V ' + _v; // الرقم كامل (V 4.1.0) زي الفوتر وصفحة الدخول
          document.querySelectorAll('.elos-version-mm').forEach(el => { el.textContent = mm; });
          const aboutVersion = document.getElementById('aboutVersion');
          if (aboutVersion) aboutVersion.textContent = _v;
        }
      } catch (_) {}

      loadSettings();
      updateBackupStatus();
      loadLicenseInfo();
      loadMachineId();
      initWaTemplateSection();
      syncThemeButtons();
      // افتح التبويب من الـhash لو موجود (مثلاً #network عند الرجوع من ويزارد الشبكة)
      const _hashTab = (location.hash || '').replace('#', '').trim();
      const _validTab = _hashTab && document.querySelector(`.nav-item[data-tab="${_hashTab}"]`);
      switchTab(_validTab ? _hashTab : 'general');
      if (window.lucide && typeof window.lucide.createIcons === 'function') window.lucide.createIcons();
      
      // Load wallets and bank accounts if wallets tab is active
      if (document.getElementById('walletsPanel')) {
        loadWallets();
        loadBankAccounts();
      }
      
      // Keyboard shortcuts
      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === 's') {
          e.preventDefault();
          saveAllSettings();
          showToast('تم حفظ جميع الإعدادات', 'success');
        }
      });
      
      // Listen for storage changes from other tabs
      window.addEventListener('storage', (e) => {
        if (e.key === 'appSettings') {
          loadSettings();
        }
      });

      console.log('✅ ELOS Settings System Ready!');
    })();

