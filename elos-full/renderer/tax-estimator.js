(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document) {
    root.ELOSTaxEstimator = api;
    root.loadTaxEstimateReport = loadTaxEstimateReport;
    root.updateTaxEstimateMode = updateTaxEstimateMode;
    root.loadBusinessZakatSnapshot = loadBusinessZakatSnapshot;
    root.recalculateBusinessZakat = recalculateBusinessZakat;
    root.openTaxDrill = openTaxDrill;
    root.closeTaxDrill = closeTaxDrill;
  }

  let initialized = false;
  let businessZakatSnapshot = null;
  let taxDrillStore = {};

  function valueOf(id) {
    return root?.document?.getElementById(id)?.value;
  }

  function setText(id, value) {
    const el = root?.document?.getElementById(id);
    if (el) el.textContent = value;
  }

  function escapeText(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function closeTaxDrill() {
    const modal = root?.document?.getElementById('taxDrillModal');
    if (modal) modal.style.display = 'none';
  }

  function openTaxDrill(key) {
    const data = taxDrillStore[key];
    const modal = root?.document?.getElementById('taxDrillModal');
    const title = root?.document?.getElementById('taxDrillTitle');
    const body = root?.document?.getElementById('taxDrillBody');
    if (!data || !modal || !title || !body) return;
    title.textContent = data.title || 'تفاصيل الرقم';
    const rows = Array.isArray(data.rows) ? data.rows : [];
    const country = data.country || valueOf('taxEstimateCountry') || 'egypt';
    const rowHtml = rows.length ? rows.map(row => {
      const formatted = row.format === 'percent'
        ? api.percent(row.value)
        : row.format === 'factor'
          ? `× ${Number(row.value || 0).toFixed(elosDp())}`
          : row.format === 'number'
            ? Number(row.value || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })
            : money(row.value, country);
      return `<div class="summary-row" style="gap:12px;">
        <span class="summary-label">${escapeText(row.label)}${row.date ? ` <small style="color:var(--text-secondary);">(${escapeText(row.date)})</small>` : ''}</span>
        <span class="summary-value" style="color:${Number(row.value) < 0 ? 'var(--danger)' : 'var(--text-primary)'};">${escapeText(formatted)}</span>
      </div>`;
    }).join('') : '<div class="empty-state" style="padding:20px;">لا توجد مكونات مسجلة لهذا الرقم</div>';
    const formula = data.formula
      ? `<div style="margin-top:13px; padding:12px 14px; background:var(--bg-tertiary); border-radius:10px; color:var(--text-secondary); line-height:1.8; white-space:pre-line;">${escapeText(data.formula)}</div>`
      : '';
    const note = data.note
      ? `<p style="margin:12px 2px 0; color:var(--text-secondary); font-size:11px; line-height:1.7;">${escapeText(data.note)}</p>`
      : '';
    body.innerHTML = rowHtml + formula + note;
    modal.style.display = 'flex';
  }

  function showStatus(message, tone) {
    const el = root?.document?.getElementById('taxEstimateStatus');
    if (!el) return;
    if (!message) {
      el.style.display = 'none';
      return;
    }
    const colors = {
      warning: 'var(--warning)', danger: 'var(--danger)',
      success: 'var(--success)', info: 'var(--accent)'
    };
    el.style.display = 'block';
    el.style.borderRight = `4px solid ${colors[tone] || colors.info}`;
    el.textContent = message;
  }

  function initYearOptions() {
    if (initialized || !root?.document) return;
    const select = root.document.getElementById('taxEstimateYear');
    if (!select) return;
    const current = new Date().getFullYear();
    select.innerHTML = '';
    for (let year = current; year >= current - 5; year--) {
      const option = root.document.createElement('option');
      option.value = String(year);
      option.textContent = year === current ? `${year} — السنة الحالية` : String(year);
      select.appendChild(option);
    }
    const countrySelect = root.document.getElementById('taxEstimateCountry');
    let currencyText = String(root.ELOS_CURRENCY?.current?.() || '');
    try {
      const storedCurrency = JSON.parse(root.localStorage?.getItem('appSettings') || '{}')?.currency || '';
      currencyText += ` ${storedCurrency}`;
    } catch (_) {
      // Keep the live currency value if settings are unavailable.
    }
    currencyText = currencyText.toUpperCase();
    if (countrySelect && (currencyText.includes('ر.س') || currencyText.includes('ريال') || currencyText.includes('SAR'))) {
      countrySelect.value = 'saudi';
    }
    initialized = true;
  }

  // ⚠️ العرض من `fmtMoney` المشتركة — مش من Intl.
  //
  // النسخة الأولى كانت `Intl.NumberFormat('ar-EG')`، وده بيطلّع **أرقام
  // عربية-هندية**: «‏١٬٢٣٤٬٥٦٧ ج.م.‏» بينما كل شاشة تانية في البرنامج
  // بتقول «1,234,567 ج.م». الاتفاقية دي مقصودة ومكتوبة في عشر ملفات
  // (`ar-EG-u-nu-latn`)، وصفحة التقارير نفسها بتستعمل `fmtMoney`.
  //
  // وكانت كمان بتحدد العملة من قايمة **الدولة** (EGP/SAR). ده غلط: اختيار
  // «السعودية» معناه «طبّق قواعد الزكاة السعودية»، مش «دفاتري بالريال».
  // العملة بتيجي من إعداد البرنامج زي أي رقم تاني.
  //
  // (الـ`country` باقي في التوقيع عشان مواضع النداء، ومتجاهَل عن قصد.)
  function money(amount, country) {
    if (typeof root?.fmtMoney === 'function') return root.fmtMoney(amount, { abbrev: false });
    return `${Math.round(Number(amount) || 0).toLocaleString('en-US')} ج.م`;
  }

  function updateTaxEstimateMode() {
    const country = valueOf('taxEstimateCountry') || 'egypt';
    const adjustment = root?.document?.getElementById('taxAdjustmentGroup');
    const rateInput = root?.document?.getElementById('taxManualRate');
    const rateLabel = root?.document?.getElementById('taxManualRateLabel');
    const businessZakatSection = root?.document?.getElementById('zakatBusinessSection');
    if (adjustment) adjustment.style.display = country === 'saudi' ? '' : 'none';
    if (businessZakatSection) businessZakatSection.style.display = country === 'egypt' ? '' : 'none';
    if (rateLabel) rateLabel.textContent = country === 'saudi' ? 'نسبة الزكاة %' : 'نسبة يدوية % (اختياري)';
    if (rateInput) {
      if (country === 'saudi' && rateInput.dataset.mode !== 'saudi') rateInput.value = '2.5';
      if (country === 'egypt' && rateInput.dataset.mode !== 'egypt') rateInput.value = '';
      rateInput.placeholder = country === 'saudi' ? '2.5' : 'تلقائي';
      rateInput.dataset.mode = country;
    }
  }

  function positiveInput(id) {
    return Math.max(0, Number(valueOf(id)) || 0);
  }

  function setZakatBusinessStatus(message, tone) {
    const el = root?.document?.getElementById('zakatBusinessStatus');
    if (!el) return;
    const colors = {
      success: 'var(--success)', warning: 'var(--warning)', danger: 'var(--danger)', info: 'var(--accent)'
    };
    el.textContent = message;
    el.style.borderRight = `4px solid ${colors[tone] || colors.info}`;
  }

  function restoreZakatInputs() {
    try {
      const saved = JSON.parse(root.localStorage?.getItem('elos_business_zakat_inputs') || '{}');
      const fields = {
        zakatGoldPrice: saved.goldPrice,
        zakatHaulType: saved.haulType,
        zakatDoubtfulReceivables: saved.doubtfulReceivables,
        zakatOtherAssets: saved.otherAssets,
        zakatOtherLiabilities: saved.otherLiabilities
      };
      Object.entries(fields).forEach(([id, value]) => {
        const el = root.document?.getElementById(id);
        if (el && value !== undefined && value !== null && value !== '') el.value = String(value);
      });
    } catch (_) {
      // Saved preferences are optional.
    }
  }

  function saveZakatInputs() {
    try {
      root.localStorage?.setItem('elos_business_zakat_inputs', JSON.stringify({
        goldPrice: positiveInput('zakatGoldPrice'),
        haulType: valueOf('zakatHaulType') || 'hijri',
        doubtfulReceivables: positiveInput('zakatDoubtfulReceivables'),
        otherAssets: positiveInput('zakatOtherAssets'),
        otherLiabilities: positiveInput('zakatOtherLiabilities')
      }));
    } catch (_) {
      // Calculation must continue if local storage is unavailable.
    }
  }

  function recalculateBusinessZakat() {
    if (!businessZakatSnapshot) return;
    const result = api.calculateBusinessZakat({
      cash: businessZakatSnapshot.cash,
      inventory: businessZakatSnapshot.inventory,
      receivables: businessZakatSnapshot.receivables,
      payables: businessZakatSnapshot.payables,
      doubtfulReceivables: positiveInput('zakatDoubtfulReceivables'),
      otherAssets: positiveInput('zakatOtherAssets'),
      otherLiabilities: positiveInput('zakatOtherLiabilities'),
      goldPricePerGram: positiveInput('zakatGoldPrice'),
      haulType: valueOf('zakatHaulType') || 'hijri'
    });

    saveZakatInputs();
    setText('zakatBusinessBase', money(result.base, 'egypt'));
    setText('zakatBusinessNisab', result.hasGoldPrice ? money(result.nisab, 'egypt') : 'أدخل سعر الذهب');
    setText('zakatBusinessAmount', result.hasGoldPrice ? money(result.zakat, 'egypt') : '—');

    taxDrillStore.zakatBase = {
      title: 'وعاء زكاة مال المشروع',
      rows: [
        { label: 'النقدية والمحافظ', value: businessZakatSnapshot.cash },
        { label: 'مخزون البيع', value: businessZakatSnapshot.inventory },
        { label: 'ديون العملاء المرجوّة', value: result.collectibleReceivables },
        { label: 'أموال زكوية أخرى', value: positiveInput('zakatOtherAssets') },
        { label: 'ناقص: ديون الموردين', value: -businessZakatSnapshot.payables },
        { label: 'ناقص: التزامات حالّة أخرى', value: -positiveInput('zakatOtherLiabilities') }
      ],
      formula: `الوعاء الصافي = إجمالي الأموال الزكوية − الالتزامات الحالّة\nالنتيجة: ${money(result.base, 'egypt')}`
    };
    taxDrillStore.zakatNisab = {
      title: 'طريقة حساب نصاب الزكاة',
      rows: [
        { label: 'سعر جرام الذهب عيار 21', value: positiveInput('zakatGoldPrice') },
        { label: 'عدد الجرامات', value: 85, format: 'number' }
      ],
      formula: result.hasGoldPrice ? `النصاب = سعر الجرام × 85 = ${money(result.nisab, 'egypt')}` : 'أدخل سعر جرام الذهب عيار 21 أولًا.'
    };
    taxDrillStore.zakatAmount = {
      title: 'طريقة حساب الزكاة التقديرية',
      rows: [
        { label: 'وعاء الزكاة الصافي', value: result.base },
        { label: 'النصاب', value: result.nisab },
        { label: 'النسبة المختارة', value: result.rate, format: 'percent' },
        { label: 'الزكاة الناتجة', value: result.zakat }
      ],
      formula: !result.hasGoldPrice ? 'أدخل سعر الذهب أولًا.' : result.eligible
        ? `الزكاة = الوعاء × ${api.percent(result.rate)} = ${money(result.zakat, 'egypt')}`
        : 'الوعاء أقل من النصاب؛ لذلك الزكاة التقديرية صفر.'
    };

    if (!result.hasGoldPrice) {
      setZakatBusinessStatus('أدخل سعر جرام الذهب عيار 21 حتى يحسب النظام النصاب ويحدد هل الزكاة واجبة.', 'warning');
    } else if (!result.eligible) {
      setZakatBusinessStatus(`الوعاء الحالي أقل من النصاب، لذلك الزكاة التقديرية صفر. النسبة المختارة ${api.percent(result.rate)}.`, 'info');
    } else {
      setZakatBusinessStatus(`بلغ الوعاء النصاب. الزكاة التقديرية = الوعاء الصافي × ${api.percent(result.rate)}.`, 'success');
    }
  }

  async function loadBusinessZakatSnapshot(force = false) {
    const country = valueOf('taxEstimateCountry') || 'egypt';
    if (country !== 'egypt') return;
    if (businessZakatSnapshot && !force) {
      recalculateBusinessZakat();
      return;
    }
    setZakatBusinessStatus('جاري قراءة النقدية والمخزون والديون الحالية…', 'info');
    try {
      const response = await root.fetch('elos-db://zakat-business-snapshot');
      const data = await response.json();
      if (!response.ok || !data?.success) throw new Error(data?.error || 'zakat_snapshot_failed');
      businessZakatSnapshot = data;
      setText('zakatCashValue', money(data.cash, 'egypt'));
      setText('zakatInventoryValue', money(data.inventory, 'egypt'));
      setText('zakatReceivablesValue', money(data.receivables, 'egypt'));
      setText('zakatPayablesValue', money(data.payables, 'egypt'));
      const cashRows = [
        ...(data.cashBreakdown?.safeWallets || []).map(row => ({ label: `خزنة/محفظة: ${row.name || 'بدون اسم'}`, value: row.value })),
        { label: 'درج الكاش المفتوح', value: data.cashBreakdown?.drawerBalance || 0 },
        ...(data.cashBreakdown?.transferWalletRows || []).map(row => ({ label: `محفظة تحويلات: ${row.name || 'بدون اسم'}`, value: row.value }))
      ];
      taxDrillStore.zakatCash = { title: 'مصدر النقدية والمحافظ', rows: cashRows, formula: `الإجمالي = ${money(data.cash, 'egypt')}` };
      taxDrillStore.zakatInventory = {
        title: 'مصدر قيمة مخزون البيع',
        rows: [
          { label: 'مخزون الأجهزة', value: data.inventoryBreakdown?.devices || 0 },
          { label: 'مخزون الإكسسوارات', value: data.inventoryBreakdown?.accessories || 0 },
          { label: 'مخزون قطع الغيار', value: data.inventoryBreakdown?.repairParts || 0 },
          { label: 'أصناف المخازن المخصصة', value: data.inventoryBreakdown?.customStock || 0 }
        ],
        formula: `إجمالي مخزون البيع = ${money(data.inventory, 'egypt')}`,
        note: 'التقييم يستخدم سعر الجملة، ثم سعر البيع المتاح، ثم التكلفة كحل أخير. الأصول الثابتة مستبعدة.'
      };
      taxDrillStore.zakatReceivables = {
        title: 'تفاصيل ديون العملاء',
        rows: (data.receivableRows || []).map(row => ({ label: row.name || 'عميل بدون اسم', value: row.value })),
        formula: `إجمالي الديون المدينة = ${money(data.receivables, 'egypt')}`
      };
      taxDrillStore.zakatPayables = {
        title: 'تفاصيل ديون الموردين',
        rows: (data.payableRows || []).map(row => ({ label: row.name || 'مورد بدون اسم', value: row.value })),
        formula: `إجمالي الالتزامات للموردين = ${money(data.payables, 'egypt')}`
      };
      recalculateBusinessZakat();
    } catch (error) {
      if (typeof Logger !== 'undefined') Logger.error('[BUSINESS-ZAKAT] Failed:', error);
      setZakatBusinessStatus('تعذر قراءة بيانات زكاة المشروع. جرّب التحديث أو راجع صلاحية الوصول للحسابات والمخزون.', 'danger');
    }
  }

  async function loadTaxEstimateReport() {
    initYearOptions();
    updateTaxEstimateMode();

    const country = valueOf('taxEstimateCountry') || 'egypt';
    const year = Number(valueOf('taxEstimateYear')) || new Date().getFullYear();
    const range = api.getYearRange(year, new Date());
    setText('taxSourceValue', 'جاري الحساب…');
    showStatus('', 'info');

    try {
      if (typeof ensureReportData === 'function') await ensureReportData('devices');
      if (typeof computeProfitSummary !== 'function') throw new Error('profit_summary_unavailable');
      const devices = typeof reportsData !== 'undefined' ? (reportsData.devices || []) : [];
      const summary = await computeProfitSummary(range.from, range.to, devices);
      const factor = api.getAnnualizationFactor(range.from, range.to, year);
      const projectedRevenue = Math.max(0, summary.totalRevenue * factor);
      const projectedProfit = summary.netProfit * factor;
      const manualRateRaw = valueOf('taxManualRate');
      const manualRate = manualRateRaw === '' || manualRateRaw == null ? null : Number(manualRateRaw) / 100;

      const revenueRows = summary.breakdown?.revenue || [];
      const cogsRows = summary.breakdown?.cogs || [];
      const expenseRows = summary.breakdown?.expenses || [];
      const damagedRows = summary.breakdown?.damaged || [];
      taxDrillStore.source = {
        title: country === 'egypt' ? 'مصدر حجم الأعمال المسجل' : 'مصدر صافي الربح قبل التعديل',
        rows: country === 'egypt' ? revenueRows : [
          { label: 'إجمالي الإيرادات', value: summary.totalRevenue },
          { label: 'ناقص: تكلفة البضاعة المباعة', value: -summary.totalCOGS },
          { label: 'ناقص: المصروفات التشغيلية', value: -summary.operatingExpenses },
          { label: 'ناقص: خسائر التلف', value: -summary.totalDamagedLoss }
        ],
        formula: country === 'egypt'
          ? `حجم الأعمال = مجموع المبيعات والإيرادات = ${money(summary.totalRevenue, country)}`
          : `صافي الربح = الإيرادات − التكلفة − المصروفات − التلف = ${money(summary.netProfit, country)}`,
        country
      };
      taxDrillStore.netProfit = {
        title: 'مصدر صافي الربح المسجل',
        rows: [
          { label: 'إجمالي الإيرادات', value: summary.totalRevenue },
          { label: 'ناقص: تكلفة البضاعة المباعة', value: -summary.totalCOGS },
          { label: 'ناقص: المصروفات التشغيلية', value: -summary.operatingExpenses },
          { label: 'ناقص: خسائر التلف', value: -summary.totalDamagedLoss }
        ],
        formula: `صافي الربح = الإيرادات − التكلفة − المصروفات − التلف = ${money(summary.netProfit, country)}`,
        note: `تفصيل الإيراد: ${revenueRows.length} فئات، التكلفة: ${cogsRows.length} فئات، المصروفات: ${expenseRows.length} حركة، التلف: ${damagedRows.length} فئات.`,
        country
      };

      setText('taxSourceValue', money(summary.totalRevenue, country));
      setText('taxNetProfitValue', money(summary.netProfit, country));

      if (country === 'egypt') {
        const result = api.calculateEgyptSimplifiedTax({
          recordedTurnover: summary.totalRevenue,
          projectedTurnover: projectedRevenue,
          manualRate
        });
        setText('taxSourceLabel', 'حجم الأعمال المسجل');
        setText('taxSourceDesc', `${range.from} إلى ${range.to}`);
        const ratesDiffer = result.recordedRate !== result.projectedRate;
        setText('taxRateLabel', 'شريحة ضريبة الدخل');
        setText('taxRateValue', result.recordedRate == null ? 'غير متاحة' : api.percent(result.recordedRate));
        setText('taxRateDesc', manualRate != null
          ? 'نسبة أدخلها المستخدم'
          : ratesDiffer
            ? `${result.bracketLabel} · شريحة المتوقع: ${result.projectedRate == null ? 'خارج النظام' : api.percent(result.projectedRate)}`
            : result.bracketLabel);
        setText('taxRecordedLabel', 'الضريبة على المسجل');
        setText('taxRecordedValue', result.recordedTax == null ? 'راجع المحاسب' : money(result.recordedTax, country));
        setText('taxProjectedBaseLabel', 'حجم الأعمال المتوقع');
        setText('taxProjectedBaseValue', money(projectedRevenue, country));
        setText('taxProjectedValue', result.projectedTax == null ? 'راجع المحاسب' : money(result.projectedTax, country));
        setText('taxFormulaText', result.recordedRate == null
          ? 'حجم الأعمال المسجل تجاوز 20 مليون جنيه، لذلك النظام المبسط لا ينطبق تلقائيًا. أدخل نسبة يدوية فقط إذا حددها المحاسب.'
          : `الضريبة على المسجل = حجم الأعمال المسجل × ${api.percent(result.recordedRate)}.`
            + (ratesDiffer
              ? `\nالمتوقع بيتحسب بشريحته هو${result.projectedRate == null ? ' — وهو خارج النظام المبسط' : `: × ${api.percent(result.projectedRate)}`}.`
              : '')
            + '\nالنسبة تُطبّق على الإيراد وليس صافي الربح.');
        taxDrillStore.rate = {
          title: 'سبب اختيار شريحة الضريبة',
          rows: [
            { label: 'حجم الأعمال المسجل', value: summary.totalRevenue },
            { label: 'معامل التوقع السنوي', value: factor, format: 'factor' },
            { label: 'حجم الأعمال المتوقع', value: projectedRevenue },
            { label: 'شريحة المسجل', value: result.recordedRate || 0, format: 'percent' },
            { label: 'شريحة المتوقع', value: result.projectedRate || 0, format: 'percent' }
          ],
          formula: manualRate != null
            ? 'النسبة أدخلها المستخدم يدويًا على الرقمين.'
            : `كل رقم بشريحته: المسجل «${result.bracketLabel}»، المتوقع «${result.projectedBracketLabel}».`
        };
        taxDrillStore.recorded = {
          title: 'طريقة حساب الضريبة على المسجل',
          rows: [
            { label: 'حجم الأعمال المسجل', value: summary.totalRevenue },
            { label: 'شريحة المسجل', value: result.recordedRate || 0, format: 'percent' },
            { label: 'الضريبة الناتجة', value: result.recordedTax || 0 }
          ],
          formula: result.recordedRate == null
            ? 'حجم الأعمال المسجل نفسه خارج النظام المبسط.'
            : `الضريبة = حجم الأعمال المسجل × ${api.percent(result.recordedRate)}`
        };
        taxDrillStore.projectedBase = {
          title: 'مصدر حجم الأعمال المتوقع',
          rows: [
            { label: 'حجم الأعمال المسجل حتى اليوم', value: summary.totalRevenue },
            { label: 'معامل التوقع السنوي', value: factor, format: 'factor' },
            { label: 'حجم الأعمال المتوقع', value: projectedRevenue }
          ],
          formula: 'المتوقع = المسجل × معامل الأيام المتبقية في السنة'
        };
        taxDrillStore.projected = {
          title: 'طريقة حساب الضريبة المتوقعة',
          rows: [
            { label: 'حجم الأعمال المتوقع', value: projectedRevenue },
            { label: 'شريحة المتوقع', value: result.projectedRate || 0, format: 'percent' },
            { label: 'الضريبة المتوقعة', value: result.projectedTax || 0 }
          ],
          formula: result.projectedRate == null
            ? 'المتوقع تجاوز 20 مليون، فمفيش شريحة تلقائية آمنة له — والرقم المسجل فوق مايتأثرش بده.'
            : `الضريبة المتوقعة = حجم الأعمال المتوقع × ${api.percent(result.projectedRate)}`
        };

        if (result.recordedRate == null) {
          showStatus('حجم الأعمال المسجل يتجاوز نطاق قانون 6 لسنة 2025 (20 مليون جنيه). لا يمكن إعطاء تقدير تلقائي آمن.', 'warning');
        } else if (result.projectedRate == null) {
          showStatus('الرقم المسجل محسوب بشريحته. أما التوقع السنوي فتجاوز 20 مليون جنيه — وهو نطاق خارج النظام المبسط، فلا تقدير تلقائي له.', 'warning');
        } else if (summary.totalRevenue <= 0) {
          showStatus('لا توجد مبيعات مسجلة في الفترة المختارة، لذلك النتيجة صفر.', 'info');
        } else {
          showStatus('الحساب يستخدم شرائح النظام الضريبي المبسط للمشروعات حتى 20 مليون جنيه. فعّله فقط إذا كانت المنشأة منضمة لهذا النظام.', 'success');
        }
        restoreZakatInputs();
        await loadBusinessZakatSnapshot();
      } else {
        const adjustment = Number(valueOf('taxBaseAdjustment')) || 0;
        const result = api.calculateSaudiZakat({
          recordedNetProfit: summary.netProfit,
          projectedNetProfit: projectedProfit,
          adjustment,
          rate: manualRate == null ? 0.025 : manualRate
        });
        setText('taxSourceLabel', 'صافي الربح قبل التعديل');
        setText('taxSourceDesc', `${range.from} إلى ${range.to}`);
        setText('taxRateLabel', 'نسبة الزكاة المستخدمة');
        setText('taxRateValue', api.percent(result.rate));
        setText('taxRateDesc', 'قابلة للتعديل');
        setText('taxRecordedLabel', 'الزكاة على الوعاء المبدئي');
        setText('taxRecordedValue', money(result.recordedZakat, country));
        setText('taxProjectedBaseLabel', 'الوعاء المتوقع بنهاية السنة');
        setText('taxProjectedBaseValue', money(result.projectedBase, country));
        setText('taxProjectedValue', money(result.projectedZakat, country));
        setText('taxFormulaText', `الوعاء المبدئي = صافي الربح المسجل + التعديل اليدوي.\nالزكاة التقديرية = الوعاء المبدئي × ${api.percent(result.rate)}.`);
        taxDrillStore.rate = {
          title: 'نسبة الزكاة المستخدمة',
          rows: [{ label: 'النسبة الحالية', value: result.rate, format: 'percent' }],
          formula: 'يمكن تعديل النسبة من خانة نسبة الزكاة.' , country
        };
        taxDrillStore.recorded = {
          title: 'طريقة حساب الزكاة على المسجل',
          rows: [
            { label: 'صافي الربح المسجل', value: summary.netProfit },
            { label: 'تعديل الوعاء', value: adjustment },
            { label: 'الوعاء المبدئي', value: result.recordedBase },
            { label: 'نسبة الزكاة', value: result.rate, format: 'percent' },
            { label: 'الزكاة الناتجة', value: result.recordedZakat }
          ], country
        };
        taxDrillStore.projectedBase = {
          title: 'مصدر الوعاء المتوقع',
          rows: [
            { label: 'صافي الربح المسجل', value: summary.netProfit },
            { label: 'معامل التوقع السنوي', value: factor, format: 'factor' },
            { label: 'تعديل الوعاء', value: adjustment },
            { label: 'الوعاء المتوقع', value: result.projectedBase }
          ], country
        };
        taxDrillStore.projected = {
          title: 'طريقة حساب الزكاة المتوقعة',
          rows: [
            { label: 'الوعاء المتوقع', value: result.projectedBase },
            { label: 'النسبة', value: result.rate, format: 'percent' },
            { label: 'الزكاة المتوقعة', value: result.projectedZakat }
          ], country
        };
        showStatus('هذه بداية مبسطة تستخدم صافي الربح كوعاء مبدئي. الوعاء الزكوي الرسمي قد يشمل مصادر تمويل وأصولًا والتزامات وتعديلات أخرى.', 'warning');
      }

      setText('taxProjectionNote', factor > 1
        ? `التوقع السنوي مبني على متوسط الأداء من ${range.from} إلى ${range.to} ثم تمديده حتى نهاية السنة. معامل التوقع × ${factor.toFixed(elosDp())}.`
        : 'السنة مكتملة؛ التقدير السنوي مبني على البيانات المسجلة للفترة كاملة بدون توقع.');
    } catch (error) {
      if (typeof Logger !== 'undefined') Logger.error('[TAX-ESTIMATE] Failed:', error);
      setText('taxSourceValue', 'تعذر الحساب');
      showStatus('تعذر قراءة بيانات الأرباح لهذه السنة. جرّب تحديث التقارير أو راجع اكتمال البيانات.', 'danger');
    }
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  function getEgyptSimplifiedRate(turnover) {
    const value = Math.max(0, Number(turnover) || 0);
    if (value < 500000) return { rate: 0.004, label: 'أقل من 500 ألف' };
    if (value < 2000000) return { rate: 0.005, label: 'من 500 ألف إلى أقل من 2 مليون' };
    if (value < 3000000) return { rate: 0.0075, label: 'من 2 مليون إلى أقل من 3 ملايين' };
    if (value < 10000000) return { rate: 0.01, label: 'من 3 ملايين إلى أقل من 10 ملايين' };
    if (value <= 20000000) return { rate: 0.015, label: 'من 10 ملايين إلى 20 مليونًا' };
    return { rate: null, label: 'أكثر من 20 مليونًا — خارج النظام المبسط' };
  }

  // ⚠️ كل رقم بشريحته هو.
  //
  // النسخة الأولى كانت بتاخد شريحة **المتوقع** وتطبّقها على **المسجل** كمان.
  // ده كان بيبوّظ حاجتين:
  //   ١. في أول السنة معامل التوقع بيوصل ×365، فمحل عمل 60 ألف في يوم واحد
  //      متوقعه 21.9 مليون → برّه النظام المبسط → الشاشة كانت بتقول «راجع
  //      المحاسب» **حتى للضريبة على المسجل** اللي هي 240 جنيه معروفة ومحسوبة.
  //   ٢. وحتى من غير الحالة القصوى: 200 ألف مسجلة في 15 يناير كانت بتتحسب
  //      بشريحة 1% (2,000) بدل شريحتها 0.4% (800) — أكبر 2.5×، والكارت اسمه
  //      «الضريبة على المسجل».
  //
  // دلوقتي: المسجل بشريحة المسجل، والمتوقع بشريحة المتوقع. ولو المتوقع طلع
  // برّه النظام المبسط، ده بيلغي **رقم المتوقع بس** والمسجل بيفضل ظاهر.
  function calculateEgyptSimplifiedTax({ recordedTurnover, projectedTurnover, manualRate = null }) {
    const recorded = Math.max(0, Number(recordedTurnover) || 0);
    const projected = Math.max(recorded, Number(projectedTurnover) || 0);
    const manual = (manualRate == null || !Number.isFinite(Number(manualRate)))
      ? null
      : Math.max(0, Number(manualRate));

    const recordedBracket = getEgyptSimplifiedRate(recorded);
    const projectedBracket = getEgyptSimplifiedRate(projected);
    const recordedRate = manual == null ? recordedBracket.rate : manual;
    const projectedRate = manual == null ? projectedBracket.rate : manual;

    return {
      recordedRate,
      projectedRate,
      // `rate` و`bracketLabel` بيوصفوا شريحة **المسجل** — دي اللي جنبها في
      // الشاشة كارت «الضريبة على المسجل».
      rate: recordedRate,
      bracketLabel: manual == null ? recordedBracket.label : 'نسبة يدوية',
      projectedBracketLabel: manual == null ? projectedBracket.label : 'نسبة يدوية',
      recordedTax: recordedRate == null ? null : recorded * recordedRate,
      projectedTax: projectedRate == null ? null : projected * projectedRate
    };
  }

  function calculateSaudiZakat({ recordedNetProfit, projectedNetProfit, adjustment = 0, rate = 0.025 }) {
    const safeRate = Math.max(0, Number(rate) || 0);
    const safeAdjustment = Number(adjustment) || 0;
    const recordedBase = Math.max(0, (Number(recordedNetProfit) || 0) + safeAdjustment);
    const projectedBase = Math.max(0, (Number(projectedNetProfit) || 0) + safeAdjustment);
    return {
      rate: safeRate,
      recordedBase,
      projectedBase,
      recordedZakat: recordedBase * safeRate,
      projectedZakat: projectedBase * safeRate
    };
  }

  function calculateBusinessZakat({
    cash = 0,
    inventory = 0,
    receivables = 0,
    payables = 0,
    doubtfulReceivables = 0,
    otherAssets = 0,
    otherLiabilities = 0,
    goldPricePerGram = 0,
    haulType = 'hijri'
  } = {}) {
    const positive = (value) => Math.max(0, Number(value) || 0);
    const collectibleReceivables = Math.max(0, positive(receivables) - positive(doubtfulReceivables));
    const assets = positive(cash) + positive(inventory) + collectibleReceivables + positive(otherAssets);
    const liabilities = positive(payables) + positive(otherLiabilities);
    const base = Math.max(0, assets - liabilities);
    const goldPrice = positive(goldPricePerGram);
    const nisab = goldPrice * 85;
    const rate = haulType === 'gregorian' ? 0.02577 : 0.025;
    const hasGoldPrice = goldPrice > 0;
    const eligible = hasGoldPrice && base >= nisab;
    return {
      assets,
      liabilities,
      collectibleReceivables,
      base,
      nisab,
      rate,
      hasGoldPrice,
      eligible,
      zakat: eligible ? base * rate : 0
    };
  }

  function ymd(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function getYearRange(year, now = new Date()) {
    const selected = Number(year) || now.getFullYear();
    const fromDate = new Date(selected, 0, 1);
    const toDate = selected === now.getFullYear()
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
      : new Date(selected, 11, 31);
    return { from: ymd(fromDate), to: ymd(toDate) };
  }

  function getAnnualizationFactor(from, to, year) {
    const parse = (s) => {
      const [y, m, d] = String(s).split('-').map(Number);
      return new Date(y, m - 1, d);
    };
    const start = parse(from);
    const end = parse(to);
    const elapsedDays = Math.max(1, Math.round((end - start) / 86400000) + 1);
    const totalDays = Math.round((new Date(Number(year) + 1, 0, 1) - new Date(Number(year), 0, 1)) / 86400000);
    return Math.max(1, totalDays / elapsedDays);
  }

  function percent(rate) {
    // en-US عشان الأرقام تفضل لاتينية زي باقي البرنامج
    return `${(Number(rate) * 100).toLocaleString('en-US', { maximumFractionDigits: 3 })}%`;
  }

  return {
    getEgyptSimplifiedRate,
    calculateEgyptSimplifiedTax,
    calculateSaudiZakat,
    calculateBusinessZakat,
    getYearRange,
    getAnnualizationFactor,
    percent
  };
});

