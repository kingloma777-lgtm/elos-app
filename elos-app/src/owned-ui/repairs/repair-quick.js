'use strict';
/* صيانة فورية + حالة مال التذكرة — واجهة مملوكة تُحقن في repairs.html
   وقت التقديم فقط؛ ملفات البائع على القرص لا تُلمس.
   الزبون واقف والشغلانة بتخلص قدامه: جهاز وعميل وتكلفة، والتذكرة
   بتتسجل مدفوعة ومتسلّمة على طول عبر نفس مسارات الشاشة القائمة
   (إنشاء ← دفعة كاملة ← فاتورة ← تسليم). لو وقفت خطوة في النص
   التذكرة بتفضل موجودة والرسالة بتقول وقفت فين عشان تكمّل من القايمة.
   حالة المال: تكلفة غير محددة مع عربون لا تُقرأ «مدفوعة». */
(function () {
  var EPS = 0.005;
  var METHODS = ['cash', 'mobile_wallet', 'bank'];

  // ── منطق نقي قابل للاختبار ──
  function moneyState(cost, paid) {
    var c = Number(cost) || 0;
    var p = Number(paid) || 0;
    if (c <= EPS) return { state: 'unpriced', remaining: 0, deposit: p > EPS ? p : 0 };
    var remaining = Math.max(0, c - p);
    return { state: remaining > EPS ? 'due' : 'paid', remaining: remaining, deposit: 0 };
  }

  function validateQuick(input) {
    var device = String((input && input.device) || '').trim();
    var customer = String((input && input.customer) || '').trim();
    var cost = Number(input && input.cost);
    var method = METHODS.indexOf(input && input.method) >= 0 ? input.method : 'cash';
    if (!device) return { ok: false, error: 'اكتب اسم الجهاز' };
    if (!customer) return { ok: false, error: 'اكتب اسم العميل' };
    if (!Number.isFinite(cost) || cost <= 0) return { ok: false, error: 'اكتب التكلفة (أكبر من صفر)' };
    return { ok: true, device: device, customer: customer, cost: cost, method: method };
  }

  var STEPS = [
    ['تسجيل التذكرة', function (api, v) {
      return api('repairs', {
        method: 'POST',
        body: JSON.stringify({
          customer_name: v.customer,
          device_category: 'mobile',
          device_model: v.device,
          issue_description: 'صيانة فورية',
          package_price: v.cost,
        }),
      });
    }],
    ['تسجيل الدفعة', function (api, v, ticket) {
      return api('repairs/' + ticket.id + '/payments', {
        method: 'POST',
        body: JSON.stringify({
          amount: v.cost, method: v.method, wallet_type: v.method, note: 'صيانة فورية',
        }),
      });
    }],
    ['إنشاء الفاتورة', function (api, v, ticket) {
      return api('repairs/' + ticket.id + '/generate-invoice', {
        method: 'POST', body: JSON.stringify({}),
      });
    }],
    ['تسليم التذكرة', function (api, v, ticket) {
      return api('repairs/' + ticket.id + '/status', {
        method: 'PUT',
        body: JSON.stringify({ status: 'delivered', repair_result: 'repaired', note: 'صيانة فورية' }),
      });
    }],
  ];

  function errText(e) {
    var msg = e && e.message ? String(e.message) : String(e || '');
    var m = msg.match(/API error: \d+ - ([\s\S]*)$/);
    if (m) {
      try {
        var data = JSON.parse(m[1]);
        if (data && (data.error || data.message)) return String(data.error || data.message);
      } catch (_e) { /* نص خام */ }
      return m[1];
    }
    return msg;
  }

  async function runQuick(api, input) {
    var v = validateQuick(input);
    if (!v.ok) return { ok: false, error: v.error, validation: true };
    var ticket = null;
    for (var i = 0; i < STEPS.length; i++) {
      try {
        var out = await STEPS[i][1](api, v, ticket);
        if (i === 0) ticket = out;
      } catch (e) {
        var msg = errText(e);
        if (ticket) {
          var no = ticket.ticket_no || ticket.id;
          return {
            ok: false, ticket: ticket, step: STEPS[i][0],
            error: 'التذكرة ' + no + ' اتسجلت، بس وقفت عند «' + STEPS[i][0] + '»: '
              + msg + ' — كمّلها من القايمة.',
          };
        }
        return { ok: false, step: STEPS[i][0], error: 'الصيانة الفورية ماتسجلتش: ' + msg };
      }
    }
    return { ok: true, ticket: ticket };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { moneyState: moneyState, validateQuick: validateQuick, runQuick: runQuick, errText: errText };
    return;
  }

  window.ElosRepairMoney = { moneyState: moneyState };

  // ── حقن الزر والمودال بنفس أصناف الشاشة القائمة ──
  var busy = false;
  function el(id) { return document.getElementById(id); }

  function build() {
    if (el('btnQuickRepair')) return;
    var anchor = el('btnNewTicket');
    if (!anchor || !anchor.parentNode) return;
    var btn = document.createElement('button');
    btn.className = 'btn btn-secondary';
    btn.id = 'btnQuickRepair';
    btn.type = 'button';
    btn.title = 'حاجة سريعة والزبون واقف: اسم الجهاز والعميل والتكلفة — بتتسجل مدفوعة ومتسلّمة على طول';
    btn.innerHTML = '<span><i data-lucide="zap" style="width:16px;height:16px;"></i></span> صيانة فورية';
    btn.addEventListener('click', openQuickRepairModal);
    anchor.parentNode.insertBefore(btn, anchor);

    var modal = document.createElement('div');
    modal.className = 'repairs-modal';
    modal.id = 'quickRepairModal';
    modal.innerHTML = ''
      + '<div class="modal-content" style="max-width:460px;">'
      + '  <div class="modal-header">'
      + '    <h3 style="display:flex;align-items:center;gap:8px;">'
      + '      <span><i data-lucide="zap" style="width:18px;height:18px;"></i></span> صيانة فورية</h3>'
      + '    <button class="close-btn" type="button" id="quickRepairClose">✕</button>'
      + '  </div>'
      + '  <form id="quickRepairForm" autocomplete="off">'
      + '    <div class="modal-body" style="padding:20px;">'
      + '      <div style="margin-bottom:14px;font-size:12px;color:var(--text-secondary);line-height:1.8;">'
      + '        بتتسجل تذكرة مدفوعة ومتسلّمة على طول — من غير استلام ولا تغيير حالات.</div>'
      + '      <div class="form-group" style="margin-bottom:14px;">'
      + '        <label class="form-label" for="quickRepairDevice" style="font-weight:600;">اسم الجهاز <span style="color:var(--danger);">*</span></label>'
      + '        <input type="text" class="form-control" id="quickRepairDevice" placeholder="مثال: iPhone 13 — تغيير اسكرينة حماية" maxlength="100">'
      + '      </div>'
      + '      <div class="form-group" style="margin-bottom:14px;">'
      + '        <label class="form-label" for="quickRepairCustomer" style="font-weight:600;">اسم العميل <span style="color:var(--danger);">*</span></label>'
      + '        <input type="text" class="form-control" id="quickRepairCustomer" placeholder="اسم العميل" maxlength="100">'
      + '      </div>'
      + '      <div class="form-group" style="margin-bottom:14px;">'
      + '        <label class="form-label" for="quickRepairCost" style="font-weight:600;">التكلفة <span style="color:var(--danger);">*</span></label>'
      + '        <input type="number" class="form-control" id="quickRepairCost" placeholder="0.00" min="0" step="0.01" style="font-size:16px;font-weight:600;">'
      + '      </div>'
      + '      <div class="form-group" style="margin-bottom:4px;">'
      + '        <label class="form-label" for="quickRepairMethod" style="font-weight:600;">طريقة الدفع</label>'
      + '        <select class="form-control" id="quickRepairMethod">'
      + '          <option value="cash">💵 كاش</option>'
      + '          <option value="mobile_wallet">📱 محفظة إلكترونية</option>'
      + '          <option value="bank">🏦 بنك / انستاباي</option>'
      + '        </select>'
      + '      </div>'
      + '      <div id="quickRepairErr" style="display:none;margin-top:12px;padding:9px 11px;border-radius:9px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.4);color:var(--danger);font-size:12.5px;line-height:1.8;"></div>'
      + '    </div>'
      + '    <div class="modal-footer" style="display:flex;gap:10px;padding:12px 20px;">'
      + '      <button type="button" class="btn btn-secondary" id="quickRepairCancel">إلغاء</button>'
      + '      <button type="submit" class="btn btn-primary" id="btnConfirmQuickRepair" style="flex:1;background:var(--success);border:none;font-weight:700;">'
      + '        <span><i data-lucide="check-circle" style="width:16px;height:16px;"></i></span> حفظ وتسليم</button>'
      + '    </div>'
      + '  </form>'
      + '</div>';
    document.body.appendChild(modal);
    el('quickRepairClose').addEventListener('click', closeQuickRepairModal);
    el('quickRepairCancel').addEventListener('click', closeQuickRepairModal);
    el('quickRepairForm').addEventListener('submit', function (ev) {
      ev.preventDefault();
      submitQuickRepair();
    });
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (_e) { /* أيقونة اختيارية */ }
    }
  }

  function showErr(msg) {
    var box = el('quickRepairErr');
    if (!box) return;
    box.textContent = msg || '';
    box.style.display = msg ? 'block' : 'none';
  }

  function openQuickRepairModal() {
    build();
    showErr('');
    el('quickRepairDevice').value = '';
    el('quickRepairCustomer').value = '';
    el('quickRepairCost').value = '';
    el('quickRepairMethod').value = 'cash';
    el('quickRepairModal').classList.add('active');
    setTimeout(function () { el('quickRepairDevice').focus(); }, 50);
  }

  function closeQuickRepairModal() {
    if (busy) return;
    var modal = el('quickRepairModal');
    if (modal) modal.classList.remove('active');
  }

  async function submitQuickRepair() {
    if (busy) return;
    var input = {
      device: el('quickRepairDevice').value,
      customer: el('quickRepairCustomer').value,
      cost: el('quickRepairCost').value,
      method: el('quickRepairMethod').value,
    };
    var v = validateQuick(input);
    if (!v.ok) { showErr(v.error); return; }
    busy = true;
    el('btnConfirmQuickRepair').disabled = true;
    try {
      var rawApi = (typeof apiRequest === 'function') ? apiRequest : window.apiRequest;
      var api = function (endpoint, options) { return rawApi('elos-db://' + endpoint, options); };
      var out = await runQuick(api, input);
      if (!out.ok) { showErr(out.error); return; }
      busy = false;
      closeQuickRepairModal();
      if (typeof showToast === 'function') {
        showToast('تم تسجيل الصيانة الفورية وتسليمها — تذكرة ' + (out.ticket.ticket_no || out.ticket.id), 'success');
      }
      if (typeof loadTickets === 'function') loadTickets();
    } finally {
      busy = false;
      var confirmBtn = el('btnConfirmQuickRepair');
      if (confirmBtn) confirmBtn.disabled = false;
    }
  }

  window.openQuickRepairModal = openQuickRepairModal;
  window.closeQuickRepairModal = closeQuickRepairModal;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
})();
