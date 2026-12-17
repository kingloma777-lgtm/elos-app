'use strict';
/* أرشيف قطع الغيار — واجهة مملوكة تُحقن في repair-parts.html وقت
   التقديم فقط؛ ملفات البائع على القرص لا تُلمس.
   القطعة اللي ليها تاريخ وكميتها صفر بتتأرشف بدل ما تتحذف، والباك إند
   عنده القائمة والاسترجاع من زمان — دي الواجهة اللي كانت ناقصة:
   زر «الأرشيف» + قائمة + استرجاع، وتنبيه الباركود المؤرشف عند الحفظ. */
(function () {
  // ── منطق نقي قابل للاختبار ──
  function parseApiError(err) {
    var msg = err && err.message ? String(err.message) : String(err || '');
    var m = msg.match(/API error: (\d+) - ([\s\S]*)$/);
    if (!m) return { status: 0, message: msg, data: null };
    var status = Number(m[1]);
    var data = null;
    try { data = JSON.parse(m[2]); } catch (_e) { /* نص خام */ }
    var message = (data && (data.error || data.message)) || m[2];
    if (status === 401 || status === 403) {
      message = 'الحذف والاسترجاع للأدمن بس — سجّل دخول بحساب الأدمن';
    } else if (status === 404) {
      message = 'القطعة غير موجودة';
    }
    return { status: status, message: String(message), data: data };
  }

  function archiveRowsHtml(rows, escapeHtml) {
    var esc = typeof escapeHtml === 'function' ? escapeHtml : function (s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    };
    if (!rows || !rows.length) {
      return '<div style="text-align:center;padding:24px;color:var(--text-secondary);">الأرشيف فاضي</div>';
    }
    var body = rows.map(function (r) {
      return '<tr>'
        + '<td>' + esc(r.name || '—') + '</td>'
        + '<td>' + esc(r.barcode || '—') + '</td>'
        + '<td style="text-align:left;"><button type="button" class="btn btn-secondary btn-sm"'
        + ' onclick="restoreArchivedRow(' + Number(r.id) + ')">♻️ استرجاع</button></td>'
        + '</tr>';
    }).join('');
    return '<table class="data-table" style="width:100%;">'
      + '<thead><tr><th>القطعة</th><th>الباركود</th><th></th></tr></thead>'
      + '<tbody>' + body + '</tbody></table>';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { parseApiError: parseApiError, archiveRowsHtml: archiveRowsHtml };
    return;
  }

  function el(id) { return document.getElementById(id); }
  function toast(msg, type) {
    if (typeof showToast === 'function') showToast(msg, type);
  }
  function api() {
    return (typeof apiRequest === 'function') ? apiRequest : window.apiRequest;
  }

  function build() {
    if (el('btnOpenArchive')) return;
    var reset = el('btnResetFilters');
    if (reset && reset.parentNode) {
      var btn = document.createElement('button');
      btn.className = 'btn btn-secondary btn-sm';
      btn.id = 'btnOpenArchive';
      btn.type = 'button';
      btn.title = 'القطع المؤرشفة (اللي كميتها صفر وليها تاريخ)';
      btn.innerHTML = '<span><i data-lucide="archive" style="width:14px;height:14px;"></i></span> الأرشيف';
      btn.addEventListener('click', openArchiveModal);
      reset.parentNode.insertBefore(btn, reset.nextSibling);
    }

    var modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'archiveModal';
    modal.innerHTML = ''
      + '<div class="modal" style="max-width:640px;">'
      + '  <div class="modal-header">'
      + '    <h3 class="modal-title"><span>🗄️</span><span>القطع المؤرشفة</span></h3>'
      + '    <button class="modal-close" type="button" id="archiveClose">✕</button>'
      + '  </div>'
      + '  <div class="modal-body">'
      + '    <p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">'
      + '      دي قطع كميتها صفر وليها تاريخ (تذاكر/مبيعات/مشتريات) فاتشالت من المخزن وتاريخها محفوظ. «استرجاع» بيرجعها للمخزن بكمية صفر.</p>'
      + '    <div id="archiveList" style="max-height:50vh;overflow:auto;"></div>'
      + '  </div>'
      + '  <div class="modal-footer" style="justify-content:center;">'
      + '    <button type="button" class="btn btn-secondary" id="archiveCloseBtn" style="min-width:120px;">إغلاق</button>'
      + '  </div>'
      + '</div>';
    document.body.appendChild(modal);
    el('archiveClose').addEventListener('click', closeArchiveModal);
    el('archiveCloseBtn').addEventListener('click', closeArchiveModal);

    // تنبيه الباركود المؤرشف داخل مودال القطعة، قبل النموذج.
    var form = el('partForm');
    if (form && form.parentNode && !el('partArchivedAlert')) {
      var alert = document.createElement('div');
      alert.id = 'partArchivedAlert';
      alert.style.cssText = 'display:none;padding:12px;background:rgba(245,158,11,0.12);'
        + 'border:1px solid rgba(245,158,11,0.4);border-radius:8px;margin-bottom:16px;';
      alert.innerHTML = '<div id="partArchivedAlertMsg" style="margin-bottom:8px;color:var(--text-primary);"></div>'
        + '<button type="button" class="btn btn-secondary btn-sm" id="btnRestoreFromAlert">'
        + '<span>♻️</span> <span>استرجاع من الأرشيف</span></button>';
      form.parentNode.insertBefore(alert, form);
      el('btnRestoreFromAlert').addEventListener('click', function () {
        var id = Number(alert.dataset.partId || 0);
        if (id) {
          restorePartFromArchive(id).then(function (ok) {
            if (ok) {
              alert.style.display = 'none';
              if (typeof closePartModal === 'function') closePartModal();
            }
          });
        }
      });
    }

    // ملحوظة الحذف/الأرشفة في مودال الحذف.
    var warn = el('deleteQtyWarning');
    if (warn && warn.parentNode && !el('deleteNote')) {
      var note = document.createElement('p');
      note.id = 'deleteNote';
      note.style.cssText = 'font-size:13px;color:var(--text-secondary);';
      note.textContent = 'القطعة اللي ملهاش حركات هتتحذف نهائي. القطعة اللي ليها تاريخ وكميتها صفر هتتأرشف (بتتشال من المخزن وتاريخها يفضل محفوظ) وتقدر ترجعها من «الأرشيف».';
      warn.parentNode.insertBefore(note, warn.nextSibling);
    }

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (_e) { /* أيقونة اختيارية */ }
    }
  }

  async function loadArchiveList() {
    var list = el('archiveList');
    if (!list) return;
    list.innerHTML = '<div style="text-align:center;padding:24px;color:var(--text-secondary);">جارٍ التحميل…</div>';
    try {
      var rows = await api()('repair-parts?all=true&archived=1');
      list.innerHTML = archiveRowsHtml(Array.isArray(rows) ? rows : (rows && rows.parts) || [], window.escapeHtml);
    } catch (e) {
      list.innerHTML = '<div style="text-align:center;padding:24px;color:var(--danger);">'
        + parseApiError(e).message + '</div>';
    }
  }

  function openArchiveModal() {
    build();
    el('archiveModal').classList.add('active');
    loadArchiveList();
  }

  function closeArchiveModal() {
    var modal = el('archiveModal');
    if (modal) modal.classList.remove('active');
  }

  async function restorePartFromArchive(id) {
    try {
      var r = await api()('repair-parts/' + Number(id) + '/restore', {
        method: 'POST', body: JSON.stringify({}),
      });
      var restored = !r || r.restored !== false;
      toast((r && r.message) || 'تم استرجاع القطعة من الأرشيف', restored ? 'success' : 'warning');
      if (restored && window.SoundFX && typeof window.SoundFX.success === 'function') {
        try { window.SoundFX.success(); } catch (_e) { /* صوت اختياري */ }
      }
      if (typeof loadParts === 'function') loadParts();
      return restored;
    } catch (e) {
      toast(parseApiError(e).message, 'error');
      return false;
    }
  }

  async function restoreArchivedRow(id) {
    var ok = await restorePartFromArchive(id);
    if (ok) loadArchiveList();
  }

  // خطاف خطأ حفظ القطعة (يُوصَل وقت التقديم): باركود مؤرشف يظهر
  // التنبيه بزر الاسترجاع بدل توست عام.
  window.__temoPartSaveError = function (error) {
    var parsed = parseApiError(error);
    var data = parsed.data || {};
    var archivedId = data.archived_part_id
      || (data.details && data.details.archived_part_id);
    if (parsed.status === 409 && archivedId) {
      build();
      var alert = el('partArchivedAlert');
      if (alert) {
        alert.dataset.partId = String(archivedId);
        el('partArchivedAlertMsg').textContent = parsed.message;
        alert.style.display = 'block';
        return true;
      }
    }
    toast(parsed.message || 'فشل في حفظ القطعة', 'error');
    return true;
  };

  window.openArchiveModal = openArchiveModal;
  window.closeArchiveModal = closeArchiveModal;
  window.restoreArchivedRow = restoreArchivedRow;
  window.restorePartFromArchive = restorePartFromArchive;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', build);
  } else {
    build();
  }
})();
