/**
 * inline-return.js — مكوّن مرتجع موحّد في صف المنتج
 * ─────────────────────────────────────────────────────────
 * يضيف مودال مرتجع واحد يُحقن تلقائيًا في أي صفحة مبيعات، ويُستدعى من زر
 * «مرتجع» في صف المنتج. يدعم:
 *   • إرجاع للمخزون  أو  اعتباره تالف (خسارة)
 *   • اختيار المحفظة اللي يتخصم منها مبلغ المرتجع
 *   • إرجاع جزئي بالكمية (للإكسسوار وقطع الغيار)
 *   • المرتجع الآجل (بدون خصم من أي محفظة)
 *
 * الاستخدام من الصفحة:
 *   window.openInlineReturn({
 *     invoice_number, sale_id, item_type, // 'device' | 'accessory' | 'repair_part'
 *     item_name, max_qty, unit_price, default_refund,
 *     payment_method,   // لتحديد المرتجع الآجل
 *     onDone            // callback بعد نجاح المرتجع
 *   });
 */
(function () {
  if (window.__inlineReturnLoaded) return;
  window.__inlineReturnLoaded = true;

  const ICONS = { cash: '💵', mobile_wallet: '📱', bank: '🏦' };
  const TYPE_LABEL = { cash: 'كاش', mobile_wallet: 'محفظة إلكترونية', bank: 'بنك' };

  function createReturnIdempotencyKey() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return `return-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  let _wallets = null;       // كاش المحافظ النشطة
  let _ctx = null;           // سياق العملية الحالية

  function toast(msg, type) {
    if (typeof window.showToast === 'function') return window.showToast(msg, type || 'info');
    if (type === 'error') alert(msg); else console.log('[inline-return]', msg);
  }

  function esc(s) {
    if (s === null || s === undefined) return '';
    const d = document.createElement('div'); d.textContent = String(s); return d.innerHTML;
  }

  async function loadWallets() {
    if (_wallets) return _wallets;
    try {
      const res = await fetch('elos-db://payment-wallets?active_only=true');
      if (res.ok) {
        const data = await res.json();
        _wallets = Array.isArray(data) ? data : (data.wallets || []);
      } else { _wallets = []; }
    } catch (e) { _wallets = []; }
    return _wallets;
  }

  function ensureModal() {
    if (document.getElementById('inlineReturnModal')) return;
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div id="inlineReturnModal" class="ir-overlay" style="display:none;">
        <div class="ir-box" role="dialog" aria-modal="true">
          <div class="ir-head">
            <span class="ir-title"><i>🔄</i> مرتجع منتج</span>
            <button type="button" class="ir-x" id="irClose" title="إغلاق">✕</button>
          </div>
          <div class="ir-body">
            <div class="ir-item" id="irItemName">—</div>

            <div class="ir-row" id="irQtyRow" style="display:none;">
              <label>الكمية المرتجعة</label>
              <div class="ir-qty">
                <button type="button" id="irQtyMinus">−</button>
                <input type="number" id="irQty" min="1" step="1" value="1">
                <button type="button" id="irQtyPlus">+</button>
                <span class="ir-hint" id="irQtyMax"></span>
              </div>
            </div>

            <div class="ir-row">
              <label>قيمة المرتجع للعميل</label>
              <input type="number" id="irRefund" min="0" step="0.01" placeholder="0.00">
              <!-- 💸 لو رجّع أقل من المحصّل: الفرق رسوم مرتجع بتتحسب ربح (Migration 174) -->
              <div id="irFeeHint" style="display:none;margin-top:6px;font-size:12px;font-weight:600;color:#16a34a"></div>
            </div>

            <div class="ir-row">
              <label>مصير المنتج</label>
              <div class="ir-choices">
                <label class="ir-choice"><input type="radio" name="irDest" value="restock" checked> 📦 إرجاع للمخزون</label>
                <label class="ir-choice ir-choice-damage"><input type="radio" name="irDest" value="damaged"> 🗑️ تالف (خسارة، يدخل الهالك)</label>
              </div>
            </div>

            <div class="ir-row" id="irWalletRow">
              <label>تُخصم القيمة من المحفظة</label>
              <select id="irWallet"></select>
            </div>

            <div class="ir-deferred" id="irDeferredNote" style="display:none;">
              ⚠️ هذه عملية بيع آجل — لن يُخصم أي مبلغ من المحافظ، سيُرفع الدين عن العميل فقط.
            </div>

            <div class="ir-row">
              <label>السبب (اختياري)</label>
              <input type="text" id="irReason" placeholder="سبب الإرجاع...">
            </div>
          </div>
          <div class="ir-foot">
            <button type="button" class="ir-btn ir-cancel" id="irCancel">إلغاء</button>
            <button type="button" class="ir-btn ir-confirm" id="irConfirm">✅ تأكيد المرتجع</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(wrap.firstElementChild);

    const style = document.createElement('style');
    style.textContent = `
      /* ⚠️ الستايل ده كان مكتوب بأسماء متغيّرات **مش موجودة** في نظام
         التصميم (--text · --input-bg · --bg-soft)، فكان بيقع على القيم
         الاحتياطية الفاتحة: صناديق بيضا ونص غامق على خلفية غامقة —
         اسم المنتج كان باين «فاضي» وهو مكتوب فعلاً.
         الأسماء الصح: --ink · --bg-tertiary · --bg-secondary · --line،
         وكلها بتقلب مع الثيم لوحدها فالمودال شغال فاتح وغامق. */
      .ir-overlay{position:fixed;inset:0;background:rgba(0,0,0,.6);display:flex;align-items:center;
        justify-content:center;z-index:99999;direction:rtl;font-family:inherit;backdrop-filter:blur(3px);padding:16px;}
      .ir-box{background:var(--card,#1e2530);color:var(--ink,#e2e8f0);width:min(460px,100%);
        border-radius:14px;box-shadow:0 24px 64px rgba(0,0,0,.45);overflow:hidden;
        border:1px solid var(--line,#2a3441);}

      /* الهيدر كان شريط سماوي فاقع بيقطع المودال. بقى بنفس لون الصندوق
         مع خط فاصل ولمسة لون في الأيقونة بس. */
      .ir-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;
        font-weight:800;font-size:calc(15px * var(--font-scale,1));
        background:var(--bg-tertiary,#1a1f29);color:var(--ink,#e2e8f0);
        border-bottom:1px solid var(--line,#2a3441);}
      .ir-head .ir-title{display:flex;align-items:center;gap:8px;}
      .ir-head .ir-title i{color:var(--brand,#00BCD4);font-style:normal;}
      .ir-x{background:transparent;border:0;color:var(--muted,#94a3b8);font-size:18px;cursor:pointer;
        line-height:1;padding:4px 8px;border-radius:8px;}
      .ir-x:hover{background:var(--bg-hover,#252b38);color:var(--ink,#e2e8f0);}

      .ir-body{padding:16px 18px;display:flex;flex-direction:column;gap:13px;max-height:66vh;overflow:auto;}

      /* اسم المنتج — ده كان الصندوق اللي باين فاضي */
      .ir-item{font-weight:800;font-size:calc(14.5px * var(--font-scale,1));padding:10px 12px;
        border-radius:9px;color:var(--ink,#e2e8f0);
        background:var(--brand-glow,rgba(0,188,212,.12));border:1px solid var(--brand,#00BCD4);}

      .ir-row{display:flex;flex-direction:column;gap:6px;}
      .ir-row > label{font-size:calc(12.5px * var(--font-scale,1));font-weight:700;color:var(--muted,#94a3b8);}
      .ir-row input[type=number],.ir-row input[type=text],.ir-row select{
        border:1px solid var(--line,#2a3441);border-radius:8px;
        background:var(--bg-tertiary,#1a1f29);color:var(--ink,#e2e8f0);width:100%;box-sizing:border-box;
        min-height:calc(38px * var(--font-scale,1));padding:calc(8px * var(--font-scale,1)) calc(11px * var(--font-scale,1));
        font-size:calc(13.5px * var(--font-scale,1));}
      .ir-row input:focus,.ir-row select:focus{outline:none;border-color:var(--brand,#00BCD4);}
      .ir-row input::placeholder{color:var(--muted,#64748b);}

      .ir-choices{display:flex;gap:10px;flex-wrap:wrap;}
      .ir-choice{flex:1 1 150px;display:flex;align-items:center;gap:7px;justify-content:center;cursor:pointer;
        padding:11px 8px;border:1.5px solid var(--line,#2a3441);border-radius:9px;
        font-size:calc(12.5px * var(--font-scale,1));font-weight:700;
        background:var(--bg-tertiary,#1a1f29);color:var(--ink,#e2e8f0);transition:.15s;}
      .ir-choice:hover{border-color:var(--brand,#00BCD4);}
      .ir-choice input{accent-color:var(--brand,#00BCD4);margin:0;}
      .ir-choice:has(input:checked){border-color:var(--brand,#00BCD4);background:var(--brand-glow,rgba(0,188,212,.14));}
      /* «تالف (خسارة)» اختيار بيكلّف فلوس — لونه بيوضّح ده لما يتحدد */
      .ir-choice.ir-choice-damage:has(input:checked){border-color:var(--danger,#ef4444);
        background:rgba(239,68,68,.12);}

      .ir-qty{display:flex;align-items:center;gap:8px;}
      .ir-qty button{width:36px;height:36px;flex:0 0 36px;border:1px solid var(--line,#2a3441);
        background:var(--bg-tertiary,#1a1f29);color:var(--ink,#e2e8f0);border-radius:8px;
        font-size:18px;cursor:pointer;line-height:1;}
      .ir-qty button:hover{border-color:var(--brand,#00BCD4);}
      .ir-qty input{width:84px;text-align:center;}
      .ir-hint{font-size:calc(11.5px * var(--font-scale,1));color:var(--muted,#94a3b8);}

      .ir-deferred{font-size:calc(12.5px * var(--font-scale,1));padding:10px 12px;border-radius:9px;
        background:rgba(245,158,11,.12);color:var(--warning,#f59e0b);border:1px solid rgba(245,158,11,.35);
        line-height:1.6;}

      .ir-foot{display:flex;gap:10px;padding:14px 18px;border-top:1px solid var(--line,#2a3441);
        background:var(--bg-tertiary,#1a1f29);}
      .ir-btn{flex:1;border-radius:9px;border:1px solid transparent;cursor:pointer;
        min-height:calc(42px * var(--font-scale,1));font-size:calc(13.5px * var(--font-scale,1));font-weight:800;}
      /* الزرار ده كان بيبان فاضي: خلفية فاتحة ونص غامق على ثيم غامق */
      .ir-cancel{background:transparent;color:var(--muted,#94a3b8);border-color:var(--line,#2a3441);}
      .ir-cancel:hover{background:var(--bg-hover,#252b38);color:var(--ink,#e2e8f0);}
      .ir-confirm{background:var(--success,#10b981);color:#fff;flex:2;}
      .ir-confirm:hover{filter:brightness(1.08);}
      .ir-confirm:disabled{opacity:.55;cursor:not-allowed;filter:none;}
    `;
    document.head.appendChild(style);

    // الأحداث
    document.getElementById('irClose').onclick = closeModal;
    document.getElementById('irCancel').onclick = closeModal;
    document.getElementById('inlineReturnModal').addEventListener('click', (e) => {
      if (e.target.id === 'inlineReturnModal') closeModal();
    });
    document.getElementById('irConfirm').onclick = submit;
    document.getElementById('irQtyMinus').onclick = () => stepQty(-1);
    document.getElementById('irQtyPlus').onclick = () => stepQty(1);
    document.getElementById('irQty').addEventListener('input', () => syncRefundFromQty());
  }

  // 🛡️ سقف المرتجع لكمية معيّنة: سعر الوحدة × الكمية، ومايعديش max_refund لو
  //    الصفحة بعتته (قطع الغيار: المدفوع ناقص اللي اترجع قبل كده). من غير
  //    max_refund السلوك زي ما كان بالظبط (الإكسسوار والأجهزة).
  function capFor(qty) {
    const byQty = _ctx.unitPrice * qty;
    return (_ctx.maxRefund != null) ? Math.min(byQty, _ctx.maxRefund) : byQty;
  }

  function stepQty(delta) {
    const input = document.getElementById('irQty');
    let v = parseInt(input.value || '1', 10) + delta;
    if (isNaN(v) || v < 1) v = 1;
    if (_ctx && v > _ctx.maxQty) v = _ctx.maxQty;
    input.value = v;
    syncRefundFromQty();
  }

  function syncRefundFromQty() {
    if (!_ctx || !_ctx.unitPrice) return;
    let v = parseInt(document.getElementById('irQty').value || '1', 10);
    if (isNaN(v) || v < 1) v = 1;
    if (v > _ctx.maxQty) { v = _ctx.maxQty; document.getElementById('irQty').value = v; }
    const amount = capFor(v);
    document.getElementById('irRefund').value = amount.toFixed(elosDp());
    _ctx.fullRefund = amount;
    updateFeeHint();
  }

  // 💸 سطر «رسوم مرتجع» — الفرق بين المستحق واللي هيرجع (مش في الآجل: مفيش فلوس بتطلع)
  function updateFeeHint() {
    const hint = document.getElementById('irFeeHint');
    if (!hint || !_ctx) return;
    const refund = Number(document.getElementById('irRefund').value || 0);
    const full = Number(_ctx.fullRefund || 0);
    const fee = full - refund;
    if (_ctx.deferred || !(full > 0) || fee <= 0.004) { hint.style.display = 'none'; return; }
    const f = (typeof window.fmt === 'function') ? window.fmt(fee) : fee.toFixed(elosDp());
    hint.textContent = refund > full ? '' : `🧾 رسوم مرتجع (تعويض): ${f} — بتفضل في الدرج وبتتحسب ربح`;
    hint.style.display = 'block';
  }

  function closeModal() {
    const m = document.getElementById('inlineReturnModal');
    if (m) m.style.display = 'none';
    _ctx = null;
  }

  function isDeferred(pm) {
    const v = (pm || '').toLowerCase();
    return v === 'deferred' || v === 'credit' || v === 'آجل';
  }

  window.openInlineReturn = async function (opts) {
    opts = opts || {};
    ensureModal();
    await loadWallets();

    const maxQty = Math.max(1, Math.floor(Number(opts.max_qty) || 1));
    const unitPrice = Number(opts.unit_price) || 0;
    const deferred = isDeferred(opts.payment_method);

    _ctx = {
      invoiceNumber: opts.invoice_number || null,
      saleId: opts.sale_id,
      itemType: opts.item_type || 'device',
      maxQty,
      unitPrice,
      maxRefund: (opts.max_refund != null && Number.isFinite(Number(opts.max_refund))) ? Number(opts.max_refund) : null,
      deferred,
      idempotencyKey: createReturnIdempotencyKey(),
      onDone: typeof opts.onDone === 'function' ? opts.onDone : null,
    };

    document.getElementById('irItemName').textContent = opts.item_name || 'منتج';

    // الكمية: تظهر فقط للأصناف القابلة للتجزئة وبكمية > 1
    const qtyRow = document.getElementById('irQtyRow');
    if (_ctx.itemType !== 'device' && maxQty > 1) {
      qtyRow.style.display = '';
      document.getElementById('irQty').value = maxQty;
      document.getElementById('irQty').max = maxQty;
      document.getElementById('irQtyMax').textContent = `(المتاح: ${maxQty})`;
    } else {
      qtyRow.style.display = 'none';
      document.getElementById('irQty').value = 1;
    }

    // قيمة المرتجع الافتراضية
    const defRefund = (opts.default_refund != null) ? Number(opts.default_refund)
      : (unitPrice * (_ctx.itemType === 'device' ? 1 : maxQty));
    document.getElementById('irRefund').value = (defRefund || 0).toFixed(elosDp());
    _ctx.fullRefund = defRefund || 0;
    const _refundInput = document.getElementById('irRefund');
    if (!_refundInput.dataset.feeBound) { _refundInput.dataset.feeBound = '1'; _refundInput.addEventListener('input', updateFeeHint); }
    updateFeeHint();

    // إعادة ضبط الخيارات
    const restockRadio = document.querySelector('input[name="irDest"][value="restock"]');
    if (restockRadio) restockRadio.checked = true;
    document.getElementById('irReason').value = '';

    // المحفظة / الآجل
    const walletRow = document.getElementById('irWalletRow');
    const deferredNote = document.getElementById('irDeferredNote');
    if (deferred) {
      walletRow.style.display = 'none';
      deferredNote.style.display = '';
    } else {
      walletRow.style.display = '';
      deferredNote.style.display = 'none';
      const sel = document.getElementById('irWallet');
      if (!_wallets || _wallets.length === 0) {
        sel.innerHTML = '<option value="">لا توجد محافظ متاحة</option>';
      } else {
        // 💳 الافتراضي بيتبع **طريقة دفع البيعة الأصلية** — بيعة كاش ترجع كاش.
        // ⚠️ كان selected بيتعلّم على كل محفظة is_default=1، وكل نوع ليه default
        //    بتاعه، فآخر واحدة في القايمة كانت بتكسب (محفظة إلكترونية/بنك)
        //    والكاشير يخصم مرتجع كاش من محفظة غلط من غير ما ياخد باله.
        const pm = String(opts.payment_method || '').toLowerCase();
        const preferredType = (pm === 'transfer' || pm === 'wallet' || pm === 'mobile_wallet') ? 'mobile_wallet'
          : (pm === 'bank' || pm === 'bank_transfer') ? 'bank'
          : 'cash'; // كاش والتقسيم وأي حاجة تانية: المرتجع الفعلي بيطلع من الدرج
        const preferred = _wallets.find(w => w.type === preferredType && w.is_default)
          || _wallets.find(w => w.type === preferredType)
          || _wallets.find(w => w.type === 'cash' && w.is_default)
          || _wallets[0];
        sel.innerHTML = _wallets.map(w => {
          const icon = ICONS[w.type] || '💼';
          const tl = TYPE_LABEL[w.type] || w.type;
          return `<option value="${w.id}" data-type="${esc(w.type)}"${w.id === preferred.id ? ' selected' : ''}>${icon} ${esc(w.name)} (${esc(tl)})</option>`;
        }).join('');
      }
    }

    document.getElementById('inlineReturnModal').style.display = 'flex';
  };

  async function submit() {
    if (!_ctx) return;
    const btn = document.getElementById('irConfirm');

    const refund = Number(document.getElementById('irRefund').value || 0);
    if (refund < 0) { toast('قيمة المرتجع غير صحيحة', 'warning'); return; }

    const restock = (document.querySelector('input[name="irDest"]:checked') || {}).value !== 'damaged';
    const reason = document.getElementById('irReason').value.trim();

    let qty = 1;
    if (_ctx.itemType !== 'device' && document.getElementById('irQtyRow').style.display !== 'none') {
      qty = parseInt(document.getElementById('irQty').value || '1', 10);
      if (isNaN(qty) || qty < 1) qty = 1;
      if (qty > _ctx.maxQty) qty = _ctx.maxQty;
    }

    // 🛡️ الصفحة بعتت سقف (قطع الغيار) — مانسيبش السيرفر يقصّ المبلغ بصمت
    //    والكاشير فاكر إنه رجّع أكتر. الآجل مالوش دعوة: مفيش فلوس بتطلع.
    if (_ctx.maxRefund != null && !_ctx.deferred) {
      const cap = capFor(qty);
      if (refund > cap + 0.004) {
        const f = (typeof window.fmt === 'function') ? window.fmt(cap) : cap.toFixed(elosDp());
        toast(`قيمة المرتجع أكبر من المتاح للإرجاع (${f})`, 'warning');
        return;
      }
    }

    // المحفظة المختارة
    let walletId = null, walletType = null;
    if (!_ctx.deferred) {
      const sel = document.getElementById('irWallet');
      if (sel && sel.value) {
        walletId = parseInt(sel.value, 10);
        const opt = sel.options[sel.selectedIndex];
        walletType = opt ? opt.getAttribute('data-type') : null;
      } else {
        toast('الرجاء اختيار محفظة لخصم قيمة المرتجع', 'warning');
        return;
      }
    }

    btn.disabled = true;
    try {
      let res, payloadOk;
      if (_ctx.itemType === 'device') {
        res = await fetch('elos-db://return-sale', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sale_id: _ctx.saleId,
            refund_amount: refund,
            reason,
            restock,
            wallet_type: walletType,
            wallet_id: walletId,
            is_deferred_return: _ctx.deferred,
          }),
        });
      } else {
        if (!_ctx.invoiceNumber) {
          toast('رقم الفاتورة غير متوفر لهذا الصنف', 'error');
          btn.disabled = false; return;
        }
        res = await fetch('elos-db://return-invoice', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            invoice_number: _ctx.invoiceNumber,
            idempotency_key: _ctx.idempotencyKey,
            items: [{
              sale_id: _ctx.saleId,
              item_type: _ctx.itemType,
              refund_amount: refund,
              return_quantity: qty,
            }],
            reason,
            restock,
            wallet_type: walletType,
            wallet_id: walletId,
            is_deferred_return: _ctx.deferred,
          }),
        });
      }

      const text = await res.text();
      if (!res.ok) {
        // رسالة السيرفر نفسها (`{"error":"..."}`) بدل الـJSON الخام في التوست
        let msg = text;
        try { const o = JSON.parse(text); msg = (o && (o.error || o.message)) || text; } catch (_) {}
        throw new Error(msg || 'فشل تنفيذ المرتجع');
      }

      // 🏦 الدرج كان مش مكفي والسيرفر سحب الفرق من الخزنة تلقائيًا — نقول للمستخدم
      let withdrewNote = '';
      try {
        const out = JSON.parse(text);
        const withdrew = Number(out.withdrew_from_safe || out.withdrawn_from_safe || 0);
        if (withdrew > 0) withdrewNote = ` — واتسحب ${withdrew.toLocaleString('en-US')} ج.م من الخزنة لتغطية الدرج 🏦`;
      } catch (_) {}

      const done = _ctx.onDone;
      closeModal();
      toast('تم تنفيذ المرتجع بنجاح ✅' + withdrewNote, 'success');
      try { localStorage.setItem('pos_data_updated', Date.now().toString()); } catch (_) {}
      // المرتجع بيرد فلوس (كاش/محفظة/بنك) — الخزينة ونقطة البيع لازم يعرفوا،
      // مش المخزون بس. المفتاح ده ليه مستمعين في pos.js و safe.js.
      try { localStorage.setItem('wallets_updated', String(Date.now())); } catch (_) {}
      if (done) done();
    } catch (e) {
      console.error('[inline-return] submit error:', e);
      toast('تعذّر تنفيذ المرتجع: ' + (e.message || e), 'error');
    } finally {
      btn.disabled = false;
    }
  }
})();

